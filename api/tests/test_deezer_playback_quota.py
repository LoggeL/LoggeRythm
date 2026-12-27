"""A quota on a Deezer playback service releases the caller until that service recovers."""
import json
import unittest
from unittest.mock import Mock, patch

import requests
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import browse
from app.services import deezer, deezer_client as dc
from app.services.deezer_rate_limit import DeezerRateLimiter


def response(status, payload, *, wait=None):
    result = requests.Response()
    result.status_code = status
    result._content = json.dumps(payload).encode()
    if wait is not None:
        result.headers["Retry-After"] = wait
    return result


class PlaybackQuotaTests(unittest.TestCase):
    def setUp(self):
        self.now = 100.0
        for name in ("_website_quota", "_media_quota", "_audio_quota"):
            self.enterContext(patch.object(deezer, name, DeezerRateLimiter(clock=lambda: self.now)))
        self.session = Mock()
        self.enterContext(patch.object(deezer, "session", self.session))
        self.sleep = self.enterContext(patch.object(deezer.time, "sleep"))
        self.enterContext(patch.object(deezer, "_pending_quality", None))
        self.song = {"SNG_ID": "17", "TRACK_TOKEN": "test", "FILESIZE_MP3_128": 99,
                     "FILESIZE_MP3_320": 99, "FALLBACK": {"SNG_ID": "18", "TRACK_TOKEN": "other"}}

    def test_startup_is_local_and_rejected_account_remains_an_explicit_failure(self):
        self.session.get.return_value = response(200, {"results": {"USER": {"USER_ID": 0}}})
        with (patch.object(dc, "DEEZER_ARL", "test"),
              patch.object(deezer.requests, "session", return_value=self.session)):
            dc.init_session()
        self.session.get.assert_not_called()
        with self.assertRaisesRegex(dc.AuthExpired, "DEEZER_ARL.*anonymous"):
            dc.health()
        with self.assertRaisesRegex(deezer.Deezer403Exception, "DEEZER_ARL.*anonymous"):
            deezer.download_song(self.song, "unused")
        self.assertIsNotNone(deezer._pending_quality)
        self.assertEqual(self.session.get.call_count, 2)

    def test_missing_session_configuration_still_fails_startup(self):
        self.enterContext(patch.object(deezer.requests, "session", return_value=self.session))
        for value in ("", "  "):
            with self.subTest(value=value), patch.object(dc, "DEEZER_ARL", value):
                with self.assertRaisesRegex(RuntimeError, "DEEZER_ARL is empty"):
                    dc.init_session()
        self.session.get.assert_not_called()

    def test_rate_limit_at_first_download_then_recovery_with_the_configured_quality(self):
        account = {"results": {"USER": {"USER_ID": 9, "OPTIONS": {
            "license_token": "test-license", "web_streaming": True, "web_sound_quality": {"lossless": True}
        }}}}
        self.session.get.side_effect = [response(429, {}, wait="120"), response(200, account)]
        self.enterContext(patch.object(deezer.requests, "session", return_value=self.session))
        self.enterContext(patch.object(deezer, "sound_format", ""))
        self.enterContext(patch.object(deezer, "license_token", {}))
        with patch.object(dc, "DEEZER_ARL", "test"), patch.object(dc, "DEEZER_QUALITY", "flac"):
            dc.init_session()
        self.session.get.assert_not_called()
        with self.assertRaises(dc.RateLimited):
            deezer.download_song(self.song, "unused")
        app = FastAPI()
        app.include_router(browse.router)
        with TestClient(app) as client:
            limited = client.get("/api/health/deezer")
            self.assertEqual((limited.status_code, limited.headers["Retry-After"]), (429, "120"))
        with self.assertRaises(dc.RateLimited):
            deezer.download_song(self.song, "unused")
        self.assertEqual(self.session.get.call_count, 1)
        self.now += 120
        with (patch.object(deezer, "get_song_url", return_value="https://cdn.invalid/test") as media,
              patch.object(deezer, "_fetch_to_file")):
            fmt = deezer.download_song({**self.song, "FILESIZE_FLAC": 150}, "unused")
        self.assertEqual(fmt, "FLAC")
        media.assert_called_once_with("test", "FLAC")
        self.assertEqual(self.session.get.call_count, 2)
        self.sleep.assert_not_called()

    def test_media_limit_does_not_retry_formats_or_fallback_and_leaves_account_accessible(self):
        with (patch.object(deezer, "get_user_data", return_value=("test-license", {})) as account,
              patch.object(deezer.requests, "post", return_value=response(429, {}, wait="90")) as media):
            for wait in (90, 80):
                with self.assertRaises(dc.RateLimited) as caught:
                    deezer.download_song(self.song, "unused")
                self.assertEqual(caught.exception.retry_after_sec, wait)
                self.now += 10
            media.assert_called_once()
            account.assert_called_once()
            self.assertTrue(dc.health())
        self.sleep.assert_not_called()

    def test_audio_cdn_limit_is_not_swallowed_by_quality_fallback(self):
        cdn = response(429, {}, wait="13")
        cdn._content_consumed = True
        self.session.get.return_value = cdn
        with patch.object(deezer, "get_song_url", return_value="https://cdn.invalid/test") as media:
            with self.assertRaises(dc.RateLimited) as caught:
                deezer.download_song(self.song, "unused")
            self.assertEqual(caught.exception.retry_after_sec, 13)
            media.assert_called_once()
        self.session.get.assert_called_once()
        self.sleep.assert_not_called()

    def test_only_a_definitive_rejection_of_every_format_is_unavailable(self):
        song = {key: value for key, value in self.song.items() if key != "FALLBACK"}
        denied = deezer.TrackFormatUnavailable("format unavailable: insufficient rights")
        with (patch.object(deezer, "_candidate_formats", return_value=["first", "second"]),
              patch.object(deezer, "get_song_url", side_effect=[denied, denied])):
            with self.assertRaisesRegex(deezer.TrackFormatUnavailable, "insufficient rights"):
                deezer.download_song(song, "unused")
        with (patch.object(deezer, "_candidate_formats", return_value=["first", "second"]),
              patch.object(deezer, "get_song_url", side_effect=[denied, ValueError("invalid response")])):
            with self.assertRaisesRegex(deezer.DeezerApiException, "invalid response") as error:
                deezer.download_song(song, "unused")
            self.assertNotIsInstance(error.exception, deezer.TrackFormatUnavailable)

    def test_incomplete_media_envelopes_do_not_mark_a_track_unavailable(self):
        for data in ([], [None], [{"errors": []}], [{"errors": [{}]}]):
            with (self.subTest(data=data),
                  patch.object(deezer, "get_user_data", return_value=("test-license", {})),
                  patch.object(deezer.requests, "post", return_value=response(200, {"data": data}))):
                with self.assertRaisesRegex(deezer.DeezerApiException, "Deezer media") as caught:
                    deezer.get_song_url("test", "MP3_128")
                self.assertNotIsInstance(caught.exception, deezer.TrackFormatUnavailable)

    def test_gateway_json_quota_also_gates_song_pages_without_blocking_public_search(self):
        self.session.post.return_value = response(200, {"error": {"code": 4}}, wait="42")
        with self.assertRaises(dc.RateLimited) as caught:
            dc.track_mix("17")
        self.assertEqual(caught.exception.retry_after_sec, 42)
        with self.assertRaises(dc.RateLimited):
            deezer.get_song_infos_from_deezer_website(deezer.TYPE_TRACK, "17")
        self.session.post.assert_called_once()
        self.session.get.assert_not_called()
        with patch.object(dc._public_session, "get", return_value=response(200, {"data": []})) as public:
            self.assertEqual(dc._public_get("/search?q=example"), {"data": []})
            public.assert_called_once()
        self.sleep.assert_not_called()
