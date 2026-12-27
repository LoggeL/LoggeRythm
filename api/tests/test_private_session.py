"""Private listening session: no play history, hidden from friends activity, 6 h expiry."""
from __future__ import annotations

import asyncio
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import sessionmaker

from support import file_engine, use_sessions
from app.auth import create_token
from app.db.models import Play, PrivateSessionInterval, User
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
        self.engine = file_engine(Path(self.tmp.name) / "private.db")
        self.addCleanup(self.engine.dispose)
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

        use_sessions(self, self.SessionFactory)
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

    def test_device_can_end_a_session_started_after_it_loaded_the_account(self):
        with self.SessionFactory() as db:
            stale = db.get(User, self.bob.id)
            self.assertIsNone(stale.private_session_until)
            self._set_private(True)
            state = profile.update_settings(
                profile.PlaybackSettingsUpdate(private_session=False), user=stale, db=db
            )
            self.assertIsNone(state.private_session_until)
            self.assertFalse(private_session.private_session_active(stale))
        self._post_play()
        self.assertEqual(self._bob_play_count(), 1)

    def test_two_devices_start_one_interval_and_can_end_it(self):
        with self.SessionFactory() as db:
            stale = db.get(User, self.bob.id)
            self._set_private(True)
            profile.update_settings(
                profile.PlaybackSettingsUpdate(private_session=True), user=stale, db=db
            )
            self.assertEqual(db.scalar(select(func.count()).select_from(PrivateSessionInterval)), 1)
        self._set_private(False)
        self._post_play()
        self.assertEqual(self._bob_play_count(), 1)

    def test_settings_change_aborts_if_the_account_was_replaced(self):
        with self.SessionFactory() as db:
            stale = db.get(User, self.bob.id)
            with self.SessionFactory.begin() as other:
                other.delete(other.get(User, stale.id))
                other.flush()
                other.add(User(id=stale.id, email="replacement@example.test", password_hash="x"))
            with self.assertRaises(HTTPException) as ctx:
                profile.update_settings(
                    profile.PlaybackSettingsUpdate(private_session=True), user=stale, db=db
                )
            self.assertEqual(ctx.exception.status_code, 409)
        with self.SessionFactory() as db:
            self.assertIsNone(db.get(User, self.bob.id).private_session_until)
            self.assertIsNone(db.scalar(select(PrivateSessionInterval)))

    def _post_play(self, played_at: datetime | None = None) -> None:
        params = {} if played_at is None else {"played_at": played_at.isoformat()}
        response = self.client.post(
            "/api/me/plays", json=_TRACK, params=params, headers=self.bob_headers
        )
        self.assertEqual(response.status_code, 204, response.text)

    def _shift_bob_session(self, delta: timedelta) -> None:
        """Move Bob's sessions into the past as if they happened ``delta`` earlier."""
        with self.SessionFactory() as db:
            bob = db.get(User, self.bob.id)
            if bob.private_session_until is not None:
                bob.private_session_until = bob.private_session_until - delta
            for row in db.scalars(
                select(PrivateSessionInterval).where(PrivateSessionInterval.user_id == self.bob.id)
            ):
                row.started_at = row.started_at - delta
                row.ended_at = row.ended_at - delta
            db.commit()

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

    def test_late_play_from_an_expired_private_session_is_not_recorded(self) -> None:
        # Regression: an offline play delivered after the 6 h session ran out
        # used to be recorded because privacy was checked at delivery time.
        self._set_private(True)
        played_during_session = datetime.now(timezone.utc)
        self._shift_bob_session(timedelta(hours=7))
        self.assertIsNone(
            self.client.get("/api/me/settings", headers=self.bob_headers).json()[
                "private_session_until"
            ]
        )
        self._post_play(played_during_session - timedelta(hours=7))
        self.assertEqual(self._bob_play_count(), 0)
        # A play after the session is recorded again.
        self._post_play()
        self.assertEqual(self._bob_play_count(), 1)

    def test_late_play_from_a_session_switched_off_is_not_recorded(self) -> None:
        now = datetime.now(timezone.utc)
        with self.SessionFactory() as db:
            bob = db.get(User, self.bob.id)
            private_session.start_private_session(db, bob, now - timedelta(hours=2))
            private_session.end_private_session(db, bob, now - timedelta(hours=1))
            db.commit()
        self._post_play(now - timedelta(minutes=90))
        self.assertEqual(self._bob_play_count(), 0)
        self._post_play(now - timedelta(minutes=30))
        self._post_play(now - timedelta(hours=3))
        self.assertEqual(self._bob_play_count(), 2)

    def test_normal_play_delivered_during_a_private_session_is_recorded(self) -> None:
        # Regression: a normal play queued offline and delivered after the user
        # switched the private session on was acknowledged and dropped.
        played_before_session = datetime.now(timezone.utc) - timedelta(minutes=30)
        self._set_private(True)
        self._post_play(played_before_session)
        self.assertEqual(self._bob_play_count(), 1)
        with self.SessionFactory() as db:
            stored = db.scalar(select(Play.played_at).where(Play.user_id == self.bob.id))
        stored = stored if stored.tzinfo is not None else stored.replace(tzinfo=timezone.utc)
        self.assertAlmostEqual(
            (stored - played_before_session).total_seconds(), 0, delta=1
        )

    def test_session_started_before_intervals_existed_still_hides_late_plays(self) -> None:
        with self.SessionFactory() as db:
            bob = db.get(User, self.bob.id)
            # Only the expiry column, as written by the previous server version.
            bob.private_session_until = (
                datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(hours=1)
            )
            db.commit()
        self._post_play(datetime.now(timezone.utc) - timedelta(hours=2))
        self.assertEqual(self._bob_play_count(), 0)
        # A new session keeps the old one's window.
        self._set_private(True)
        self._set_private(False)
        self._post_play(datetime.now(timezone.utc) - timedelta(hours=2))
        self.assertEqual(self._bob_play_count(), 0)
        self._post_play(datetime.now(timezone.utc) - timedelta(minutes=30))
        self.assertEqual(self._bob_play_count(), 1)

    def test_played_at_outside_the_accepted_window_is_rejected(self) -> None:
        for played_at in (
            datetime.now(timezone.utc) + timedelta(hours=1),
            datetime.now(timezone.utc) - timedelta(days=9),
        ):
            response = self.client.post(
                "/api/me/plays",
                json=_TRACK,
                params={"played_at": played_at.isoformat()},
                headers=self.bob_headers,
            )
            self.assertEqual(response.status_code, 422, response.text)
        naive = self.client.post(
            "/api/me/plays",
            json=_TRACK,
            params={"played_at": "2026-12-01T10:00:00"},
            headers=self.bob_headers,
        )
        self.assertEqual(naive.status_code, 422, naive.text)
        self.assertEqual(self._bob_play_count(), 0)

    def test_restart_extends_and_old_intervals_are_pruned(self) -> None:
        with self.SessionFactory() as db:
            bob = db.get(User, self.bob.id)
            start = datetime(2026, 11, 1, 12, 0, 0)
            private_session.start_private_session(db, bob, start)
            private_session.start_private_session(db, bob, start + timedelta(hours=1))
            db.commit()
            rows = db.scalars(select(PrivateSessionInterval)).all()
            self.assertEqual(
                [(r.started_at, r.ended_at) for r in rows],
                [(start, start + timedelta(hours=7))],
            )
            private_session.end_private_session(db, bob, start + timedelta(hours=2))
            db.commit()
            self.assertEqual(
                db.scalar(select(PrivateSessionInterval.ended_at)), start + timedelta(hours=2)
            )
            private_session.start_private_session(db, bob, start + timedelta(days=9))
            db.commit()
            self.assertEqual(
                [r.started_at for r in db.scalars(select(PrivateSessionInterval)).all()],
                [start + timedelta(days=9)],
            )

    def test_private_user_hidden_from_friends_activity(self) -> None:
        for headers, target in ((self.alice_headers, self.bob), (self.bob_headers, self.alice)):
            follow = self.client.put(f"/api/users/{target.id}/follow", headers=headers)
            self.assertEqual(follow.status_code, 204, follow.text)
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
            params={"played_at": played_at.isoformat()},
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
        # A live play (no played_at) is heard now, inside the session.
        self._post_play()
        self.assertEqual(self._bob_play_count(), 1)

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
