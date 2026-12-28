"""Comprehensive tests for the Karaoke API, SSE bus, stem streaming, lyrics upgrade & compute_gate."""
from __future__ import annotations

import asyncio
import io
import json
import os
import subprocess
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from support import memory_engine, use_sessions
from app import config as app_config
from app.auth import create_token
from app.db.models import Like, Play, Playlist, PlaylistTrack, StoredLyrics, StoredTrack, User
from app.main import app
from app.schemas.admin_usage import AdminRecentTrackRequest, AdminRequestSourceStat
from app.services import lyrics_jobs, storage
from app.services.dj import service as dj_service
from app.services.karaoke import KARAOKE_VERSION
from app.services.karaoke import service as karaoke_service


# Minimal valid ISO-BMFF ftyp box header so storage.media_type_for_path detects audio/mp4.
_FAKE_M4A_BYTES = b"\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00M4A mp42isom" + b"\xab" * 2048


def _sample_lyrics_payload(*, source: str = "karaoke-ref-aligned", ai_generated: bool = False) -> dict:
    return {
        "lines": [
            {
                "t": 1.2,
                "text": "Hello karaoke world",
                "words": [
                    {"t": 1.2, "end": 1.6, "text": "Hello"},
                    {"t": 1.6, "end": 2.1, "text": "karaoke"},
                    {"t": 2.1, "end": 2.6, "text": "world"},
                ],
            },
            {
                "t": 3.0,
                "text": "Sing along tonight",
                "words": [
                    {"t": 3.0, "end": 3.4, "text": "Sing"},
                    {"t": 3.4, "end": 3.8, "text": "along"},
                    {"t": 3.8, "end": 4.5, "text": "tonight"},
                ],
            },
        ],
        "synced": True,
        "source": source,
        "ai_generated": ai_generated,
        "word_alignment": {"aligned_lines": 2, "text_lines": 2},
    }


def _sample_pitch_payload() -> dict:
    return {
        "version": 1,
        "hop_ms": 40,
        "min_midi": 55,
        "max_midi": 69,
        "median_midi": 62.0,
        "notes": [
            {
                "start": 1.2,
                "end": 2.1,
                "midi": 62,
                "midi_float": 62.1,
                "confidence": 0.92,
                "golden": True,
                "text": "Hello karaoke",
            },
            {
                "start": 3.0,
                "end": 3.8,
                "midi": 64,
                "midi_float": 63.9,
                "confidence": 0.85,
                "golden": False,
                "text": "Sing along",
            },
        ],
        "contour_midi": [None, 62.1, 62.0, None, 64.0],
    }


def _write_karaoke_artifacts(
    out_dir: Path,
    track_id: str,
    audio_path: Path,
    *,
    source: str = "karaoke-ref-aligned",
    ai_generated: bool = False,
    prepared_at: str = "2026-12-08T00:00:00Z",
    duration_s: float = 182.5,
) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "instrumental.m4a").write_bytes(_FAKE_M4A_BYTES)
    (out_dir / "vocals.m4a").write_bytes(_FAKE_M4A_BYTES)
    lyrics = _sample_lyrics_payload(source=source, ai_generated=ai_generated)
    pitch = _sample_pitch_payload()
    (out_dir / "lyrics.json").write_text(json.dumps(lyrics), encoding="utf-8")
    (out_dir / "pitch.json").write_text(json.dumps(pitch), encoding="utf-8")
    st = os.stat(audio_path)
    manifest = {
        "version": KARAOKE_VERSION,
        "track_id": track_id,
        "source_binding": {"size": st.st_size, "mtime_ns": st.st_mtime_ns},
        "prepared_at": prepared_at,
        "duration_s": duration_s,
        "lyrics_source": source,
        "word_alignment": {"aligned_lines": 2, "text_lines": 2},
        "pitch_summary": {
            "note_count": 2,
            "golden_count": 1,
            "min_midi": 55,
            "max_midi": 69,
            "median_midi": 62.0,
        },
        "timings": {
            "separation_s": 12.4,
            "transcription_s": 2.1,
            "pitch_s": 0.8,
            "encode_s": 1.3,
            "total_s": 16.6,
        },
        "stems": {
            "instrumental": "instrumental.m4a",
            "vocals": "vocals.m4a",
        },
    }
    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    return manifest_path


class _FakePipe:
    """Line-oriented pipe backed by an iterator so stdout streams in real time."""

    def __init__(self, line_iter) -> None:
        self._iter = iter(line_iter)
        self.closed = False

    def __iter__(self):
        return self

    def __next__(self) -> str:
        return next(self._iter)

    def close(self) -> None:
        self.closed = True


class _FakePopen:
    """Controllable stand-in for subprocess.Popen in Karaoke worker tests."""

    def __init__(
        self,
        stdout_lines,
        *,
        stderr_text: str = "",
        returncode: int = 0,
        block_event: threading.Event | None = None,
        ignore_terminate: bool = False,
    ) -> None:
        self.pid = 424242
        self._returncode: int | None = None
        self._final_returncode = returncode
        self._block_event = block_event
        self._ignore_terminate = ignore_terminate
        self.terminated = False
        self.killed = False
        self.stdout = _FakePipe(stdout_lines)
        self.stderr = io.StringIO(stderr_text)

    def poll(self) -> int | None:
        return self._returncode

    def terminate(self) -> None:
        self.terminated = True
        if not self._ignore_terminate:
            self._returncode = -15
            if self._block_event is not None:
                self._block_event.set()

    def kill(self) -> None:
        self.killed = True
        self._returncode = -9
        if self._block_event is not None:
            self._block_event.set()

    def wait(self, timeout: float | None = None) -> int:
        if self._block_event is not None and not self._block_event.is_set():
            finished = self._block_event.wait(timeout=timeout)
            if not finished:
                raise subprocess.TimeoutExpired(cmd="fake-worker", timeout=timeout or 0)
        if self._returncode is None:
            self._returncode = self._final_returncode
        return self._returncode


async def _collect_sse_events(path: str, headers: list[tuple[bytes, bytes]], *, max_events: int = 20) -> list[dict]:
    """Read `event: status` SSE payloads directly through the ASGI app."""
    events: list[dict] = []
    buffer = ""
    done = asyncio.Event()

    async def receive() -> dict[str, object]:
        await done.wait()
        return {"type": "http.disconnect"}

    async def send(message: dict[str, object]) -> None:
        nonlocal buffer
        if message["type"] == "http.response.body":
            chunk = message.get("body", b"")
            if chunk:
                buffer += chunk.decode("utf-8", errors="replace")
                while "\n\n" in buffer:
                    block, buffer = buffer.split("\n\n", 1)
                    event_name = None
                    data_lines: list[str] = []
                    for line in block.splitlines():
                        if line.startswith("event:"):
                            event_name = line.split(":", 1)[1].strip()
                        elif line.startswith("data:"):
                            data_lines.append(line.split(":", 1)[1].strip())
                    if data_lines:
                        events.append({"event": event_name, "data": json.loads("\n".join(data_lines))})
                        if len(events) >= max_events:
                            done.set()
            if not message.get("more_body", False):
                done.set()

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "headers": headers,
        "client": ("testclient", 50000),
        "server": ("testserver", 80),
    }
    await asyncio.wait_for(app(scope, receive, send), timeout=10.0)
    return events


class KaraokeApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.storage_dir = Path(self.tmp.name)
        self.env_patch = mock.patch.dict(os.environ, {"STORAGE_DIR": str(self.storage_dir)})
        self.env_patch.start()

        self.engine = memory_engine()
        self.SessionTesting = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)

        with self.SessionTesting() as db:
            approved = User(
                email="singer@example.test",
                password_hash="unused",
                display_name="Singer",
                is_approved=True,
            )
            pending = User(
                email="pending@example.test",
                password_hash="unused",
                display_name="Pending",
                is_approved=False,
            )
            db.add_all([approved, pending])
            db.commit()
            db.refresh(approved)
            db.refresh(pending)
            self.approved_user_id = approved.id
            self.pending_user_id = pending.id

        use_sessions(self, self.SessionTesting)
        self.session_local_patch = mock.patch.object(karaoke_service, "SessionLocal", self.SessionTesting)
        self.session_local_patch.start()
        karaoke_service.reset_state_for_tests()

        self.client = TestClient(app)
        self.auth_cookie = create_token(self.approved_user_id)
        self.pending_cookie = create_token(self.pending_user_id)

    def tearDown(self) -> None:
        karaoke_service.reset_state_for_tests()
        self.session_local_patch.stop()
        app.dependency_overrides.clear()
        self.engine.dispose()
        self.env_patch.stop()
        self.tmp.cleanup()

    def _seed_local_track(self, track_id: str = "12345") -> Path:
        audio_path = self.storage_dir / f"{track_id}.mp3"
        audio_path.write_bytes(b"ID3" + b"\x00" * 2048)
        meta_path = self.storage_dir / f"{track_id}.json"
        meta_path.write_text(
            json.dumps(
                {
                    "deezer_id": track_id,
                    "title": "Test Song",
                    "artist": "Test Artist",
                    "album": "Test Album",
                    "duration_sec": 182,
                }
            ),
            encoding="utf-8",
        )
        return audio_path

    def _wait_for_status(self, track_id: str, wanted: set[str], timeout: float = 5.0) -> dict:
        deadline = time.monotonic() + timeout
        last = {}
        while time.monotonic() < deadline:
            res = self.client.get(
                f"/api/karaoke/{track_id}",
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(res.status_code, 200, res.text)
            last = res.json()
            if last["status"] in wanted:
                return last
            time.sleep(0.02)
        self.fail(f"Timed out waiting for status in {wanted}; last={last}")

    def test_unavailable_worker_never_announces_a_queued_song(self) -> None:
        karaoke_service.shutdown()
        with self.assertRaises(karaoke_service.KaraokePreparationError):
            karaoke_service.prepare("12345", force=True)
        karaoke_service.startup()
        with (
            mock.patch.object(threading.Thread, "start", side_effect=RuntimeError("cannot start")),
            mock.patch.object(karaoke_service.bus, "publish") as publish,
            self.assertRaisesRegex(RuntimeError, "cannot start"),
        ):
            karaoke_service.prepare("12345", force=True)
        publish.assert_not_called()
        self.assertNotIn("12345", karaoke_service._queued_ids)
        self.assertNotIn("12345", karaoke_service._jobs)

    def test_auth_is_required_and_enforces_approval(self) -> None:
        unauth = self.client.get("/api/karaoke/12345")
        self.assertEqual(unauth.status_code, 401)

        pending = self.client.get(
            "/api/karaoke/12345",
            cookies={"sf_session": self.pending_cookie},
        )
        self.assertEqual(pending.status_code, 403)

    def test_path_traversal_and_invalid_ids_rejected(self) -> None:
        for bad_id in ("bad.id", "track with space", "../etc", "a/b", "", "x" * 65):
            with self.assertRaises(karaoke_service.KaraokeInvalidTrackIdError):
                karaoke_service.validate_track_id(bad_id)

        for method, path in (
            ("GET", "/api/karaoke/bad.id"),
            ("POST", "/api/karaoke/bad.id/prepare"),
            ("DELETE", "/api/karaoke/bad.id/prepare"),
            ("GET", "/api/karaoke/bad.id/data"),
            ("GET", "/api/karaoke/bad.id/stems/vocals"),
            ("GET", "/api/karaoke/bad.id/events"),
        ):
            res = self.client.request(
                method, path, cookies={"sf_session": self.auth_cookie}
            )
            self.assertEqual(res.status_code, 400, f"{method} {path} -> {res.status_code}")

        bad_stem = self.client.get(
            "/api/karaoke/12345/stems/drums",
            cookies={"sf_session": self.auth_cookie},
        )
        self.assertEqual(bad_stem.status_code, 422)

    def test_initial_not_prepared_and_409_404(self) -> None:
        status_res = self.client.get(
            "/api/karaoke/12345", cookies={"sf_session": self.auth_cookie}
        )
        self.assertEqual(status_res.status_code, 200)
        body = status_res.json()
        self.assertEqual(body["status"], "not_prepared")
        self.assertEqual(body["stage"], "idle")
        self.assertEqual(body["progress"], 0.0)

        data_res = self.client.get(
            "/api/karaoke/12345/data", cookies={"sf_session": self.auth_cookie}
        )
        self.assertEqual(data_res.status_code, 409)

        stem_res = self.client.get(
            "/api/karaoke/12345/stems/instrumental",
            cookies={"sf_session": self.auth_cookie},
        )
        self.assertEqual(stem_res.status_code, 404)

    def test_full_lifecycle_sse_data_range_stems_and_lyrics_upgrade(self) -> None:
        track_id = "12345"
        audio_path = self._seed_local_track(track_id)
        release_worker = threading.Event()
        spawned_cmds: list[list[str]] = []

        def fake_spawn(cmd: list[str], env: dict[str, str]):
            spawned_cmds.append(cmd)
            out_dir = Path(cmd[cmd.index("--out-dir") + 1])

            def line_gen():
                release_worker.wait(timeout=5.0)
                yield json.dumps(
                    {
                        "event": "progress",
                        "stage": "separating",
                        "progress": 0.35,
                        "stage_progress": 0.5,
                        "detail": "Stems trennen (Chunk 11/22)",
                        "eta_s": 14.2,
                    }
                ) + "\n"
                time.sleep(0.03)
                yield json.dumps(
                    {
                        "event": "progress",
                        "stage": "transcribing",
                        "progress": 0.72,
                        "stage_progress": 0.8,
                        "detail": "Vocal-Lyrics ausrichten…",
                        "eta_s": 4.0,
                    }
                ) + "\n"
                manifest_path = _write_karaoke_artifacts(out_dir, track_id, audio_path)
                yield json.dumps({"event": "complete", "manifest_path": str(manifest_path)}) + "\n"

            return _FakePopen(line_gen())

        with mock.patch.object(karaoke_service, "_spawn_worker", side_effect=fake_spawn):
            prep = self.client.post(
                f"/api/karaoke/{track_id}/prepare",
                json={},
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(prep.status_code, 200, prep.text)
            self.assertIn(prep.json()["status"], ("queued", "preparing"))

            # Connect SSE while worker is held at gate, then release worker and collect frames.
            async def run_sse():
                task = asyncio.create_task(
                    _collect_sse_events(
                        f"/api/karaoke/{track_id}/events",
                        headers=[(b"cookie", f"sf_session={self.auth_cookie}".encode())],
                    )
                )
                await asyncio.sleep(0.05)
                release_worker.set()
                return await task

            sse_events = asyncio.run(run_sse())

            self.assertGreaterEqual(len(sse_events), 2)
            self.assertTrue(all(ev["event"] == "status" for ev in sse_events))
            self.assertEqual(sse_events[-1]["data"]["status"], "ready")
            self.assertEqual(sse_events[-1]["data"]["stage"], "ready")
            self.assertEqual(sse_events[-1]["data"]["progress"], 1.0)

            # Verify worker received enriched metadata from sidecar JSON.
            self.assertEqual(len(spawned_cmds), 1)
            cmd = spawned_cmds[0]
            self.assertIn("--artist", cmd)
            self.assertEqual(cmd[cmd.index("--artist") + 1], "Test Artist")
            self.assertEqual(cmd[cmd.index("--title") + 1], "Test Song")
            self.assertEqual(cmd[cmd.index("--album") + 1], "Test Album")
            self.assertEqual(cmd[cmd.index("--duration-sec") + 1], "182")

            # Second prepare without force returns ready immediately without spawning worker.
            again = self.client.post(
                f"/api/karaoke/{track_id}/prepare",
                json={"force": False},
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(again.status_code, 200)
            self.assertEqual(again.json()["status"], "ready")
            self.assertEqual(len(spawned_cmds), 1)

        # GET /data returns validated full payload.
        data_res = self.client.get(
            f"/api/karaoke/{track_id}/data",
            cookies={"sf_session": self.auth_cookie},
        )
        self.assertEqual(data_res.status_code, 200, data_res.text)
        payload = data_res.json()
        self.assertEqual(payload["track_id"], track_id)
        self.assertEqual(payload["duration_s"], 182.5)
        self.assertEqual(len(payload["lyrics"]["lines"]), 2)
        self.assertEqual(payload["pitch"]["notes"][0]["golden"], True)
        self.assertEqual(
            payload["stems"]["instrumental_url"],
            f"/api/karaoke/{track_id}/stems/instrumental",
        )
        self.assertEqual(
            payload["stems"]["vocals_url"],
            f"/api/karaoke/{track_id}/stems/vocals",
        )

        # GET /stems/{stem}: full 200, ETag 304, Range 206, unsatisfiable 416.
        stem_full = self.client.get(
            f"/api/karaoke/{track_id}/stems/instrumental",
            cookies={"sf_session": self.auth_cookie},
        )
        self.assertEqual(stem_full.status_code, 200)
        self.assertEqual(stem_full.headers["content-type"], "audio/mp4")
        self.assertEqual(stem_full.headers["accept-ranges"], "bytes")
        self.assertEqual(stem_full.content, _FAKE_M4A_BYTES)
        etag = stem_full.headers["etag"]

        stem_304 = self.client.get(
            f"/api/karaoke/{track_id}/stems/instrumental",
            headers={"If-None-Match": etag},
            cookies={"sf_session": self.auth_cookie},
        )
        self.assertEqual(stem_304.status_code, 304)

        stem_206 = self.client.get(
            f"/api/karaoke/{track_id}/stems/vocals",
            headers={"Range": "bytes=0-15"},
            cookies={"sf_session": self.auth_cookie},
        )
        self.assertEqual(stem_206.status_code, 206)
        self.assertEqual(stem_206.headers["content-type"], "audio/mp4")
        self.assertEqual(stem_206.headers["content-range"], f"bytes 0-15/{len(_FAKE_M4A_BYTES)}")
        self.assertEqual(stem_206.content, _FAKE_M4A_BYTES[:16])

        stem_416 = self.client.get(
            f"/api/karaoke/{track_id}/stems/vocals",
            headers={"Range": "bytes=999999-"},
            cookies={"sf_session": self.auth_cookie},
        )
        self.assertEqual(stem_416.status_code, 416)

        # StoredLyrics in SQLite was upgraded and GET /api/lyrics serves it cleanly without ASR.
        with self.SessionTesting() as db:
            row = db.get(StoredLyrics, track_id)
            self.assertIsNotNone(row)
            assert row is not None
            self.assertEqual(row.source, "karaoke-ref-aligned")
            self.assertTrue(row.synced)
            self.assertFalse(row.ai_generated)

        with mock.patch.object(lyrics_jobs, "transcribe_file", side_effect=AssertionError("ASR should not run")):
            lyr = self.client.get(
                f"/api/lyrics?artist=Test+Artist&title=Test+Song&deezer_id={track_id}",
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(lyr.status_code, 200, lyr.text)
            lyr_json = lyr.json()
            self.assertEqual(lyr_json["source"], "karaoke-ref-aligned")
            self.assertEqual(lyr_json["word_alignment"], {"aligned_lines": 2, "text_lines": 2})
            self.assertEqual(len(lyr_json["lines"][0]["words"]), 3)

            words_res = self.client.get(
                f"/api/lyrics?artist=Test+Artist&title=Test+Song&deezer_id={track_id}&variant=words",
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(words_res.status_code, 200, words_res.text)
            self.assertEqual(words_res.json()["source"], "karaoke-ref-aligned")
            self.assertEqual(words_res.json()["word_alignment"], {"aligned_lines": 2, "text_lines": 2})

    def test_lyrics_router_prefers_karaoke_vocal_stem_for_asr(self) -> None:
        track_id = "55555"
        out_dir = karaoke_service.track_dir(track_id, create=True)
        vocals_path = out_dir / "vocals.m4a"
        vocals_path.write_bytes(_FAKE_M4A_BYTES)

        with self.SessionTesting() as db:
            db.add(
                StoredLyrics(
                    deezer_id=track_id,
                    lines_json=json.dumps([{"t": 1.0, "text": "Hello world"}]),
                    synced=True,
                    source="lrclib",
                    ai_generated=False,
                    instrumental=False,
                )
            )
            db.commit()

        seen_paths: list[str] = []

        def fake_transcribe(path: str, *, deezer_id: str, stem, job) -> list[dict]:
            self.assertTrue(stem)
            self.assertEqual(deezer_id, track_id)
            seen_paths.append(path)
            return [
                {
                    "t": 1.0,
                    "text": "Hello world",
                    "words": [
                        {"t": 1.0, "end": 1.4, "text": "Hello"},
                        {"t": 1.4, "end": 1.9, "text": "world"},
                    ],
                }
            ]

        with (
            mock.patch.object(lyrics_jobs, "configured", return_value=True),
            mock.patch.object(lyrics_jobs, "transcribe_file", side_effect=fake_transcribe),
            mock.patch.object(storage, "materialize", side_effect=AssertionError("Should not materialize full mix")),
        ):
            res = self.client.get(
                f"/api/lyrics?artist=A&title=B&deezer_id={track_id}&variant=words",
                cookies={"sf_session": self.auth_cookie},
            )
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(seen_paths, [str(vocals_path)])
        self.assertEqual(res.json()["word_alignment"], {"aligned_lines": 1, "text_lines": 1})

    def test_cancel_terminates_worker_and_cleans_partial_files(self) -> None:
        track_id = "77777"
        self._seed_local_track(track_id)
        worker_started = threading.Event()
        block = threading.Event()
        procs: list[_FakePopen] = []

        def fake_spawn(cmd: list[str], env: dict[str, str]):
            out_dir = Path(cmd[cmd.index("--out-dir") + 1])
            (out_dir / "instrumental.m4a.part").write_bytes(b"partial")

            def line_gen():
                worker_started.set()
                yield json.dumps(
                    {
                        "event": "progress",
                        "stage": "separating",
                        "progress": 0.1,
                        "stage_progress": 0.1,
                        "detail": "Running…",
                    }
                ) + "\n"
                block.wait(timeout=5.0)

            proc = _FakePopen(line_gen(), block_event=block)
            procs.append(proc)
            return proc

        with mock.patch.object(karaoke_service, "_spawn_worker", side_effect=fake_spawn):
            self.client.post(
                f"/api/karaoke/{track_id}/prepare",
                json={},
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertTrue(worker_started.wait(timeout=3.0))
            time.sleep(0.05)

            res = self.client.delete(
                f"/api/karaoke/{track_id}/prepare",
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(res.status_code, 200, res.text)
            self.assertEqual(res.json()["status"], "not_prepared")

        self.assertEqual(len(procs), 1)
        self.assertTrue(procs[0].terminated)
        self.assertFalse((karaoke_service.track_dir(track_id) / "instrumental.m4a.part").exists())

    def test_worker_failure_surfaces_loudly_and_blocks_data(self) -> None:
        track_id = "88888"
        self._seed_local_track(track_id)

        def fake_spawn(cmd: list[str], env: dict[str, str]):
            lines = [
                json.dumps(
                    {
                        "event": "error",
                        "stage": "separating",
                        "message": "BS-RoFormer weights missing",
                    }
                )
                + "\n"
            ]
            return _FakePopen(lines, stderr_text="Traceback: KaraDepError\n", returncode=1)

        with mock.patch.object(karaoke_service, "_spawn_worker", side_effect=fake_spawn):
            self.client.post(
                f"/api/karaoke/{track_id}/prepare",
                json={},
                cookies={"sf_session": self.auth_cookie},
            )
            failed = self._wait_for_status(track_id, {"failed"})

        self.assertEqual(failed["status"], "failed")
        self.assertEqual(failed["stage"], "failed")
        self.assertIn("BS-RoFormer weights missing", failed["error"])
        self.assertIn("KaraDepError", failed["error"])

        data_res = self.client.get(
            f"/api/karaoke/{track_id}/data",
            cookies={"sf_session": self.auth_cookie},
        )
        self.assertEqual(data_res.status_code, 409)
        self.assertIn("BS-RoFormer weights missing", data_res.json()["detail"])

    def test_corrupt_cache_fails_loudly_and_stale_binding_reprepares(self) -> None:
        track_id = "99999"
        audio_path = self._seed_local_track(track_id)
        out_dir = karaoke_service.track_dir(track_id, create=True)

        # Corrupt JSON fails loudly with 500 (never silently falls back to not_prepared).
        (out_dir / "manifest.json").write_text("{not-json", encoding="utf-8")
        res = self.client.get(
            f"/api/karaoke/{track_id}",
            cookies={"sf_session": self.auth_cookie},
        )
        self.assertEqual(res.status_code, 500)

        # Valid manifest missing companion stem fails loudly with 500.
        _write_karaoke_artifacts(out_dir, track_id, audio_path)
        (out_dir / "vocals.m4a").unlink()
        res_missing = self.client.get(
            f"/api/karaoke/{track_id}",
            cookies={"sf_session": self.auth_cookie},
        )
        self.assertEqual(res_missing.status_code, 500)

        # Restore artifacts, then change source audio size -> stale binding -> not_prepared.
        _write_karaoke_artifacts(out_dir, track_id, audio_path)
        res_ok = self.client.get(
            f"/api/karaoke/{track_id}",
            cookies={"sf_session": self.auth_cookie},
        )
        self.assertEqual(res_ok.status_code, 200)
        self.assertEqual(res_ok.json()["status"], "ready")

        audio_path.write_bytes(b"ID3" + b"\x01" * 4096)
        res_stale = self.client.get(
            f"/api/karaoke/{track_id}",
            cookies={"sf_session": self.auth_cookie},
        )
        self.assertEqual(res_stale.status_code, 200)
        self.assertEqual(res_stale.json()["status"], "not_prepared")

    def test_another_stored_quality_keeps_the_prepared_karaoke(self) -> None:
        track_id = "55556"
        audio_path = self._seed_local_track(track_id)
        out_dir = karaoke_service.track_dir(track_id, create=True)
        _write_karaoke_artifacts(out_dir, track_id, audio_path)

        def status() -> str:
            res = self.client.get(
                f"/api/karaoke/{track_id}", cookies={"sf_session": self.auth_cookie}
            )
            self.assertEqual(res.status_code, 200)
            return res.json()["status"]

        lossless = self.storage_dir / f"{track_id}.flac"
        lossless.write_bytes(b"fLaC" + b"\x00" * 8192)
        self.assertEqual(status(), "ready")

        # The source itself was replaced: no stored quality matches any more.
        audio_path.write_bytes(b"ID3" + b"\x01" * 4096)
        self.assertEqual(status(), "not_prepared")

    def test_storage_eviction_cleans_karaoke_cache_dir(self) -> None:
        track_id = "66666"
        audio_path = self._seed_local_track(track_id)
        out_dir = karaoke_service.track_dir(track_id, create=True)
        _write_karaoke_artifacts(out_dir, track_id, audio_path)
        self.assertTrue(out_dir.is_dir())

        freed = storage._remove_files(track_id)
        self.assertGreater(freed, len(_FAKE_M4A_BYTES) * 2)
        self.assertFalse(out_dir.exists())

    def test_cancel_falls_back_to_kill_when_terminate_times_out(self) -> None:
        track_id = "77778"
        self._seed_local_track(track_id)
        worker_started = threading.Event()
        block = threading.Event()
        procs: list[_FakePopen] = []

        def fake_spawn(cmd: list[str], env: dict[str, str]):
            def line_gen():
                worker_started.set()
                yield json.dumps(
                    {
                        "event": "progress",
                        "stage": "separating",
                        "progress": 0.2,
                        "stage_progress": 0.2,
                        "detail": "Stuck…",
                    }
                ) + "\n"
                block.wait(timeout=5.0)

            proc = _FakePopen(line_gen(), block_event=block, ignore_terminate=True)
            procs.append(proc)
            return proc

        with (
            mock.patch.object(karaoke_service, "_CANCEL_WAIT_SEC", 0.05),
            mock.patch.object(karaoke_service, "_spawn_worker", side_effect=fake_spawn),
        ):
            self.client.post(
                f"/api/karaoke/{track_id}/prepare",
                json={},
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertTrue(worker_started.wait(timeout=3.0))
            time.sleep(0.05)

            res = self.client.delete(
                f"/api/karaoke/{track_id}/prepare",
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json()["status"], "not_prepared")

        self.assertEqual(len(procs), 1)
        self.assertTrue(procs[0].terminated)
        self.assertTrue(procs[0].killed)

    def test_ai_generated_lyrics_upgrade_preserves_synced_provider_and_upgrades_missing(self) -> None:
        # Case 1: Track with NO prior lyrics gets primary StoredLyrics row with ai_generated=True.
        t1 = "44441"
        audio1 = self._seed_local_track(t1)

        def fake_spawn_ai(cmd: list[str], env: dict[str, str]):
            tid = cmd[cmd.index("--track-id") + 1]
            out_dir = Path(cmd[cmd.index("--out-dir") + 1])
            audio_p = Path(cmd[cmd.index("--input") + 1])
            manifest_path = _write_karaoke_artifacts(
                out_dir, tid, audio_p, source="karaoke-vocal-asr", ai_generated=True
            )
            return _FakePopen([json.dumps({"event": "complete", "manifest_path": str(manifest_path)}) + "\n"])

        with mock.patch.object(karaoke_service, "_spawn_worker", side_effect=fake_spawn_ai):
            self.client.post(f"/api/karaoke/{t1}/prepare", json={}, cookies={"sf_session": self.auth_cookie})
            self._wait_for_status(t1, {"ready"})

        with self.SessionTesting() as db:
            row1 = db.get(StoredLyrics, t1)
            self.assertIsNotNone(row1)
            assert row1 is not None
            self.assertEqual(row1.source, "karaoke-vocal-asr")
            self.assertTrue(row1.ai_generated)
            self.assertTrue(row1.synced)

        # Case 2: Track WITH existing synced LRCLIB lyrics keeps primary row and stores vocal ASR in whisper_*.
        t2 = "44442"
        self._seed_local_track(t2)
        with self.SessionTesting() as db:
            db.add(
                StoredLyrics(
                    deezer_id=t2,
                    lines_json=json.dumps([{"t": 1.2, "text": "Hello karaoke world"}]),
                    synced=True,
                    source="lrclib",
                    ai_generated=False,
                    instrumental=False,
                )
            )
            db.commit()

        with mock.patch.object(karaoke_service, "_spawn_worker", side_effect=fake_spawn_ai):
            self.client.post(f"/api/karaoke/{t2}/prepare", json={}, cookies={"sf_session": self.auth_cookie})
            self._wait_for_status(t2, {"ready"})

        with self.SessionTesting() as db:
            row2 = db.get(StoredLyrics, t2)
            self.assertIsNotNone(row2)
            assert row2 is not None
            self.assertEqual(row2.source, "lrclib")
            self.assertFalse(row2.ai_generated)
            self.assertEqual(row2.whisper_source, "karaoke-vocal-asr")
            self.assertIsNotNone(row2.whisper_lines_json)

        # GET /api/lyrics now aligns the lrclib line against the vocal-stem whisper cache without calling ASR!
        with mock.patch.object(lyrics_jobs, "transcribe_file", side_effect=AssertionError("ASR should not run")):
            res = self.client.get(
                f"/api/lyrics?artist=A&title=B&deezer_id={t2}",
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(res.status_code, 200, res.text)
            self.assertEqual(res.json()["source"], "lrclib")
            self.assertEqual(res.json()["word_alignment"], {"aligned_lines": 1, "text_lines": 1})

        # Verify SSE immediately emits ready and terminates when track is already ready.
        events = asyncio.run(
            _collect_sse_events(
                f"/api/karaoke/{t1}/events",
                headers=[(b"cookie", f"sf_session={self.auth_cookie}".encode())],
            )
        )
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["event"], "status")
        self.assertEqual(events[0]["data"]["status"], "ready")
        self.assertIsNone(events[0]["data"]["eta_s"])

    def test_force_prepare_rebuilds_existing_ready_track(self) -> None:
        track_id = "33333"
        audio_path = self._seed_local_track(track_id)
        out_dir = karaoke_service.track_dir(track_id, create=True)
        _write_karaoke_artifacts(out_dir, track_id, audio_path)

        runs = 0

        def fake_spawn(cmd: list[str], env: dict[str, str]):
            nonlocal runs
            runs += 1
            mpath = _write_karaoke_artifacts(out_dir, track_id, audio_path)
            return _FakePopen([json.dumps({"event": "complete", "manifest_path": str(mpath)}) + "\n"])

        with mock.patch.object(karaoke_service, "_spawn_worker", side_effect=fake_spawn):
            res = self.client.post(
                f"/api/karaoke/{track_id}/prepare",
                json={"force": True},
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(res.status_code, 200)
            self.assertIn(res.json()["status"], ("queued", "preparing"))
            self._wait_for_status(track_id, {"ready"})

        self.assertEqual(runs, 1)

    def test_dj_worker_acquires_shared_compute_gate(self) -> None:
        gate_calls: list[tuple[str | None, str, int]] = []

        class _GateCtx:
            def __init__(self, lock_dir, *, label="ml", nice_delta=10):
                gate_calls.append((str(lock_dir) if lock_dir is not None else None, label, nice_delta))

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        fake_completed = mock.Mock(returncode=0, stderr=b"")
        with (
            mock.patch.object(dj_service, "compute_gate", side_effect=_GateCtx),
            mock.patch.object(dj_service.subprocess, "run", return_value=fake_completed),
        ):
            dj_service._run_worker(["analyze", "/tmp/a.mp3", "/tmp/out.json"], timeout=30)

        self.assertEqual(len(gate_calls), 1)
        self.assertEqual(gate_calls[0][1], "dj-analyze")
        self.assertEqual(gate_calls[0][2], 0)

    def test_admin_usage_schemas_accept_karaoke_request_source(self) -> None:
        stat = AdminRequestSourceStat(
            source="karaoke",
            requests=3,
            materialized=2,
            materialized_bytes=4096,
        )
        self.assertEqual(stat.source, "karaoke")
        recent = AdminRecentTrackRequest(
            deezer_id="12345",
            title="Test Song",
            artist="Test Artist",
            cover="",
            source="karaoke",
            materialized=True,
            size_bytes=2048,
            requested_at="2026-12-08T00:00:00Z",
            is_currently_stored=True,
        )
        self.assertEqual(recent.source, "karaoke")

    def test_validate_runtime_config_rejects_overlap_below_one(self) -> None:
        with mock.patch.object(app_config, "KARAOKE_SEPARATION_OVERLAP", 0.5):
            with self.assertRaises(RuntimeError) as ctx:
                app_config.validate_runtime_config()
        self.assertIn("KARAOKE_SEPARATION_OVERLAP", str(ctx.exception))

    def test_priority_queue_ordering_promotion_and_batch_status(self) -> None:
        for tid in ("1001", "1002", "1003", "1004"):
            self._seed_local_track(tid)

        first_started = threading.Event()
        release_first = threading.Event()
        executed: list[str] = []

        def fake_spawn(cmd: list[str], env: dict[str, str]):
            tid = cmd[cmd.index("--track-id") + 1]
            out_dir = Path(cmd[cmd.index("--out-dir") + 1])
            audio_p = Path(cmd[cmd.index("--input") + 1])
            executed.append(tid)

            def line_gen():
                if tid == "1001":
                    first_started.set()
                    release_first.wait(timeout=5.0)
                mpath = _write_karaoke_artifacts(out_dir, tid, audio_p)
                yield json.dumps({"event": "complete", "manifest_path": str(mpath)}) + "\n"

            return _FakePopen(line_gen())

        with mock.patch.object(karaoke_service, "_spawn_worker", side_effect=fake_spawn):
            r1 = self.client.post(
                "/api/karaoke/1001/prepare",
                json={"priority": 0},
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(r1.status_code, 200)
            self.assertTrue(first_started.wait(timeout=3.0))

            r2 = self.client.post(
                "/api/karaoke/1002/prepare",
                json={"priority": 2},
                cookies={"sf_session": self.auth_cookie},
            )
            r3 = self.client.post(
                "/api/karaoke/1003/prepare",
                json={"priority": 1},
                cookies={"sf_session": self.auth_cookie},
            )
            r4 = self.client.post(
                "/api/karaoke/1004/prepare",
                json={"priority": 3},
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(r3.status_code, 200)
            self.assertEqual(r4.status_code, 200)

            batch = self.client.post(
                "/api/karaoke/status/batch",
                json={"track_ids": ["1001", "1002", "1003", "1004", "1099"]},
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(batch.status_code, 200, batch.text)
            b = batch.json()
            self.assertEqual(b["active_track_id"], "1001")
            self.assertEqual(b["queued_track_ids"], ["1003", "1002", "1004"])
            self.assertEqual(b["items"]["1001"]["status"], "preparing")
            self.assertIsNone(b["items"]["1001"]["queue_position"])
            self.assertEqual(b["items"]["1003"]["queue_position"], 1)
            self.assertEqual(b["items"]["1002"]["queue_position"], 2)
            self.assertEqual(b["items"]["1004"]["queue_position"], 3)
            self.assertEqual(b["items"]["1099"]["status"], "not_prepared")

            # Promote 1004 to interactive priority=0 -> jumps to queue_position 1.
            promoted = self.client.post(
                "/api/karaoke/1004/prepare",
                json={"priority": 0},
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(promoted.status_code, 200)
            self.assertEqual(promoted.json()["queue_position"], 1)

            release_first.set()
            for tid in ("1001", "1004", "1003", "1002"):
                self._wait_for_status(tid, {"ready"})

        self.assertEqual(executed, ["1001", "1004", "1003", "1002"])

        bad_batch = self.client.post(
            "/api/karaoke/status/batch",
            json={"track_ids": ["1001", "bad.id"]},
            cookies={"sf_session": self.auth_cookie},
        )
        self.assertEqual(bad_batch.status_code, 400)

    def test_queue_reorder_and_cancel_queued_track(self) -> None:
        for tid in ("2001", "2002", "2003", "2004", "2005"):
            self._seed_local_track(tid)

        first_started = threading.Event()
        release_first = threading.Event()
        executed: list[str] = []

        def fake_spawn(cmd: list[str], env: dict[str, str]):
            tid = cmd[cmd.index("--track-id") + 1]
            out_dir = Path(cmd[cmd.index("--out-dir") + 1])
            audio_p = Path(cmd[cmd.index("--input") + 1])
            executed.append(tid)

            def line_gen():
                if tid == "2001":
                    first_started.set()
                    release_first.wait(timeout=5.0)
                mpath = _write_karaoke_artifacts(out_dir, tid, audio_p)
                yield json.dumps({"event": "complete", "manifest_path": str(mpath)}) + "\n"

            return _FakePopen(line_gen())

        with mock.patch.object(karaoke_service, "_spawn_worker", side_effect=fake_spawn):
            self.client.post("/api/karaoke/2001/prepare", json={"priority": 0}, cookies={"sf_session": self.auth_cookie})
            self.assertTrue(first_started.wait(timeout=3.0))

            # Queue 2002(p=1), 2003(p=2), 2004(p=3) plus interactive 2005(p=0).
            self.client.post("/api/karaoke/2002/prepare", json={"priority": 1}, cookies={"sf_session": self.auth_cookie})
            self.client.post("/api/karaoke/2003/prepare", json={"priority": 2}, cookies={"sf_session": self.auth_cookie})
            self.client.post("/api/karaoke/2004/prepare", json={"priority": 3}, cookies={"sf_session": self.auth_cookie})
            self.client.post("/api/karaoke/2005/prepare", json={"priority": 0}, cookies={"sf_session": self.auth_cookie})

            # Reorder queued items [2004, 2002]: interactive 2005 stays first, then 2004, 2002, unlisted 2003.
            reordered = self.client.post(
                "/api/karaoke/queue/reorder",
                json={"track_ids": ["2004", "2002"]},
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(reordered.status_code, 200, reordered.text)
            rb = reordered.json()
            self.assertEqual(rb["queued_track_ids"], ["2005", "2004", "2002", "2003"])
            self.assertEqual(rb["items"]["2004"]["queue_position"], 2)
            self.assertEqual(rb["items"]["2002"]["queue_position"], 3)

            # Cancel queued 2002 before it starts -> never runs; 2003 shifts up.
            cancelled = self.client.delete(
                "/api/karaoke/2002/prepare",
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(cancelled.status_code, 200)
            self.assertEqual(cancelled.json()["status"], "not_prepared")

            check_after = self.client.post(
                "/api/karaoke/status/batch",
                json={"track_ids": ["2005", "2004", "2003"]},
                cookies={"sf_session": self.auth_cookie},
            ).json()
            self.assertEqual(check_after["queued_track_ids"], ["2005", "2004", "2003"])
            self.assertEqual(check_after["items"]["2003"]["queue_position"], 3)

            release_first.set()
            for tid in ("2001", "2005", "2004", "2003"):
                self._wait_for_status(tid, {"ready"})

        self.assertEqual(executed, ["2001", "2005", "2004", "2003"])

    def test_global_events_sse_snapshot_and_live_updates(self) -> None:
        audio1 = self._seed_local_track("3001")
        audio2 = self._seed_local_track("3002")
        # Pre-seed 3009 as already ready on disk so snapshot ready_track_ids includes it.
        audio_ready = self._seed_local_track("3009")
        _write_karaoke_artifacts(karaoke_service.track_dir("3009", create=True), "3009", audio_ready)

        first_started = threading.Event()
        release_first = threading.Event()

        def fake_spawn(cmd: list[str], env: dict[str, str]):
            tid = cmd[cmd.index("--track-id") + 1]
            out_dir = Path(cmd[cmd.index("--out-dir") + 1])
            audio_p = audio1 if tid == "3001" else audio2

            def line_gen():
                if tid == "3001":
                    first_started.set()
                    release_first.wait(timeout=5.0)
                mpath = _write_karaoke_artifacts(out_dir, tid, audio_p)
                yield json.dumps({"event": "complete", "manifest_path": str(mpath)}) + "\n"

            return _FakePopen(line_gen())

        with mock.patch.object(karaoke_service, "_spawn_worker", side_effect=fake_spawn):
            self.client.post("/api/karaoke/3001/prepare", json={"priority": 0}, cookies={"sf_session": self.auth_cookie})
            self.assertTrue(first_started.wait(timeout=3.0))
            self.client.post("/api/karaoke/3002/prepare", json={"priority": 1}, cookies={"sf_session": self.auth_cookie})

            async def run_global_sse():
                task = asyncio.create_task(
                    _collect_sse_events(
                        "/api/karaoke/events",
                        headers=[(b"cookie", f"sf_session={self.auth_cookie}".encode())],
                        max_events=4,
                    )
                )
                await asyncio.sleep(0.05)
                release_first.set()
                return await task

            events = asyncio.run(run_global_sse())

        self.assertGreaterEqual(len(events), 3)
        self.assertEqual(events[0]["event"], "snapshot")
        snap = events[0]["data"]
        self.assertEqual(snap["active_track_id"], "3001")
        self.assertEqual(snap["queued_track_ids"], ["3002"])
        self.assertIn("3009", snap["ready_track_ids"])
        self.assertIn("3001", snap["items"])
        self.assertIn("3002", snap["items"])

        status_events = [ev["data"] for ev in events[1:] if ev["event"] == "status"]
        seen_ids = {ev["track_id"] for ev in status_events}
        self.assertTrue(seen_ids & {"3001", "3002"})

    def test_ready_endpoint_lists_sorted_valid_tracks_and_skips_corrupt(self) -> None:
        empty = self.client.get("/api/karaoke/ready", cookies={"sf_session": self.auth_cookie})
        self.assertEqual(empty.status_code, 200)
        self.assertEqual(empty.json(), {"track_ids": []})

        a1 = self._seed_local_track("9002")
        a2 = self._seed_local_track("9001")
        _write_karaoke_artifacts(karaoke_service.track_dir("9002", create=True), "9002", a1)
        _write_karaoke_artifacts(karaoke_service.track_dir("9001", create=True), "9001", a2)

        # Corrupt directory should be logged and skipped by /ready (while direct GET still fails 500).
        corrupt_dir = karaoke_service.track_dir("9003", create=True)
        (corrupt_dir / "manifest.json").write_text("{broken", encoding="utf-8")

        # Incomplete directory without manifest.json should be skipped cleanly.
        partial_dir = karaoke_service.track_dir("9004", create=True)
        (partial_dir / "instrumental.m4a.part").write_bytes(b"wip")

        ready = self.client.get("/api/karaoke/ready", cookies={"sf_session": self.auth_cookie})
        self.assertEqual(ready.status_code, 200, ready.text)
        self.assertEqual(ready.json(), {"track_ids": ["9001", "9002"]})

        # Direct status read on corrupt track still fails loudly with 500.
        corrupt_res = self.client.get("/api/karaoke/9003", cookies={"sf_session": self.auth_cookie})
        self.assertEqual(corrupt_res.status_code, 500)

    def test_library_endpoint_enriches_tracks_sorts_newest_first_and_skips_corrupt(self) -> None:
        # Auth is required.
        unauth = self.client.get("/api/karaoke/library")
        self.assertEqual(unauth.status_code, 401)
        pending = self.client.get("/api/karaoke/library", cookies={"sf_session": self.pending_cookie})
        self.assertEqual(pending.status_code, 403)

        # Empty library returns empty list.
        empty = self.client.get("/api/karaoke/library", cookies={"sf_session": self.auth_cookie})
        self.assertEqual(empty.status_code, 200, empty.text)
        self.assertEqual(empty.json(), {"tracks": []})

        # Track 8001 (oldest): StoredTrack + Play (artist_id, album_id, multi-artist JSON, loudness, bpm).
        a1 = self._seed_local_track("8001")
        _write_karaoke_artifacts(
            karaoke_service.track_dir("8001", create=True),
            "8001",
            a1,
            source="karaoke-ref-aligned",
            prepared_at="2026-12-07T10:00:00Z",
            duration_s=210.4,
        )

        # Track 8002 (newest): Sidecar JSON + Like (no StoredTrack row).
        a2 = self._seed_local_track("8002")
        (self.storage_dir / "8002.json").write_text(
            json.dumps(
                {
                    "deezer_id": "8002",
                    "title": "Sidecar Anthem",
                    "artist": "Sidecar Star",
                    "album": "Sidecar LP",
                    "cover": "https://cdn.example.test/8002.jpg",
                    "duration_sec": 195,
                    "loudness_gain_db": -5.2,
                    "loudness_lufs": -8.8,
                    "loudness_peak": 0.96,
                    "bpm": 124.0,
                }
            ),
            encoding="utf-8",
        )
        _write_karaoke_artifacts(
            karaoke_service.track_dir("8002", create=True),
            "8002",
            a2,
            source="karaoke-vocal-asr",
            prepared_at="2026-12-08T15:30:00+00:00",
            duration_s=195.0,
        )

        # Track 8003 (middle timestamp): PlaylistTrack only (no StoredTrack, no sidecar), duration fallback to manifest.
        a3 = self.storage_dir / "8003.mp3"
        a3.write_bytes(b"ID3" + b"\x00" * 2048)
        _write_karaoke_artifacts(
            karaoke_service.track_dir("8003", create=True),
            "8003",
            a3,
            prepared_at="2026-12-08T12:00:00Z",
            duration_s=143.7,
        )

        # Track 8004 (same timestamp as 8003 -> deterministic tie-break 8003 before 8004).
        a4 = self._seed_local_track("8004")
        _write_karaoke_artifacts(
            karaoke_service.track_dir("8004", create=True),
            "8004",
            a4,
            prepared_at="2026-12-08T12:00:00Z",
            duration_s=182.5,
        )

        # Corrupt JSON manifest (8005) & schema-invalid manifest (8006) are logged and skipped.
        corrupt_dir = karaoke_service.track_dir("8005", create=True)
        (corrupt_dir / "manifest.json").write_text("{corrupt", encoding="utf-8")

        a6 = self._seed_local_track("8006")
        bad_schema_manifest = _write_karaoke_artifacts(
            karaoke_service.track_dir("8006", create=True),
            "8006",
            a6,
        )
        raw_bad = json.loads(bad_schema_manifest.read_text(encoding="utf-8"))
        raw_bad["pitch_summary"] = {"note_count": -5}
        bad_schema_manifest.write_text(json.dumps(raw_bad), encoding="utf-8")

        with self.SessionTesting() as db:
            db.add(
                StoredTrack(
                    deezer_id="8001",
                    file_path=str(a1),
                    title="DB Song One",
                    artist="Primary Singer",
                    album="DB Album One",
                    cover_url="https://cdn.example.test/8001.jpg",
                    duration_sec=210,
                    size_bytes=2051,
                    loudness_gain_db=-4.1,
                    loudness_lufs=-9.9,
                    loudness_peak=0.98,
                    bpm=118.5,
                )
            )
            db.add(
                Play(
                    user_id=self.approved_user_id,
                    deezer_id="8001",
                    title="DB Song One",
                    artist="Primary Singer",
                    artist_id="501",
                    artists_json=json.dumps(
                        [
                            {"id": "501", "name": "Primary Singer"},
                            {"id": "599", "name": "Guest Rapper"},
                        ]
                    ),
                    album="DB Album One",
                    album_id="601",
                    cover_url="https://cdn.example.test/8001.jpg",
                    duration_sec=210,
                )
            )
            db.add(
                Like(
                    user_id=self.approved_user_id,
                    deezer_id="8002",
                    isrc="DEABC2600002",
                    title="Sidecar Anthem",
                    artist="Sidecar Star",
                    artists_json=json.dumps([{"id": "502", "name": "Sidecar Star"}]),
                    album="Sidecar LP",
                    album_id="602",
                    cover_url="https://cdn.example.test/8002.jpg",
                    duration_sec=195,
                    loudness_gain_db=-5.2,
                )
            )
            pl = Playlist(user_id=self.approved_user_id, name="Karaoke Faves")
            db.add(pl)
            db.flush()
            db.add(
                PlaylistTrack(
                    playlist_id=pl.id,
                    deezer_id="8003",
                    isrc="DEABC2600003",
                    title="Playlist Ballad",
                    artist="Ballad Artist",
                    artists_json=json.dumps([{"id": "503", "name": "Ballad Artist"}]),
                    album="Ballad EP",
                    album_id="603",
                    cover_url="https://cdn.example.test/8003.jpg",
                    duration_sec=0,
                    loudness_gain_db=-3.5,
                )
            )
            db.commit()

        # Also start an active preparing job for 8007 (even with prior artifacts on disk) -> excluded.
        a7 = self._seed_local_track("8007")
        _write_karaoke_artifacts(
            karaoke_service.track_dir("8007", create=True),
            "8007",
            a7,
            prepared_at="2026-12-09T00:00:00Z",
        )
        started = threading.Event()
        release = threading.Event()

        def fake_spawn(cmd: list[str], env: dict[str, str]):
            def line_gen():
                started.set()
                release.wait(timeout=5.0)
                mpath = _write_karaoke_artifacts(
                    karaoke_service.track_dir("8007", create=True), "8007", a7
                )
                yield json.dumps({"event": "complete", "manifest_path": str(mpath)}) + "\n"

            return _FakePopen(line_gen())

        with mock.patch.object(karaoke_service, "_spawn_worker", side_effect=fake_spawn):
            prep = self.client.post(
                "/api/karaoke/8007/prepare",
                json={"force": True},
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(prep.status_code, 200)
            self.assertTrue(started.wait(timeout=3.0))

            with self.assertLogs("app.services.karaoke.service", level="ERROR") as logs:
                res = self.client.get(
                    "/api/karaoke/library",
                    cookies={"sf_session": self.auth_cookie},
                )
            self.assertEqual(res.status_code, 200, res.text)
            payload = res.json()
            self.assertTrue(any("8005" in msg for msg in logs.output))
            self.assertTrue(any("8006" in msg for msg in logs.output))

            release.set()
            self._wait_for_status("8007", {"ready"})

        tracks = payload["tracks"]
        self.assertEqual([item["track"]["id"] for item in tracks], ["8002", "8003", "8004", "8001"])

        # Verify 8002 (sidecar + Like).
        e2 = tracks[0]
        self.assertEqual(e2["track"]["title"], "Sidecar Anthem")
        self.assertEqual(e2["track"]["artist"], "Sidecar Star")
        self.assertEqual(e2["track"]["artist_id"], "502")
        self.assertEqual(e2["track"]["album"], "Sidecar LP")
        self.assertEqual(e2["track"]["album_id"], "602")
        self.assertEqual(e2["track"]["cover"], "https://cdn.example.test/8002.jpg")
        self.assertEqual(e2["track"]["duration_sec"], 195)
        self.assertEqual(e2["track"]["isrc"], "DEABC2600002")
        self.assertAlmostEqual(e2["track"]["loudness_gain_db"], -5.2)
        self.assertAlmostEqual(e2["track"]["loudness_lufs"], -8.8)
        self.assertAlmostEqual(e2["track"]["loudness_peak"], 0.96)
        self.assertAlmostEqual(e2["track"]["bpm"], 124.0)
        self.assertEqual(e2["lyrics_source"], "karaoke-vocal-asr")
        self.assertEqual(e2["word_alignment"], {"aligned_lines": 2, "text_lines": 2})
        self.assertEqual(e2["pitch_summary"]["note_count"], 2)
        self.assertEqual(e2["pitch_summary"]["golden_count"], 1)
        expected_8002_bytes = sum(
            p.stat().st_size for p in karaoke_service.track_dir("8002").iterdir() if p.is_file()
        )
        self.assertEqual(e2["storage_bytes"], expected_8002_bytes)
        self.assertGreater(e2["storage_bytes"], len(_FAKE_M4A_BYTES) * 2)

        # Verify 8003 (PlaylistTrack only, duration_sec falls back to rounded manifest duration_s).
        e3 = tracks[1]
        self.assertEqual(e3["track"]["title"], "Playlist Ballad")
        self.assertEqual(e3["track"]["artist_id"], "503")
        self.assertEqual(e3["track"]["album_id"], "603")
        self.assertEqual(e3["track"]["duration_sec"], 144)
        self.assertAlmostEqual(e3["duration_s"], 143.7)

        # Verify 8001 (StoredTrack + Play multi-artist list).
        e1 = tracks[3]
        self.assertEqual(e1["track"]["title"], "DB Song One")
        self.assertEqual(e1["track"]["artist_id"], "501")
        self.assertEqual(e1["track"]["album_id"], "601")
        self.assertEqual(
            e1["track"]["artists"],
            [
                {"id": "501", "name": "Primary Singer"},
                {"id": "599", "name": "Guest Rapper"},
            ],
        )
        self.assertAlmostEqual(e1["track"]["bpm"], 118.5)
        self.assertEqual(e1["prepared_at"], "2026-12-07T10:00:00Z")

    def test_delete_prepared_removes_cache_cancels_active_publishes_sse_and_fails_loud(self) -> None:
        # Auth enforcement.
        self.assertEqual(self.client.delete("/api/karaoke/9101").status_code, 401)
        self.assertEqual(
            self.client.delete("/api/karaoke/9101", cookies={"sf_session": self.pending_cookie}).status_code,
            403,
        )

        # Invalid / path-traversal IDs rejected cleanly.
        self.assertEqual(
            self.client.delete("/api/karaoke/bad.id", cookies={"sf_session": self.auth_cookie}).status_code,
            400,
        )
        self.assertIn(
            self.client.delete("/api/karaoke/..%2Fsecret", cookies={"sf_session": self.auth_cookie}).status_code,
            (400, 404),
        )

        # Idempotent 200 when track has never been prepared.
        absent = self.client.delete("/api/karaoke/9199", cookies={"sf_session": self.auth_cookie})
        self.assertEqual(absent.status_code, 200, absent.text)
        self.assertEqual(absent.json()["status"], "not_prepared")

        # Deleting a ready track removes its karaoke dir, leaves source MP3 intact,
        # clears /ready + /library, and emits not_prepared on global SSE /api/karaoke/events.
        audio_ready = self._seed_local_track("9101")
        ready_dir = karaoke_service.track_dir("9101", create=True)
        _write_karaoke_artifacts(ready_dir, "9101", audio_ready)
        self.assertTrue(ready_dir.is_dir())

        async def delete_while_watching_sse():
            sse_task = asyncio.create_task(
                _collect_sse_events(
                    "/api/karaoke/events",
                    headers=[(b"cookie", f"sf_session={self.auth_cookie}".encode())],
                    max_events=2,
                )
            )
            await asyncio.sleep(0.05)
            del_res = await asyncio.to_thread(
                self.client.delete,
                "/api/karaoke/9101",
                cookies={"sf_session": self.auth_cookie},
            )
            events = await sse_task
            return del_res, events

        del_res, sse_events = asyncio.run(delete_while_watching_sse())
        self.assertEqual(del_res.status_code, 200, del_res.text)
        self.assertEqual(del_res.json()["status"], "not_prepared")
        self.assertFalse(ready_dir.exists())
        self.assertTrue(audio_ready.is_file())

        self.assertEqual(len(sse_events), 2)
        self.assertEqual(sse_events[0]["event"], "snapshot")
        self.assertIn("9101", sse_events[0]["data"]["ready_track_ids"])
        self.assertEqual(sse_events[1]["event"], "status")
        self.assertEqual(sse_events[1]["data"]["track_id"], "9101")
        self.assertEqual(sse_events[1]["data"]["status"], "not_prepared")

        self.assertEqual(
            self.client.get("/api/karaoke/ready", cookies={"sf_session": self.auth_cookie}).json(),
            {"track_ids": []},
        )
        self.assertEqual(
            self.client.get("/api/karaoke/library", cookies={"sf_session": self.auth_cookie}).json(),
            {"tracks": []},
        )
        self.assertEqual(
            self.client.get("/api/karaoke/9101", cookies={"sf_session": self.auth_cookie}).json()["status"],
            "not_prepared",
        )

        # Deleting a track with an active worker terminates it and deletes all files.
        audio_active = self._seed_local_track("9102")
        active_dir = karaoke_service.track_dir("9102", create=True)
        _write_karaoke_artifacts(active_dir, "9102", audio_active)
        worker_started = threading.Event()
        block = threading.Event()
        procs: list[_FakePopen] = []

        def fake_spawn(cmd: list[str], env: dict[str, str]):
            out_dir = Path(cmd[cmd.index("--out-dir") + 1])

            def line_gen():
                (out_dir / "instrumental.m4a.part").write_bytes(b"partial")
                worker_started.set()
                yield json.dumps(
                    {
                        "event": "progress",
                        "stage": "separating",
                        "progress": 0.2,
                        "stage_progress": 0.2,
                    }
                ) + "\n"
                block.wait(timeout=5.0)

            proc = _FakePopen(line_gen(), block_event=block)
            procs.append(proc)
            return proc

        with mock.patch.object(karaoke_service, "_spawn_worker", side_effect=fake_spawn):
            self.client.post(
                "/api/karaoke/9102/prepare",
                json={"force": True},
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertTrue(worker_started.wait(timeout=3.0))
            time.sleep(0.05)

            res_del_active = self.client.delete(
                "/api/karaoke/9102",
                cookies={"sf_session": self.auth_cookie},
            )
            self.assertEqual(res_del_active.status_code, 200, res_del_active.text)
            self.assertEqual(res_del_active.json()["status"], "not_prepared")

        self.assertEqual(len(procs), 1)
        self.assertTrue(procs[0].terminated)
        self.assertFalse(active_dir.exists())

        # Unexpected OSError during deletion fails loudly with HTTP 500.
        audio_err = self._seed_local_track("9103")
        _write_karaoke_artifacts(karaoke_service.track_dir("9103", create=True), "9103", audio_err)
        with mock.patch.object(
            karaoke_service.shutil, "rmtree", side_effect=PermissionError("disk read-only")
        ):
            err_res = self.client.delete("/api/karaoke/9103", cookies={"sf_session": self.auth_cookie})
        self.assertEqual(err_res.status_code, 500)
        self.assertIn("disk read-only", err_res.json()["detail"])

    def test_pitch_note_rap_field_preserves_null_for_cached_v2_and_booleans_for_fresh_v2(self) -> None:
        # 1. Existing cached v2 pitch.json without "rap" -> serialized as null (never coerced to false).
        t_cached = "9201"
        a_cached = self._seed_local_track(t_cached)
        _write_karaoke_artifacts(karaoke_service.track_dir(t_cached, create=True), t_cached, a_cached)

        res_cached = self.client.get(
            f"/api/karaoke/{t_cached}/data",
            cookies={"sf_session": self.auth_cookie},
        )
        self.assertEqual(res_cached.status_code, 200, res_cached.text)
        cached_notes = res_cached.json()["pitch"]["notes"]
        self.assertEqual(len(cached_notes), 2)
        for note in cached_notes:
            self.assertIsNone(note["rap"])

        # 2. Fresh v2 pitch.json with explicit rap booleans -> preserved verbatim.
        t_fresh = "9202"
        a_fresh = self._seed_local_track(t_fresh)
        fresh_dir = karaoke_service.track_dir(t_fresh, create=True)
        _write_karaoke_artifacts(fresh_dir, t_fresh, a_fresh)
        pitch_path = fresh_dir / "pitch.json"
        pitch_data = json.loads(pitch_path.read_text(encoding="utf-8"))
        pitch_data["notes"][0]["rap"] = False
        pitch_data["notes"][1]["rap"] = True
        pitch_path.write_text(json.dumps(pitch_data), encoding="utf-8")

        res_fresh = self.client.get(
            f"/api/karaoke/{t_fresh}/data",
            cookies={"sf_session": self.auth_cookie},
        )
        self.assertEqual(res_fresh.status_code, 200, res_fresh.text)
        fresh_notes = res_fresh.json()["pitch"]["notes"]
        self.assertIs(fresh_notes[0]["rap"], False)
        self.assertIs(fresh_notes[1]["rap"], True)


if __name__ == "__main__":
    unittest.main()
