"""Private listening session: no play history, hidden from friends activity, 6 h expiry."""
from __future__ import annotations

import asyncio
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker

from app.auth import create_token
from app.db.models import Play, PrivateSessionInterval, User
from app.db.session import Base, get_db
from app.main import app
from app.routers import profile
from app.schemas.connect import RegisterMessage
from app.services import connect_hub
from app.services import private_session

_TRACK = {"id": "4242", "title": "Secret Song", "artist": "Nobody"}


class _DummySocket:
    async def send_json(self, _payload: dict) -> None:
        return None

    async def close(self, code: int = 1000, reason: str = "") -> None:
        return None


class PrivateSessionTests(unittest.TestCase):
    def setUp(self) -> None:
        connect_hub.hub.reset_for_tests()
        self.addCleanup(connect_hub.hub.reset_for_tests)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.engine = create_engine(
            f"sqlite:///{Path(self.tmp.name) / 'private.db'}",
            connect_args={"check_same_thread": False},
        )
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.SessionFactory = sessionmaker(
            bind=self.engine, autoflush=False, autocommit=False, expire_on_commit=False
        )
        with self.SessionFactory() as db:
            self.alice = User(email="alice@example.test", password_hash="x", is_approved=True)
            self.bob = User(
                email="bob@example.test",
                password_hash="x",
                display_name="Bob",
                is_approved=True,
                share_listening_activity=True,
            )
            db.add_all([self.alice, self.bob])
            db.commit()

        def override_db():
            s = self.SessionFactory()
            try:
                yield s
            finally:
                s.close()

        app.dependency_overrides[get_db] = override_db
        self.addCleanup(app.dependency_overrides.pop, get_db, None)
        self.client = TestClient(app)
        self.alice_headers = {"Cookie": f"sf_session={create_token(self.alice.id)}"}
        self.bob_headers = {"Cookie": f"sf_session={create_token(self.bob.id)}"}

    def _bob_play_count(self) -> int:
        with self.SessionFactory() as db:
            return db.scalar(
                select(func.count()).select_from(Play).where(Play.user_id == self.bob.id)
            )

    def _set_private(self, on: bool) -> dict:
        response = self.client.patch(
            "/api/me/settings", json={"private_session": on}, headers=self.bob_headers
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def _post_play(self) -> None:
        response = self.client.post("/api/me/plays", json=_TRACK, headers=self.bob_headers)
        self.assertEqual(response.status_code, 204, response.text)

    def _register_bob_playing(self) -> None:
        asyncio.run(
            connect_hub.hub.register(
                self.bob.id,
                _DummySocket(),
                RegisterMessage.model_validate(
                    {
                        "type": "register",
                        "device_id": "bob-phone",
                        "name": "Bob Pixel",
                        "device_type": "mobile",
                        "take_active": True,
                        "playback": {
                            "queue": [_TRACK],
                            "current_index": 0,
                            "is_playing": True,
                            "position_sec": 1.0,
                            "duration_sec": 180.0,
                        },
                    }
                ),
            )
        )

    def test_toggle_reports_six_hour_expiry_and_ends(self) -> None:
        off = self.client.get("/api/me/settings", headers=self.bob_headers)
        self.assertEqual(off.status_code, 200)
        self.assertIsNone(off.json()["private_session_until"])

        before = datetime.now(timezone.utc)
        until = datetime.fromisoformat(self._set_private(True)["private_session_until"])
        self.assertIsNotNone(until.tzinfo)
        self.assertAlmostEqual(
            (until - before).total_seconds(), timedelta(hours=6).total_seconds(), delta=5
        )

        self.assertIsNone(self._set_private(False)["private_session_until"])

    def test_plays_are_not_recorded_while_private(self) -> None:
        self._post_play()
        self.assertEqual(self._bob_play_count(), 1)

        self._set_private(True)
        self._post_play()
        self.assertEqual(self._bob_play_count(), 1)

        self._set_private(False)
        self._post_play()
        self.assertEqual(self._bob_play_count(), 2)

    def test_expired_session_records_again(self) -> None:
        with self.SessionFactory() as db:
            bob = db.get(User, self.bob.id)
            private_session.start_private_session(
                db, bob, datetime.now(timezone.utc) - timedelta(hours=6, seconds=1)
            )
            db.commit()
        settings = self.client.get("/api/me/settings", headers=self.bob_headers)
        self.assertIsNone(settings.json()["private_session_until"])
        self._post_play()
        self.assertEqual(self._bob_play_count(), 1)

    def test_private_user_hidden_from_friends_activity(self) -> None:
        self._register_bob_playing()
        visible = self.client.get("/api/social/activity", headers=self.alice_headers)
        self.assertEqual([i["user_id"] for i in visible.json()["items"]], [self.bob.id])

        self._set_private(True)
        hidden = self.client.get("/api/social/activity", headers=self.alice_headers)
        self.assertEqual(hidden.json()["items"], [])

        self._set_private(False)
        back = self.client.get("/api/social/activity", headers=self.alice_headers)
        self.assertEqual([i["user_id"] for i in back.json()["items"]], [self.bob.id])


    # --- Offline-queued plays: privacy is decided by when the play was heard ---

    def _post_play_at(self, played_at: datetime) -> int:
        response = self.client.post(
            "/api/me/plays",
            params={"played_at_ms": int(played_at.timestamp() * 1000)},
            json=_TRACK,
            headers=self.bob_headers,
        )
        return response.status_code

    def _bob_played_at(self) -> list[datetime]:
        with self.SessionFactory() as db:
            return list(
                db.scalars(
                    select(Play.played_at).where(Play.user_id == self.bob.id).order_by(Play.id)
                )
            )

    def _session(self, start: datetime, end: datetime | None) -> None:
        with self.SessionFactory() as db:
            bob = db.get(User, self.bob.id)
            private_session.start_private_session(db, bob, start)
            if end is not None:
                private_session.end_private_session(db, bob, end)
            db.commit()

    def test_play_heard_in_a_since_ended_session_is_not_recorded_on_upload(self) -> None:
        now = datetime.now(timezone.utc)
        self._session(now - timedelta(hours=2), now - timedelta(hours=1))
        self.assertFalse(private_session.private_session_active(self.bob))

        self.assertEqual(self._post_play_at(now - timedelta(minutes=90)), 204)
        self.assertEqual(self._bob_play_count(), 0)

        heard = (now - timedelta(minutes=30)).replace(microsecond=0)
        self.assertEqual(self._post_play_at(heard), 204)
        self.assertEqual(self._bob_played_at(), [heard.replace(tzinfo=None)])

    def test_play_heard_in_a_session_that_expired_on_its_own_stays_private(self) -> None:
        now = datetime.now(timezone.utc)
        self._session(now - timedelta(hours=7), None)  # expired an hour ago
        self.assertEqual(self._post_play_at(now - timedelta(hours=3)), 204)
        self.assertEqual(self._bob_play_count(), 0)
        self.assertEqual(self._post_play_at(now - timedelta(minutes=30)), 204)
        self.assertEqual(self._bob_play_count(), 1)

    def test_play_heard_before_a_session_started_is_recorded_during_it(self) -> None:
        now = datetime.now(timezone.utc)
        self._set_private(True)
        heard = (now - timedelta(hours=1)).replace(microsecond=0)
        self.assertEqual(self._post_play_at(heard), 204)
        self.assertEqual(self._bob_played_at(), [heard.replace(tzinfo=None)])
        # A live play (no played_at_ms) is heard now, inside the session.
        self._post_play()
        self.assertEqual(self._bob_play_count(), 1)

    def test_restart_extends_the_running_interval(self) -> None:
        now = datetime.now(timezone.utc)
        with self.SessionFactory() as db:
            bob = db.get(User, self.bob.id)
            private_session.start_private_session(db, bob, now - timedelta(hours=8))
            private_session.start_private_session(db, bob, now - timedelta(hours=3))
            db.commit()
            intervals = db.scalars(
                select(PrivateSessionInterval).where(PrivateSessionInterval.user_id == self.bob.id)
            ).all()
        self.assertEqual(len(intervals), 1)
        self.assertEqual(self._post_play_at(now - timedelta(hours=7)), 204)
        self.assertEqual(self._bob_play_count(), 0)

    def test_session_without_interval_row_still_covers_its_last_six_hours(self) -> None:
        now = datetime.now(timezone.utc)
        with self.SessionFactory() as db:
            bob = db.get(User, self.bob.id)
            # Started before intervals were recorded: only the expiry is stored.
            bob.private_session_until = (now + timedelta(hours=1)).replace(tzinfo=None)
            db.commit()
        self.assertEqual(self._post_play_at(now - timedelta(hours=4)), 204)
        self.assertEqual(self._bob_play_count(), 0)
        self.assertEqual(self._post_play_at(now - timedelta(hours=6)), 204)
        self.assertEqual(self._bob_play_count(), 1)

    def test_played_at_outside_the_journal_window_is_rejected(self) -> None:
        now = datetime.now(timezone.utc)
        too_old = now - timedelta(days=7, minutes=11)
        too_new = now + timedelta(minutes=11)
        too_old_ms = int(too_old.timestamp() * 1000)
        too_new_ms = int(too_new.timestamp() * 1000)
        # The largest safe wire integer is far past datetime's year 9999.
        for played_at_ms in (too_old_ms, too_new_ms, 1, 2**53 - 1):
            with self.subTest(played_at_ms=played_at_ms):
                response = self.client.post(
                    "/api/me/plays",
                    params={"played_at_ms": played_at_ms},
                    json=_TRACK,
                    headers=self.bob_headers,
                )
                self.assertEqual(response.status_code, 422, response.text)
                self.assertIn("played_at_ms", response.json()["detail"])
        self.assertEqual(self._bob_play_count(), 0)

    def test_old_intervals_are_pruned_and_account_deletion_removes_them(self) -> None:
        now = datetime.now(timezone.utc)
        self._session(now - timedelta(days=9), now - timedelta(days=8, hours=23))
        self._session(now - timedelta(hours=1), None)
        with self.SessionFactory() as db:
            starts = db.scalars(
                select(PrivateSessionInterval.started_at).where(
                    PrivateSessionInterval.user_id == self.bob.id
                )
            ).all()
            self.assertEqual(len(starts), 1)
            profile.purge_user_account(db, db.get(User, self.bob.id))
            self.assertEqual(
                db.scalar(select(func.count()).select_from(PrivateSessionInterval)), 0
            )


if __name__ == "__main__":
    unittest.main()
