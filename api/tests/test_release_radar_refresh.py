from __future__ import annotations

import time
import unittest
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import ANY, patch

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.routers import home
from app.services import deezer_client as dc
from app.services.hidden_recommendations import HiddenSets


def _watched(artist_id: str) -> home.RadarArtist:
    return home.RadarArtist(
        artist_id=artist_id, name=f"Artist {artist_id}", play_count=2, followed=False
    )


def setUpModule() -> None:
    # Serving a radar also queues its newest tracks for server pre-caching
    # (covered by test_release_radar_preload); these tests are about refresh.
    patcher = patch.object(home.radar_preload, "schedule")
    patcher.start()
    unittest.addModuleCleanup(patcher.stop)
    # Nothing hidden; the per-user filter is covered by test_hidden_recommendations.
    hidden = patch.object(home, "hidden_sets", return_value=HiddenSets())
    hidden.start()
    unittest.addModuleCleanup(hidden.stop)


class ReleaseRadarRefreshTests(unittest.TestCase):
    def setUp(self) -> None:
        for cache in (dc._artist_albums_flights, home._radar_cache, home._radar_album_cache):
            with cache.lock:
                cache.cache.clear()

    def tearDown(self) -> None:
        for cache in (dc._artist_albums_flights, home._radar_cache, home._radar_album_cache):
            with cache.lock:
                cache.cache.clear()

    def test_artist_album_refresh_bypasses_and_replaces_cached_value(self) -> None:
        first_response = {"data": [{"id": "1", "title": "Old"}]}
        fresh_response = {"data": [{"id": "2", "title": "Fresh"}]}

        with patch.object(
            dc,
            "_public_get",
            side_effect=[first_response, fresh_response],
        ) as public_get:
            first = dc.artist_albums("42")
            cached = dc.artist_albums("42")
            fresh = dc.artist_albums("42", refresh=True)
            refreshed_cache = dc.artist_albums("42")

        self.assertEqual(first[0]["id"], "1")
        self.assertIs(cached, first)
        self.assertEqual(fresh[0]["id"], "2")
        self.assertIs(refreshed_cache, fresh)
        self.assertEqual(public_get.call_count, 2)

    def test_artist_track_lookup_forwards_explicit_refresh(self) -> None:
        with (
            patch.object(dc, "artist_albums", return_value=[]) as artist_albums,
            patch.object(dc, "album_detail") as album_detail,
        ):
            tracks = home._artist_new_tracks(
                "42",
                "2026-01-01",
                refresh=True,
            )

        self.assertEqual(tracks, [])
        artist_albums.assert_called_once_with("42", refresh=True)
        album_detail.assert_not_called()

    def test_radar_album_only_loads_performer_credits_for_needed_tracks(self) -> None:
        album = {
            "id": "album", "title": "Album", "nb_tracks": 20,
            "genres": {"data": [{"id": 106, "name": "Electro"}]},
            "tracks": {"data": [{"id": str(index)} for index in range(20)]},
        }
        with (
            patch.object(dc, "_public_get", return_value=album),
            patch.object(dc, "normalize_public_tracks", side_effect=lambda tracks, **kwargs: tracks) as normalize,
        ):
            limited = dc.album_detail("album", track_limit=2)
            full = dc.album_detail("album")

        self.assertEqual([track["id"] for track in limited["tracks"]], ["0", "1"])
        self.assertEqual(limited["nb_tracks"], 20)
        self.assertEqual(len(normalize.call_args_list[0].args[0]), 2)
        self.assertEqual(len(full["tracks"]), 20)
        self.assertEqual(len(normalize.call_args_list[1].args[0]), 20)

    def test_artist_track_lookup_excludes_future_prerelease_album(self) -> None:
        today = date.today()
        current_release = today - timedelta(days=7)
        future_release = today + timedelta(days=30)
        albums = [
            {
                "id": "future-album",
                "title": "Massendefekt",
                "release_date": future_release.isoformat(),
            },
            {
                "id": "released-single",
                "title": "Voll daneben, halb OK!",
                "release_date": current_release.isoformat(),
            },
        ]

        with (
            patch.object(dc, "artist_albums", return_value=albums),
            patch.object(
                dc,
                "album_detail",
                return_value={
                    "release_date": current_release.isoformat(),
                    "tracks": [{"id": "released-track"}],
                },
            ) as album_detail,
        ):
            tracks = home._artist_new_tracks(
                "135023",
                (today - timedelta(days=90)).isoformat(),
                refresh=True,
            )

        self.assertEqual(
            tracks,
            [
                {
                    "id": "released-track",
                    "release_date": current_release.isoformat(),
                }
            ],
        )
        album_detail.assert_called_once_with("released-single", track_limit=2)

    def test_radar_forwards_manual_refresh_to_every_artist_lookup(self) -> None:
        with (
            patch.object(home, "_radar_artists", return_value=[_watched("42")]),
            patch.object(home, "_artist_new_tracks", return_value=[]) as new_tracks,
        ):
            tracks = home.release_radar(
                refresh=True,
                user=SimpleNamespace(id=1),  # type: ignore[arg-type]
                db=Session(),
            )

        self.assertEqual(tracks, [])
        new_tracks.assert_called_once_with(
            "42", ANY, refresh=True, labels=frozenset(), excluded_albums=frozenset(),
        )

    def _radar_with(self, artist_ids: list[str], lookup) -> list[dict]:
        with (
            patch.object(
                home, "_radar_artists", return_value=[_watched(i) for i in artist_ids]
            ),
            patch.object(home, "_artist_new_tracks", side_effect=lookup),
        ):
            return home.release_radar(
                user=SimpleNamespace(id=1),  # type: ignore[arg-type]
                db=Session(),
            )

    def test_one_failing_artist_is_left_out_logged_and_not_cached(self) -> None:
        calls: list[str] = []

        def lookup(artist_id: str, _cutoff: str, *, refresh: bool, labels, excluded_albums) -> list[dict]:
            calls.append(artist_id)
            if artist_id == "42":
                raise dc.DeezerClientError("upstream unavailable")
            return [{"id": "99", "title": "Kept", "release_date": "2026-12-01"}]

        with self.assertLogs("app.routers.home", "ERROR") as logs:
            radar = self._radar_with(["42", "43"], lookup)
        self.assertEqual([t["id"] for t in radar], ["99"])
        self.assertIn(
            "Release Radar failed for 1 of 2 artists: artist 42: upstream unavailable",
            logs.output[0],
        )
        self.assertEqual(calls.count("42"), 1)

        with self.assertLogs("app.routers.home", "ERROR"):
            self._radar_with(["42", "43"], lookup)
        self.assertEqual(calls.count("42"), 2, "an incomplete radar must not be cached")

    def test_a_few_failures_are_tolerated_but_more_abort_early(self) -> None:
        calls: list[str] = []

        def lookup(artist_id: str, _cutoff: str, *, refresh: bool, labels, excluded_albums) -> list[dict]:
            calls.append(artist_id)
            # A real lookup takes seconds; the abort needs lookups still pending.
            time.sleep(0.01)
            if artist_id.startswith("bad"):
                raise dc.DeezerClientError("read timed out")
            return [{"id": artist_id, "title": artist_id, "release_date": "2026-12-01"}]

        with self.assertLogs("app.routers.home", "ERROR"):
            self.assertEqual(
                [t["id"] for t in self._radar_with(["bad1", "bad2", "bad3", "ok"], lookup)], ["ok"]
            )

        calls.clear()
        with self.assertRaises(HTTPException):
            self._radar_with([f"bad{i}" for i in range(40)] + ["ok"], lookup)
        self.assertLess(len(calls), 20, "pending lookups must be cancelled")

    def test_an_empty_radar_next_to_a_failure_is_an_error(self) -> None:
        def lookup(artist_id: str, _cutoff: str, *, refresh: bool, labels, excluded_albums) -> list[dict]:
            if artist_id == "42":
                raise dc.DeezerClientError("read timed out")
            return []

        with self.assertRaises(HTTPException) as caught:
            self._radar_with(["42", "43"], lookup)
        self.assertIn("1 of 2 artists", caught.exception.detail)

    def test_radar_fails_when_every_artist_fails(self) -> None:
        def lookup(artist_id: str, _cutoff: str, *, refresh: bool, labels, excluded_albums) -> list[dict]:
            raise dc.DeezerClientError("upstream unavailable")

        with self.assertRaises(HTTPException) as caught:
            self._radar_with(["42", "43"], lookup)
        self.assertEqual(caught.exception.status_code, 500)
        self.assertIn("2 of 2 artists", caught.exception.detail)

    def test_incomplete_radar_names_the_missing_artists(self) -> None:
        def lookup(artist_id: str, _cutoff: str, *, refresh: bool, labels, excluded_albums) -> list[dict]:
            if artist_id == "42":
                raise dc.TrackUnavailable("no data")
            return []

        with (
            patch.object(home, "_artist_new_tracks", side_effect=lookup),
            self.assertLogs("app.routers.home", "ERROR"),
        ):
            result = home._assemble_radar(
                1, [_watched("42"), _watched("43")], False, hidden=HiddenSets()
            )
        self.assertEqual(result.missing, ("Artist 42",))

    def test_radar_quota_failure_keeps_retry_status_and_never_returns_partial_tracks(self) -> None:
        def artist_tracks(artist_id: str, _cutoff: str, *, refresh: bool, labels, excluded_albums) -> list[dict]:
            if artist_id == "42":
                raise dc.RateLimited("Quota limit exceeded")
            return [{"id": "99", "title": "Partial result"}]

        with (
            patch.object(
                home, "_radar_artists", return_value=[_watched("42"), _watched("43")]
            ),
            patch.object(home, "_artist_new_tracks", side_effect=artist_tracks),
        ):
            with self.assertRaises(HTTPException) as caught:
                home.release_radar(user=SimpleNamespace(id=7), db=Session())

        self.assertEqual(caught.exception.status_code, 429)
        self.assertIn("Quota limit exceeded", caught.exception.detail)
        self.assertIn("1 of 2 artists", caught.exception.detail)

class ReleaseRadarCacheTests(unittest.TestCase):
    def setUp(self) -> None:
        for cache in (home._radar_cache, home._radar_album_cache):
            with cache.lock:
                cache.cache.clear()
            self.addCleanup(cache.cache.clear)

    def radar(self, *, refresh: bool = False, user_id: int = 1) -> list[dict]:
        return home.release_radar(
            refresh=refresh,
            user=SimpleNamespace(id=user_id),  # type: ignore[arg-type]
            db=Session(),
        )

    def test_repeat_requests_reuse_the_assembled_radar_until_refresh(self) -> None:
        with (
            patch.object(home, "_radar_artists", return_value=[_watched("42")]),
            patch.object(
                home, "_artist_new_tracks",
                return_value=[{"id": "1", "title": "New", "release_date": "2026-11-30"}],
            ) as new_tracks,
        ):
            first = self.radar()
            second = self.radar()
            self.assertEqual(new_tracks.call_count, 1)
            self.radar(refresh=True)
            self.assertEqual(new_tracks.call_count, 2)
            # Another listener never shares this listener's radar.
            self.radar(user_id=2)
            self.assertEqual(new_tracks.call_count, 3)

        self.assertEqual([t["id"] for t in first], ["1"])
        self.assertEqual(first, second)

    def test_changed_watch_list_rebuilds(self) -> None:
        with patch.object(home, "_artist_new_tracks", return_value=[]) as new_tracks:
            with patch.object(home, "_radar_artists", return_value=[_watched("42")]):
                self.radar()
            with patch.object(
                home, "_radar_artists", return_value=[_watched("42"), _watched("43")]
            ):
                self.radar()
        self.assertEqual(new_tracks.call_count, 3)

    def test_failed_radar_is_not_cached(self) -> None:
        with (
            patch.object(home, "_radar_artists", return_value=[_watched("42")]),
            patch.object(
                home, "_artist_new_tracks",
                side_effect=[dc.DeezerClientError("upstream unavailable"), []],
            ) as new_tracks,
        ):
            with self.assertRaises(HTTPException):
                self.radar()
            self.assertEqual(self.radar(), [])
        self.assertEqual(new_tracks.call_count, 2)

    def test_account_deletion_discards_only_that_listeners_radar(self) -> None:
        home._radar_cache.put((1, date.today(), ()), [])
        home._radar_cache.put((2, date.today(), ()), [])
        self.assertEqual(home.discard_release_radar(1), 1)
        self.assertEqual(list(home._radar_cache.cache), [(2, date.today(), ())])

    def test_radar_album_lookups_are_shared_and_copied(self) -> None:
        detail = {"release_date": "2026-11-30", "tracks": [{"id": "1", "title": "A"}]}
        with patch.object(dc, "album_detail", return_value=detail) as album_detail:
            first = home._radar_album_detail("9", 2, refresh=False)
            first["tracks"][0]["release_date"] = "mutated"
            second = home._radar_album_detail("9", 2, refresh=False)
            self.assertEqual(album_detail.call_count, 1)
            self.assertNotIn("release_date", second["tracks"][0])
            # A different slot count is a different lookup.
            home._radar_album_detail("9", 1, refresh=False)
            self.assertEqual(album_detail.call_count, 2)
            home._radar_album_detail("9", 2, refresh=True)
            self.assertEqual(album_detail.call_count, 3)


if __name__ == "__main__":
    unittest.main()
