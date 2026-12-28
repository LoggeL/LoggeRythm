"""Polling, upgrades and worker lifetime against the complete HTTP route."""

from __future__ import annotations

import io
import json
import os
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import MagicMock, Mock, patch

from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker
from support import file_engine, use_sessions

from app.auth import create_token
from app.db.models import StoredLyrics, User
from app.main import app
from app.routers import lyrics
from app.schemas.karaoke import KaraokeLyricsData
from app.services import lyrics_jobs as jobs
from app.services.karaoke import ASR_SOURCE, NO_WORDS_EXIT_CODE, service

NEW = [{"t": 1.0, "text": "Test", "words": [{"t": 1.0, "end": 1.2, "text": "Test"}]}]
OLD = [{"t": 1.0, "text": "Bisher"}]
MISS = {"source": None, "lines": None, "synced": False, "ai_generated": False}


class AsyncLyricsTests(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.engine = file_engine(Path(tmp) / "lyrics.db")
        self.addCleanup(self.engine.dispose)
        self.sessions = sessionmaker(bind=self.engine, expire_on_commit=False)
        with self.sessions.begin() as db:
            db.add(
                User(id=1, email="a@example.test", password_hash="x", is_approved=True)
            )
        use_sessions(self, self.sessions)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.queue = jobs.RecognitionQueue()
        self.enterContext(patch.object(jobs, "queue", self.queue))
        self.addCleanup(self.queue.shutdown)
        self.enterContext(patch.object(jobs, "configured", return_value=True))
        self.fetch = self.enterContext(
            patch.object(lyrics, "_fetch", return_value=MISS.copy())
        )
        self.started = threading.Event()
        self.release = threading.Event()
        self.addCleanup(self.release.set)
        self.runs = []

        def recognize(track, *, user_id, job):
            self.assertEqual(user_id, 1)
            job.stage = "transcribing"
            self.runs.append(job)
            self.started.set()
            self.assertTrue(self.release.wait(5))
            if isinstance(self.result, Exception):
                raise self.result
            return self.result

        self.result = NEW
        self.worker = self.enterContext(
            patch.object(jobs, "transcribe", side_effect=recognize)
        )

    def get(self, variant="default", action=None, track="1", *, sync=False):
        headers = {
            "Cookie": f"sf_session={create_token(1)}",
            "Prefer": "wait=0, respond-async",
        }
        if sync:
            del headers["Prefer"]
        if action:
            headers["X-Lyrics-Action"] = action
        r = self.client.get(
            "/api/lyrics",
            headers=headers,
            params={
                "artist": "Artist",
                "title": "Title",
                "deezer_id": track,
                "variant": variant,
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def insert_old(self, secondary=False):
        with self.sessions.begin() as db:
            row = StoredLyrics(
                deezer_id="1",
                synced=True,
                lines_json=json.dumps(OLD),
                ai_generated=not secondary,
                source="lrclib" if secondary else "groq-word-v4",
            )
            if secondary:
                row.whisper_lines_json = json.dumps(OLD)
                row.whisper_source = "groq-word-v4"
            db.add(row)

    def test_no_words_is_a_retryable_miss_for_old_and_new_clients(self):
        self.release.set()
        self.result = jobs.NoWords("Keine verständlichen Wörter erkannt.")
        with self.assertLogs(jobs.log, "INFO") as seen:
            first = self.get(sync=True)
            self.assertIsNone(first["lines"])
            self.assertFalse(first["instrumental"])
            self.assertFalse(first["ai_generated"])
            self.assertFalse(first["synced"])
            self.assertEqual(first["transcription"], {
                "state": "failed", "message": str(self.result),
            })
            self.assertEqual(self.get(action="poll"), first)
            self.assertEqual(self.get(sync=True), first)
            self.assertEqual(self.get("ai", sync=True)["transcription"], first["transcription"])
            self.worker.assert_called_once()
        self.assertTrue(all(record.levelname == "INFO" for record in seen.records))
        with self.sessions() as db:
            self.assertIsNone(db.get(StoredLyrics, "1"))
        self.result = NEW
        self.assertEqual(self.get(action="retry", sync=True)["lines"], NEW)
        self.assertEqual(self.worker.call_count, 2)

    def test_no_words_keeps_prior_text_and_does_not_replace_provider(self):
        self.insert_old(secondary=True)
        self.result = jobs.NoWords("Keine verständlichen Wörter erkannt.")
        self.release.set()
        self.assertEqual(self.get("ai")["lines"], OLD)
        self.assertTrue(self.started.wait(5))
        with self.assertRaises(jobs.NoWords):
            self.runs[0].future.result(timeout=5)
        for variant in ("ai", "words"):
            result = self.get(variant, "poll")
            self.assertEqual(result["lines"], OLD)
            self.assertEqual(result["transcription"]["state"], "failed")
        self.worker.assert_called_once()
        with self.sessions() as db:
            stored = db.get(StoredLyrics, "1")
            self.assertEqual(stored.source, "lrclib")
            self.assertEqual(stored.whisper_source, "groq-word-v4")
            self.assertFalse(stored.instrumental)

    def test_explicit_ai_can_check_instrumental_without_changing_provider_label(self):
        self.fetch.return_value = {
            "lines": [],
            "synced": False,
            "source": "lrclib",
            "instrumental": True,
            "ai_generated": False,
        }
        self.assertTrue(self.get()["instrumental"])
        self.assertTrue(self.get()["instrumental"])
        self.worker.assert_not_called()
        self.assertIn("transcription", self.get("ai"))
        self.assertTrue(self.started.wait(5))
        self.assertTrue(self.get()["instrumental"])
        self.release.set()
        self.runs[0].future.result(timeout=5)
        self.assertEqual(self.get("ai", "poll")["lines"], NEW)
        result = self.get()
        self.assertTrue(result["instrumental"])
        self.assertEqual(result["source"], "lrclib")
        self.assertEqual(result["lines"], [])
        self.fetch.assert_called_once()
        self.worker.assert_called_once()

    def test_cold_miss_poll_and_ai_share_one_job_without_db_or_provider_traffic(self):
        r = self.get()
        self.assertIsNone(r["lines"])
        self.assertTrue(self.started.wait(5))
        for variant in ["default", "ai", "default"]:
            self.assertEqual(
                self.get(variant, "poll")["transcription"],
                {
                    "state": "processing",
                    "stage": "transcribing",
                },
            )
        self.assertEqual(self.engine.pool.checkedout(), 0)
        self.release.set()
        self.runs[0].future.result(timeout=5)
        for variant in ["default", "ai"]:
            result = self.get(variant, "poll")
            self.assertNotIn("transcription", result)
            self.assertEqual(result["lines"], NEW)
            self.assertEqual(result["source"], ASR_SOURCE)
        self.fetch.assert_called_once()
        self.worker.assert_called_once()

    def test_secondary_ai_and_provider_timing_wait_for_the_same_upgrade(self):
        self.insert_old(secondary=True)
        self.assertEqual(self.get("words")["source"], "lrclib")
        self.assertTrue(self.started.wait(5))
        self.assertEqual(self.get("ai")["lines"], OLD)
        self.assertEqual(self.get("words", "poll")["lines"][0]["text"], "Bisher")
        self.release.set()
        self.runs[0].future.result(timeout=5)
        self.assertEqual(self.get("ai", "poll")["lines"], NEW)
        self.assertEqual(self.get("words", "poll")["source"], "lrclib")
        self.assertEqual(self.get()["lines"][0]["text"], "Bisher")
        self.worker.assert_called_once()
        self.fetch.assert_not_called()

    def test_failure_retains_the_original_and_waits_for_explicit_retry(self):
        self.insert_old()
        self.result = RuntimeError("sensitive path /private/worker")
        self.assertEqual(self.get()["lines"], OLD)
        self.assertTrue(self.started.wait(5))
        done = threading.Event()
        self.runs[0].future.add_done_callback(lambda future: done.set())
        with self.assertLogs(jobs.log, "ERROR"):
            self.release.set()
            self.assertTrue(done.wait(5))
        for action in ("poll", None):
            data = self.get(action=action)
            self.assertEqual(data["lines"], OLD)
            self.assertEqual(data["transcription"]["state"], "failed")
            self.assertNotIn("/private/", str(data))
        self.assertEqual(self.worker.call_count, 1)
        self.result = NEW
        self.started.clear()
        self.get(action="retry")
        self.assertTrue(self.started.wait(5))
        self.runs[1].future.result(timeout=5)
        self.assertEqual(self.get()["lines"], NEW)
        self.assertEqual(self.worker.call_count, 2)

    def test_worker_stopped_before_commit_does_not_replace_text(self):
        self.insert_old()
        self.get()
        self.assertTrue(self.started.wait(5))
        job = self.runs[0]
        job.stop()
        done = threading.Event()
        job.future.add_done_callback(lambda future: done.set())
        with self.assertLogs(jobs.log, "ERROR"):
            self.release.set()
            self.assertTrue(done.wait(5))
            with self.assertRaises(jobs.RecognitionFailure):
                job.future.result(timeout=5)
        with self.sessions() as db:
            self.assertEqual(db.get(StoredLyrics, "1").source, "groq-word-v4")

    def test_short_upgrade_keeps_legacy_transcript_with_only_line_times(self):
        old = [{"text": "eins zwei drei vier fünf", "t": 10.0 * t} for t in range(12)]
        raw = json.dumps(old)
        with self.sessions.begin() as db:
            db.add(
                StoredLyrics(
                    deezer_id="1",
                    synced=True,
                    lines_json=raw,
                    ai_generated=True,
                    source="groq-word-v2",
                )
            )
        self.assertEqual(self.get()["lines"], old)
        self.assertTrue(self.started.wait(5))
        done = threading.Event()
        self.runs[0].future.add_done_callback(lambda future: done.set())
        with self.assertLogs(jobs.log, "ERROR"):
            self.release.set()
            self.assertTrue(done.wait(5))
        result = self.get(action="poll")
        self.assertEqual(result["lines"], old)
        self.assertEqual(result["transcription"]["state"], "failed")
        self.assertIn("unvollständig", result["transcription"]["message"])
        with self.sessions() as db:
            row = db.get(StoredLyrics, "1")
            self.assertEqual((row.source, row.lines_json), ("groq-word-v2", raw))

    def test_cutoff_guard_counts_mixed_timings_and_ignores_blank_outro(self):
        previous = {
            "lines": [
                {"words": [{"t": t} for t in range(40)]},
                {"text": "Test " * 12, "t": 90.0},
                {"text": "  ", "t": 200.0},
            ]
        }
        with self.assertRaisesRegex(jobs.RecognitionFailure, "unvollständig"):
            lyrics._check_upgrade(NEW, previous)
        # A shorter but full-length result can be a valid correction.
        end = {"t": 91.0, "end": 92.0, "text": "Ende"}
        lyrics._check_upgrade(
            [*NEW, {"t": 91.0, "text": "Ende", "words": [end]}], previous
        )

    def test_bad_upgrade_is_never_an_empty_or_partial_success(self):
        for bad in [
            [],
            OLD,
            [{**NEW[0], "t": float("nan")}],
            [{**NEW[0], "text": "!"}],
            [*NEW, {**NEW[0], "t": 0.1}],
            [{**NEW[0], "words": [{"t": 1.0, "end": float("inf"), "text": "x"}]}],
        ]:
            with (
                self.subTest(bad=bad),
                self.assertRaises((ValueError, jobs.RecognitionFailure)),
            ):
                lyrics._check_upgrade(bad, {"lines": OLD})
        long = [{"words": [{"t": t} for t in range(60)]}]
        with self.assertRaisesRegex(jobs.RecognitionFailure, "unvollständig"):
            lyrics._check_upgrade(NEW, {"lines": long})

    def test_karaoke_keeps_unsynced_provider_lyrics_and_prior_ai_as_separate_variants(
        self,
    ):
        with self.sessions.begin() as db:
            db.add(
                StoredLyrics(
                    deezer_id="1",
                    synced=False,
                    lines_json=json.dumps(OLD),
                    ai_generated=False,
                    source="lrclib-plain",
                )
            )
            db.add(
                StoredLyrics(
                    deezer_id="2",
                    synced=True,
                    lines_json=json.dumps(OLD),
                    ai_generated=True,
                    source="groq-word-v4",
                )
            )
        with patch.object(service, "SessionLocal", self.sessions):
            service._upgrade_stored_lyrics(
                "1",
                KaraokeLyricsData(
                    lines=NEW,
                    source=ASR_SOURCE,
                    ai_generated=True,
                    synced=True,
                ),
            )
            service._upgrade_stored_lyrics(
                "2",
                KaraokeLyricsData(
                    lines=NEW,
                    source="karaoke-ref-aligned",
                    ai_generated=False,
                    synced=True,
                ),
            )
        with self.sessions() as db:
            plain = db.get(StoredLyrics, "1")
            self.assertFalse(plain.synced)
            self.assertEqual(plain.source, "lrclib-plain")
            self.assertEqual(plain.whisper_source, ASR_SOURCE)
            ref = db.get(StoredLyrics, "2")
            self.assertEqual(ref.source, "karaoke-ref-aligned")
            self.assertEqual(json.loads(ref.whisper_lines_json), OLD)
            self.assertEqual(ref.whisper_source, "groq-word-v4")


class RecognitionTests(unittest.TestCase):
    def test_no_words_cooldown_expires_independently_of_real_worker_errors(self):
        queue = jobs.RecognitionQueue()
        self.addCleanup(queue.shutdown)
        times = Mock(return_value=10.0)
        process = Mock(side_effect=[jobs.NoWords("nichts"), jobs.RecognitionFailure("other"), {}])
        with patch.object(jobs, "time", Mock(monotonic=times)):
            job = queue.submit(1, process, retry=False)
            done = threading.Event()
            job.future.add_done_callback(lambda future: done.set())
            self.assertTrue(done.wait(5))
            times.return_value += jobs._FAILURE_TTL - 1
            with self.assertRaises(jobs.NoWords):
                queue.submit(1, process, retry=False, legacy_retry=True)
            times.return_value += 2
            done.clear()
            with self.assertLogs(jobs.log, "ERROR"):
                job = queue.submit(1, process, retry=False)
                job.future.add_done_callback(lambda future: done.set())
                self.assertTrue(done.wait(5))
            with self.assertRaisesRegex(jobs.RecognitionFailure, "other"):
                queue.submit(1, process, retry=False)
            result = queue.submit(1, process, retry=False, legacy_retry=True)
            self.assertEqual(result.future.result(timeout=5), {})
            self.assertEqual(process.call_count, 3)

    def test_no_words_is_distinct_from_worker_crashes_and_malformed_payloads(self):
        def fake_process(code, payload=None):
            process = MagicMock()
            process.__enter__.return_value = process
            process.stdout = io.StringIO("")
            process.wait.return_value = code

            def start(cmd, **kwargs):
                if payload is not None:
                    out = Path(cmd[cmd.index("--out-dir") + 1])
                    (out / "lyrics.json").write_text(json.dumps(payload))
                return process
            return start

        instrumental = dict(source="karaoke-instrumental", lines=[], synced=True, ai_generated=False)
        for code, payload, expected in (
            (NO_WORDS_EXIT_CODE, None, jobs.NoWords),
            (0, instrumental, jobs.NoWords),
            (1, None, RuntimeError),
            (0, {**instrumental, "lines": NEW}, RuntimeError),
            (0, {**instrumental, "source": ASR_SOURCE, "ai_generated": True}, RuntimeError),
        ):
            with self.subTest(code=code, payload=payload):
                with (
                    patch.object(jobs.subprocess, "Popen", side_effect=fake_process(code, payload)),
                    self.assertRaises(RuntimeError) as caught,
                ):
                    jobs.transcribe_file("/fixture", deezer_id="1", stem=False, job=jobs.Job())
                self.assertIs(type(caught.exception), expected)

    def test_bounded_queue_joins_and_cancels_waiters_on_shutdown(self):
        queue = jobs.RecognitionQueue()
        self.addCleanup(queue.shutdown)
        ready = threading.Event()

        def run(job):
            ready.set()
            self.assertTrue(job.stopped.wait(5))
            return {}

        with patch.object(jobs, "_MAX_JOBS", 2):
            first = queue.submit(1, run, retry=False)
            self.assertTrue(ready.wait(5))
            pending = Mock(return_value={})
            second = queue.submit(2, pending, retry=False)
            self.assertIs(first, queue.submit(1, run, retry=True))
            self.assertEqual(
                queue.status(2, second), {"state": "queued", "position": 2}
            )
            with self.assertRaises(jobs.QueueFull):
                queue.submit(3, pending, retry=False)
            queue.shutdown()
        pending.assert_not_called()
        self.assertTrue(first.stopped.is_set())
        self.assertTrue(second.stopped.is_set())

    def test_stale_manifest_does_not_reuse_an_old_stem(self):
        base = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (base / "vocals.m4a").write_bytes(b"old")
        (base / "manifest.json").write_text('{"version": -1}')
        with patch.object(service, "track_dir", return_value=base):
            self.assertIsNone(service.vocal_stem_path("1"))

    def test_only_completed_separation_chunks_are_exposed_as_percentages(self):
        job = jobs.Job()
        queue = jobs.RecognitionQueue()
        progress = {"stage": "separating", "stage_progress": 0.4286}
        job.report_progress(progress)
        self.assertEqual(
            queue.status("x", job),
            {
                "state": "processing",
                "stage": "separating",
                "stage_percent": 43,
            },
        )
        job.report_progress({"stage": "transcribing", "stage_progress": 0.35})
        self.assertEqual(
            queue.status("x", job), {"state": "processing", "stage": "transcribing"}
        )
        for value in (float("nan"), -1, 1.1, True, "0.5"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                job.report_progress({**progress, "stage_progress": value})
        with self.assertRaises(ValueError):
            job.report_progress({"stage": "unknown"})

    def test_karaoke_and_lyrics_pass_model_paths_but_no_api_credentials(self):
        overrides = {
            "LGR_ASR_DISABLE_" + name: "1"
            for name in ("VNNI", "ATTENTION", "CTC", "CONV", "SUBSAMPLE")
        }
        variables = {
            **overrides,
            "LGR_ASR_DISABLE_UNRELATED": "test",
            "PYTHONPATH": "/opt/asr/python",
            "KARAOKE_ASR_MODEL": "/opt/asr/model",
            "KARAOKE_LYRICS_NCNN": "/opt/asr/inst.ncnn.param",
            "VK_DRIVER_FILES": "/etc/vulkan/driver.json",
            "KARAOKE_SEPARATION_DEVICE": "cpu",
            "HTTPS_PROXY": "http://example.test",
            "GROQ_API_KEY": "test",
            "JWT_SECRET": "test",
            "DATABASE_URL": "test",
            "DEEZER_ARL": "test",
        }
        with patch.dict(os.environ, variables, clear=True):
            for lookup in (True, False):
                env = service.worker_environment(reference_lookup=lookup)
                self.assertTrue(overrides.items() <= env.items())
                self.assertEqual(env["KARAOKE_ASR_MODEL"], "/opt/asr/model")
                self.assertEqual(env["KARAOKE_LYRICS_NCNN"], "/opt/asr/inst.ncnn.param")
                self.assertEqual(env["VK_DRIVER_FILES"], "/etc/vulkan/driver.json")
                self.assertEqual(env["KARAOKE_SEPARATION_DEVICE"], "cpu")
                self.assertIn("/opt/asr/python", env["PYTHONPATH"].split(os.pathsep))
                self.assertEqual("HTTPS_PROXY" in env, lookup)
                self.assertNotIn("test", env.values())

    def test_reuses_prepared_vocals_and_keeps_credentials_out_of_the_worker(self):
        job = jobs.Job()
        process = MagicMock()
        process.__enter__.return_value = process
        process.wait.return_value = 0
        process.stdout = io.StringIO('{"event":"progress","stage":"transcribing"}\n')
        secrets = {
            "GROQ_API_KEY",
            "JWT_SECRET",
            "DATABASE_URL",
            "DEEZER_ARL",
            "SPOTIFY_CLIENT_SECRET",
        }

        def start(cmd, **kwargs):
            self.assertTrue(secrets.isdisjoint(kwargs["env"]))
            self.assertEqual(cmd[cmd.index("--mode") + 1], "vocals")
            output = Path(cmd[cmd.index("--out-dir") + 1])
            (output / "lyrics.json").write_text(
                json.dumps(
                    {
                        "synced": True,
                        "ai_generated": True,
                        "source": ASR_SOURCE,
                        "lines": NEW,
                    }
                )
            )
            return process

        with (
            patch.dict(os.environ, dict.fromkeys(secrets, "test")),
            patch.object(
                jobs.karaoke, "vocal_stem_path", return_value="/test/vocals.m4a"
            ),
            patch.object(
                jobs.storage,
                "materialize",
                side_effect=AssertionError("duplicate work"),
            ),
            patch.object(jobs.subprocess, "Popen", side_effect=start),
        ):
            self.assertEqual(jobs.transcribe("1", user_id=1, job=job), NEW)
        self.assertEqual(job.stage, "transcribing")
        self.assertIsNone(job.process)
