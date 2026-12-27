import time
import unittest
from threading import Event
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app
from app.routers import home
from app.services.hidden_recommendations import HiddenSets
from app.services import deezer_client as deezer
from app.services.catalog_snapshot import CatalogResult, CatalogSnapshots


def wait_for(read, status):
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        state = read()
        if state["state"] == status:
            return state
        time.sleep(0.01)
    raise AssertionError(f"Catalog did not reach {status}: {state}")


class ProgressiveCatalogTest(unittest.TestCase):
    def test_submit_error_keeps_prior_result_and_frees_the_slot(self):
        store = CatalogSnapshots(max_entries=1, workers=1)
        self.addCleanup(store._pool.shutdown)
        def read():
            return store.read("first", 1, 1, lambda _: ["complete"])
        self.assertEqual(wait_for(read, "ready")["items"], ["complete"])
        with patch.object(store._pool, "submit", side_effect=RuntimeError("no worker")):
            for key in ("first", "second"):
                with self.assertRaisesRegex(RuntimeError, "no worker"):
                    store.read(key, 1, 1, lambda _: [], refresh=True)
                self.assertEqual(read()["items"], ["complete"])
        def other():
            return store.read("other", 2, 1, lambda _: [])
        self.assertEqual(wait_for(other, "ready")["items"], [])

    def test_radar_state_belongs_to_the_account_even_after_row_id_reuse(self):
        store = CatalogSnapshots(max_entries=5, workers=1)
        self.addCleanup(store._pool.shutdown)
        former = SimpleNamespace(id=71, created_at=datetime(2024, 1, 1))
        current = SimpleNamespace(id=71, created_at=datetime(2025, 1, 1))
        with (
            patch.object(home, "_snapshots", store),
            patch.object(home, "_radar_artists", return_value=[]),
            patch.object(home, "hidden_sets", return_value=HiddenSets()),
            patch.object(home, "_assemble_radar", side_effect=[
                CatalogResult([{"id": "41"}]), CatalogResult([{"id": "42"}]),
            ]),
        ):
            def read(user):
                return home.radar_state(False, user=user, db=None)

            old = wait_for(lambda: read(former), "ready")
            self.assertEqual(old["items"], [{"id": "41"}])
            self.assertIsNone(read(current)["items"])
            self.assertEqual(wait_for(lambda: read(current), "ready")["items"], [{"id": "42"}])
            home.discard_release_radar(current.id)
            self.assertEqual(len(store._entries), 0)

    def test_new_releases_state_reports_progress_and_preserves_a_complete_result(self):
        store = CatalogSnapshots(max_entries=2, workers=1)
        self.addCleanup(store._pool.shutdown)
        client = TestClient(app)
        self.addCleanup(client.close)

        def releases(*, refresh, progressed):
            progressed()
            if refresh:
                raise deezer.DeezerClientError("upstream test failure")
            return [{"id": "22", "title": "Test"}]

        def read():
            response = client.get("/api/home/new-releases/state")
            self.assertEqual(response.status_code, 200, response.text)
            return response.json()

        with (
            patch.object(home, "_snapshots", store),
            patch.object(deezer, "new_release_source_count", return_value=1),
            patch.object(deezer, "new_releases", side_effect=releases),
        ):
            state = wait_for(read, "ready")
            self.assertEqual((state["completed"], state["total"]), (1, 1))
            self.assertEqual(state["items"][0]["id"], "22")
            client.get("/api/home/new-releases/state?refresh=true").raise_for_status()
            failed = wait_for(read, "failed")
            self.assertEqual(failed["items"], state["items"])
            self.assertIn("Katalog", failed["error"])
            self.assertNotIn("upstream test failure", failed["error"])

    def test_playable_section_and_external_playlist_never_request_individual_tracks(self):
        song = {"id": 42, "title": "Song", "artist": {"id": 7, "name": "Artist"},
                "album": {"id": 9, "title": "Album"}, "duration": 90}
        responses = {
            "/artist/7": {"id": 7, "name": "Artist"},
            "/artist/7/top?limit=25": {"data": [song]},
            "/artist/7/albums?limit=24": {"error": "broken"},
            "/playlist/1": {"id": 1, "title": "Repeat", "tracks": {"data": [song, song]}},
        }
        with patch.object(deezer, "_public_get", side_effect=responses.__getitem__) as upstream:
            client = TestClient(app)
            self.assertEqual(client.get("/api/artists/7/profile").json()["name"], "Artist")
            self.assertEqual(client.get("/api/artists/7/top").json()[0]["id"], "42")
            failure = client.get("/api/artists/7/albums")
            self.assertGreaterEqual(failure.status_code, 400)
            self.assertIn("/artist/7/albums", failure.text)
            playlist = client.get("/api/deezer-playlist/1?summary=true")
            self.assertEqual(playlist.status_code, 200)
            self.assertEqual([row["id"] for row in playlist.json()["tracks"]], ["42", "42"])
            self.assertEqual(upstream.call_count, 4)

    def test_long_playlist_loads_missing_pages_without_losing_repeated_tracks(self):
        def track(tid):
            return {"id": tid, "title": f"Track {tid}", "artist": {"id": 7, "name": "Artist"}}

        first = {"id": 11, "title": "Long", "nb_tracks": 4, "tracks": {"data": [track(1), track(2)]}}
        page = {"total": 4, "data": [track(2), track(3)]}
        with patch.object(deezer, "_public_get", side_effect=[first, page]) as get:
            result = deezer.playlist_detail("11", enrich=False)
        self.assertEqual([item["id"] for item in result["tracks"]], ["1", "2", "2", "3"])
        self.assertEqual([call.args[0] for call in get.call_args_list],
                         ["/playlist/11", "/playlist/11/tracks?index=2&limit=400"])
        with patch.object(deezer, "_public_get", side_effect=[first, {"total": 4, "data": []}]):
            with self.assertRaisesRegex(deezer.DeezerClientError, "playlist 11.*track 2"):
                deezer.playlist_detail("11", enrich=False)

        first["tracks"]["checksum"] = "original"
        with patch.object(deezer, "_public_get", side_effect=[first, {**page, "checksum": "edited"}]):
            with self.assertRaisesRegex(deezer.DeezerClientError, "playlist 11.*track 2"):
                deezer.playlist_detail("11", enrich=False)

    def test_incomplete_result_is_published_with_what_is_missing(self):
        store = CatalogSnapshots(max_entries=2, workers=1)
        self.addCleanup(store._pool.shutdown)

        def read():
            return store.read("radar", "sig", 2, lambda _: CatalogResult(["first"], ("Artist 8",)))

        self.assertEqual(read()["missing"], [])
        ready = wait_for(read, "ready")
        self.assertEqual(ready["items"], ["first"])
        self.assertEqual(ready["missing"], ["Artist 8"])

    def test_progress_is_shared_and_failed_refresh_preserves_last_complete_snapshot(self):
        store = CatalogSnapshots(max_entries=2, workers=2)
        self.addCleanup(store._pool.shutdown)
        owner, signature = ("radar", 7), ("7", "8")
        release, partial = Event(), Event()
        calls = []

        def loading(progress):
            calls.append(1)
            progress()
            partial.set()
            if not release.wait(2):
                raise AssertionError("Timed out waiting for test release")
            return ["first", "second"]

        def read(refresh=False):
            return store.read(owner, signature, 2, loading, refresh=refresh)

        self.assertIsNone(read()["items"])
        self.assertTrue(partial.wait(2))
        try:
            self.assertEqual(read(True)["completed"], 1)
            self.assertEqual(calls, [1])
            self.assertIsNone(store.read(("radar", 8), signature, 0, lambda _: [])["items"])
        finally:
            release.set()
        initial = wait_for(read, "ready")
        self.assertEqual(initial["items"], ["first", "second"])
        self.assertIsNotNone(initial["updated_at"])

        def fail(_):
            raise ValueError("Artist 8 unavailable")

        pending = store.read(owner, signature, 2, fail, refresh=True)
        self.assertEqual(pending["items"], initial["items"])
        failed = wait_for(read, "failed")
        self.assertEqual(failed["updated_at"], initial["updated_at"])
        self.assertEqual(failed["error"], "Artist 8 unavailable")
        self.assertEqual(failed["items"], initial["items"])
        store.read(owner, signature, 1, lambda _: ["retry"], refresh=True)
        self.assertEqual(wait_for(read, "ready")["items"], ["retry"])
