"""Playlist folders: CRUD, membership, ordering and lifecycle detachment."""
from __future__ import annotations

import unittest

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import create_token
from app.config import SESSION_COOKIE
from app.db.models import (
    Playlist,
    PlaylistCollaborator,
    PlaylistFolder,
    PlaylistFolderEntry,
    User,
)
from app.db.session import Base, get_db
from app.main import app


class PlaylistFolderTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine(
            "sqlite+pysqlite:///:memory:",
            future=True,
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(self.engine)
        self.db = Session(self.engine)
        self.owner = self._user("owner@example.com", "Owner")
        self.collab = self._user("collab@example.com", "Bob")
        self.outsider = self._user("outsider@example.com", "Eve")
        self.mine = Playlist(user_id=self.owner.id, name="Mine")
        self.other = Playlist(user_id=self.owner.id, name="Other")
        self.shared = Playlist(user_id=self.collab.id, name="Shared", is_collaborative=True)
        self.foreign = Playlist(user_id=self.outsider.id, name="Foreign")
        self.db.add_all([self.mine, self.other, self.shared, self.foreign])
        self.db.flush()
        self.db.add(PlaylistCollaborator(playlist_id=self.shared.id, user_id=self.owner.id))
        self.db.commit()

        SessionTesting = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)

        def override_db():
            session = SessionTesting()
            try:
                yield session
            finally:
                session.close()

        app.dependency_overrides[get_db] = override_db
        self.client = TestClient(app)  # no context manager: skip app startup

    def tearDown(self) -> None:
        app.dependency_overrides.pop(get_db, None)
        self.db.close()
        self.engine.dispose()

    def _user(self, email: str, name: str) -> User:
        user = User(email=email, password_hash="unused", display_name=name, is_approved=True)
        self.db.add(user)
        self.db.flush()
        return user

    def _headers(self, user: User) -> dict[str, str]:
        return {"Cookie": f"{SESSION_COOKIE}={create_token(user.id)}"}

    def _create(self, name: str, user: User | None = None) -> dict:
        res = self.client.post(
            "/api/playlist-folders", json={"name": name}, headers=self._headers(user or self.owner)
        )
        self.assertEqual(res.status_code, 201, res.text)
        return res.json()

    def test_requires_auth(self) -> None:
        self.assertEqual(self.client.get("/api/playlist-folders").status_code, 401)

    def test_create_rename_reorder_and_list(self) -> None:
        h = self._headers(self.owner)
        a = self._create("  Chill  ")
        b = self._create("Sport")
        self.assertEqual((a["name"], a["position"], a["playlist_ids"]), ("Chill", 0, []))
        self.assertEqual(b["position"], 1)

        self.assertEqual(
            self.client.post("/api/playlist-folders", json={"name": "   "}, headers=h).status_code,
            422,
        )
        renamed = self.client.patch(f"/api/playlist-folders/{a['id']}", json={"name": "Ruhig"}, headers=h)
        self.assertEqual(renamed.json()["name"], "Ruhig")

        bad = self.client.put("/api/playlist-folders/order", json={"folder_ids": [b["id"]]}, headers=h)
        self.assertEqual(bad.status_code, 400)
        ordered = self.client.put(
            "/api/playlist-folders/order", json={"folder_ids": [b["id"], a["id"]]}, headers=h
        )
        self.assertEqual([f["name"] for f in ordered.json()], ["Sport", "Ruhig"])

        # Folders are private: another user neither sees nor edits them.
        other = self._headers(self.outsider)
        self.assertEqual(self.client.get("/api/playlist-folders", headers=other).json(), [])
        self.assertEqual(
            self.client.patch(f"/api/playlist-folders/{a['id']}", json={"name": "x"}, headers=other).status_code,
            404,
        )

    def test_move_between_folders_and_back_to_top_level(self) -> None:
        h = self._headers(self.owner)
        a = self._create("A")
        b = self._create("B")
        res = self.client.put(f"/api/playlist-folders/{a['id']}/playlists/{self.mine.id}", headers=h)
        self.assertEqual(res.status_code, 200)
        self.client.put(f"/api/playlist-folders/{a['id']}/playlists/{self.shared.id}", headers=h)
        folders = {f["id"]: f for f in res.json()}
        self.assertEqual(folders[a["id"]]["playlist_ids"], [self.mine.id])

        # Moving into B takes it out of A (one folder per playlist).
        res = self.client.put(f"/api/playlist-folders/{b['id']}/playlists/{self.mine.id}", headers=h)
        folders = {f["id"]: f for f in res.json()}
        self.assertEqual(folders[a["id"]]["playlist_ids"], [self.shared.id])
        self.assertEqual(folders[b["id"]]["playlist_ids"], [self.mine.id])

        # A playlist outside the user's library cannot be filed.
        self.assertEqual(
            self.client.put(f"/api/playlist-folders/{a['id']}/playlists/{self.foreign.id}", headers=h).status_code,
            404,
        )

        res = self.client.delete(f"/api/playlist-folders/{b['id']}/playlists/{self.mine.id}", headers=h)
        self.assertEqual(res.json()["playlist_ids"], [])
        self.assertEqual(
            self.client.delete(f"/api/playlist-folders/{b['id']}/playlists/{self.mine.id}", headers=h).status_code,
            404,
        )

    def test_reorder_playlists_inside_folder(self) -> None:
        h = self._headers(self.owner)
        a = self._create("A")
        for playlist in (self.mine, self.other, self.shared):
            res = self.client.put(
                f"/api/playlist-folders/{a['id']}/playlists/{playlist.id}", headers=h
            )
            self.assertEqual(res.status_code, 200, res.text)

        wanted = [self.shared.id, self.mine.id, self.other.id]
        res = self.client.put(
            f"/api/playlist-folders/{a['id']}/order", json={"playlist_ids": wanted}, headers=h
        )
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["playlist_ids"], wanted)
        listed = {f["id"]: f for f in self.client.get("/api/playlist-folders", headers=h).json()}
        self.assertEqual(listed[a["id"]]["playlist_ids"], wanted)

        # Incomplete, duplicated or foreign ids are rejected; the order stays.
        for bad in (
            [self.shared.id, self.mine.id],
            [self.shared.id, self.mine.id, self.mine.id],
            [self.shared.id, self.mine.id, self.other.id, self.foreign.id],
        ):
            res = self.client.put(
                f"/api/playlist-folders/{a['id']}/order", json={"playlist_ids": bad}, headers=h
            )
            self.assertEqual(res.status_code, 400, bad)
        listed = {f["id"]: f for f in self.client.get("/api/playlist-folders", headers=h).json()}
        self.assertEqual(listed[a["id"]]["playlist_ids"], wanted)

        # Another user's folder is not reachable.
        self.assertEqual(
            self.client.put(
                f"/api/playlist-folders/{a['id']}/order",
                json={"playlist_ids": wanted},
                headers=self._headers(self.outsider),
            ).status_code,
            404,
        )

    def test_delete_folder_keeps_playlists(self) -> None:
        h = self._headers(self.owner)
        a = self._create("A")
        self.client.put(f"/api/playlist-folders/{a['id']}/playlists/{self.mine.id}", headers=h)
        self.assertEqual(self.client.delete(f"/api/playlist-folders/{a['id']}", headers=h).status_code, 204)
        self.assertEqual(self.client.get("/api/playlist-folders", headers=h).json(), [])
        self.db.expire_all()
        self.assertIsNotNone(self.db.get(Playlist, self.mine.id))
        self.assertEqual(self.db.scalars(select(PlaylistFolderEntry)).all(), [])
        listed = self.client.get("/api/playlists", headers=h).json()
        self.assertIn(self.mine.id, [p["id"] for p in listed])

    def test_playlist_removal_paths_detach_entries(self) -> None:
        h = self._headers(self.owner)
        a = self._create("A")
        for pl in (self.mine, self.shared):
            self.client.put(f"/api/playlist-folders/{a['id']}/playlists/{pl.id}", headers=h)

        # Leaving a shared playlist removes it from the leaver's folders.
        self.assertEqual(self.client.post(f"/api/playlists/{self.shared.id}/leave", headers=h).status_code, 204)
        # Deleting an owned playlist removes it from folders.
        self.assertEqual(self.client.delete(f"/api/playlists/{self.mine.id}", headers=h).status_code, 204)
        res = self.client.get("/api/playlist-folders", headers=h)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()[0]["playlist_ids"], [])

    def test_account_deletion_purges_folders(self) -> None:
        h = self._headers(self.owner)
        a = self._create("A")
        self.client.put(f"/api/playlist-folders/{a['id']}/playlists/{self.mine.id}", headers=h)
        # The other account's own folder (holding its own playlist) must survive.
        cf = self._create("Collab", self.collab)
        self.client.put(
            f"/api/playlist-folders/{cf['id']}/playlists/{self.shared.id}", headers=self._headers(self.collab)
        )
        owner_id = self.owner.id
        collab_headers = self._headers(self.collab)
        self.assertEqual(self.client.delete("/api/me", headers=h).status_code, 204)
        self.db.expire_all()
        self.assertEqual(
            self.db.scalars(select(PlaylistFolder).where(PlaylistFolder.user_id == owner_id)).all(), []
        )
        self.assertEqual(
            self.db.scalars(select(PlaylistFolderEntry).where(PlaylistFolderEntry.user_id == owner_id)).all(),
            [],
        )
        res = self.client.get("/api/playlist-folders", headers=collab_headers)
        self.assertEqual(res.json()[0]["playlist_ids"], [self.shared.id])

    def test_stale_entry_fails_loudly(self) -> None:
        a = self._create("A")
        self.db.add(
            PlaylistFolderEntry(folder_id=a["id"], user_id=self.owner.id, playlist_id=self.foreign.id)
        )
        self.db.commit()
        client = TestClient(app, raise_server_exceptions=True)
        with self.assertRaisesRegex(RuntimeError, "no longer in the user's library"):
            client.get("/api/playlist-folders", headers=self._headers(self.owner))


if __name__ == "__main__":
    unittest.main()
