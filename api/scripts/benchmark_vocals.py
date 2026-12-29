"""Time local vocal recognition and score it against independent transcripts.

Usage and input format are in docs/VOCAL_RECOGNITION.md. Run one configuration
per process. The JSON report contains counts only, never audio, names or text.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
import unicodedata
from collections.abc import MutableMapping, Sequence
from contextlib import nullcontext
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def tokens(text: str) -> list[str]:
    folded = (
        unicodedata.normalize("NFKC", text).casefold().replace("’", "").replace("'", "")
    )
    return re.findall(r"[^\W_]+", folded)


def distance(reference: Sequence[str], prediction: Sequence[str]) -> int:
    """Myers bit-vector Levenshtein distance, one bit per reference item."""
    if not reference:
        return len(prediction)
    masks: dict[str, int] = {}
    for i, item in enumerate(reference):
        masks[item] = masks.get(item, 0) | (1 << i)
    positive, negative = ~0, 0
    score = len(reference)
    last = 1 << (score - 1)
    for item in prediction:
        matches = masks.get(item, 0) | negative
        diagonal = (((matches & positive) + positive) ^ positive) | matches
        horizontal_up = negative | ~(diagonal | positive)
        horizontal_down = positive & diagonal
        if horizontal_up & last:
            score += 1
        elif horizontal_down & last:
            score -= 1
        horizontal_up = (horizontal_up << 1) | 1
        negative = horizontal_up & diagonal
        positive = (horizontal_down << 1) | ~(diagonal | horizontal_up)
    return score


def score(reference: list[str], prediction: list[str]) -> dict[str, int]:
    if not reference:
        raise ValueError("An independent, nonempty reference transcript is required")
    text = "".join(reference)
    return {
        "words": len(reference),
        "decoded": len(prediction),
        "word_edits": distance(reference, prediction),
        "chars": len(text),
        "char_edits": distance(text, "".join(prediction)),
    }


def summarize(rows: list[dict]) -> dict:
    if not rows:
        raise ValueError("No matching audio files")
    total = {key: sum(row[key] for row in rows) for key in rows[0]}
    return {
        **total,
        "tracks": len(rows),
        "wer": total["word_edits"] / total["words"],
        "cer": total["char_edits"] / total["chars"],
        "asr_rtf": total["recognition_s"] / total["audio_s"],
        "total_rtf": (total["prepare_s"] + total["recognition_s"]) / total["audio_s"],
    }


def read_reference(path: Path) -> list[str]:
    labels = json.loads(path.read_text(encoding="utf-8"))["labels"]
    if not isinstance(labels, list) or not labels:
        raise ValueError("Expected a nonempty labels array")
    words = []
    for line in labels:
        if "words" in line:
            if not isinstance(line["words"], list) or not line["words"]:
                raise ValueError(
                    "Expected a nonempty words array when word labels are provided"
                )
            words.extend(word["text"] for word in line["words"])
        else:
            words.append(line["text"])
    result = tokens(" ".join(words))
    if not result:
        raise ValueError("Reference contains no words")
    return result


def prepare(path: Path, mode: str, threads: int):
    if mode == "lyrics":
        from app.services.karaoke.lyrics_separation import extract_for_recognition

        return extract_for_recognition(path, threads=threads)

    import numpy as np

    pcm = subprocess.check_output(
        [
            "ffmpeg",
            "-nostdin",
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-i",
            str(path.resolve()),
            "-ac",
            "1",
            "-ar",
            "16000",
            "-f",
            "f32le",
            "-",
        ]
    )
    return np.frombuffer(pcm, dtype="<f4").copy()


def recognize(
    audio, mode: str, threads: int, score_truncated: bool, storage: Path | None = None
) -> tuple[str, bool]:
    from app.services.karaoke import ASR_SR, model_path, transcription

    if mode != "stock":
        result = transcription.transcribe_vocals(
            audio, ASR_SR, threads=threads, storage_dir=storage
        )
        return " ".join(
            w["text"] for line in result["lines"] for w in line["words"]
        ), False

    import transcribe_cpp

    packed = transcription.pack_voiced_audio(audio)
    truncated = False
    with (
        transcribe_cpp.Model(model_path(), backend="cpu") as model,
        model.session(n_threads=threads) as session,
    ):
        try:
            output = session.run(packed.audio_16k, timestamps="word")
        except transcribe_cpp.OutputTruncated as exc:
            if not score_truncated:
                raise
            truncated = True
            output = exc.partial_result
    return " ".join(w.text for w in output.words), truncated


OPTIONAL_KERNELS = ("attention", "ctc", "conv", "subsample")


def configure_kernels(
    mode: str, disabled: Sequence[str], env: MutableMapping[str, str]
) -> list[str]:
    """Record the exact CPU ablation before transcribe.cpp caches feature flags."""
    cpu = env.get("KARAOKE_ASR_BACKEND", "cpu").strip().lower() == "cpu"
    baseline = mode in {"stock", "control", "batched"}
    if baseline and not cpu:
        raise ValueError("Use a CPU image for the stock, control and batched modes")
    if disabled and (baseline or not cpu):
        raise ValueError("--disable requires CPU mode fast, serial or lyrics")
    for kernel in (*OPTIONAL_KERNELS, "vnni"):
        variable = "LGR_ASR_DISABLE_" + kernel.upper()
        if variable in env:
            raise ValueError(f"Unset {variable} before running a benchmark")
    selected = ["vnni", *OPTIONAL_KERNELS] if baseline else sorted(set(disabled))
    for kernel in selected:
        env["LGR_ASR_DISABLE_" + kernel.upper()] = "1"
    return selected


def require_radeon(storage: Path) -> None:
    from app.services.karaoke import recognition_backend
    from app.services.karaoke.asr_amd import protocol

    if not storage.is_absolute() or protocol.endpoint(storage, recognition_backend()) is None:
        raise ValueError("--radeon-storage requires an absolute path with the ASR worker enabled")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument(
        "--mode",
        choices=("stock", "control", "batched", "serial", "fast", "lyrics"),
        required=True,
    )
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--suffix", default=".m4a")
    parser.add_argument("--score-truncated", action="store_true")
    parser.add_argument(
        "--radeon-storage", type=Path,
        help="Storage root with an activated private Radeon ASR worker",
    )
    parser.add_argument(
        "--disable",
        action="append",
        choices=OPTIONAL_KERNELS,
        default=[],
        help="Disable one optional CPU kernel (repeatable)",
    )
    args = parser.parse_args()
    if args.threads <= 0 or not re.fullmatch(r"\.[a-zA-Z0-9]+", args.suffix):
        parser.error("Use positive threads and a file suffix such as .wav")
    if args.score_truncated and args.mode != "stock":
        parser.error("Only stock mode can score truncated outputs")
    try:
        if args.radeon_storage is not None:
            if args.mode not in {"fast", "lyrics"} or args.disable or args.threads != 8:
                parser.error("--radeon-storage requires fast or lyrics, 8 threads and no --disable")
            require_radeon(args.radeon_storage)
        disabled = configure_kernels(args.mode, args.disable, os.environ)
    except ValueError as exc:
        parser.error(str(exc))
    os.environ["OPENVINO_TELEMETRY_OPTOUT"] = "1"

    from app.services.compute_gate import compute_gate
    from app.services.karaoke import ASR_SR, asr, recognition_backend

    if args.mode in {"control", "serial"}:
        asr._BATCH = 1
    rows = []
    for path in sorted(args.directory.glob("*" + args.suffix)):
        reference = read_reference(path.with_suffix(".json"))
        # Revalidate the marker while holding the same gate as the app.
        # Neither queue time nor another job's GPU work is part of this test.
        with (
            compute_gate(args.radeon_storage, label="asr-benchmark")
            if args.radeon_storage is not None
            else nullcontext()
        ):
            if args.radeon_storage is not None:
                require_radeon(args.radeon_storage)
            start = time.perf_counter()
            audio = prepare(path, args.mode, args.threads)
            if not len(audio):
                raise ValueError("Empty input audio")
            prepared = time.perf_counter()
            prediction, truncated = recognize(
                audio, args.mode, args.threads, args.score_truncated, args.radeon_storage
            )
            finished = time.perf_counter()
        rows.append(
            {
                **score(reference, tokens(prediction)),
                "audio_s": len(audio) / ASR_SR,
                "prepare_s": prepared - start,
                "recognition_s": finished - prepared,
                "truncated": int(truncated),
            }
        )
    print(
        json.dumps(
            {
                "mode": args.mode,
                "disabled_kernels": disabled,
                "backend": "radeon-zen" if args.radeon_storage is not None else recognition_backend(),
                "threads": args.threads,
                "summary": summarize(rows),
                "rows": rows,
            },
            allow_nan=False,
        )
    )


if __name__ == "__main__":
    main()
