"""Saved albums ("Gespeicherte Alben"): CRUD, idempotency, sorting, isolation, purge."""
from __future__ import annotations

import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

from fastapi import Response
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import create_token
from app.config import SESSION_COOKIE
from app.db.models import SavedAlbum, User
from app.db.session import Base, get_db
from app.main import app
from app.routers import profile


def _album(title: str, artist: str = "Artist", **extra) -> dict:
    body = {
        "title": title,
        "artist": artist,
        "artist_id": "27",
        "cover": f"https://cdn.example.test/{title}.jpg",
        "release_date": "2020-01-31",
        "track_count": 12,
    }
    body.update(extra)
    return body


class SavedAlbumsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine(
            "sqlite+pysqlite:///:memory:",
            future=True,
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(self.engine)
        self.db = Session(self.engine)
        self.alice = self._user("alice@example.com", "Alice")
        self.bob = self._user("bob@example.com", "Bob")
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

    def _save(self, album_id: str, body: dict, user: User | None = None) -> None:
        res = self.client.put(
            f"/api/me/albums/{album_id}", json=body, headers=self._headers(user or self.alice)
        )
        self.assertEqual(res.status_code, 204, res.text)

    def _list(self, user: User | None = None, sort: str | None = None) -> list[dict]:
        url = "/api/me/albums" + (f"?sort={sort}" if sort else "")
        res = self.client.get(url, headers=self._headers(user or self.alice))
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    def test_requires_auth(self) -> None:
        self.assertEqual(self.client.get("/api/me/albums").status_code, 401)
        self.assertEqual(self.client.get("/api/me/albums/contains?ids=1").status_code, 401)
        self.assertEqual(self.client.put("/api/me/albums/1", json=_album("A")).status_code, 401)
        self.assertEqual(self.client.delete("/api/me/albums/1").status_code, 401)

    def test_put_get_contains_delete_roundtrip(self) -> None:
        self._save("302127", _album("Discovery", "Daft Punk"))
        listed = self._list()
        self.assertEqual(len(listed), 1)
        item = listed[0]
        self.assertEqual(item["id"], "302127")
        self.assertEqual(item["title"], "Discovery")
        self.assertEqual(item["artist"], "Daft Punk")
        self.assertEqual(item["artist_id"], "27")
        self.assertEqual(item["cover"], "https://cdn.example.test/Discovery.jpg")
        self.assertEqual(item["release_date"], "2020-01-31")
        self.assertEqual(item["track_count"], 12)
        self.assertIn("saved_at", item)

        res = self.client.get(
            "/api/me/albums/contains?ids=302127,999", headers=self._headers(self.alice)
        )
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {"302127": True, "999": False})

        res = self.client.delete("/api/me/albums/302127", headers=self._headers(self.alice))
        self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual(self._list(), [])
        res = self.client.get("/api/me/albums/contains?ids=302127", headers=self._headers(self.alice))
        self.assertEqual(res.json(), {"302127": False})

    def test_contains_without_ids_is_empty(self) -> None:
        res = self.client.get("/api/me/albums/contains", headers=self._headers(self.alice))
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {})

    def test_put_and_delete_are_idempotent(self) -> None:
        self._save("1", _album("Old title"))
        self._save("1", _album("New title", cover=""))
        listed = self._list()
        self.assertEqual(len(listed), 1)
        self.assertEqual(listed[0]["title"], "New title")
        self.assertEqual(listed[0]["cover"], "")
        self.assertEqual(
            int(self.db.scalar(select(func.count()).select_from(SavedAlbum)) or 0), 1
        )

        for _ in range(2):
            res = self.client.delete("/api/me/albums/1", headers=self._headers(self.alice))
            self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual(self._list(), [])

    def test_sorting(self) -> None:
        self._save("1", _album("beta", "Zed"))
        self._save("2", _album("Alpha", "mike"))
        self._save("3", _album("Gamma", "Anna"))
        base = datetime(2026, 1, 1)
        for offset, album_id in enumerate(["1", "2", "3"]):
            row = self.db.scalar(select(SavedAlbum).where(SavedAlbum.album_id == album_id))
            row.created_at = base + timedelta(minutes=offset)
        self.db.commit()

        self.assertEqual([a["id"] for a in self._list()], ["3", "2", "1"])
        self.assertEqual([a["id"] for a in self._list(sort="recent")], ["3", "2", "1"])
        self.assertEqual([a["id"] for a in self._list(sort="alpha")], ["2", "1", "3"])
        self.assertEqual([a["id"] for a in self._list(sort="artist")], ["3", "2", "1"])

        res = self.client.get("/api/me/albums?sort=bogus", headers=self._headers(self.alice))
        self.assertEqual(res.status_code, 422, res.text)

    def test_users_are_isolated(self) -> None:
        self._save("10", _album("Alice album"), user=self.alice)
        self._save("20", _album("Bob album"), user=self.bob)
        self.assertEqual([a["id"] for a in self._list(user=self.alice)], ["10"])
        self.assertEqual([a["id"] for a in self._list(user=self.bob)], ["20"])

        res = self.client.get("/api/me/albums/contains?ids=10,20", headers=self._headers(self.bob))
        self.assertEqual(res.json(), {"10": False, "20": True})

        # Bob deleting Alice's album id must not touch Alice's row.
        res = self.client.delete("/api/me/albums/10", headers=self._headers(self.bob))
        self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual([a["id"] for a in self._list(user=self.alice)], ["10"])

    def test_invalid_album_id_is_rejected(self) -> None:
        h = self._headers(self.alice)
        res = self.client.put("/api/me/albums/abc", json=_album("X"), headers=h)
        self.assertEqual(res.status_code, 422, res.text)
        self.assertIn("Ungültige Album-ID", res.json()["detail"])
        res = self.client.delete("/api/me/albums/12a", headers=h)
        self.assertEqual(res.status_code, 422, res.text)
        res = self.client.get("/api/me/albums/contains?ids=1,x", headers=h)
        self.assertEqual(res.status_code, 422, res.text)
        self.assertEqual(self._list(), [])

    def test_invalid_body_is_rejected(self) -> None:
        h = self._headers(self.alice)
        res = self.client.put("/api/me/albums/1", json=_album(""), headers=h)
        self.assertEqual(res.status_code, 422, res.text)
        res = self.client.put("/api/me/albums/1", json=_album("x" * 501), headers=h)
        self.assertEqual(res.status_code, 422, res.text)
        res = self.client.put("/api/me/albums/1", json=_album("A", track_count=-1), headers=h)
        self.assertEqual(res.status_code, 422, res.text)

    def test_contains_rejects_more_than_100_ids(self) -> None:
        h = self._headers(self.alice)
        ids = ",".join(str(i) for i in range(1, 102))
        res = self.client.get(f"/api/me/albums/contains?ids={ids}", headers=h)
        self.assertEqual(res.status_code, 422, res.text)
        self.assertIn("höchstens 100", res.json()["detail"])
        ids = ",".join(str(i) for i in range(1, 101))
        res = self.client.get(f"/api/me/albums/contains?ids={ids}", headers=h)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(len(res.json()), 100)

    def test_account_deletion_removes_saved_albums(self) -> None:
        self._save("10", _album("Alice album"), user=self.alice)
        self._save("11", _album("Alice album 2"), user=self.alice)
        self._save("20", _album("Bob album"), user=self.bob)
        alice_id = self.alice.id

        with (
            patch.object(profile, "_remove_playlist_cover_files"),
            patch.object(profile, "_remove_avatar_files"),
        ):
            profile.delete_me(response=Response(), user=self.alice, db=self.db)

        self.db.expire_all()
        self.assertIsNone(self.db.get(User, alice_id))
        remaining = self.db.scalars(select(SavedAlbum.album_id)).all()
        self.assertEqual(remaining, ["20"])
        self.assertEqual(
            self.db.scalar(
                select(func.count()).select_from(SavedAlbum).where(SavedAlbum.user_id == alice_id)
            ),
            0,
        )


if __name__ == "__main__":
    unittest.main()
