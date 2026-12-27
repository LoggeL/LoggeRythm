"""A requested track streams while the server is still downloading it.

Regression: a cache miss on ``/api/tracks/{id}/stream`` downloaded and
decrypted the whole file before sending the first byte, so requesting a song
that was not on the server yet took as long as the full Deezer download.
"""
from __future__ import annotations

import os
import tempfile
import threading
import unittest
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.auth import get_current_user
from app.db.models import Like, PlaylistTrack, StoredTrack, TrackRequest
from app.routers import stream
from app.services import deezer, storage

HEADER = b"ID3-header"
AUDIO = bytes(range(256)) * 16  # 4096 bytes
TAIL = b"T" * 128
TRACK = HEADER + AUDIO + TAIL


class GatedDownload:
    """A fake ``deezer.download_song`` that publishes progress like the real
    one and pauses after the first half of the audio until released."""

    def __init__(
        self,
        attempts: list[bytes] | None = None,
        fail_after_first: Exception | None = None,
        fmt: str = "MP3_320",
    ):
        self.attempts = attempts or [TRACK]
        self.fail_after_first = fail_after_first
        self.fmt = fmt
        self.half_written = threading.Event()
        self.release = threading.Event()
        self.calls = 0

    def __call__(self, _song: dict, path: str, *, progress=None, **_options) -> str:
        self.calls += 1
        assert progress is not None, "storage must pass a progress sink"
        for number, content in enumerate(self.attempts):
            progress.begin_attempt()
            with open(path, "w+b") as fo:
                fo.write(content[: len(HEADER)])
                fo.flush()
                progress.started(path, len(content), len(HEADER), self.fmt)
                half = len(content) // 2
                fo.write(content[len(HEADER) : half])
                fo.flush()
                progress.wrote(half)
                self.half_written.set()
                if not self.release.wait(5):
                    raise AssertionError("test never released the download")
                if self.fail_after_first is not None:
                    raise self.fail_after_first
                if number < len(self.attempts) - 1:
                    continue  # simulate a truncated attempt that gets retried
                fo.write(content[half:])
                fo.flush()
                progress.wrote(len(content))
        return self.fmt


class StorageTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        engine = create_engine(
            f"sqlite:///{self.directory.name}/stream-test.db",
            connect_args={"check_same_thread": False},
        )
        self.addCleanup(engine.dispose)
        for model in (StoredTrack, Like, PlaylistTrack, TrackRequest):
            model.__table__.create(engine)
        self.sessions = sessionmaker(bind=engine, expire_on_commit=False)
        self.enterContext(patch.object(storage, "SessionLocal", self.sessions))
        self.enterContext(patch.dict(os.environ, {"STORAGE_DIR": f"{self.directory.name}/audio"}))
        self.enterContext(patch.object(storage.audio_analysis, "schedule_analysis"))
        self.enterContext(
            patch.object(
                storage.deezer,
                "get_song_infos_from_deezer_website",
                return_value={"SNG_TITLE": "Song", "ART_NAME": "Artist", "DURATION": "1"},
            )
        )

    def use_download(self, download):
        self.enterContext(patch.object(storage.deezer, "download_song", side_effect=download))
        # Cleanups are LIFO: release, then wait, then undo the patches, so no
        # background download outlives this test's files and database.
        self.addCleanup(self.join_downloads)
        if isinstance(download, GatedDownload):
            self.addCleanup(download.release.set)
        return download

    def join_downloads(self, name: str = "download-") -> None:
        for thread in threading.enumerate():
            if thread.name.startswith(name):
                thread.join(5)
                self.assertFalse(thread.is_alive(), f"{thread.name} never finished")

    def wait_until_done(self, track_id: str) -> None:
        self.join_downloads(f"download-{track_id}-")

    def requests(self) -> list[tuple]:
        with self.sessions() as db:
            rows = db.scalars(select(TrackRequest).order_by(TrackRequest.id)).all()
            return [(r.user_id, r.deezer_id, r.source, r.materialized) for r in rows]


class OpenStreamTests(StorageTestCase):
    def test_failed_thread_start_releases_every_waiter_and_the_claim(self) -> None:
        waiting = []

        def fail_start():
            download, owner = storage._claim("677", "high")
            self.assertFalse(owner)
            waiting.append(download)
            raise RuntimeError("thread unavailable")

        try:
            with patch.object(threading.Thread, "start", side_effect=fail_start):
                with self.assertRaisesRegex(RuntimeError, "thread unavailable"):
                    storage.open_stream("677")
            self.assertFalse(storage._is_downloading("677"))
            self.assertIsInstance(waiting[0]._error, RuntimeError)
            with self.assertRaisesRegex(RuntimeError, "thread unavailable"):
                waiting[0].wait_complete()
        finally:
            storage._downloads.pop(("677", "high"), None)

    def test_preload_submit_failure_does_not_leave_phantom_jobs(self) -> None:
        with patch.object(storage, "_preload_inflight", set()), patch.object(storage, "_preload_executor") as executor:
            executor.submit.side_effect = [None, RuntimeError("pool stopped")]
            with self.assertRaisesRegex(RuntimeError, "pool stopped"):
                storage.schedule_preload(["683", "684", "685"])
            self.assertEqual(storage._preload_inflight, {"683"})
            executor.submit.side_effect = None
            storage.schedule_preload(["683", "684", "685"])
            self.assertEqual(executor.submit.call_count, 4)

    def test_cache_miss_streams_bytes_before_the_download_finishes(self) -> None:
        download = self.use_download(GatedDownload())

        track = storage.open_stream("301", requested_by_user_id=7, source="stream")

        self.assertIsInstance(track, storage.StreamingTrack)
        self.assertEqual(track.size, len(TRACK))
        self.assertEqual(track.media_type, "audio/mpeg")
        self.assertTrue(download.half_written.wait(5))
        chunks = track.iter_range(0, len(TRACK) - 1, 1024)
        first = next(chunks)
        self.assertFalse(storage.is_ready("301"), "first bytes must arrive before the file is stored")
        self.assertEqual(first, TRACK[:1024])

        download.release.set()
        self.assertEqual(first + b"".join(chunks), TRACK)
        self.wait_until_done("301")
        self.assertEqual(Path(storage.path_for("301")).read_bytes(), TRACK)
        with self.sessions() as db:
            self.assertEqual(db.get(StoredTrack, "301").size_bytes, len(TRACK))
        self.assertEqual(self.requests(), [(7, "301", "stream", True)])

    def test_quality_tiers_are_separate_downloads(self) -> None:
        download = self.use_download(GatedDownload(fmt="FLAC"))
        track = storage.open_stream("307", quality="lossless")
        self.assertEqual(track.media_type, "audio/flac")
        download.release.set()
        self.wait_until_done("307")
        self.assertTrue(storage.is_ready("307", "lossless"))
        self.assertFalse(storage.is_ready("307", "high"))

    def store_high(self, track_id: str) -> str:
        with patch.object(storage.deezer, "download_song") as download:
            download.side_effect = lambda _song, path, **_options: Path(path).write_bytes(TRACK)
            return storage.materialize(track_id)

    def test_stored_quality_plays_while_another_quality_downloads(self) -> None:
        stored = self.store_high("308")
        download = self.use_download(GatedDownload(fmt="FLAC"))
        storage.open_stream("308", quality="lossless")
        self.assertTrue(download.half_written.wait(5))

        opened: list[object] = []
        listener = threading.Thread(target=lambda: opened.append(storage.open_stream("308")))
        listener.start()
        listener.join(2)
        self.assertEqual(opened, [stored], "the cached file must not wait for the download")

        second = threading.Thread(target=lambda: storage.materialize("308", quality="lossless"))
        second.start()
        download.release.set()
        second.join(5)
        self.wait_until_done("308")
        self.assertEqual(download.calls, 1)
        self.assertTrue(storage.is_ready("308", "lossless"))
        self.assertTrue(storage.is_ready("308", "high"))
        self.assertEqual(sorted(os.listdir(storage.storage_dir())), ["308.flac", "308.json", "308.mp3"])

    def test_cleanup_keeps_a_track_whose_other_quality_is_downloading(self) -> None:
        stored = self.store_high("309")
        with self.sessions() as db:
            db.get(StoredTrack, "309").last_accessed = storage._now() - timedelta(days=90)
            db.commit()
        download = self.use_download(GatedDownload(fmt="FLAC"))
        storage.open_stream("309", quality="lossless")
        self.assertTrue(download.half_written.wait(5))

        results: list[dict] = []
        cleanup = threading.Thread(target=lambda: results.append(storage.cleanup_old(30)))
        cleanup.start()
        cleanup.join(2)
        self.assertEqual(results, [{"removed": 0, "freed_bytes": 0}])
        download.release.set()
        self.wait_until_done("309")
        self.assertTrue(os.path.exists(stored))
        self.assertEqual(storage.cleanup_old(30)["removed"], 0)

    def test_failed_other_quality_leaves_the_stored_one_untouched(self) -> None:
        stored = self.store_high("310")
        meta = storage.get_meta("310")
        download = self.use_download(
            GatedDownload(fmt="FLAC", fail_after_first=deezer.DeezerApiException("dropped"))
        )
        with self.assertLogs(storage.logger, "ERROR"):
            storage.open_stream("310", quality="lossless")
            download.release.set()
            self.wait_until_done("310")
        self.assertEqual(Path(stored).read_bytes(), TRACK)
        self.assertEqual(storage.get_meta("310"), meta)
        self.assertEqual(sorted(os.listdir(storage.storage_dir())), ["310.json", "310.mp3"])

    def test_listeners_and_preloads_share_one_download(self) -> None:
        download = self.use_download(GatedDownload())
        first = storage.open_stream("302", requested_by_user_id=1, source="stream")
        second = storage.open_stream("302", requested_by_user_id=2, source="stream")
        preload_result: list[str] = []
        preload = threading.Thread(
            target=lambda: preload_result.append(
                storage.materialize("302", requested_by_user_id=3, source="preload")
            )
        )
        preload.start()

        download.release.set()
        self.assertEqual(b"".join(first.iter_range(0, len(TRACK) - 1, 999)), TRACK)
        self.assertEqual(b"".join(second.iter_range(100, 200, 7)), TRACK[100:201])
        preload.join(5)
        self.wait_until_done("302")
        self.assertEqual(preload_result, [storage.path_for("302")])
        self.assertEqual(download.calls, 1)
        # The owner materialized it; the joined listener and preload are hits.
        self.assertCountEqual(
            self.requests(),
            [
                (1, "302", "stream", True),
                (2, "302", "stream", False),
                (3, "302", "preload", False),
            ],
        )

    def test_stored_track_is_served_from_disk_and_touched(self) -> None:
        self.use_download(GatedDownload()).release.set()
        stored = storage.materialize("303")
        with patch.object(storage.deezer, "download_song", side_effect=AssertionError("re-download")):
            self.assertEqual(storage.open_stream("303"), stored)

    def test_restarted_attempt_interrupts_readers_of_the_abandoned_bytes(self) -> None:
        retry = TRACK[:-1] + b"X"
        download = self.use_download(GatedDownload(attempts=[TRACK, retry]))
        track = storage.open_stream("304")
        self.assertTrue(download.half_written.wait(5))
        chunks = track.iter_range(0, len(TRACK) - 1, 1024)
        self.assertEqual(next(chunks), TRACK[:1024])

        download.release.set()
        with self.assertRaisesRegex(storage.StreamInterrupted, "restarted while streaming"):
            b"".join(chunks)
        self.wait_until_done("304")
        self.assertEqual(Path(storage.path_for("304")).read_bytes(), retry)

    def test_failed_download_interrupts_readers_and_is_logged(self) -> None:
        failure = deezer.DeezerApiException("CDN dropped the connection")
        download = self.use_download(GatedDownload(fail_after_first=failure))
        track = storage.open_stream("305")
        self.assertTrue(download.half_written.wait(5))
        chunks = track.iter_range(0, len(TRACK) - 1, 1024)
        self.assertEqual(next(chunks), TRACK[:1024])

        with self.assertLogs(storage.logger, "ERROR") as logs:
            download.release.set()
            with self.assertRaisesRegex(storage.StreamInterrupted, "CDN dropped the connection"):
                b"".join(chunks)
            self.wait_until_done("305")
        self.assertIn("Background download of track 305 (high) failed", logs.output[0])
        self.assertFalse(storage.is_ready("305"))
        self.assertFalse(Path(storage.path_for("305") + ".part").exists())
        self.assertEqual(self.requests(), [])

    def test_failure_before_any_byte_is_raised_to_the_listener(self) -> None:
        def unavailable(_song, _path, **_options):
            raise deezer.Deezer404Exception("withdrawn")

        self.use_download(unavailable)
        with self.assertLogs(storage.logger, "ERROR"):
            with self.assertRaisesRegex(deezer.Deezer404Exception, "withdrawn"):
                storage.open_stream("306")
            self.wait_until_done("306")


class StreamEndpointTests(StorageTestCase):
    def setUp(self) -> None:
        super().setUp()
        app = FastAPI()
        app.include_router(stream.router)
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
            id=1, preferred_quality=None
        )
        self.client = TestClient(app)

    def test_seek_must_not_join_bytes_from_different_versions(self):
        track_id = "941"
        Path(storage.path_for(track_id)).write_bytes(TRACK)
        url = f"/api/tracks/{track_id}/stream"
        etag = self.client.get(url).headers["etag"]
        for validator, expected in ((etag, 206), ('"old"', 200), ("W/" + etag, 200)):
            with self.subTest(validator=validator):
                result = self.client.get(url, headers={"Range": "bytes=3-9", "If-Range": validator})
                self.assertEqual(result.status_code, expected)
                self.assertEqual(result.content, TRACK[3:10] if expected == 206 else TRACK)
                self.assertEqual("content-range" in result.headers, expected == 206)
        for validator in ("*", "W/" + etag, '"other", ' + etag):
            cached = self.client.get(url, headers={"Range": "bytes=1-2", "If-None-Match": validator})
            self.assertEqual((cached.status_code, cached.content), (304, b""))

    def test_unverifiable_resume_restarts_a_growing_response(self):
        growing = SimpleNamespace(size=len(TRACK), media_type="audio/mpeg")
        growing.iter_range = lambda start, end, size: iter((TRACK[start:end + 1],))
        with patch.object(storage, "StreamingTrack", type(growing)), patch.object(storage, "open_stream", return_value=growing):
            res = self.client.get("/api/tracks/943/stream", headers={"Range": "bytes=3-", "If-Range": '"previous"'})
        self.assertEqual((res.status_code, res.content), (200, TRACK))
        self.assertNotIn("content-range", res.headers)

    def test_overlong_range_integers_are_rejected_as_416(self):
        Path(storage.path_for("942")).write_bytes(TRACK)
        large = "9" * 4600
        for interval in (f"{large}-", f"0-{large}", f"-{large}"):
            with self.subTest(start=interval[:2]):
                r = self.client.get("/api/tracks/942/stream", headers={"Range": "bytes=" + interval})
                self.assertEqual(r.status_code, 416)
                self.assertEqual(r.headers["content-range"], f"bytes */{len(TRACK)}")

    def test_expired_account_blocks_only_cold_audio_and_keeps_stored_ranges_available(self):
        download = self.use_download(GatedDownload())
        download.release.set()
        self.assertEqual(self.client.get("/api/tracks/311/stream").content, TRACK)
        self.wait_until_done("311")
        failure = deezer.Deezer403Exception("DEEZER_ARL is invalid or expired")
        with (patch.object(deezer, "_pending_quality", "mp3"),
              patch.object(deezer, "get_user_data", side_effect=failure) as probe,
              patch.object(deezer, "get_song_infos_from_deezer_website") as page):
            with self.assertLogs(storage.logger, "ERROR"):
                cold = self.client.get("/api/tracks/312/stream")
                self.wait_until_done("312")
            self.assertEqual(cold.status_code, 500)
            self.assertIn("DEEZER_ARL is invalid or expired", cold.json()["detail"])
            warm = self.client.get("/api/tracks/311/stream", headers={"Range": "bytes=3-9"})
            self.assertEqual((warm.status_code, warm.content), (206, TRACK[3:10]))
            probe.assert_called_once()
            page.assert_not_called()
            self.assertEqual(download.calls, 1)

    def test_cache_miss_answers_with_exact_length_while_downloading(self) -> None:
        download = self.use_download(GatedDownload())
        download.release.set()
        response = self.client.get("/api/tracks/311/stream")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-length"], str(len(TRACK)))
        self.assertEqual(response.headers["accept-ranges"], "bytes")
        self.assertEqual(response.headers["x-audio-quality"], "high")
        self.assertEqual(response.content, TRACK)

    def test_range_on_a_growing_track_is_206_with_total_size(self) -> None:
        download = self.use_download(GatedDownload())
        response_holder: list = []
        request = threading.Thread(
            target=lambda: response_holder.append(
                self.client.get("/api/tracks/312/stream", headers={"Range": "bytes=10-"})
            )
        )
        request.start()
        self.assertTrue(download.half_written.wait(5))
        download.release.set()
        request.join(5)
        response = response_holder[0]
        self.assertEqual(response.status_code, 206)
        self.assertEqual(response.headers["content-range"], f"bytes 10-{len(TRACK) - 1}/{len(TRACK)}")
        self.assertEqual(response.headers["content-type"], "audio/mpeg")
        self.assertNotIn("etag", response.headers)
        self.assertEqual(response.content, TRACK[10:])

    def test_range_beyond_the_track_is_416_on_a_growing_track(self) -> None:
        download = self.use_download(GatedDownload())
        response = self.client.get(
            "/api/tracks/313/stream", headers={"Range": f"bytes={len(TRACK)}-"}
        )
        download.release.set()
        self.assertEqual(response.status_code, 416)
        self.assertEqual(response.headers["content-range"], f"bytes */{len(TRACK)}")

    def test_withdrawn_track_is_404(self) -> None:
        def unavailable(_song, _path, **_options):
            raise deezer.Deezer404Exception("withdrawn")

        self.use_download(unavailable)
        with self.assertLogs(storage.logger, "ERROR"):
            response = self.client.get("/api/tracks/314/stream")
            self.wait_until_done("314")
        self.assertEqual(response.status_code, 404)

    def test_media_rejection_is_shared_across_routes_only_for_that_quality_and_expires(self):
        now = [0.0]
        denied = deezer.TrackFormatUnavailable("format unavailable: insufficient rights")
        self.use_download(denied)
        with patch.object(storage._unavailable, "_clock", lambda: now[0]), patch.dict(storage._unavailable.cache, clear=True):
            with self.assertLogs(storage.logger, "ERROR"):
                first = self.client.get("/api/tracks/654/stream")
                self.wait_until_done("654")
            self.assertEqual(first.status_code, 404)
            self.assertIn("nicht verfügbar", first.json()["detail"])
            self.assertNotIn("insufficient rights", first.json()["detail"])
            self.assertEqual(self.client.post("/api/tracks/654/preload").status_code, 404)
            self.assertEqual(self.client.get("/api/tracks/654/audio-meta").status_code, 404)
            self.assertEqual(deezer.download_song.call_count, 1)
            self.assertEqual(self.client.post("/api/tracks/654/preload?quality=saver").status_code, 404)
            self.assertEqual(deezer.download_song.call_count, 2)
            now[0] += 121
            self.assertEqual(self.client.post("/api/tracks/654/preload").status_code, 404)
            self.assertEqual(deezer.download_song.call_count, 3)
            Path(storage.path_for("654")).write_bytes(TRACK)
            self.assertEqual(self.client.get("/api/tracks/654/stream").content, TRACK)
            self.assertEqual(self.client.post("/api/tracks/654/preload").status_code, 204)

    def test_transient_media_error_can_be_retried_immediately(self):
        self.use_download(deezer.DeezerApiException("provider offline"))
        for _ in range(2):
            self.assertEqual(self.client.post("/api/tracks/655/preload").status_code, 500)
        self.assertEqual(deezer.download_song.call_count, 2)

    def test_quota_leaves_stored_streams_and_matching_preload_quality_available(self) -> None:
        clock = [100.0]
        quota = deezer.DeezerRateLimiter(clock=lambda: clock[0])
        self.enterContext(patch.object(deezer, "_media_quota", quota))
        path = Path(storage.path_for_quality("315", "saver"))
        path.write_bytes(TRACK)
        quota.record_rate_limit(90)
        with self.assertLogs(storage.logger, "ERROR"):
            blocked = self.client.get("/api/tracks/316/stream")
            self.wait_until_done("316")
        clock[0] += 12
        blocked_preload = self.client.post("/api/tracks/316/preload")
        self.assertEqual((blocked.status_code, blocked.headers["Retry-After"]), (429, "90"))
        self.assertEqual((blocked_preload.status_code, blocked_preload.headers["Retry-After"]), (429, "78"))
        warm = self.client.get("/api/tracks/315/stream?quality=saver", headers={"Range": "bytes=3-9"})
        self.assertEqual((warm.status_code, warm.content), (206, TRACK[3:10]))
        self.assertEqual(self.client.post("/api/tracks/315/preload?quality=saver").status_code, 204)
        deezer.get_song_infos_from_deezer_website.assert_not_called()


class FakeCdnResponse:
    def __init__(self, body: bytes, headers: dict[str, str]):
        self.body = body
        self.headers = headers

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False

    def raise_for_status(self) -> None:
        return None

    def iter_content(self, size: int):
        for i in range(0, len(self.body), size):
            yield self.body[i : i + size]


class Recorder:
    def __init__(self, path: str):
        self.path = path
        self.events: list[tuple] = []

    def begin_attempt(self) -> None:
        self.events.append(("begin",))

    def started(self, path: str, total: int, written: int, fmt: str) -> None:
        # The header must already be readable through another handle.
        self.events.append(("started", total, written, fmt, os.path.getsize(path)))

    def wrote(self, written: int) -> None:
        self.events.append(("wrote", written, os.path.getsize(self.path)))


class FetchToFileTests(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = f"{directory.name}/track.part"
        self.session = MagicMock()
        self.enterContext(patch.object(deezer, "session", self.session))
        self.enterContext(
            patch.object(deezer, "writeid3v2", lambda fo, _song, **_kw: fo.write(HEADER))
        )
        self.song = {"SNG_ID": "1", "SNG_TITLE": "Song", "FILESIZE_MP3_320": "0"}
        self.key = deezer.calcbfkey("1")

    def fetch(self, body: bytes, headers: dict[str, str], progress=None, fmt="MP3_320") -> None:
        self.session.get.return_value = FakeCdnResponse(body, headers)
        deezer._fetch_to_file(
            "https://cdn.test/a", self.key, self.song, fmt, self.path, progress=progress
        )

    def test_reports_exact_final_size_before_audio_and_flushed_progress(self) -> None:
        body = os.urandom(200 * 1024)
        recorder = Recorder(self.path)
        self.fetch(body, {"Content-Length": str(len(body))}, recorder)

        total = len(HEADER) + len(body) + 128
        self.assertEqual(recorder.events[0], ("begin",))
        self.assertEqual(
            recorder.events[1], ("started", total, len(HEADER), "MP3_320", len(HEADER))
        )
        wrote = [event for event in recorder.events if event[0] == "wrote"]
        self.assertGreater(len(wrote), 2)
        for _, written, on_disk in wrote:
            self.assertGreaterEqual(on_disk, written)
        self.assertEqual(wrote[-1][1], total)
        self.assertEqual(os.path.getsize(self.path), total)
        self.assertEqual(
            self.session.get.call_args.kwargs["headers"], {"Accept-Encoding": "identity"}
        )

    def test_flac_has_no_tags_so_the_size_is_the_cdn_length(self) -> None:
        body = os.urandom(10 * 1024)
        recorder = Recorder(self.path)
        self.fetch(body, {"Content-Length": str(len(body))}, recorder, fmt="FLAC")
        self.assertEqual(recorder.events[1], ("started", len(body), 0, "FLAC", 0))
        self.assertEqual(os.path.getsize(self.path), len(body))

    def test_short_body_is_a_retryable_truncation(self) -> None:
        body = os.urandom(8192)
        with self.assertRaisesRegex(deezer.TruncatedDownload, "CDN announced 9000"):
            self.fetch(body, {"Content-Length": "9000"})

    def test_missing_content_length_fails_loudly(self) -> None:
        with self.assertRaisesRegex(deezer.DeezerApiException, "no Content-Length"):
            self.fetch(os.urandom(8192), {})

    def test_encoded_body_fails_loudly(self) -> None:
        with self.assertRaisesRegex(deezer.DeezerApiException, "Content-Encoding 'gzip'"):
            self.fetch(os.urandom(8192), {"Content-Length": "8192", "Content-Encoding": "gzip"})

    def test_short_announced_size_is_rejected_before_writing(self) -> None:
        self.song["FILESIZE_MP3_320"] = "100000"
        with self.assertRaisesRegex(deezer.TruncatedDownload, "CDN offers 8192"):
            self.fetch(os.urandom(8192), {"Content-Length": "8192"})
        self.assertFalse(os.path.exists(self.path))


if __name__ == "__main__":
    unittest.main()
