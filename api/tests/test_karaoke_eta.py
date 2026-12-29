"""Karaoke progress must not extrapolate model startup across the whole track."""

from __future__ import annotations

import unittest

from app.services.karaoke.eta import KaraokeEta


class KaraokeEtaTests(unittest.TestCase):
    @staticmethod
    def report(eta, done, now, total=19):
        return eta.window(done, total, now, window_s=16.99, overlap=1.5)

    def test_wait_for_one_steady_interval(self):
        eta = KaraokeEta(210, False)
        self.assertIsNone(self.report(eta, 0, 0))
        self.assertIsNone(self.report(eta, 1, 4.5))
        self.assertAlmostEqual(self.report(eta, 2, 5.8), 17 * 1.3 + 210 * 0.073)
        self.assertAlmostEqual(self.report(eta, 3, 7.0), 16 * 1.25 + 210 * 0.073)
        self.assertIsNone(self.report(eta, 19, 28.0))

    def test_one_time_load_and_gate_delay_are_not_repeated(self):
        for start in (1.3, 4.5, 65.0):
            with self.subTest(start=start):
                eta = KaraokeEta(210, True)
                self.report(eta, 1, start)
                self.assertAlmostEqual(self.report(eta, 2, start + 1.25), 17 * 1.25 + 210 * 0.093)

    def test_radeon_estimate_only_discounts_free_recognition(self):
        fast = KaraokeEta(200, False, accelerated_asr=True)
        reference = KaraokeEta(200, True, accelerated_asr=True)
        self.assertAlmostEqual(fast.transcribing(1), 200 * 0.049 - 1)
        self.assertAlmostEqual(reference.transcribing(1), 200 * 0.093 - 1)
        self.assertEqual(fast.transcribing(4, complete=True), reference.pitch_s)

    def test_short_tracks_do_not_guess_a_rate(self):
        for total in (1, 2):
            eta = KaraokeEta(None, True)
            for i in range(total + 1):
                self.assertIsNone(self.report(eta, i, 1.5 * i, total))

    def test_window_count_before_exact_duration_is_available(self):
        estimate = KaraokeEta(None, False)
        self.report(estimate, 1, 4)
        self.assertAlmostEqual(self.report(estimate, 2, 5), 17 + 13 * 16.99 * 0.073)
        with self.assertRaisesRegex(ValueError, "duration"):
            estimate.transcribing(0)
        estimate.duration_s = 210.0
        self.assertAlmostEqual(estimate.transcribing(0), 210 * 0.073)

    def test_unknown_transcription_delay_and_remaining_stages(self):
        eta = KaraokeEta(200.0, True)
        self.assertAlmostEqual(eta.transcribing(3.0), 15.6)
        self.assertIsNone(eta.transcribing(14.0))
        self.assertAlmostEqual(eta.transcribing(14.0, complete=True), 6.6)
        self.assertAlmostEqual(eta.pitch_s, 6.6)
        self.assertAlmostEqual(eta.encoding_s, 6.0)
