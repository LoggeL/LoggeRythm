"""Discovery from Deezer alone: editorial moods, Track mixes, related artists, bios.

Last.fm answers every method with error 33 ("Pro Required") for the server's
key, so moods, "Weil du … gehört hast", the home mixes and artist bios are
built on Deezer's own curation. These tests pin that behavior without network:
every upstream call (public API, search, gw) is mocked.
"""
from __future__ import annotations

import unittest
from copy import deepcopy
from unittest import mock

from app.services import deezer
from app.services import deezer_client as dc
from app.services import deezer_discovery as dd
from app.services.discovery import DiscoveryError


def _clear(cache) -> None:
    with cache.lock:
        cache.cache.clear()
        cache.inflight.clear()


def _playlist_hit(playlist_id, editor: str, title: str = "Chill") -> dict:
    return {"id": playlist_id, "title": title, "user": {"id": 1, "name": editor}}


def _raw_track(track_id, **extra) -> dict:
    track = {"id": track_id, "title": f"Song {track_id}", "artist": {"id": 9, "name": "Artist"}}
    track.update(extra)
    return track


def _fake_normalize(items, **_kwargs):
    return [{"id": str(item["id"]), "title": item.get("title", "")} for item in items]


def _passthrough_dedupe(tracks, **_kwargs):
    return list(tracks)


def _mix_track(track_id: str, title: str | None = None, artist: str = "Artist", **extra) -> dict:
    track = {
        "id": track_id,
        "title": title or f"Song {track_id}",
        "artist": artist,
        "duration_sec": 200,
        "isrc": None,
    }
    track.update(extra)
    return track


# A normalized Track (what dc.playlist_songs / dc.track_mix return).
_track = _mix_track


class _DiscoveryTestCase(unittest.TestCase):
    def setUp(self):
        dd.clear_caches()
        self.addCleanup(dd.clear_caches)


class EditorialPlaylistsTests(_DiscoveryTestCase):
    def test_keeps_only_deezer_editor_accounts_in_relevance_order(self):
        hits = [
            _playlist_hit(11, "randomuser", "chill"),
            _playlist_hit(12, "Rudy - Deezer Moods Editor", "Chill Vibes"),
            _playlist_hit(13, "Deezer Fan Club"),
            _playlist_hit("14", "Yannick - Deezer Deutschland Editor", "Chill DE"),
            _playlist_hit(15, "Laeti - Soul & Funk DEEZER editor"),
            _playlist_hit(16, "My Editor Picks"),
        ]
        with mock.patch.object(dc, "_search_items", return_value=hits) as search:
            found = dd.editorial_playlists("  chill ")

        search.assert_called_once_with("chill", "playlist", limit=dd._SEARCH_LIMIT)
        self.assertEqual([p["id"] for p in found], ["12", "14", "15"])
        self.assertEqual(found[0], {"id": "12", "title": "Chill Vibes", "editor": "Rudy - Deezer Moods Editor"})

    def test_raises_on_item_without_user_name(self):
        for user in (None, {}, {"name": None}, {"name": 5}, "Rudy - Deezer Editor"):
            with self.subTest(user=user):
                item = {"id": 1, "title": "x", "user": user}
                with mock.patch.object(dc, "_search_items", return_value=[item]):
                    with self.assertRaisesRegex(dc.DeezerClientError, r"data\[0\] has no valid user.name"):
                        dd.editorial_playlists("chill")

    def test_raises_on_editor_item_without_playlist_id(self):
        for playlist_id in (None, ""):
            with self.subTest(playlist_id=playlist_id):
                item = _playlist_hit(playlist_id, "Rudy - Deezer Moods Editor")
                with mock.patch.object(dc, "_search_items", return_value=[item]):
                    with self.assertRaisesRegex(dc.DeezerClientError, "has no playlist id"):
                        dd.editorial_playlists("chill")

    def test_empty_tag_raises(self):
        with mock.patch.object(dc, "_search_items") as search:
            with self.assertRaises(dc.DeezerClientError):
                dd.editorial_playlists("   ")
        search.assert_not_called()


class TagPoolTests(_DiscoveryTestCase):
    def _run(self, playlists: list[dict], tracks_by_playlist: dict[str, list[dict]]):
        def playlist_songs(playlist_id, limit):
            result = tracks_by_playlist[playlist_id]
            if isinstance(result, Exception):
                raise result
            return result

        with mock.patch.object(dd, "editorial_playlists", return_value=playlists), \
                mock.patch.object(dc, "playlist_songs", side_effect=playlist_songs) as songs, \
                mock.patch.object(dc, "dedupe_public_tracks", side_effect=_passthrough_dedupe) as dedupe:
            pool = dd._tag_pool("chill")
        return pool, songs, dedupe

    def test_interleaves_playlists_then_dedupes(self):
        playlists = [{"id": "1"}, {"id": "2"}]
        pool, songs, dedupe = self._run(playlists, {
            "1": [_mix_track("10"), _mix_track("11"), _mix_track("12")],
            "2": [_mix_track("20"), _mix_track("21")],
        })
        self.assertEqual([t["id"] for t in pool], ["10", "20", "11", "21", "12"])
        songs.assert_any_call("1", dd._PLAYLIST_TRACKS)
        dedupe.assert_called_once()

    def test_uses_only_the_top_playlists_per_tag(self):
        playlists = [{"id": str(i)} for i in range(1, 6)]
        pool, songs, _ = self._run(playlists, {str(i): [_mix_track(str(i * 10))] for i in range(1, 6)})
        self.assertEqual(len(pool), dd._PLAYLISTS_PER_TAG)
        self.assertEqual(songs.call_count, dd._PLAYLISTS_PER_TAG)

    def test_no_editorial_playlists_gives_empty_pool(self):
        pool, songs, _ = self._run([], {})
        self.assertEqual(pool, [])
        songs.assert_not_called()

    def test_playlist_failure_propagates(self):
        with self.assertRaisesRegex(dc.AuthExpired, "arl expired"):
            self._run([{"id": "1"}], {"1": dc.AuthExpired("arl expired")})

    def test_same_recording_under_another_id_is_merged_before_mood_limits(self):
        # Editors list the single and the album version of one song; the real
        # dedupe must merge them in the pool so mood_tracks(limit) is not cut
        # short later. Record types are answered locally (no network).
        tracks = {
            "1": [_mix_track("10", "Hello", "Adele", isrc="GBBKS1500214", album_id="500"), _mix_track("11")],
            "2": [_mix_track("30", "Hello", "Adele", isrc="GBBKS1500214", album_id="600"), _mix_track("31")],
        }
        with mock.patch.object(dd, "editorial_playlists", return_value=[{"id": "1"}, {"id": "2"}]) as editorial, \
                mock.patch.object(dc, "playlist_songs", side_effect=lambda pid, limit: tracks[pid]), \
                mock.patch.object(dc, "album_record_type",
                                  side_effect=lambda aid: {"500": "single", "600": "album"}[aid]), \
                mock.patch.object(dc, "_public_get", side_effect=AssertionError("no public API calls")):
            pool = dd._tag_pool("chill")
        editorial.assert_called_once_with("chill")
        # The album release wins and takes the first slot; nothing else is lost.
        self.assertEqual([t["id"] for t in pool], ["30", "11", "31"])


def _gw(song_id: str, *, rights: dict | None = None, fallback: dict | None = None) -> dict:
    song = {
        "SNG_ID": song_id,
        "SNG_TITLE": f"Song {song_id}",
        "ART_ID": "9",
        "ART_NAME": "Artist",
        "ARTISTS": [{"ART_ID": "9", "ART_NAME": "Artist", "ROLE_ID": "0"}],
        "DURATION": "200",
        "RIGHTS": {"STREAM_ADS_AVAILABLE": True} if rights is None else rights,
    }
    if fallback is not None:
        song["FALLBACK"] = fallback
    return song


class PlaylistSongsTests(unittest.TestCase):
    def _songs(self, songs):
        with mock.patch.object(deezer, "get_playlist_songs", return_value=songs) as page:
            tracks = dc.playlist_songs("77", 100)
        page.assert_called_once_with("77", nb=100)
        return tracks

    def test_withdrawn_song_is_replaced_by_its_fallback_or_skipped(self):
        tracks = self._songs([
            _gw("1"),
            _gw("2", rights={}, fallback=_gw("20")),
            _gw("3", rights={}),
            _gw("4", rights={}, fallback=_gw("40", rights={})),
            _gw("5", rights={"STREAM_SUB_AVAILABLE": True}),
        ])
        self.assertEqual([t["id"] for t in tracks], ["1", "20", "5"])
        self.assertEqual(tracks[0]["artists"], [{"id": "9", "name": "Artist"}])

    def test_song_without_rights_object_raises(self):
        song = _gw("1")
        del song["RIGHTS"]
        with self.assertRaisesRegex(dc.DeezerClientError, "no RIGHTS object"):
            self._songs([song])

    def test_song_without_id_or_artists_raises(self):
        broken_artists = _gw("2")
        broken_artists["ARTISTS"] = []
        for song in (_gw(""), broken_artists):
            with self.subTest(song=song):
                with self.assertRaises(dc.DeezerClientError):
                    self._songs([_gw("1"), song])

    def test_get_playlist_songs_reads_the_gw_playlist_page(self):
        songs = [_gw("1")]
        with mock.patch.object(deezer, "_gw_call", return_value={"SONGS": {"data": songs}}) as call:
            self.assertEqual(deezer.get_playlist_songs("77", nb=40), songs)
        method, body = call.call_args.args
        self.assertEqual(method, "deezer.pagePlaylist")
        self.assertEqual((body["playlist_id"], body["nb"]), ("77", 40))

    def test_get_playlist_songs_rejects_invalid_payloads(self):
        for results in ({}, {"SONGS": None}, {"SONGS": {"data": "x"}}, {"SONGS": {"data": [1]}}):
            with self.subTest(results=results):
                with mock.patch.object(deezer, "_gw_call", return_value=results):
                    with self.assertRaises(deezer.DeezerApiException):
                        deezer.get_playlist_songs("77")

    def test_gateway_errors_map_to_client_errors(self):
        for raised, expected in ((deezer.Deezer403Exception("expired"), dc.AuthExpired),
                                 (deezer.DeezerApiException("broken"), dc.DeezerClientError)):
            with self.subTest(raised=type(raised).__name__):
                with mock.patch.object(deezer, "get_playlist_songs", side_effect=raised):
                    with self.assertRaises(expected):
                        dc.playlist_songs("77")


class MoodTracksTests(_DiscoveryTestCase):
    def _pools(self, pools: dict[str, list[dict]]):
        def tag_pool(tag):
            return deepcopy(pools.get(tag, []))
        return mock.patch.object(dd, "_tag_pool", side_effect=tag_pool)

    def test_tries_tags_in_order_until_one_has_editorial_playlists(self):
        with self._pools({"lofi": [_track("1"), _track("2")], "chill": [_track("3")]}) as tag_pool:
            tracks = dd.mood_tracks(["", "  ", "nothing", "lofi", "chill"], 10)

        self.assertEqual([t["id"] for t in tracks], ["1", "2"])
        self.assertEqual([c.args[0] for c in tag_pool.call_args_list], ["nothing", "lofi"])

    def test_returns_empty_when_no_tag_has_editorial_playlists(self):
        with self._pools({}):
            self.assertEqual(dd.mood_tracks(["a", "b"], 10), [])

    def test_without_seed_keeps_playlist_order_and_respects_limit(self):
        pool = [_track(str(i)) for i in range(1, 21)]
        with self._pools({"chill": pool}):
            tracks = dd.mood_tracks(["chill"], 5)
        self.assertEqual(tracks, pool[:5])

    def test_seeded_draw_is_stable_and_differs_between_seeds(self):
        pool = [_track(str(i)) for i in range(1, 61)]
        with self._pools({"chill": pool}):
            first = [t["id"] for t in dd.mood_tracks(["chill"], 10, seed="week-1")]
            again = [t["id"] for t in dd.mood_tracks(["chill"], 10, seed="week-1")]
            other = [t["id"] for t in dd.mood_tracks(["chill"], 10, seed="week-2")]

        self.assertEqual(len(first), 10)
        self.assertEqual(len(set(first)), 10)
        self.assertTrue(set(first) <= {t["id"] for t in pool})
        self.assertEqual(first, again)
        self.assertNotEqual(first, other)
        self.assertNotEqual(first, [str(i) for i in range(1, 11)])

    def test_limit_below_one_raises(self):
        with self._pools({"chill": [_track("1")]}) as tag_pool:
            for limit in (0, -1):
                with self.subTest(limit=limit):
                    with self.assertRaises(ValueError):
                        dd.mood_tracks(["chill"], limit)
        tag_pool.assert_not_called()

    def test_pool_is_cached_per_casefolded_tag(self):
        with self._pools({"Chill": [_track("1")]}) as tag_pool:
            dd.mood_tracks(["Chill"], 5)
            self.assertEqual([t["id"] for t in dd.mood_tracks(["  chill "], 5)], ["1"])
        tag_pool.assert_called_once_with("Chill")

    def test_cached_pool_is_not_mutated_by_callers(self):
        with self._pools({"chill": [_track(str(i)) for i in range(1, 6)]}):
            drawn = dd.mood_tracks(["chill"], 5, seed="x")
            for track in drawn:
                track["id"] = "mutated"
            drawn.clear()
            plain = dd.mood_tracks(["chill"], 5)
            plain[0]["title"] = "mutated"
            again = dd.mood_tracks(["chill"], 5)
        self.assertEqual([t["id"] for t in again], ["1", "2", "3", "4", "5"])
        self.assertEqual(again[0]["title"], "Song 1")

    def test_tag_pool_failure_propagates_and_is_not_cached(self):
        with mock.patch.object(dd, "_tag_pool", side_effect=dc.RateLimited("slow down")):
            with self.assertRaises(dc.RateLimited):
                dd.mood_tracks(["chill", "lofi"], 5)
        with self._pools({"chill": [_track("1")]}):
            self.assertEqual([t["id"] for t in dd.mood_tracks(["chill"], 5)], ["1"])


class TrackMixPoolTests(_DiscoveryTestCase):
    def _mixes(self, mixes: dict[str, list[dict]]):
        def track_mix(seed):
            result = mixes[seed]
            if isinstance(result, Exception):
                raise result
            return result
        return mock.patch.object(dc, "track_mix", side_effect=track_mix)

    def test_interleaves_seeds_and_excludes_seeds_and_exclude_ids(self):
        mixes = {
            "1": [_mix_track("2"), _mix_track("10"), _mix_track("11"), _mix_track("99")],
            "2": [_mix_track("20"), _mix_track("1"), _mix_track("21")],
        }
        with self._mixes(mixes) as track_mix:
            pool = dd.track_mix_pool(["1", "2", "1", " "], exclude={"99"})

        self.assertEqual([t["id"] for t in pool], ["20", "10", "11", "21"])
        self.assertEqual(sorted(c.args[0] for c in track_mix.call_args_list), ["1", "2"])

    def test_dedupes_the_same_recording_across_mixes(self):
        mixes = {
            "1": [_mix_track("10", "Hello", "Adele", isrc="GBBKS1500214")],
            "2": [
                # Same ISRC under another id and another title: same recording.
                _mix_track("30", "Hello (Remastered)", "Adele", isrc="GBBKS1500214"),
                _mix_track("10", "Hello", "Adele", isrc="GBBKS1500214"),
                # Same title and artist but another ISRC (live take): kept.
                _mix_track("32", "Hello", "Adele", isrc="GBBKS1600999"),
                _mix_track("31", "Other", "Someone"),
            ],
        }
        with self._mixes(mixes):
            pool = dd.track_mix_pool(["1", "2"])
        self.assertEqual([t["id"] for t in pool], ["10", "32", "31"])

    def test_empty_seeds_return_empty_without_calls(self):
        with self._mixes({}) as track_mix:
            self.assertEqual(dd.track_mix_pool([]), [])
            self.assertEqual(dd.track_mix_pool(["", "  "]), [])
        track_mix.assert_not_called()

    def test_failing_track_mix_raises_discovery_error(self):
        mixes = {"1": [_mix_track("10")], "2": dc.AuthExpired("arl expired")}
        with self._mixes(mixes):
            with self.assertRaises(DiscoveryError) as caught:
                dd.track_mix_pool(["1", "2"])
        self.assertIn("arl expired", str(caught.exception))
        self.assertIsInstance(caught.exception.failures[0], dc.AuthExpired)


class RelatedArtistsTracksTests(_DiscoveryTestCase):
    def setUp(self):
        super().setUp()
        self.fakes = {}
        for name, fake in (("normalize_public_tracks", _fake_normalize),
                           ("dedupe_public_tracks", _passthrough_dedupe)):
            patcher = mock.patch.object(dc, name, side_effect=fake)
            self.fakes[name] = patcher.start()
            self.addCleanup(patcher.stop)

    def _public(self, related: list[dict], tops: dict[str, list[dict]]):
        def public_get(path, *args, **kwargs):
            if path.startswith("/artist/42/related"):
                return {"data": related}
            for rid, tracks in tops.items():
                if path.startswith(f"/artist/{rid}/top"):
                    if isinstance(tracks, Exception):
                        raise tracks
                    return {"data": tracks}
            raise AssertionError(f"unexpected public path {path}")
        return mock.patch.object(dc, "_public_get", side_effect=public_get)

    def test_interleaves_top_tracks_per_related_artist(self):
        related = [{"id": 1}, {"id": "2"}]
        tops = {
            "1": [_raw_track(11), _raw_track(12), _raw_track(13)],
            "2": [_raw_track(21), _raw_track(22)],
        }
        with self._public(related, tops) as get:
            tracks = dd.related_artists_tracks("42", per_artist=3)

        self.assertEqual([t["id"] for t in tracks], ["11", "21", "12", "22", "13"])
        get.assert_any_call("/artist/42/related?limit=8")
        get.assert_any_call("/artist/1/top?limit=3")
        get.assert_any_call("/artist/2/top?limit=3")
        # Each artist's raw top tracks are normalized (and cached) on their own,
        # then interleaved and merged across releases.
        normalized = sorted(
            [str(t["id"]) for t in call.args[0]]
            for call in self.fakes["normalize_public_tracks"].call_args_list
        )
        self.assertEqual(normalized, [["11", "12", "13"], ["21", "22"]])
        self.fakes["dedupe_public_tracks"].assert_called_once()
        self.assertEqual(
            [t["id"] for t in self.fakes["dedupe_public_tracks"].call_args.args[0]],
            ["11", "21", "12", "22", "13"],
        )

    def test_caps_related_artists(self):
        related = [{"id": i} for i in range(1, 6)]
        tops = {str(i): [_raw_track(i * 10)] for i in range(1, 6)}
        with self._public(related, tops):
            tracks = dd.related_artists_tracks("42", artists=2, per_artist=1)
        self.assertEqual([t["id"] for t in tracks], ["10", "20"])

    def test_no_related_artists_returns_empty(self):
        with self._public([], {}) as get:
            self.assertEqual(dd.related_artists_tracks("42"), [])
        self.assertEqual(get.call_count, 1)

    def test_empty_artist_id_raises(self):
        with mock.patch.object(dc, "_public_get") as get:
            for artist_id in ("", "   "):
                with self.subTest(artist_id=artist_id):
                    with self.assertRaises(dc.DeezerClientError):
                        dd.related_artists_tracks(artist_id)
        get.assert_not_called()

    def test_related_artist_without_id_raises(self):
        with self._public([{"id": 1}, {"name": "No id"}], {}):
            with self.assertRaisesRegex(dc.DeezerClientError, "related artist 1 has no id"):
                dd.related_artists_tracks("42")

    def test_failing_top_tracks_raise_discovery_error(self):
        with self._public([{"id": 1}], {"1": dc.RateLimited("429")}):
            with self.assertRaises(DiscoveryError):
                dd.related_artists_tracks("42")


class PlaylistRecommendationsTests(_DiscoveryTestCase):
    def _entries(self, *ids: str) -> list[dict]:
        return [{**_mix_track(i), "artist_id": "7", "isrc": f"ISRC{i}"} for i in ids]

    def test_excludes_playlist_songs_by_id_and_recording(self):
        entries = self._entries("1", "2", "3")
        pool = [
            _mix_track("2"),  # in the playlist by id
            _mix_track("50", "Song 1"),  # same title/artist/duration as entry 1
            _mix_track("60"),
            _mix_track("61"),
        ]
        with mock.patch.object(dd, "track_mix_pool", return_value=pool) as mix, \
                mock.patch.object(dd, "related_artists_tracks", return_value=[]):
            tracks = dd.playlist_recommendations(entries, seed="a", limit=10)
        self.assertEqual(sorted(t["id"] for t in tracks), ["60", "61"])
        self.assertEqual(len(mix.call_args.args[0]), 3)
        self.assertEqual(mix.call_args.kwargs["exclude"], {"1", "2", "3"})

    def test_same_seed_is_stable_and_related_artists_fill_up(self):
        entries = self._entries(*[str(i) for i in range(1, 20)])
        pool = [_mix_track(str(i)) for i in range(100, 104)]
        related = [_mix_track(str(i)) for i in range(200, 240)]
        with mock.patch.object(dd, "track_mix_pool", return_value=pool), \
                mock.patch.object(dd, "related_artists_tracks", return_value=related) as rel:
            first = dd.playlist_recommendations(entries, seed="x", limit=5)
            again = dd.playlist_recommendations(entries, seed="x", limit=5)
        self.assertEqual([t["id"] for t in first], [t["id"] for t in again])
        self.assertEqual(len(first), 5)
        rel.assert_called_with("7")

    def test_playlist_without_deezer_songs_returns_empty_without_calls(self):
        entries = [{"id": "upload:1", "title": "Mine", "artist": "Me"}]
        with mock.patch.object(dd, "track_mix_pool") as mix:
            self.assertEqual(dd.playlist_recommendations(entries, seed="", limit=10), [])
        mix.assert_not_called()

    def test_track_mix_failure_propagates(self):
        with mock.patch.object(dd, "track_mix_pool", side_effect=dc.AuthExpired("arl")):
            with self.assertRaises(dc.AuthExpired):
                dd.playlist_recommendations(self._entries("1"), seed="", limit=10)


class RecommendationCacheTests(_DiscoveryTestCase):
    """Repeated recommendation requests with the same seeds cost no Deezer calls."""

    def setUp(self):
        super().setUp()
        self.mixes = {
            "1": [_mix_track("100"), _mix_track("101")],
            "2": [_mix_track("102")],
            "3": [_mix_track("103")],
        }
        self.related = {"7": [{"id": 70}, {"id": 71}]}
        self.tops = {
            "70": [_raw_track(700), _raw_track(701)],
            "71": [_raw_track(710)],
        }
        self.track_mix = self._patch(dc, "track_mix", side_effect=self._track_mix)
        self.public_get = self._patch(dc, "_public_get", side_effect=self._public_get)
        self._patch(dc, "normalize_public_tracks", side_effect=_fake_normalize)
        self._patch(dc, "dedupe_public_tracks", side_effect=_passthrough_dedupe)

    def _patch(self, target, name, **kwargs):
        patcher = mock.patch.object(target, name, **kwargs)
        patched = patcher.start()
        self.addCleanup(patcher.stop)
        return patched

    def _track_mix(self, seed):
        result = self.mixes[seed]
        if isinstance(result, Exception):
            raise result
        return deepcopy(result)

    def _public_get(self, path, *args, **kwargs):
        for artist_id, related in self.related.items():
            if path.startswith(f"/artist/{artist_id}/related"):
                return {"data": deepcopy(related)}
        for artist_id, tracks in self.tops.items():
            if path.startswith(f"/artist/{artist_id}/top"):
                if isinstance(tracks, Exception):
                    raise tracks
                return {"data": deepcopy(tracks)}
        raise AssertionError(f"unexpected public path {path}")

    def _deezer_calls(self) -> int:
        return self.track_mix.call_count + self.public_get.call_count

    def _entries(self) -> list[dict]:
        return [{**_mix_track(i), "artist_id": "7", "isrc": f"ISRC{i}"} for i in ("1", "2", "3")]

    def test_second_playlist_recommendation_with_same_seeds_hits_deezer_zero_times(self):
        first = dd.playlist_recommendations(self._entries(), seed="s", limit=10)
        # Mixes are short, so the related artists of the seed artist filled up.
        self.assertEqual(self.track_mix.call_count, 3)
        self.assertEqual(self.public_get.call_count, 3)  # related + two top lists
        self.assertIn("700", [t["id"] for t in first])

        calls_before = self._deezer_calls()
        again = dd.playlist_recommendations(self._entries(), seed="s", limit=10)
        self.assertEqual(self._deezer_calls() - calls_before, 0)
        self.assertEqual(again, first)

    def test_track_mix_pool_reuses_cached_mixes_per_seed(self):
        dd.track_mix_pool(["1", "2"])
        self.assertEqual(self.track_mix.call_count, 2)
        dd.track_mix_pool(["2", "1"])
        self.assertEqual(self.track_mix.call_count, 2)
        # A new seed only loads its own mix.
        dd.track_mix_pool(["1", "3"])
        self.assertEqual(sorted(c.args[0] for c in self.track_mix.call_args_list), ["1", "2", "3"])

    def test_related_artists_tracks_are_cached_per_artist(self):
        first = dd.related_artists_tracks("7")
        calls = self.public_get.call_count
        self.assertEqual(calls, 3)
        self.assertEqual(dd.related_artists_tracks("7"), first)
        self.assertEqual(self.public_get.call_count, calls)

    def test_song_radio_and_blend_share_the_track_mix_cache(self):
        from app.routers import radio

        dd.track_mix_pool(["1"])
        self.assertEqual([t["id"] for t in radio._track_mix("1")], ["100", "101"])
        self.assertEqual(self.track_mix.call_count, 1)

    def test_failures_are_not_cached(self):
        self.mixes["1"] = dc.AuthExpired("arl expired")
        with self.assertRaises(DiscoveryError):
            dd.track_mix_pool(["1"])
        self.mixes["1"] = [_mix_track("100")]
        self.assertEqual([t["id"] for t in dd.track_mix_pool(["1"])], ["100"])
        self.assertEqual(self.track_mix.call_count, 2)

        self.tops["71"] = dc.RateLimited("429")
        with self.assertRaises(DiscoveryError):
            dd.related_artists_tracks("7")
        self.tops["71"] = [_raw_track(710)]
        top_calls = [c.args[0] for c in self.public_get.call_args_list if "/71/top" in c.args[0]]
        dd.related_artists_tracks("7")
        top_calls_after = [c.args[0] for c in self.public_get.call_args_list if "/71/top" in c.args[0]]
        self.assertEqual(len(top_calls_after), len(top_calls) + 1)

    def test_callers_cannot_mutate_cached_results(self):
        dd.track_mix("1")[0]["title"] = "changed"
        dd.related_artists_tracks("7")[0]["title"] = "changed"
        self.assertEqual(dd.track_mix("1")[0]["title"], "Song 100")
        self.assertEqual(dd.related_artists_tracks("7")[0]["title"], "Song 700")

    def test_empty_track_mix_id_raises(self):
        with self.assertRaises(dc.DeezerClientError):
            dd.track_mix("  ")
        self.track_mix.assert_not_called()

    def test_caches_expire_after_six_hours_and_are_bounded(self):
        for cache in (dd._track_mix_cache, dd._related_artist_ids_cache, dd._artist_top_tracks_cache):
            self.assertEqual(cache.ttl_seconds, 6 * 3600)
            self.assertLessEqual(cache.max_entries, 4096)


class ArtistAboutTests(_DiscoveryTestCase):
    def setUp(self):
        super().setUp()
        self.search = self._patch(dc, "search_artists", return_value=[
            {"id": "100", "name": "Daft Punkers", "picture": ""},
            {"id": "27", "name": "Daft Punk", "picture": ""},
        ])
        self.page = self._patch(deezer, "get_artist_page", return_value={
            "BIO": {"BIO": "<p>French duo.</p><p>Formed in 1993.</p>"},
        })
        self.top = self._patch(dc, "artist_top", return_value=[
            {"id": "1", "album_id": "a1"},
            {"id": "2", "album_id": ""},
            {"id": "3", "album_id": "a2"},
            {"id": "4", "album_id": "a3"},
        ])
        self.genres = self._patch(dc, "album_genres", side_effect=lambda album_id: {
            "a1": [{"id": "1", "name": "Electro"}, {"id": "2", "name": "Dance"}],
            "a2": [{"id": "1", "name": "Electro"}, {"id": "3", "name": "House"}],
        }[album_id])

    def _patch(self, target, name, **kwargs):
        patcher = mock.patch.object(target, name, **kwargs)
        patched = patcher.start()
        self.addCleanup(patcher.stop)
        return patched

    def test_exact_case_insensitive_match_builds_about(self):
        about = dd.artist_about("  daft PUNK ")

        self.page.assert_called_once_with("27")
        self.assertEqual(about, {
            "bio": "French duo.\nFormed in 1993.",
            "listeners": 0,
            "playcount": 0,
            "tags": ["Electro", "Dance", "House"],
        })
        # Only the first three top tracks are inspected; the one without an album is skipped.
        self.assertEqual([c.args[0] for c in self.genres.call_args_list], ["a1", "a2"])

    def test_no_fuzzy_pick_when_no_exact_name_match(self):
        self.search.return_value = [{"id": "100", "name": "Daft Punkers", "picture": ""}]
        self.assertIsNone(dd.artist_about("Daft Punk"))
        self.page.assert_not_called()

    def test_empty_name_is_none_without_lookup(self):
        self.assertIsNone(dd.artist_about("   "))
        self.search.assert_not_called()

    def test_bio_html_is_converted_to_text(self):
        self.page.return_value = {"BIO": {"BIO": (
            "<p>Rock &amp; Roll band <b>from</b> Berlin.<br />Founded 1990.</p>"
            "<p>&quot;Loud&quot; &#39;n&#39; proud.</p><br><br><br><br><p>  Last.  </p>"
        )}}
        about = dd.artist_about("Daft Punk")
        self.assertEqual(
            about["bio"],
            "Rock & Roll band from Berlin.\nFounded 1990.\n\"Loud\" 'n' proud.\n\nLast.",
        )

    def test_bio_false_or_missing_gives_empty_bio(self):
        for page in ({"BIO": False}, {}):
            with self.subTest(page=page):
                _clear(dd._artist_about_cache)
                self.page.return_value = page
                self.assertEqual(dd.artist_about("Daft Punk")["bio"], "")

    def test_unexpected_bio_type_raises(self):
        for value in ("plain string", ["x"], {"BIO": 5}, True):
            with self.subTest(value=value):
                _clear(dd._artist_about_cache)
                self.page.return_value = {"BIO": value}
                with self.assertRaisesRegex(dc.DeezerClientError, "unexpected BIO value"):
                    dd.artist_about("Daft Punk")

    def test_deezer_403_becomes_auth_expired(self):
        self.page.side_effect = deezer.Deezer403Exception("forbidden")
        with self.assertRaises(dc.AuthExpired):
            dd.artist_about("Daft Punk")

    def test_deezer_api_error_becomes_client_error(self):
        self.page.side_effect = deezer.DeezerApiException("boom")
        with self.assertRaises(dc.DeezerClientError) as caught:
            dd.artist_about("Daft Punk")
        self.assertNotIsInstance(caught.exception, dc.AuthExpired)
        self.assertIn("boom", str(caught.exception))

    def test_genre_tags_are_deduped_and_capped_at_five(self):
        self.top.return_value = [{"id": str(i), "album_id": f"a{i}"} for i in range(1, 4)]
        self.genres.side_effect = lambda album_id: [
            {"id": "1", "name": "Pop"},
            {"id": album_id, "name": f"G-{album_id}-1"},
            {"id": album_id, "name": f"G-{album_id}-2"},
        ]
        tags = dd.artist_about("Daft Punk")["tags"]
        self.assertEqual(tags, ["Pop", "G-a1-1", "G-a1-2", "G-a2-1", "G-a2-2"])

    def test_result_is_cached_per_casefolded_name(self):
        first = dd.artist_about("Daft Punk")
        first["tags"].append("mutated")
        second = dd.artist_about("DAFT PUNK")

        self.search.assert_called_once()
        self.page.assert_called_once()
        self.assertNotIn("mutated", second["tags"])

    def test_no_match_is_cached_too(self):
        self.search.return_value = []
        self.assertIsNone(dd.artist_about("Nobody"))
        self.assertIsNone(dd.artist_about("nobody"))
        self.search.assert_called_once()

    def test_failures_are_not_cached(self):
        self.page.side_effect = deezer.DeezerApiException("boom")
        with self.assertRaises(dc.DeezerClientError):
            dd.artist_about("Daft Punk")
        self.page.side_effect = None
        self.page.return_value = {"BIO": False}
        self.assertEqual(dd.artist_about("Daft Punk")["bio"], "")


if __name__ == "__main__":
    unittest.main()
