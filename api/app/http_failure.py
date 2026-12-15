"""The one HTTP status for server-side failures: upstream outages and crashes.

The API runs behind Cloudflare, which replaces every origin 502 and 504
response with its own body ("error code: 502"). The JSON ``detail`` that names
the real cause (Last.fm rejected the key, Deezer auth expired, a device did not
acknowledge a command, ...) then never reaches web, Android or CLI clients.
Origin 500 responses pass through with their body intact: Cloudflare's error
pages exclude 500, 501, 503 and 505.

503 is not an option either: it already means "this feature is not configured
on this server", and clients deliberately stay quiet on it for some endpoints
(audio-meta waveforms, Google sign-in). An upstream outage sent as 503 would be
swallowed there, including by Android builds that are already installed.

So every failure the client cannot fix by changing its request answers 500,
with a ``detail`` that names the failing upstream and its error. Never answer
502 or 504: ``tests/test_http_failure_status.py`` enforces that.
"""
from fastapi import HTTPException, status

UPSTREAM_FAILURE_STATUS = status.HTTP_500_INTERNAL_SERVER_ERROR


class UpstreamFailure(HTTPException):
    """Keep operational context in the API's 5xx log, separate from the UI."""

    def __init__(self, detail: str, *, log_detail: str):
        super().__init__(status_code=UPSTREAM_FAILURE_STATUS, detail=detail)
        self.log_detail = log_detail
