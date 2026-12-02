"""People search: GET /api/users?q= finds approved accounts by display name."""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.auth import create_token
from app.db.models import User, UserFollow
from app.db.session import Base, get_db
from app.main import app
from app.services import connect_hub


class PeopleSearchTests(unittest.TestCase):
    def setUp(self) -> None:
        connect_hub.hub.reset_for_tests()
        self.tmp = tempfile.TemporaryDirectory()
        self.engine = create_engine(
            f"sqlite:///{Path(self.tmp.name) / 'people.db'}",
            connect_args={"check_same_thread": False},
        )
        Base.metadata.create_all(self.engine)
        self.SessionFactory = sessionmaker(
            bind=self.engine, autoflush=False, autocommit=False, expire_on_commit=False
        )
        with self.SessionFactory() as db:
            self.alice = User(email="a@example.test", password_hash="x", display_name="Alice", is_approved=True)
            self.jorg = User(email="j@example.test", password_hash="x", display_name="Jörg Ali", is_approved=True)
            self.malik = User(email="m@example.test", password_hash="x", display_name="Malika", is_approved=True)
            self.alina = User(email="al@example.test", password_hash="x", display_name="ALINA", is_approved=True)
            self.pending = User(email="p@example.test", password_hash="x", display_name="Alibaba", is_approved=False)
            self.admin = User(email="ad@example.test", password_hash="x", display_name="Alfred Admin", is_admin=True)
            self.nameless = User(email="ali@example.test", password_hash="x", display_name=None, is_approved=True)
            db.add_all([self.alice, self.jorg, self.malik, self.alina, self.pending, self.admin, self.nameless])
            db.commit()
            db.add_all([
                UserFollow(follower_id=self.alice.id, followee_id=self.jorg.id),
                UserFollow(follower_id=self.malik.id, followee_id=self.alice.id),
            ])
            db.commit()

        def override_db():
            s = self.SessionFactory()
            try:
                yield s
            finally:
                s.close()

        app.dependency_overrides[get_db] = override_db
        self.client = TestClient(app)
        self.headers = {"Cookie": f"sf_session={create_token(self.alice.id)}"}

    def tearDown(self) -> None:
        app.dependency_overrides.pop(get_db, None)
        self.engine.dispose()
        self.tmp.cleanup()

    def _search(self, q: str):
        return self.client.get("/api/users", params={"q": q}, headers=self.headers)

    def test_matches_case_insensitive_prefix_first_and_excludes_caller(self) -> None:
        resp = self._search("ali")
        self.assertEqual(resp.status_code, 200, resp.text)
        body = resp.json()
        # ALINA (name prefix), Jörg Ali (word prefix), Malika (inside); never
        # the caller, the unapproved account or the account without a name.
        self.assertEqual([r["display_name"] for r in body], ["ALINA", "Jörg Ali", "Malika"])
        by_name = {r["display_name"]: r for r in body}
        self.assertEqual(
            by_name["Jörg Ali"],
            {"id": self.jorg.id, "display_name": "Jörg Ali", "avatar_url": None, "following": True, "follows_you": False},
        )
        self.assertEqual((by_name["Malika"]["following"], by_name["Malika"]["follows_you"]), (False, True))
        self.assertEqual((by_name["ALINA"]["following"], by_name["ALINA"]["follows_you"]), (False, False))

    def test_folds_umlauts_and_lists_admins(self) -> None:
        self.assertEqual([r["id"] for r in self._search("JÖ").json()], [self.jorg.id])
        self.assertEqual([r["id"] for r in self._search("  alf ").json()], [self.admin.id])

    def test_rejects_queries_shorter_than_two_characters(self) -> None:
        self.assertEqual(self._search("a").status_code, 422)
        self.assertEqual(self._search("   x  ").status_code, 422)
        self.assertEqual(self.client.get("/api/users", headers=self.headers).status_code, 422)

    def test_limits_results_to_twenty(self) -> None:
        with self.SessionFactory() as db:
            db.add_all(
                User(email=f"zz{i}@example.test", password_hash="x", display_name=f"Zora {i:02d}", is_approved=True)
                for i in range(25)
            )
            db.commit()
        body = self._search("zora").json()
        self.assertEqual(len(body), 20)
        self.assertEqual(body[0]["display_name"], "Zora 00")

    def test_requires_login(self) -> None:
        self.assertEqual(self.client.get("/api/users", params={"q": "ali"}).status_code, 401)


if __name__ == "__main__":
    unittest.main()
