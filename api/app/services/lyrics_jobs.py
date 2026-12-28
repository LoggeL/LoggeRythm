"""Bounded, per-track work for the local karaoke recognizer.

All heavy jobs also take the cross-process compute gate in karaoke.worker.
Requests can share the same future without holding a database connection.
"""

from __future__ import annotations

import json
import logging
import subprocess
import sys
import tempfile
import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Hashable
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

from ..config import KARAOKE_SEPARATION_OVERLAP, KARAOKE_THREADS, KARAOKE_TIMEOUT_SEC
from ..schemas.karaoke import KaraokeLyricsData
from . import storage
from .karaoke import ASR_SOURCE, NO_WORDS_EXIT_CODE, model_path
from .karaoke import service as karaoke

log = logging.getLogger(__name__)
_API_ROOT = Path(__file__).resolve().parents[2]
_MAX_JOBS = 8
_FAILURE_TTL = 300


class RecognitionFailure(RuntimeError):
    """Short, displayable failure. Technical details belong in the server log."""


class QueueFull(RecognitionFailure):
    pass


class NoWords(RecognitionFailure):
    """A completed search for lyrics found no intelligible words."""


_NO_WORDS_MESSAGE = "Keine verständlichen Wörter erkannt."


@dataclass(frozen=True)
class _RecentFailure:
    until: float
    message: str
    no_words: bool


def configured() -> bool:
    path = model_path()
    return bool(path) and Path(path).is_file()


@dataclass
class Job:
    future: Future[dict] = field(init=False)
    stage: str = "queued"
    separation_percent: int | None = None
    stopped: threading.Event = field(default_factory=threading.Event)
    process: subprocess.Popen[str] | None = None

    def report_progress(self, event: dict) -> None:
        stage = event["stage"]
        if stage == "separating":
            # Only the separator counts actual completed chunks. The ASR
            # worker's stage weights are estimates for the karaoke view.
            value = event["stage_progress"]
            if type(value) not in (int, float) or not 0 <= value <= 1:
                raise ValueError(f"Invalid separator progress: {value!r}")
            self.separation_percent = int(round(100 * value))
        elif stage != "transcribing":
            raise ValueError(f"Unexpected lyrics worker stage: {stage!r}")
        self.stage = stage

    def stop(self) -> None:
        self.stopped.set()
        process = self.process
        if process is not None and process.poll() is None:
            process.kill()

    def check_running(self) -> None:
        if self.stopped.is_set():
            raise RecognitionFailure("Die Gesangserkennung wurde abgebrochen.")


class RecognitionQueue:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._pool: ThreadPoolExecutor | None = None
        self._closing = False
        self._active: dict[Hashable, Job] = {}
        # Remember only a public, short message. Never retain a traceback
        # (which could keep an entire worker or request session alive).
        self._failed: OrderedDict[Hashable, _RecentFailure] = OrderedDict()

    def _finish(self, key: Hashable, future: Future[dict]) -> None:
        with self._lock:
            job = self._active.pop(key)
            if (
                self._closing
                or future.cancelled()
                or (error := future.exception()) is None
            ):
                return
            if job.stopped.is_set():
                log.warning("Vocal recognition stopped or timed out for %s", key)
            no_words = isinstance(error, NoWords)
            if no_words:
                log.info("No recognizable words for %s", key)
            else:
                log.error("Local vocal job failed for %s", key, exc_info=error)
            message = (
                str(error)
                if isinstance(error, RecognitionFailure)
                else "Die lokale Gesangserkennung ist fehlgeschlagen."
            )
            self._failed[key] = _RecentFailure(time.monotonic() + _FAILURE_TTL, message, no_words)
            if len(self._failed) > 128:
                self._failed.popitem(last=False)

    def submit(
        self,
        key: Hashable,
        process: Callable[[Job], dict],
        *,
        retry: bool,
        legacy_retry: bool = False,
    ) -> Job:
        def run(job: Job) -> dict:
            job.check_running()
            job.stage = "preparing"
            return process(job)

        with self._lock:
            if self._closing:
                raise RecognitionFailure("Die Gesangserkennung wird beendet.")
            if key in self._active:
                return self._active[key]
            if key in self._failed:
                previous = self._failed[key]
                if not retry and time.monotonic() < previous.until:
                    # Older clients retry a failed HTTP request automatically.
                    # Replaying an empty decode would tie up the only worker.
                    if previous.no_words:
                        raise NoWords(previous.message)
                    if not legacy_retry:
                        raise RecognitionFailure(previous.message)
                del self._failed[key]
            if len(self._active) >= _MAX_JOBS:
                raise QueueFull(
                    "Alle Plätze für die Gesangserkennung sind belegt. Versuch es später erneut."
                )
            if self._pool is None:
                self._pool = ThreadPoolExecutor(
                    max_workers=1, thread_name_prefix="lyrics"
                )
            job = Job()
            job.future = self._pool.submit(run, job)
            self._active[key] = job
            job.future.add_done_callback(lambda future: self._finish(key, future))
            return job

    def status(self, key: Hashable, job: Job) -> dict:
        with self._lock:
            stage = job.stage
            if stage == "queued" and self._active.get(key) is job:
                return {
                    "state": "queued",
                    "position": list(self._active).index(key) + 1,
                }
            status: dict = {
                "state": "processing",
                "stage": "preparing" if stage == "queued" else stage,
            }
            if stage == "separating" and job.separation_percent is not None:
                status["stage_percent"] = job.separation_percent
            return status

    def shutdown(self) -> None:
        with self._lock:
            self._closing = True
            pool, self._pool = self._pool, None
            for job in self._active.values():
                job.stop()
        if pool is not None:
            pool.shutdown(wait=True, cancel_futures=True)
        with self._lock:
            self._failed.clear()
            self._closing = False


queue = RecognitionQueue()


def transcribe(deezer_id: str, *, user_id: int | None, job: Job) -> list[dict]:
    job.check_running()
    stem = karaoke.vocal_stem_path(deezer_id)
    path = (
        stem
        if stem is not None
        else storage.materialize(
            deezer_id,
            requested_by_user_id=user_id,
            source="lyrics_ai",
        )
    )
    return transcribe_file(path, deezer_id=deezer_id, stem=stem is not None, job=job)


def transcribe_file(path: str, *, deezer_id: str, stem: bool, job: Job) -> list[dict]:
    """Run the same gated worker as karaoke without creating a karaoke session."""
    with (
        tempfile.TemporaryDirectory(prefix="lr-lyrics-") as tmp,
        tempfile.TemporaryFile() as stderr,
    ):
        cmd = [
            sys.executable,
            "-m",
            "app.services.karaoke.worker",
            "--mode",
            "vocals" if stem else "lyrics",
            "--input",
            path,
            "--out-dir",
            tmp,
            "--track-id",
            deezer_id,
            "--storage-dir",
            storage.storage_dir(),
            "--threads",
            str(KARAOKE_THREADS),
            "--overlap",
            str(KARAOKE_SEPARATION_OVERLAP),
        ]
        job.check_running()
        with subprocess.Popen(
            cmd,
            cwd=_API_ROOT,
            env=karaoke.worker_environment(reference_lookup=False),
            stdout=subprocess.PIPE,
            stderr=stderr,
            text=True,
            encoding="utf-8",
        ) as proc:
            job.process = proc
            timer = threading.Timer(KARAOKE_TIMEOUT_SEC, job.stop)
            timer.start()
            try:
                if job.stopped.is_set():
                    job.stop()
                assert proc.stdout is not None
                for line in proc.stdout:
                    event = json.loads(line)
                    if event["event"] == "progress":
                        job.report_progress(event)
                code = proc.wait()
            finally:
                timer.cancel()
                job.process = None
                if proc.poll() is None:
                    proc.kill()
            if job.stopped.is_set():
                raise RecognitionFailure(
                    "Die Gesangserkennung wurde abgebrochen oder hat zu lange gedauert."
                )
            if code == NO_WORDS_EXIT_CODE:
                raise NoWords(_NO_WORDS_MESSAGE)
            if code != 0:
                stderr.seek(max(0, stderr.tell() - 1500))
                detail = stderr.read().decode("utf-8", errors="replace")
                raise RuntimeError(
                    f"Karaoke lyrics worker exited with {code}: {detail}"
                )
        result = KaraokeLyricsData.model_validate_json(
            (Path(tmp) / "lyrics.json").read_bytes()
        )
        if (
            result.source == "karaoke-instrumental"
            and result.synced
            and not result.ai_generated
            and not result.lines
        ):
            raise NoWords(_NO_WORDS_MESSAGE)
        if (
            not result.synced
            or not result.ai_generated
            or result.source != ASR_SOURCE
            or not result.lines
        ):
            raise RuntimeError(
                f"Invalid local transcription for {deezer_id}, source={result.source!r}"
            )
        return [line.model_dump() for line in result.lines]
