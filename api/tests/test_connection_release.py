"""Slow provider calls must not hold a database connection or block the event loop.

The database allows exactly one connection, so an endpoint that keeps its login
connection during a Deezer call, or needs a second one, fails here.
"""
import asyncio
import os
import tempfile
import unittest
import zipfile
from datetime import datetime
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import QueuePool

from support import create_schema, memory_engine, use_sessions
from app.auth import create_token
from app.config import SESSION_COOKIE
from app.db import session as db_session
from app.db.models import Like, Play, Playlist, PlaylistTrack, User, WeeklySelection
from app.db.session import release_connection
from app.main import app
from app.routers import home, playlists, radio, stream
from app.services import daypart_mix, deezer_discovery, storage
from app.services import deezer_client as dc

TRACK = {"id": "11", "title": "Song", "artist": "Artist", "artist_id": "5", "album": "Album"}


class ConnectionReleaseTests(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = directory.name
        self.engine = create_engine(
            f"sqlite:///{directory.name}/pool.db",
            connect_args={"check_same_thread": False},
            poolclass=QueuePool,
            pool_size=1,
            max_overflow=0,
            pool_timeout=2,
        )
        self.addCleanup(self.engine.dispose)
        create_schema(self.engine)
        # The same session options as production.
        sessions = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)
        with sessions() as db:
            user = User(email="user@example.com", password_hash="x", is_approved=True)
            db.add(user)
            db.flush()
            db.add_all(
                Play(user_id=user.id, deezer_id="11", title="Song", artist="Artist", artist_id="5",
                     played_at=datetime.utcnow())
                for _ in range(3)
            )
            db.add(Like(user_id=user.id, deezer_id="12", title="Liked"))
            playlist = Playlist(user_id=user.id, name="Road Trip")
            playlist.tracks.append(PlaylistTrack(deezer_id="11", title="Song", artist="Artist"))
            db.add(playlist)
            db.commit()
            self.playlist_id = playlist.id
            token = create_token(user.id)

        use_sessions(self, sessions)
        for cache in (home._mixes_cache, home._section_cache, home._radar_cache, home._daypart_cache):
            cache.discard_where(lambda _key: True)
        self.client = TestClient(app, cookies={SESSION_COOKIE: token})
        self.held: list[int] = []
        self.queries_on_event_loop: list[str] = []

        @event.listens_for(self.engine, "before_cursor_execute")
        def record(_conn, _cursor, statement, _parameters, _context, _executemany):
            try:
                asyncio.get_running_loop()
            except RuntimeError:
                return
            self.queries_on_event_loop.append(statement)

    def slow(self, result):
        """A provider call that records how many connections are in use."""
        def call(*_args, **_kwargs):
            self.held.append(self.engine.pool.checkedout())
            return result() if callable(result) else result
        return call

    def assert_released(self, response, status: int = 200) -> None:
        self.assertEqual(response.status_code, status, response.text[:500])
        self.assertTrue(self.held, "the provider call never ran")
        self.assertEqual(set(self.held), {0})
        self.assertEqual(self.queries_on_event_loop, [])
        self.assertEqual(self.engine.pool.checkedout(), 0)

    def test_stream(self) -> None:
        audio = os.path.join(self.directory, "11.mp3")
        with open(audio, "wb") as fh:
            fh.write(b"ID3" + b"\0" * 100)
        with patch.object(storage, "open_stream", side_effect=self.slow(audio)):
            self.assert_released(self.client.get("/api/tracks/11/stream"))

    def test_track_download(self) -> None:
        audio = os.path.join(self.directory, "11.mp3")
        with open(audio, "wb") as fh:
            fh.write(b"ID3" + b"\0" * 100)
        with (
            patch.object(stream.dc, "track_public", side_effect=self.slow(TRACK)),
            patch.object(storage, "materialize", side_effect=self.slow(audio)),
        ):
            self.assert_released(self.client.get("/api/tracks/11/download"))

    def test_playlist_export(self) -> None:
        def build(name, tracks, *, requested_by_user_id, entry_pattern):
            self.held.append(self.engine.pool.checkedout())
            self.assertEqual((name, [t.title for t in tracks]), ("Road Trip", ["Song"]))
            self.assertIsInstance(requested_by_user_id, int)
            path = os.path.join(self.directory, "export.zip")
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("song.mp3", b"audio")
            return path, "Road Trip.zip"

        with patch.object(playlists, "build_playlist_archive", side_effect=build):
            self.assert_released(self.client.get(f"/api/playlists/{self.playlist_id}/export"))

    def test_radio(self) -> None:
        with patch.object(radio, "_radio", side_effect=self.slow([TRACK])):
            self.assert_released(self.client.get("/api/radio/11"))

    def test_seeded_radio_still_excludes_recent_plays(self) -> None:
        with patch.object(radio, "_seeded_radio", side_effect=self.slow([TRACK])) as seeded:
            self.assert_released(self.client.post("/api/radio/seed", json={"track_ids": ["12"]}))
        self.assertIn("11", seeded.call_args.args[1])

    def test_home_shelves(self) -> None:
        for path in (
            "/api/home/mixes",
            "/api/home/because-you-listened",
            "/api/home/mood/chill",
            "/api/home/sections/mixes/items?key=weekly",
            "/api/home/sections/because/items?key=byl-artist",
        ):
            with (
                self.subTest(path=path),
                patch.object(deezer_discovery, "mood_tracks", side_effect=self.slow([TRACK])),
                patch.object(deezer_discovery, "track_mix_pool", side_effect=self.slow([TRACK])),
                patch.object(
                    deezer_discovery, "related_artists_tracks", side_effect=self.slow([TRACK])
                ),
                patch.object(dc, "dedupe_public_tracks", side_effect=lambda tracks, **_: tracks),
            ):
                # Exercise a cold provider call on both routes. A selection made by
                # /mixes is intentionally reused by the weekly shelf for seven days.
                if path.endswith("key=weekly"):
                    with Session(self.engine) as db:
                        db.query(WeeklySelection).delete()
                        db.commit()
                self.held.clear()
                self.assert_released(self.client.get(path))
                if path.endswith("key=weekly"):
                    self.held.clear()
                    self.assertEqual(self.client.get(path).status_code, 200)
                    self.assertEqual(self.held, [])

    def test_release_radar(self) -> None:
        with (
            patch.object(home, "_artist_new_tracks", side_effect=self.slow([])),
            patch.object(home.radar_preload, "schedule"),
        ):
            self.assert_released(self.client.get("/api/home/release-radar"))

    def test_daypart_mix(self) -> None:
        def compose(slot, *_args):
            self.held.append(self.engine.pool.checkedout())
            return daypart_mix.unavailable(slot)

        with (
            patch.object(daypart_mix, "MIN_SEED_TRACKS", 0),
            patch.object(daypart_mix, "compose", side_effect=compose),
        ):
            self.assert_released(self.client.get("/api/home/daypart-mix?tz=Europe/Berlin"))


class ReleaseConnectionTests(unittest.TestCase):
    def test_unsaved_changes_are_an_error_not_a_hidden_commit(self) -> None:
        engine = memory_engine()
        self.addCleanup(engine.dispose)
        with Session(engine) as db:
            db.add(User(email="new@example.com", password_hash="x"))
            with self.assertRaisesRegex(RuntimeError, "unsaved changes"):
                release_connection(db)


class PoolSizeTests(unittest.TestCase):
    def test_file_database_has_room_for_every_worker_thread_twice(self) -> None:
        if not db_session._SQLITE_FILE_BACKED:
            self.skipTest("DATABASE_URL is not a SQLite file")
        pool = db_session.engine.pool
        self.assertGreaterEqual(pool.size() + pool._max_overflow, 80)


if __name__ == "__main__":
    unittest.main()
