"""Overlapping lyric requests must share external work and preserve both versions."""
from __future__ import annotations

import json
import tempfile
import threading
import unittest
import weakref
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from sqlalchemy.orm import sessionmaker

from support import file_engine
from app.db.models import StoredLyrics, StoredLyricsTranslation, User
from app.routers import lyrics
from app.services import concurrency, lyrics_jobs, lyrics_translation


PROVIDER = [{"t": 1.0, "text": "test"}]
TRANSCRIPT = [{"t": 1.0, "text": "test", "words": [{"text": "test", "t": 1.0, "end": 1.2}]}]


class ParallelLyricsTests(unittest.TestCase):
    def setUp(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.engine = file_engine(Path(directory) / "lyrics.db")
        self.addCleanup(self.engine.dispose)
        self.sessions = sessionmaker(bind=self.engine, expire_on_commit=False)
        with self.sessions.begin() as db:
            db.add(User(id=1, email="a@example.test", password_hash="x"))
        self.enterContext(patch.object(lyrics_jobs, "configured", return_value=True))

    def request(self, variant, track="1"):
        with self.sessions() as db:
            user = db.get(User, 1)
            if variant == "translation":
                return lyrics.lyrics_translation_endpoint(track, "de", "default", user, db)
            return lyrics.lyrics("A", "B", track, None, None, variant, user, db)

    def provider(self, *args):
        return {"lines": PROVIDER, "source": "lrclib", "synced": True, "ai_generated": False}

    def seed(self):
        with self.sessions.begin() as db:
            db.add(StoredLyrics(deezer_id="1", lines_json=json.dumps(PROVIDER)))

    def test_slow_provider_cannot_overwrite_a_parallel_transcription(self):
        def lookup(*args):
            self.assertEqual(self.engine.pool.checkedout(), 0)
            self.request("ai")
            return self.provider()

        with (
            patch.object(lyrics, "_fetch", side_effect=lookup),
            patch.object(lyrics_jobs, "transcribe", return_value=TRANSCRIPT) as transcribe,
        ):
            self.assertEqual(self.request("default")["source"], "lrclib")
            self.assertTrue(self.request("ai")["cached"])
            transcribe.assert_called_once()

    def test_slow_transcription_preserves_provider_lyrics_written_while_it_ran(self):
        def transcribe(*args, **kwargs):
            self.assertEqual(self.engine.pool.checkedout(), 0)
            self.request("default")
            return TRANSCRIPT

        with (
            patch.object(lyrics, "_fetch", side_effect=self.provider),
            patch.object(lyrics_jobs, "transcribe", side_effect=transcribe),
        ):
            self.request("ai")
            self.assertEqual(self.request("default")["source"], "lrclib")
            self.assertEqual(self.request("ai")["lines"], TRANSCRIPT)

    def test_ai_and_word_timings_share_one_call_and_no_db_connections(self):
        self.seed()
        entered = threading.Event()
        joined = threading.Event()
        release = threading.Event()

        def transcribe(*args, **kwargs):
            entered.set()
            self.assertTrue(release.wait(5))
            return TRANSCRIPT

        joined_jobs = []
        submit = lyrics_jobs.queue.submit

        def observe(*args, **kwargs):
            job = submit(*args, **kwargs)
            if joined_jobs:
                self.assertIs(joined_jobs[0], job)
                joined.set()
            joined_jobs.append(job)
            return job

        with (
            patch.object(lyrics_jobs, "transcribe", side_effect=transcribe) as upstream,
            patch.object(lyrics_jobs.queue, "submit", side_effect=observe),
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            try:
                first = pool.submit(self.request, "ai")
                self.assertTrue(entered.wait(5))
                second = pool.submit(self.request, "words")
                self.assertTrue(joined.wait(5))
                self.assertEqual(self.engine.pool.checkedout(), 0)
            finally:
                release.set()
            self.assertEqual(first.result(timeout=5)["lines"], TRANSCRIPT)
            self.assertEqual(second.result(timeout=5)["word_alignment"]["aligned_lines"], 1)
            upstream.assert_called_once()

    def test_a_failed_shared_load_releases_waiters_and_can_be_retried(self):
        requests = concurrency.ActiveLoads()
        joined = threading.Event()

        class ObservedFuture(Future):
            def result(self, timeout=None):
                joined.set()
                return super().result(timeout)

        def fail():
            self.assertTrue(joined.wait(5))
            raise RuntimeError("quota exhausted")

        with (
            patch.object(concurrency, "Future", ObservedFuture),
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            jobs = [pool.submit(requests.run, "a", fail) for _ in range(2)]
            self.assertEqual(requests.run("b", lambda: "ok"), "ok")
            for job in jobs:
                with self.assertRaisesRegex(RuntimeError, "quota exhausted"):
                    job.result(timeout=5)
        self.assertEqual(requests.run("a", lambda: "retry"), "retry")

    def test_per_track_locks_are_reclaimed_when_idle(self):
        locks = concurrency.TrackLocks()
        first = locks("a")
        reference = weakref.ref(first)
        with first:
            self.assertIs(locks("a"), first)
            self.assertIsNot(locks("b"), first)
        del first
        self.assertIsNone(reference())

    def test_translation_rejects_stale_results_and_does_not_hold_a_connection(self):
        self.seed()

        def translate(*args):
            self.assertEqual(self.engine.pool.checkedout(), 0)
            with self.sessions.begin() as db:
                db.get(StoredLyrics, "1").lines_json = json.dumps([{"t": 0.5, "text": "new"}])
            return lyrics_translation.LyricsTranslation("en", False, ["test"], "mock")

        with (
            patch.object(lyrics_translation, "GROQ_API_KEY", "test-key"),
            patch.object(lyrics_translation, "translate_lines", side_effect=translate),
            self.assertRaises(HTTPException) as ctx,
        ):
            self.request("translation")
        self.assertEqual(ctx.exception.status_code, 409)
        with self.sessions() as db:
            self.assertIsNone(db.get(StoredLyricsTranslation, ("1", "de", "default")))

    def test_invalid_ids_are_rejected_before_provider_work(self):
        with patch.object(lyrics, "_fetch") as fetch:
            for value in ("²", "٧", "1" * 33):
                with self.subTest(track=value):
                    with self.assertRaises(HTTPException) as ctx:
                        self.request("default", value)
                    self.assertEqual(ctx.exception.status_code, 400)
            fetch.assert_not_called()
