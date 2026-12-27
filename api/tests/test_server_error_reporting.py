"""A transient upstream failure is asked once more, and every 5xx names its cause."""
from __future__ import annotations

import unittest
from unittest.mock import MagicMock, patch

import requests
from fastapi import HTTPException
from fastapi.testclient import TestClient
from urllib3.exceptions import ReadTimeoutError

from app.main import app
from app.routers import lyrics
from app.services import deezer_client as dc


def _answer(status: int = 200, payload: object = None) -> MagicMock:
    response = MagicMock(status_code=status, headers={})
    response.json.return_value = {"id": 1} if payload is None else payload
    if status >= 400:
        response.raise_for_status.side_effect = requests.exceptions.HTTPError(f"HTTP {status}")
    return response


class PublicDeezerRetryTests(unittest.TestCase):
    def setUp(self) -> None:
        dc.reset_public_rate_limiter()
        self.addCleanup(dc.reset_public_rate_limiter)

    def get(self, *outcomes, **kwargs):
        with patch.object(dc._public_session, "get", side_effect=list(outcomes)) as get:
            try:
                return dc._public_get("/track/1", **kwargs)
            finally:
                self.calls = get.call_count

    def test_a_single_read_timeout_is_asked_again(self) -> None:
        with self.assertLogs("app.services.deezer_client", "WARNING"):
            data = self.get(requests.exceptions.ReadTimeout("slow"), _answer())
        self.assertEqual(data, {"id": 1})
        self.assertEqual(self.calls, 2)

    def test_a_single_server_error_is_asked_again(self) -> None:
        with self.assertLogs("app.services.deezer_client", "WARNING"):
            self.assertEqual(self.get(_answer(503), _answer()), {"id": 1})

    def test_a_second_miss_fails_loud(self) -> None:
        with self.assertLogs("app.services.deezer_client", "WARNING"):
            with self.assertRaisesRegex(dc.DeezerClientError, "slow again"):
                self.get(
                    requests.exceptions.ReadTimeout("slow"),
                    requests.exceptions.ReadTimeout("slow again"),
                )
        self.assertEqual(self.calls, 2)

    def test_an_interactive_search_does_not_wait_for_a_second_read_timeout(self) -> None:
        for error in (
            requests.ReadTimeout("slow headers"),
            requests.ConnectionError(ReadTimeoutError(None, "/search", "slow body")),
        ):
            with self.subTest(error=type(error).__name__):
                with self.assertRaises(dc.SearchTimeout):
                    self.get(error, _answer(), interactive=True)
                self.assertEqual(self.calls, 1)

    def test_only_interactive_lookups_use_the_short_timeout(self) -> None:
        with patch.object(dc._public_session, "get", return_value=_answer()) as get:
            dc._public_get("/search/artist?q=artist", interactive=True)
            dc._public_get("/artist/1")
        self.assertEqual([call.kwargs["timeout"] for call in get.call_args_list], [(2, 4), (3.05, 8)])

    def test_search_transport_errors_keep_diagnostics_out_of_the_response_and_recover(self) -> None:
        client = TestClient(app)
        self.addCleanup(dc.clear_search_caches)
        for error, detail, attempts in [
            (requests.ReadTimeout, "Deezer hat nicht rechtzeitig geantwortet.", 1),
            (requests.ConnectionError, "Deezer ist gerade nicht erreichbar.", 2),
        ]:
            for url in (
                "/api/search?q=needle&type=track",
                "/api/search?q=needle&type=album",
                "/api/search/artist?q=needle",
                "/api/search/playlist?q=needle",
            ):
                dc.clear_search_caches()
                dc.reset_public_rate_limiter()
                diagnostic = "HTTPSConnectionPool(host='api.deezer.com', port=443)"
                with (
                    self.subTest(url=url, error=error.__name__),
                    patch.object(
                        dc._public_session, "get",
                        side_effect=[error(diagnostic)] * attempts + [_answer(payload={"data": []})],
                    ) as get,
                    self.assertLogs("app.main", "ERROR") as logs,
                ):
                    response = client.get(url)
                    self.assertEqual(response.status_code, 500)
                    self.assertEqual(response.json(), {"detail": detail})
                    self.assertIn(diagnostic, logs.output[0])
                    self.assertEqual(get.call_count, attempts)
                    self.assertEqual(client.get(url).json(), [])
                    self.assertEqual(get.call_count, attempts + 1)


class ServerErrorLoggingTests(unittest.TestCase):
    def test_a_deliberate_500_leaves_its_cause_in_the_log(self) -> None:
        with (
            patch.object(dc, "track_public", side_effect=dc.DeezerClientError("read timed out")),
            self.assertLogs("app.main", "ERROR") as logs,
        ):
            response = TestClient(app).get("/api/tracks/42")
        self.assertEqual(response.status_code, 500)
        self.assertIn("GET /api/tracks/42 -> 500", logs.output[0])
        self.assertIn("read timed out", logs.output[0])


class LyricsProviderFailureTests(unittest.TestCase):
    def test_an_unreachable_provider_is_not_read_as_no_lyrics(self) -> None:
        with patch.object(
            lyrics.requests, "get", side_effect=requests.exceptions.ReadTimeout("slow")
        ):
            with self.assertRaises(HTTPException) as caught:
                lyrics._fetch("Artist", "Title")
        self.assertIn("lrclib", caught.exception.detail)

    def test_not_found_stays_a_normal_answer(self) -> None:
        with patch.object(
            lyrics.requests, "get", side_effect=[_answer(404), _answer(200, [])]
        ):
            self.assertIsNone(lyrics._fetch("Artist", "Title")["lines"])


if __name__ == "__main__":
    unittest.main()
