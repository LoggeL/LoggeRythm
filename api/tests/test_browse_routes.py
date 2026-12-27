"""HTTP contracts for catalog views, using metadata-only upstream fixtures."""
import copy
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app
from app.services import deezer_client as catalog
from app.services.singleflight_cache import SingleFlightTtlCache


class BrowseRoutesTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        for key in ("_charts_flights", "_genres_flights"):
            self.enterContext(patch.object(
                catalog, key, SingleFlightTtlCache(ttl_seconds=60, max_entries=1, max_inflight=1)
            ))
        genre = {"id": 13, "name": "Test"}
        artist = {"id": 25, "name": "A", "nb_fan": 5}
        album = {"id": 35, "title": "B", "artist": artist, "cover_medium": "example.jpg",
                 "genres": {"data": [genre]}}
        track = {"id": 57, "title": "C", "artist": artist, "duration": 120}
        chart = {"tracks": {"data": [track]}, "albums": {"data": [album]},
                 "artists": {"data": [artist]}}
        self.metadata = {
            "/chart": chart, "/chart/13": chart, "/genre/13": genre,
            "/genre": {"data": [{"id": 0, "name": "All"}, genre]},
            "/album/35": {**album, "tracks": {"data": [{**track, "album": None}]}},
            "/artist/25": artist, "/artist/25/top?limit=25": {"data": []},
            "/artist/25/albums?limit=24": {"data": [album]},
            "/artist/25/related?limit=12": {"data": [{"id": 26, "name": "D"}]},
        }

    def test_catalog_views_preserve_ids_and_parent_album_metadata(self):
        original = copy.deepcopy(self.metadata)
        with patch.object(catalog, "_public_get", side_effect=self.metadata.__getitem__):
            def read(path):
                result = self.client.get("/api/" + path)
                self.assertEqual(result.status_code, 200, result.text)
                return result.json()

            self.assertEqual(read("charts")[0]["id"], "57")
            self.assertEqual([row["id"] for row in read("genres")], ["13"])
            self.assertEqual(read("genres/13/profile")["name"], "Test")
            self.assertEqual(read("genres/13/chart")["tracks"][0]["id"], "57")
            self.assertEqual(read("genres/13?summary=true")["albums"][0]["title"], "B")
            self.assertEqual(read("albums/35/genres"), [{"id": "13", "name": "Test"}])
            self.assertEqual(read("artists/25")["fans"], 5)
            self.assertEqual(read("artists/25/related")[0]["id"], "26")
            album = read("albums/35?summary=true")
            self.assertEqual(album["tracks"][0]["album"], "B")
            self.assertEqual(album["tracks"][0]["cover"], "example.jpg")
        self.assertEqual(self.metadata, original)

    def test_unusable_catalog_ids_never_reach_the_provider(self):
        with patch.object(catalog, "_public_get") as get:
            for path in ("tracks/²", "genres/abc", "genres/٧/chart", "albums/x/genres",
                         "artists/bad/profile", "artists/NaN/related", "radio/²",
                         "deezer-playlist/" + "1" * 33):
                with self.subTest(path=path):
                    self.assertIn(self.client.get("/api/" + path).status_code, (400, 422))
            get.assert_not_called()

    def test_browse_routes_preserve_upstream_status_and_retry_delay(self):
        routes = ("charts", "genres", "genres/13/profile", "genres/13/chart", "genres/13",
                  "albums/35/genres", "albums/35", "artists/25", "artists/25/related")
        with patch.object(catalog, "_public_get", side_effect=catalog.RateLimited("test", retry_after_sec=2.1)):
            for route in routes:
                with self.subTest(route=route):
                    reply = self.client.get("/api/" + route)
                    self.assertEqual(reply.status_code, 429)
                    self.assertEqual(reply.headers["retry-after"], "3")

    def test_malformed_embedded_album_is_a_named_provider_error(self):
        source = self.metadata["/album/35"]
        source["tracks"]["data"][0]["album"] = "broken"
        with (
            patch.object(catalog, "_public_get", return_value=source),
            self.assertRaisesRegex(catalog.DeezerClientError, "album|Album"),
        ):
            catalog.album_detail("35", enrich=False)
