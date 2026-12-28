"""Shared singable formatting for the lyrics and karaoke workers."""

import unittest

from app.routers.lyrics import _outdated, _should_persist_lyrics
from app.services.karaoke import ASR_SOURCE
from app.services.karaoke.transcription import _group_asr_words_into_lines


def word(text: str, start: float, end: float) -> dict:
    return {"text": text.strip(), "t": start, "end": end}


class WordLineTests(unittest.TestCase):
    def test_uses_punctuation_and_real_first_word_timestamps(self) -> None:
        lines = _group_asr_words_into_lines(
            [
                word("Wir", 0.17, 0.4),
                word("tanzen,", 0.45, 0.9),
                word("bis", 0.95, 1.1),
                word("morgen.", 1.2, 1.7),
                word("Nochmal!", 2.0, 2.5),
            ]
        )

        self.assertEqual(
            lines,
            [
                {
                    "t": 0.17,
                    "text": "Wir tanzen, bis morgen.",
                    "words": [
                        {"t": 0.17, "end": 0.4, "text": "Wir"},
                        {"t": 0.45, "end": 0.9, "text": "tanzen,"},
                        {"t": 0.95, "end": 1.1, "text": "bis"},
                        {"t": 1.2, "end": 1.7, "text": "morgen."},
                    ],
                },
                {
                    "t": 2.0,
                    "text": "Nochmal!",
                    "words": [{"t": 2.0, "end": 2.5, "text": "Nochmal!"}],
                },
            ],
        )

    def test_splits_on_silence_and_joins_punctuation_tokens(self) -> None:
        lines = _group_asr_words_into_lines(
            [
                word("Hello", 0.0, 0.3),
                word(",", 0.3, 0.32),
                word("world", 0.4, 0.7),
                word("again", 1.6, 1.9),
                word("!", 1.9, 1.91),
            ]
        )

        self.assertEqual(
            lines,
            [
                {
                    "t": 0.0,
                    "text": "Hello, world",
                    "words": [
                        {"t": 0.0, "end": 0.3, "text": "Hello"},
                        {"t": 0.3, "end": 0.32, "text": ","},
                        {"t": 0.4, "end": 0.7, "text": "world"},
                    ],
                },
                {
                    "t": 1.6,
                    "text": "again!",
                    "words": [
                        {"t": 1.6, "end": 1.9, "text": "again"},
                        {"t": 1.9, "end": 1.91, "text": "!"},
                    ],
                },
            ],
        )

    def test_keeps_closing_quote_with_quoted_phrase(self) -> None:
        lines = _group_asr_words_into_lines(
            [
                word('"', 0.0, 0.01),
                word("Hello", 0.02, 0.4),
                word(".", 0.4, 0.42),
                word('"', 0.42, 0.43),
                word("Again.", 0.8, 1.2),
            ]
        )

        self.assertEqual(
            lines,
            [
                {
                    "t": 0.0,
                    "text": '"Hello."',
                    "words": [
                        {"t": 0.0, "end": 0.01, "text": '"'},
                        {"t": 0.02, "end": 0.4, "text": "Hello"},
                        {"t": 0.4, "end": 0.42, "text": "."},
                        {"t": 0.42, "end": 0.43, "text": '"'},
                    ],
                },
                {
                    "t": 0.8,
                    "text": "Again.",
                    "words": [{"t": 0.8, "end": 1.2, "text": "Again."}],
                },
            ],
        )

    def test_limits_line_word_count_without_interpolating_time(self) -> None:
        words = [word(f"w{i}", i * 0.3, i * 0.3 + 0.2) for i in range(12)]

        lines = _group_asr_words_into_lines(words)

        self.assertEqual(lines[0]["t"], 0.0)
        self.assertEqual(lines[1]["t"], 3.0)
        self.assertEqual(len(lines[0]["text"].split()), 10)
        self.assertEqual(len(lines[1]["text"].split()), 2)

    def test_limits_line_length_and_duration_at_real_word_boundaries(self) -> None:
        long_words = [
            word("abcdefghij", index * 0.3, index * 0.3 + 0.2) for index in range(6)
        ]
        duration_words = [
            word(f"w{index}", index * 0.9, index * 0.9 + 0.8) for index in range(7)
        ]

        length_lines = _group_asr_words_into_lines(long_words)
        duration_lines = _group_asr_words_into_lines(duration_words)

        self.assertEqual([line["t"] for line in length_lines], [0.0, 1.5])
        self.assertLessEqual(len(length_lines[0]["text"]), 56)
        self.assertEqual([line["t"] for line in duration_lines], [0.0, 5.4])

    def test_uses_capitalization_plus_real_pause_as_missing_sentence_boundary(
        self,
    ) -> None:
        lines = _group_asr_words_into_lines(
            [
                word("ziemlich", 53.0, 53.44),
                word("satt", 53.44, 53.78),
                word("heute", 53.78, 53.80),
                word("Meine", 53.84, 54.04),
                word("Kinder", 54.04, 54.38),
                word("gehen", 54.38, 54.76),
                word("mir", 54.76, 54.92),
                word("auf", 54.92, 55.16),
                word("den", 55.16, 55.36),
                word("Sack", 55.36, 55.62),
                word("Geh", 55.66, 55.78),
                word("alleine", 55.78, 56.02),
            ]
        )

        self.assertEqual(
            [(line["t"], line["text"]) for line in lines],
            [
                (53.0, "ziemlich satt heute"),
                (53.84, "Meine Kinder gehen mir auf den Sack"),
                (55.66, "Geh alleine"),
            ],
        )
        self.assertEqual(len(lines[0]["words"]), 3)
        self.assertEqual(len(lines[1]["words"]), 7)
        self.assertEqual(len(lines[2]["words"]), 2)

    def test_does_not_split_continuous_capitalized_german_nouns(self) -> None:
        lines = _group_asr_words_into_lines(
            [
                word("mit", 56.02, 56.22),
                word("dem", 56.22, 56.36),
                word("Lego", 56.36, 56.60),
                word("spielen", 56.60, 57.16),
            ]
        )

        self.assertEqual(
            lines,
            [
                {
                    "t": 56.02,
                    "text": "mit dem Lego spielen",
                    "words": [
                        {"t": 56.02, "end": 56.22, "text": "mit"},
                        {"t": 56.22, "end": 56.36, "text": "dem"},
                        {"t": 56.36, "end": 56.6, "text": "Lego"},
                        {"t": 56.6, "end": 57.16, "text": "spielen"},
                    ],
                }
            ],
        )

    def test_recognizes_every_legacy_source_including_v4(self):
        for version in (
            "groq",
            "groq-word-v1",
            "groq-word-v2",
            "groq-word-v3",
            "groq-word-v4",
            "karaoke-groq-vocal",
        ):
            self.assertTrue(_outdated(version))
        for version in (
            ASR_SOURCE,
            "lrclib",
            "karaoke-ref-groq",
            "karaoke-ref-aligned",
        ):
            self.assertFalse(_outdated(version))

    def test_only_confirmed_instrumentals_are_cached_without_text(self) -> None:
        self.assertTrue(_should_persist_lyrics({"lines": [], "instrumental": True}))
        self.assertFalse(_should_persist_lyrics({"lines": [], "source": ASR_SOURCE}))
        self.assertFalse(_should_persist_lyrics({"lines": [{"t": 1, "text": " "}]}))
        self.assertFalse(_should_persist_lyrics({"lines": None, "source": None}))
