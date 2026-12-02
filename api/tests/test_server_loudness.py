"""Client-sent loudness is never stored: the server refills it from its own data.

Clients can hold Track copies from before the Deezer GAIN fix (offline
playlists, restored queues, persisted caches) where ``loudness_gain_db`` is
the raw Deezer loudness. After the one-shot migration such a value must not
get back into likes, playlists, party queues or the Connect queue.
"""
from __future__ import annotations

import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db.models import Like, StoredTrack, User, UserPlaybackState
from app.db.session import Base
from app.schemas.track import Track
from app.services import connect_hub, likes_dedup, storage
from app.services import deezer_client as dc
from app.services.loudness import drop_untrusted_loudness, has_trusted_loudness, with_server_loudness

STALE = {"loudness_gain_db": -13.5, "loudness_lufs": None, "loudness_peak": 0.5}


class _DbTestCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        engine = create_engine(f"sqlite:///{self.tmp / 'loudness.db'}")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.Session = sessionmaker(bind=engine, autoflush=False, autocommit=False)
        self.db = self.Session()
        self.addCleanup(self.db.close)
        self.addCleanup(dc._track_detail_meta_flights.cache.clear)

    def stored(self, deezer_id: str, gain, lufs, peak=None) -> None:
        self.db.add(StoredTrack(
            deezer_id=deezer_id, file_path=f"/tmp/{deezer_id}.mp3", title="T", artist="A",
            loudness_gain_db=gain, loudness_lufs=lufs, loudness_peak=peak,
        ))
        self.db.commit()


class WithServerLoudnessTests(_DbTestCase):
    def test_stored_track_values_replace_the_client_values(self):
        self.stored("1", -0.5, -13.5, 0.9)
        track = with_server_loudness(self.db, Track(id="1", title="T", artist="A", **STALE))
        self.assertEqual(
            (track.loudness_gain_db, track.loudness_lufs, track.loudness_peak), (-0.5, -13.5, 0.9)
        )

    def test_detail_cache_is_used_when_no_stored_row_has_a_gain(self):
        self.stored("2", None, None)
        dc._track_detail_meta_flights.put("2", {"loudness_gain_db": -7.3, "loudness_lufs": -6.7})
        track = with_server_loudness(self.db, Track(id="2", title="T", artist="A", **STALE))
        self.assertEqual((track.loudness_gain_db, track.loudness_lufs), (-7.3, -6.7))
        self.assertIsNone(track.loudness_peak)

    def test_unknown_track_loses_the_client_values(self):
        track = with_server_loudness(self.db, Track(id="3", title="T", artist="A", **STALE))
        self.assertEqual(
            (track.loudness_gain_db, track.loudness_lufs, track.loudness_peak), (None, None, None)
        )

    def test_trusted_server_values_are_kept_without_a_lookup(self):
        # What this server sends since the fix (e.g. Track mix / Auto-DJ):
        # gain = -14 - LUFS. Kept even though no stored row exists.
        track = Track(id="5", title="T", artist="A", loudness_gain_db=-5.0, loudness_lufs=-9.0)
        with patch.object(self.db, "get", side_effect=AssertionError("no lookup")):
            kept = with_server_loudness(self.db, track)
        self.assertIs(kept, track)

    def test_gain_that_does_not_match_its_lufs_is_replaced(self):
        self.stored("6", -5.0, -9.0)
        track = Track(id="6", title="T", artist="A", loudness_gain_db=-8.5, loudness_lufs=-9.0)
        self.assertEqual(with_server_loudness(self.db, track).loudness_gain_db, -5.0)

    def test_explicit_track_id_wins_over_the_body_id(self):
        self.stored("4", -2.0, -12.0)
        track = with_server_loudness(self.db, Track(id="", title="T", artist="A", **STALE), track_id="4")
        self.assertEqual(track.loudness_gain_db, -2.0)


class TrustRuleTests(unittest.TestCase):
    def test_trust_needs_both_fields_and_the_current_rule(self):
        cases = [
            ({"loudness_gain_db": -5.0, "loudness_lufs": -9.0}, True),
            ({"loudness_gain_db": -5.03, "loudness_lufs": -9.0}, True),
            ({"loudness_gain_db": -13.5}, False),
            ({"loudness_lufs": -9.0}, False),
            ({"loudness_gain_db": -8.5, "loudness_lufs": -9.0}, False),
            ({}, False),
        ]
        for fields, trusted in cases:
            with self.subTest(fields=fields):
                self.assertIs(has_trusted_loudness(Track(id="1", title="T", artist="A", **fields)), trusted)

    def test_drop_untrusted_clears_all_three_fields(self):
        track = drop_untrusted_loudness(Track(id="1", title="T", artist="A", **STALE))
        self.assertEqual((track.loudness_gain_db, track.loudness_lufs, track.loudness_peak), (None, None, None))


class LikeWriteTests(_DbTestCase):
    def setUp(self):
        super().setUp()
        self.user = User(email="u@test.local", password_hash="x", is_approved=True)
        self.db.add(self.user)
        self.db.commit()
        for name, value in (("track_isrc", ""), ("_full_public_artist_refs", [])):
            patcher = patch.object(dc, name, return_value=value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def _like(self, track: Track) -> Like:
        return likes_dedup.upsert_deduped_like(
            self.db, self.user.id, track.id, track,
            resolve_isrc=lambda _id: "", resolve_record_type=lambda _id: "album",
            resolve_track=lambda _id: {},
        )

    def test_new_like_stores_the_server_gain_not_the_client_gain(self):
        self.stored("10", -0.5, -13.5)
        like = self._like(Track(id="10", title="T", artist="A", **STALE))
        self.assertEqual(like.loudness_gain_db, -0.5)

    def test_re_like_with_a_stale_copy_keeps_the_migrated_gain(self):
        self.db.add(Like(user_id=self.user.id, deezer_id="11", isrc="", title="T", artist="A",
                         loudness_gain_db=-0.5))
        self.db.commit()
        like = self._like(Track(id="11", title="T", artist="A", **STALE))
        self.assertEqual(like.loudness_gain_db, -0.5)


class ConnectQueueTests(_DbTestCase):
    def test_restored_queue_gets_server_loudness(self):
        self.stored("20", -0.5, -13.5)
        user = User(email="c@test.local", password_hash="x", is_approved=True)
        self.db.add(user)
        self.db.flush()
        queue = [
            {"id": "20", "title": "Quiet", "artist": "A", **STALE},
            {"id": "21", "title": "Unknown", "artist": "B", **STALE},
        ]
        self.db.add(UserPlaybackState(user_id=user.id, queue_json=json.dumps(queue), current_index=0))
        self.db.commit()

        state = connect_hub._load_persisted_playback_state(user.id, session_factory=self.Session)

        self.assertEqual([t.loudness_gain_db for t in state.queue], [-0.5, None])
        self.assertEqual([t.loudness_lufs for t in state.queue], [-13.5, None])


    def test_live_playback_input_never_relays_untrusted_loudness(self):
        from app.schemas.connect import ConnectPlaybackInput, ConnectPlaybackState

        incoming = ConnectPlaybackInput.model_validate({
            "queue": [
                {"id": "1", "title": "Stale", "artist": "A", **STALE},
                {"id": "2", "title": "Fresh", "artist": "B", "loudness_gain_db": -5.0, "loudness_lufs": -9.0},
            ],
            "current_index": 0,
        })
        device = connect_hub.DeviceConnection.__new__(connect_hub.DeviceConnection)
        device.volume, device.muted = 0.5, False
        state = connect_hub._apply_playback_input(
            ConnectPlaybackState(), incoming, device, "2026-12-02T00:00:00Z",
        )
        self.assertEqual([t.loudness_gain_db for t in state.queue], [None, -5.0])


class SidecarRebuildTests(unittest.TestCase):
    def _row(self, meta: dict) -> StoredTrack:
        with patch.object(storage, "existing_audio_path", return_value=__file__), \
                patch.object(storage, "get_meta", return_value=meta):
            return storage._row_from_disk("30", datetime.now(timezone.utc))

    def test_measured_lufs_decides_the_gain_even_next_to_a_raw_gain(self):
        row = self._row({"loudness_lufs": -9.0, "loudness_gain_db": -8.5})
        self.assertEqual((row.loudness_lufs, row.loudness_gain_db), (-9.0, -5.0))

    def test_legacy_gain_without_lufs_is_read_as_deezer_loudness(self):
        row = self._row({"loudness_gain_db": -13.5})
        self.assertEqual((row.loudness_lufs, row.loudness_gain_db), (-13.5, -0.5))

    def test_no_loudness_stays_empty(self):
        row = self._row({})
        self.assertEqual((row.loudness_lufs, row.loudness_gain_db), (None, None))


if __name__ == "__main__":
    unittest.main()
