"""Server failures must reach clients with their detail through Cloudflare.

Regression: song radio, mixes and mood shelves answered 502 when Last.fm
rejected the server's requests. Cloudflare replaces every origin 502/504 with
its own "error code: 502" body, so neither the app nor the developer could see
which upstream failed or why. Server failures now answer 500 (passed through
untouched); see ``app/http_failure.py``.
"""
import ast
import pathlib
import unittest

from app.http_failure import UPSTREAM_FAILURE_STATUS
from app.routers.errors import to_http
from app.services import deezer_client as dc
from app.services.discovery import DiscoveryError
from app.services.lastfm_client import LastfmError

APP_DIR = pathlib.Path(__file__).resolve().parents[1] / "app"
MASKED_BY_CLOUDFLARE = {502, 504}
MASKED_NAMES = {
    "HTTP_502_BAD_GATEWAY", "HTTP_504_GATEWAY_TIMEOUT", "BAD_GATEWAY", "GATEWAY_TIMEOUT",
}


class HttpFailureStatusTests(unittest.TestCase):
    def test_server_failure_status_passes_through_cloudflare(self):
        self.assertEqual(UPSTREAM_FAILURE_STATUS, 500)

    def test_no_app_code_answers_with_a_status_cloudflare_masks(self):
        # Any 502/504 literal or named constant counts, however it is spelled
        # (keyword, positional, conditional, dict key, HTTPStatus member).
        # The only allowed literals classify *Deezer's* responses as retryable.
        allowed = {("services/deezer.py", "_TRANSIENT_STATUS")}
        offenders: list[str] = []
        for path in sorted(APP_DIR.rglob("*.py")):
            rel = str(path.relative_to(APP_DIR))
            tree = ast.parse(path.read_text(), filename=str(path))
            allowed_nodes: set[int] = set()
            for node in ast.walk(tree):
                if isinstance(node, ast.Assign) and any(
                    isinstance(t, ast.Name) and (rel, t.id) in allowed for t in node.targets
                ):
                    allowed_nodes.update(id(child) for child in ast.walk(node.value))
            for node in ast.walk(tree):
                if id(node) in allowed_nodes:
                    continue
                if isinstance(node, ast.Constant) and type(node.value) is int and node.value in MASKED_BY_CLOUDFLARE:
                    offenders.append(f"{rel}:{node.lineno} literal {node.value}")
                elif isinstance(node, ast.Attribute) and node.attr in MASKED_NAMES:
                    offenders.append(f"{rel}:{node.lineno} {node.attr}")
        self.assertEqual(
            offenders,
            [],
            "Cloudflare replaces origin 502/504 bodies; use UPSTREAM_FAILURE_STATUS "
            "from app.http_failure instead",
        )

    def test_lastfm_failure_keeps_its_detail(self):
        error = to_http(LastfmError("Recommendations (track.getsimilar): Last.fm Invalid API key"))
        self.assertEqual(error.status_code, 500)
        self.assertIn("Last.fm Invalid API key", error.detail)

    def test_deezer_failures_answer_500(self):
        for exc, detail in (
            (dc.AuthExpired("arl expired"), "Deezer authentication expired"),
            (dc.DecryptFailed("bad key"), "Track decryption failed"),
            (dc.DeezerClientError("gateway down"), "Deezer error: gateway down"),
        ):
            with self.subTest(type(exc).__name__):
                error = to_http(exc)
                self.assertEqual(error.status_code, 500)
                self.assertEqual(error.detail, detail)

    def test_mixed_discovery_failures_answer_500(self):
        error = to_http(DiscoveryError(
            "two jobs failed",
            failures=(dc.TrackUnavailable("gone"), LastfmError("Last.fm down")),
        ))
        self.assertEqual(error.status_code, 500)


if __name__ == "__main__":
    unittest.main()
