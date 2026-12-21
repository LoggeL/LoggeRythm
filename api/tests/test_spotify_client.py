"""The Spotify adapter against scripted HTTP answers."""
import unittest
from unittest.mock import patch

import requests

import support  # noqa: F401 - blocks outside connections
from app.services import spotify

API = "https://api.spotify.com/v1"
PLAYLIST = "https://open.spotify.com/playlist/abc123"


def answer(payload=None, status: int = 200) -> requests.Response:
    response = requests.Response()
    response.status_code = status
    response.json = lambda: payload  # type: ignore[method-assign]
    return response


def track(number: int, **overrides) -> dict:
    return {
        "type": "track",
        "name": f"Song {number}",
        "artists": [{"name": "Ada"}, {"name": "Grace"}],
        "album": {"images": [{"url": f"https://img.test/{number}.jpg"}]},
        "external_ids": {"isrc": f"ISRC{number}"},
        "duration_ms": 180_600,
        **overrides,
    }


def items(*numbers: int) -> list[dict]:
    return [{"track": track(number)} for number in numbers]


class SpotifyClientTests(unittest.TestCase):
    def setUp(self) -> None:
        self.enterContext(patch.object(spotify, "SPOTIFY_CLIENT_ID", "client"))
        self.enterContext(patch.object(spotify, "SPOTIFY_CLIENT_SECRET", "test-secret"))
        self.enterContext(patch.dict(spotify._token, {"value": None, "exp": 0.0}))
        self.post = self.enterContext(
            patch.object(spotify.requests, "post", return_value=answer({"access_token": "t1", "expires_in": 3600}))
        )
        self.get = self.enterContext(patch.object(spotify.requests, "get"))

    def requested(self) -> list[str]:
        return [call.args[0] for call in self.get.call_args_list]

    def test_links_are_recognised_and_anything_else_is_refused(self) -> None:
        for link, expected in (
            (f"{PLAYLIST}?si=x", ("playlist", "abc123")),
            (" https://open.spotify.com/intl-de/album/Al1 ", ("album", "Al1")),
            ("spotify:track:Tr1", ("track", "Tr1")),
        ):
            with self.subTest(link):
                self.assertEqual(spotify.parse_link(link), expected)
        for link in ("https://example.test/playlist/1", "https://open.spotify.com/artist/1", ""):
            with self.subTest(link), self.assertRaises(spotify.SpotifyBadLink):
                spotify.resolve(link)
        self.get.assert_not_called()

    def test_track_is_normalised_for_matching(self) -> None:
        self.get.return_value = answer(track(1))
        self.assertEqual(
            spotify.resolve("spotify:track:Tr1"),
            {
                "type": "track",
                "name": "Song 1",
                "image": "https://img.test/1.jpg",
                "total": 1,
                "tracks": [
                    {
                        "title": "Song 1",
                        "artist": "Ada, Grace",
                        "isrc": "ISRC1",
                        "duration_sec": 181,
                        "cover": "https://img.test/1.jpg",
                    }
                ],
            },
        )

    def test_one_token_serves_requests_until_shortly_before_it_expires(self) -> None:
        self.get.return_value = answer(track(1))
        # Spotify calls this token valid for 20 more seconds: too short to rely on.
        self.post.return_value = answer({"access_token": "short", "expires_in": 20})
        spotify.get_track("a")
        self.post.return_value = answer({"access_token": "long", "expires_in": 3600})
        spotify.get_track("b")
        spotify.get_track("c")
        self.assertEqual(self.post.call_count, 2)
        self.assertEqual(self.post.call_args.kwargs["auth"], ("client", "test-secret"))
        self.assertEqual(
            [call.kwargs["headers"]["Authorization"] for call in self.get.call_args_list],
            ["Bearer short", "Bearer long", "Bearer long"],
        )

    def test_a_rejected_token_fails_and_is_not_used_again(self) -> None:
        self.get.return_value = answer(status=401)
        with self.assertRaisesRegex(spotify.SpotifyError, "401"):
            spotify.get_track("a")
        self.get.return_value = answer(track(1))
        spotify.get_track("a")
        self.assertEqual(self.post.call_count, 2)

    def test_playlist_pages_are_followed_in_order(self) -> None:
        self.get.side_effect = [
            answer({
                "name": "Mix",
                "images": [{"url": "https://img.test/list.jpg"}],
                "tracks": {"total": 3, "items": items(1, 2), "next": f"{API}/playlists/abc123/tracks?offset=2"},
            }),
            answer({"items": items(3), "next": None}),
        ]
        result = spotify.resolve(PLAYLIST)
        self.assertEqual([item["title"] for item in result["tracks"]], ["Song 1", "Song 2", "Song 3"])
        self.assertEqual((result["name"], result["image"], result["total"]), ("Mix", "https://img.test/list.jpg", 3))
        self.assertEqual(self.requested(), [f"{API}/playlists/abc123", f"{API}/playlists/abc123/tracks?offset=2"])

    def test_playlist_limit_stops_reading_and_keeps_the_real_size(self) -> None:
        self.get.return_value = answer({
            "name": "Huge",
            "tracks": {"total": 900, "items": items(1, 2, 3), "next": f"{API}/playlists/abc123/tracks?offset=3"},
        })
        result = spotify.resolve(PLAYLIST, 2)
        self.assertEqual(len(result["tracks"]), 2)
        self.assertEqual(result["total"], 900)
        self.assertEqual(self.get.call_count, 1)

    def test_playlist_skips_podcast_episodes_and_removed_songs(self) -> None:
        self.get.return_value = answer({
            "tracks": {"total": 3, "items": [{"track": track(1, type="episode")}, {"track": None}, *items(2)]},
        })
        self.assertEqual([item["title"] for item in spotify.resolve(PLAYLIST)["tracks"]], ["Song 2"])

    def test_album_tracks_take_the_album_cover(self) -> None:
        listed = {"name": "Opener", "artists": [{"name": "Ada"}], "duration_ms": 60_000}
        self.get.return_value = answer({
            "name": "Debut",
            "images": [{"url": "https://img.test/album.jpg"}],
            "tracks": {"total": 1, "items": [listed]},
        })
        result = spotify.resolve("spotify:album:Al1")
        self.assertEqual((result["type"], result["name"], result["total"]), ("album", "Debut", 1))
        self.assertEqual(result["tracks"][0]["cover"], "https://img.test/album.jpg")

    def test_long_albums_are_read_to_the_end_or_to_the_limit(self) -> None:
        def listed(number: int) -> dict:
            return {"name": f"Song {number}", "artists": [{"name": "Ada"}], "duration_ms": 60_000}

        more = f"{API}/albums/Al1/tracks?offset=2"
        first = {
            "name": "Box Set",
            "images": [{"url": "https://img.test/album.jpg"}],
            "tracks": {"total": 3, "items": [listed(1), listed(2)], "next": more},
        }
        self.get.side_effect = [answer(first), answer({"items": [listed(3)], "next": None})]
        result = spotify.resolve("spotify:album:Al1")
        self.assertEqual([item["title"] for item in result["tracks"]], ["Song 1", "Song 2", "Song 3"])
        self.assertEqual(result["tracks"][2]["cover"], "https://img.test/album.jpg")
        self.assertEqual(self.requested(), [f"{API}/albums/Al1", more])

        self.get.side_effect = [answer(first)]
        limited = spotify.resolve("spotify:album:Al1", 2)
        self.assertEqual((len(limited["tracks"]), limited["total"]), (2, 3))

        self.get.side_effect = [answer(first), answer({"items": [], "next": more})]
        with self.assertRaisesRegex(spotify.SpotifyError, "empty page"):
            spotify.resolve("spotify:album:Al1")

    def test_failures_name_their_cause(self) -> None:
        self.get.return_value = answer(status=404)
        with self.assertRaises(spotify.SpotifyNotFound):
            spotify.resolve(PLAYLIST)
        self.get.side_effect = requests.ConnectionError("cable unplugged")
        with self.assertRaisesRegex(spotify.SpotifyError, "cable unplugged"):
            spotify.resolve(PLAYLIST)

        spotify._token["value"] = None
        self.post.side_effect = requests.ConnectionError("no route")
        with self.assertRaisesRegex(spotify.SpotifyError, "Token.*no route"):
            spotify.resolve(PLAYLIST)
        with patch.object(spotify, "SPOTIFY_CLIENT_SECRET", ""):
            with self.assertRaisesRegex(spotify.SpotifyNotConfigured, "SPOTIFY_CLIENT_ID"):
                spotify.resolve(PLAYLIST)

    def test_limit_must_be_positive(self) -> None:
        with self.assertRaisesRegex(ValueError, "must be positive"):
            spotify.resolve(PLAYLIST, 0)


if __name__ == "__main__":
    unittest.main()
