"""Synchronized (time-stamped) song lyrics via public providers.

Returns parsed LRC lines [{t, text}] so the client can show a karaoke-style
view that follows playback. Source: lrclib.net (line timestamps only); word
timestamps come from the local karaoke recognizer, see ``services.lyrics_alignment``.
"""
import json
import logging
import math
import re
from dataclasses import dataclass
from typing import Literal

import requests
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..db.models import StoredLyrics, StoredLyricsTranslation, User
from ..db.session import get_db, release_connection
from ..http_failure import UPSTREAM_FAILURE_STATUS, UpstreamFailure
from ..identifiers import is_deezer_id
from ..schemas.lyrics_translation import (
    LyricsTranslationResponse,
    LyricsVariant,
    TranslatedLyricsLine,
    TranslationLanguage,
)
from ..services import lyric_search, lyrics_alignment, lyrics_jobs, lyrics_translation
from ..services.concurrency import ActiveLoads, lyrics_write_lock
from ..services.karaoke import ASR_SOURCE

router = APIRouter(prefix="/api", tags=["lyrics"])
logger = logging.getLogger(__name__)

_provider_loads = ActiveLoads[dict]()
_translations = ActiveLoads[LyricsTranslationResponse]()

_UA = {"User-Agent": "SpotiFrei/1.0 (https://github.com/LoggeL/spotifrei)"}
_LRC_TS = re.compile(r"\[(\d+):(\d{1,2}(?:\.\d+)?)\]")


@router.post("/search/lyrics", response_model=list[lyric_search.LineHit])
def find_lyric_lines(
    body: lyric_search.LyricSearchBody,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[lyric_search.LineHit]:
    """Search existing texts for this account's plays, likes and own playlists.

    No remote lookup, translation or transcription. The query stays out of URLs.
    """
    if len(lyric_search.tokens(body.q)) > 24:
        raise HTTPException(422, "A lyric search accepts at most 24 words")
    return lyric_search.search(db, user.id, body.q)


def _clean_title(title: str) -> str:
    t = re.sub(r"\s*[\(\[].*?[\)\]]", "", title)
    t = re.split(r"\s+-\s+", t)[0]
    return t.strip() or title


def _parse_lrc(lrc: str) -> list[dict]:
    lines: list[dict] = []
    for raw in lrc.splitlines():
        stamps = _LRC_TS.findall(raw)
        if not stamps:
            continue
        text = _LRC_TS.sub("", raw).strip()
        for mm, ss in stamps:
            lines.append({"t": round(int(mm) * 60 + float(ss), 2), "text": text})
    lines.sort(key=lambda x: x["t"])
    return lines


def _parse_plain(plain: str) -> list[dict]:
    lines: list[dict] = []
    for raw in plain.splitlines():
        text = raw.strip()
        if text:
            lines.append({"t": 0.0, "text": text})
    return lines


def _has_text(lines: list[dict] | None) -> bool:
    return bool(lines) and any(line["text"].strip() for line in lines)


def _lrclib_entry_to_result(item: dict) -> dict | None:
    synced = item.get("syncedLyrics")
    if isinstance(synced, str) and synced.strip():
        parsed = _parse_lrc(synced)
        if _has_text(parsed):
            return {
                "lines": parsed,
                "synced": True,
                "instrumental": False,
                "source": "lrclib",
                "ai_generated": False,
            }
    if item.get("instrumental") is True:
        return {
            "lines": [],
            "synced": False,
            "instrumental": True,
            "source": "lrclib",
            "ai_generated": False,
        }
    plain = item.get("plainLyrics")
    if isinstance(plain, str) and plain.strip():
        parsed_plain = _parse_plain(plain)
        if parsed_plain:
            return {
                "lines": parsed_plain,
                "synced": False,
                "instrumental": False,
                "source": "lrclib-plain",
                "ai_generated": False,
            }
    return None


def _lrclib_entries(path: Literal["get", "search"], params: dict) -> list[dict] | None:
    """Validated entries, None for lrclib's 404 "no such track"; any failure raises.

    A failure read as "no lyrics" would send the track to the AI transcription
    and store that guess for good.
    """
    try:
        response = requests.get(
            f"https://lrclib.net/api/{path}", params=params, headers=_UA, timeout=10,
        )
        if response.status_code == 404:
            return None
        if response.status_code != 200:
            raise HTTPException(
                status_code=UPSTREAM_FAILURE_STATUS,
                detail=f"Lyrics provider lrclib /api/{path} answered HTTP {response.status_code}",
            )
        payload = response.json()
        entries = [payload] if path == "get" else payload
        if not isinstance(entries, list) or not all(
            isinstance(entry, dict)
            and ("syncedLyrics" in entry or "plainLyrics" in entry or entry.get("instrumental") is True)
            and all(entry.get(key) is None or isinstance(entry[key], str)
                    for key in ("syncedLyrics", "plainLyrics"))
            and (entry.get("instrumental") is None or isinstance(entry["instrumental"], bool))
            for entry in entries
        ):
            raise HTTPException(
                status_code=UPSTREAM_FAILURE_STATUS,
                detail=f"Lyrics provider lrclib /api/{path} returned empty or malformed data.",
            )
        return entries
    except (requests.exceptions.RequestException, ValueError) as exc:
        raise HTTPException(
            status_code=UPSTREAM_FAILURE_STATUS,
            detail=f"Lyrics provider lrclib /api/{path} failed: {type(exc).__name__}",
        ) from exc


def _lrclib_lookup(
    artist: str,
    title: str,
    *,
    album: str | None = None,
    duration_sec: int | None = None,
) -> dict | None:
    params: dict[str, object] = {"artist_name": artist, "track_name": title}
    if album and album.strip():
        params["album_name"] = album.strip()
    if duration_sec is not None and duration_sec > 0:
        params["duration"] = duration_sec
    exact = _lrclib_entries("get", params)
    if exact is not None:
        res = _lrclib_entry_to_result(exact[0])
        if res is not None:
            return res
    items = _lrclib_entries("search", {"artist_name": artist, "track_name": title})
    if items is None:
        return None
    # Prefer synced lyrics across search results before falling back to
    # instrumental or plain lyrics.
    fallback_candidate: dict | None = None
    for item in items:
        res = _lrclib_entry_to_result(item)
        if res is None:
            continue
        if res["synced"]:
            return res
        if fallback_candidate is None:
            fallback_candidate = res
    return fallback_candidate


def _fetch(
    artist: str,
    title: str,
    *,
    album: str | None = None,
    duration_sec: int | None = None,
) -> dict:
    primary = artist.split(",")[0].strip() or artist
    titles = [title]
    cleaned = _clean_title(title)
    if cleaned != title:
        titles.append(cleaned)
    fallback_result: dict | None = None
    for t in titles:
        res = _lrclib_lookup(primary, t, album=album, duration_sec=duration_sec)
        if res is None:
            continue
        if res["synced"]:
            return res
        if fallback_result is None:
            fallback_result = res
    if fallback_result is not None:
        return fallback_result
    return {
        "lines": None,
        "synced": False,
        "instrumental": False,
        "source": None,
        "ai_generated": False,
    }


def _is_karaoke_source(source: str | None) -> bool:
    return bool(source and source.startswith("karaoke"))


def _embedded_word_alignment(lines: list[dict]) -> dict[str, int] | None:
    text_lines = 0
    aligned_lines = 0
    for line in lines:
        if not str(line.get("text") or "").strip():
            continue
        text_lines += 1
        words = line.get("words")
        if isinstance(words, list) and len(words) > 0:
            aligned_lines += 1
    if aligned_lines == 0:
        return None
    return {"aligned_lines": aligned_lines, "text_lines": text_lines}


def _cached_lines(row: StoredLyrics, *, whisper: bool = False) -> list[dict] | None:
    raw = row.whisper_lines_json if whisper else row.lines_json
    if raw is None:
        return None
    lines = json.loads(raw)
    if not isinstance(lines, list):
        raise RuntimeError(f"Stored lyrics for track {row.deezer_id} are not a list.")
    if (row.instrumental and not whisper) or _has_text(lines):
        return lines
    # Older versions treated a blank transcription as a permanent hit.
    # Keep the row until a successful lookup can replace it.
    logger.warning(
        "Empty lyrics cache entry deezer_id=%s source=%s whisper=%s",
        row.deezer_id, row.whisper_source if whisper else row.source, whisper,
    )
    return None


def _takes_word_timings(row: StoredLyrics) -> bool:
    """Timed provider lyrics: right words, but timed only line by line."""
    return bool(row.synced) and not row.ai_generated and not row.instrumental


def _with_word_timings(row: StoredLyrics, transcription: list[dict]) -> dict:
    """The provider lyrics with the transcription's word timings under them."""
    lines, alignment = lyrics_alignment.align_words(
        json.loads(row.lines_json), transcription
    )
    return {
        "lines": lines,
        "synced": row.synced,
        "instrumental": False,
        "source": row.source,
        "ai_generated": False,
        "word_alignment": alignment,
    }


def _cached_transcription(row: StoredLyrics | None) -> dict | None:
    if row is None:
        return None
    secondary = not row.ai_generated
    if secondary and row.whisper_lines_json is None:
        return None
    source = row.whisper_source if secondary else row.source
    if not source:
        raise RuntimeError(f"Stored AI lyrics of track {row.deezer_id} have no source version.")
    lines = _cached_lines(row, whisper=secondary)
    if not lines:
        return None
    return {
        "lines": lines,
        "synced": True if secondary else row.synced,
        "source": source,
        "ai_generated": True,
        "cached": True,
    }


def _outdated(source: str) -> bool:
    # Preserve genuine reference alignments, including those that used
    # legacy ASR just for anchors. Only machine-generated words are replaced.
    return source.startswith(("groq", "karaoke-groq-", "karaoke-cohere2-")) and source != ASR_SOURCE


def _transcript_extent(lines: list[dict]) -> tuple[int, float]:
    """Estimate the previous word count and final onset, including line-only caches."""
    count = 0
    last = 0.0
    for line in lines:
        if words := line.get("words"):
            count += len(words)
            last = max(last, float(words[-1]["t"]))
        elif text := line.get("text", "").strip():
            count += len(text.split())
            last = max(last, float(line["t"]))
    return count, last


def _check_upgrade(lines: list[dict], previous: dict | None) -> None:
    """Reject malformed timing or a cut-off transcript before the DB write."""
    if not _has_text(lines):
        raise lyrics_jobs.RecognitionFailure("Es war kein deutlicher Gesang zu erkennen.")
    last_start = -1.0
    count = 0
    for line in lines:
        if not line.get("words") or not line.get("text", "").strip():
            raise ValueError("Empty line or missing word times in vocal transcript")
        if not math.isclose(float(line["t"]), float(line["words"][0]["t"]), abs_tol=0.001):
            raise ValueError("Vocal line and first word do not start together")
        for word in line["words"]:
            start, end = float(word["t"]), float(word["end"])
            if not (0 <= start < end < math.inf and start >= last_start and word["text"].strip()):
                raise ValueError("Invalid local word or non-monotonic vocal timestamps")
            count += 1
            last_start = start
    if not any(char.isalnum() for line in lines for char in line["text"]):
        raise lyrics_jobs.RecognitionFailure("Es war kein deutlicher Gesang zu erkennen.")
    if previous:
        old_count, old_last = _transcript_extent(previous["lines"])
        if old_count >= 50 and count * 2 < old_count and last_start < old_last * 0.75:
            raise lyrics_jobs.RecognitionFailure("Die neue Fassung wirkt unvollständig. Der bisherige Text bleibt erhalten.")


def _load_transcription(
    deezer_id: str, db: Session, *, user_id: int | None, job: lyrics_jobs.Job
) -> dict:
    # The job can have spent time in the queue. Check again before starting
    # any work, and again under the write lock after inference.
    cached = _cached_transcription(db.get(StoredLyrics, deezer_id))
    if cached and not _outdated(cached["source"]):
        return cached
    release_connection(db)
    lines = lyrics_jobs.transcribe(deezer_id, user_id=user_id, job=job)
    with lyrics_write_lock(deezer_id):
        job.check_running()
        row = db.get(StoredLyrics, deezer_id, populate_existing=True)
        cached = _cached_transcription(row)
        if cached and not _outdated(cached["source"]):
            return cached
        _check_upgrade(lines, cached)
        raw = json.dumps(lines, ensure_ascii=False, allow_nan=False)
        if row is None or row.ai_generated or _cached_lines(row) is None:
            db.merge(StoredLyrics(
                deezer_id=deezer_id, lines_json=raw, synced=True,
                source=ASR_SOURCE, ai_generated=True, instrumental=False,
            ))
        else:
            row.whisper_lines_json = raw
            row.whisper_source = ASR_SOURCE
        db.commit()
    return {"lines": lines, "synced": True, "source": ASR_SOURCE, "ai_generated": True}


@dataclass(frozen=True)
class _Preferences:
    asynchronous: bool = False
    retry: bool = False
    polling: bool = False


def _ai_variant(
    deezer_id: str, db: Session, *, user_id: int | None = None, prefs: _Preferences = _Preferences(),
) -> dict:
    cached = _cached_transcription(db.get(StoredLyrics, deezer_id, populate_existing=True))
    if cached and not _outdated(cached["source"]):
        return cached
    bind = db.get_bind()
    key = (bind, deezer_id)
    release_connection(db)

    def recognize(job: lyrics_jobs.Job) -> dict:
        # Never pass the requesting user's Session or ORM objects across
        # threads. The background work can outlive that HTTP request.
        with Session(bind, expire_on_commit=False) as worker_db:
            return _load_transcription(deezer_id, worker_db, user_id=user_id, job=job)

    def working(status: dict) -> dict:
        return {
            **(cached or {"lines": None, "synced": False, "source": None, "ai_generated": False}),
            "transcription": status,
        }

    if not lyrics_jobs.configured():
        detail = "Die lokale Gesangserkennung ist auf diesem Server nicht eingerichtet."
        if cached:
            return working({"state": "failed", "message": detail})
        raise HTTPException(status_code=503, detail=detail)
    try:
        job = lyrics_jobs.queue.submit(
            key, recognize, retry=prefs.retry,
            legacy_retry=not prefs.asynchronous and not cached,
        )
        # Legacy clients expect a full response on a cold miss. Any cached
        # version, including old Groq lyrics, is always immediately readable.
        if (cached or prefs.asynchronous) and not job.future.done():
            return working(lyrics_jobs.queue.status(key, job))
        return job.future.result()
    except Exception as exc:
        # Failed jobs are logged by the queue. Never leak a worker path, a
        # traceback or provider diagnostics into a user's player.
        message = str(exc) if isinstance(exc, lyrics_jobs.RecognitionFailure) else "Die lokale Gesangserkennung ist fehlgeschlagen."
        # A successful decode without words is a retryable lyrics miss, not
        # proof of an instrumental track. Older clients understand lines=null.
        if cached or prefs.asynchronous or isinstance(exc, lyrics_jobs.NoWords):
            return working({"state": "failed", "message": message})
        if isinstance(exc, lyrics_jobs.QueueFull):
            raise HTTPException(status_code=429, detail=message, headers={"Retry-After": "30"}) from exc
        raise UpstreamFailure(message, log_detail=f"Local recognition failed for {deezer_id}: {exc}") from exc


def _words_variant(
    deezer_id: str,
    db: Session,
    *,
    user_id: int | None = None,
    prefs: _Preferences = _Preferences(),
) -> dict:
    """Word timings for stored provider lyrics, transcribing the track if needed."""
    row = db.get(StoredLyrics, deezer_id)
    if row is None:
        raise HTTPException(
            status_code=404,
            detail=f"No lyrics stored for track {deezer_id}; load /api/lyrics first.",
        )
    if _is_karaoke_source(row.source) and row.synced and not row.instrumental:
        stored_lines = json.loads(row.lines_json)
        alignment = _embedded_word_alignment(stored_lines)
        if alignment is not None:
            return {
                "lines": stored_lines,
                "synced": row.synced,
                "instrumental": False,
                "source": row.source,
                "ai_generated": row.ai_generated,
                "word_alignment": alignment,
                "cached": True,
            }
    if not _takes_word_timings(row):
        raise HTTPException(
            status_code=409,
            detail=f"Track {deezer_id} has no timed provider lyrics to put word "
            "timings under.",
        )
    asr = _ai_variant(deezer_id, db, user_id=user_id, prefs=prefs)
    # A worker or another request may have committed through a different
    # session. Never pair a stale transcription with a changed primary.
    db.refresh(row)
    if not _takes_word_timings(row):
        raise HTTPException(status_code=409, detail="Der Songtext hat sich inzwischen geändert.")
    if "transcription" in asr and (current := _cached_transcription(row)) and not _outdated(current["source"]):
        asr = current
    if asr["lines"] and _embedded_word_alignment(asr["lines"]) is not None:
        result = _with_word_timings(row, asr["lines"])
    else:
        result = _primary_response(row, json.loads(row.lines_json))
    if "transcription" in asr:
        result["transcription"] = asr["transcription"]
    return result


def _should_persist_lyrics(result: dict) -> bool:
    return bool(result.get("instrumental")) or _has_text(result.get("lines"))


@router.get("/lyrics")
def lyrics(
    artist: str = Query(..., min_length=1),
    title: str = Query(..., min_length=1),
    deezer_id: str | None = Query(default=None),
    album: str | None = Query(default=None),
    duration_sec: int | None = Query(default=None, ge=0),
    variant: str = Query(default="default", pattern="^(default|ai|words)$"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    request: Request = None,
) -> dict:
    headers = request.headers if request is not None else {}
    prefs = _Preferences(
        asynchronous=any(p.strip().lower() == "respond-async" for p in headers.get("prefer", "").split(",")),
        retry=headers.get("x-lyrics-action") == "retry",
        polling=headers.get("x-lyrics-action") == "poll",
    )
    # Database access and providers are synchronous. FastAPI runs this entire
    # handler in its worker pool so a slow DB read/commit cannot block other
    # requests on the event loop.
    if deezer_id is not None and not is_deezer_id(deezer_id):
        raise HTTPException(status_code=400, detail="deezer_id must be numeric")

    # variant=ai: the client explicitly wants the vocal transcription (e.g.
    # because the provider lyrics look wrong). variant=words: the provider
    # lyrics, timed word by word. Both need the audio, so deezer_id is mandatory.
    if variant != "default":
        if not deezer_id:
            raise HTTPException(
                status_code=400,
                detail=f"variant={variant} requires deezer_id.",
            )
        if variant == "words":
            return _words_variant(deezer_id, db, user_id=user.id, prefs=prefs)
        return _ai_variant(deezer_id, db, user_id=user.id, prefs=prefs)

    user_id = user.id
    release_connection(db)
    return _provider_loads.run(
        (db.get_bind(), deezer_id, artist, title, album, duration_sec, prefs),
        lambda: _load_primary(artist, title, deezer_id, album, duration_sec, user_id, db, prefs),
    )


def _primary_response(row: StoredLyrics, stored_lines: list[dict]) -> dict:
    response: dict = {
        "lines": stored_lines,
        "synced": row.synced,
        "instrumental": bool(row.instrumental),
        "source": row.source,
        "ai_generated": row.ai_generated,
        "cached": True,
    }
    if _is_karaoke_source(row.source):
        alignment = _embedded_word_alignment(stored_lines)
        if alignment is not None:
            response["word_alignment"] = alignment
    elif (
        _takes_word_timings(row)
        and row.whisper_source is not None
        and not _outdated(row.whisper_source)
        and (whisper_lines := _cached_lines(row, whisper=True)) is not None
    ):
        response.update(_with_word_timings(row, whisper_lines))
    return response


def _load_primary(
    artist: str, title: str, deezer_id: str | None, album: str | None,
    duration_sec: int | None, user_id: int, db: Session, prefs: _Preferences,
) -> dict:
    # Served from permanent storage if we've fetched this track before.
    if deezer_id:
        row = db.get(StoredLyrics, deezer_id)
        if row is not None and (stored_lines := _cached_lines(row)) is not None:
            if row.ai_generated and _outdated(row.source):
                return {**_ai_variant(deezer_id, db, user_id=user_id, prefs=prefs), "instrumental": False}
            return _primary_response(row, stored_lines)
        # A miss already established by the first request does not need
        # another round trip to LRCLIB for each short progress poll.
        if prefs.polling:
            return {**_ai_variant(deezer_id, db, user_id=user_id, prefs=prefs), "instrumental": False}

    release_connection(db)
    if album is not None or duration_sec is not None:
        result = _fetch(artist, title, album=album, duration_sec=duration_sec)
    else:
        result = _fetch(artist, title)
    result.setdefault("instrumental", False)

    if (
        deezer_id
        and not result.get("lines")
        and not result.get("instrumental")
        and lyrics_jobs.configured()
    ):
        return {**_ai_variant(deezer_id, db, user_id=user_id, prefs=prefs), "instrumental": False}

    # Only an explicit provider flag establishes that a track is instrumental.
    if deezer_id and _should_persist_lyrics(result):
        with lyrics_write_lock(deezer_id):
            current = db.get(StoredLyrics, deezer_id, populate_existing=True)
            if current is None:
                current = StoredLyrics(deezer_id=deezer_id)
                db.add(current)
            elif current.ai_generated and _cached_lines(current) is not None:
                # The AI request finished first. Keep its result as the
                # separately selectable transcription next to the provider.
                current.whisper_lines_json = current.lines_json
                current.whisper_source = current.source
            elif (stored := _cached_lines(current)) is not None:
                return _primary_response(current, stored)
            current.lines_json = json.dumps(result["lines"] or [], ensure_ascii=False)
            current.synced = bool(result["synced"])
            current.source = result["source"]
            current.ai_generated = False
            current.instrumental = bool(result["instrumental"])
            db.commit()
    return result


def _stored_source_lines(row: StoredLyrics, variant: str) -> list[dict]:
    """The persisted lines the client displays for ``variant``, or a loud 404."""
    if variant == "ai" and not row.ai_generated:
        if row.whisper_lines_json is None:
            raise HTTPException(
                status_code=404,
                detail=f"No AI transcription stored for track {row.deezer_id}; "
                "load /api/lyrics?variant=ai first.",
            )
        raw = row.whisper_lines_json
    else:
        raw = row.lines_json
    lines = json.loads(raw)
    if not isinstance(lines, list):
        raise RuntimeError(
            f"Stored lyrics for track {row.deezer_id} are not a JSON list."
        )
    return lines


def _translation_response(
    *,
    deezer_id: str,
    lang: TranslationLanguage,
    variant: LyricsVariant,
    source_lines: list[dict],
    entry: StoredLyricsTranslation,
    cached: bool,
) -> LyricsTranslationResponse:
    lines: list[TranslatedLyricsLine] | None = None
    if not entry.already_in_target:
        if entry.lines_json is None:
            raise RuntimeError(
                f"Stored translation {deezer_id}/{lang}/{variant} has no lines "
                "although it is not marked as already in the target language."
            )
        translated = json.loads(entry.lines_json)
        if not isinstance(translated, list) or len(translated) != len(source_lines):
            raise RuntimeError(
                f"Stored translation {deezer_id}/{lang}/{variant} does not align "
                "with its source lines."
            )
        lines = [
            TranslatedLyricsLine(
                t=float(line["t"]),
                text=str(line["text"]),
                translation=str(text),
            )
            for line, text in zip(source_lines, translated)
        ]
    return LyricsTranslationResponse(
        deezer_id=deezer_id,
        language=lang,
        variant=variant,
        source_language=entry.source_language,
        already_in_target=entry.already_in_target,
        lines=lines,
        model=entry.model,
        cached=cached,
    )


@router.get("/lyrics/translation", response_model=LyricsTranslationResponse)
def lyrics_translation_endpoint(
    deezer_id: str = Query(..., pattern=r"^\d+$"),
    lang: TranslationLanguage = Query(default="de"),
    variant: LyricsVariant = Query(default="default"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> LyricsTranslationResponse:
    """Translate a track's stored lyrics line by line into ``lang``.

    Works on the lyrics persisted by ``/api/lyrics`` so the translation is
    index-aligned with exactly what the client shows; synced lines keep their
    timestamps. Cached per track, language and variant, and redone when the
    stored source lines change.
    """
    if not is_deezer_id(deezer_id):
        raise HTTPException(status_code=400, detail="deezer_id must be numeric")
    release_connection(db)
    return _translations.run(
        (db.get_bind(), deezer_id, lang, variant),
        lambda: _load_translation(deezer_id, lang, variant, db),
    )


def _translation_blocked(row: StoredLyrics, variant: LyricsVariant) -> bool:
    # The instrumental flag belongs to the provider. A listener can have
    # explicitly requested a separate transcript containing speech or vocals.
    return bool(row.instrumental) and not (
        variant == "ai" and not row.ai_generated and row.whisper_lines_json
    )


def _load_translation(
    deezer_id: str, lang: TranslationLanguage, variant: LyricsVariant, db: Session,
) -> LyricsTranslationResponse:
    row = db.get(StoredLyrics, deezer_id, populate_existing=True)
    if row is None:
        raise HTTPException(
            status_code=404,
            detail=f"No lyrics stored for track {deezer_id}; load /api/lyrics first.",
        )
    if _translation_blocked(row, variant):
        raise HTTPException(
            status_code=404, detail="Für diese Fassung gibt es keinen Text zum Übersetzen.",
        )
    source_lines = _stored_source_lines(row, variant)
    texts = [str(line.get("text") or "") for line in source_lines]
    if not any(text.strip() for text in texts):
        raise HTTPException(
            status_code=404,
            detail=f"Stored lyrics for track {deezer_id} contain no text to translate.",
        )
    fingerprint = lyrics_translation.source_hash(texts)

    entry = db.get(StoredLyricsTranslation, (deezer_id, lang, variant))
    if entry is not None and entry.source_hash == fingerprint:
        return _translation_response(
            deezer_id=deezer_id,
            lang=lang,
            variant=variant,
            source_lines=source_lines,
            entry=entry,
            cached=True,
        )

    if not lyrics_translation.GROQ_API_KEY:
        raise HTTPException(
            status_code=503,
            detail="Lyrics translation unavailable: Groq is not configured "
            "(GROQ_API_KEY missing).",
        )
    release_connection(db)
    try:
        result = lyrics_translation.translate_lines(texts, lang)
    except lyrics_translation.GroqTranslationError as exc:
        # Provider messages can contain submitted text and connection details.
        # Only pass on the numeric HTTP status for diagnosis.
        status = re.search(r"\bHTTP ([45][0-9]{2})\b", str(exc))
        detail = "Die Übersetzung ist gerade nicht möglich. Versuch es später erneut."
        if status:
            detail += f" (HTTP {status[1]})"
        raise UpstreamFailure(
            detail, log_detail=f"Translation failed for track={deezer_id}, language={lang}, variant={variant}",
        ) from exc

    with lyrics_write_lock(deezer_id):
        # Karaoke may have upgraded the lines while the translation ran.
        # Don't publish a response indexed against obsolete source text.
        row = db.get(StoredLyrics, deezer_id, populate_existing=True)
        if (
            row is None
            or _translation_blocked(row, variant)
            or _stored_source_lines(row, variant) != source_lines
        ):
            raise HTTPException(status_code=409, detail="Der Songtext hat sich inzwischen geändert.")
        entry = db.merge(
            StoredLyricsTranslation(
                deezer_id=deezer_id,
                language=lang,
                variant=variant,
                source_hash=fingerprint,
                source_language=result.source_language,
                already_in_target=result.already_in_target,
                lines_json=None
                if result.lines is None
                else json.dumps(result.lines, ensure_ascii=False),
                model=result.model,
            )
        )
        db.commit()
    return _translation_response(
        deezer_id=deezer_id,
        lang=lang,
        variant=variant,
        source_lines=source_lines,
        entry=entry,
        cached=False,
    )
