"""Lookups by Deezer id across all users must not scan likes and playlists."""
import unittest
from datetime import datetime

from sqlalchemy import inspect
from sqlalchemy.orm import Session

from support import memory_engine
from app.db.models import Like, PlaylistTrack, StoredTrack
from app.main import _run_column_migrations
from app.services import storage

_INDEXES = {"likes": "ix_likes_deezer_id", "playlist_tracks": "ix_playlist_tracks_deezer_id"}


class DeezerIdIndexTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = memory_engine()
        self.addCleanup(self.engine.dispose)

    def names(self, table: str) -> set[str]:
        return {index["name"] for index in inspect(self.engine).get_indexes(table)}

    def test_existing_database_gets_the_indexes_idempotently(self) -> None:
        with self.engine.begin() as conn:
            for name in _INDEXES.values():
                conn.exec_driver_sql(f"DROP INDEX {name}")
        for _ in range(2):
            _run_column_migrations(self.engine)
            for table, name in _INDEXES.items():
                self.assertIn(name, self.names(table))

    def test_eviction_query_and_gain_updates_use_them(self) -> None:
        with Session(self.engine) as db:
            query = db.query(StoredTrack.deezer_id).filter(*storage._evictable(datetime(2026, 1, 1)))
            sql = str(query.statement.compile(self.engine, compile_kwargs={"literal_binds": True}))
        statements = [sql] + [
            f"UPDATE {model.__tablename__} SET loudness_gain_db = 1 WHERE deezer_id = '1'"
            for model in (Like, PlaylistTrack)
        ]
        with self.engine.connect() as conn:
            plans = [
                " ".join(row[3] for row in conn.exec_driver_sql(f"EXPLAIN QUERY PLAN {s}"))
                for s in statements
            ]
        for name in _INDEXES.values():
            self.assertIn(name, plans[0])
        self.assertIn(_INDEXES["likes"], plans[1])
        self.assertIn(_INDEXES["playlist_tracks"], plans[2])


if __name__ == "__main__":
    unittest.main()
