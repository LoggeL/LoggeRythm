"""PATCH /api/me with a new password ends every older session."""
import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from jose import jwt
from sqlalchemy.orm import sessionmaker

from support import memory_engine, use_sessions
from app.config import JWT_ALGORITHM, JWT_SECRET, SESSION_COOKIE
from app.db.models import User
from app.main import app
from app.services import connect_hub


class PasswordChangeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = memory_engine()
        self.Session = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)
        with self.Session() as db:
            user = User(email="user@example.com", password_hash="old", is_approved=True)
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
        response = self.client(self.old_token).patch("/api/me", json={"password": "new-password"})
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


if __name__ == "__main__":
    unittest.main()
