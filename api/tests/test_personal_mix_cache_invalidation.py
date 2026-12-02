"""Play-seeded home caches („Für dich" mixes, mixes section) follow the history.

History deletes and account deletion drop the account's entries, and a
reused SQLite user id never inherits the deleted account's shelves.
"""
from __future__ import annotations

import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.auth import create_token
from app.db.models import Play, User
from app.db.session import Base, get_db
from app.main import app
from app.routers import home, profile


def _shelf(key: str) -> home.Shelf:
    return home.Shelf(key=key, title=key, tracks=[])


def _clear_caches() -> None:
    for cache in (home._mixes_cache, home._section_cache):
        with cache.lock:
            cache.cache.clear()
            cache.inflight.clear()


class PersonalMixCacheInvalidationTests(unittest.TestCase):
    def setUp(self) -> None:
        _clear_caches()
        self.addCleanup(_clear_caches)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.engine = create_engine(
            f"sqlite:///{Path(self.tmp.name) / 'mixes.db'}",
            connect_args={"check_same_thread": False},
        )
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.SessionFactory = sessionmaker(
            bind=self.engine, autoflush=False, autocommit=False, expire_on_commit=False
        )
        self.alice = self._add_user("alice@example.test")
        with self.SessionFactory() as db:
            now = datetime.now(timezone.utc).replace(tzinfo=None)
            plays = [
                Play(user_id=self.alice.id, deezer_id=str(100 + i), title="t", artist="a",
                     played_at=now - timedelta(hours=i + 1))
                for i in range(3)
            ]
            db.add_all(plays)
            db.commit()
            self.play_ids = [p.id for p in plays]

        def override_db():
            s = self.SessionFactory()
            try:
                yield s
            finally:
                s.close()

        app.dependency_overrides[get_db] = override_db
        self.addCleanup(app.dependency_overrides.pop, get_db, None)
        self.client = TestClient(app)

    def _add_user(self, email: str) -> User:
        with self.SessionFactory() as db:
            user = User(email=email, password_hash="x", is_approved=True)
            db.add(user)
            db.commit()
            return user

    def _headers(self, user: User) -> dict[str, str]:
        return {"Cookie": f"sf_session={create_token(user.id)}"}

    def _load_both(self, user: User) -> tuple[list[str], list[str]]:
        mixes = self.client.get("/api/home/mixes", headers=self._headers(user))
        self.assertEqual(mixes.status_code, 200, mixes.text)
        section = self.client.get(
            "/api/home/sections/mixes/items", params={"key": "weekly"},
            headers=self._headers(user),
        )
        self.assertEqual(section.status_code, 200, section.text)
        return [s["key"] for s in mixes.json()], [s["key"] for s in section.json()]

    def test_history_entry_delete_recomposes_mixes(self) -> None:
        with patch.object(home, "_build_mixes", return_value=[_shelf("weekly")]) as build:
            self._load_both(self.alice)
            self._load_both(self.alice)
            self.assertEqual(build.call_count, 2)  # one per cache, then cached

            response = self.client.delete(
                f"/api/me/history/{self.play_ids[0]}", headers=self._headers(self.alice)
            )
            self.assertEqual(response.status_code, 204, response.text)
            self._load_both(self.alice)
            self.assertEqual(build.call_count, 4)

    def test_history_range_delete_recomposes_mixes_only_when_something_was_deleted(self) -> None:
        now = datetime.now(timezone.utc)
        with patch.object(home, "_build_mixes", return_value=[_shelf("weekly")]) as build:
            self._load_both(self.alice)
            self.assertEqual(build.call_count, 2)

            empty = self.client.delete(
                "/api/me/history",
                params={"since": (now - timedelta(days=30)).isoformat(),
                        "until": (now - timedelta(days=20)).isoformat()},
                headers=self._headers(self.alice),
            )
            self.assertEqual(empty.json(), {"deleted": 0})
            self._load_both(self.alice)
            self.assertEqual(build.call_count, 2)

            week = self.client.delete(
                "/api/me/history",
                params={"since": (now - timedelta(days=7)).isoformat(), "until": now.isoformat()},
                headers=self._headers(self.alice),
            )
            self.assertEqual(week.json(), {"deleted": 3})
            self._load_both(self.alice)
            self.assertEqual(build.call_count, 4)

    def test_discard_moves_a_load_in_flight_to_an_orphaned_key(self) -> None:
        before = home._personal_cache_owner(self.alice)
        home.discard_personal_mixes(self.alice.id)
        after = home._personal_cache_owner(self.alice)
        self.assertNotEqual(before, after)
        # A load that started before the discard stores under `before`, which
        # no later request asks for.
        home._mixes_cache.put((before, frozenset()), [_shelf("stale")])
        with patch.object(home, "_build_mixes", return_value=[_shelf("fresh")]):
            body = self.client.get("/api/home/mixes", headers=self._headers(self.alice))
        self.assertEqual([s["key"] for s in body.json()], ["fresh"])

    def test_reused_user_id_never_gets_the_deleted_accounts_mixes(self) -> None:
        # Alice is the newest account, so SQLite hands her id to the next one.
        with patch.object(home, "_build_mixes", return_value=[_shelf("alice-weekly")]):
            self.assertEqual(
                self._load_both(self.alice), (["alice-weekly"], ["alice-weekly"])
            )
        with self.SessionFactory() as db:
            profile.purge_user_account(db, db.get(User, self.alice.id))
        for cache in (home._mixes_cache, home._section_cache):
            with cache.lock:
                self.assertFalse(
                    [k for k in cache.cache if k[0] is not None and k[0][0] == self.alice.id]
                )

        bob = self._add_user("bob@example.test")
        self.assertEqual(bob.id, self.alice.id)
        with patch.object(home, "_build_mixes", return_value=[_shelf("bob-weekly")]):
            self.assertEqual(self._load_both(bob), (["bob-weekly"], ["bob-weekly"]))

    def test_reused_user_id_with_other_created_at_is_another_cache_owner(self) -> None:
        reused = User(id=self.alice.id, created_at=self.alice.created_at + timedelta(seconds=1))
        self.assertNotEqual(
            home._personal_cache_owner(self.alice), home._personal_cache_owner(reused)
        )


if __name__ == "__main__":
    unittest.main()
