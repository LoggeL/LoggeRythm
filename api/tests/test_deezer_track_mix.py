"""Deezer "Track mix" as the primary song-radio source.

Last.fm started answering every method with error 33 ("Pro Required") for the
server's key, which broke song radio. Deezer's own song-seeded recommender
(gw ``song.getSearchTrackMix``) now feeds the station first.
"""
import unittest
from unittest import mock

from app.routers import radio
from app.services import deezer
from app.services import deezer_client as dc
from app.services import deezer_discovery


def _gw_song(sng_id: str, artist_id: str, artist: str, **extra) -> dict:
    song = {
        "SNG_ID": sng_id,
        "SNG_TITLE": f"Song {sng_id}",
        "VERSION": "",
        "ART_ID": artist_id,
        "ART_NAME": artist,
        "ARTISTS": [{"ART_ID": artist_id, "ART_NAME": artist, "ROLE_ID": "0", "ARTISTS_SONGS_ORDER": "1"}],
        "ALB_ID": "940424",
        "ALB_TITLE": "Album",
        "ALB_PICTURE": "d779ba5bc3bb32475a78909d97cf8964",
        "DURATION": "242",
        "RANK": "738557",
        "ISRC": f"FR0NT07{sng_id[-5:].zfill(5)}",
        "GAIN": "-7.8",
        "EXPLICIT_LYRICS": "0",
        "DIGITAL_RELEASE_DATE": "2007-06-11",
        "MEDIA": [{"TYPE": "preview", "HREF": "https://cdnt-preview.dzcdn.net/x.mp3"}],
    }
    song.update(extra)
    return song


class NormalizeGwSongTests(unittest.TestCase):
    def test_maps_a_gw_song_to_the_track_shape(self):
        track = dc.normalize_gw_song(_gw_song(
            "10284909", "6404", "Justice",
            SNG_TITLE="D.A.N.C.E.",
            ISRC="FR0NT0700420",
            ARTISTS=[
                {"ART_ID": "77", "ART_NAME": "Feature", "ROLE_ID": "5", "ARTISTS_SONGS_ORDER": "0"},
                {"ART_ID": "6404", "ART_NAME": "Justice", "ROLE_ID": "0", "ARTISTS_SONGS_ORDER": "1"},
            ],
        ))

        self.assertEqual(track["id"], "10284909")
        self.assertEqual(track["title"], "D.A.N.C.E.")
        self.assertEqual(track["artist"], "Justice")
        self.assertEqual(track["artist_id"], "6404")
        # Main artists first, featured ones after, regardless of raw order.
        self.assertEqual(
            track["artists"],
            [{"id": "6404", "name": "Justice"}, {"id": "77", "name": "Feature"}],
        )
        self.assertEqual(track["album_id"], "940424")
        self.assertIn("d779ba5bc3bb32475a78909d97cf8964", track["cover"])
        self.assertEqual(track["duration_sec"], 242)
        self.assertEqual(track["rank"], 738557)
        self.assertEqual(track["isrc"], "FR0NT0700420")
        # gw GAIN is integrated loudness (LUFS); the gain targets -14 LUFS.
        self.assertEqual(track["loudness_lufs"], -7.8)
        self.assertAlmostEqual(track["loudness_gain_db"], -6.2)
        self.assertIs(track["explicit"], False)
        self.assertEqual(track["release_date"], "2007-06-11")
        self.assertEqual(track["preview_url"], "https://cdnt-preview.dzcdn.net/x.mp3")

    def test_version_is_part_of_the_title_like_the_public_api(self):
        track = dc.normalize_gw_song(_gw_song("1", "2", "Notorious", SNG_TITLE="Hypnotize", VERSION="(2007 Remaster)"))
        self.assertEqual(track["title"], "Hypnotize (2007 Remaster)")

    def test_missing_identity_fields_fail_loudly(self):
        for field in ("SNG_ID", "SNG_TITLE", "ART_ID", "ART_NAME", "ARTISTS"):
            with self.subTest(field):
                song = _gw_song("1", "2", "A")
                song.pop(field)
                with self.assertRaisesRegex(dc.DeezerClientError, field):
                    dc.normalize_gw_song(song)


class TrackMixClientTests(unittest.TestCase):
    def test_drops_the_seed_and_normalizes(self):
        songs = [_gw_song("9", "1", "Seed"), _gw_song("10", "2", "Other")]
        with mock.patch.object(deezer, "get_search_track_mix", return_value=songs):
            tracks = dc.track_mix("9")
        self.assertEqual([t["id"] for t in tracks], ["10"])

    def test_expired_arl_is_auth_expired(self):
        with mock.patch.object(
            deezer, "get_search_track_mix", side_effect=deezer.Deezer403Exception("anonymous")
        ):
            with self.assertRaisesRegex(dc.AuthExpired, "Track mix for 9"):
                dc.track_mix("9")

    def test_gateway_failure_keeps_its_context(self):
        with mock.patch.object(
            deezer, "get_search_track_mix", side_effect=deezer.DeezerApiException("boom")
        ):
            with self.assertRaisesRegex(dc.DeezerClientError, "Track mix for 9: boom"):
                dc.track_mix("9")


class _Response:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self._payload


class GwTrackMixCallTests(unittest.TestCase):
    USER = {"results": {"USER": {"USER_ID": 42}, "checkForm": "tok"}}

    def _session(self, *payloads):
        session = mock.Mock()
        session.post.side_effect = [_Response(p) for p in payloads]
        return session

    def test_returns_the_data_list_and_sends_the_seed(self):
        data = [_gw_song("9", "1", "Seed")]
        session = self._session(self.USER, {"error": [], "results": {"data": data}})
        with mock.patch.object(deezer, "session", session):
            self.assertEqual(deezer.get_search_track_mix("9"), data)
        call = session.post.call_args_list[1]
        self.assertEqual(call.kwargs["params"]["method"], "song.getSearchTrackMix")
        self.assertEqual(call.kwargs["params"]["api_token"], "tok")
        self.assertEqual(call.kwargs["json"], {"sng_id": "9", "start_with_input_track": "true"})

    def test_gateway_error_is_raised_not_read_as_empty(self):
        session = self._session(self.USER, {"error": {"DATA_ERROR": "song not found"}, "results": {}})
        with mock.patch.object(deezer, "session", session):
            with self.assertRaisesRegex(deezer.DeezerApiException, "song not found"):
                deezer.get_search_track_mix("9")

    def test_anonymous_session_is_an_expired_arl(self):
        session = self._session({"results": {"USER": {"USER_ID": 0}, "checkForm": "tok"}})
        with mock.patch.object(deezer, "session", session):
            with self.assertRaisesRegex(deezer.Deezer403Exception, "DEEZER_ARL is invalid or expired"):
                deezer.get_search_track_mix("9")

    def test_missing_data_list_fails(self):
        session = self._session(self.USER, {"error": [], "results": {"count": 0}})
        with mock.patch.object(deezer, "session", session):
            with self.assertRaisesRegex(deezer.DeezerApiException, "no data list"):
                deezer.get_search_track_mix("9")


class RadioUsesTrackMixTests(unittest.TestCase):
    SEED = {"id": "9", "title": "X", "artist": {"id": 1, "name": "Seed"}, "album": {"id": 10}}

    def setUp(self):
        deezer_discovery.clear_caches()
        self.addCleanup(deezer_discovery.clear_caches)

    def test_a_varied_track_mix_needs_no_fallback_tier(self):
        mix = [dc.normalize_gw_song(_gw_song(str(100 + i), str(200 + i), f"Artist {i}")) for i in range(30)]
        with (
            mock.patch.object(radio, "_seed_meta", return_value=self.SEED),
            mock.patch.object(radio.dc, "track_mix", return_value=mix) as track_mix,
            mock.patch.object(radio, "_lastfm_similar") as lastfm,
            mock.patch.object(radio, "_deezer_mix") as deezer_mix,
            mock.patch.object(radio, "_genre_charts") as genre,
            mock.patch.object(radio.dc, "charts") as charts,
            mock.patch.object(radio.dc, "album_record_type", return_value="album"),
        ):
            station = radio._radio("9")

        track_mix.assert_called_once_with("9")
        for tier in (lastfm, deezer_mix, genre, charts):
            tier.assert_not_called()
        self.assertEqual(len(station), 30)
        self.assertNotIn("9", [t["id"] for t in station])

    def test_track_mix_failure_is_not_hidden_by_later_tiers(self):
        with (
            mock.patch.object(radio, "_seed_meta", return_value=self.SEED),
            mock.patch.object(radio.dc, "track_mix", side_effect=dc.AuthExpired("Track mix for 9: expired")),
            mock.patch.object(radio, "_lastfm_similar") as lastfm,
            mock.patch.object(radio, "_deezer_mix") as deezer_mix,
        ):
            with self.assertRaisesRegex(dc.AuthExpired, "Track mix for 9"):
                radio._radio("9")
        lastfm.assert_not_called()
        deezer_mix.assert_not_called()


if __name__ == "__main__":
    unittest.main()
