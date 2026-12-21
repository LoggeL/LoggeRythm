"""Provider health reports actionable failures within the proxy deadline."""

import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import requests
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import admin, browse
from app.services import deezer, deezer_client as dc


class DeezerHealthTests(unittest.TestCase):
    def test_account_health_does_not_depend_on_a_sample_song(self):
        with (
            patch.object(deezer, "get_user_data", return_value=("test-license", {})) as account,
            patch.object(deezer, "test_deezer_login") as legacy_check,
            patch.object(deezer, "get_song_infos_from_deezer_website") as song,
        ):
            self.assertTrue(dc.health())
        account.assert_called_once_with(timeout=(3, 5), retry_timeout=(2, 3))
        legacy_check.assert_not_called()
        song.assert_not_called()

    def test_auth_failure_is_explicit_and_keeps_its_cause(self):
        cause = deezer.Deezer403Exception("DEEZER_ARL is invalid or expired: anonymous user")
        with patch.object(deezer, "get_user_data", side_effect=cause):
            with self.assertRaisesRegex(dc.AuthExpired, "DEEZER_ARL.*anonymous") as error:
                dc.health()
        self.assertIs(error.exception.__cause__, cause)

    def test_provider_failure_is_not_returned_as_false(self):
        cause = deezer.DeezerApiException("deezer.getUserData returned invalid JSON")
        with patch.object(deezer, "get_user_data", side_effect=cause):
            with self.assertRaisesRegex(dc.DeezerClientError, "account health check.*invalid JSON"):
                dc.health()

    def test_programming_error_is_not_swallowed(self):
        with patch.object(deezer, "get_user_data", side_effect=RuntimeError("unexpected bug")):
            with self.assertRaisesRegex(RuntimeError, "unexpected bug"):
                dc.health()

    def test_health_deadline_reaches_account_http_request(self):
        session = Mock()
        session.get.side_effect = requests.ReadTimeout("private request URL and session details")
        with patch.object(deezer, "session", session):
            with self.assertRaisesRegex(dc.DeezerClientError, "ReadTimeout") as error:
                dc.health()
        self.assertEqual([call.kwargs["timeout"] for call in session.get.call_args_list], [(3, 5), (2, 3)])
        self.assertNotIn("private", str(error.exception))

    def test_playback_does_not_inherit_extra_account_probe_wait(self):
        session = Mock()
        session.get.side_effect = requests.ReadTimeout()
        with patch.object(deezer, "session", session):
            with self.assertRaisesRegex(deezer.DeezerApiException, "ReadTimeout"):
                deezer.get_user_data()
        session.get.assert_called_once()


class AdminDeezerStatusTests(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(admin.router)
        self.user = SimpleNamespace(is_admin=True)
        app.dependency_overrides[admin.get_current_user] = lambda: self.user
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.enterContext(patch.object(admin.cfg, "DEEZER_ARL", "server-only"))
        self.health = self.enterContext(patch.object(dc, "health"))

    def test_denial_is_a_negative_login_status_and_next_check_is_fresh(self):
        self.health.side_effect = [dc.AuthExpired("rejected"), True]
        for expected in [False, True]:
            response = self.client.get("/api/admin/status/deezer")
            self.assertEqual(response.status_code, 200)
            self.assertIs(response.json(), expected)
            self.assertIn("no-store", response.headers["cache-control"])
        self.assertEqual(self.health.call_count, 2)

    def test_unreachable_provider_and_quota_are_not_reported_as_invalid_sessions(self):
        self.health.side_effect = [dc.DeezerClientError("probe timeout"), dc.RateLimited("limit", retry_after_sec=42)]
        failed = self.client.get("/api/admin/status/deezer")
        self.assertEqual(failed.status_code, 500)
        self.assertIn("probe timeout", failed.json()["detail"])
        limited = self.client.get("/api/admin/status/deezer")
        self.assertEqual((limited.status_code, limited.headers["Retry-After"]), (429, "42"))

    def test_non_admin_cannot_probe_the_server_account(self):
        self.user.is_admin = False
        self.assertEqual(self.client.get("/api/admin/status/deezer").status_code, 403)
        self.health.assert_not_called()


class DeezerHealthRouteTests(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(browse.router)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        browse._health_checks.discard_where(lambda _key: True)
        self.addCleanup(browse._health_checks.discard_where, lambda _key: True)

    def test_repeated_checks_ask_deezer_once_until_the_session_changes(self):
        with patch.object(dc, "health", return_value=True) as health:
            for _ in range(5):
                self.assertEqual(self.client.get("/api/health/deezer").status_code, 200)
            health.assert_called_once()
            with patch.object(deezer, "session", object()):
                self.client.get("/api/health/deezer")
            self.assertEqual(health.call_count, 2)

    def test_failures_are_never_cached_and_recovery_shows_at_once(self):
        answers = [dc.DeezerClientError("down"), dc.DeezerClientError("still down"), True]
        with patch.object(dc, "health", side_effect=answers) as health:
            statuses = [self.client.get("/api/health/deezer").status_code for _ in range(4)]
        self.assertEqual(statuses, [500, 500, 200, 200])
        self.assertEqual(health.call_count, 3)

    def test_success_preserves_health_response_shape(self):
        with patch.object(dc, "health", return_value=True):
            response = self.client.get("/api/health/deezer")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"ok": True})

    def test_failed_health_returns_json_with_the_specific_cause(self):
        for cause in (
            dc.AuthExpired("DEEZER_ARL is invalid or expired: anonymous user"),
            dc.DeezerClientError("deezer.getUserData request failed (ReadTimeout)"),
        ):
            with self.subTest(cause=type(cause).__name__):
                with patch.object(dc, "health", side_effect=cause):
                    response = self.client.get("/api/health/deezer")
                self.assertEqual(response.status_code, 500)
                self.assertIn(str(cause), response.json()["detail"])
                self.assertEqual(response.headers["content-type"], "application/json")


if __name__ == "__main__":
    unittest.main()
