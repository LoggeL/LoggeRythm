"""Account-synced Auto-Radio setting (`/api/me/settings`) and DB migration tests."""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import sessionmaker

from app.auth import create_token
from app.db.models import User
from app.db.session import Base, get_db
from app.main import _run_column_migrations, app


class AutoRadioSettingsTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        db_path = Path(self._tmp.name) / "test.db"
        self.engine = create_engine(
            f"sqlite:///{db_path}", connect_args={"check_same_thread": False}
        )
        Base.metadata.create_all(bind=self.engine)
        self.Session = sessionmaker(bind=self.engine, autoflush=False, autocommit=False)
        with self.Session() as db:
            user = User(
                email="listener@example.test",
                password_hash="",
                display_name="Listener",
                is_admin=True,
                is_approved=True,
            )
            db.add(user)
            db.commit()
            db.refresh(user)
            self.user_id = user.id

        def _override_db():
            db = self.Session()
            try:
                yield db
            finally:
                db.close()

        self._prev_override = app.dependency_overrides.get(get_db)
        app.dependency_overrides[get_db] = _override_db
        self.client = TestClient(app)
        self.headers = {"Cookie": f"sf_session={create_token(self.user_id)}"}

    def tearDown(self) -> None:
        if self._prev_override is None:
            app.dependency_overrides.pop(get_db, None)
        else:
            app.dependency_overrides[get_db] = self._prev_override
        self.engine.dispose()
        self._tmp.cleanup()

    def test_auto_radio_defaults_to_enabled_and_toggles_via_patch(self) -> None:
        initial = self.client.get("/api/me/settings", headers=self.headers)
        self.assertEqual(initial.status_code, 200)
        body = initial.json()
        self.assertTrue(body["auto_radio_enabled"])

        off = self.client.patch(
            "/api/me/settings",
            json={"auto_radio_enabled": False},
            headers=self.headers,
        )
        self.assertEqual(off.status_code, 200)
        self.assertFalse(off.json()["auto_radio_enabled"])

        # Omitting auto_radio_enabled on an unrelated PATCH keeps the stored choice.
        other = self.client.patch(
            "/api/me/settings",
            json={"crossfade_enabled": True},
            headers=self.headers,
        )
        self.assertEqual(other.status_code, 200)
        self.assertFalse(other.json()["auto_radio_enabled"])
        self.assertTrue(other.json()["crossfade_enabled"])

        on = self.client.patch(
            "/api/me/settings",
            json={"auto_radio_enabled": True},
            headers=self.headers,
        )
        self.assertEqual(on.status_code, 200)
        self.assertTrue(on.json()["auto_radio_enabled"])

        reloaded = self.client.get("/api/me/settings", headers=self.headers)
        self.assertEqual(reloaded.status_code, 200)
        self.assertTrue(reloaded.json()["auto_radio_enabled"])

    def test_invalid_auto_radio_value_rejected(self) -> None:
        resp = self.client.patch(
            "/api/me/settings",
            json={"auto_radio_enabled": "not-a-bool"},
            headers=self.headers,
        )
        self.assertEqual(resp.status_code, 422)

    def test_portable_migration_adds_auto_radio_enabled_with_default_true(self) -> None:
        legacy_path = Path(self._tmp.name) / "legacy.db"
        legacy_engine = create_engine(
            f"sqlite:///{legacy_path}", connect_args={"check_same_thread": False}
        )
        try:
            with legacy_engine.begin() as conn:
                conn.execute(
                    text(
                        """
                        CREATE TABLE users (
                            id INTEGER PRIMARY KEY,
                            email VARCHAR(320) NOT NULL UNIQUE,
                            password_hash VARCHAR(255) NOT NULL DEFAULT ''
                        )
                        """
                    )
                )
                conn.execute(
                    text(
                        "INSERT INTO users (id, email, password_hash) VALUES (1, 'old@example.test', '')"
                    )
                )
            _run_column_migrations(legacy_engine)
            cols = {c["name"] for c in inspect(legacy_engine).get_columns("users")}
            self.assertIn("auto_radio_enabled", cols)
            with legacy_engine.connect() as conn:
                val = conn.execute(
                    text("SELECT auto_radio_enabled FROM users WHERE id = 1")
                ).scalar_one()
            self.assertEqual(bool(val), True)
        finally:
            legacy_engine.dispose()


if __name__ == "__main__":
    unittest.main()
