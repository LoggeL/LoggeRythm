"""Android client diagnostics: upload contract, consent, retention, admin views."""
from __future__ import annotations

import unittest
import uuid
from datetime import timedelta
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, inspect, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import main
from app.auth import create_token
from app.config import SESSION_COOKIE
from app.db.models import DiagnosticEvent, User
from app.db.session import Base, get_db
from app.services import diagnostics as service

NOW_MS = 1_790_000_000_000


def event(**overrides) -> dict:
    body = {
        "event_id": str(uuid.uuid4()),
        "created_at_ms": NOW_MS,
        "kind": "smart",
        "code": "alignment-failed",
        "detail": {"reason": "no_beats", "confidence": 0.12, "attempts": 3, "fallback": True},
        "from_track_id": None,
        "to_track_id": None,
        "app_version": "1.0.36",
        "device_model": "Pixel 8",
        "android_sdk": 35,
    }
    body.update(overrides)
    return body


class ClientDiagnosticsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
            future=True,
        )
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)
        self.enterContext(patch.object(service, "SessionLocal", self.sessions))

        def override_db():
            with self.sessions() as db:
                yield db

        main.app.dependency_overrides[get_db] = override_db
        self.addCleanup(main.app.dependency_overrides.clear)
        self.client = TestClient(main.app)
        self.addCleanup(self.client.close)

        self.admin = self._user("admin@example.test", "Admin", is_admin=True)
        self.member = self._user("member@example.test", "Mia")

    # --- helpers ---------------------------------------------------------

    def _user(self, email: str, name: str, *, is_admin: bool = False) -> User:
        with self.sessions() as db:
            user = User(
                email=email,
                password_hash="unused",
                display_name=name,
                is_admin=is_admin,
                is_approved=True,
            )
            db.add(user)
            db.commit()
            db.refresh(user)
            return user

    def headers(self, user: User) -> dict[str, str]:
        return {"Cookie": f"{SESSION_COOKIE}={create_token(user.id)}"}

    def privacy(self, user: User, **fields) -> dict:
        r = self.client.patch(
            "/api/me/settings", json={"privacy": fields}, headers=self.headers(user)
        )
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def consent_all(self, user: User) -> None:
        self.privacy(
            user,
            diagnostics_transitions=True,
            diagnostics_audio_performance=True,
            diagnostics_include_tracks=True,
        )

    def upload(self, user: User, events: list[dict]):
        return self.client.post(
            "/api/diagnostics/events", json={"events": events}, headers=self.headers(user)
        )

    def stored(self, user: User | None = None) -> list[DiagnosticEvent]:
        with self.sessions() as db:
            query = select(DiagnosticEvent).order_by(DiagnosticEvent.id)
            if user is not None:
                query = query.where(DiagnosticEvent.user_id == user.id)
            return list(db.scalars(query).all())

    def age_all(self, delta: timedelta) -> None:
        with self.sessions() as db:
            for row in db.scalars(select(DiagnosticEvent)).all():
                row.received_at = row.received_at - delta
            db.commit()

    # --- privacy settings -------------------------------------------------

    def test_privacy_settings_default_off_and_update_individually(self) -> None:
        r = self.client.get("/api/me/settings", headers=self.headers(self.member))
        self.assertEqual(r.status_code, 200)
        self.assertEqual(
            r.json()["privacy"],
            {
                "share_listening_activity": False,
                "diagnostics_transitions": False,
                "diagnostics_audio_performance": False,
                "diagnostics_include_tracks": False,
            },
        )

        body = self.privacy(self.member, diagnostics_transitions=True)
        self.assertTrue(body["privacy"]["diagnostics_transitions"])
        self.assertFalse(body["privacy"]["diagnostics_audio_performance"])
        # None leaves a field unchanged.
        body = self.privacy(
            self.member, diagnostics_audio_performance=True, diagnostics_transitions=None
        )
        self.assertTrue(body["privacy"]["diagnostics_transitions"])
        self.assertTrue(body["privacy"]["diagnostics_audio_performance"])

        r = self.client.patch(
            "/api/me/settings",
            json={"privacy": {"diagnostics_everything": True}},
            headers=self.headers(self.member),
        )
        self.assertEqual(r.status_code, 422)

    def test_share_listening_activity_is_mirrored_and_legacy_field_still_works(self) -> None:
        r = self.client.patch(
            "/api/me/settings",
            json={"share_listening_activity": True},
            headers=self.headers(self.member),
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertTrue(r.json()["share_listening_activity"])
        self.assertTrue(r.json()["privacy"]["share_listening_activity"])

        body = self.privacy(self.member, share_listening_activity=False)
        self.assertFalse(body["share_listening_activity"])
        self.assertFalse(body["privacy"]["share_listening_activity"])

        r = self.client.patch(
            "/api/me/settings",
            json={
                "share_listening_activity": True,
                "privacy": {"share_listening_activity": False},
            },
            headers=self.headers(self.member),
        )
        self.assertEqual(r.status_code, 422)
        self.assertIn("disagree", r.json()["detail"])

    # --- upload validation --------------------------------------------------

    def test_validation_errors_name_the_field(self) -> None:
        self.consent_all(self.member)
        cases = {
            "empty batch": [],
            "too many events": [event() for _ in range(201)],
            "unknown field": [event(extra_field=1)],
            "bad uuid": [event(event_id="not-a-uuid")],
            "bad kind": [event(kind="crossfade")],
            "bad code": [event(code="Alignment_Failed")],
            "long code": [event(code="a" * 81)],
            "string timestamp": [event(created_at_ms=str(NOW_MS))],
            "seconds timestamp": [event(created_at_ms=NOW_MS // 1000)],
            "string sdk": [event(android_sdk="35")],
            "bad detail key": [event(detail={"Bad-Key": 1})],
            "too many detail keys": [event(detail={f"k{i}": i for i in range(33)})],
            "long detail string": [event(detail={"note": "x" * 201})],
            "nested detail": [event(detail={"inner": {"a": 1}}),],
            "null detail value": [event(detail={"value": None})],
            "missing track key": [{k: v for k, v in event().items() if k != "to_track_id"}],
            "empty app version": [event(app_version="")],
        }
        for label, events in cases.items():
            with self.subTest(label):
                r = self.upload(self.member, events)
                self.assertEqual(r.status_code, 422, r.text)
                self.assertTrue(r.json()["detail"])
        duplicate = event()
        r = self.upload(self.member, [duplicate, dict(duplicate)])
        self.assertEqual(r.status_code, 422)
        self.assertIn("repeat", r.text)

        r = self.client.post("/api/diagnostics/events", json={"wrapper": []}, headers=self.headers(self.member))
        self.assertEqual(r.status_code, 422)
        self.assertEqual(self.stored(), [])

    def test_unauthenticated_upload_is_401(self) -> None:
        r = self.client.post("/api/diagnostics/events", json={"events": [event()]})
        self.assertEqual(r.status_code, 401)

    # --- consent enforcement ---------------------------------------------------

    def test_disabled_category_refuses_the_whole_request(self) -> None:
        self.privacy(self.member, diagnostics_transitions=True)
        r = self.upload(self.member, [event(kind="dj"), event(kind="mixer", code="underrun-burst")])
        self.assertEqual(r.status_code, 403)
        self.assertIn("privacy.diagnostics_audio_performance", r.json()["detail"])
        self.assertIn("events[1]", r.json()["detail"])
        self.assertEqual(self.stored(), [])

        r = self.upload(self.member, [event(kind="smart")])
        self.assertEqual(r.status_code, 200, r.text)

    def test_no_consent_at_all_refuses_transitions(self) -> None:
        r = self.upload(self.member, [event(kind="smart")])
        self.assertEqual(r.status_code, 403)
        self.assertIn("privacy.diagnostics_transitions", r.json()["detail"])

    def test_background_kind_shares_the_performance_consent(self) -> None:
        r = self.upload(self.member, [event(kind="background", code="release-notify-failed")])
        self.assertEqual(r.status_code, 403)
        self.assertIn("privacy.diagnostics_audio_performance", r.json()["detail"])

        self.privacy(self.member, diagnostics_audio_performance=True)
        r = self.upload(self.member, [event(kind="background", code="release-notify-failed")])
        self.assertEqual(r.status_code, 200, r.text)

        self.privacy(self.member, diagnostics_audio_performance=False)
        self.assertEqual(self.stored(self.member), [])

    def test_track_ids_need_their_own_consent(self) -> None:
        self.privacy(self.member, diagnostics_transitions=True)
        r = self.upload(self.member, [event(from_track_id="3135556")])
        self.assertEqual(r.status_code, 403)
        self.assertIn("privacy.diagnostics_include_tracks", r.json()["detail"])
        self.assertEqual(self.stored(), [])

        self.privacy(self.member, diagnostics_include_tracks=True)
        r = self.upload(self.member, [event(from_track_id="3135556", to_track_id="916424")])
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(self.stored()[0].to_track_id, "916424")

    def test_revoking_consent_deletes_only_that_category(self) -> None:
        self.consent_all(self.member)
        self.consent_all(self.admin)
        r = self.upload(
            self.member,
            [
                event(kind="smart", from_track_id="1", to_track_id="2"),
                event(kind="dj", code="declined"),
                event(kind="mixer", code="clipping", from_track_id="1"),
                event(kind="alarm", code="alarm-source-failed"),
            ],
        )
        self.assertEqual(r.json(), {"accepted": 4, "duplicates": 0})
        self.assertEqual(self.upload(self.admin, [event(kind="smart")]).status_code, 200)

        self.privacy(self.member, diagnostics_transitions=False)
        kinds = sorted(row.kind for row in self.stored(self.member))
        self.assertEqual(kinds, ["alarm", "mixer"])
        self.assertEqual(len(self.stored(self.admin)), 1)

        self.privacy(self.member, diagnostics_include_tracks=False)
        (mixer,) = [row for row in self.stored(self.member) if row.kind == "mixer"]
        self.assertIsNone(mixer.from_track_id)
        self.assertIsNone(mixer.to_track_id)

        self.privacy(self.member, diagnostics_audio_performance=False)
        self.assertEqual(self.stored(self.member), [])
        self.assertEqual(len(self.stored(self.admin)), 1)

    def test_delete_own_events(self) -> None:
        self.consent_all(self.member)
        self.consent_all(self.admin)
        self.upload(self.member, [event(), event(kind="mixer", code="underrun-burst")])
        self.upload(self.admin, [event()])

        r = self.client.delete("/api/diagnostics/events", headers=self.headers(self.member))
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json(), {"deleted": 2})
        self.assertEqual(self.stored(self.member), [])
        self.assertEqual(len(self.stored(self.admin)), 1)
        r = self.client.delete("/api/diagnostics/events", headers=self.headers(self.member))
        self.assertEqual(r.json(), {"deleted": 0})

    # --- idempotency, rate guard, retention ---------------------------------------

    def test_resent_events_are_counted_as_duplicates(self) -> None:
        self.consent_all(self.member)
        first, second = event(), event(kind="mixer", code="clipping")
        r = self.upload(self.member, [first, second])
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json(), {"accepted": 2, "duplicates": 0})

        third = event(kind="dj", code="declined")
        upper = dict(first, event_id=first["event_id"].upper())
        r = self.upload(self.member, [upper, second, third])
        self.assertEqual(r.json(), {"accepted": 1, "duplicates": 2})
        self.assertEqual(len(self.stored(self.member)), 3)
        stored = self.stored(self.member)[0]
        self.assertEqual(str(stored.event_id), first["event_id"])
        self.assertEqual(stored.created_at_ms, NOW_MS)
        self.assertIsNotNone(stored.received_at)

        # The same event_id from another account is a different event.
        self.consent_all(self.admin)
        r = self.upload(self.admin, [first])
        self.assertEqual(r.json(), {"accepted": 1, "duplicates": 0})

    def test_concurrent_insert_conflict_is_reclassified_as_duplicate(self) -> None:
        self.consent_all(self.member)
        sent = event()
        real_store = service._store
        calls = []

        invocations = []

        def racing_store(db, user, events):
            invocations.append(1)
            if not calls:
                calls.append(1)
                # Another request stores the same event between check and insert.
                with self.sessions() as other:
                    real_store(other, user, events)
                with patch.object(db, "scalars") as scalars:
                    scalars.return_value.all.return_value = []
                    return real_store(db, user, events)
            return real_store(db, user, events)

        with patch.object(service, "_store", side_effect=racing_store):
            r = self.upload(self.member, [sent])
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json(), {"accepted": 0, "duplicates": 1})
        self.assertEqual(len(self.stored(self.member)), 1)
        self.assertEqual(len(invocations), 2)  # conflict, then the re-run

    def _race_before_store(self, concurrent) -> None:
        """Run ``concurrent(session)`` and commit it after the auth dependency
        loaded the user but before the upload's write transaction starts."""
        real_prune = service.prune_expired
        ran = []

        def racing_prune(db, now, limit):
            if not ran:
                ran.append(1)
                with self.sessions() as other:
                    concurrent(other)
                    other.commit()
            return real_prune(db, now, limit)

        self.enterContext(patch.object(service, "prune_expired", side_effect=racing_prune))

    def test_consent_revoked_while_upload_is_in_flight_stores_nothing(self) -> None:
        from app.routers import profile

        self.consent_all(self.member)
        self.assertEqual(self.upload(self.member, [event()]).status_code, 200)

        def revoke(db):
            user = db.get(User, self.member.id)
            profile._apply_diagnostics_privacy(
                db, user, profile.PrivacySettingsUpdate(diagnostics_transitions=False)
            )

        self._race_before_store(revoke)
        r = self.upload(self.member, [event(), event(kind="dj", code="declined")])
        self.assertEqual(r.status_code, 403, r.text)
        self.assertIn("privacy.diagnostics_transitions", r.json()["detail"])
        self.assertEqual(self.stored(self.member), [])

    def test_track_consent_revoked_while_upload_is_in_flight_stores_nothing(self) -> None:
        self.consent_all(self.member)

        def revoke(db):
            db.get(User, self.member.id).privacy_diagnostics_include_tracks = False

        self._race_before_store(revoke)
        r = self.upload(self.member, [event(from_track_id="3135556", to_track_id=None)])
        self.assertEqual(r.status_code, 403, r.text)
        self.assertIn("privacy.diagnostics_include_tracks", r.json()["detail"])
        self.assertEqual(self.stored(self.member), [])

    def test_account_deleted_while_upload_is_in_flight_stores_nothing(self) -> None:
        self.consent_all(self.member)

        def delete_account(db):
            db.delete(db.get(User, self.member.id))

        self._race_before_store(delete_account)
        r = self.upload(self.member, [event()])
        self.assertEqual(r.status_code, 401, r.text)
        self.assertIn("no longer exists", r.json()["detail"])
        self.assertEqual(self.stored(), [])

    def test_cleanup_daemon_prunes_expired_diagnostics(self) -> None:
        self.consent_all(self.member)
        self.upload(self.member, [event(), event()])
        self.age_all(timedelta(days=service.RETENTION_DAYS + 1))
        self.upload(self.member, [event()])  # bounded prune already took these two
        with self.sessions() as db:
            db.add(
                DiagnosticEvent(
                    user_id=self.member.id,
                    event_id=uuid.uuid4(),
                    created_at_ms=NOW_MS,
                    kind="smart",
                    code="expired",
                    detail_json="{}",
                    app_version="1.0.36",
                    device_model="Pixel 8",
                    android_sdk=35,
                    received_at=service.utcnow() - timedelta(days=service.RETENTION_DAYS + 1),
                )
            )
            db.commit()
        self.assertEqual(len(self.stored()), 2)

        class StopLoop(Exception):
            pass

        sleeps = []

        def sleep(seconds):
            sleeps.append(seconds)
            if len(sleeps) > 1:
                raise StopLoop()

        with (
            patch("time.sleep", side_effect=sleep),
            patch.object(main.storage, "cleanup_old", return_value={"removed": 0}),
            patch.object(main.storage, "record_cleanup_daemon_failure") as record,
            self.assertRaises(StopLoop),
        ):
            main._cleanup_loop()
        self.assertEqual(sleeps, [6 * 3600, 6 * 3600])
        self.assertEqual([row.code for row in self.stored()], ["alignment-failed"])
        record.assert_not_called()  # StopLoop came from sleep, outside the guarded work

    def test_cleanup_daemon_stops_loudly_when_diagnostics_prune_fails(self) -> None:
        with (
            patch("time.sleep"),
            patch.object(main.storage, "cleanup_old", return_value={"removed": 0}),
            patch.object(service, "prune_all_expired", side_effect=RuntimeError("prune denied")),
            patch.object(main.storage, "record_cleanup_daemon_failure") as record,
            self.assertRaisesRegex(RuntimeError, "prune denied"),
        ):
            main._cleanup_loop()
        (exc,), _ = record.call_args
        self.assertEqual(str(exc), "prune denied")

    def test_rate_guard_counts_stored_rows_in_24_hours(self) -> None:
        self.consent_all(self.member)
        for _ in range(10):
            r = self.upload(self.member, [event() for _ in range(200)])
            self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(len(self.stored(self.member)), 2000)

        blocked = event()
        r = self.upload(self.member, [blocked])
        self.assertEqual(r.status_code, 429)
        self.assertIn("2000", r.json()["detail"])
        retry_after = int(r.headers["Retry-After"])
        self.assertGreater(retry_after, 0)
        self.assertLessEqual(retry_after, 24 * 3600)

        # Duplicates add nothing and are still acknowledged.
        r = self.upload(self.member, [{**event(), "event_id": str(self.stored(self.member)[0].event_id)}])
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json(), {"accepted": 0, "duplicates": 1})

        # Other users have their own budget.
        self.consent_all(self.admin)
        self.assertEqual(self.upload(self.admin, [event()]).status_code, 200)

        self.age_all(timedelta(hours=25))
        r = self.upload(self.member, [blocked])
        self.assertEqual(r.status_code, 200, r.text)

    def test_retention_prunes_events_older_than_90_days(self) -> None:
        self.consent_all(self.member)
        self.upload(self.member, [event(), event()])
        self.age_all(timedelta(days=service.RETENTION_DAYS, minutes=1))
        r = self.upload(self.member, [event()])
        self.assertEqual(r.status_code, 200)
        self.assertEqual(len(self.stored()), 1)

        self.age_all(timedelta(days=service.RETENTION_DAYS + 1))
        self.assertEqual(service.prune_all_expired(), 1)
        self.assertEqual(self.stored(), [])

    def test_upload_prune_is_bounded(self) -> None:
        self.consent_all(self.member)
        self.upload(self.member, [event() for _ in range(5)])
        self.age_all(timedelta(days=service.RETENTION_DAYS + 1))
        with patch.object(service, "PRUNE_BATCH", 2):
            self.upload(self.member, [event()])
        self.assertEqual(len(self.stored()), 4)

    # --- admin ------------------------------------------------------------------

    def test_admin_routes_require_admin(self) -> None:
        for path in ("/api/admin/diagnostics", "/api/admin/diagnostics/events"):
            with self.subTest(path):
                self.assertEqual(self.client.get(path).status_code, 401)
                r = self.client.get(path, headers=self.headers(self.member))
                self.assertEqual(r.status_code, 403)
                self.assertEqual(
                    self.client.get(path, headers=self.headers(self.admin)).status_code, 200
                )
        bad = {
            "/api/admin/diagnostics?days=0",
            "/api/admin/diagnostics?days=91",
            "/api/admin/diagnostics/events?kind=other",
            "/api/admin/diagnostics/events?code=Bad_Code",
            "/api/admin/diagnostics/events?limit=201",
            "/api/admin/diagnostics/events?before=0",
        }
        for path in bad:
            with self.subTest(path):
                self.assertEqual(
                    self.client.get(path, headers=self.headers(self.admin)).status_code, 422
                )

    def test_admin_aggregates(self) -> None:
        second = self._user("second@example.test", "Sam")
        for user in (self.member, second):
            self.consent_all(user)
        self.upload(
            self.member,
            [
                event(code="alignment-failed", app_version="1.0.36"),
                event(code="alignment-failed", app_version="1.0.36", device_model="Pixel 9"),
                event(code="alignment-failed", app_version="1.0.35"),
                event(kind="mixer", code="underrun-burst"),
            ],
        )
        self.upload(second, [event(code="alignment-failed", app_version="1.0.34")])

        r = self.client.get("/api/admin/diagnostics?days=7", headers=self.headers(self.admin))
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["days"], 7)
        self.assertEqual(body["retention_days"], 90)
        self.assertEqual(body["total_events"], 5)
        top = body["codes"][0]
        self.assertEqual((top["kind"], top["code"]), ("smart", "alignment-failed"))
        self.assertEqual(top["count"], 4)
        self.assertEqual(top["users"], 2)
        self.assertEqual(top["devices"], 3)  # member: Pixel 8 + Pixel 9, second: Pixel 8
        self.assertEqual(
            top["top_app_versions"],
            [
                {"app_version": "1.0.36", "count": 2},
                {"app_version": "1.0.35", "count": 1},
                {"app_version": "1.0.34", "count": 1},
            ],
        )
        self.assertTrue(top["first_seen"].endswith("Z") or "+00:00" in top["first_seen"])
        mixer = body["codes"][1]
        self.assertEqual((mixer["kind"], mixer["code"], mixer["count"]), ("mixer", "underrun-burst", 1))
        self.assertNotIn("@", r.text)

        # All figures come from one statement (one consistent snapshot).
        from sqlalchemy import event as sa_event

        statements = []

        def count(conn, cursor, statement, *args):
            statements.append(statement)

        sa_event.listen(self.engine, "before_cursor_execute", count)
        try:
            with self.sessions() as db:
                service.admin_overview(db, 7, service.utcnow())
        finally:
            sa_event.remove(self.engine, "before_cursor_execute", count)
        self.assertEqual(len(statements), 1, statements)

        # The window excludes older events.
        self.age_all(timedelta(days=8))
        body = self.client.get("/api/admin/diagnostics?days=7", headers=self.headers(self.admin)).json()
        self.assertEqual(body["total_events"], 0)
        self.assertEqual(body["codes"], [])
        body = self.client.get("/api/admin/diagnostics?days=30", headers=self.headers(self.admin)).json()
        self.assertEqual(body["total_events"], 5)

    def test_admin_event_list_filters_and_pages(self) -> None:
        self.consent_all(self.member)
        sent = [event(code=f"code-{i}", detail={"index": i}) for i in range(5)]
        sent.append(event(kind="mixer", code="clipping", from_track_id="42"))
        self.upload(self.member, sent)

        h = self.headers(self.admin)
        page = self.client.get("/api/admin/diagnostics/events?limit=4", headers=h).json()
        self.assertEqual(len(page["events"]), 4)
        self.assertEqual(page["events"][0]["code"], "clipping")
        self.assertEqual(page["events"][0]["from_track_id"], "42")
        self.assertEqual(page["events"][0]["user_display_name"], "Mia")
        self.assertEqual(page["events"][0]["user_id"], self.member.id)
        self.assertNotIn("email", page["events"][0])
        self.assertNotIn("@", str(page))
        self.assertIsNotNone(page["next_before"])
        rest = self.client.get(
            f"/api/admin/diagnostics/events?limit=4&before={page['next_before']}", headers=h
        ).json()
        self.assertEqual([e["code"] for e in rest["events"]], ["code-1", "code-0"])
        self.assertIsNone(rest["next_before"])
        self.assertEqual(rest["events"][1]["detail"], {"index": 0})

        mixer = self.client.get("/api/admin/diagnostics/events?kind=mixer", headers=h).json()
        self.assertEqual([e["code"] for e in mixer["events"]], ["clipping"])
        by_code = self.client.get("/api/admin/diagnostics/events?code=code-3", headers=h).json()
        self.assertEqual(len(by_code["events"]), 1)
        self.assertEqual(by_code["events"][0]["detail"], {"index": 3})

        # Nothing past retention is ever listed, even before pruning ran.
        self.age_all(timedelta(days=service.RETENTION_DAYS + 1))
        self.assertEqual(
            self.client.get("/api/admin/diagnostics/events", headers=h).json()["events"], []
        )

    # --- schema ---------------------------------------------------------------------

    def test_column_migration_adds_privacy_columns_to_a_legacy_users_table(self) -> None:
        legacy = create_engine("sqlite://", poolclass=StaticPool, future=True)
        self.addCleanup(legacy.dispose)
        with legacy.begin() as conn:
            conn.exec_driver_sql(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, email VARCHAR(320) NOT NULL, "
                "password_hash VARCHAR(255) NOT NULL, google_sub VARCHAR(255), "
                "webauthn_user_handle VARCHAR(64))"
            )
            conn.exec_driver_sql("INSERT INTO users (id, email, password_hash) VALUES (1, 'a@b.c', '')")
        main._run_column_migrations(legacy)
        columns = {c["name"] for c in inspect(legacy).get_columns("users")}
        for name in (
            "privacy_diagnostics_transitions",
            "privacy_diagnostics_audio_performance",
            "privacy_diagnostics_include_tracks",
        ):
            self.assertIn(name, columns)
        with legacy.connect() as conn:
            row = conn.exec_driver_sql(
                "SELECT privacy_diagnostics_transitions, privacy_diagnostics_include_tracks FROM users"
            ).one()
        self.assertEqual(tuple(row), (0, 0))

    def test_account_deletion_removes_diagnostics(self) -> None:
        self.consent_all(self.member)
        self.consent_all(self.admin)
        self.upload(self.member, [event(), event()])
        self.upload(self.admin, [event()])
        r = self.client.delete(f"/api/admin/users/{self.member.id}", headers=self.headers(self.admin))
        self.assertEqual(r.status_code, 204, r.text)
        with self.sessions() as db:
            remaining = db.scalar(select(func.count()).select_from(DiagnosticEvent))
        self.assertEqual(remaining, 1)


if __name__ == "__main__":
    unittest.main()
