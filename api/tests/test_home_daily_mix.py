"""The chill home mix is a per-listener, per-day draw from a larger tag pool.

The pool is the interleaved tracks of Deezer's editorial playlists for the
chill tags (``deezer_discovery.mood_tracks``). The Last.fm draw helpers in
``recommend`` are still covered below while that module keeps them.
"""

from __future__ import annotations

import unittest
from copy import deepcopy
from datetime import date, datetime
from types import SimpleNamespace
from unittest.mock import Mock, patch

from fastapi import HTTPException

from app.routers import home
from app.services import deezer
from app.services import deezer_client as dc
from app.services import deezer_discovery, discovery, lastfm_client, recommend, singleflight_cache
from app.services.lastfm_client import LastfmError
from app.services.hidden_recommendations import HiddenSets


def _query(index: int) -> str:
    return f"Artist {index} Title {index}"


def _track_id(query: str) -> str:
    return f"dz:{query}"


class FakeLastfm:
    """`requests.get` stand-in: each tag has a ranked catalog or a raw payload."""

    def __init__(self, tags: dict[str, int | dict]):
        self.tags = tags
        self.calls: list[dict] = []

    def __call__(self, _url: str, *, params: dict, timeout: int) -> Mock:
        self.calls.append(dict(params))
        source = self.tags[params["tag"]]
        if isinstance(source, int):
            count = min(source, int(params["limit"]))
            source = {"tracks": {"track": [
                {"name": f"Title {index}", "artist": {"name": f"Artist {index}"}}
                for index in range(count)
            ]}}
        response = Mock()
        response.json.return_value = source
        return response


class FakeDeezer:
    """`search_tracks_public` stand-in with configurable misses and duplicates."""

    def __init__(self, *, misses: set[str] = frozenset(), same_track: dict[str, str] | None = None):
        self.misses = misses
        self.same_track = same_track or {}
        self.calls: list[str] = []

    def __call__(self, query: str, limit: int = 1, *, enrich: bool = False) -> list[dict]:
        self.calls.append(query)
        if query in self.misses:
            return []
        return [{"id": _track_id(self.same_track.get(query, query)), "title": query}]


EDITOR = "Rudy - Deezer Moods Editor"


def _raw_track(track_id: int) -> dict:
    """A public Deezer playlist track with inline contributors (no enrichment)."""
    return {
        "id": track_id,
        "title": f"Title {track_id}",
        "duration": 180,
        "readable": True,
        "artist": {"id": 500_000 + track_id, "name": f"Artist {track_id}"},
        "album": {"id": 700_000 + track_id, "title": f"Album {track_id}", "cover_medium": f"https://cover/{track_id}"},
        "contributors": [{"id": 500_000 + track_id, "name": f"Artist {track_id}"}],
    }


def _gw_song(track: dict) -> dict:
    """The gw playlist-page shape of a ``_raw_track`` (artists inline)."""
    song = {
        "SNG_TITLE": track["title"],
        "ART_ID": str(track["artist"]["id"]),
        "ART_NAME": track["artist"]["name"],
        "ARTISTS": [{"ART_ID": str(c["id"]), "ART_NAME": c["name"], "ROLE_ID": "0"} for c in track["contributors"]],
        "ALB_ID": str(track["album"]["id"]),
        "ALB_TITLE": track["album"]["title"],
        "DURATION": str(track["duration"]),
        "RIGHTS": {"STREAM_SUB_AVAILABLE": True} if track["readable"] else {},
    }
    if "id" in track:
        song["SNG_ID"] = str(track["id"])
    return song


def _playlist(playlist_id: int, user: str, title: str = "Chill") -> dict:
    return {"id": playlist_id, "title": title, "user": {"id": playlist_id, "name": user}}


def _tracks(playlist_id: int, count: int) -> list[dict]:
    return [_raw_track(playlist_id * 1000 + index) for index in range(count)]


def _interleaved_ids(*lists: list[dict]) -> list[str]:
    """Playlist order across lists: first of each, then second of each, ..."""
    return [
        str(items[position]["id"])
        for position in range(max(len(items) for items in lists))
        for items in lists
        if position < len(items)
    ]


class FakeDeezerData:
    """Deezer data-layer stand-in: playlist search and playlist track pages.

    Unknown search queries and any other public request fail the test, so the
    draw logic in ``deezer_discovery`` runs against exactly these playlists.
    """

    def __init__(self, searches: dict[str, list[dict]], playlists: dict[int, list[dict] | dict]):
        self.searches = searches
        self.playlists = playlists
        self.search_calls: list[tuple[str, str, int]] = []
        self.get_calls: list[str] = []

    def search_items(self, query: str, entity: str, *, limit: int) -> list[dict]:
        self.search_calls.append((query, entity, limit))
        if entity != "playlist":
            raise AssertionError(f"unexpected Deezer {entity} search for {query!r}")
        if query not in self.searches:
            raise AssertionError(f"unexpected Deezer playlist search for {query!r}")
        return deepcopy(self.searches[query])

    def playlist_songs(self, playlist_id: str, nb: int = 100, lang: str = "de") -> list[dict]:
        """gw ``deezer.pagePlaylist`` stand-in: the playlist's tracks as gw songs."""
        self.get_calls.append(_editorial_fetch(int(playlist_id)))
        if nb != 100:
            raise AssertionError(f"unexpected playlist page size {nb}")
        source = self.playlists[int(playlist_id)]
        if isinstance(source, dict):
            raise deezer.DeezerApiException(
                f"deezer.pagePlaylist for {playlist_id} returned no SONGS.data list"
            )
        return [_gw_song(track) for track in source]

    def searched(self) -> list[str]:
        return [query for query, _entity, _limit in self.search_calls]


def _fresh_tag_pool_cache() -> singleflight_cache.SingleFlightTtlCache[str, list[dict]]:
    return singleflight_cache.SingleFlightTtlCache[str, list[dict]](
        ttl_seconds=3600, max_entries=64, max_inflight=4,
    )


class DeezerDataTestCase(unittest.TestCase):
    def use_deezer_data(self, fake: FakeDeezerData) -> None:
        self.tag_pool_cache = _fresh_tag_pool_cache()
        for patcher in (
            patch.object(dc, "_search_items", side_effect=fake.search_items),
            patch.object(deezer, "get_playlist_songs", side_effect=fake.playlist_songs),
            # Pools need no public request at all (no per-track enrichment, no
            # album record types); any request is a regression, never network.
            patch.object(dc, "_public_get", side_effect=AssertionError("unexpected public Deezer request")),
            patch.object(deezer_discovery, "_tag_pool_cache", self.tag_pool_cache),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)


def _date_on(year: int, month: int, day: int) -> type[date]:
    class FixedDate(date):
        @classmethod
        def today(cls) -> date:
            return cls(year, month, day)

    return FixedDate


class ProviderFakesTestCase(unittest.TestCase):
    def use_providers(self, lastfm: FakeLastfm, deezer: FakeDeezer) -> None:
        for patcher in (
            patch.object(recommend, "LASTFM_API_KEY", "test-key"),
            patch.object(lastfm_client.requests, "get", side_effect=lastfm),
            patch.object(dc, "search_tracks_public", side_effect=deezer),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)


class TagTrackDrawTests(ProviderFakesTestCase):
    seed = "home-mix:chill:2026-11-18:user:7"

    def draw(self, seed: str | None = None) -> list[str]:
        tracks = recommend.tag_track_draw(["chill", "relax"], 30, seed=seed or self.seed)
        return [track["id"] for track in tracks]

    def draw_order(self, pool: int = 200) -> list[str]:
        return recommend._draw_order([_query(index) for index in range(pool)], self.seed)

    def test_draw_order_is_fixed_by_the_seed_text_in_every_process(self) -> None:
        # Pinned literal: a per-process salt (like `hash()`) or the global RNG
        # could not reproduce it.
        self.assertEqual(
            recommend._draw_order(["a", "b", "c", "d", "e", "b"], "seed"),
            ["a", "e", "d", "c", "b"],
        )
        self.assertNotEqual(
            recommend._draw_order(["a", "b", "c", "d", "e"], "other seed"),
            ["a", "e", "d", "c", "b"],
        )

    def test_one_pool_fetch_and_exactly_limit_resolves_without_misses(self) -> None:
        lastfm, deezer = FakeLastfm({"chill": 500}), FakeDeezer()
        self.use_providers(lastfm, deezer)

        ids = self.draw()

        self.assertEqual(len(lastfm.calls), 1)
        self.assertEqual(lastfm.calls[0]["method"], "tag.gettoptracks")
        self.assertEqual(lastfm.calls[0]["tag"], "chill")
        self.assertEqual(lastfm.calls[0]["limit"], recommend.TAG_DRAW_POOL_SIZE)
        self.assertEqual(recommend.TAG_DRAW_POOL_SIZE, 200)
        expected = self.draw_order()[:30]
        self.assertCountEqual(deezer.calls, expected)
        self.assertEqual(ids, [_track_id(query) for query in expected])
        self.assertEqual(len(set(ids)), 30)
        # A draw from the pool, not the tag's top 30 that every listener got.
        self.assertNotEqual(set(ids), {_track_id(_query(index)) for index in range(30)})
        self.assertTrue(any(int(query.split()[1]) >= 100 for query in expected))

    def test_same_seed_repeats_the_same_tracks_in_the_same_order(self) -> None:
        self.use_providers(FakeLastfm({"chill": 200}), FakeDeezer())
        self.assertEqual(self.draw(), self.draw())

    def test_other_day_and_other_user_draw_other_tracks(self) -> None:
        self.use_providers(FakeLastfm({"chill": 200}), FakeDeezer())
        today = self.draw("home-mix:chill:2026-11-18:user:7")
        tomorrow = self.draw("home-mix:chill:2026-11-19:user:7")
        other_user = self.draw("home-mix:chill:2026-11-18:user:8")
        for other in (tomorrow, other_user):
            self.assertEqual(len(other), 30)
            self.assertNotEqual(set(other), set(today))
        self.assertNotEqual(set(tomorrow), set(other_user))

    def test_misses_and_duplicate_hits_are_backfilled_in_draw_order(self) -> None:
        order = self.draw_order()
        deezer = FakeDeezer(
            misses={order[3], order[10]},
            same_track={order[5]: order[4]},
        )
        self.use_providers(FakeLastfm({"chill": 200}), deezer)

        ids = self.draw()

        self.assertEqual(
            ids,
            [_track_id(query) for index, query in enumerate(order[:33]) if index not in (3, 5, 10)],
        )
        self.assertEqual(len(ids), 30)
        self.assertEqual(len(set(ids)), 30)
        self.assertCountEqual(deezer.calls, order[:33])

    def test_resolve_attempts_stop_at_the_cap_and_return_a_shorter_mix(self) -> None:
        order = self.draw_order()
        deezer = FakeDeezer(misses=set(order[:20]))
        self.use_providers(FakeLastfm({"chill": 200}), deezer)

        ids = self.draw()

        cap = 30 + recommend.TAG_DRAW_SPARE_RESOLVES
        self.assertEqual(cap, 40)
        self.assertCountEqual(deezer.calls, order[:cap])
        self.assertEqual(ids, [_track_id(query) for query in order[20:cap]])

    def test_pool_smaller_than_the_mix_returns_the_whole_pool(self) -> None:
        lastfm, deezer = FakeLastfm({"chill": 12}), FakeDeezer()
        self.use_providers(lastfm, deezer)

        ids = self.draw()

        self.assertEqual(ids, [_track_id(query) for query in self.draw_order(12)])
        self.assertEqual(len(ids), 12)
        self.assertEqual(len(lastfm.calls), 1)
        self.assertEqual(len(deezer.calls), 12)

    def test_a_name_leaving_the_pool_keeps_the_rest_of_the_draw(self) -> None:
        order = self.draw_order()
        dropped = order[7]
        index = int(dropped.split()[1])
        payload = {"tracks": {"track": [
            {"name": f"Title {i}", "artist": {"name": f"Artist {i}"}}
            for i in range(200) if i != index
        ]}}
        self.use_providers(FakeLastfm({"chill": payload}), FakeDeezer())

        ids = self.draw()

        self.assertEqual(
            ids,
            [_track_id(query) for query in order[:31] if query != dropped],
        )

    def test_empty_first_tag_uses_the_next_tag_like_tag_top_tracks(self) -> None:
        lastfm, deezer = FakeLastfm({"chill": 0, "relax": 200}), FakeDeezer()
        self.use_providers(lastfm, deezer)

        ids = self.draw()

        self.assertEqual([call["tag"] for call in lastfm.calls], ["chill", "relax"])
        self.assertEqual([call["limit"] for call in lastfm.calls], [200, 200])
        self.assertEqual(ids, [_track_id(query) for query in self.draw_order()[:30]])

    def test_first_tag_without_playable_tracks_uses_the_next_tag(self) -> None:
        lastfm = FakeLastfm({"chill": {"tracks": {"track": [
            {"name": "Unplayable", "artist": {"name": "Nobody"}},
        ]}}, "relax": 200})
        deezer = FakeDeezer(misses={"Nobody Unplayable"})
        self.use_providers(lastfm, deezer)

        self.assertEqual(len(self.draw()), 30)
        self.assertEqual([call["tag"] for call in lastfm.calls], ["chill", "relax"])
        self.assertEqual(len(deezer.calls), 31)

    def test_real_empty_pools_are_an_explicit_empty_result_without_deezer_calls(self) -> None:
        lastfm, deezer = FakeLastfm({"chill": 0, "relax": 0}), FakeDeezer()
        self.use_providers(lastfm, deezer)

        self.assertEqual(self.draw(), [])
        self.assertEqual(recommend.tag_top_tracks(["chill", "relax"], 30), [])
        self.assertEqual(deezer.calls, [])

    def test_malformed_or_failed_pool_is_a_lastfm_error_not_an_empty_mix(self) -> None:
        payloads = [
            {},
            {"tracks": None},
            {"tracks": {}},
            {"tracks": {"track": None}},
            {"tracks": {"track": ["broken"]}},
            {"tracks": {"track": [{"name": "Title without artist"}]}},
            {"tracks": {"track": [{"name": "", "artist": {"name": "Artist"}}]}},
            {"error": 29, "message": "Rate limit exceeded"},
        ]
        for payload in payloads:
            with self.subTest(payload=payload):
                deezer = FakeDeezer()
                with (
                    patch.object(recommend, "LASTFM_API_KEY", "test-key"),
                    patch.object(lastfm_client.requests, "get", side_effect=FakeLastfm({"chill": payload, "relax": 200})),
                    patch.object(dc, "search_tracks_public", side_effect=deezer),
                ):
                    with self.assertRaisesRegex(LastfmError, "chill"):
                        self.draw()
                self.assertEqual(deezer.calls, [])

    def test_deezer_failure_propagates(self) -> None:
        failure = dc.DeezerClientError("search upstream unavailable")
        self.use_providers(FakeLastfm({"chill": 200}), FakeDeezer())
        with patch.object(dc, "search_tracks_public", side_effect=failure):
            with self.assertRaises(discovery.DiscoveryError) as caught:
                self.draw()
        self.assertIn(failure, caught.exception.failures)

    def test_unconfigured_lastfm_is_empty_without_provider_calls(self) -> None:
        lastfm, deezer = FakeLastfm({"chill": 200}), FakeDeezer()
        self.use_providers(lastfm, deezer)
        with patch.object(recommend, "LASTFM_API_KEY", ""):
            self.assertEqual(self.draw(), [])
        self.assertEqual(lastfm.calls, [])
        self.assertEqual(deezer.calls, [])

    def test_missing_seed_and_impossible_bounds_are_rejected(self) -> None:
        lastfm, deezer = FakeLastfm({"chill": 200}), FakeDeezer()
        self.use_providers(lastfm, deezer)
        with self.assertRaisesRegex(ValueError, "seed"):
            recommend.tag_track_draw(["chill"], 30, seed=" ")
        for bounds in (
            {"limit": 0},
            {"limit": 30, "pool_size": 29},
            {"limit": 30, "spare_resolves": -1},
        ):
            with self.subTest(bounds=bounds):
                with self.assertRaisesRegex(ValueError, "bounds"):
                    recommend.tag_track_draw(["chill"], seed=self.seed, **bounds)
        self.assertEqual(lastfm.calls, [])


class UnchangedTagTopTracksTests(ProviderFakesTestCase):
    def test_tag_top_tracks_still_resolves_the_top_names_in_lastfm_order(self) -> None:
        lastfm, deezer = FakeLastfm({"chill": 500}), FakeDeezer()
        self.use_providers(lastfm, deezer)

        tracks = recommend.tag_top_tracks(["chill", "relax"], 30)

        self.assertEqual(len(lastfm.calls), 1)
        self.assertEqual(lastfm.calls[0]["tag"], "chill")
        self.assertEqual(lastfm.calls[0]["limit"], 30)
        self.assertEqual([track["id"] for track in tracks], [_track_id(_query(index)) for index in range(30)])
        self.assertCountEqual(deezer.calls, [_query(index) for index in range(30)])


def _editorial_fetch(playlist_id: int) -> str:
    return f"/playlist/{playlist_id}/tracks?limit=100"


def _chill_data() -> FakeDeezerData:
    """A user playlist ranked first, then four editorial ones (only three are used)."""
    return FakeDeezerData(
        searches={
            "chill": [
                _playlist(900, "Max Mustermann"),
                _playlist(101, EDITOR),
                _playlist(102, "Yannick - Deezer Deutschland Editor"),
                _playlist(103, "Laeti - Deezer Pop Editor"),
                _playlist(104, EDITOR),
            ],
            "relax": [],
            # The discover shelf's party fallback finds nothing here.
            "party": [],
            "dance": [],
        },
        playlists={
            900: _tracks(900, 20),
            101: _tracks(101, 70),
            102: _tracks(102, 70),
            103: _tracks(103, 70),
            104: _tracks(104, 70),
        },
    )


_CHILL_POOL = _interleaved_ids(_tracks(101, 70), _tracks(102, 70), _tracks(103, 70))
# The first five of the chill draw for "home-mix:chill:2026-11-18:user:7".
PINNED_DRAW = ["103055", "102037", "101039", "103048", "101002"]
_CHILL_FETCHES = [_editorial_fetch(101), _editorial_fetch(102), _editorial_fetch(103)]


class MoodRouteTests(DeezerDataTestCase):
    def test_mood_route_returns_the_first_forty_in_editorial_playlist_order(self) -> None:
        first_list, second_list = _tracks(101, 30), _tracks(102, 30)
        second_list[0] = deepcopy(first_list[0])  # in both playlists: kept once
        second_list[2]["readable"] = False  # no stream rights, no FALLBACK: skipped
        data = FakeDeezerData(
            searches={"chill": [
                _playlist(900, "Max Mustermann"),
                _playlist(101, EDITOR),
                _playlist(102, "Yannick - Deezer Deutschland Editor"),
            ]},
            playlists={900: _tracks(900, 20), 101: first_list, 102: second_list},
        )
        self.use_deezer_data(data)

        first = home.mood("chill", user=None, db=None)
        second = home.mood("chill", user=None, db=None)

        # Interleaved over each playlist's streamable tracks, duplicates kept once.
        streamable = [track for track in second_list if track["readable"]]
        expected = list(dict.fromkeys(_interleaved_ids(first_list, streamable)))
        self.assertEqual(expected[:6], ["101000", "101001", "102001", "101002", "102003", "101003"])
        self.assertNotIn("102002", expected)
        self.assertEqual([track["id"] for track in first], expected[:40])
        self.assertEqual(first[0]["artist"], "Artist 101000")
        self.assertEqual(first[0]["artists"], [{"id": "601000", "name": "Artist 101000"}])
        self.assertEqual(second, first)
        # Only the editors' playlists are read, and the pool is cached.
        self.assertEqual(data.searched(), ["chill"])
        self.assertEqual(data.get_calls, [_editorial_fetch(101), _editorial_fetch(102)])


class ChillMixShelfTests(DeezerDataTestCase):
    def setUp(self) -> None:
        self.data = _chill_data()
        self.use_deezer_data(self.data)
        for patcher in (
            # No listening history: the chill job is the only provider job.
            patch.object(home, "_user_seed_tracks", return_value=[]),
            patch.object(home, "_user_top_artists", return_value=[]),
            # Nothing hidden: these tests are about the shared chill draw.
            patch.object(home, "hidden_sets", return_value=HiddenSets()),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def chill_ids(self, user: object | None, day: tuple[int, int, int]) -> list[str]:
        with patch.object(home, "date", _date_on(*day)):
            shelves = home._build_mixes(user, object(), hidden_artist_ids=frozenset())
        self.assertEqual([shelf.key for shelf in shelves], ["chill"])
        self.assertEqual(shelves[0].title, "Entspannt am Abend")
        return [track.id for track in shelves[0].tracks]

    def test_seed_names_the_day_and_the_listener(self) -> None:
        day = date(2026, 11, 18)
        self.assertEqual(
            home._chill_draw_seed(SimpleNamespace(id=7), day),
            "home-mix:chill:2026-11-18:user:7",
        )
        self.assertEqual(home._chill_draw_seed(None, day), "home-mix:chill:2026-11-18:anon")
        with self.assertRaisesRegex(RuntimeError, "user.id is None"):
            home._chill_draw_seed(SimpleNamespace(id=None), day)

    def test_draw_is_fixed_by_the_seed_text_in_every_process(self) -> None:
        # Pinned literal: a per-process salt (like `hash()`) or the global RNG
        # could not reproduce it.
        seed = "home-mix:chill:2026-11-18:user:7"
        drawn = [track["id"] for track in deezer_discovery.mood_tracks(["chill", "relax"], 5, seed=seed)]
        self.assertEqual(drawn, PINNED_DRAW)
        other = [track["id"] for track in deezer_discovery.mood_tracks(["chill", "relax"], 5, seed="other seed")]
        self.assertNotEqual(other, PINNED_DRAW)

    def test_rebuild_on_the_same_day_keeps_the_users_thirty_tracks(self) -> None:
        user = SimpleNamespace(id=7)
        first = self.chill_ids(user, (2026, 11, 18))
        second = self.chill_ids(user, (2026, 11, 18))

        self.assertEqual(len(first), 30)
        self.assertEqual(len(set(first)), 30)
        self.assertEqual(second, first)
        # A draw from the three editorial playlists, not the user playlist the
        # search ranked first, not a fourth editorial playlist, and not just
        # the editors' top 30 that every listener would get.
        self.assertLessEqual(set(first), set(_CHILL_POOL))
        self.assertNotEqual(set(first), set(_CHILL_POOL[:30]))
        self.assertTrue(any(int(track_id) % 1000 >= 30 for track_id in first))
        # The pool is fetched once; the rebuild draws from the cached pool.
        self.assertEqual(self.data.searched().count("chill"), 1)
        self.assertEqual(self.data.get_calls, _CHILL_FETCHES)

    def test_next_day_and_other_user_get_other_tracks(self) -> None:
        today = self.chill_ids(SimpleNamespace(id=7), (2026, 11, 18))
        tomorrow = self.chill_ids(SimpleNamespace(id=7), (2026, 11, 19))
        other_user = self.chill_ids(SimpleNamespace(id=8), (2026, 11, 18))

        self.assertEqual(len(tomorrow), 30)
        self.assertEqual(len(other_user), 30)
        self.assertNotEqual(set(tomorrow), set(today))
        self.assertNotEqual(set(other_user), set(today))
        self.assertNotEqual(set(tomorrow), set(other_user))

    def test_signed_out_visitors_share_one_daily_draw(self) -> None:
        first = self.chill_ids(None, (2026, 11, 18))
        second = self.chill_ids(None, (2026, 11, 18))
        tomorrow = self.chill_ids(None, (2026, 11, 19))
        signed_in = self.chill_ids(SimpleNamespace(id=7), (2026, 11, 18))

        self.assertEqual(len(first), 30)
        self.assertEqual(second, first)
        self.assertNotEqual(set(tomorrow), set(first))
        self.assertNotEqual(set(signed_in), set(first))

    def test_tag_without_editorial_playlists_uses_the_next_tag(self) -> None:
        self.data.searches["chill"] = [_playlist(900, "Max Mustermann")]
        self.data.searches["relax"] = [_playlist(201, EDITOR, "Relax")]
        self.data.playlists[201] = _tracks(201, 50)

        ids = self.chill_ids(SimpleNamespace(id=7), (2026, 11, 18))

        self.assertEqual(len(ids), 30)
        self.assertLessEqual(set(ids), {str(201_000 + index) for index in range(50)})
        self.assertEqual(self.data.searched()[:2], ["chill", "relax"])
        self.assertEqual(self.data.get_calls, [_editorial_fetch(201)])

    def test_real_empty_pools_omit_the_shelf(self) -> None:
        # "chill" only has a user playlist, "relax" nothing at all.
        self.data.searches["chill"] = [_playlist(900, "Max Mustermann")]
        with patch.object(home, "_chart_tracks", return_value=[]) as chart:
            self.assertEqual(home._build_mixes(SimpleNamespace(id=7), object(), hidden_artist_ids=frozenset()), [])
        chart.assert_called_once_with(0)
        self.assertEqual(self.data.searched(), ["chill", "relax", "party", "dance"])
        self.assertEqual(self.data.get_calls, [])

    def test_malformed_pool_fails_the_mixes_request_and_is_not_cached(self) -> None:
        def page_without_data(data: FakeDeezerData) -> None:
            data.playlists[102] = {"data": None}

        def track_without_id(data: FakeDeezerData) -> None:
            del data.playlists[101][5]["id"]

        def hit_without_user_name(data: FakeDeezerData) -> None:
            data.searches["chill"][1]["user"] = {"id": 1}

        def editor_playlist_without_id(data: FakeDeezerData) -> None:
            data.searches["chill"][1]["id"] = None

        cases = [
            (page_without_data, "Playlist 102: deezer.pagePlaylist for 102 returned no SONGS.data list"),
            (track_without_id, "Deezer gw song None: gw song has no valid SNG_ID"),
            (hit_without_user_name, "Deezer playlist search for 'chill': data[1] has no valid user.name"),
            (editor_playlist_without_id, "Deezer playlist search for 'chill': data[1] has no playlist id"),
        ]
        user = SimpleNamespace(id=7, created_at=datetime(2026, 1, 1))
        for corrupt, message in cases:
            with self.subTest(case=corrupt.__name__):
                data = _chill_data()
                corrupt(data)
                mixes_cache = singleflight_cache.SingleFlightTtlCache[str, list[home.Shelf]](
                    ttl_seconds=3600, max_entries=4, max_inflight=2,
                )
                tag_cache = _fresh_tag_pool_cache()
                with (
                    patch.object(dc, "_search_items", side_effect=data.search_items),
                    patch.object(deezer, "get_playlist_songs", side_effect=data.playlist_songs),
                    patch.object(deezer_discovery, "_tag_pool_cache", tag_cache),
                    patch.object(home, "_mixes_cache", mixes_cache),
                ):
                    with self.assertRaises(HTTPException) as caught:
                        home.mixes(user, object())
                    self.assertEqual(caught.exception.status_code, 500)
                    self.assertIn(f"chill: {message}", caught.exception.detail)
                    self.assertFalse(mixes_cache.cache)
                    self.assertNotIn("chill", tag_cache.cache)
                    # The broken tag is not skipped in favour of the next one.
                    self.assertNotIn("relax", data.searched())

                    healthy = _chill_data()
                    data.searches, data.playlists = healthy.searches, healthy.playlists
                    shelves = home.mixes(user, object())
                    self.assertEqual([shelf.key for shelf in shelves], ["chill"])
                    self.assertEqual(len(shelves[0].tracks), 30)
                    self.assertIn("chill", tag_cache.cache)


if __name__ == "__main__":
    unittest.main()
