from __future__ import annotations

import threading
import time
import unittest
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.routers import home
from app.services import deezer_client as dc
from app.services import singleflight_cache
from app.services.hidden_recommendations import HiddenSets

_CREATED_AT = datetime(2026, 1, 1, 12, 0)


def _fake_user(id: int) -> SimpleNamespace:
    return SimpleNamespace(id=id, created_at=_CREATED_AT)


def _owner(id: int) -> tuple[int, datetime, int]:
    return (id, _CREATED_AT, home._personal_cache_generations.get(id, 0))


class ChartCollectionsTests(unittest.TestCase):
    def setUp(self) -> None:
        with home._charts_collections_cache.lock:
            home._charts_collections_cache.cache.clear()
        self.addCleanup(home._charts_collections_cache.cache.clear)

    def test_serves_repeat_requests_from_cache_and_never_caches_failures(self) -> None:
        calls: list[int] = []

        def failing(chart_id: int) -> list[dict]:
            calls.append(chart_id)
            raise dc.DeezerClientError(f"upstream {chart_id} unavailable")

        with patch.object(home, "_chart_tracks", side_effect=failing):
            with self.assertRaises(HTTPException):
                home.charts_collections()
        self.assertEqual(len(calls), len(home._CHART_COLLECTIONS))

        calls.clear()

        def chart_tracks(chart_id: int) -> list[dict]:
            calls.append(chart_id)
            return [{"id": str(chart_id), "title": str(chart_id)}]

        with patch.object(home, "_chart_tracks", side_effect=chart_tracks):
            first = home.charts_collections()
            second = home.charts_collections()

        self.assertEqual(len(calls), len(home._CHART_COLLECTIONS))
        self.assertEqual([s.key for s in first], [s.key for s in second])
    def test_fetches_all_charts_concurrently_and_keeps_curated_order(self) -> None:
        chart_ids = [int(chart["id"]) for chart in home._CHART_COLLECTIONS]
        started = threading.Barrier(len(chart_ids) + 1)
        releases = {chart_id: threading.Event() for chart_id in chart_ids}
        completed = {chart_id: threading.Event() for chart_id in chart_ids}

        def chart_tracks(chart_id: int) -> list[dict]:
            started.wait(timeout=3)
            self.assertTrue(releases[chart_id].wait(timeout=3))
            completed[chart_id].set()
            if chart_id == chart_ids[2]:
                return []
            return [{"id": str(chart_id), "title": str(chart_id)}]

        with patch.object(home, "_chart_tracks", side_effect=chart_tracks):
            with ThreadPoolExecutor(max_workers=1) as caller:
                result = caller.submit(home.charts_collections)
                started.wait(timeout=3)  # Every lookup has started before one can finish.
                for chart_id in reversed(chart_ids):
                    releases[chart_id].set()
                    self.assertTrue(completed[chart_id].wait(timeout=3))
                shelves = result.result(timeout=3)

        self.assertEqual(
            [shelf.key for shelf in shelves],
            [chart["key"] for chart in home._CHART_COLLECTIONS if chart["id"] != chart_ids[2]],
        )
        self.assertEqual(
            [shelf.tracks[0].id for shelf in shelves],
            [str(chart_id) for chart_id in chart_ids if chart_id != chart_ids[2]],
        )

    def test_collects_all_upstream_failures_and_never_returns_partial_shelves(self) -> None:
        def chart_tracks(chart_id: int) -> list[dict]:
            if chart_id in (132, 152):
                raise dc.DeezerClientError(f"upstream {chart_id} unavailable")
            return [{"id": str(chart_id)}]

        with patch.object(home, "_chart_tracks", side_effect=chart_tracks):
            with self.assertRaises(HTTPException) as caught:
                home.charts_collections()

        self.assertEqual(caught.exception.status_code, 500)
        self.assertIn("2 of 5 charts", caught.exception.detail)
        self.assertIn("chart 132: upstream 132 unavailable", caught.exception.detail)
        self.assertIn("chart 152: upstream 152 unavailable", caught.exception.detail)

    def test_chart_payload_requires_tracks_data_list(self) -> None:
        malformed = [None, {}, {"tracks": None}, {"tracks": {}},
                     {"tracks": {"data": None}}, {"tracks": {"data": [None]}}]
        for payload in malformed:
            with self.subTest(payload=payload):
                with (
                    patch.object(dc, "_public_get", return_value=payload),
                    patch.object(dc, "normalize_public_tracks") as normalize,
                ):
                    with self.assertRaisesRegex(dc.DeezerClientError, "Chart 132"):
                        home._chart_tracks(132)
                    normalize.assert_not_called()

    def test_real_empty_chart_is_valid(self) -> None:
        with patch.object(dc, "_public_get", return_value={"tracks": {"data": []}}):
            self.assertEqual(home._chart_tracks(132), [])


class CountingFuture(Future[list[home.Shelf]]):
    entered = 0
    entered_lock = threading.Lock()
    all_waiting = threading.Event()

    def result(self, timeout: float | None = None) -> list[home.Shelf]:
        with self.entered_lock:
            type(self).entered += 1
            if type(self).entered == 2:
                type(self).all_waiting.set()
        return super().result(timeout)


class MixesSingleFlightTests(unittest.TestCase):
    def setUp(self) -> None:
        # Nothing hidden; the per-user filter is covered by test_hidden_recommendations.
        self.enterContext(patch.object(home, "hidden_sets", return_value=HiddenSets()))
        with home._mixes_cache.lock:
            home._mixes_cache.cache.clear()
            home._mixes_cache.inflight.clear()
        CountingFuture.entered = 0
        CountingFuture.all_waiting.clear()

    def tearDown(self) -> None:
        with home._mixes_cache.lock:
            home._mixes_cache.cache.clear()
            home._mixes_cache.inflight.clear()

    def test_same_user_builds_once_and_uses_only_leader_db(self) -> None:
        entered = threading.Event()
        release = threading.Event()
        calls: list[object] = []
        shelf = home.Shelf(key="mix", title="Mix", tracks=[])

        def build(_user: object, db: object, **_kwargs: object) -> list[home.Shelf]:
            calls.append(db)
            entered.set()
            self.assertTrue(release.wait(timeout=3))
            return [shelf]

        with (
            patch.object(singleflight_cache, "Future", CountingFuture),
            patch.object(home, "_build_mixes", side_effect=build),
            ThreadPoolExecutor(max_workers=3) as pool,
        ):
            dbs = [Session() for _ in range(3)]
            leader = pool.submit(home.mixes, _fake_user(7), dbs[0])
            self.assertTrue(entered.wait(timeout=3))
            waiters = [pool.submit(home.mixes, _fake_user(7), db) for db in dbs[1:]]
            self.assertTrue(CountingFuture.all_waiting.wait(timeout=3))
            release.set()
            self.assertEqual(leader.result(timeout=3), [shelf])
            self.assertEqual([future.result(timeout=3) for future in waiters], [[shelf], [shelf]])

        self.assertEqual(calls, [dbs[0]])

    def test_different_users_build_independently(self) -> None:
        barrier = threading.Barrier(3)

        def build(user: object, _db: object, **_kwargs: object) -> list[home.Shelf]:
            barrier.wait(timeout=3)
            return [home.Shelf(key=str(user.id), title="Mix", tracks=[])]

        with (
            patch.object(home, "_build_mixes", side_effect=build),
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            one = pool.submit(home.mixes, _fake_user(1), Session())
            two = pool.submit(home.mixes, _fake_user(2), Session())
            barrier.wait(timeout=3)
            self.assertEqual(one.result(timeout=3)[0].key, "1")
            self.assertEqual(two.result(timeout=3)[0].key, "2")

    def test_failure_reaches_waiters_and_next_request_retries(self) -> None:
        entered = threading.Event()
        release = threading.Event()
        failure = ValueError("mix build failed")
        calls = 0

        def build(_user: object, _db: object, **_kwargs: object) -> list[home.Shelf]:
            nonlocal calls
            calls += 1
            if calls == 1:
                entered.set()
                self.assertTrue(release.wait(timeout=3))
                raise failure
            return []

        with (
            patch.object(singleflight_cache, "Future", CountingFuture),
            patch.object(home, "_build_mixes", side_effect=build),
            ThreadPoolExecutor(max_workers=3) as pool,
        ):
            leader = pool.submit(home.mixes, _fake_user(7), Session())
            self.assertTrue(entered.wait(timeout=3))
            waiters = [pool.submit(home.mixes, _fake_user(7), Session()) for _ in range(2)]
            self.assertTrue(CountingFuture.all_waiting.wait(timeout=3))
            release.set()
            for pending in [leader, *waiters]:
                with self.assertRaises(ValueError) as caught:
                    pending.result(timeout=3)
                self.assertIs(caught.exception, failure)
            self.assertEqual(home.mixes(_fake_user(7), Session()), [])

        self.assertEqual(calls, 2)

    def test_ttl_starts_when_build_completes(self) -> None:
        clock = [100.0]
        calls = 0

        def build(_user: object, _db: object, **_kwargs: object) -> list[home.Shelf]:
            nonlocal calls
            calls += 1
            clock[0] = 200.0 if calls == 1 else clock[0]
            return [home.Shelf(key=str(calls), title="Mix", tracks=[])]

        with (
            patch.object(home._mixes_cache, "_clock", lambda: clock[0]),
            patch.object(home, "_build_mixes", side_effect=build),
        ):
            user = _fake_user(7)
            self.assertEqual(home.mixes(user, Session())[0].key, "1")
            clock[0] = 200.0 + home._MIXES_TTL_SEC - 1
            self.assertEqual(home.mixes(user, Session())[0].key, "1")
            clock[0] = 200.0 + home._MIXES_TTL_SEC + 1
            self.assertEqual(home.mixes(user, Session())[0].key, "2")

        self.assertEqual(calls, 2)

    def test_cache_evicts_oldest_entry_at_limit(self) -> None:
        now = time.monotonic()
        with home._mixes_cache.lock:
            for index in range(home._MIXES_CACHE_MAX):
                home._mixes_cache.cache[(_owner(index), frozenset(), home.date.today())] = (now - 256 + index, [])

        with patch.object(home, "_build_mixes", return_value=[]):
            home.mixes(_fake_user(999), Session())

        with home._mixes_cache.lock:
            self.assertEqual(len(home._mixes_cache.cache), home._MIXES_CACHE_MAX)
            self.assertNotIn((_owner(0), frozenset(), home.date.today()), home._mixes_cache.cache)
            self.assertIn((_owner(1), frozenset(), home.date.today()), home._mixes_cache.cache)
            self.assertIn((_owner(999), frozenset(), home.date.today()), home._mixes_cache.cache)


class PersonalizedDiscoveryConcurrencyTests(unittest.TestCase):
    def setUp(self) -> None:
        self.enterContext(patch.object(home, "hidden_sets", return_value=HiddenSets()))

    def test_mix_database_reads_finish_on_caller_thread_before_provider_fanout(self) -> None:
        caller_thread = threading.get_ident()
        user, db = _fake_user(7), Session()
        reads: list[str] = []
        started: list[str] = []
        started_lock = threading.Lock()
        # weekly + chill + two artist rails, plus the observer below.
        all_started = threading.Barrier(5)

        def seed_tracks(actual_db: object, actual_user: object) -> list[str]:
            self.assertEqual(threading.get_ident(), caller_thread)
            self.assertIs(actual_db, db)
            self.assertIs(actual_user, user)
            reads.append("tracks")
            return ["101", "102", "103", "104"]

        def top_artists(
            actual_db: object, actual_user: object, *, hidden_artist_ids: frozenset[str],
        ) -> list[tuple[str, str]]:
            self.assertEqual(threading.get_ident(), caller_thread)
            self.assertIs(actual_db, db)
            self.assertIs(actual_user, user)
            self.assertEqual(hidden_artist_ids, frozenset())
            reads.append("artists")
            return [("A", "1"), ("B", "2"), ("C", "3")]

        def provider_started(name: str) -> None:
            self.assertNotEqual(threading.get_ident(), caller_thread)
            self.assertEqual(reads, ["tracks", "artists"])
            with started_lock:
                started.append(name)
            all_started.wait(timeout=3)

        def track_mix_pool(deezer_ids: list[str]) -> list[dict]:
            self.assertEqual(deezer_ids, ["101", "102", "103"])
            provider_started("weekly")
            return [
                {"id": "weekly-101"}, {"id": "weekly-shared"},
                {"id": "weekly-shared"}, {"id": "weekly-102"},
            ]

        def chill_draw(tags: list[str], limit: int, *, seed: str | None = None) -> list[dict]:
            self.assertEqual(tags, home._MOODS["chill"])
            self.assertEqual(limit, 30)
            self.assertRegex(seed, r"^home-mix:chill:\d{4}-\d{2}-\d{2}:user:7$")
            provider_started("chill")
            return [{"id": "chill"}]

        def related(artist_id: str) -> list[dict]:
            provider_started(f"artist-{artist_id}")
            return [{"id": "discovery-shared"}, {"id": f"discovery-{artist_id}"}]

        with (
            patch.object(home, "_user_seed_tracks", side_effect=seed_tracks),
            patch.object(home, "_user_top_artists", side_effect=top_artists),
            patch.object(home.deezer_discovery, "track_mix_pool", side_effect=track_mix_pool),
            patch.object(home.deezer_discovery, "mood_tracks", side_effect=chill_draw) as mood,
            patch.object(home.deezer_discovery, "related_artists_tracks", side_effect=related),
            patch.object(home, "_chart_tracks") as chart,
            patch.object(home, "_weekly_draw", side_effect=lambda pool, seed: pool),
            ThreadPoolExecutor(max_workers=1) as observer,
        ):
            rendezvous = observer.submit(all_started.wait, 3)
            shelves = home._build_mixes(user, db, hidden_artist_ids=frozenset())
            rendezvous.result(timeout=3)

        self.assertCountEqual(started, ["weekly", "chill", "artist-1", "artist-2"])
        self.assertEqual([shelf.key for shelf in shelves], ["weekly", "chill", "discover"])
        self.assertEqual(
            [track.id for track in shelves[0].tracks],
            ["weekly-101", "weekly-shared", "weekly-102"],
        )
        self.assertEqual([track.id for track in shelves[1].tracks], ["chill"])
        self.assertEqual(
            [track.id for track in shelves[2].tracks],
            ["discovery-shared", "discovery-1", "discovery-2"],
        )
        # Personal discovery succeeded, so neither the party fallback nor the chart runs.
        mood.assert_called_once()
        chart.assert_not_called()

    def test_artist_rails_load_concurrently_and_keep_source_order_after_empty_result(self) -> None:
        artists = [("A", "1"), ("B", "2"), ("C", "3")]
        started = threading.Barrier(4)
        releases = {artist_id: threading.Event() for _name, artist_id in artists}
        finished = {artist_id: threading.Event() for _name, artist_id in artists}

        def related(artist_id: str) -> list[dict]:
            started.wait(timeout=3)
            self.assertTrue(releases[artist_id].wait(3))
            finished[artist_id].set()
            if artist_id == "2":
                return []
            return [{"id": f"Similar {artist_id}"}, {"id": f"Similar {artist_id}"}]

        with (
            patch.object(home, "_user_top_artists", return_value=artists),
            patch.object(home.deezer_discovery, "related_artists_tracks", side_effect=related),
            ThreadPoolExecutor(max_workers=1) as caller,
        ):
            pending = caller.submit(home.because_you_listened, _fake_user(7), Session())
            try:
                started.wait(timeout=3)  # All three rails are in flight at once.
                for _name, artist_id in reversed(artists):
                    releases[artist_id].set()
                    self.assertTrue(finished[artist_id].wait(3))
            finally:
                for event in releases.values():
                    event.set()
            shelves = pending.result(timeout=3)

        self.assertEqual([shelf.key for shelf in shelves], ["byl-a", "byl-c"])
        self.assertEqual(
            [shelf.title for shelf in shelves],
            ["Weil du A gehört hast", "Weil du C gehört hast"],
        )
        self.assertEqual(
            [[track.id for track in shelf.tracks] for shelf in shelves],
            [["Similar 1"], ["Similar 3"]],
        )

    def test_artist_rails_report_every_failed_provider_and_return_no_partial_shelves(self) -> None:
        calls: list[str] = []
        calls_lock = threading.Lock()

        def related(artist_id: str) -> list[dict]:
            with calls_lock:
                calls.append(artist_id)
            if artist_id in ("1", "3"):
                raise dc.DeezerClientError(f"artist {artist_id} related unavailable")
            return [{"id": "partial-track"}]

        with (
            patch.object(home, "_user_top_artists", return_value=[("A", "1"), ("B", "2"), ("C", "3")]),
            patch.object(home.deezer_discovery, "related_artists_tracks", side_effect=related),
        ):
            with self.assertRaises(HTTPException) as caught:
                home.because_you_listened(_fake_user(7), Session())

        self.assertCountEqual(calls, ["1", "2", "3"])
        self.assertEqual(caught.exception.status_code, 500)
        self.assertIn("2 of 3", caught.exception.detail)
        self.assertIn("A: artist 1 related unavailable", caught.exception.detail)
        self.assertIn("C: artist 3 related unavailable", caught.exception.detail)

    def test_failed_mix_is_not_cached_and_next_call_retries(self) -> None:
        cache = singleflight_cache.SingleFlightTtlCache[str, list[home.Shelf]](
            ttl_seconds=3600, max_entries=4, max_inflight=2,
        )
        success = [home.Shelf(key="weekly", title="Mix", tracks=[])]
        with (
            patch.object(home, "_mixes_cache", cache),
            patch.object(
                home, "_build_mixes",
                side_effect=[dc.DeezerClientError("Deezer track mix failed"), success],
            ) as build,
        ):
            user = _fake_user(7)
            with self.assertRaises(HTTPException) as caught:
                home.mixes(user, Session())
            self.assertEqual(caught.exception.status_code, 500)
            self.assertIn("Deezer track mix failed", caught.exception.detail)
            self.assertFalse(cache.cache)
            self.assertFalse(cache.inflight)
            self.assertEqual(home.mixes(user, Session()), success)
            self.assertEqual(home.mixes(user, Session()), success)
        self.assertEqual(build.call_count, 2)

    def test_signed_out_personalization_does_not_read_database_seeds(self) -> None:
        with (
            patch.object(home, "_user_seed_tracks") as seeds,
            patch.object(home, "_user_top_artists") as artists,
            patch.object(home.deezer_discovery, "track_mix_pool") as weekly,
            patch.object(home.deezer_discovery, "related_artists_tracks") as related,
            patch.object(home.deezer_discovery, "mood_tracks", return_value=[]) as mood,
            patch.object(home, "_chart_tracks", return_value=[]) as chart,
        ):
            self.assertEqual(home.because_you_listened(None, Session()), [])
            self.assertEqual(home._build_mixes(None, Session(), hidden_artist_ids=frozenset()), [])
        seeds.assert_not_called()
        artists.assert_not_called()
        weekly.assert_not_called()
        related.assert_not_called()
        # Chill draw (shared anon seed) plus the party fallback for "Entdecke Neues".
        self.assertEqual(len(mood.call_args_list), 2)
        chill_call, party_call = mood.call_args_list
        self.assertEqual(chill_call.args, (home._MOODS["chill"], 30))
        self.assertRegex(chill_call.kwargs["seed"], r"^home-mix:chill:\d{4}-\d{2}-\d{2}:anon$")
        self.assertEqual(party_call.args, (home._MOODS["party"], 24))
        chart.assert_called_once_with(0)

    def test_no_artist_history_is_empty_without_provider_calls(self) -> None:
        with (
            patch.object(home, "_user_top_artists", return_value=[]),
            patch.object(home.deezer_discovery, "related_artists_tracks") as related,
        ):
            self.assertEqual(home.because_you_listened(_fake_user(7), Session()), [])
        related.assert_not_called()


class DeezerChartsAndGenresCacheTests(unittest.TestCase):
    def setUp(self) -> None:
        for cache in (dc._charts_flights, dc._genres_flights):
            with cache.lock:
                cache.cache.clear()
            self.addCleanup(cache.cache.clear)

    def test_charts_are_fetched_once_and_returned_as_copies(self) -> None:
        payload = {"tracks": {"data": []}}
        with (
            patch.object(dc, "_public_get", return_value=payload) as public_get,
            patch.object(dc, "normalize_public_tracks", return_value=[{"id": "1"}]),
            patch.object(dc, "dedupe_public_tracks", side_effect=lambda tracks, **_: tracks),
        ):
            first = dc.charts()
            first[0]["id"] = "mutated"
            second = dc.charts()
        self.assertEqual(public_get.call_count, 1)
        self.assertEqual(second, [{"id": "1"}])

    def test_genres_are_fetched_once_and_failures_are_not_cached(self) -> None:
        payload = {"data": [{"id": 0, "name": "All"}, {"id": 132, "name": "Pop"}]}
        with patch.object(
            dc, "_public_get",
            side_effect=[dc.DeezerClientError("upstream down"), payload],
        ) as public_get:
            with self.assertRaises(dc.DeezerClientError):
                dc.genres()
            first = dc.genres()
            second = dc.genres()
        self.assertEqual(public_get.call_count, 2)
        self.assertEqual([g["id"] for g in first], ["132"])
        self.assertEqual(first, second)


if __name__ == "__main__":
    unittest.main()
