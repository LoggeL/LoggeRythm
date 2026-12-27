"""Admin operations against an isolated database and a temporary storage root."""
import tempfile
import unittest
from unittest.mock import patch

from fastapi import BackgroundTasks, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from support import memory_engine, use_sessions
from app.auth import create_token
from app.config import SESSION_COOKIE
from app.db.models import InviteCode, StoredTrack, User
from app.main import app
from app.routers import admin, auth, profile
from app.services import google_oauth


class AdminLifecycleTests(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(admin, "STORAGE_DIR", tmp))
        self.enterContext(patch.object(profile, "_AVATARS_DIR", tmp))
        engine = memory_engine(foreign_keys=True)
        self.addCleanup(engine.dispose)
        self.sessions = sessionmaker(bind=engine, expire_on_commit=False)
        use_sessions(self, self.sessions)
        with self.sessions.begin() as db:
            for uid in (1, 2, 3):
                db.add(User(id=uid, email=f"user{uid}@example.org", password_hash="x",
                            is_admin=uid == 1, is_approved=uid != 3))
        self.client = TestClient(app, headers={"Cookie": f"{SESSION_COOKIE}={create_token(1)}"})
        self.addCleanup(self.client.close)

    def test_admin_lists_and_approves_a_pending_account(self):
        users = self.client.get("/api/admin/users").json()
        self.assertEqual([u["is_approved"] for u in users], [True, True, False])
        self.assertNotIn("password_hash", users[0])
        member = {"Cookie": f"{SESSION_COOKIE}={create_token(2)}"}
        self.assertEqual(self.client.get("/api/admin/users", headers=member).status_code, 403)
        self.assertEqual(self.client.put("/api/admin/users/77/approve").status_code, 404)
        self.assertEqual(self.client.put("/api/admin/users/3/approve").status_code, 204)
        self.assertTrue(self.client.get("/api/admin/users").json()[2]["is_approved"])

    def test_storage_inventory_and_explicit_cleanup(self):
        with self.sessions.begin() as db:
            db.add(StoredTrack(deezer_id="41", title="Example", size_bytes=123, file_path="test"))
        info = self.client.get("/api/admin/storage").json()
        self.assertEqual((info["track_count"], info["total_bytes"]), (1, 123))
        self.assertEqual(info["tracks"][0]["deezer_id"], "41")
        self.assertGreater(info["disk_total"], 0)
        with patch.object(admin.storage, "cleanup_old", return_value={"removed": 1}) as cleanup:
            response = self.client.post("/api/admin/storage/cleanup")
            self.assertEqual(response.json(), {"removed": 1})
            cleanup.assert_called_once_with()

    def test_used_invite_remains_used_when_display_name_or_account_is_gone(self):
        response = self.client.post("/api/admin/invites")
        self.assertEqual(response.status_code, 200)
        code = response.json()["code"]
        self.assertIsNone(self.client.get("/api/admin/invites").json()[0]["used_by_name"])
        with self.sessions.begin() as db:
            account = auth.create_account(db, email="invited@example.org", password_hash="x",
                                          display_name=None, invite_code=code)
            self.assertTrue(account.is_approved)
            invited = account.id
        self.assertTrue(self.client.get("/api/admin/invites").json()[0]["used_by_name"])
        self.assertEqual(self.client.delete(f"/api/admin/users/{invited}").status_code, 204)
        self.assertTrue(self.client.get("/api/admin/invites").json()[0]["used_by_name"])
        status = self.client.get("/api/admin/status?check_deezer=false").json()
        self.assertEqual(status["content"]["invites_used"], 1)
        with self.sessions() as db:
            row = db.get(InviteCode, code)
            self.assertIsNone(row.used_by)
            self.assertIsNotNone(row.used_at)
            with self.assertRaises(HTTPException) as expired:
                auth.check_signup(db, email="other@example.org", invite_code=code)
            self.assertEqual(expired.exception.status_code, 400)
            with self.assertRaises(google_oauth.GoogleOAuthError) as google:
                auth._resolve_or_create_google_user(
                    db, google_oauth.GoogleIdentity("example", "other@example.org", None),
                    code, BackgroundTasks(),
                )
            self.assertEqual(google.exception.code, "invalid_invite")
