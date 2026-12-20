"""Admin-only, write-only updates of the single server-side account."""
import json
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
import requests

from app.routers import admin
from app.services import deezer, deezer_client as dc, deezer_settings as settings
from app.services.deezer_rate_limit import DeezerRateLimiter

URL = "/api/admin/settings/deezer"
OLD = "old-fixture-" * 5
NEW = "new-fixture-" * 5


def account(user_id=1):
    response = requests.Response()
    response.status_code = 200
    response._content = json.dumps({"results": {"USER": {
        "USER_ID": user_id, "OPTIONS": {
            "web_streaming": True, "web_sound_quality": {}, "license_token": "fixture",
        },
    }}}).encode()
    return response


class AdminSessionTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = root / ".deezer-arl.enc"
        self.enterContext(patch.multiple(
            admin.cfg, STORAGE_DIR=str(root / "storage"), JWT_SECRET="private-test-key",
            DEEZER_ARL=OLD, PUBLIC_APP_URL="https://music.example.org",
        ))
        self.enterContext(patch.object(dc, "DEEZER_ARL", OLD))
        self.old = deezer.create_session(OLD)
        self.enterContext(patch.multiple(
            deezer, session=self.old, _pending_quality=None, license_token="old-license",
            _website_quota=DeezerRateLimiter(),
        ))
        self.http = self.enterContext(patch.object(requests.Session, "send", return_value=account()))
        self.user = SimpleNamespace(is_admin=True)
        self.app = FastAPI()
        self.app.include_router(admin.router)
        self.app.dependency_overrides[admin.get_current_user] = lambda: self.user
        self.client = self.enterContext(TestClient(self.app))

    def test_only_admins_can_write_and_no_one_can_read(self):
        self.assertEqual(self.client.get(URL).status_code, 405)
        self.user.is_admin = False
        self.assertEqual(self.client.put(URL, json={"arl": NEW}).status_code, 403)
        self.app.dependency_overrides.clear()
        self.assertEqual(self.client.put(URL, json={"arl": NEW}).status_code, 401)
        self.http.assert_not_called()
        self.assertFalse(self.path.exists())

    def test_rejects_bad_requests_without_echoing_input_or_contacting_provider(self):
        for headers in ({"Sec-Fetch-Site": "cross-site"}, {"Origin": "https://other.example.org"}):
            self.assertEqual(self.client.put(URL, json={"arl": NEW}, headers=headers).status_code, 403)
        self.assertEqual(self.client.put(URL, content=NEW).status_code, 415)
        for body in [
            NEW, '{"arl":"' + NEW, json.dumps({"arl": {"secret": NEW}}),
            json.dumps({"arl": NEW, "other": NEW}), json.dumps({"arl": ""}),
            json.dumps({"arl": "arl=" + NEW}), json.dumps({"arl": NEW + "; sid=x"}),
            json.dumps({"arl": NEW + "\r\nX-Header: 1"}), json.dumps({"arl": NEW * 40}),
        ]:
            response = self.client.put(URL, content=body, headers={"Content-Type": "application/json"})
            self.assertEqual(response.status_code, 413 if len(body) > 2048 else 422)
            self.assertNotIn(NEW, response.text)
        self.http.assert_not_called()
        self.assertFalse(self.path.exists())

    def test_check_is_isolated_and_success_is_persistent_write_only_and_host_scoped(self):
        def verify(request, **options):
            self.assertIs(deezer.session, self.old)
            self.assertFalse(self.path.exists())
            self.assertTrue(request.url.startswith("https://www.deezer.com/"))
            self.assertEqual(options["timeout"], (3, 5))
            self.assertFalse(options["allow_redirects"])
            self.assertIn("arl=" + NEW, request.headers["Cookie"])
            return account()

        self.http.side_effect = verify
        response = self.client.put(URL, json={"arl": " " + NEW + " "})
        self.assertEqual((response.status_code, response.content), (204, b""))
        self.assertIn("no-store", response.headers["cache-control"])
        self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)
        self.assertNotIn(NEW.encode(), self.path.read_bytes())
        self.assertEqual(deezer.session.cookies["arl"], NEW)
        self.assertEqual(self.old.cookies["arl"], OLD)
        self.assertNotEqual(deezer.license_token, "old-license")
        for url in ["https://cdn.example.org/file", "http://www.deezer.com/"]:
            prepared = deezer.session.prepare_request(requests.Request("GET", url))
            self.assertNotIn(NEW, prepared.headers.get("Cookie", ""))
        dc.init_session()
        self.assertEqual(deezer.session.cookies["arl"], NEW)
        self.http.assert_called_once()

    def test_failed_checks_preserve_disk_and_active_session(self):
        settings.save_arl(OLD)
        original = self.path.read_bytes()
        for attempts, code in [
            ([account(0)], 400), ([requests.ReadTimeout(NEW), requests.ReadTimeout(NEW)], 500),
            ([dc.RateLimited(NEW, retry_after_sec=27)], 429),
        ]:
            self.http.reset_mock()
            self.http.side_effect = attempts
            response = self.client.put(URL, json={"arl": NEW})
            self.assertEqual(response.status_code, code)
            self.assertEqual(self.http.call_count, len(attempts))
            if code == 429:
                self.assertEqual(response.headers["Retry-After"], "27")
            self.assertNotIn(NEW, response.text)
            self.assertEqual(self.path.read_bytes(), original)
            self.assertIs(deezer.session, self.old)

    def test_one_slow_read_retries_only_the_isolated_check_then_commits_once(self):
        self.http.side_effect = [requests.ReadTimeout(NEW), account()]
        with patch.object(settings, "save_arl", wraps=settings.save_arl) as save:
            with self.assertLogs(deezer.logger, level="WARNING") as logged:
                response = self.client.put(URL, json={"arl": NEW})
        self.assertEqual(response.status_code, 204)
        self.assertNotIn(NEW, str(logged.output))
        self.assertEqual([call.kwargs["timeout"] for call in self.http.call_args_list], [(3, 5), (2, 3)])
        self.assertTrue(all(NEW in call.args[0].headers["Cookie"] for call in self.http.call_args_list))
        save.assert_called_once_with(NEW)
        self.assertEqual(deezer.session.cookies["arl"], NEW)

    def test_failed_atomic_write_leaves_the_old_session_and_no_temp_files(self):
        settings.save_arl(OLD)
        with patch.object(settings.os, "replace", side_effect=OSError(NEW)):
            response = self.client.put(URL, json={"arl": NEW})
        self.assertEqual(response.status_code, 500)
        self.assertNotIn(NEW, response.text)
        self.assertIs(deezer.session, self.old)
        self.assertEqual(list(self.path.parent.iterdir()), [self.path])
        self.assertEqual(settings.load_arl("unused"), OLD)

    def test_unreadable_override_disables_remote_access_until_repaired(self):
        settings.save_arl(OLD)
        with patch.object(admin.cfg, "JWT_SECRET", "rotated-test-key"):
            with self.assertLogs(dc.logger, level="ERROR") as logged:
                dc.init_session()
            self.assertNotIn(OLD, str(logged.output))
            with self.assertRaisesRegex(dc.DeezerClientError, "not initialized"):
                dc.health()
            self.http.assert_not_called()
            self.assertEqual(self.client.put(URL, json={"arl": NEW}).status_code, 204)
            self.assertEqual(settings.load_arl(OLD), NEW)
            self.assertTrue(dc.health())

    def test_refuses_to_store_under_the_public_development_key(self):
        with patch.object(admin.cfg, "JWT_SECRET", "dev-secret-change-me-in-production"):
            self.assertEqual(self.client.put(URL, json={"arl": NEW}).status_code, 500)
        self.assertFalse(self.path.exists())
        self.assertIs(deezer.session, self.old)
