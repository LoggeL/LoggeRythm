"""Account follows, "An Freund:in senden" and the "Gesendet an dich" inbox."""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.auth import create_token
from app.db.models import InboxItem, Playlist, User, UserFollow
from app.db.session import Base, get_db
from app.main import app
from app.services import connect_hub

TRACK = {
    "id": "3135556",
    "title": "Harder, Better, Faster, Stronger",
    "artist": "Daft Punk",
    "artist_id": "27",
    "album": "Discovery",
    "album_id": "302127",
    "cover": "https://example.test/cover.jpg",
    "duration_sec": 224,
}


class SendToFriendTests(unittest.TestCase):
    def setUp(self) -> None:
        connect_hub.hub.reset_for_tests()
        self.tmp = tempfile.TemporaryDirectory()
        self.engine = create_engine(
            f"sqlite:///{Path(self.tmp.name) / 'inbox.db'}",
            connect_args={"check_same_thread": False},
        )
        Base.metadata.create_all(self.engine)
        self.SessionFactory = sessionmaker(
            bind=self.engine, autoflush=False, autocommit=False, expire_on_commit=False
        )
        with self.SessionFactory() as db:
            self.alice = User(email="a@example.test", password_hash="x", display_name="Alice", is_approved=True)
            self.bob = User(email="b@example.test", password_hash="x", display_name="Bob", is_approved=True)
            self.carol = User(email="c@example.test", password_hash="x", display_name="Carol", is_approved=True)
            db.add_all([self.alice, self.bob, self.carol])
            db.commit()
            self.public_pl = Playlist(user_id=self.alice.id, name="Offen", is_public=True)
            db.add(self.public_pl)
            db.commit()

        def override_db():
            s = self.SessionFactory()
            try:
                yield s
            finally:
                s.close()

        app.dependency_overrides[get_db] = override_db
        self.client = TestClient(app)
        self.h = {
            u.id: {"Cookie": f"sf_session={create_token(u.id)}"}
            for u in (self.alice, self.bob, self.carol)
        }

    def tearDown(self) -> None:
        app.dependency_overrides.pop(get_db, None)
        self.engine.dispose()
        self.tmp.cleanup()

    def _send(self, sender: User, recipients: list[int], **item) -> object:
        body = {"recipient_ids": recipients, **item}
        return self.client.post("/api/inbox", json=body, headers=self.h[sender.id])

    def _track_item(self, message: str | None = None) -> dict:
        return {
            "item_type": "track",
            "item_id": TRACK["id"],
            "title": TRACK["title"],
            "subtitle": TRACK["artist"],
            "cover_url": TRACK["cover"],
            "track": TRACK,
            "message": message,
        }

    def test_follow_makes_friends_in_both_directions(self) -> None:
        resp = self.client.put(f"/api/users/{self.bob.id}/follow", headers=self.h[self.alice.id])
        self.assertEqual(resp.status_code, 204, resp.text)
        # Idempotent.
        self.client.put(f"/api/users/{self.bob.id}/follow", headers=self.h[self.alice.id])
        with self.SessionFactory() as db:
            self.assertEqual(len(db.scalars(select(UserFollow)).all()), 1)

        alice_friends = self.client.get("/api/me/friends", headers=self.h[self.alice.id]).json()
        self.assertEqual(
            alice_friends,
            [{"id": self.bob.id, "display_name": "Bob", "avatar_url": None, "following": True, "follows_you": False}],
        )
        bob_friends = self.client.get("/api/me/friends", headers=self.h[self.bob.id]).json()
        self.assertEqual([(f["id"], f["following"], f["follows_you"]) for f in bob_friends], [(self.alice.id, False, True)])

        self.assertEqual(
            self.client.delete(f"/api/users/{self.bob.id}/follow", headers=self.h[self.alice.id]).status_code,
            204,
        )
        self.assertEqual(self.client.get("/api/me/friends", headers=self.h[self.alice.id]).json(), [])

    def test_cannot_follow_self(self) -> None:
        resp = self.client.put(f"/api/users/{self.alice.id}/follow", headers=self.h[self.alice.id])
        self.assertEqual(resp.status_code, 422)

    def test_send_requires_a_follow_relationship(self) -> None:
        resp = self._send(self.alice, [self.bob.id], **self._track_item())
        self.assertEqual(resp.status_code, 403, resp.text)
        self.assertIn("Bob", resp.json()["detail"])

        # Bob follows Alice: Alice may now send to Bob (follower), Bob to Alice (followee).
        self.client.put(f"/api/users/{self.alice.id}/follow", headers=self.h[self.bob.id])
        self.assertEqual(self._send(self.alice, [self.bob.id], **self._track_item()).status_code, 201)
        self.assertEqual(self._send(self.bob, [self.alice.id], **self._track_item()).status_code, 201)
        # Carol is no friend of Alice: the whole send is refused, nothing is stored.
        resp = self._send(self.alice, [self.bob.id, self.carol.id], **self._track_item())
        self.assertEqual(resp.status_code, 403)
        with self.SessionFactory() as db:
            self.assertEqual(len(db.scalars(select(InboxItem)).all()), 2)

    def test_inbox_lists_playable_track_and_marks_read(self) -> None:
        self.client.put(f"/api/users/{self.bob.id}/follow", headers=self.h[self.alice.id])
        resp = self._send(self.alice, [self.bob.id], **self._track_item("  Hör dir das an!  "))
        self.assertEqual(resp.json(), {"sent": 1})

        self.assertEqual(
            self.client.get("/api/inbox/unread-count", headers=self.h[self.bob.id]).json(),
            {"unread_count": 1},
        )
        inbox = self.client.get("/api/inbox", headers=self.h[self.bob.id]).json()
        self.assertEqual(inbox["unread_count"], 1)
        [entry] = inbox["items"]
        self.assertEqual(entry["sender"]["display_name"], "Alice")
        self.assertEqual(entry["message"], "Hör dir das an!")
        self.assertEqual(entry["track"]["id"], TRACK["id"])
        self.assertFalse(entry["read"])
        # Alice's inbox is empty; she cannot mark Bob's item read.
        self.assertEqual(self.client.get("/api/inbox", headers=self.h[self.alice.id]).json()["items"], [])
        self.assertEqual(
            self.client.post("/api/inbox/read", json={"ids": [entry["id"]]}, headers=self.h[self.alice.id]).status_code,
            404,
        )

        resp = self.client.post("/api/inbox/read", json={"ids": [entry["id"]]}, headers=self.h[self.bob.id])
        self.assertEqual(resp.json(), {"unread_count": 0})
        inbox = self.client.get("/api/inbox", headers=self.h[self.bob.id]).json()
        self.assertTrue(inbox["items"][0]["read"])

    def test_read_all_clears_unread_items_beyond_the_listed_page(self) -> None:
        # Regression: the unread count included items older than the newest page
        # (limit 50), which no client could list and so never mark read.
        self.client.put(f"/api/users/{self.bob.id}/follow", headers=self.h[self.alice.id])
        for _ in range(4):
            self.assertEqual(self._send(self.alice, [self.bob.id], **self._track_item()).status_code, 201)
        page = self.client.get("/api/inbox?limit=2", headers=self.h[self.bob.id]).json()
        self.assertEqual(page["unread_count"], 4)
        newest_listed = max(entry["id"] for entry in page["items"])

        # A later item the client has not seen yet stays unread.
        self.assertEqual(self._send(self.alice, [self.bob.id], **self._track_item()).status_code, 201)

        # Alice cannot use Bob's item id.
        resp = self.client.post(
            "/api/inbox/read-all", json={"up_to_id": newest_listed}, headers=self.h[self.alice.id]
        )
        self.assertEqual(resp.status_code, 404, resp.text)

        resp = self.client.post(
            "/api/inbox/read-all", json={"up_to_id": newest_listed}, headers=self.h[self.bob.id]
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json(), {"unread_count": 1})
        with self.SessionFactory() as db:
            unread = db.scalars(
                select(InboxItem.id).where(
                    InboxItem.recipient_id == self.bob.id, InboxItem.read_at.is_(None)
                )
            ).all()
        self.assertEqual(len(unread), 1)
        self.assertGreater(unread[0], newest_listed)

        resp = self.client.post("/api/inbox/read-all", json={"up_to_id": 0}, headers=self.h[self.bob.id])
        self.assertEqual(resp.status_code, 422, resp.text)

    def test_playlist_send_is_refused_with_a_named_reason(self) -> None:
        self.client.put(f"/api/users/{self.bob.id}/follow", headers=self.h[self.alice.id])
        item = {"item_type": "playlist", "subtitle": "Alice", "title": "Offen"}
        resp = self._send(self.alice, [self.bob.id], item_id=str(self.public_pl.id), **item)
        self.assertEqual(resp.status_code, 422, resp.text)
        self.assertIn("Playlists können nicht mehr", resp.text)
        with self.SessionFactory() as db:
            self.assertEqual(db.scalars(select(InboxItem)).all(), [])

    def test_playlist_received_earlier_still_lists(self) -> None:
        with self.SessionFactory() as db:
            db.add(
                InboxItem(
                    sender_id=self.alice.id,
                    recipient_id=self.bob.id,
                    item_type="playlist",
                    item_id=str(self.public_pl.id),
                    title="Offen",
                    subtitle="Alice",
                )
            )
            db.commit()
        resp = self.client.get("/api/inbox", headers=self.h[self.bob.id])
        self.assertEqual(resp.status_code, 200, resp.text)
        [entry] = resp.json()["items"]
        self.assertEqual(
            (entry["item_type"], entry["item_id"], entry["title"], entry["track"]),
            ("playlist", str(self.public_pl.id), "Offen", None),
        )
        self.assertEqual(resp.json()["unread_count"], 1)

    def test_track_payload_must_match(self) -> None:
        self.client.put(f"/api/users/{self.bob.id}/follow", headers=self.h[self.alice.id])
        item = self._track_item()
        item["track"] = None
        self.assertEqual(self._send(self.alice, [self.bob.id], **item).status_code, 422)
        album = {"item_type": "album", "item_id": "abc", "title": "Discovery"}
        self.assertEqual(self._send(self.alice, [self.bob.id], **album).status_code, 422)

    def test_account_deletion_removes_follows_and_inbox(self) -> None:
        self.client.put(f"/api/users/{self.bob.id}/follow", headers=self.h[self.alice.id])
        self._send(self.alice, [self.bob.id], **self._track_item())
        resp = self.client.delete("/api/me", headers=self.h[self.alice.id])
        self.assertEqual(resp.status_code, 204, resp.text)
        with self.SessionFactory() as db:
            self.assertEqual(db.scalars(select(InboxItem)).all(), [])
            self.assertEqual(db.scalars(select(UserFollow)).all(), [])


if __name__ == "__main__":
    unittest.main()
