import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from sqlalchemy.orm import sessionmaker

from datetime import datetime, timezone

from support import file_engine
from app import main
from app.db.models import (
    DataMigration,
    Like,
    PartySession,
    PartyTrack,
    Playlist,
    PlaylistTrack,
    StoredTrack,
    User,
)
from app.routers import likes as likes_router
from app.routers import playlists as playlists_router
from app.schemas.track import Track
from app.services import deezer_client as dc
from app.services import storage
from app.services.deezer_client import (
    normalize_public_track,
    normalize_public_tracks,
)


class TrackLoudnessMetadataTests(unittest.TestCase):
    def test_track_schema_exposes_optional_loudness_and_extra_metadata(self):
        track = Track(
            id="1",
            loudness_gain_db=-5.5,
            loudness_lufs=-8.5,
            loudness_peak=0.97,
            bpm=128.0,
            explicit=True,
        )

        self.assertEqual(track.loudness_gain_db, -5.5)
        self.assertEqual(track.loudness_lufs, -8.5)
        self.assertEqual(track.loudness_peak, 0.97)
        self.assertEqual(track.bpm, 128.0)
        self.assertIs(track.explicit, True)

        # Sentinel JSON "null" strings normalize to None
        cleaned = Track(id="2", loudness_gain_db="null", bpm="null")
        self.assertIsNone(cleaned.loudness_gain_db)
        self.assertIsNone(cleaned.bpm)

    def test_deezer_normalizers_preserve_lowercase_and_uppercase_gain_bpm_explicit(self):
        normalized = normalize_public_track(
            {
                "id": "1",
                "title": "Loud Song",
                "artist": {"id": "2", "name": "Artist"},
                "album": {"id": "3", "title": "Album"},
                "duration": 180,
                "GAIN": "-7.25",
                "REPLAYGAIN_TRACK_PEAK": "0.91",
            }
        )
        # Deezer GAIN is integrated loudness: -7.25 LUFS needs -6.75 dB to reach -14.
        self.assertEqual(normalized["loudness_gain_db"], -6.75)
        self.assertEqual(normalized["loudness_lufs"], -7.25)
        self.assertEqual(normalized["loudness_peak"], 0.91)

        # Public Deezer /track/{id} JSON uses lowercase "gain", "bpm", "explicit_lyrics", "release_date"
        public_detail = normalize_public_track(
            {
                "id": "10",
                "title": "Detail Song",
                "artist": {"id": "2", "name": "Artist"},
                "album": {"id": "3", "title": "Album"},
                "duration": 210,
                "gain": -9.4,
                "bpm": 124.5,
                "explicit_lyrics": True,
                "release_date": "2025-05-01",
            }
        )
        self.assertEqual(public_detail["loudness_gain_db"], -4.6)
        self.assertEqual(public_detail["loudness_lufs"], -9.4)
        self.assertEqual(public_detail["bpm"], 124.5)
        self.assertIs(public_detail["explicit"], True)
        self.assertEqual(public_detail["release_date"], "2025-05-01")

        bare = normalize_public_track(
            {
                "id": "2",
                "title": "No Metadata",
                "artist": {"id": "2", "name": "Artist"},
                "album": {"id": "3", "title": "Album"},
                "duration": 180,
            }
        )
        self.assertIsNone(bare["loudness_gain_db"])
        self.assertIsNone(bare["loudness_lufs"])
        self.assertIsNone(bare["loudness_peak"])
        self.assertIsNone(bare["bpm"])
        self.assertIsNone(bare["explicit"])

    def test_normalize_public_tracks_merges_cached_track_detail_gain_bpm_explicit(self):
        # Search results omit `gain` and `bpm`, but _full_public_artist_refs fetches
        # /track/{id} for contributor credits — confirm gain/bpm/explicit ride along!
        def fake_public_get(path: str):
            if path == "/track/777":
                return {
                    "id": 777,
                    "title": "Search Hit",
                    "artist": {"id": 5, "name": "Main"},
                    "contributors": [
                        {"id": 5, "name": "Main", "role": "Main"},
                        {"id": 6, "name": "Feat", "role": "Featured"},
                    ],
                    "gain": -8.1,
                    "bpm": 118.0,
                    "explicit_lyrics": True,
                }
            raise AssertionError(f"Unexpected path {path}")

        with (
            patch.object(
                dc,
                "_track_artists_flights",
                dc.SingleFlightTtlCache(ttl_seconds=60, max_entries=16, max_inflight=4),
            ),
            patch.object(
                dc,
                "_track_detail_meta_flights",
                dc.SingleFlightTtlCache(ttl_seconds=60, max_entries=16, max_inflight=4),
            ),
            patch.object(dc, "_public_get", side_effect=fake_public_get),
        ):
            tracks = normalize_public_tracks(
                [
                    {
                        "id": 777,
                        "title": "Search Hit",
                        "artist": {"id": 5, "name": "Main"},
                        "album": {"id": 9, "title": "LP"},
                        "duration": 200,
                    }
                ]
            )
        self.assertEqual(len(tracks), 1)
        self.assertEqual(tracks[0]["loudness_gain_db"], -5.9)
        self.assertEqual(tracks[0]["loudness_lufs"], -8.1)
        self.assertEqual(tracks[0]["bpm"], 118.0)
        self.assertIs(tracks[0]["explicit"], True)
        self.assertEqual([a["name"] for a in tracks[0]["artists"]], ["Main", "Feat"])

    def test_deezer_gain_is_loudness_so_louder_masters_get_more_attenuation(self):
        # Real Deezer values (2026-11-30): QUARZ ROT GOLD is a loud master,
        # Papierfliegerfrau a quiet one. Treating GAIN as a gain inverted this.
        loud = normalize_public_track({"id": "4152817342", "title": "QUARZ ROT GOLD", "gain": -6.7})
        quiet = normalize_public_track({"id": "1937219827", "title": "Papierfliegerfrau", "gain": -13.5})

        self.assertEqual(loud["loudness_lufs"], -6.7)
        self.assertEqual(loud["loudness_gain_db"], -7.3)
        self.assertEqual(quiet["loudness_lufs"], -13.5)
        self.assertEqual(quiet["loudness_gain_db"], -0.5)
        self.assertLess(loud["loudness_gain_db"], quiet["loudness_gain_db"])

    def test_real_replaygain_still_wins_over_deezer_loudness_for_the_gain(self):
        track = normalize_public_track(
            {"id": "5", "title": "Tagged", "GAIN": "-9.0", "REPLAYGAIN_TRACK_GAIN": "-3.5"}
        )
        self.assertEqual(track["loudness_gain_db"], -3.5)
        self.assertEqual(track["loudness_lufs"], -9.0)

    def test_legacy_sidecar_gain_is_read_as_deezer_loudness(self):
        with tempfile.TemporaryDirectory() as tmp:
            audio = Path(tmp) / "42.mp3"
            audio.write_bytes(b"ID3" + b"\0" * 64)
            when = datetime(2026, 11, 30, tzinfo=timezone.utc)
            with (
                patch.object(storage, "existing_audio_path", return_value=str(audio)),
                patch.object(storage, "media_type_for_path", return_value="audio/mpeg"),
            ):
                with patch.object(storage, "get_meta", return_value={"loudness_gain_db": -6.7}):
                    legacy = storage._row_from_disk("42", when)
                with patch.object(
                    storage,
                    "get_meta",
                    return_value={"loudness_gain_db": -2.0, "loudness_lufs": -12.0},
                ):
                    current = storage._row_from_disk("42", when)

        self.assertEqual(legacy.loudness_lufs, -6.7)
        self.assertEqual(legacy.loudness_gain_db, -7.3)
        self.assertEqual(current.loudness_lufs, -12.0)
        self.assertEqual(current.loudness_gain_db, -2.0)

    def test_data_migration_converts_stored_deezer_gain_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            engine = file_engine(Path(tmp) / "migrate.db")
            SessionFactory = sessionmaker(bind=engine, autoflush=False, autocommit=False)
            with SessionFactory() as db:
                user = User(email="m@test.local", password_hash="x", is_approved=True)
                db.add(user)
                db.flush()
                playlist = Playlist(user_id=user.id, name="P")
                party = PartySession(code="MIGR01", name="Jam", host_id=user.id)
                db.add_all([playlist, party])
                db.flush()
                db.add_all(
                    [
                        # Legacy: raw Deezer GAIN stored as a gain, no LUFS.
                        StoredTrack(deezer_id="1", file_path="/x/1.mp3", loudness_gain_db=-6.7),
                        # Measured by audio_analysis: already correct.
                        StoredTrack(
                            deezer_id="2",
                            file_path="/x/2.mp3",
                            loudness_gain_db=-2.0,
                            loudness_lufs=-12.0,
                        ),
                        StoredTrack(deezer_id="4", file_path="/x/4.mp3"),
                        Like(user_id=user.id, deezer_id="1", loudness_gain_db=-6.7),
                        # Per-user copy kept Deezer's value although analysis ran.
                        Like(user_id=user.id, deezer_id="2", loudness_gain_db=-9.9),
                        # No stored file at all: convert in place.
                        Like(user_id=user.id, deezer_id="3", loudness_gain_db=-13.5),
                        Like(user_id=user.id, deezer_id="4"),
                        PlaylistTrack(
                            playlist_id=playlist.id, deezer_id="3", position=0, loudness_gain_db=-13.5
                        ),
                        PartyTrack(session_code=party.code, deezer_id="2", loudness_gain_db=-9.9),
                    ]
                )
                db.commit()

            with patch.object(main, "print", create=True):
                main._run_data_migrations(target_engine=engine)
                main._run_data_migrations(target_engine=engine)  # ledger: second run is a no-op

            with SessionFactory() as db:
                stored = {row.deezer_id: row for row in db.query(StoredTrack)}
                likes = {row.deezer_id: row.loudness_gain_db for row in db.query(Like)}
                playlist_gain = db.query(PlaylistTrack).one().loudness_gain_db
                party_gain = db.query(PartyTrack).one().loudness_gain_db
                ledger = [row.name for row in db.query(DataMigration)]

            self.assertEqual(stored["1"].loudness_lufs, -6.7)
            self.assertAlmostEqual(stored["1"].loudness_gain_db, -7.3)
            self.assertEqual((stored["2"].loudness_gain_db, stored["2"].loudness_lufs), (-2.0, -12.0))
            self.assertIsNone(stored["4"].loudness_gain_db)
            self.assertAlmostEqual(likes["1"], -7.3)
            self.assertEqual(likes["2"], -2.0)
            self.assertAlmostEqual(likes["3"], -0.5)
            self.assertIsNone(likes["4"])
            self.assertAlmostEqual(playlist_gain, -0.5)
            self.assertEqual(party_gain, -2.0)
            self.assertEqual(
                sorted(ledger),
                [main._DEEZER_GAIN_MIGRATION, main._GROQ_LYRICS_SYNCED_MIGRATION],
            )
            engine.dispose()

    def test_likes_and_playlists_persist_and_enrich_loudness_from_stored_tracks(self):
        with tempfile.TemporaryDirectory() as tmp:
            engine = file_engine(Path(tmp) / "loudness.db")
            SessionFactory = sessionmaker(bind=engine, autoflush=False, autocommit=False)
            with SessionFactory() as db:
                user = User(email="u@test.local", password_hash="x", is_approved=True)
                db.add(user)
                db.flush()
                # StoredTrack has measured LUFS/peak/BPM + gain
                db.add(
                    StoredTrack(
                        deezer_id="901",
                        file_path="/tmp/901.mp3",
                        title="Measured",
                        artist="A",
                        loudness_gain_db=-6.2,
                        loudness_lufs=-7.8,
                        loudness_peak=0.98,
                        bpm=130.0,
                    )
                )
                db.commit()

                # A like's inline gain from the client is ignored: the server
                # takes the stored_tracks values (clients may hold pre-fix GAIN).
                with (
                    patch.object(dc, "track_isrc", return_value=""),
                    patch.object(dc, "_full_public_artist_refs", return_value=[]),
                ):
                    likes_router.add_like(
                        "901",
                        Track(id="901", title="Measured", artist="A", loudness_gain_db=-6.0),
                        user=user,
                        db=db,
                    )
                liked = likes_router.list_likes(user=user, db=db)
                self.assertEqual(len(liked), 1)
                self.assertEqual(liked[0].loudness_gain_db, -6.2)
                self.assertEqual(liked[0].loudness_lufs, -7.8)
                self.assertEqual(liked[0].loudness_peak, 0.98)
                self.assertEqual(liked[0].bpm, 130.0)

                # Playlist track without inline gain inherits from StoredTrack
                pl = Playlist(user_id=user.id, name="Test")
                db.add(pl)
                db.commit()
                with patch.object(dc, "_full_public_artist_refs", return_value=[]):
                    playlists_router.add_track(
                        pl.id,
                        Track(id="901", title="Measured", artist="A"),
                        user=user,
                        db=db,
                    )
                detail = playlists_router.get_playlist(pl.id, user=user, db=db)
                self.assertEqual(detail.tracks[0].loudness_gain_db, -6.2)
                self.assertEqual(detail.tracks[0].loudness_lufs, -7.8)
                self.assertEqual(detail.tracks[0].loudness_peak, 0.98)
                self.assertEqual(detail.tracks[0].bpm, 130.0)
            engine.dispose()


if __name__ == "__main__":
    unittest.main()
