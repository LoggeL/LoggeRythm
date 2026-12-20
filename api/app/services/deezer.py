import sys
import re
import json
import logging
import math
import threading
import time
from typing import Optional, Sequence

from Crypto.Hash import MD5
from Crypto.Cipher import AES, Blowfish
import struct
import urllib.parse
import html.parser
import requests
from binascii import a2b_hex, b2a_hex
import os

# env
from dotenv import load_dotenv
from .deezer_rate_limit import DeezerRateLimiter, RateLimited, parse_retry_after

load_dotenv()

# BEGIN TYPES
TYPE_TRACK = "track"
TYPE_ALBUM = "album"
TYPE_PLAYLIST = "playlist"
TYPE_ALBUM_TRACK = "album_track"  # used for listing songs of an album
# END TYPES

session = None
license_token = {}
sound_format = ""
USER_AGENT = "Mozilla/5.0 (X11; Linux i686; rv:135.0) Gecko/20100101 Firefox/135.0"
REQUEST_TIMEOUT = (5, 30)

logger = logging.getLogger(__name__)

# Account/page, media URL, and audio requests go to distinct services. A media
# quota must not take down the catalog, account check, or locally stored audio.
_website_quota = DeezerRateLimiter(default_quota_cooldowns=(5, 15, 30, 60))
_media_quota = DeezerRateLimiter(default_quota_cooldowns=(5, 15, 30, 60))
_audio_quota = DeezerRateLimiter(default_quota_cooldowns=(5, 15, 30, 60))
_pending_quality: str | None = None
_quality_lock = threading.Lock()


def _check_quota(response: requests.Response, quota: DeezerRateLimiter, payload: object = None) -> None:
    error = payload.get("error") if isinstance(payload, dict) else None
    if getattr(response, "status_code", None) == 429 or (
        isinstance(error, dict) and error.get("code") in (4, "4")
    ):
        delay = quota.record_rate_limit(parse_retry_after(response.headers.get("Retry-After")))
        raise RateLimited(
            f"Deezer rate limit reached. Retry after {math.ceil(delay)}s.", retry_after_sec=delay
        )


def prepare_download() -> None:
    """Require provider access for new audio, never for startup or a local cache hit."""
    for quota in (_website_quota, _media_quota, _audio_quota):
        quota.check_cooldown()
    _initialize_account_quality()


def get_user_data(
    *, timeout: tuple[float, float] = REQUEST_TIMEOUT,
    retry_timeout: tuple[float, float] | None = None,
) -> tuple[str, dict]:
    """Fetch an authenticated full-playback license, rejecting anonymous data."""
    return check_account(_active_session(), timeout=timeout, retry_timeout=retry_timeout)


def check_account(
    client: requests.Session, *, timeout: tuple[float, float],
    retry_timeout: tuple[float, float] | None = None,
) -> tuple[str, dict]:
    """Check a single session without publishing it to other requests."""
    def fetch(deadline: tuple[float, float]) -> requests.Response:
        _website_quota.check_cooldown()
        return client.get(
            "https://www.deezer.com/ajax/gw-light.php?method=deezer.getUserData&input=3&api_version=1.0&api_token=",
            timeout=deadline, allow_redirects=False,
        )

    try:
        try:
            response = fetch(timeout)
        except requests.ReadTimeout:
            if retry_timeout is None:
                raise
            logger.warning("Deezer account check timed out. Retrying once.")
            response = fetch(retry_timeout)
        _check_quota(response, _website_quota)
        if response.status_code in (401, 403):
            raise Deezer403Exception("Deezer rejected the account check")
        response.raise_for_status()
        if response.status_code != 200:
            raise DeezerApiException("Unexpected HTTP status from deezer.getUserData")
    except requests.exceptions.RequestException as exc:
        raise DeezerApiException(
            f"deezer.getUserData request failed ({type(exc).__name__})"
        ) from exc
    try:
        payload = response.json()
    except ValueError as exc:
        raise DeezerApiException("deezer.getUserData returned invalid JSON") from exc

    _check_quota(response, _website_quota, payload)
    results = payload.get("results") if isinstance(payload, dict) else None
    user = results.get("USER") if isinstance(results, dict) else None
    if not isinstance(user, dict):
        raise DeezerApiException("deezer.getUserData returned no valid USER metadata")
    user_id = user.get("USER_ID")
    if user_id in (0, "0"):
        raise Deezer403Exception(
            "DEEZER_ARL is invalid or expired: Deezer returned an anonymous user "
            "(USER_ID=0). Update DEEZER_ARL in the server configuration."
        )
    if isinstance(user_id, bool) or not str(user_id).isdigit() or int(user_id) <= 0:
        raise DeezerApiException("deezer.getUserData returned no valid USER_ID")
    options = user.get("OPTIONS")
    if not isinstance(options, dict):
        raise DeezerApiException("deezer.getUserData returned no valid USER.OPTIONS")
    if options.get("web_streaming") is False:
        raise Deezer403Exception(
            "The configured Deezer account has no full-track web playback rights. "
            "Check the subscription for the account used by DEEZER_ARL."
        )
    if options.get("web_streaming") is not True:
        raise DeezerApiException("deezer.getUserData returned no valid web_streaming rights")
    current_license = options.get("license_token")
    quality = options.get("web_sound_quality")
    if not isinstance(current_license, str) or not current_license.strip():
        raise DeezerApiException("deezer.getUserData returned no valid license_token")
    if not isinstance(quality, dict):
        raise DeezerApiException("deezer.getUserData returned no valid web_sound_quality")
    _website_quota.record_success()
    return current_license, quality


# quality_config comes from config file
# web_sound_quality is a dict coming from Deezer API and depends on ARL cookie (premium subscription)
def set_song_quality(quality_config: str, web_sound_quality: dict):
    global sound_format
    flac_supported = web_sound_quality.get("lossless") is True
    if flac_supported:
        if quality_config == "flac":
            sound_format = "FLAC"
        else:
            sound_format = "MP3_320"
    else:
        if quality_config == "flac":
            print(
                "WARNING: flac quality is configured but not supported (no premium subscription?). Falling back to mp3"
            )
        sound_format = "MP3_128"


def get_file_extension() -> str:
    return "flac" if sound_format == "FLAC" else "mp3"


def get_deezer_arl() -> str:
    try:
        from src.services.app_config import get_config_value
        configured = get_config_value("deezer_arl")
        if configured:
            return configured
    except Exception as e:
        print(f"WARNING: Could not read configured Deezer ARL: {e}")
    return os.getenv("DEEZER_ARL", "")


def create_session(arl: str, proxy_server: str = "") -> requests.Session:
    header = {
        "Pragma": "no-cache",
        "Origin": "https://www.deezer.com",
        "Accept-Encoding": "gzip, deflate, br",
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": USER_AGENT,
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "Accept": "*/*",
        "Cache-Control": "no-cache",
        "X-Requested-With": "XMLHttpRequest",
        "Connection": "keep-alive",
        "Referer": "https://www.deezer.com/login",
        "DNT": "1",
    }
    client = requests.session()
    client.headers.update(header)
    # This client also fetches artwork and audio from third-party CDNs.
    client.cookies.set("arl", arl, domain="www.deezer.com", secure=True)
    client.cookies.set("comeback", "1", domain="www.deezer.com", secure=True)

    if proxy_server and len(proxy_server.strip()) > 0:
        client.proxies.update({"https": proxy_server})
    return client


def _active_session() -> requests.Session:
    if session is None:
        raise DeezerApiException("Deezer session is not initialized. Check the saved server session.")
    return session


def install_session(client: requests.Session | None, quality: str) -> None:
    global session, _pending_quality, license_token
    with _quality_lock:
        session = client
        license_token = {}
        _pending_quality = quality


def init_deezer_session(proxy_server: str = "", quality: str = "mp3", arl: str | None = None):
    # No provider request on the API startup path. The first cold request validates
    # the account under _quality_lock. On failure it stays pending and raises.
    install_session(create_session(arl or get_deezer_arl(), proxy_server), quality)


def _initialize_account_quality() -> None:
    global _pending_quality, license_token
    with _quality_lock:
        if _pending_quality is not None:
            license_token, capabilities = get_user_data()
            set_song_quality(_pending_quality, capabilities)
            _pending_quality = None


class Deezer404Exception(Exception):
    pass


class Deezer403Exception(Exception):
    pass


class DeezerApiException(Exception):
    pass


class TrackFormatUnavailable(DeezerApiException):
    """Deezer has no download URL for this track in the requested format.

    Not transient — retrying the same format won't help; try another quality.
    """


class TruncatedDownload(DeezerApiException):
    """The CDN returned fewer audio bytes than the track's declared size.

    Treated as transient: a fresh request often returns the full body.
    """


# HTTP statuses worth retrying (server-side / gateway hiccups).
_TRANSIENT_STATUS = {500, 502, 503, 504}
# MP3 qualities in descending order; used as download fallbacks.
_MP3_FORMATS = ["MP3_320", "MP3_256", "MP3_128", "MP3_64"]


def _is_transient(exc: Exception) -> bool:
    """Whether an error is worth retrying with backoff (vs. giving up now)."""
    if isinstance(exc, TrackFormatUnavailable):
        return False
    if isinstance(exc, TruncatedDownload):
        return True
    if isinstance(exc, requests.exceptions.RequestException):
        resp = getattr(exc, "response", None)
        return resp is None or resp.status_code in _TRANSIENT_STATUS
    return False


def _retry_transient(fn, *, attempts: int = 3, base_delay: float = 0.7):
    """Call ``fn`` up to ``attempts`` times, backing off on transient errors.

    Non-transient errors (e.g. format unavailable) raise immediately — no point
    hammering Deezer for something that won't change.
    """
    last: Exception | None = None
    for n in range(attempts):
        try:
            return fn()
        except Exception as exc:  # noqa: BLE001 — re-raised below; never swallowed
            last = exc
            if not _is_transient(exc) or n == attempts - 1:
                raise
            time.sleep(base_delay * (2 ** n))
    assert last is not None
    raise last


class ScriptExtractor(html.parser.HTMLParser):
    """extract <script> tag contents from a html page"""

    def __init__(self):
        html.parser.HTMLParser.__init__(self)
        self.scripts = []
        self.curtag = None

    def handle_starttag(self, tag, attrs):
        self.curtag = tag.lower()

    def handle_data(self, data):
        if self.curtag == "script":
            self.scripts.append(data)

    def handle_endtag(self, tag):
        self.curtag = None


def md5hex(data):
    """return hex string of md5 of the given string"""
    # type(data): bytes
    # returns: bytes
    h = MD5.new()
    h.update(data)
    return b2a_hex(h.digest())


def hexaescrypt(data, key):
    """returns hex string of aes encrypted data"""
    c = AES.new(key.encode(), AES.MODE_ECB)
    return b2a_hex(c.encrypt(data))


def genurlkey(songid, md5origin, mediaver=4, fmt=1):
    """Calculate the deezer download url given the songid, origin and media+format"""
    data_concat = b"\xa4".join(
        _
        for _ in [
            md5origin.encode(),
            str(fmt).encode(),
            str(songid).encode(),
            str(mediaver).encode(),
        ]
    )
    data = b"\xa4".join([md5hex(data_concat), data_concat]) + b"\xa4"
    if len(data) % 16 != 0:
        data += b"\0" * (16 - len(data) % 16)
    return hexaescrypt(data, "jo6aey6haid2Teih")


def calcbfkey(songid):
    """Calculate the Blowfish decrypt key for a given songid"""
    key = b"g4el58wc0zvf9na1"
    songid_md5 = md5hex(songid.encode())

    xor_op = lambda i: chr(songid_md5[i] ^ songid_md5[i + 16] ^ key[i])
    decrypt_key = "".join([xor_op(i) for i in range(16)])
    return decrypt_key


def blowfishDecrypt(data, key):
    iv = a2b_hex("0001020304050607")
    c = Blowfish.new(key.encode(), Blowfish.MODE_CBC, iv)
    return c.decrypt(data)


# Blocks between progress reports: 32 x 2048 bytes = 64 KiB of audio.
_PROGRESS_BLOCKS = 32


def decryptfile(fh, key, fo, on_progress=None):
    """
    Decrypt data from file <fh>, and write to file <fo>.
    decrypt using blowfish with <key>.
    Only every third 2048 byte block is encrypted.

    ``on_progress(audio_bytes)`` is called every 64 KiB after the written
    bytes have been flushed to the OS, so other file handles can read them.
    """
    blockSize = 2048
    i = 0
    written = 0

    for data in fh.iter_content(blockSize):
        if not data:
            break

        isEncrypted = (i % 3) == 0
        isWholeBlock = len(data) == blockSize

        if isEncrypted and isWholeBlock:
            data = blowfishDecrypt(data, key)

        fo.write(data)
        written += len(data)
        i += 1
        if on_progress is not None and i % _PROGRESS_BLOCKS == 0:
            fo.flush()
            on_progress(written)

    return written


def _int_or_zero(raw) -> int:
    try:
        return int(raw)
    except (TypeError, ValueError):
        return 0


def writeid3v1_1(fo, song):

    # Bugfix changed song["SNG_TITLE... to song.get("SNG_TITLE... to avoid 'key-error' in case the key does not exist
    def song_get(song, key):
        try:
            return song.get(key).encode("utf-8")
        except:
            return b""

    def album_get(key):
        try:
            return ((song.get("_ALBUM_DATA") or song).get(key) or "").encode("utf-8")
        except:
            return b""

    # what struct.pack expects
    # B => int
    # s => bytes
    data = struct.pack(
        "3s" "30s" "30s" "30s" "4s" "28sB" "B" "B",
        b"TAG",  # header
        song_get(song, "SNG_TITLE"),  # title
        song_get(song, "ART_NAME"),  # artist
        song_get(song, "ALB_TITLE"),  # album
        album_get("PHYSICAL_RELEASE_DATE"),  # year
        album_get("LABEL_NAME"),
        0,  # comment
        _int_or_zero(song_get(song, "TRACK_NUMBER")),  # tracknum
        255,  # genre
    )

    fo.write(data)


def downloadpicture(pic_idid):
    resp = _active_session().get(get_picture_link(pic_idid), timeout=REQUEST_TIMEOUT)
    return resp.content


def get_picture_link(pic_idid):
    setting_domain_img = "https://e-cdns-images.dzcdn.net/images"
    url = setting_domain_img + "/cover/" + pic_idid + "/1200x1200.jpg"
    return url


def writeid3v2(fo, song, *, embed_cover: bool = False):

    def make28bit(x):
        return (
            ((x << 3) & 0x7F000000)
            | ((x << 2) & 0x7F0000)
            | ((x << 1) & 0x7F00)
            | (x & 0x7F)
        )

    def maketag(tag, content):
        return struct.pack(">4sLH", tag.encode("ascii"), len(content), 0) + content

    def album_get(key):
        try:
            return (song.get("_ALBUM_DATA") or song).get(key) or ""
        except:
            # raise
            return ""

    def song_get(song, key):
        try:
            return song[key]
        except:
            # raise
            return ""

    def makeutf8(txt):
        # return b"\x03" + txt.encode('utf-8')
        return "\x03{}".format(txt).encode()

    def makepic(data):
        imgframe = (
            b"\x00",  # text encoding
            b"image/jpeg",
            b"\0",  # mime type
            b"\x03",  # picture type: 'Cover (front)'
            b""[:64],
            b"\0",  # description
            data,
        )

        return b"".join(imgframe)

    # get Data as DDMM
    try:
        phyDate_YYYYMMDD = album_get("PHYSICAL_RELEASE_DATE").split("-")  #'2008-11-21'
        phyDate_DDMM = phyDate_YYYYMMDD[2] + phyDate_YYYYMMDD[1]
    except:
        phyDate_DDMM = ""

    # get size of first item in the list that is not 0
    try:
        FileSize = [
            song_get(song, i)
            for i in (
                "FILESIZE_AAC_64",
                "FILESIZE_MP3_320",
                "FILESIZE_MP3_256",
                "FILESIZE_MP3_64",
                "FILESIZE",
            )
            if song_get(song, i)
        ][0]
    except:
        FileSize = 0

    track = ""
    try:
        track = "%02s" % song["TRACK_NUMBER"]
        track += "/%02s" % album_get("TRACKS")
    except:
        pass

    # http://id3.org/id3v2.3.0#Attached_picture
    id3 = [
        maketag("TRCK", makeutf8(track)),
        maketag("TLEN", makeutf8(str(int(song["DURATION"]) * 1000))),
        maketag("TORY", makeutf8(str(album_get("PHYSICAL_RELEASE_DATE")[:4]))),
        maketag("TYER", makeutf8(str(album_get("DIGITAL_RELEASE_DATE")[:4]))),
        maketag("TDAT", makeutf8(str(phyDate_DDMM))),
        maketag("TPUB", makeutf8(album_get("LABEL_NAME"))),
        maketag("TSIZ", makeutf8(str(FileSize))),
        maketag("TFLT", makeutf8("MPG/3")),
    ]
    id3.extend(
        [
            maketag(ID_id3_frame, makeutf8(song_get(song, ID_song)))
            for (ID_id3_frame, ID_song) in (
                ("TALB", "ALB_TITLE"),
                ("TPE1", "ART_NAME"),
                ("TPE2", "ART_NAME"),
                ("TPOS", "DISK_NUMBER"),
                ("TIT2", "SNG_TITLE"),
                ("TSRC", "ISRC"),
            )
        ]
    )

    if embed_cover and song.get("ALB_PICTURE"):
        try:
            id3.append(maketag("APIC", makepic(downloadpicture(song["ALB_PICTURE"]))))
        except Exception as e:
            print("ERROR: no album cover?", e)

    id3data = b"".join(id3)

    hdr = struct.pack(
        ">" "3s" "H" "B" "L",
        "ID3".encode("ascii"),
        0x300,  # version
        0x00,  # flags
        make28bit(len(id3data)),
    )

    fo.write(hdr)
    fo.write(id3data)


def inject_cover_art_to_mp3(source_path: str, cover_bytes: bytes, dest_path: str) -> None:
    """Copy an MP3 file to ``dest_path`` with an embedded ID3v2.3 APIC JPEG frame.

    Used exclusively during playlist ZIP export so live streaming avoids fetching
    and bundling 1200px cover images in every stream.
    """
    def _make28bit(x: int) -> int:
        return (
            ((x << 3) & 0x7F000000)
            | ((x << 2) & 0x7F0000)
            | ((x << 1) & 0x7F00)
            | (x & 0x7F)
        )

    def _from28bit(b: bytes) -> int:
        return ((b[0] & 0x7F) << 21) | ((b[1] & 0x7F) << 14) | ((b[2] & 0x7F) << 7) | (b[3] & 0x7F)

    apic_body = b"".join((b"\x00", b"image/jpeg", b"\x00", b"\x03", b"\x00", cover_bytes))
    apic_frame = struct.pack(">4sLH", b"APIC", len(apic_body), 0) + apic_body

    with open(source_path, "rb") as src:
        raw = src.read()

    if raw[:3] == b"ID3" and len(raw) >= 10:
        existing_size = _from28bit(raw[6:10])
        existing_frames = raw[10 : 10 + existing_size]
        audio_payload = raw[10 + existing_size :]
        if b"APIC" in existing_frames:
            with open(dest_path, "wb") as dst:
                dst.write(raw)
            return
        new_frames = existing_frames + apic_frame
        new_hdr = struct.pack(">3sHBL", b"ID3", 0x300, 0x00, _make28bit(len(new_frames)))
        with open(dest_path, "wb") as dst:
            dst.write(new_hdr)
            dst.write(new_frames)
            dst.write(audio_payload)
    else:
        new_hdr = struct.pack(">3sHBL", b"ID3", 0x300, 0x00, _make28bit(len(apic_frame)))
        with open(dest_path, "wb") as dst:
            dst.write(new_hdr)
            dst.write(apic_frame)
            dst.write(raw)


def get_song_url(track_token: str, fmt: str | None = None) -> str:
    """Resolve a CDN download URL for ``track_token`` in ``fmt`` (default: the
    session's configured ``sound_format``).

    Raises ``TrackFormatUnavailable`` when Deezer has no source for that format
    (caller should try another quality) and lets network errors propagate as
    ``requests`` exceptions so the retry layer can back off.
    """
    _media_quota.check_cooldown()
    fmt = fmt or sound_format
    # License tokens expire independently of the ARL. A cold download must use
    # the current license instead of one captured when the process started.
    current_license, _ = get_user_data()
    response = requests.post(
        "https://media.deezer.com/v1/get_url",
        json={
            "license_token": current_license,
            "media": [
                {
                    "type": "FULL",
                    "formats": [{"cipher": "BF_CBC_STRIPE", "format": fmt}],
                }
            ],
            "track_tokens": [track_token],
        },
        headers={"User-Agent": USER_AGENT},
        timeout=REQUEST_TIMEOUT,
    )
    _check_quota(response, _media_quota)
    if response.status_code == 403:
        raise Deezer403Exception(
            f"Deezer denied full-track playback in {fmt} (HTTP 403). "
            "Check DEEZER_ARL and the account's playback rights."
        )
    response.raise_for_status()
    data = response.json()
    _check_quota(response, _media_quota, data)

    entry = (data.get("data") or [None])[0]
    if not entry or "errors" in entry:
        msg = (
            entry["errors"][0]["message"]
            if entry and entry.get("errors")
            else "no media returned"
        )
        raise TrackFormatUnavailable(f"format {fmt} unavailable: {msg}")

    url = entry["media"][0]["sources"][0]["url"]
    _media_quota.record_success()
    return url


def _candidate_formats(song: dict, preferred_format: str | None = None) -> list[str]:
    """Formats to attempt, best first for the requested tier.

    ``preferred_format`` overrides the global ``sound_format`` (used for
    per-request quality tiers: ``FLAC`` for lossless, ``MP3_320`` for high,
    ``MP3_128`` for data-saver).
    """
    target = preferred_format or sound_format or "MP3_128"
    if target == "MP3_128":
        order = ["MP3_128", "MP3_64", "MP3_256", "MP3_320"]
    elif target == "FLAC":
        order = ["FLAC"] + list(_MP3_FORMATS)
    else:
        order = (["FLAC"] if target == "FLAC" else []) + list(_MP3_FORMATS)
        if target in order:
            order.remove(target)
        order.insert(0, target)

    available = [f for f in order if int(song.get(f"FILESIZE_{f}", 0) or 0) > 0]
    seen: set[str] = set()
    available = [f for f in available if not (f in seen or seen.add(f))]
    return available or [target]


# writeid3v1_1 always appends a fixed 128-byte ID3v1 tag.
_ID3V1_SIZE = 128


def _cdn_audio_size(response, fmt: str) -> int:
    """Exact encrypted (= decrypted) audio size from the CDN response.

    The stripe cipher keeps the length, so this plus the ID3 tags is the final
    file size, known before the first audio byte. Streaming a track while it
    downloads depends on it, so a missing or encoded length is an error.
    """
    encoding = response.headers.get("Content-Encoding", "identity")
    if encoding.lower() != "identity":
        raise DeezerApiException(
            f"CDN sent {fmt} audio with Content-Encoding {encoding!r}; "
            "expected the raw stream"
        )
    raw = response.headers.get("Content-Length")
    if raw is None:
        raise DeezerApiException(f"CDN response for {fmt} audio has no Content-Length")
    try:
        size = int(raw)
    except ValueError as exc:
        raise DeezerApiException(
            f"CDN response for {fmt} audio has an invalid Content-Length {raw!r}"
        ) from exc
    if size <= 0:
        raise DeezerApiException(f"CDN response for {fmt} audio has Content-Length {size}")
    return size


def _fetch_to_file(
    url: str,
    key: bytes,
    song: dict,
    fmt: str,
    output_file: str,
    *,
    embed_cover: bool = False,
    progress=None,
) -> None:
    """Stream + decrypt one CDN URL to disk, then verify it isn't truncated.

    FLAC streams are written verbatim without ID3v2/ID3v1.1 headers because
    prepending ID3 bytes corrupts native FLAC decoders.

    Raises ``TruncatedDownload`` (retryable) on a short body so a CDN glitch
    doesn't get cached as a corrupt, unplayable file.

    ``progress`` (optional) is told about every attempt so readers can stream
    the growing file: ``begin_attempt()`` before ``output_file`` is truncated,
    ``started(path, total_bytes, written_bytes, fmt)`` once the final size is
    known, then ``wrote(written_bytes)`` as audio is flushed.
    """
    is_flac = fmt.upper() == "FLAC"
    if progress is not None:
        progress.begin_attempt()
    _audio_quota.check_cooldown()
    with _active_session().get(
        url,
        stream=True,
        timeout=REQUEST_TIMEOUT,
        # The byte count must match Content-Length; no transparent gzip.
        headers={"Accept-Encoding": "identity"},
    ) as response:
        _check_quota(response, _audio_quota)
        response.raise_for_status()
        _audio_quota.record_success()
        audio_size = _cdn_audio_size(response, fmt)
        expected = int(song.get(f"FILESIZE_{fmt}", 0) or song.get("FILESIZE", 0) or 0)
        if expected > 0 and audio_size < expected * 0.9:
            raise TruncatedDownload(
                f"CDN offers {audio_size} audio bytes, expected ~{expected} ({fmt})"
            )
        if expected == 0 and audio_size < 4096:
            raise TruncatedDownload(f"CDN offers only {audio_size} audio bytes ({fmt})")

        with open(output_file, "w+b") as fo:
            if not is_flac:
                writeid3v2(fo, song, embed_cover=embed_cover)
            header_size = fo.tell()
            total = header_size + audio_size + (0 if is_flac else _ID3V1_SIZE)
            on_progress = None
            if progress is not None:
                fo.flush()
                progress.started(output_file, total, header_size, fmt)
                on_progress = lambda audio: progress.wrote(header_size + audio)  # noqa: E731
            audio_bytes = decryptfile(response, key, fo, on_progress)
            if audio_bytes != audio_size:
                raise TruncatedDownload(
                    f"got {audio_bytes} audio bytes, CDN announced {audio_size} ({fmt})"
                )
            if not is_flac:
                writeid3v1_1(fo, song)
            if fo.tell() != total:
                raise DeezerApiException(
                    f"wrote {fo.tell()} bytes for {fmt} audio, expected {total}"
                )
            if progress is not None:
                fo.flush()
                progress.wrote(total)


def download_song(
    song: dict,
    output_file: str,
    *,
    fmt_override: str | None = None,
    embed_cover: bool = False,
    progress=None,
) -> str:
    """Download + decrypt a Deezer track to ``output_file`` and return the format used.

    ``progress`` receives the per-attempt callbacks of ``_fetch_to_file`` so
    the growing file can be streamed before the download finishes.

    Resilient to transient failures: retries network/CDN hiccups with backoff,
    falls back across the qualities the track offers, and finally tries Deezer's
    FALLBACK track. Only after *every* option is exhausted does it raise loudly
    — a corrupt/partial file is never left behind or served.
    """
    assert type(song) is dict, "song must be a dict"
    assert type(output_file) is str, "output_file must be a str"
    prepare_download()

    # Try the primary track, then Deezer's designated FALLBACK track (if any).
    candidates = [song] + ([song["FALLBACK"]] if "FALLBACK" in song else [])
    errors: list[str] = []

    for cand in candidates:
        if not cand.get("TRACK_TOKEN") or not cand.get("SNG_ID"):
            errors.append(f"track {cand.get('SNG_ID')}: missing token")
            continue
        key = calcbfkey(cand["SNG_ID"])
        for fmt in _candidate_formats(cand, preferred_format=fmt_override):
            try:
                url = _retry_transient(lambda: get_song_url(cand["TRACK_TOKEN"], fmt))
            except (Deezer403Exception, RateLimited):
                # Authentication/rights failures cannot be fixed by retrying
                # other audio qualities or a different version of the track.
                raise
            except TrackFormatUnavailable as e:
                errors.append(str(e))
                continue
            except Exception as e:  # noqa: BLE001 — recorded and surfaced below
                errors.append(f"url {fmt}: {e}")
                continue
            try:
                _retry_transient(
                    lambda: _fetch_to_file(
                        url,
                        key,
                        cand,
                        fmt,
                        output_file,
                        embed_cover=embed_cover,
                        progress=progress,
                    )
                )
            except RateLimited:
                raise
            except Exception as e:  # noqa: BLE001 — recorded and surfaced below
                errors.append(f"download {fmt}: {e}")
                continue
            print(f"Download finished ({fmt}, track {cand['SNG_ID']}): {output_file}")
            return fmt

    raise DeezerApiException(
        f"Track {song.get('SNG_ID')} could not be downloaded after "
        f"{len(errors)} attempt(s). It may be unavailable in this region. "
        f"Last errors: {'; '.join(errors[-4:])}"
    )


def get_song_infos_from_deezer_website(search_type, id):
    # search_type: either one of the constants: TYPE_TRACK|TYPE_ALBUM|TYPE_PLAYLIST
    # id: deezer_id of the song/album/playlist (like https://www.deezer.com/de/track/823267272)
    # return: if TYPE_TRACK => song (dict grabbed from the website with information about a song)
    # return: if TYPE_ALBUM|TYPE_PLAYLIST => list of songs
    # raises
    # Deezer404Exception if
    # 1. open playlist https://www.deezer.com/de/playlist/1180748301 and click on song Honey from Moby in a new tab:
    # 2. Deezer gives you a 404: https://www.deezer.com/de/track/68925038
    # Deezer403Exception if we are not logged in

    expected_types = {TYPE_TRACK: "song", TYPE_ALBUM: "album", TYPE_PLAYLIST: "playlist"}
    if search_type not in expected_types:
        raise DeezerApiException(f"Unsupported Deezer page type: {search_type}")
    client = _active_session()
    context = f"Deezer {search_type} {id}"
    url = "https://www.deezer.com/us/{}/{}".format(search_type, id)
    attempts = 0

    def fetch_page():
        nonlocal attempts
        attempts += 1
        _website_quota.check_cooldown()
        response = client.get(url, timeout=REQUEST_TIMEOUT)
        _check_quota(response, _website_quota)
        if response.status_code == 404:
            raise Deezer404Exception(f"{context} page not found (HTTP 404)")
        if response.status_code in (401, 403):
            raise Deezer403Exception(
                f"{context} page denied access (HTTP {response.status_code})"
            )
        response.raise_for_status()
        _website_quota.record_success()
        return response

    try:
        # A cold track page can time out once while the same account and track
        # work immediately afterward. Retry this idempotent GET once, matching
        # the existing media/CDN policy without retrying schema/auth failures.
        resp = _retry_transient(fetch_page, attempts=2)
    except requests.exceptions.HTTPError as exc:
        status = exc.response.status_code if exc.response is not None else "unknown"
        raise requests.exceptions.HTTPError(
            f"{context} page request to www.deezer.com failed "
            f"(HTTP {status}) after {attempts} attempt(s)",
            response=exc.response,
        ) from exc
    except requests.exceptions.RequestException as exc:
        raise DeezerApiException(
            f"{context} page request to www.deezer.com failed "
            f"({type(exc).__name__}) after {attempts} attempt(s)"
        ) from exc

    parser = ScriptExtractor()
    parser.feed(resp.text)
    parser.close()

    page_state = None
    for script in parser.scripts:
        assignment = re.search(r"\b__DZR_APP_STATE__\s*=\s*", script)
        if assignment:
            try:
                page_state, _ = json.JSONDecoder().raw_decode(script[assignment.end():])
            except ValueError as exc:
                raise DeezerApiException(f"{context} page contains invalid playback JSON") from exc
            break

    if not isinstance(page_state, dict):
        raise DeezerApiException(f"{context} page has no valid __DZR_APP_STATE__ metadata")
    page_data = page_state.get("DATA")
    if not isinstance(page_data, dict) or page_data.get("__TYPE__") != expected_types[search_type]:
        raise DeezerApiException(f"{context} page has unexpected DATA metadata")

    # Deezer no longer includes MD5_ORIGIN in its pages. The media API uses
    # TRACK_TOKEN instead; validate the parsed playback data, not a legacy
    # substring that incorrectly made valid sessions look unauthenticated.
    if search_type == TYPE_TRACK:
        songs = [page_data]
    else:
        collection = page_state.get("SONGS")
        if not isinstance(collection, dict) or not isinstance(collection.get("data"), list):
            raise DeezerApiException(f"{context} page has no valid SONGS collection")
        songs = collection["data"]

    for index, song in enumerate(songs):
        if not isinstance(song, dict) or not song.get("SNG_ID"):
            raise DeezerApiException(f"{context} song {index + 1} has no valid SNG_ID")
        token = song.get("TRACK_TOKEN")
        if not isinstance(token, str) or not token.strip():
            raise Deezer403Exception(
                f"{context} song {song['SNG_ID']} has no TRACK_TOKEN; "
                "authenticated playback metadata is unavailable"
            )
        if search_type != TYPE_TRACK:
            # Keep page metadata per song so concurrent tag writers cannot
            # accidentally use a different album's data.
            song["_ALBUM_DATA"] = page_data

    return songs[0] if search_type == TYPE_TRACK else songs


def deezer_search(search, search_type):
    # search: string (What are you looking for?)
    # search_type: either one of the constants: TYPE_TRACK|TYPE_ALBUM|TYPE_ALBUM_TRACK (TYPE_PLAYLIST is not supported)
    # return: list of dicts (keys depend on search_type)

    if search_type not in [TYPE_TRACK, TYPE_ALBUM, TYPE_ALBUM_TRACK]:
        print("ERROR: search_type is wrong: {}".format(search_type))
        return []
    search = urllib.parse.quote_plus(search)
    if search_type == TYPE_ALBUM_TRACK:
        resp = get_song_infos_from_deezer_website(TYPE_ALBUM, search)
    else:
        try:
            resp = _active_session().get(
                "https://api.deezer.com/search/{}?q={}".format(search_type, search),
                timeout=REQUEST_TIMEOUT,
            )
            resp.raise_for_status()
            data = resp.json()
            resp = data["data"]
        except (requests.exceptions.RequestException, KeyError) as e:
            raise DeezerApiException(
                f"Could not search for track '{search}': {e}"
            ) from e
    return_nice = []
    for item in resp:
        i = {}
        if search_type == TYPE_ALBUM:
            i["id"] = str(item["id"])
            i["id_type"] = TYPE_ALBUM
            i["album"] = item["title"]
            i["album_id"] = item["id"]
            i["img_url"] = item["cover_small"]
            i["artist"] = item["artist"]["name"]
            i["title"] = ""
            i["preview_url"] = ""

        if search_type == TYPE_TRACK:
            i["id"] = str(item["id"])
            i["id_type"] = TYPE_TRACK
            i["title"] = item["title"]
            i["img_url"] = item["album"]["cover_small"]
            i["album"] = item["album"]["title"]
            i["album_id"] = item["album"]["id"]
            i["artist"] = item["artist"]["name"]
            i["preview_url"] = item["preview"]

        if search_type == TYPE_ALBUM_TRACK:
            i["id"] = str(item["SNG_ID"])
            i["id_type"] = TYPE_TRACK
            i["title"] = item["SNG_TITLE"]
            i["img_url"] = ""  # item['album']['cover_small']
            i["album"] = item["ALB_TITLE"]
            i["album_id"] = item["ALB_ID"]
            i["artist"] = item["ART_NAME"]
            i["preview_url"] = next(
                media["HREF"] for media in item["MEDIA"] if media["TYPE"] == "preview"
            )

        return_nice.append(i)
    return return_nice


def parse_deezer_playlist(playlist_id):
    # playlist_id: id of the playlist or the url of it
    # e.g. https://www.deezer.com/de/playlist/6046721604 or 6046721604
    # return (playlist_name, list of songs) (song is a dict with information about the song)
    # raises DeezerApiException if something with the Deezer API is broken

    try:
        playlist_id = re.search(r"\d+", playlist_id).group(0)
    except AttributeError:
        raise DeezerApiException(
            "ERROR: Regex (\\d+) for playlist_id failed. You gave me '{}'".format(
                playlist_id
            )
        )

    url_get_csrf_token = "https://www.deezer.com/ajax/gw-light.php?method=deezer.getUserData&input=3&api_version=1.0&api_token="
    client = _active_session()
    req = client.post(url_get_csrf_token, timeout=REQUEST_TIMEOUT)
    csrf_token = req.json()["results"]["checkForm"]

    url_get_playlist_songs = "https://www.deezer.com/ajax/gw-light.php?method=deezer.pagePlaylist&input=3&api_version=1.0&api_token={}".format(
        csrf_token
    )
    data = {
        "playlist_id": int(playlist_id),
        "start": 0,
        "tab": 0,
        "header": True,
        "lang": "de",
        "nb": 500,
    }
    req = client.post(url_get_playlist_songs, json=data, timeout=REQUEST_TIMEOUT)
    json = req.json()

    if len(json["error"]) > 0:
        raise DeezerApiException("ERROR: deezer api said {}".format(json["error"]))
    json_data = json["results"]

    playlist_name = json_data["DATA"]["TITLE"]
    number_songs = json_data["DATA"]["NB_SONG"]
    print("Playlist '{}' has {} songs".format(playlist_name, number_songs))

    print("Got {} songs from API".format(json_data["SONGS"]["count"]))
    return playlist_name, json_data["SONGS"]["data"]


_GW_URL = "https://www.deezer.com/ajax/gw-light.php"
# gw-light usually answers within a second, but now and then leaves a request
# unanswered while the next one succeeds at once. These calls only read, so stop
# waiting early and ask once more; a second miss fails loud.
_GW_TIMEOUT = (5, 8)
_GW_ATTEMPTS = 2


def _gw_post(failure: str, **request) -> requests.Response:
    """POST to gw-light; one transient transport failure is asked again."""
    attempts = 0

    def send():
        nonlocal attempts
        attempts += 1
        _website_quota.check_cooldown()
        try:
            response = _active_session().post(_GW_URL, timeout=_GW_TIMEOUT, **request)
            _check_quota(response, _website_quota)
            response.raise_for_status()
        except requests.exceptions.RequestException as exc:
            logger.warning("%s (%s), attempt %d", failure, type(exc).__name__, attempts)
            raise
        return response

    try:
        return _retry_transient(send, attempts=_GW_ATTEMPTS)
    except requests.exceptions.RequestException as exc:
        raise DeezerApiException(
            f"{failure} ({type(exc).__name__}) after {attempts} attempt(s)"
        ) from exc


def _gw_call(method: str, body: dict) -> dict:
    """Call an authenticated gw-light method and return its ``results`` object.

    gw-light answers HTTP 200 even for failures and puts them in ``error``;
    every such answer is raised, never read as an empty result.
    """
    if session is None:
        raise DeezerApiException("Deezer session is not initialized")
    user = _gw_post(
        f"{method}: deezer.getUserData for the API token failed",
        params={"method": "deezer.getUserData", "input": 3, "api_version": "1.0", "api_token": ""},
    )
    try:
        user_payload = user.json()
        _check_quota(user, _website_quota, user_payload)
        user_results = user_payload.get("results")
    except (ValueError, AttributeError) as exc:
        raise DeezerApiException(
            f"{method}: deezer.getUserData for the API token failed ({type(exc).__name__})"
        ) from exc
    if not isinstance(user_results, dict) or not isinstance(user_results.get("USER"), dict):
        raise DeezerApiException(f"{method}: deezer.getUserData returned no USER metadata")
    if user_results["USER"].get("USER_ID") in (0, "0"):
        raise Deezer403Exception(
            "DEEZER_ARL is invalid or expired: Deezer returned an anonymous user "
            "(USER_ID=0). Update DEEZER_ARL in the server configuration."
        )
    token = user_results.get("checkForm")
    if not isinstance(token, str) or not token:
        raise DeezerApiException(f"{method}: deezer.getUserData returned no API token (checkForm)")
    response = _gw_post(
        f"{method} request failed",
        params={"method": method, "input": 3, "api_version": "1.0", "api_token": token},
        json=body,
    )
    try:
        payload = response.json()
    except ValueError as exc:
        raise DeezerApiException(f"{method} returned invalid JSON") from exc
    if not isinstance(payload, dict):
        raise DeezerApiException(f"{method} returned a non-object response")
    _check_quota(response, _website_quota, payload)
    if payload.get("error"):
        raise DeezerApiException(f"{method} failed: Deezer said {payload['error']!r}")
    results = payload.get("results")
    if not isinstance(results, dict):
        raise DeezerApiException(f"{method} returned no results object")
    _website_quota.record_success()
    return results


def get_search_track_mix(sng_id: str) -> list[dict]:
    """Deezer's own "Track mix" for a song: similar songs across artists.

    The same recommender the Deezer apps use for a song radio. Starts with the
    seed itself; callers drop it. Returns raw gw song objects (``SNG_ID``,
    ``ART_NAME``, ``ARTISTS``, ``ALB_PICTURE``, ``ISRC``, ...).
    """
    results = _gw_call(
        "song.getSearchTrackMix",
        {"sng_id": str(sng_id), "start_with_input_track": "true"},
    )
    data = results.get("data")
    if not isinstance(data, list):
        raise DeezerApiException(
            f"song.getSearchTrackMix for {sng_id} returned no data list"
        )
    for index, item in enumerate(data):
        if not isinstance(item, dict):
            raise DeezerApiException(
                f"song.getSearchTrackMix for {sng_id} returned a non-object item at {index}"
            )
    return data


def get_artist_page(art_id: str, lang: str = "de") -> dict:
    """The Deezer web app's artist page (``DATA``, ``BIO``, ``RELATED_ARTISTS``, ...)."""
    results = _gw_call("deezer.pageArtist", {"art_id": str(art_id), "lang": lang, "tab": 0})
    if not isinstance(results.get("DATA"), dict):
        raise DeezerApiException(f"deezer.pageArtist for {art_id} returned no DATA object")
    return results


def get_playlist_songs(playlist_id: str, nb: int = 100, lang: str = "de") -> list[dict]:
    """Songs of a playlist from the web app's playlist page, as raw gw objects.

    Unlike the public ``/playlist/{id}/tracks`` these carry ``ARTISTS`` inline,
    so normalizing them costs no per-track detail request.
    """
    results = _gw_call(
        "deezer.pagePlaylist",
        {"playlist_id": str(playlist_id), "start": 0, "nb": nb, "tab": 0, "header": True, "lang": lang},
    )
    songs = results.get("SONGS")
    data = songs.get("data") if isinstance(songs, dict) else None
    if not isinstance(data, list):
        raise DeezerApiException(f"deezer.pagePlaylist for {playlist_id} returned no SONGS.data list")
    for index, item in enumerate(data):
        if not isinstance(item, dict):
            raise DeezerApiException(
                f"deezer.pagePlaylist for {playlist_id} returned a non-object song at {index}"
            )
    return data


def get_deezer_favorites(user_id: str) -> Optional[Sequence[int]]:
    if not user_id.isnumeric():
        raise Exception(f"User id '{user_id}' must be numeric")
    client = _active_session()
    resp = client.get(
        f"https://api.deezer.com/user/{user_id}/tracks?limit=10000000000",
        timeout=REQUEST_TIMEOUT,
    )
    assert (
        resp.status_code == 200
    ), f"got invalid status asking for favorite song\n{resp.text}s"
    resp_json = resp.json()
    if "error" in resp_json.keys():
        raise Exception(
            f"Upstream api error getting favorite songs for user {user_id}:\n{resp_json['error']}"
        )
    # check is set next

    while "next" in resp_json.keys():
        resp = client.get(resp_json["next"], timeout=REQUEST_TIMEOUT)
        assert (
            resp.status_code == 200
        ), f"got invalid status asking for favorite song\n{resp.text}s"
        resp_json_next = resp.json()
        if "error" in resp_json_next.keys():
            raise Exception(
                f"Upstream api error getting favorite songs for user {user_id}:\n{resp_json_next['error']}"
            )
        resp_json["data"] += resp_json_next["data"]

        if "next" in resp_json_next.keys():
            resp_json["next"] = resp_json_next["next"]
        else:
            del resp_json["next"]

    print(f"Got {resp_json['total']} favorite songs for user {user_id} from the api")
    songs = [song["id"] for song in resp_json["data"]]
    return songs


def test_deezer_login():
    print("Let's check if the deezer login is still working")
    try:
        get_user_data()
        song = get_song_infos_from_deezer_website(TYPE_TRACK, "3135556")
    except (Deezer403Exception, Deezer404Exception) as msg:
        print(msg)
        print("Login is not working anymore.")
        return False

    if song:
        print("Login is still working.")
        return True
    else:
        print("Login is not working anymore.")
        return False


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "check-login":
        test_deezer_login()
