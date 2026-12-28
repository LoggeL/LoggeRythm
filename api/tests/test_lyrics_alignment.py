from __future__ import annotations

import unittest

from app.services.lyrics_alignment import (
    _Heard,
    _match,
    _similarity,
    _Written,
    align_words,
)


def heard(*words: tuple[str, float, float]) -> list[dict]:
    return [{"words": [{"text": text, "t": t, "end": end} for text, t, end in words]}]


def words(line: dict) -> list[tuple[str, float, float]]:
    return [(word["text"], word["t"], word["end"]) for word in line["words"]]


class AlignWordsTests(unittest.TestCase):
    def test_words_keep_the_provider_spelling_and_take_the_heard_times(self) -> None:
        lines = [{"t": 10.0, "text": "Über den Wolken, cryin'"}]
        result, alignment = align_words(lines, heard(
            ("uber", 9.8, 10.2), ("den", 10.2, 10.4),
            ("Wolken", 10.5, 11.0), ("crying", 11.2, 11.9),
        ))
        self.assertEqual(words(result[0]), [
            ("Über", 9.8, 10.2), ("den", 10.2, 10.4),
            ("Wolken,", 10.5, 11.0), ("cryin'", 11.2, 11.9),
        ])
        self.assertEqual((result[0]["t"], result[0]["text"]), (10.0, lines[0]["text"]))
        self.assertEqual(alignment, {"aligned_lines": 1, "text_lines": 1})
        self.assertNotIn("words", lines[0])

    def test_unheard_words_fill_the_gaps_between_heard_ones(self) -> None:
        result, _ = align_words(
            [{"t": 1.0, "text": "one two three four five six"},
             {"t": 9.0, "text": ""}],
            heard(("two", 2.0, 2.3), ("three", 2.3, 2.8), ("five", 4.0, 4.4)),
        )
        timed = words(result[0])
        starts = [start for _, start, _ in timed]
        self.assertEqual(starts, sorted(starts))
        self.assertGreaterEqual(timed[0][1], 1.0)
        self.assertEqual(timed[0][2], 2.0)
        self.assertEqual(timed[3], ("four", 2.8, 4.0))
        self.assertEqual(timed[5][1], 4.4)
        self.assertGreater(timed[5][2], 4.4)
        self.assertLessEqual(timed[5][2], 9.0)

    def test_touching_anchors_give_in_between_words_visible_time(self) -> None:
        line = {"t": 1.0, "text": "first a b last"}
        result, _ = align_words(
            [line], heard(("first", 1.0, 1.48), ("last", 1.48, 1.7))
        )
        self.assertEqual(words(result[0]), [
            ("first", 1.0, 1.36), ("a", 1.36, 1.42),
            ("b", 1.42, 1.48), ("last", 1.48, 1.7),
        ])

    def test_missing_first_and_last_word_fit_at_start_and_late_line_end(self) -> None:
        lines = [{"t": 0.0, "text": "a test"}, {"t": 1.0, "text": "two more"},
                 {"t": 1.3, "text": ""}]
        result, _ = align_words(lines, heard(("test", 0.0, 0.4), ("two", 1.1, 1.34)))
        self.assertEqual(words(result[0]), [("a", 0.0, 0.06), ("test", 0.06, 0.4)])
        self.assertEqual(words(result[1]), [("two", 1.1, 1.28), ("more", 1.28, 1.34)])
        self.assertEqual([r["t"] for r in result], [0.0, 1.0, 1.3])

    def test_physically_impossible_interpolation_is_only_line_timed(self) -> None:
        line = {"t": 0.0, "text": "a test"}
        result, stats = align_words([line], heard(("test", 0.0, 0.01)))
        self.assertEqual(result, [line])
        self.assertEqual(stats, {"aligned_lines": 0, "text_lines": 1})

    def test_a_barely_heard_line_stays_line_timed(self) -> None:
        result, alignment = align_words(
            [{"t": 1.0, "text": "completely different screamed words"},
             {"t": 5.0, "text": "this one is heard"},
             {"t": 8.0, "text": ""}],
            heard(("words", 3.0, 3.4), ("this", 5.0, 5.2), ("one", 5.2, 5.4),
                  ("is", 5.4, 5.5), ("heard", 5.5, 6.0)),
        )
        self.assertNotIn("words", result[0])
        self.assertIn("words", result[1])
        self.assertEqual(result[2], {"t": 8.0, "text": ""})
        self.assertEqual(alignment, {"aligned_lines": 1, "text_lines": 2})

    def test_repeated_lines_take_their_own_occurrence(self) -> None:
        lines = [{"t": t, "text": "never let go"} for t in (10.0, 13.0, 16.0)]
        sung = [(word, t + i * 0.4, t + i * 0.4 + 0.3)
                for t in (10.0, 13.0, 16.0)
                for i, word in enumerate(("never", "let", "go"))]
        result, alignment = align_words(lines, heard(*sung))
        self.assertEqual([line["words"][0]["t"] for line in result], [10.0, 13.0, 16.0])
        self.assertEqual(alignment["aligned_lines"], 3)

    def test_the_same_words_far_from_their_line_do_not_count(self) -> None:
        result, alignment = align_words(
            [{"t": 100.0, "text": "never let go"}, {"t": 104.0, "text": ""}],
            heard(("never", 10.0, 10.3), ("let", 10.4, 10.6), ("go", 10.7, 11.0)),
        )
        self.assertNotIn("words", result[0])
        self.assertEqual(alignment, {"aligned_lines": 0, "text_lines": 1})

    def test_fuzzy_bounds_include_exact_threshold_and_preserve_repeat_counts(self) -> None:
        self.assertEqual(_similarity("abc", "abc"), 1)
        self.assertEqual(_similarity("abc", "abcd"), 0)
        self.assertEqual(_similarity("abcq", "abcd"), 0.7)
        self.assertEqual(_similarity("abcd", "abcq"), 0.7)
        self.assertEqual(_similarity("aaaabb", "aaabbb"), 0.7)
        self.assertEqual(_similarity("aaaazz", "aabbzz"), 0)
        self.assertEqual(_similarity("abcde", "abcdefghi"), 0)

    def test_windowed_match_keeps_the_first_equal_match_and_carries_across_long_gaps(self) -> None:
        words = [
            _Written(0, 0, "a", 0.0, 2.0),
            _Written(1, 0, "x", 20.0, 21.0),
            _Written(2, 0, "b", 50.0, 60.0),
            _Written(3, 0, "c", 70.0, 80.0),
        ]
        heard_words = [
            _Heard("a", 0.1, 0.2),
            _Heard("a", 0.5, 0.6),
            _Heard("c", 27.0, 27.5),
            _Heard("b", 45.0, 45.2),  # exactly at the lower slack bound
            _Heard("c", 85.0, 85.5),  # exactly at the upper slack bound
            _Heard("a", 99.0, 99.5),
        ]
        self.assertEqual(_match(words, heard_words), {0: heard_words[0], 2: heard_words[3], 3: heard_words[4]})
        self.assertEqual(_match(words, []), {})

    def test_traceback_skips_earlier_duplicate_if_it_would_cost_a_later_match(self) -> None:
        words = [_Written(i, 0, text, 1, 8) for i, text in enumerate(["first", "second", "first"])]
        heard_words = [_Heard("second", 1.5, 1.9), _Heard("first", 2.1, 2.5)]
        self.assertEqual(_match(words, heard_words), {1: heard_words[0], 2: heard_words[1]})

    def test_a_transcription_without_vocals_times_nothing(self) -> None:
        result, alignment = align_words([{"t": 1.0, "text": "hello"}], [])
        self.assertEqual(result, [{"t": 1.0, "text": "hello"}])
        self.assertEqual(alignment, {"aligned_lines": 0, "text_lines": 1})

    def test_a_transcription_line_without_words_is_an_error(self) -> None:
        with self.assertRaisesRegex(ValueError, "no word timings"):
            align_words([{"t": 1.0, "text": "hello"}], [{"t": 1.0, "text": "hello"}])


if __name__ == "__main__":
    unittest.main()
