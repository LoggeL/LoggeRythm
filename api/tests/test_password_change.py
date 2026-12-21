"""PATCH /api/me: a new password or e-mail needs the current password and, for the former, ends every older session."""
import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from jose import jwt
from sqlalchemy.orm import sessionmaker

from support import memory_engine, use_sessions
from app.auth import hash_password, verify_password
from app.config import JWT_ALGORITHM, JWT_SECRET, SESSION_COOKIE
from app.db.models import User
from app.main import app
from app.routers import resolve
from app.services import connect_hub
from app.services.spotify import SpotifyBadLink


class PasswordChangeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = memory_engine()
        self.Session = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)
        with self.Session() as db:
            user = User(email="user@example.com", password_hash=hash_password("old-password"), is_approved=True)
            db.add(user)
            db.commit()
            self.user_id = user.id

        use_sessions(self, self.Session)
        self.addCleanup(self.engine.dispose)
        # Issued a minute ago, like any session that existed before the change.
        now = int(time.time())
        self.old_token = jwt.encode(
            {"sub": str(self.user_id), "iat": now - 60, "exp": now + 3600},
            JWT_SECRET,
            algorithm=JWT_ALGORITHM,
        )
        self.evict = self.enterContext(patch.object(connect_hub.hub, "evict_user"))

    def client(self, token: str) -> TestClient:
        return TestClient(app, cookies={SESSION_COOKIE: token})

    def status(self, token: str) -> int:
        return self.client(token).get("/api/auth/me").status_code

    def test_new_password_revokes_other_sessions_and_keeps_this_client(self) -> None:
        self.assertEqual(self.status(self.old_token), 200)
        response = self.client(self.old_token).patch("/api/me", json={"password": "new-password", "current_password": "old-password"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.status(self.old_token), 401)
        self.assertEqual(self.status(response.cookies[SESSION_COOKIE]), 200)
        self.evict.assert_called_once()
        self.assertEqual(self.evict.call_args.args, (self.user_id,))

    def test_other_profile_changes_leave_sessions_alone(self) -> None:
        response = self.client(self.old_token).patch("/api/me", json={"display_name": "New"})
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("set-cookie", response.headers)
        self.assertEqual(self.status(self.old_token), 200)
        self.evict.assert_not_called()

    def test_password_and_email_need_the_right_current_password(self) -> None:
        client = self.client(self.old_token)
        for change in ({"password": "new-password"}, {"email": "thief@example.com"}):
            for given, message in (({}, "aktuelles Passwort"), ({"current_password": "guess"}, "stimmt nicht")):
                with self.subTest(change=change, given=given):
                    response = client.patch("/api/me", json={**change, **given, "display_name": "Thief"})
                    self.assertEqual(response.status_code, 403)
                    self.assertIn(message, response.json()["detail"])
        with self.Session() as db:
            user = db.get(User, self.user_id)
            self.assertEqual((user.email, user.display_name), ("user@example.com", None))
            self.assertTrue(verify_password("old-password", user.password_hash))
        self.assertEqual(self.status(self.old_token), 200)

        response = client.patch("/api/me", json={"email": "New@example.com", "current_password": "old-password"})
        self.assertEqual((response.status_code, response.json()["email"]), (200, "new@example.com"))

    def test_an_unchanged_email_needs_no_password(self) -> None:
        response = self.client(self.old_token).patch("/api/me", json={"email": "User@Example.com"})
        self.assertEqual(response.status_code, 200)

    def test_an_account_without_a_password_can_set_its_first_one(self) -> None:
        with self.Session() as db:
            db.get(User, self.user_id).password_hash = ""
            db.commit()
        response = self.client(self.old_token).patch("/api/me", json={"password": "new-password"})
        self.assertEqual((response.status_code, response.json()["has_password"]), (200, True))

    def test_spotify_links_are_resolved_for_signed_in_accounts_only(self) -> None:
        url = "/api/resolve?url=spotify:track:abc"
        with patch.object(resolve, "resolve_link", side_effect=SpotifyBadLink("Kein Link")) as resolve_link:
            self.assertEqual(TestClient(app).get(url).status_code, 401)
            resolve_link.assert_not_called()
            self.assertEqual(self.client(self.old_token).get(url).status_code, 400)
            resolve_link.assert_called_once()


if __name__ == "__main__":
    unittest.main()
