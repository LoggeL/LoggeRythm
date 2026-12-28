from __future__ import annotations

import json
import random
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from scripts.benchmark_vocals import (
    configure_kernels,
    distance,
    read_reference,
    score,
    summarize,
    tokens,
)


class VocalMetricsTests(unittest.TestCase):
    def test_isolated_kernel_choices_are_reproducible(self) -> None:
        env = {}
        self.assertEqual(
            configure_kernels("fast", ["ctc", "conv", "ctc"], env), ["conv", "ctc"]
        )
        self.assertEqual(env, {"LGR_ASR_DISABLE_CONV": "1", "LGR_ASR_DISABLE_CTC": "1"})
        for mode in ("stock", "control", "batched"):
            with self.subTest(mode=mode):
                flags = {}
                self.assertEqual(
                    set(configure_kernels(mode, [], flags)),
                    {"vnni", "attention", "ctc", "conv", "subsample"},
                )
                self.assertIn("LGR_ASR_DISABLE_VNNI", flags)
                with self.assertRaises(ValueError):
                    configure_kernels(mode, ["conv"], {})

    def test_refuses_ambiguous_kernel_reports(self) -> None:
        for variable in ("VNNI", "ATTENTION", "CTC", "CONV", "SUBSAMPLE"):
            with self.subTest(variable=variable), self.assertRaises(ValueError):
                configure_kernels("fast", [], {"LGR_ASR_DISABLE_" + variable: "0"})
        gpu = {"KARAOKE_ASR_BACKEND": "vulkan"}
        self.assertEqual(configure_kernels("fast", [], gpu), [])
        with self.assertRaises(ValueError):
            configure_kernels("stock", [], gpu)
        with self.assertRaises(ValueError):
            configure_kernels("lyrics", ["subsample"], gpu)

    def test_scoring_normalizes_spelling_and_keeps_repeated_tokens(self) -> None:
        self.assertEqual(
            tokens("WÄR'S, wär’s. １２ _ Blüten!"), ["wärs", "wärs", "12", "blüten"]
        )
        self.assertEqual(score(["ab", "c"], ["abc"])["char_edits"], 0)
        self.assertEqual(score(["ab", "c"], ["abc"])["word_edits"], 2)
        with self.assertRaises(ValueError):
            score([], ["x"])

    def test_distance_agrees_with_dynamic_programming_across_machine_words(
        self,
    ) -> None:
        rng = random.Random(631)
        for n in (0, 1, 3, 10, 31, 32, 63, 64, 65, 128, 141):
            for m in (0, 2, 9, 73):
                reference = rng.choices("abcdefg", k=n)
                prediction = rng.choices("abcdefg", k=m)
                prev = list(range(m + 1))
                for i, a in enumerate(reference, 1):
                    row = [i]
                    for j, b in enumerate(prediction, 1):
                        row.append(
                            min(row[-1] + 1, prev[j] + 1, prev[j - 1] + (a != b))
                        )
                    prev = row
                self.assertEqual(distance(reference, prediction), prev[-1], (n, m))

    def test_summary_is_weighted_by_reference_and_duration(self) -> None:
        rows = [
            dict(
                score(["a"], []), audio_s=10, prepare_s=2, recognition_s=1, truncated=1
            ),
            dict(
                score(["a"] * 9, ["a"] * 9),
                audio_s=90,
                prepare_s=1,
                recognition_s=4,
                truncated=0,
            ),
        ]
        total = summarize(rows)
        self.assertEqual(total["wer"], 0.1)
        self.assertEqual(total["cer"], 0.1)
        self.assertEqual(total["total_rtf"], 0.08)
        self.assertEqual(total["asr_rtf"], 0.05)
        self.assertEqual(total["truncated"], 1)
        with self.assertRaises(ValueError):
            summarize([])

    def test_reference_uses_only_labels_and_rejects_missing_words(self) -> None:
        with TemporaryDirectory() as root:
            path = Path(root) / "item.json"
            path.write_text(
                json.dumps(
                    {
                        "labels": [
                            {"text": "eins"},
                            {"text": "zwei", "words": [{"text": "drei"}]},
                        ],
                        "old": [{"text": "vier"}],
                    }
                )
            )
            self.assertEqual(read_reference(path), ["eins", "drei"])
            path.write_text('{"labels":[{"words":[]}]}')
            with self.assertRaises(ValueError):
                read_reference(path)
