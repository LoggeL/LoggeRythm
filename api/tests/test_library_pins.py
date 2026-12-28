"""„Angeheftet“: library pins CRUD, limit, ordering and cleanup on every removal path."""
from __future__ import annotations

import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import delete, select
from sqlalchemy.orm import Session, sessionmaker

from support import memory_engine, use_sessions
from app.auth import create_token
from app.config import SESSION_COOKIE
from app.db.models import (
    FollowedArtist,
    LibraryPin,
    Like,
    Playlist,
    PlaylistCollaborator,
    PlaylistFolder,
    PlaylistTrack,
    SavedAlbum,
    User,
)
from app.main import app
from app.routers import library_pins as pins_router
from app.schemas.library_pin import MAX_LIBRARY_PINS
from app.services.library_pins import unpin


class LibraryPinTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = memory_engine()
        self.db = Session(self.engine)
        self.alice = self._user("alice@example.com", "Alice")
        self.bob = self._user("bob@example.com", "Bob")
        self.eve = self._user("eve@example.com", "Eve")
        self.mine = Playlist(user_id=self.alice.id, name="Morgens", cover_url="/c/1.jpg")
        self.shared = Playlist(user_id=self.bob.id, name="Roadtrip", is_collaborative=True)
        self.foreign = Playlist(user_id=self.eve.id, name="Eves Liste", is_public=True)
        self.db.add_all([self.mine, self.shared, self.foreign])
        self.db.flush()
        self.db.add(PlaylistCollaborator(playlist_id=self.shared.id, user_id=self.alice.id))
        self.db.add_all(
            [
                PlaylistTrack(playlist_id=self.mine.id, deezer_id="1", position=0),
                PlaylistTrack(playlist_id=self.mine.id, deezer_id="2", position=1),
            ]
        )
        self.folder = PlaylistFolder(user_id=self.alice.id, name="Sport", position=0)
        self.db.add(self.folder)
        self.db.add(
            SavedAlbum(
                user_id=self.alice.id,
                album_id="302127",
                title="Discovery",
                artist="Daft Punk",
                artist_id="27",
                cover_url="https://cdn.example.test/discovery.jpg",
                track_count=14,
            )
        )
        self.db.add(
            FollowedArtist(
                user_id=self.alice.id,
                artist_id="27",
                name="Daft Punk",
                picture_url="https://cdn.example.test/dp.jpg",
            )
        )
        self.db.add_all(
            [
                Like(user_id=self.alice.id, deezer_id="10"),
                Like(user_id=self.alice.id, deezer_id="11"),
                Like(user_id=self.alice.id, deezer_id="12"),
            ]
        )
        self.db.commit()

        SessionTesting = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)

        use_sessions(self, SessionTesting)
        self.client = TestClient(app)  # no context manager: skip app startup

    def tearDown(self) -> None:
        self.db.close()
        self.engine.dispose()

    def _user(self, email: str, name: str) -> User:
        user = User(email=email, password_hash="unused", display_name=name, is_approved=True)
        self.db.add(user)
        self.db.flush()
        return user

    def _headers(self, user: User | None = None) -> dict[str, str]:
        return {"Cookie": f"{SESSION_COOKIE}={create_token((user or self.alice).id)}"}

    def _pin(self, kind: str, item_id: str | int, user: User | None = None):
        return self.client.put(
            f"/api/me/library/pins/{kind}/{item_id}", headers=self._headers(user)
        )

    def _list(self, user: User | None = None) -> list[dict]:
        res = self.client.get("/api/me/library/pins", headers=self._headers(user))
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    def _keys(self, user: User | None = None) -> list[tuple[str, str]]:
        return [(pin["kind"], pin["item_id"]) for pin in self._list(user)]

    def _stored_pins(self) -> list[LibraryPin]:
        self.db.expire_all()
        return list(self.db.scalars(select(LibraryPin)).all())

    def test_requires_auth(self) -> None:
        self.assertEqual(self.client.get("/api/me/library/pins").status_code, 401)

    def test_pin_every_kind_resolves_snapshots_in_order(self) -> None:
        for kind, item_id in (
            ("playlist", self.mine.id),
            ("folder", self.folder.id),
            ("album", "302127"),
            ("artist", "27"),
            ("liked", "liked"),
        ):
            res = self._pin(kind, item_id)
            self.assertEqual(res.status_code, 200, res.text)
        pins = self._list()
        self.assertEqual(
            [(p["kind"], p["item_id"], p["position"]) for p in pins],
            [
                ("playlist", str(self.mine.id), 0),
                ("folder", str(self.folder.id), 1),
                ("album", "302127", 2),
                ("artist", "27", 3),
                ("liked", "liked", 4),
            ],
        )
        by_kind = {p["kind"]: p for p in pins}
        self.assertEqual(
            (by_kind["playlist"]["title"], by_kind["playlist"]["subtitle"]),
            ("Morgens", "Alice"),
        )
        self.assertEqual(by_kind["playlist"]["cover"], "/c/1.jpg")
        self.assertEqual(by_kind["playlist"]["item_count"], 2)
        self.assertEqual(by_kind["folder"]["title"], "Sport")
        self.assertEqual(by_kind["folder"]["item_count"], 0)
        self.assertEqual(
            (by_kind["album"]["title"], by_kind["album"]["subtitle"], by_kind["album"]["item_count"]),
            ("Discovery", "Daft Punk", 14),
        )
        self.assertEqual(by_kind["artist"]["cover"], "https://cdn.example.test/dp.jpg")
        self.assertIsNone(by_kind["artist"]["item_count"])
        self.assertEqual(by_kind["liked"]["item_count"], 3)

        # Pins are private to the account.
        self.assertEqual(self._list(self.bob), [])

    def test_pin_is_idempotent_and_unpin_keeps_order(self) -> None:
        self._pin("playlist", self.mine.id)
        self._pin("album", "302127")
        self._pin("liked", "liked")
        again = self._pin("playlist", self.mine.id)
        self.assertEqual(again.status_code, 200)
        self.assertEqual(len(again.json()), 3)

        res = self.client.delete("/api/me/library/pins/album/302127", headers=self._headers())
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(
            [(p["kind"], p["position"]) for p in res.json()],
            [("playlist", 0), ("liked", 1)],
        )
        # Unpinning something that is not pinned is a no-op, not an error.
        res = self.client.delete("/api/me/library/pins/album/302127", headers=self._headers())
        self.assertEqual(res.status_code, 200)
        # The album itself stays saved.
        self.db.expire_all()
        self.assertIsNotNone(
            self.db.scalar(select(SavedAlbum).where(SavedAlbum.album_id == "302127"))
        )
        # A new pin goes to the end.
        self._pin("album", "302127")
        self.assertEqual(
            self._keys(),
            [("playlist", str(self.mine.id)), ("liked", "liked"), ("album", "302127")],
        )

    def test_limit_of_eight_pins(self) -> None:
        extra = [Playlist(user_id=self.alice.id, name=f"P{i}") for i in range(8)]
        self.db.add_all(extra)
        self.db.commit()
        for pl in extra:
            self.assertEqual(self._pin("playlist", pl.id).status_code, 200)
        res = self._pin("liked", "liked")
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.json()["detail"], "Du kannst höchstens 8 Einträge anheften")
        # Re-pinning an already pinned item is still fine at the limit.
        self.assertEqual(self._pin("playlist", extra[0].id).status_code, 200)
        self.assertEqual(len(self._list()), 8)

    def test_reorder_requires_exact_set(self) -> None:
        self._pin("playlist", self.mine.id)
        self._pin("artist", "27")
        self._pin("liked", "liked")
        h = self._headers()
        url = "/api/me/library/pins/order"
        missing = self.client.put(
            url,
            json={"pins": [{"kind": "artist", "item_id": "27"}, {"kind": "liked", "item_id": "liked"}]},
            headers=h,
        )
        self.assertEqual(missing.status_code, 409)
        duplicate = self.client.put(
            url,
            json={
                "pins": [
                    {"kind": "artist", "item_id": "27"},
                    {"kind": "artist", "item_id": "27"},
                    {"kind": "liked", "item_id": "liked"},
                ]
            },
            headers=h,
        )
        self.assertEqual(duplicate.status_code, 409)
        unknown = self.client.put(
            url,
            json={
                "pins": [
                    {"kind": "artist", "item_id": "27"},
                    {"kind": "liked", "item_id": "liked"},
                    {"kind": "album", "item_id": "302127"},
                ]
            },
            headers=h,
        )
        self.assertEqual(unknown.status_code, 409)
        self.assertEqual(
            self._keys(),
            [("playlist", str(self.mine.id)), ("artist", "27"), ("liked", "liked")],
        )

        ok = self.client.put(
            url,
            json={
                "pins": [
                    {"kind": "liked", "item_id": "liked"},
                    {"kind": "playlist", "item_id": str(self.mine.id)},
                    {"kind": "artist", "item_id": "27"},
                ]
            },
            headers=h,
        )
        self.assertEqual(ok.status_code, 200, ok.text)
        self.assertEqual(
            [(p["kind"], p["position"]) for p in ok.json()],
            [("liked", 0), ("playlist", 1), ("artist", 2)],
        )
        self.assertEqual(self._keys()[0], ("liked", "liked"))

    def test_targets_outside_the_library_are_404(self) -> None:
        cases = [
            ("playlist", self.foreign.id),  # public, but not in Alice's library
            ("playlist", 999999),
            ("folder", 999999),
            ("album", "1"),
            ("artist", "1"),
        ]
        for kind, item_id in cases:
            res = self._pin(kind, item_id)
            self.assertEqual(res.status_code, 404, (kind, item_id, res.text))
            self.assertIn(str(item_id), res.json()["detail"])
        # Another user's folder is not Alice's either.
        bob_folder = PlaylistFolder(user_id=self.bob.id, name="Bobs", position=0)
        self.db.add(bob_folder)
        self.db.commit()
        self.assertEqual(self._pin("folder", bob_folder.id).status_code, 404)
        self.assertIn("Ordner", self._pin("folder", bob_folder.id).json()["detail"])
        self.assertEqual(self._stored_pins(), [])

    def test_invalid_ids_are_422(self) -> None:
        for kind in ("playlist", "folder"):
            self.assertEqual(self._pin(kind, str(2**63)).status_code, 422)
        self.assertEqual(self._pin("liked", "other").status_code, 422)
        self.assertEqual(self._pin("playlist", "abc").status_code, 422)
        self.assertEqual(self._pin("song", "1").status_code, 422)

    def test_collaborator_can_pin_shared_playlist(self) -> None:
        res = self._pin("playlist", self.shared.id)
        self.assertEqual(res.status_code, 200, res.text)
        pin = res.json()[0]
        self.assertEqual((pin["title"], pin["subtitle"]), ("Roadtrip", "Bob"))

    def test_owner_without_display_name_does_not_break_the_pin_list(self) -> None:
        self.bob.display_name = None
        self.db.commit()
        self.assertEqual(self._pin("liked", "liked").status_code, 200)
        response = self._pin("playlist", self.shared.id)
        self.assertEqual(response.status_code, 200, response.text)
        pins = self._list()
        self.assertEqual([pin["kind"] for pin in pins], ["liked", "playlist"])
        self.assertEqual(pins[1]["subtitle"], "")
        self.assertNotIn(self.bob.email, response.text)

    def test_playlist_delete_unpins_for_owner_and_collaborators(self) -> None:
        self._pin("playlist", self.shared.id)  # Alice, collaborator
        self._pin("playlist", self.shared.id, self.bob)  # Bob, owner
        res = self.client.delete(f"/api/playlists/{self.shared.id}", headers=self._headers(self.bob))
        self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual(self._stored_pins(), [])
        self.assertEqual(self._list(), [])
        self.assertEqual(self._list(self.bob), [])

    def test_leaving_a_shared_playlist_unpins_it(self) -> None:
        self._pin("playlist", self.shared.id)
        self._pin("playlist", self.shared.id, self.bob)
        res = self.client.post(f"/api/playlists/{self.shared.id}/leave", headers=self._headers())
        self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual(self._list(), [])
        # The owner's own pin is untouched.
        self.assertEqual(self._keys(self.bob), [("playlist", str(self.shared.id))])

    def test_removed_collaborator_loses_the_pin(self) -> None:
        self._pin("playlist", self.shared.id)
        res = self.client.delete(
            f"/api/playlists/{self.shared.id}/collaborators/{self.alice.id}",
            headers=self._headers(self.bob),
        )
        self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual(self._list(), [])

    def test_folder_delete_unpins_it(self) -> None:
        self._pin("folder", self.folder.id)
        res = self.client.delete(f"/api/playlist-folders/{self.folder.id}", headers=self._headers())
        self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual(self._list(), [])

    def test_album_unsave_unpins_it(self) -> None:
        self._pin("album", "302127")
        res = self.client.delete("/api/me/albums/302127", headers=self._headers())
        self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual(self._list(), [])

    def test_artist_unfollow_unpins_it(self) -> None:
        self._pin("artist", "27")
        res = self.client.delete("/api/me/following/artists/27", headers=self._headers())
        self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual(self._list(), [])

    def test_account_deletion_purges_pins_and_collaborator_pins(self) -> None:
        self._pin("playlist", self.mine.id)
        self._pin("liked", "liked")
        self.db.add(PlaylistCollaborator(playlist_id=self.mine.id, user_id=self.bob.id))
        self.db.commit()
        self._pin("playlist", self.mine.id, self.bob)
        self._pin("playlist", self.shared.id, self.bob)
        res = self.client.delete("/api/me", headers=self._headers())
        self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual(
            [(pin.user_id, pin.kind, pin.item_id) for pin in self._stored_pins()],
            [(self.bob.id, "playlist", str(self.shared.id))],
        )
        self.assertEqual(self._keys(self.bob), [("playlist", str(self.shared.id))])

    def test_orphaned_pin_is_deleted_and_logged_on_read(self) -> None:
        self._pin("artist", "27")
        self.db.add(LibraryPin(user_id=self.alice.id, kind="album", item_id="555", position=0))
        self.db.commit()
        with self.assertLogs("app.routers.library_pins", level="ERROR") as logs:
            keys = self._keys()
        self.assertEqual(keys, [("artist", "27")])
        self.assertEqual(len(logs.output), 1)
        self.assertRegex(
            logs.output[0],
            rf"orphaned library pin \d+ of user {self.alice.id}: album '555' .*did not unpin",
        )
        self.assertEqual(
            [(pin.kind, pin.item_id) for pin in self._stored_pins()], [("artist", "27")]
        )
        # Recovered: the next read is clean and quiet.
        with self.assertNoLogs("app.routers.library_pins", level="ERROR"):
            self.assertEqual(self._keys(), [("artist", "27")])

    def test_pin_removed_with_its_target_between_reads_is_not_an_orphan(self) -> None:
        self._pin("album", "302127")
        real = pins_router.resolve_targets
        calls = 0

        def unsave_then_resolve(db, user, refs):
            nonlocal calls
            calls += 1
            if calls == 1:
                # A concurrent unsave commits target and pin removal together
                # after the listing read the pins but before it read targets.
                with Session(self.engine) as other:
                    other.execute(delete(SavedAlbum).where(SavedAlbum.album_id == "302127"))
                    unpin(other, "album", ["302127"], user_id=self.alice.id)
                    other.commit()
            return real(db, user, refs)

        with (
            patch.object(pins_router, "resolve_targets", side_effect=unsave_then_resolve),
            self.assertNoLogs("app.routers.library_pins", level="ERROR"),
        ):
            self.assertEqual(self._list(), [])
        self.assertEqual(self._stored_pins(), [])

    def test_reused_row_id_does_not_remove_a_new_pin_during_cleanup(self) -> None:
        self._pin("album", "302127")
        real = pins_router.resolve_targets
        replaced = False

        def replace_then_resolve(db, user, refs):
            nonlocal replaced
            if not replaced:
                replaced = True
                with Session(self.engine) as other:
                    old_id = other.scalar(select(LibraryPin.id))
                    other.execute(delete(SavedAlbum).where(SavedAlbum.album_id == "302127"))
                    unpin(other, "album", ["302127"], user_id=self.alice.id)
                    other.add(LibraryPin(id=old_id, user_id=self.alice.id, kind="artist",
                                         item_id="27", position=0))
                    other.commit()
            return real(db, user, refs)

        with (
            patch.object(pins_router, "resolve_targets", side_effect=replace_then_resolve),
            self.assertNoLogs("app.routers.library_pins", level="ERROR"),
        ):
            self.assertEqual(self._keys(), [("artist", "27")])
        self.assertEqual(self._keys(), [("artist", "27")])

    def test_unrepresentable_legacy_folder_id_is_handled_as_an_orphan(self) -> None:
        self.db.add(LibraryPin(user_id=self.alice.id, kind="folder", item_id="9" * 32, position=0))
        self.db.commit()
        with self.assertLogs("app.routers.library_pins", level="ERROR"):
            self.assertEqual(self._keys(), [])
        self.assertEqual(self._stored_pins(), [])

    def test_target_removed_between_check_and_insert_is_404_not_an_orphan(self) -> None:
        real = pins_router.resolve_targets
        calls = 0

        def resolve_then_unsave(db, user, refs):
            nonlocal calls
            calls += 1
            found = real(db, user, refs)
            if calls == 1:
                # The unsave commits right after pin_item's existence check.
                with Session(self.engine) as other:
                    other.execute(delete(SavedAlbum).where(SavedAlbum.album_id == "302127"))
                    unpin(other, "album", ["302127"], user_id=self.alice.id)
                    other.commit()
            return found

        with patch.object(pins_router, "resolve_targets", side_effect=resolve_then_unsave):
            res = self._pin("album", "302127")
        self.assertEqual(res.status_code, 404, res.text)
        self.assertIn("nicht in deiner Bibliothek", res.json()["detail"])
        self.assertEqual(calls, 2)
        self.assertEqual(self._stored_pins(), [])
        with self.assertNoLogs("app.routers.library_pins", level="ERROR"):
            self.assertEqual(self._list(), [])

    def test_concurrent_pin_cannot_exceed_the_limit(self) -> None:
        playlists = [
            Playlist(user_id=self.alice.id, name=f"P{index}")
            for index in range(MAX_LIBRARY_PINS - 1)
        ]
        self.db.add_all(playlists)
        self.db.commit()
        for pl in playlists:
            self.assertEqual(self._pin("playlist", pl.id).status_code, 200)
        real = pins_router.resolve_targets
        calls = 0

        def resolve_then_pin_elsewhere(db, user, refs):
            nonlocal calls
            calls += 1
            found = real(db, user, refs)
            if calls == 1:
                with Session(self.engine) as other:
                    other.add(LibraryPin(
                        user_id=self.alice.id, kind="liked", item_id="liked", position=99,
                    ))
                    other.commit()
            return found

        with patch.object(pins_router, "resolve_targets", side_effect=resolve_then_pin_elsewhere):
            res = self._pin("artist", "27")
        self.assertEqual(res.status_code, 409, res.text)
        self.assertEqual(len(self._stored_pins()), MAX_LIBRARY_PINS)


if __name__ == "__main__":
    unittest.main()
