"""The app's SQLite engine runs in WAL mode with a generous busy timeout."""
from __future__ import annotations

import unittest

from sqlalchemy import create_engine, text

from app.db import session


class AppEngineSqlitePragmaTests(unittest.TestCase):
    def test_app_engine_uses_wal_normal_sync_and_busy_timeout(self) -> None:
        if session.engine.dialect.name != "sqlite":
            self.skipTest("DATABASE_URL is not SQLite")
        if not session._SQLITE_FILE_BACKED:
            self.skipTest("DATABASE_URL is an in-memory SQLite database")
        with session.engine.connect() as conn:
            self.assertEqual(conn.execute(text("PRAGMA journal_mode")).scalar(), "wal")
            # 1 == NORMAL
            self.assertEqual(conn.execute(text("PRAGMA synchronous")).scalar(), 1)
            self.assertEqual(conn.execute(text("PRAGMA busy_timeout")).scalar(), 15000)
            # 2 == MEMORY
            self.assertEqual(conn.execute(text("PRAGMA temp_store")).scalar(), 2)
            # The global casefold function is still registered alongside.
            self.assertEqual(
                conn.execute(text("SELECT lr_casefold('ÄRZTE')")).scalar(), "ärzte"
            )

    def test_other_engines_keep_their_own_defaults(self) -> None:
        # Test engines are often :memory:, where WAL is impossible; the app
        # engine's listener must not touch (or fail) them.
        engine = create_engine("sqlite+pysqlite:///:memory:")
        try:
            with engine.connect() as conn:
                self.assertEqual(
                    conn.execute(text("PRAGMA journal_mode")).scalar(), "memory"
                )
        finally:
            engine.dispose()

    def test_file_backed_detection(self) -> None:
        self.assertTrue(session._sqlite_is_file_backed("/data/spotifrei.db"))
        self.assertTrue(session._sqlite_is_file_backed("./spotifrei.db"))
        self.assertFalse(session._sqlite_is_file_backed(None))
        self.assertFalse(session._sqlite_is_file_backed(""))
        self.assertFalse(session._sqlite_is_file_backed(":memory:"))
        self.assertFalse(
            session._sqlite_is_file_backed("file:shared?mode=memory&cache=shared")
        )


if __name__ == "__main__":
    unittest.main()
