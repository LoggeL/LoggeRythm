import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from app.routers.lyrics import (
    _cached_lyrics_need_word_refresh,
    _should_persist_lyrics,
)
from app.services import groq
from app.services.groq import GroqTranscriptionError, _word_lines


def word(text: str, start: float, end: float) -> dict:
    return {"word": text, "start": start, "end": end}


class WordLineTests(unittest.TestCase):
    def test_uses_punctuation_and_real_first_word_timestamps(self) -> None:
        lines = _word_lines(
            {
                "words": [
                    word("Wir", 0.17, 0.4),
                    word("tanzen,", 0.45, 0.9),
                    word("bis", 0.95, 1.1),
                    word("morgen.", 1.2, 1.7),
                    word("Nochmal!", 2.0, 2.5),
                ]
            }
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
        lines = _word_lines(
            {
                "words": [
                    word("Hello", 0.0, 0.3),
                    word(",", 0.3, 0.32),
                    word("world", 0.4, 0.7),
                    word("again", 1.6, 1.9),
                    word("!", 1.9, 1.91),
                ]
            }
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
        lines = _word_lines(
            {
                "words": [
                    word('"', 0.0, 0.01),
                    word("Hello", 0.02, 0.4),
                    word(".", 0.4, 0.42),
                    word('"', 0.42, 0.43),
                    word("Again.", 0.8, 1.2),
                ]
            }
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

        lines = _word_lines({"words": words})

        self.assertEqual(lines[0]["t"], 0.0)
        self.assertEqual(lines[1]["t"], 3.0)
        self.assertEqual(len(lines[0]["text"].split()), 10)
        self.assertEqual(len(lines[1]["text"].split()), 2)

    def test_limits_line_length_and_duration_at_real_word_boundaries(self) -> None:
        long_words = [
            word("abcdefghij", index * 0.3, index * 0.3 + 0.2)
            for index in range(6)
        ]
        duration_words = [
            word(f"w{index}", index * 0.9, index * 0.9 + 0.8)
            for index in range(7)
        ]

        length_lines = _word_lines({"words": long_words})
        duration_lines = _word_lines({"words": duration_words})

        self.assertEqual([line["t"] for line in length_lines], [0.0, 1.5])
        self.assertLessEqual(len(length_lines[0]["text"]), 56)
        self.assertEqual([line["t"] for line in duration_lines], [0.0, 5.4])

    def test_blank_tokens_are_not_sung_and_do_not_shift_real_word_times(self) -> None:
        with self.assertLogs("app.services.groq", "WARNING") as logs:
            lines = _word_lines({"words": [
                word("Hello", 0.1, 0.4), word(" \n", 0.4, 0.6),
                word("there", 0.8, 1.0), word("", 1.0, 1.1),
            ]}, deezer_id="42")
        self.assertEqual(lines, [{"t": 0.1, "text": "Hello there", "words": [
            {"t": 0.1, "end": 0.4, "text": "Hello"},
            {"t": 0.8, "end": 1.0, "text": "there"},
        ]}])
        self.assertEqual(len(logs.output), 1)
        self.assertIn("deezer_id=42", logs.output[0])
        self.assertIn("blank_tokens=2 retained_words=2", logs.output[0])
        self.assertNotIn("Hello", logs.output[0])

    def test_empty_words_cannot_establish_an_instrumental_track(self) -> None:
        for words in ([], [word("  ", 1, 2)]):
            with self.subTest(words=words), self.assertRaises(groq.GroqEmptyTranscription):
                _word_lines({"words": words})

    def test_uses_capitalization_plus_real_pause_as_missing_sentence_boundary(self) -> None:
        lines = _word_lines(
            {
                "words": [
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
            }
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
        lines = _word_lines(
            {
                "words": [
                    word("mit", 56.02, 56.22),
                    word("dem", 56.22, 56.36),
                    word("Lego", 56.36, 56.60),
                    word("spielen", 56.60, 57.16),
                ]
            }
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

    def test_sorts_valid_out_of_order_words_from_overlapping_vocals(self) -> None:
        lines = _word_lines(
            {
                "words": [
                    word("later", 2.0, 2.2),
                    word("earlier", 1.0, 1.2),
                ]
            }
        )

        self.assertEqual(
            lines,
            [
                {
                    "t": 1.0,
                    "text": "earlier",
                    "words": [{"t": 1.0, "end": 1.2, "text": "earlier"}],
                },
                {
                    "t": 2.0,
                    "text": "later",
                    "words": [{"t": 2.0, "end": 2.2, "text": "later"}],
                },
            ],
        )

    def test_rejects_missing_or_invalid_word_timestamps(self) -> None:
        cases = [
            ({}, "missing word timestamps"),
            ({"words": [{"word": None}]}, "no string text"),
            ({"words": [word("bad", float("nan"), 1.0)]}, "invalid start"),
            ({"words": [word("backwards", 2.0, 1.0)]}, "ends before"),
        ]
        for payload, message in cases:
            with self.subTest(message=message):
                with self.assertRaisesRegex(GroqTranscriptionError, message):
                    _word_lines(payload)


class TranscriptionRequestTests(unittest.TestCase):
    @patch("app.services.groq.requests.post")
    def test_requests_verbose_word_timestamps(self, post: Mock) -> None:
        response = Mock()
        response.json.return_value = {
            "words": [word("Lyrics.", 0.12, 0.8)],
        }
        post.return_value = response

        fd, audio_path = tempfile.mkstemp(suffix=".mp3")
        with os.fdopen(fd, "wb") as audio:
            audio.write(b"audio")
        self.addCleanup(os.remove, audio_path)

        with patch.object(groq, "GROQ_API_KEY", "unit-test-key"):
            lines = groq.transcribe_file(audio_path)

        self.assertEqual(
            lines,
            [
                {
                    "t": 0.12,
                    "text": "Lyrics.",
                    "words": [{"t": 0.12, "end": 0.8, "text": "Lyrics."}],
                }
            ],
        )
        request = post.call_args.kwargs
        self.assertEqual(request["data"]["model"], "whisper-large-v3")
        self.assertEqual(request["data"]["response_format"], "verbose_json")
        self.assertEqual(request["data"]["timestamp_granularities[]"], "word")
        self.assertEqual(request["data"]["temperature"], "0")


class CacheVersionTests(unittest.TestCase):
    def test_refreshes_only_legacy_groq_cache_when_configured(self) -> None:
        legacy = SimpleNamespace(ai_generated=True, source="groq")
        older = [
            SimpleNamespace(ai_generated=True, source=source)
            for source in ("groq-word-v1", "groq-word-v2", "groq-word-v3")
        ]
        current = SimpleNamespace(ai_generated=True, source=groq.LYRICS_SOURCE)
        lrclib = SimpleNamespace(ai_generated=False, source="lrclib")

        with patch("app.routers.lyrics.groq.configured", return_value=True):
            self.assertTrue(_cached_lyrics_need_word_refresh(legacy))
            for row in older:
                self.assertTrue(_cached_lyrics_need_word_refresh(row), row.source)
            self.assertFalse(_cached_lyrics_need_word_refresh(current))
            self.assertFalse(_cached_lyrics_need_word_refresh(lrclib))
        with patch("app.routers.lyrics.groq.configured", return_value=False):
            self.assertFalse(_cached_lyrics_need_word_refresh(legacy))

    def test_only_confirmed_instrumentals_are_cached_without_text(self) -> None:
        self.assertTrue(_should_persist_lyrics({"lines": [], "instrumental": True}))
        self.assertFalse(_should_persist_lyrics({"lines": [], "source": groq.LYRICS_SOURCE}))
        self.assertFalse(_should_persist_lyrics({"lines": [{"t": 1, "text": " "}]}))
        self.assertFalse(_should_persist_lyrics({"lines": None, "source": None}))
