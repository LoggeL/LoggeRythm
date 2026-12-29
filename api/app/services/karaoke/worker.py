"""Subprocess worker entry point for on-demand Karaoke song preparation.

Runs heavy ML/DSP work outside the FastAPI API process so PyTorch, BS-RoFormer,
Cohere, and full-track PCM buffers never bloat or block the web server:

    python3 -m app.services.karaoke.worker \\
        --input /path/to/track.mp3 \\
        --out-dir /data/storage/karaoke/<track_id> \\
        --track-id <track_id> \\
        [--artist "Artist"] [--title "Title"] [--album "Album"] \\
        [--duration-sec 210] [--overlap 1.5] [--threads 8] \\
        [--storage-dir /data/storage]

Protocol:
- ``stdout`` emits strictly newline-delimited JSON (JSONL) events:
    - ``{"event": "progress", "stage": ..., "progress": 0..1, "stage_progress": 0..1, "detail": ..., "eta_s": float|null}``
    - ``{"event": "complete", "manifest_path": ".../manifest.json"}``
    - ``{"event": "error", "stage": ..., "message": "..."}``
- All logs, library warnings, and tracebacks are directed to ``stderr``.
- All output files (``instrumental.m4a``, ``vocals.m4a``, ``lyrics.json``,
  ``pitch.json``, ``manifest.json``) are written atomically via ``.part`` +
  ``os.replace``; ``manifest.json`` is written last as the completion marker.
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import signal
import sys
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.services.compute_gate import compute_gate
from app.services.karaoke import (
    ASR_SR,
    KARAOKE_VERSION,
    NO_WORDS_EXIT_CODE,
    NoRecognizedWords,
    recognition_backend,
)
from app.services.karaoke.eta import KaraokeEta

# Stage weights across overall progress [0.02 .. 1.0] (downloading owns 0.00 .. 0.02).
_STAGE_RANGES: dict[str, tuple[float, float]] = {
    "separating": (0.02, 0.72),
    "transcribing": (0.72, 0.88),
    "extracting_pitch": (0.88, 0.94),
    "encoding": (0.94, 1.00),
}


class _JsonlEmitter:
    """Writes strictly valid JSONL lines to the saved stdout handle."""

    def __init__(self, stream: Any) -> None:
        self._stream = stream

    def emit(self, payload: dict[str, Any]) -> None:
        self._stream.write(json.dumps(payload, ensure_ascii=False) + "\n")
        self._stream.flush()

    def progress(
        self,
        stage: str,
        stage_progress: float,
        detail: str,
        *,
        eta_s: float | None = None,
    ) -> None:
        sp = max(0.0, min(1.0, float(stage_progress)))
        lo, hi = _STAGE_RANGES.get(stage, (0.0, 1.0))
        overall = lo + (hi - lo) * sp
        self.emit(
            {
                "event": "progress",
                "stage": stage,
                "progress": round(overall, 4),
                "stage_progress": round(sp, 4),
                "detail": detail,
                "eta_s": None if eta_s is None else round(max(0.0, float(eta_s)), 1),
            }
        )

    def complete(self, manifest_path: Path) -> None:
        self.emit({"event": "complete", "manifest_path": str(manifest_path)})

    def error(self, stage: str, message: str) -> None:
        self.emit({"event": "error", "stage": stage, "message": message})


def _write_json_atomic(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.part.{os.getpid()}")
    try:
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def _source_binding(input_path: Path) -> dict[str, int]:
    st = input_path.stat()
    return {"size": int(st.st_size), "mtime_ns": int(st.st_mtime_ns)}


def run_pipeline(
    *,
    input_path: Path,
    out_dir: Path,
    track_id: str,
    artist: str | None = None,
    title: str | None = None,
    album: str | None = None,
    duration_sec: float | None = None,
    overlap: float = 1.5,
    threads: int = 8,
    storage_dir: Path | None = None,
    emitter: _JsonlEmitter,
    mode: str = "karaoke",
) -> Path:
    """Prepare a karaoke session or produce just the vocal transcript."""
    t_total_start = time.perf_counter()
    current_stage = "separating"

    try:
        if not input_path.is_file():
            raise FileNotFoundError(f"Input audio file not found: {input_path}")

        out_dir.mkdir(parents=True, exist_ok=True)
        binding = _source_binding(input_path)
        lock_dir = storage_dir if storage_dir is not None else out_dir.parent

        with compute_gate(lock_dir=lock_dir, label=f"karaoke:{track_id}", nice_delta=10):
            # 1. Reuse an existing vocal stem, extract only recognition audio,
            # or create both playable stems for a full karaoke request.
            current_stage = "separating"
            from app.services.karaoke.accelerator import CHUNK
            from app.services.karaoke.separation import (
                SEPARATION_SR,
                decode_stereo_f32,
                encode_stem_m4a,
                separate_audio,
            )

            sep_started = time.perf_counter()
            estimate = None
            if mode == "karaoke":
                from app.services.karaoke.asr_amd import protocol

                lookup = bool(artist and title)
                accelerated = not lookup and protocol.endpoint(storage_dir, recognition_backend()) is not None
                estimate = KaraokeEta(duration_sec, lookup, accelerated_asr=accelerated)

            def _on_sep_chunk(done: int, total: int) -> None:
                frac = done / max(1, total)
                elapsed = time.perf_counter() - sep_started
                eta: float | None = None
                if estimate is not None:
                    eta = estimate.window(done, total, elapsed, window_s=CHUNK / SEPARATION_SR, overlap=overlap)
                elif done > 0 and total > done:
                    eta = (elapsed / done) * (total - done) + 6.0
                detail = (
                    f"Gesang wird isoliert ({done}/{total})..."
                    if total > 0
                    else "Gesang wird isoliert..."
                )
                emitter.progress("separating", frac, detail, eta_s=eta)

            if mode == "vocals":
                # The isolated AAC stem already exists. No separator, pitch
                # model or new karaoke assets are needed to read the lyrics.
                sep = None
                vocals, sr = decode_stereo_f32(input_path, ASR_SR), ASR_SR
            elif mode == "lyrics":
                from app.services.karaoke.lyrics_separation import (
                    extract_for_recognition,
                )

                emitter.progress("separating", 0.0, "Gesang wird isoliert...")
                sep = None
                vocals = extract_for_recognition(
                    input_path,
                    threads=threads,
                    progress_cb=_on_sep_chunk,
                )
                sr = ASR_SR
            elif mode == "karaoke":
                emitter.progress("separating", 0.0, "Gesang wird isoliert...")
                sep = separate_audio(
                    input_path,
                    storage_dir=storage_dir,
                    overlap=overlap,
                    threads=threads,
                    progress_cb=_on_sep_chunk,
                )
                vocals, sr = sep.vocals, sep.mix_sr
            else:
                raise ValueError(f"Unknown karaoke worker mode: {mode!r}")

            # 2. Vocal-stem transcription / LRC-banded forced alignment (in memory)
            current_stage = "transcribing"
            from app.services.karaoke.transcription import transcribe_vocals

            t_tr = time.perf_counter()
            if estimate is not None:
                assert sep is not None
                estimate.duration_s = sep.duration_s
            emitter.progress(
                "transcribing", 0.0, "Gesangsspur wird ausgerichtet...",
                eta_s=estimate.transcribing(0.0) if estimate is not None else 6.0,
            )

            def _on_tr_progress(frac: float, detail: str) -> None:
                eta = None
                if estimate is not None:
                    eta = estimate.transcribing(time.perf_counter() - t_tr, complete=frac >= 1.0)
                emitter.progress("transcribing", frac, detail, eta_s=eta)

            lyrics_payload = transcribe_vocals(
                vocals,
                sr,
                # Lyrics-only requests need actual recognized words, including
                # when the user explicitly chose AI over the provider's text.
                artist=artist if mode == "karaoke" else None,
                title=title if mode == "karaoke" else None,
                album=album,
                duration_sec=duration_sec or (sep.duration_s if sep is not None else None),
                threads=threads,
                storage_dir=storage_dir,
                progress_cb=_on_tr_progress,
            )
            transcription_s = round(time.perf_counter() - t_tr, 3)
            if mode != "karaoke":
                path = out_dir / "lyrics.json"
                _write_json_atomic(path, lyrics_payload)
                emitter.complete(path)
                return path
            assert sep is not None and estimate is not None

            # 3. SingStar vocal pitch extraction (in memory, word-aware note segmentation)
            current_stage = "extracting_pitch"
            from app.services.karaoke.pitch import extract_vocal_pitch, pitch_summary

            t_pitch = time.perf_counter()
            emitter.progress(
                "extracting_pitch", 0.1, "SingStar-Tonhöhen werden analysiert...", eta_s=estimate.pitch_s,
            )
            pitch_payload = extract_vocal_pitch(
                sep.vocals,
                sep.mix_sr,
                lyrics_lines=lyrics_payload.get("lines"),
            )
            pitch_s = round(time.perf_counter() - t_pitch, 3)
            emitter.progress("extracting_pitch", 1.0, "Tonhöhen extrahiert", eta_s=estimate.encoding_s)

            # 4. Atomic stem encoding (AAC-LC 192k +faststart) + JSON artifact writes
            current_stage = "encoding"
            t_enc = time.perf_counter()
            emitter.progress("encoding", 0.1, "Instrumental-Spur wird kodiert...", eta_s=estimate.encoding_s)
            inst_path = out_dir / "instrumental.m4a"
            vocals_path = out_dir / "vocals.m4a"
            encode_stem_m4a(sep.instrumental, sep.mix_sr, inst_path)
            emitter.progress(
                "encoding", 0.55, "Gesangsspur wird kodiert...", eta_s=time.perf_counter() - t_enc,
            )
            encode_stem_m4a(sep.vocals, sep.mix_sr, vocals_path)
            encode_s = round(time.perf_counter() - t_enc, 3)

            emitter.progress("encoding", 0.9, "Karaoke-Daten werden gespeichert...", eta_s=0.1)
            _write_json_atomic(out_dir / "lyrics.json", lyrics_payload)
            _write_json_atomic(out_dir / "pitch.json", pitch_payload)

            total_s = round(time.perf_counter() - t_total_start, 3)
            manifest = {
                "version": KARAOKE_VERSION,
                "track_id": str(track_id),
                "source_binding": binding,
                "prepared_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
                "duration_s": sep.duration_s,
                "lyrics_source": lyrics_payload["source"],
                "word_alignment": lyrics_payload["word_alignment"],
                "pitch_summary": pitch_summary(pitch_payload),
                "timings": {
                    "separation_s": sep.separation_s,
                    "transcription_s": transcription_s,
                    "pitch_s": pitch_s,
                    "encode_s": encode_s,
                    "total_s": total_s,
                },
                "stems": {
                    "instrumental": "instrumental.m4a",
                    "vocals": "vocals.m4a",
                },
                "separation_backend": sep.backend,
            }
            manifest_path = out_dir / "manifest.json"
            _write_json_atomic(manifest_path, manifest)

            emitter.progress("encoding", 1.0, "Bereit für Karaoke!", eta_s=0.0)
            emitter.complete(manifest_path)
            return manifest_path
    except SystemExit:
        raise
    except KeyboardInterrupt:
        emitter.error(current_stage, "Karaoke preparation cancelled.")
        raise
    except Exception as exc:
        emitter.error(current_stage, f"{type(exc).__name__}: {exc}")
        raise


def _parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="LoggeRythm Karaoke ML/DSP subprocess worker")
    parser.add_argument("--input", required=True, help="Path to source audio file")
    parser.add_argument("--out-dir", required=True, help="Output directory for stems and JSON artifacts")
    parser.add_argument("--track-id", required=True, help="Track identifier")
    parser.add_argument("--mode", choices=("karaoke", "lyrics", "vocals"), default="karaoke")
    parser.add_argument("--artist", default=None, help="Track artist for reference lyrics lookup")
    parser.add_argument("--title", default=None, help="Track title for reference lyrics lookup")
    parser.add_argument("--album", default=None, help="Track album for reference lyrics lookup")
    parser.add_argument("--duration-sec", type=float, default=None, help="Expected track duration in seconds")
    parser.add_argument("--overlap", type=float, default=1.5, help="BS-RoFormer chunk overlap (>= 1.0)")
    parser.add_argument("--threads", type=int, default=8, help="CPU worker threads")
    parser.add_argument("--storage-dir", default=None, help="Storage root directory for shared .compute.lock")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    # Reserve real stdout exclusively for JSONL protocol events; redirect all
    # accidental prints/logs from third-party ML libraries to stderr.
    jsonl_stream = sys.stdout
    sys.stdout = sys.stderr
    logging.basicConfig(
        level=logging.INFO,
        stream=sys.stderr,
        format="%(asctime)s karaoke-worker %(levelname)s %(message)s",
    )

    emitter = _JsonlEmitter(jsonl_stream)
    args = _parse_args(sys.argv[1:] if argv is None else argv)

    def _on_term(signum: int, _frame: Any) -> None:
        emitter.error("cancelled", f"Worker terminated by signal {signum}")
        sys.exit(128 + signum)

    signal.signal(signal.SIGTERM, _on_term)

    try:
        run_pipeline(
            input_path=Path(args.input),
            out_dir=Path(args.out_dir),
            track_id=args.track_id,
            artist=args.artist,
            title=args.title,
            album=args.album,
            duration_sec=args.duration_sec,
            overlap=args.overlap,
            threads=args.threads,
            storage_dir=Path(args.storage_dir) if args.storage_dir else None,
            emitter=emitter,
            mode=args.mode,
        )
        return 0
    except SystemExit:
        raise
    except Exception as exc:
        # run_pipeline already emitted an error event. Separate an expected
        # no-match from broken model files, decoder errors and invalid audio.
        if args.mode != "karaoke" and isinstance(exc, NoRecognizedWords):
            return NO_WORDS_EXIT_CODE
        traceback.print_exc(file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
