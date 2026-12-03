"""„Hörjahr – Die Ausstellung“: the listening year as 16 data-art exhibits.

``build_wrapped_exhibition`` turns one calendar year of plays (in the user's
local IANA timezone) into the :class:`WrappedExhibition` payload: shared
blocks (tracks, artists, calendar, months, palette, tempo clock) plus one
payload per exhibit. Exhibits whose data is too thin are marked unavailable
with a DE/EN reason that names the numbers; they are never padded.

``get_wrapped_exhibition_json`` adds the snapshot cache (watermarked on the
user's plays) that the endpoint serves. All computation is Python/numpy over
one column-tuple query; enrichment (cover swatches, portraits, album facts)
is bounded, cached and reported in ``diagnostics`` when it fails.
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import random
import re
import time
import unicodedata
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import numpy as np
from fastapi import HTTPException
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..db.models import Like, Play, StoredTrack, User, WrappedSnapshot
from ..http_failure import UPSTREAM_FAILURE_STATUS
from ..schemas.track import load_artists
from ..schemas.wrapped import WrappedUser
from ..schemas.wrapped_exhibition import (
    AXIS_ORDER,
    EXHIBIT_ORDER,
    EXHIBITION_REVISION,
    EXHIBITION_SCHEMA_VERSION,
    ExAlbum,
    ExAlbumFailure,
    ExArchetype,
    ExArtist,
    ExArtistFailure,
    ExAxis,
    ExBinge,
    ExBohrkern,
    ExBpmTrack,
    ExBreakout,
    ExBusiestMonth,
    ExCollaborator,
    ExConstellation,
    ExCoverFailure,
    ExDay,
    ExDayCell,
    ExDayparts,
    ExDecade,
    ExDiagnostics,
    ExDieFuenf,
    ExDiscoveryMonth,
    ExEdge,
    ExEquivalent,
    ExEra,
    ExErsterTon,
    ExFinissage,
    ExSummary,
    ExSummaryArtist,
    ExSummaryTrack,
    ExFiveEntry,
    ExFluss,
    ExFries,
    ExGap,
    ExhibitState,
    ExJahresuhr,
    ExLayer,
    ExLike,
    ExLoyal,
    ExMoment,
    ExMonth,
    ExNeighbour,
    ExOhrwurm,
    ExPalette,
    ExPause,
    ExPeakCell,
    ExPerWall,
    ExPigment,
    ExPigmentExhibit,
    ExPlattenregal,
    ExPortrait,
    ExRankedPlays,
    ExRelief,
    ExRun,
    ExSalon,
    ExSeason,
    ExSelbstportraet,
    ExSession,
    ExShift,
    ExSnapshotInfo,
    ExSpan,
    ExStar,
    ExSternbild,
    ExStreaks,
    ExStrohfeuer,
    ExTempoClock,
    ExTile,
    ExTotals,
    ExTrack,
    ExTrait,
    ExVernissage,
    ExWallColors,
    ExWalls,
    ExWebteppich,
    ExWeek,
    WrappedExhibition,
    WrappedYears,
)
from . import wrapped_enrichment as enrichment
from .wrapped_layout import force_layout, inside_out_order, stream_baselines
from .wrapped_palette import (
    GOLD,
    WALL_IDS,
    Palette,
    build_cover_palette,
    build_monochrome_palette,
)

log = logging.getLogger(__name__)

GRISAILLE = 5
SESSION_GAP_SEC = 30 * 60
MAX_POINTS = 6000
PALETTE_TOP_COVERS = 50
PALETTE_MAX_FAILURE_SHARE = 0.2
SALON_SIZE = 9
REGAL_SIZE = 12
STAR_NODES = 60
STAR_EDGES = 150
SNAPSHOT_KEEP_PER_USER = 4
SNAPSHOT_FAILURE_TTL = timedelta(minutes=10)
DEFAULT_CLOCK_BPM = 60.0
NIGHT_HOURS = frozenset({22, 23, 0, 1, 2, 3, 4})
MIN_YEAR = 2000
SEASONS: tuple[tuple[str, tuple[int, int, int]], ...] = (
    ("winter", (1, 2, 12)),
    ("fruehling", (3, 4, 5)),
    ("sommer", (6, 7, 8)),
    ("herbst", (9, 10, 11)),
)
DAYPARTS: tuple[tuple[str, frozenset[int]], ...] = (
    ("morgens", frozenset(range(5, 11))),
    ("tags", frozenset(range(11, 17))),
    ("abends", frozenset(range(17, 22))),
    ("nachts", frozenset({22, 23, 0, 1, 2, 3, 4})),
)
FRAMES = ("lack", "eiche", "zinn")

# (id, name_de, name_en, meaning_de, meaning_en, centroid in AXIS_ORDER)
ARCHETYPES: tuple[tuple[str, str, str, str, str, tuple[int, ...]], ...] = (
    ("nachtarchiv", "Das Nachtarchiv", "The Night Archive",
     "Sammelt, was nach Mitternacht läuft, und gibt es nicht wieder her.",
     "Keeps what plays after midnight and never lets it go.", (80, 60, 30, 50, 50, 50)),
    ("leuchtturm", "Der Leuchtturm", "The Lighthouse",
     "Ein Song, jede Nacht, unbeirrbar.", "One song, every night, unwavering.", (60, 90, 10, 15, 50, 50)),
    ("kompass", "Der Kompass", "The Compass",
     "Zeigt immer auf etwas Neues.", "Always pointing somewhere new.", (30, 25, 80, 75, 50, 50)),
    ("herbarium", "Das Herbarium", "The Herbarium",
     "Sammelt, presst und bewahrt.", "Collects, presses, keeps.", (35, 70, 30, 40, 40, 45)),
    ("werkstatt", "Die Werkstatt", "The Workshop",
     "Musik als Werkzeug: werktags, tagsüber, zuverlässig.",
     "Music as a tool: weekdays, daylight, reliable.", (20, 50, 40, 50, 60, 20)),
    ("kaleidoskop", "Das Kaleidoskop", "The Kaleidoscope",
     "Jede Drehung ein anderes Bild.", "Every turn a different picture.", (40, 20, 60, 95, 55, 50)),
    ("metronom", "Das Metronom", "The Metronome",
     "Hält den Takt, und der Takt ist schnell.", "Keeps time, and the time is fast.", (35, 55, 35, 45, 90, 45)),
    ("hafenfest", "Das Hafenfest", "The Harbour Festival",
     "Lebt fürs Wochenende.", "Lives for the weekend.", (45, 45, 45, 55, 70, 90)),
    ("morgenzug", "Der Morgenzug", "The Morning Train",
     "Fährt früh los und kommt pünktlich an.", "Leaves early, arrives on time.", (5, 55, 35, 45, 55, 35)),
    ("bibliothek", "Die Bibliothek", "The Library",
     "Weit, ruhig und gut sortiert.", "Wide, calm and well sorted.", (35, 45, 25, 80, 35, 50)),
    ("brandung", "Die Brandung", "The Surf",
     "Dieselben Wellen, immer wieder, mit voller Kraft.",
     "The same waves, again and again, at full force.", (55, 70, 30, 30, 80, 60)),
    ("sternwarte", "Die Sternwarte", "The Observatory",
     "Sucht nachts den Himmel nach Neuem ab.", "Scans the night sky for something new.", (90, 30, 70, 70, 50, 50)),
)

# axis → ((≥50 DE, ≥50 EN), (<50 DE, <50 EN))
TRAIT_TEMPLATES: dict[str, tuple[tuple[str, str], tuple[str, str]]] = {
    "nacht": (
        ("{raw} % deiner Hörzeit lag zwischen 22 und 5 Uhr.",
         "{raw}% of your listening happened between 10 pm and 5 am."),
        ("Nur {raw} % nach 22 Uhr – du hörst bei Tageslicht.",
         "Only {raw}% after 10 pm – you listen by daylight."),
    ),
    "treue": (
        ("{raw} % deiner Wiedergaben waren Wiederholungen.", "{raw}% of your plays were repeats."),
        ("Nur {raw} % Wiederholungen – du ziehst weiter.", "Only {raw}% repeats – you keep moving."),
    ),
    "entdeckung": (
        ("{raw} % deiner Künstler waren dieses Jahr neu.", "{raw}% of your artists were new this year."),
        ("Nur {raw} % neue Künstler – du bleibst bei Vertrautem.",
         "Only {raw}% new artists – you stay with what you know."),
    ),
    "vielfalt": (
        ("Klangvielfalt {raw} von 100.", "Sound diversity {raw} out of 100."),
        ("Klangvielfalt {raw} von 100 – wenige, dafür tief.", "Sound diversity {raw} out of 100 – few, but deep."),
    ),
    "tempo": (
        ("Median {raw} BPM.", "Median {raw} BPM."),
        ("Median {raw} BPM – du lässt dir Zeit.", "Median {raw} BPM – you take your time."),
    ),
    "wochenende": (
        ("{raw} % deiner Wiedergaben fielen aufs Wochenende.", "{raw}% of your plays fell on weekends."),
        ("Nur {raw} % am Wochenende – Musik ist dein Alltag.", "Only {raw}% on weekends – music is your everyday."),
    ),
}


# --- errors ---------------------------------------------------------------------


class PaletteUnavailable(Exception):
    """Too many of the year's top covers could not be loaded (→ HTTP 500)."""

    def __init__(self, detail: str, failures: list[dict]) -> None:
        super().__init__(detail)
        self.detail = detail
        self.failures = failures


# --- identity & formatting helpers ----------------------------------------------


_WS = re.compile(r"\s+")
_BRACKET_EDITION = re.compile(
    r"\s*[\(\[][^\)\]]*\b(remaster(ed)?|deluxe|anniversary|feat\.?|ft\.?|with)\b[^\)\]]*[\)\]]"
)
_DASH_REMASTER = re.compile(r"\s+-\s+(\d{4}\s+)?remaster(ed)?(\s+\d{4})?(\s+version)?$")


def norm(s: str) -> str:
    return _WS.sub(" ", unicodedata.normalize("NFKC", s).casefold()).strip()


def recording_key(title: str, artist_id: str, artist: str) -> str:
    t = norm(title)
    t = _BRACKET_EDITION.sub("", t)
    t = _DASH_REMASTER.sub("", t)
    t = _WS.sub(" ", t).strip()
    return f"{artist_id or 'name:' + norm(artist)}|{t}"


def artist_key(artist_id: str, artist: str) -> str:
    return artist_id or "name:" + norm(artist)


def album_key(album_id: str, album: str, akey: str) -> str:
    return album_id or "name:" + norm(album) + "|" + akey


def pct(part: float, whole: float) -> int:
    """Half-up integer percentage, 0 for an empty whole, clamped to 0..100."""
    if whole <= 0:
        return 0
    return max(0, min(100, int(math.floor(100.0 * part / whole + 0.5))))


def round_half_up(value: float) -> int:
    return int(math.floor(value + 0.5))


def iso_local(dt: datetime) -> str:
    return dt.replace(microsecond=0).isoformat()


def iso_utc(dt: datetime) -> str:
    aware = dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)
    return aware.replace(microsecond=0).isoformat().replace("+00:00", "Z")


def resolve_zone(tz: str) -> ZoneInfo:
    """``ZoneInfo`` for ``tz`` or HTTP 422 naming the zone."""
    try:
        if not tz or len(tz) > 64:
            raise ValueError(tz)
        return ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError, OSError) as exc:
        raise HTTPException(status_code=422, detail=f"Unbekannte Zeitzone: {tz}") from exc


def validate_year(year: int, zone: ZoneInfo, now_utc: datetime) -> None:
    current = now_utc.astimezone(zone).year
    if not MIN_YEAR <= year <= current:
        raise HTTPException(
            status_code=422,
            detail=f"Jahr {year} liegt außerhalb des gültigen Bereichs.",
        )


def _user_block(user: User) -> WrappedUser:
    display_name = (user.display_name or "").strip() or (user.email or "").split("@", 1)[0] or "LoggeRythm"
    return WrappedUser(display_name=display_name, avatar_url=user.avatar_url or "")


def _now(now: datetime | None) -> datetime:
    if now is None:
        return datetime.now(timezone.utc)
    return now.replace(tzinfo=timezone.utc) if now.tzinfo is None else now.astimezone(timezone.utc)


def _naive_utc(dt: datetime) -> datetime:
    return dt.astimezone(timezone.utc).replace(tzinfo=None)


# --- plural-aware DE/EN detail texts --------------------------------------------


def _n(n: int, one_de: str, many_de: str, one_en: str, many_en: str) -> tuple[str, str]:
    return (f"{n} {one_de if n == 1 else many_de}", f"{n} {one_en if n == 1 else many_en}")


def _needs(have: tuple[str, str], minimum: int) -> tuple[str, str]:
    return (
        f"Erst {have[0]} – dieses Bild braucht mindestens {minimum}.",
        f"Only {have[1]} so far – this exhibit needs at least {minimum}.",
    )


# --- per-play record ---------------------------------------------------------------


@dataclass(slots=True)
class _Play:
    seq: int
    id: int
    played_at: datetime  # naive UTC
    local: datetime
    day: int
    minute: int
    hour: int
    month: int  # 1..12
    weekday: int  # Monday = 0
    deezer_id: str
    title: str
    artist: str
    artist_id: str
    artists_json: str
    album: str
    album_id: str
    cover: str | None
    sec: int
    rkey: str
    akey: str
    albkey: str
    pig: int = GRISAILLE


@dataclass(slots=True)
class _Rec:
    key: str
    plays: int = 0
    sec: int = 0
    last_seq: int = -1
    first_seq: int = -1
    by_deezer: dict[str, list[int]] = field(default_factory=dict)  # id → [plays, last_seq]
    days: Counter = field(default_factory=Counter)


@dataclass(slots=True)
class _Art:
    key: str
    plays: int = 0
    sec: int = 0
    last_seq: int = -1
    first_seq: int = -1
    months_sec: list[int] = field(default_factory=lambda: [0] * 12)
    recs: Counter = field(default_factory=Counter)  # rkey → plays
    rec_sec: Counter = field(default_factory=Counter)
    cover_sec: Counter = field(default_factory=Counter)
    days: Counter = field(default_factory=Counter)


@dataclass(slots=True)
class _Alb:
    key: str
    plays: int = 0
    sec: int = 0
    last_seq: int = -1
    last_cover_seq: int = -1
    recs: Counter = field(default_factory=Counter)
    rec_sec: Counter = field(default_factory=Counter)


def _rank_top(plays: Counter, sec: Counter) -> list[str]:
    """Keys by plays desc, then sec desc, then key asc."""
    return sorted(plays, key=lambda k: (-plays[k], -sec[k], k))


# --- the builder ---------------------------------------------------------------------


class _Builder:
    def __init__(self, db: Session, user: User, year: int, zone: ZoneInfo, tz: str, now_utc: datetime) -> None:
        self.db = db
        self.user = user
        self.year = year
        self.zone = zone
        self.tz = tz
        self.now_utc = now_utc
        self.start_local = datetime(year, 1, 1, tzinfo=zone)
        self.end_local = datetime(year + 1, 1, 1, tzinfo=zone)
        self.start_utc = self.start_local.astimezone(timezone.utc)
        self.end_utc = self.end_local.astimezone(timezone.utc)
        self.cutoff_utc = min(now_utc, self.end_utc)
        self.cutoff_local = self.cutoff_utc.astimezone(zone)
        self.edition = "vorpremiere" if now_utc < self.end_utc else "jahresausgabe"
        self.jan1 = date(year, 1, 1)
        self.days_in_year = (date(year + 1, 1, 1) - self.jan1).days
        if self.edition == "vorpremiere":
            self.days_elapsed = max(1, min(self.days_in_year, (self.cutoff_local.date() - self.jan1).days + 1))
        else:
            self.days_elapsed = self.days_in_year
        self.today_index = self.days_elapsed - 1
        digest = hashlib.sha256(f"{user.id}:{year}".encode()).hexdigest()
        self.unikat = digest[:4].upper()
        self.seed = int(digest[:8], 16)
        self.track_index: dict[str, int] = {}
        self.track_order: list[str] = []
        self.artist_index: dict[str, int] = {}
        self.artist_order: list[str] = []
        self.cover_failures: list[ExCoverFailure] = []
        self.artist_failures: list[ExArtistFailure] = []
        self.artist_failure_keys: set[str] = set()
        self.album_failures: list[ExAlbumFailure] = []

    # --- refs ---
    def tref(self, rkey: str) -> int:
        idx = self.track_index.get(rkey)
        if idx is None:
            idx = len(self.track_order)
            self.track_index[rkey] = idx
            self.track_order.append(rkey)
        return idx

    def aref(self, akey: str) -> int:
        idx = self.artist_index.get(akey)
        if idx is None:
            idx = len(self.artist_order)
            self.artist_index[akey] = idx
            self.artist_order.append(akey)
        return idx

    def day_date(self, day: int) -> date:
        return self.jan1 + timedelta(days=day)

    def day_iso(self, day: int) -> str:
        return self.day_date(day).isoformat()

    def moment(self, p: _Play) -> ExMoment:
        return ExMoment(
            at_local=iso_local(p.local),
            date=p.local.date().isoformat(),
            day_index=p.day,
            minute_of_day=p.minute,
            track=self.tref(p.rkey),
        )

    # --- load ---
    def load(self) -> None:
        start_naive = _naive_utc(self.start_utc)
        cutoff_naive = _naive_utc(self.cutoff_utc)
        self.start_naive = start_naive
        self.cutoff_naive = cutoff_naive
        rows = self.db.execute(
            select(
                Play.id,
                Play.played_at,
                Play.deezer_id,
                Play.title,
                Play.artist,
                Play.artist_id,
                Play.artists_json,
                Play.album,
                Play.album_id,
                Play.cover_url,
                Play.duration_sec,
            )
            .where(
                Play.user_id == self.user.id,
                Play.played_at >= start_naive,
                Play.played_at < cutoff_naive,
            )
            .order_by(Play.played_at.asc(), Play.id.asc())
        ).all()
        if not rows:
            raise HTTPException(status_code=409, detail=f"Für {self.year} gibt es noch keine Wiedergaben.")

        rkey_cache: dict[tuple[str, str, str], str] = {}
        akey_cache: dict[tuple[str, str], str] = {}
        albkey_cache: dict[tuple[str, str, str], str] = {}
        zone = self.zone
        utc = timezone.utc
        jan1_ord = self.jan1.toordinal()
        plays: list[_Play] = []
        for seq, row in enumerate(rows):
            (pid, played_at, deezer_id, title, artist, artist_id, artists_json, album, album_id, cover, dur) = row
            if played_at.tzinfo is not None:
                played_at = played_at.astimezone(utc).replace(tzinfo=None)
            local = played_at.replace(tzinfo=utc).astimezone(zone)
            title = title or ""
            artist = artist or ""
            artist_id = (artist_id or "").strip()
            album = album or ""
            album_id = (album_id or "").strip()
            rk = rkey_cache.get((title, artist_id, artist))
            if rk is None:
                rk = recording_key(title, artist_id, artist)
                rkey_cache[(title, artist_id, artist)] = rk
            ak = akey_cache.get((artist_id, artist))
            if ak is None:
                ak = artist_key(artist_id, artist)
                akey_cache[(artist_id, artist)] = ak
            albk = albkey_cache.get((album_id, album, ak))
            if albk is None:
                albk = album_key(album_id, album, ak)
                albkey_cache[(album_id, album, ak)] = albk
            day = local.date().toordinal() - jan1_ord
            if not 0 <= day < self.days_in_year:
                raise RuntimeError(f"Play {pid} liegt mit Tag {day} außerhalb von {self.year} ({self.tz}).")
            plays.append(
                _Play(
                    seq=seq,
                    id=int(pid),
                    played_at=played_at,
                    local=local,
                    day=day,
                    minute=local.hour * 60 + local.minute,
                    hour=local.hour,
                    month=local.month,
                    weekday=local.weekday(),
                    deezer_id=str(deezer_id),
                    title=title,
                    artist=artist,
                    artist_id=artist_id,
                    artists_json=artists_json or "[]",
                    album=album,
                    album_id=album_id,
                    cover=cover if cover else None,
                    sec=max(0, int(dur or 0)),
                    rkey=rk,
                    akey=ak,
                    albkey=albk,
                )
            )
        self.plays = plays

    # --- aggregate ---
    def aggregate(self) -> None:
        recs: dict[str, _Rec] = {}
        arts: dict[str, _Art] = {}
        albs: dict[str, _Alb] = {}
        self.matrix = [[0] * 24 for _ in range(12)]
        self.day_sec = [0] * self.days_in_year
        self.day_plays = [0] * self.days_in_year
        self.day_recs: dict[int, Counter] = defaultdict(Counter)
        self.day_rec_sec: dict[int, Counter] = defaultdict(Counter)
        self.month_sec = [0] * 12
        self.month_plays = [0] * 12
        self.month_days: list[set[int]] = [set() for _ in range(12)]
        self.month_recs: list[Counter] = [Counter() for _ in range(12)]
        self.month_rec_sec: list[Counter] = [Counter() for _ in range(12)]
        self.hour_recs: list[Counter] = [Counter() for _ in range(24)]
        self.hour_rec_sec: list[Counter] = [Counter() for _ in range(24)]
        self.wk_recs = {False: Counter(), True: Counter()}
        self.wk_rec_sec = {False: Counter(), True: Counter()}
        self.cover_sec: Counter = Counter()
        self.cover_rec_sec: dict[str, Counter] = defaultdict(Counter)
        self.weekend_sec = 0
        self.night_sec = 0
        self.listening_sec = 0
        self.latest_name: dict[str, tuple[int, str]] = {}
        featured: Counter = Counter()
        featured_name: dict[str, tuple[str, str]] = {}
        artists_cache: dict[tuple[str, str, str], list[tuple[str, str]]] = {}
        self.rec_last_play: dict[str, _Play] = {}
        self.rep_last: dict[tuple[str, str], _Play] = {}
        alb_artist: dict[str, str] = {}
        alb_title: dict[str, str] = {}
        alb_cover: dict[str, str | None] = {}
        alb_id: dict[str, str] = {}

        for p in self.plays:
            rec = recs.get(p.rkey)
            if rec is None:
                rec = recs[p.rkey] = _Rec(p.rkey, first_seq=p.seq)
            rec.plays += 1
            rec.sec += p.sec
            rec.last_seq = p.seq
            by = rec.by_deezer.get(p.deezer_id)
            if by is None:
                rec.by_deezer[p.deezer_id] = [1, p.seq]
            else:
                by[0] += 1
                by[1] = p.seq
            rec.days[p.day] += 1
            self.rep_last[(p.rkey, p.deezer_id)] = p

            art = arts.get(p.akey)
            if art is None:
                art = arts[p.akey] = _Art(p.akey, first_seq=p.seq)
            art.plays += 1
            art.sec += p.sec
            art.last_seq = p.seq
            art.months_sec[p.month - 1] += p.sec
            art.recs[p.rkey] += 1
            art.rec_sec[p.rkey] += p.sec
            art.days[p.day] += 1
            if p.cover:
                art.cover_sec[p.cover] += p.sec
            self.latest_name[p.akey] = (p.seq, p.artist)

            alb = albs.get(p.albkey)
            if alb is None:
                alb = albs[p.albkey] = _Alb(p.albkey)
            alb.plays += 1
            alb.sec += p.sec
            alb.last_seq = p.seq
            alb.recs[p.rkey] += 1
            alb.rec_sec[p.rkey] += p.sec
            alb_title[p.albkey] = p.album
            alb_artist[p.albkey] = p.artist
            alb_id[p.albkey] = p.album_id
            if p.cover:
                alb_cover[p.albkey] = p.cover
            elif p.albkey not in alb_cover:
                alb_cover[p.albkey] = None

            m = p.month - 1
            self.matrix[m][p.hour] += p.sec
            self.day_sec[p.day] += p.sec
            self.day_plays[p.day] += 1
            self.day_recs[p.day][p.rkey] += 1
            self.day_rec_sec[p.day][p.rkey] += p.sec
            self.month_sec[m] += p.sec
            self.month_plays[m] += 1
            self.month_days[m].add(p.day)
            self.month_recs[m][p.rkey] += 1
            self.month_rec_sec[m][p.rkey] += p.sec
            self.hour_recs[p.hour][p.rkey] += 1
            self.hour_rec_sec[p.hour][p.rkey] += p.sec
            weekend = p.weekday >= 5
            self.wk_recs[weekend][p.rkey] += 1
            self.wk_rec_sec[weekend][p.rkey] += p.sec
            if weekend:
                self.weekend_sec += p.sec
            if p.hour in NIGHT_HOURS:
                self.night_sec += p.sec
            self.listening_sec += p.sec
            if p.cover:
                self.cover_sec[p.cover] += p.sec
                self.cover_rec_sec[p.cover][p.rkey] += p.sec

            ck = (p.artists_json, p.artist, p.artist_id)
            credits = artists_cache.get(ck)
            if credits is None:
                credits = [(ref.id.strip(), ref.name) for ref in load_artists(p.artists_json, p.artist, p.artist_id)]
                artists_cache[ck] = credits
            for ref_id, ref_name in credits[1:]:
                fkey = artist_key(ref_id, ref_name)
                featured[fkey] += 1
                featured_name[fkey] = (ref_name, ref_id)

        self.recs = recs
        self.arts = arts
        self.albs = albs
        self.alb_title = alb_title
        self.alb_artist = alb_artist
        self.alb_cover = alb_cover
        self.alb_id = alb_id
        self.featured = featured
        self.featured_name = featured_name
        self.rec_rank = sorted(recs.values(), key=lambda r: (-r.plays, -r.sec, -r.last_seq, r.key))
        self.rec_pos = {r.key: i for i, r in enumerate(self.rec_rank)}
        self.art_rank = sorted(arts.values(), key=lambda a: (-a.sec, -a.plays, a.key))
        self.art_pos = {a.key: i for i, a in enumerate(self.art_rank)}
        self.alb_rank = sorted(albs.values(), key=lambda a: (-a.sec, -a.plays, a.key))
        self.active_days = [d for d in range(self.days_in_year) if self.day_plays[d] > 0]

        # Representative deezer_id per recording: most plays, ties → most recent play.
        self.rep: dict[str, _Play] = {}
        self.rep_ids: dict[str, list[str]] = {}
        for rec in recs.values():
            ordered = sorted(rec.by_deezer.items(), key=lambda kv: (-kv[1][0], -kv[1][1], kv[0]))
            self.rep_ids[rec.key] = [d for d, _ in ordered]
            self.rep[rec.key] = self.rep_last[(rec.key, ordered[0][0])]

        for rec in self.rec_rank[:50]:
            self.tref(rec.key)
        for art in self.art_rank[:STAR_NODES]:
            self.aref(art.key)

        # Sessions (start > prev_start + prev_duration + 30 min ⇒ new session).
        sessions: list[list[_Play]] = []
        prev: _Play | None = None
        for p in self.plays:
            if prev is None or (p.played_at - prev.played_at).total_seconds() > prev.sec + SESSION_GAP_SEC:
                sessions.append([p])
            else:
                sessions[-1].append(p)
            prev = p
        self.sessions = sessions

        col_sums = [sum(self.matrix[m][h] for m in range(12)) for h in range(24)]
        self.peak_hour = max(range(24), key=lambda h: (col_sums[h], -h))
        self.night_share_pct = pct(self.night_sec, self.listening_sec)
        self.weekend_share_pct = pct(self.weekend_sec, self.listening_sec)

    # --- first-ever lookups ---
    def load_first_ever(self) -> None:
        firsts: dict[str, datetime] = {}
        for artist_id, artist, first in self.db.execute(
            select(Play.artist_id, Play.artist, func.min(Play.played_at))
            .where(Play.user_id == self.user.id)
            .group_by(Play.artist_id, Play.artist)
        ):
            key = artist_key((artist_id or "").strip(), artist or "")
            if first.tzinfo is not None:
                first = first.astimezone(timezone.utc).replace(tzinfo=None)
            if key not in firsts or first < firsts[key]:
                firsts[key] = first
        self.artist_first_ever: dict[str, datetime] = {}
        self.new_artist_keys: set[str] = set()
        self.new_per_month = [0] * 12
        for key in self.arts:
            first = firsts.get(key)
            if first is None:
                raise RuntimeError(f"Kein Erstkontakt für Künstler {key!r} gefunden.")
            self.artist_first_ever[key] = first
            if first >= self.start_naive:
                self.new_artist_keys.add(key)
                self.new_per_month[first.replace(tzinfo=timezone.utc).astimezone(self.zone).month - 1] += 1

    def load_recording_first_ever(self, keys: list[str]) -> dict[str, datetime]:
        ids: list[str] = []
        for key in keys:
            for deezer_id in self.rep_ids[key]:
                if deezer_id not in ids:
                    ids.append(deezer_id)
        ids = ids[:50]
        mins: dict[str, datetime] = {}
        if ids:
            for deezer_id, first in self.db.execute(
                select(Play.deezer_id, func.min(Play.played_at))
                .where(Play.user_id == self.user.id, Play.deezer_id.in_(ids))
                .group_by(Play.deezer_id)
            ):
                mins[deezer_id] = first.astimezone(timezone.utc).replace(tzinfo=None) if first.tzinfo else first
        result: dict[str, datetime] = {}
        for key in keys:
            candidates = [mins[d] for d in self.rep_ids[key] if d in mins]
            first_in_year = self.plays[self.recs[key].first_seq].played_at
            result[key] = min(candidates + [first_in_year])
        return result

    def local_of(self, naive_utc: datetime) -> datetime:
        return naive_utc.replace(tzinfo=timezone.utc).astimezone(self.zone)

    # --- palette ---
    def build_palette(self) -> Palette:
        ranked_covers = sorted(self.cover_sec, key=lambda c: (-self.cover_sec[c], c))
        considered = ranked_covers[: enrichment.SWATCH_TOP_N]
        self.covers_considered = len(considered)
        self.plays_without_cover = sum(1 for p in self.plays if not p.cover)
        swatches, errors = enrichment.load_swatches(
            self.db, considered, user_id=self.user.id, year=self.year
        )
        top = ranked_covers[:PALETTE_TOP_COVERS]
        failed_top = [c for c in top if c in errors]
        for url in considered:
            if url in errors:
                self.cover_failures.append(
                    ExCoverFailure(url=url, track=self.tref(self.cover_track(url)), error=errors[url])
                )
        if not top:
            self.loaded_top: list[str] = []
            palette = build_monochrome_palette(night_share_pct=self.night_share_pct, peak_hour=self.peak_hour)
        else:
            if len(failed_top) > PALETTE_MAX_FAILURE_SHARE * len(top):
                failures = [
                    {
                        "url": url,
                        "title": self.rep[self.cover_track(url)].title,
                        "artist": self.rep[self.cover_track(url)].artist,
                        "error": errors[url],
                    }
                    for url in failed_top
                ]
                detail = (
                    f"Pigmente nicht bestimmbar: {len(failed_top)} von {len(top)} Covern nicht ladbar."
                )
                log.error(
                    "Hörjahr palette failed user=%s year=%s: %s %s",
                    self.user.id,
                    self.year,
                    detail,
                    [f["url"] for f in failures],
                )
                raise PaletteUnavailable(detail, failures)
            self.loaded_top = [c for c in top if c in swatches]
            total_sec = sum(self.cover_sec[c] for c in self.loaded_top)
            if total_sec <= 0:
                raise HTTPException(
                    status_code=UPSTREAM_FAILURE_STATUS,
                    detail="Pigmente nicht bestimmbar: Die geladenen Cover haben zusammen 0 s Abspielzeit.",
                )
            palette = build_cover_palette(
                [(float(self.cover_sec[c]), swatches[c].pixels) for c in self.loaded_top],
                self.seed,
                night_share_pct=self.night_share_pct,
                peak_hour=self.peak_hour,
            )
        self.palette = palette
        self.cover_pig: dict[str, int] = {}
        if palette.source == "covers":
            for url, swatch in swatches.items():
                self.cover_pig[url] = palette.nearest(swatch.dominant)
        for p in self.plays:
            p.pig = self.cover_pig.get(p.cover, GRISAILLE) if p.cover else GRISAILLE
        return palette

    def cover_track(self, url: str) -> str:
        by_rec = self.cover_rec_sec[url]
        return min(by_rec, key=lambda k: (-by_rec[k], self.rec_pos[k]))

    def track_pig(self, rkey: str) -> int:
        cover = self.rep[rkey].cover
        return self.cover_pig.get(cover, GRISAILLE) if cover else GRISAILLE

    def artist_pig(self, akey: str) -> int:
        art = self.arts[akey]
        measured = [c for c in art.cover_sec if c in self.cover_pig]
        if not measured:
            return GRISAILLE
        best = min(measured, key=lambda c: (-art.cover_sec[c], c))
        return self.cover_pig[best]

    def pigment_tallies(self) -> None:
        self.day_pig_sec = [[0] * 6 for _ in range(self.days_in_year)]
        self.month_pig_sec = [[0] * 6 for _ in range(12)]
        self.pig_month_sec = [[0] * 12 for _ in range(6)]
        self.day_has_colour = [False] * self.days_in_year
        self.month_has_colour = [False] * 12
        for p in self.plays:
            self.day_pig_sec[p.day][p.pig] += p.sec
            self.month_pig_sec[p.month - 1][p.pig] += p.sec
            self.pig_month_sec[p.pig][p.month - 1] += p.sec
            if p.pig != GRISAILLE:
                self.day_has_colour[p.day] = True
                self.month_has_colour[p.month - 1] = True

    def day_pigment(self, day: int) -> int | None:
        if self.day_plays[day] == 0:
            return None
        if not self.day_has_colour[day]:
            return GRISAILLE
        secs = self.day_pig_sec[day]
        return max(range(5), key=lambda i: (secs[i], -i))

    def month_pigment(self, m: int) -> int | None:
        if self.month_plays[m] == 0:
            return None
        if not self.month_has_colour[m]:
            return GRISAILLE
        secs = self.month_pig_sec[m]
        return max(range(5), key=lambda i: (secs[i], -i))

    def ex_palette(self) -> ExPalette:
        pal = self.palette
        pigments: list[ExPigment] = []
        for pig in pal.pigments:
            month_secs = self.pig_month_sec[pig.idx]
            dominant_month = (
                max(range(12), key=lambda m: (month_secs[m], -m)) + 1 if max(month_secs) > 0 else None
            )
            top_cover_track = None
            if pal.source == "covers":
                candidates = [
                    self.cover_track(c) for c in self.loaded_top if self.cover_pig.get(c) == pig.idx
                ]
                if candidates:
                    best = min(candidates, key=lambda k: (-self.recs[k].sec, self.rec_pos[k]))
                    top_cover_track = self.tref(best)
            pigments.append(
                ExPigment(
                    idx=pig.idx,
                    role=pig.role,
                    pigment_id=pig.pigment_id,
                    name_de=pig.name_de,
                    name_en=pig.name_en,
                    plain_de=pig.plain_de,
                    plain_en=pig.plain_en,
                    hex=pig.hex,
                    oklch=pig.oklch,
                    on_wall=ExPerWall(**pig.on_wall),
                    text=ExPerWall(**pig.text),
                    clamped=pig.clamped,
                    share=pig.share,
                    share_pct=pig.share_pct,
                    dominant_month=dominant_month,
                    top_cover_track=top_cover_track,
                )
            )
        walls = ExWalls(**{w: ExWallColors(**pal.walls[w]) for w in WALL_IDS})
        return ExPalette(
            source=pal.source,
            default_wall=pal.default_wall,
            walls=walls,
            gold=list(GOLD),
            pigments=pigments,
            covers_sampled=pal.covers_sampled,
        )

    # --- tempo ---
    def load_bpm(self) -> None:
        ids = sorted({p.deezer_id for p in self.plays})
        bpm: dict[str, float] = {}
        for i in range(0, len(ids), 500):
            chunk = ids[i : i + 500]
            for deezer_id, value in self.db.execute(
                select(StoredTrack.deezer_id, StoredTrack.bpm).where(
                    StoredTrack.deezer_id.in_(chunk), StoredTrack.bpm.is_not(None)
                )
            ):
                if value is not None and math.isfinite(value) and value > 0:
                    bpm[deezer_id] = float(value)
        self.bpm = bpm
        self.measured = [p for p in self.plays if p.deezer_id in bpm]
        self.bpm_coverage_pct = pct(len(self.measured), len(self.plays))
        values = [bpm[p.deezer_id] for p in self.measured]
        self.median_bpm = round_half_up(float(np.median(values))) if values else None

    def tempo_measured_ok(self) -> bool:
        return self.bpm_coverage_pct >= 25 and len(self.measured) >= 50

    def ex_tempo_clock(self) -> ExTempoClock:
        if self.tempo_measured_ok() and self.median_bpm is not None:
            # A visual pacing parameter: clamped into the clock's range; the
            # true median stays in relief.median_bpm.
            return ExTempoClock(
                bpm=float(min(220, max(40, self.median_bpm))),
                source="measured",
                coverage_pct=self.bpm_coverage_pct,
            )
        return ExTempoClock(bpm=DEFAULT_CLOCK_BPM, source="default", coverage_pct=self.bpm_coverage_pct)

    # --- shared blocks ---
    def ex_totals(self) -> ExTotals:
        session_secs = [self.session_duration(s) for s in self.sessions]
        return ExTotals(
            play_count=len(self.plays),
            listening_sec=self.listening_sec,
            unique_recordings=len(self.recs),
            unique_artists=len(self.arts),
            unique_albums=len(self.albs),
            new_artists=len(self.new_artist_keys),
            active_days=len(self.active_days),
            total_days=self.days_elapsed,
            days_in_year=self.days_in_year,
            avg_active_day_sec=self.listening_sec // len(self.active_days),
            sessions=len(self.sessions),
            avg_session_sec=sum(session_secs) // len(self.sessions),
            sessions_over_3h=sum(1 for s in session_secs if s >= 10800),
            jan1_weekday=self.jan1.weekday(),
        )

    @staticmethod
    def session_duration(session: list[_Play]) -> int:
        first, last = session[0], session[-1]
        return int((last.played_at - first.played_at).total_seconds()) + last.sec

    def span(self, start: int, end: int) -> ExSpan:
        return ExSpan(
            days=end - start + 1,
            start=self.day_iso(start),
            end=self.day_iso(end),
            start_index=start,
            end_index=end,
        )

    def ex_streaks(self) -> ExStreaks:
        runs: list[tuple[int, int]] = []
        for d in self.active_days:
            if runs and runs[-1][1] == d - 1:
                runs[-1] = (runs[-1][0], d)
            else:
                runs.append((d, d))
        longest_run = max(runs, key=lambda r: (r[1] - r[0], -r[0]))
        longest = self.span(*longest_run)
        current = None
        last_run = runs[-1]
        if self.edition == "vorpremiere" and last_run[1] >= self.today_index - 1:
            current = self.span(*last_run)
        gap = None
        best: tuple[int, int] | None = None
        for (_, prev_end), (next_start, _) in zip(runs, runs[1:]):
            length = next_start - prev_end - 1
            if length >= 2 and (best is None or length > best[1] - best[0] + 1):
                best = (prev_end + 1, next_start - 1)
        if best is not None:
            comeback = next(p for p in self.plays if p.day == best[1] + 1)
            gap = ExGap(**self.span(*best).model_dump(), comeback=self.moment(comeback))
        return ExStreaks(longest=longest, current=current, longest_gap=gap)

    def ex_calendar(self) -> list[ExDayCell]:
        cells = []
        for d in range(self.days_elapsed):
            plays = self.day_plays[d]
            top = None
            if plays:
                top = self.tref(_rank_top(self.day_recs[d], self.day_rec_sec[d])[0])
            cells.append(
                ExDayCell(day_index=d, sec=self.day_sec[d], plays=plays, pigment=self.day_pigment(d), top_track=top)
            )
        return cells

    def month_elapsed(self, m: int) -> bool:
        return date(self.year, m + 1, 1) <= self.cutoff_date

    def ex_months(self) -> list[ExMonth]:
        months = []
        for m in range(12):
            ranked = _rank_top(self.month_recs[m], self.month_rec_sec[m])[:3]
            months.append(
                ExMonth(
                    month=m + 1,
                    elapsed=self.month_elapsed(m),
                    sec=self.month_sec[m],
                    plays=self.month_plays[m],
                    active_days=len(self.month_days[m]),
                    pigment=self.month_pigment(m),
                    top=[ExRankedPlays(track=self.tref(k), plays=self.month_recs[m][k]) for k in ranked],
                    new_artists=self.new_per_month[m],
                )
            )
        return months

    # --- exhibits ---
    def ex_vernissage(self) -> ExVernissage:
        n = len(self.plays)
        if n <= MAX_POINTS:
            picked = self.plays
        else:
            picked = [self.plays[round_half_up(j * (n - 1) / (MAX_POINTS - 1))] for j in range(MAX_POINTS)]
        points: list[int] = []
        for p in picked:
            year_plays = self.recs[p.rkey].plays
            weight = 0 if year_plays == 1 else 1 if year_plays <= 4 else 2 if year_plays <= 19 else 3
            points.extend((p.day, p.minute, p.pig, weight))
        self.point_count = len(picked)
        self.plays_per_point = round(n / self.point_count, 4)
        self.grisaille_pct = pct(sum(1 for p in self.plays if p.pig == GRISAILLE), n)
        return ExVernissage(
            points=points,
            point_count=self.point_count,
            sampled=n > MAX_POINTS,
            plays_per_point=self.plays_per_point,
            grisaille_pct=self.grisaille_pct,
        )

    def ex_erster_ton(self) -> ExErsterTon:
        first, last = self.plays[0], self.plays[-1]
        like_row = self.db.execute(
            select(Like.created_at, Like.deezer_id, Like.title, Like.artist, Like.cover_url)
            .where(
                Like.user_id == self.user.id,
                Like.created_at >= self.start_naive,
                Like.created_at < self.cutoff_naive,
            )
            .order_by(Like.created_at.asc(), Like.id.asc())
            .limit(1)
        ).first()
        first_like = None
        if like_row is not None:
            created = like_row.created_at
            if created.tzinfo is not None:
                created = created.astimezone(timezone.utc).replace(tzinfo=None)
            local = self.local_of(created)
            first_like = ExLike(
                at_local=iso_local(local),
                date=local.date().isoformat(),
                deezer_id=str(like_row.deezer_id),
                title=like_row.title or "",
                artist=like_row.artist or "",
                cover=like_row.cover_url or None,
            )
        return ExErsterTon(
            first=self.moment(first),
            first_track_plays_in_year=self.recs[first.rkey].plays,
            last=self.moment(last),
            first_is_last=first.rkey == last.rkey,
            first_like=first_like,
        )

    def ex_pigment(self) -> ExPigmentExhibit:
        tiles = []
        for url in self.loaded_top:
            rkey = self.cover_track(url)
            tiles.append((self.cover_sec[url], rkey, ExTile(track=self.tref(rkey), sec=self.cover_sec[url], pigment=self.cover_pig[url])))
        tiles.sort(key=lambda t: (-t[0], t[1]))
        return ExPigmentExhibit(tiles=[t[2] for t in tiles])

    def ex_bohrkern(self) -> ExBohrkern:
        heaviest = max(self.active_days, key=lambda d: (self.day_sec[d], -d))
        heaviest_day = ExDay(
            date=self.day_iso(heaviest),
            day_index=heaviest,
            sec=self.day_sec[heaviest],
            plays=self.day_plays[heaviest],
            top_track=self.tref(_rank_top(self.day_recs[heaviest], self.day_rec_sec[heaviest])[0]),
        )
        longest = max(range(len(self.sessions)), key=lambda i: (self.session_duration(self.sessions[i]), -i))
        s = self.sessions[longest]
        end = s[-1].local + timedelta(seconds=s[-1].sec)
        session = ExSession(
            start_local=iso_local(s[0].local),
            end_local=iso_local(end),
            date=s[0].local.date().isoformat(),
            duration_sec=self.session_duration(s),
            track_count=len(s),
            tracks=[self.tref(p.rkey) for p in s[:60]],
        )
        equivalents: list[ExEquivalent] = []
        top_rec = self.rec_rank[0]
        unit = self.rep[top_rec.key].sec
        if unit > 0 and self.listening_sec // unit >= 1:
            equivalents.append(
                ExEquivalent(
                    kind="top_track_loops",
                    times=self.listening_sec // unit,
                    unit_sec=unit,
                    track=self.tref(top_rec.key),
                    album_title=None,
                    album_artist=None,
                )
            )
        top_alb = self.alb_rank[0]
        album_unit = sum(self.rep[k].sec for k in top_alb.recs)
        if album_unit > 0 and self.listening_sec // album_unit >= 1:
            equivalents.append(
                ExEquivalent(
                    kind="top_album_runs",
                    times=self.listening_sec // album_unit,
                    unit_sec=album_unit,
                    track=None,
                    album_title=self.alb_title[top_alb.key],
                    album_artist=self.alb_artist[top_alb.key],
                )
            )
        return ExBohrkern(heaviest_day=heaviest_day, longest_session=session, equivalents=equivalents)

    def ex_jahresuhr(self) -> ExJahresuhr:
        hour_top = [
            self.tref(_rank_top(self.hour_recs[h], self.hour_rec_sec[h])[0]) if self.hour_recs[h] else None
            for h in range(24)
        ]
        night = [p for p in self.plays if 0 <= p.hour <= 4]
        morning = [p for p in self.plays if 5 <= p.hour <= 9]
        latest = min(night, key=lambda p: (-p.minute, p.day, p.seq)) if night else None
        earliest = min(morning, key=lambda p: (p.minute, p.day, p.seq)) if morning else None

        def top(weekend: bool) -> int | None:
            ranked = _rank_top(self.wk_recs[weekend], self.wk_rec_sec[weekend])
            return self.tref(ranked[0]) if ranked else None

        return ExJahresuhr(
            matrix=[list(row) for row in self.matrix],
            hour_top_track=hour_top,
            peak_hour=self.peak_hour,
            night_share_pct=self.night_share_pct,
            weekend_share_pct=self.weekend_share_pct,
            latest_night=self.moment(latest) if latest else None,
            earliest_morning=self.moment(earliest) if earliest else None,
            weekday_top_track=top(False),
            weekend_top_track=top(True),
        )

    def ex_webteppich(self) -> ExWebteppich:
        busiest = max(range(12), key=lambda m: (len(self.month_days[m]), -m))
        jan1_weekday = self.jan1.weekday()
        return ExWebteppich(
            busiest_month=ExBusiestMonth(month=busiest + 1, active_days=len(self.month_days[busiest])),
            weeks=(self.days_in_year - 1 + jan1_weekday) // 7 + 1,
        )

    def ex_fries(self) -> ExFries:
        seasons = []
        for name, months in SEASONS:
            if not any(self.month_elapsed(m - 1) for m in months):
                continue
            plays: Counter = Counter()
            secs: Counter = Counter()
            for m in months:
                plays.update(self.month_recs[m - 1])
                secs.update(self.month_rec_sec[m - 1])
            ranked = _rank_top(plays, secs)
            seasons.append(
                ExSeason(
                    season=name,
                    months=list(months),
                    top_track=self.tref(ranked[0]) if ranked else None,
                    sec=sum(self.month_sec[m - 1] for m in months),
                )
            )
        busiest = max(range(12), key=lambda m: (self.month_sec[m], -m))
        discovery = None
        if max(self.new_per_month) > 0:
            dm = max(range(12), key=lambda m: (self.new_per_month[m], -m))
            discovery = ExDiscoveryMonth(month=dm + 1, new_artists=self.new_per_month[dm])
        return ExFries(seasons=seasons, busiest_month=busiest + 1, discovery_month=discovery)

    def fluss_candidates(self) -> list[_Art]:
        return [a for a in self.art_rank if sum(1 for v in a.months_sec if v > 0) >= 2]

    def ex_fluss(self) -> ExFluss:
        layers_src = self.fluss_candidates()[:8]
        values = [[round_half_up(v / 60) for v in a.months_sec] for a in layers_src]
        order = inside_out_order(values)
        stacked = [values[i] for i in order]
        y0, y_min, y_max = stream_baselines(stacked)
        layers = [
            ExLayer(artist=self.aref(layers_src[i].key), values=stacked[n], y0=y0[n]) for n, i in enumerate(order)
        ]
        loyal_art = min(
            self.arts.values(),
            key=lambda a: (-sum(1 for v in a.months_sec if v > 0), -a.sec, self.art_pos[a.key]),
        )
        loyal = ExLoyal(artist=self.aref(loyal_art.key), months=sum(1 for v in loyal_art.months_sec if v > 0))

        h1_days = sum(1 for d in self.active_days if self.day_date(d).month <= 6)
        h2_days = len(self.active_days) - h1_days
        comparable = h1_days >= 14 and h2_days >= 14
        riser = fader = None
        if comparable:
            h1_total = sum(self.month_sec[:6])
            h2_total = sum(self.month_sec[6:])
            shifts = []
            for a in self.art_rank[:30]:
                if a.plays < 10:
                    continue
                h1 = sum(a.months_sec[:6]) / h1_total if h1_total else 0.0
                h2 = sum(a.months_sec[6:]) / h2_total if h2_total else 0.0
                shifts.append((a, h1, h2))
            rising = [s for s in shifts if s[2] - s[1] > 0]
            if rising:
                a, h1, h2 = max(rising, key=lambda s: (s[2] - s[1], -self.art_pos[s[0].key]))
                riser = ExShift(artist=self.aref(a.key), h1_share_pct=pct(h1, 1), h2_share_pct=pct(h2, 1))
            fading = [s for s in shifts if s[2] - s[1] < 0 and pct(s[1], 1) >= 2]
            if fading:
                a, h1, h2 = min(fading, key=lambda s: (s[2] - s[1], self.art_pos[s[0].key]))
                fader = ExShift(artist=self.aref(a.key), h1_share_pct=pct(h1, 1), h2_share_pct=pct(h2, 1))

        stroh = None
        best: tuple[int, int, _Art, int] | None = None  # (window_plays, -pos, art, start_day)
        days = np.arange(self.days_in_year)
        window_ends = np.minimum(days + 14, self.days_in_year)
        for a in self.art_rank:
            if a.plays < 15:
                continue
            counts = np.zeros(self.days_in_year + 1, dtype=np.int64)
            for d, c in a.days.items():
                counts[d + 1] = c
            prefix = np.cumsum(counts)
            windows = prefix[window_ends] - prefix[days]  # plays in [d, d+13]
            start = int(windows.argmax())  # first (earliest) maximum
            window = int(windows[start])
            if window * 100 < 70 * a.plays:
                continue
            cand = (window, -self.art_pos[a.key], a, start)
            if best is None or cand[:2] > best[:2]:
                best = cand
        if best is not None:
            window, _, a, start = best
            in_window = sorted(d for d in a.days if start <= d < start + 14)
            stroh = ExStrohfeuer(
                artist=self.aref(a.key),
                plays=a.plays,
                window_plays=window,
                share_pct=pct(window, a.plays),
                start=self.day_iso(in_window[0]),
                end=self.day_iso(in_window[-1]),
            )
        return ExFluss(
            layers=layers,
            y_min=y_min,
            y_max=y_max,
            months_elapsed=sum(1 for m in range(12) if self.month_elapsed(m)),
            loyal=loyal,
            riser=riser,
            fader=fader,
            halves_comparable=comparable,
            strohfeuer=stroh,
        )

    def star_graph(self) -> tuple[list[_Art], list[tuple[int, int, int]]]:
        nodes = sorted(self.arts.values(), key=lambda a: (-a.plays, -a.sec, a.key))[:STAR_NODES]
        node_pos = {a.key: i for i, a in enumerate(nodes)}
        weights: Counter = Counter()
        for session in self.sessions:
            for prev, cur in zip(session, session[1:]):
                if prev.akey == cur.akey:
                    continue
                a = node_pos.get(prev.akey)
                b = node_pos.get(cur.akey)
                if a is None or b is None:
                    continue
                weights[(min(a, b), max(a, b))] += 1
        edges = sorted(((a, b, w) for (a, b), w in weights.items()), key=lambda e: (-e[2], e[0], e[1]))
        return nodes, edges[:STAR_EDGES]

    def klangvielfalt(self) -> int:
        n = len(self.arts)
        total = self.listening_sec
        if n <= 1 or total <= 0:
            return 0
        shares = np.array([a.sec / total for a in self.arts.values() if a.sec > 0])
        h = float(-(shares * np.log(shares)).sum())
        return max(0, min(100, round_half_up(100 * h / math.log(n))))

    def ex_sternbild(self, nodes: list[_Art], edges: list[tuple[int, int, int]]) -> ExSternbild:
        positions = force_layout(len(nodes), edges, self.seed)
        # Constellations: union-find over strong edges.
        threshold = max(2.0, float(np.percentile([w for _, _, w in edges], 75))) if edges else 2.0
        parent = list(range(len(nodes)))

        def find(x: int) -> int:
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        for a, b, w in edges:
            if w >= threshold:
                ra, rb = find(a), find(b)
                if ra != rb:
                    parent[max(ra, rb)] = min(ra, rb)
        groups: dict[int, list[int]] = defaultdict(list)
        for i in range(len(nodes)):
            groups[find(i)].append(i)
        comps = [sorted(m) for m in groups.values() if len(m) >= 3]
        comps.sort(key=lambda m: (-sum(nodes[i].plays for i in m), m[0]))
        comps = comps[:6]
        node_con: dict[int, int] = {}
        constellations = []
        for cid, members in enumerate(comps):
            for i in members:
                node_con[i] = cid
            lead = min(members, key=lambda i: (-nodes[i].plays, i))
            constellations.append(
                ExConstellation(id=cid, name_artist=self.aref(nodes[lead].key), members=members)
            )
        stars = []
        for i, a in enumerate(nodes):
            first_ever = self.local_of(self.artist_first_ever[a.key])
            # Days from the artist's last play to the last elapsed day (today,
            # or 31 Dec of a finished year).
            silent_days = self.today_index - self.plays[a.last_seq].day
            recency = 1 - silent_days / self.days_elapsed
            is_new = a.key in self.new_artist_keys
            x, y = positions[i]
            stars.append(
                ExStar(
                    artist=self.aref(a.key),
                    x=x,
                    y=y,
                    plays=a.plays,
                    sec=a.sec,
                    first_ever=first_ever.date().isoformat(),
                    is_new=is_new,
                    discovery_month=first_ever.month if is_new else None,
                    recency=round(max(0.0, min(1.0, recency)), 4),
                    constellation=node_con.get(i),
                )
            )

        breakout = None
        top10 = self.art_rank[:10]
        threshold_sec = top10[-1].sec
        for rank, a in enumerate(top10, start=1):
            if a.key not in self.new_artist_keys:
                continue
            running = 0
            first_play = self.plays[a.first_seq]
            reached_day = None
            for p in self.plays[a.first_seq :]:
                if p.akey != a.key:
                    continue
                running += p.sec
                if running >= threshold_sec:
                    reached_day = p.local.date()
                    break
            if reached_day is None:
                raise RuntimeError(f"Breakout {a.key!r} erreicht die eigene Top-10-Schwelle nicht.")
            breakout = ExBreakout(
                artist=self.aref(a.key),
                first_local=iso_local(first_play.local),
                first_track=self.tref(first_play.rkey),
                rank=rank,
                days_to_top10=(reached_day - first_play.local.date()).days,
            )
            break

        collaborator = None
        if self.featured:
            fkey = min(self.featured, key=lambda k: (-self.featured[k], k))
            if self.featured[fkey] >= 5:
                name, fid = self.featured_name[fkey]
                collaborator = ExCollaborator(name=name, artist_id=fid, plays=self.featured[fkey])

        return ExSternbild(
            nodes=stars,
            edges=[ExEdge(a=a, b=b, w=w) for a, b, w in edges],
            constellations=constellations,
            unique_artists=len(self.arts),
            new_artists=len(self.new_artist_keys),
            new_per_month=list(self.new_per_month),
            klangvielfalt=self.klangvielfalt(),
            top10_share_pct=pct(sum(a.sec for a in top10), self.listening_sec),
            breakout=breakout,
            collaborator=collaborator,
        )

    def ex_plattenregal(self) -> ExPlattenregal:
        top = self.alb_rank[:REGAL_SIZE]
        facts = enrichment.load_album_facts(
            self.db,
            [enrichment.AlbumRequest(a.key, self.alb_id[a.key], self.alb_title[a.key]) for a in top],
            user_id=self.user.id,
            year=self.year,
            now_naive_utc=_naive_utc(self.now_utc),
        )
        albums = []
        for a in top:
            f = facts[a.key]
            if f.error is not None:
                self.album_failures.append(
                    ExAlbumFailure(album_id=self.alb_id[a.key], title=self.alb_title[a.key], error=f.error)
                )
            distinct = len(a.recs)
            cover = self.alb_cover[a.key]
            top_track = min(a.recs, key=lambda k: (-a.recs[k], -a.rec_sec[k], k))
            albums.append(
                ExAlbum(
                    album_id=self.alb_id[a.key],
                    title=self.alb_title[a.key],
                    artist=self.alb_artist[a.key],
                    cover=cover,
                    plays=a.plays,
                    sec=a.sec,
                    distinct_played=distinct,
                    track_count=f.track_count,
                    track_count_source=f.track_count_source,
                    complete=None if f.track_count is None else distinct >= f.track_count,
                    release_year=f.release_year,
                    pigment=self.cover_pig.get(cover, GRISAILLE) if cover else GRISAILLE,
                    top_track=self.tref(top_track),
                )
            )
        # Durchgehört: ≥ 5 consecutive plays of one album inside one session.
        index_by_id = {self.alb_id[a.key]: i for i, a in enumerate(top) if self.alb_id[a.key]}
        runs: Counter = Counter()
        for session in self.sessions:
            current, length = None, 0
            for p in session + [None]:
                aid = p.album_id if p is not None else None
                if aid and aid == current:
                    length += 1
                    continue
                if current and length >= 5:
                    runs[current] += 1
                current, length = (aid, 1) if aid else (None, 0)
        durch = None
        in_shelf = [(aid, n) for aid, n in runs.items() if aid in index_by_id]
        if in_shelf:
            aid, n = min(in_shelf, key=lambda r: (-r[1], -top[index_by_id[r[0]]].sec, index_by_id[r[0]]))
            durch = ExRun(album=index_by_id[aid], runs=n)
        years = [a.release_year for a in albums if a.release_year is not None]
        era = None
        if years:
            decades = Counter(y // 10 * 10 for y in years)
            era = ExEra(decades=[ExDecade(decade=d, albums=decades[d]) for d in sorted(decades)], oldest=min(years))
        return ExPlattenregal(
            albums=albums,
            albums_count=len(self.albs),
            complete_count=sum(1 for a in albums if a.complete),
            durchgehoert=durch,
            era=era,
        )

    def load_pictures(self, top: list[_Art]) -> dict:
        """Portraits for ``top``; each failure is recorded once per artist."""
        pictures = enrichment.load_artist_pictures(
            self.db,
            [
                enrichment.PortraitRequest(a.key, a.key if not a.key.startswith("name:") else "", self.latest_name[a.key][1])
                for a in top
            ],
            user_id=self.user.id,
            year=self.year,
            now_naive_utc=_naive_utc(self.now_utc),
        )
        for a in top:
            pic = pictures[a.key]
            if pic.error is not None and a.key not in self.artist_failure_keys:
                self.artist_failure_keys.add(a.key)
                self.artist_failures.append(
                    ExArtistFailure(
                        artist_id=a.key if not a.key.startswith("name:") else "",
                        name=self.latest_name[a.key][1],
                        error=pic.error,
                    )
                )
        return pictures

    def ex_summary(self, salon: ExSalon | None) -> ExSummary:
        top_arts = self.art_rank[:5]
        if salon is not None:
            pics = [(p.picture, p.picture_error) for p in salon.artists[: len(top_arts)]]
        else:
            loaded = self.load_pictures(top_arts)
            pics = [(loaded[a.key].picture, loaded[a.key].error) for a in top_arts]
        artists = [
            ExSummaryArtist(
                artist=self.aref(a.key),
                rank=rank,
                sec=a.sec,
                plays=a.plays,
                picture=pic,
                picture_error=err,
            )
            for rank, (a, (pic, err)) in enumerate(zip(top_arts, pics), start=1)
        ]
        tracks = [
            ExSummaryTrack(track=self.tref(r.key), rank=rank, plays=r.plays, sec=r.sec)
            for rank, r in enumerate(self.rec_rank[:5], start=1)
        ]
        return ExSummary(
            listening_min=self.listening_sec // 60,
            peak_hour=self.peak_hour,
            top_artists=artists,
            top_tracks=tracks,
        )

    def ex_salon(self) -> ExSalon:
        top = self.art_rank[:SALON_SIZE]
        pictures = self.load_pictures(top)
        portraits = []
        for rank, a in enumerate(top, start=1):
            pic = pictures[a.key]
            if rank == 1:
                frame = "gold"
            else:
                digest = hashlib.sha256((a.key + self.unikat).encode()).hexdigest()
                frame = FRAMES[int(digest[:8], 16) % 3]
            top_track = min(a.recs, key=lambda k: (-a.recs[k], -a.rec_sec[k], k))
            portraits.append(
                ExPortrait(
                    artist=self.aref(a.key),
                    rank=rank,
                    plays=a.plays,
                    sec=a.sec,
                    share_pct=pct(a.sec, self.listening_sec),
                    distinct_tracks=len(a.recs),
                    top_track=self.tref(top_track),
                    first_local=iso_local(self.plays[a.first_seq].local),
                    picture=pic.picture,
                    picture_error=pic.error,
                    frame=frame,
                )
            )
        deepest = max(range(len(portraits)), key=lambda i: (portraits[i].distinct_tracks, -i))
        return ExSalon(artists=portraits, deepest=deepest)

    def relief_cells(self) -> tuple[list[list[float | None]], list[list[int]]]:
        sums = [[0.0] * 24 for _ in range(12)]
        counts = [[0] * 24 for _ in range(12)]
        for p in self.measured:
            sums[p.month - 1][p.hour] += self.bpm[p.deezer_id]
            counts[p.month - 1][p.hour] += 1
        grid = [
            [round(sums[m][h] / counts[m][h], 1) if counts[m][h] else None for h in range(24)] for m in range(12)
        ]
        return grid, counts

    def relief_peak(self, grid, counts) -> ExPeakCell | None:
        cells = [(grid[m][h], m, h) for m in range(12) for h in range(24) if counts[m][h] >= 3]
        if not cells:
            return None
        value, m, h = max(cells, key=lambda c: (c[0], -c[1], -c[2]))
        return ExPeakCell(month=m + 1, hour=h, bpm=round_half_up(value))

    def ex_relief(self, grid, counts, peak: ExPeakCell) -> ExRelief:
        bpm = self.bpm

        def extreme(sign: int) -> ExBpmTrack:
            p = min(self.measured, key=lambda p: (sign * bpm[p.deezer_id], self.rec_pos[p.rkey]))
            return ExBpmTrack(track=self.tref(p.rkey), bpm=round_half_up(bpm[p.deezer_id]))

        dayparts = {}
        for name, hours in DAYPARTS:
            values = [bpm[p.deezer_id] for p in self.measured if p.hour in hours]
            dayparts[name] = round_half_up(sum(values) / len(values)) if values else None
        month_values: list[list[float]] = [[] for _ in range(12)]
        for p in self.measured:
            month_values[p.month - 1].append(bpm[p.deezer_id])
        eligible = [m for m in range(12) if len(month_values[m]) >= 20]
        fastest_month = (
            max(eligible, key=lambda m: (sum(month_values[m]) / len(month_values[m]), -m)) + 1 if eligible else None
        )
        values = [bpm[p.deezer_id] for p in self.measured]
        return ExRelief(
            coverage_pct=self.bpm_coverage_pct,
            measured_plays=len(self.measured),
            median_bpm=self.median_bpm,
            min_bpm=round_half_up(min(values)),
            max_bpm=round_half_up(max(values)),
            slowest=extreme(1),
            fastest=extreme(-1),
            grid=grid,
            counts=counts,
            dayparts=ExDayparts(**dayparts),
            fastest_month=fastest_month,
            peak=peak,
        )

    def five_candidates(self) -> list[_Rec]:
        return [r for r in self.rec_rank if r.plays >= 2]

    def daily(self, rec: _Rec) -> list[int]:
        flat: list[int] = []
        for d in sorted(rec.days):
            flat.extend((d, rec.days[d]))
        return flat

    def binge(self, rec: _Rec) -> ExBinge:
        d = min(rec.days, key=lambda d: (-rec.days[d], d))
        return ExBinge(date=self.day_iso(d), plays=rec.days[d])

    def ex_die_fuenf(self, first_ever: dict[str, datetime]) -> ExDieFuenf:
        entries = []
        for rank, rec in enumerate(self.five_candidates()[:5], start=1):
            entries.append(
                ExFiveEntry(
                    track=self.tref(rec.key),
                    rank=rank,
                    plays=rec.plays,
                    sec=rec.sec,
                    share_pct=pct(rec.plays, len(self.plays)),
                    first_local=iso_local(self.local_of(first_ever[rec.key])),
                    binge=self.binge(rec),
                    daily=self.daily(rec),
                )
            )
        n = len(entries)
        if n >= 4:
            extra = random.Random(self.seed).choice(range(3, n + 1))
            candidates = [1, 2, extra]
        else:
            candidates = [1, 2, 3]
        random.Random(self.seed + 1).shuffle(candidates)
        return ExDieFuenf(entries=entries, guess_ranks=candidates)

    def ex_ohrwurm(self, first_ever: dict[str, datetime]) -> ExOhrwurm:
        rec = self.rec_rank[0]
        rec_plays = [p for p in self.plays if p.rkey == rec.key]
        weeks: Counter = Counter()
        for p in rec_plays:
            local_date = p.local.date()
            weeks[local_date - timedelta(days=local_date.weekday())] += 1
        peak_week = min(weeks, key=lambda w: (-weeks[w], w))
        dates = sorted({p.local.date() for p in rec_plays})
        pause = None
        best_gap = 0
        for prev, nxt in zip(dates, dates[1:]):
            gap = (nxt - prev).days - 1
            if gap > best_gap:
                best_gap = gap
                pause = ExPause(
                    days=gap,
                    start=(prev + timedelta(days=1)).isoformat(),
                    end=(nxt - timedelta(days=1)).isoformat(),
                )
        hours = Counter(p.hour for p in rec_plays)
        top_hour = min(hours, key=lambda h: (-hours[h], h))
        opener_days = {s[0].local.date() for s in self.sessions if s[0].rkey == rec.key}
        duration = self.rep[rec.key].sec
        return ExOhrwurm(
            track=self.tref(rec.key),
            plays=rec.plays,
            sec=rec.sec,
            share_pct=pct(rec.plays, len(self.plays)),
            days_played=len(rec.days),
            first_ever_local=iso_local(self.local_of(first_ever[rec.key])),
            first_in_year_local=iso_local(rec_plays[0].local),
            last_in_year_local=iso_local(rec_plays[-1].local),
            peak_week=ExWeek(start=peak_week.isoformat(), plays=weeks[peak_week]),
            longest_pause=pause,
            top_hour=top_hour,
            session_opener_days=len(opener_days),
            binge=self.binge(rec),
            outplayed_artists=sum(1 for a in self.arts.values() if a.plays < rec.plays),
            loops=self.listening_sec // duration if duration > 0 else 0,
            daily=self.daily(rec),
        )

    def ex_selbstportraet(self, relief_available: bool, vielfalt: int) -> ExSelbstportraet:
        plays = len(self.plays)
        treue = pct(plays - len(self.recs), plays)
        entdeckung = pct(len(self.new_artist_keys), len(self.arts))
        tempo_value = tempo_raw = None
        if relief_available and self.median_bpm is not None:
            tempo_raw = self.median_bpm
            tempo_value = max(0, min(100, round_half_up((self.median_bpm - 70) / 80 * 100)))
        wochenende = max(0, min(100, round_half_up(self.weekend_share_pct * 1.75)))
        raw = {
            "nacht": self.night_share_pct,
            "treue": treue,
            "entdeckung": entdeckung,
            "vielfalt": vielfalt,
            "tempo": tempo_raw,
            "wochenende": self.weekend_share_pct,
        }
        values = {
            "nacht": self.night_share_pct,
            "treue": treue,
            "entdeckung": entdeckung,
            "vielfalt": vielfalt,
            "tempo": tempo_value,
            "wochenende": wochenende,
        }
        labels = {
            "nacht": ("{raw} % nachts", "{raw}% at night"),
            "treue": ("{raw} % Wiederholungen", "{raw}% repeats"),
            "entdeckung": ("{raw} % neue Künstler", "{raw}% new artists"),
            "vielfalt": ("Klangvielfalt {raw}", "Sound diversity {raw}"),
            "tempo": ("Median {raw} BPM", "Median {raw} BPM"),
            "wochenende": ("{raw} % am Wochenende", "{raw}% on weekends"),
        }
        axes = []
        for axis in AXIS_ORDER:
            r = raw[axis]
            if r is None:
                de, en = "nicht vermessen", "not measured"
            else:
                de, en = (t.format(raw=int(r)) for t in labels[axis])
            axes.append(
                ExAxis(
                    axis=axis,
                    value=values[axis],
                    raw=float(r) if r is not None else None,
                    raw_label_de=de,
                    raw_label_en=en,
                )
            )
        measured_axes = [a for a in AXIS_ORDER if values[a] is not None]

        def distance(centroid: tuple[int, ...]) -> float:
            diffs = [(values[a] - centroid[i]) ** 2 for i, a in enumerate(AXIS_ORDER) if values[a] is not None]
            return math.sqrt(sum(diffs) / len(diffs))

        ranked = sorted(range(len(ARCHETYPES)), key=lambda i: (distance(ARCHETYPES[i][5]), i))
        first, second = ARCHETYPES[ranked[0]], ARCHETYPES[ranked[1]]
        traits_axes = sorted(measured_axes, key=lambda a: (-abs(values[a] - 50), AXIS_ORDER.index(a)))[:3]
        traits = []
        for axis in traits_axes:
            high, low = TRAIT_TEMPLATES[axis]
            de, en = high if values[axis] >= 50 else low
            traits.append(ExTrait(axis=axis, text_de=de.format(raw=int(raw[axis])), text_en=en.format(raw=int(raw[axis]))))
        return ExSelbstportraet(
            axes=axes,
            archetype=ExArchetype(
                id=first[0],
                name_de=first[1],
                name_en=first[2],
                meaning_de=first[3],
                meaning_en=first[4],
                distance=round(distance(first[5]), 2),
            ),
            neighbour=ExNeighbour(id=second[0], name_de=second[1], name_en=second[2], distance=round(distance(second[5]), 2)),
            traits=traits,
        )

    # --- assembly ---
    def build(self) -> WrappedExhibition:
        self.load()
        self.cutoff_date = self.cutoff_local.date()
        self.aggregate()
        self.load_first_ever()
        self.build_palette()
        self.pigment_tallies()
        self.load_bpm()
        plays = len(self.plays)
        active = len(self.active_days)
        unavailable: dict[str, tuple[str, str, str]] = {}
        payloads: dict[str, object] = {}

        def gate(eid: str, ok: bool, reason: str, texts: tuple[str, str]) -> bool:
            if not ok:
                unavailable[eid] = (reason, texts[0], texts[1])
            return ok

        payloads["vernissage"] = self.ex_vernissage()
        payloads["erster_ton"] = self.ex_erster_ton()
        if gate(
            "pigment",
            self.palette.source == "covers",
            "no_covers",
            (
                "Keine deiner Wiedergaben hat ein Cover – ohne Cover gibt es keine Farben.",
                "None of your plays has a cover – without covers there are no pigments.",
            ),
        ):
            payloads["pigment"] = self.ex_pigment()
        day_words = _n(active, "aktiver Tag", "aktive Tage", "active day", "active days")
        if gate("bohrkern", active >= 3, "too_few_active_days", _needs(day_words, 3)):
            payloads["bohrkern"] = self.ex_bohrkern()
        play_words = _n(plays, "Wiedergabe", "Wiedergaben", "play", "plays")
        if gate("jahresuhr", plays >= 30, "too_few_plays", _needs(play_words, 30)):
            payloads["jahresuhr"] = self.ex_jahresuhr()
        if gate("webteppich", active >= 7, "too_few_active_days", _needs(day_words, 7)):
            payloads["webteppich"] = self.ex_webteppich()
        months_with_plays = sum(1 for m in range(12) if self.month_plays[m] > 0)
        if gate(
            "fries",
            months_with_plays >= 2,
            "too_few_months",
            _needs(_n(months_with_plays, "Monat mit Musik", "Monate mit Musik", "month with music", "months with music"), 2),
        ):
            payloads["fries"] = self.ex_fries()
        fluss_n = len(self.fluss_candidates())
        if gate(
            "fluss",
            fluss_n >= 3,
            "too_few_artists",
            _needs(
                _n(
                    fluss_n,
                    "Künstler in mindestens zwei Monaten",
                    "Künstler in mindestens zwei Monaten",
                    "artist across at least two months",
                    "artists across at least two months",
                ),
                3,
            ),
        ):
            payloads["fluss"] = self.ex_fluss()
        star_artists = sum(1 for a in self.arts.values() if a.plays >= 2)
        nodes, edges = self.star_graph()
        if star_artists < 8:
            gate(
                "sternbild",
                False,
                "too_few_artists",
                _needs(
                    _n(star_artists, "Künstler mit mindestens zwei Wiedergaben", "Künstler mit mindestens zwei Wiedergaben",
                       "artist with at least two plays", "artists with at least two plays"),
                    8,
                ),
            )
        elif gate(
            "sternbild",
            len(edges) >= 5,
            "too_few_edges",
            _needs(
                _n(len(edges), "Verbindung zwischen deinen Künstlern", "Verbindungen zwischen deinen Künstlern",
                   "link between your artists", "links between your artists"),
                5,
            ),
        ):
            payloads["sternbild"] = self.ex_sternbild(nodes, edges)
        shelf_n = sum(1 for a in self.albs.values() if a.plays >= 3)
        if gate(
            "plattenregal",
            shelf_n >= 3,
            "too_few_albums",
            _needs(_n(shelf_n, "Album mit mindestens drei Wiedergaben", "Alben mit mindestens drei Wiedergaben",
                      "album with at least three plays", "albums with at least three plays"), 3),
        ):
            payloads["plattenregal"] = self.ex_plattenregal()
        if gate(
            "salon",
            len(self.arts) >= 3,
            "too_few_artists",
            _needs(_n(len(self.arts), "Künstler", "Künstler", "artist", "artists"), 3),
        ):
            payloads["salon"] = self.ex_salon()
        grid, counts = self.relief_cells()
        peak = self.relief_peak(grid, counts)
        if self.bpm_coverage_pct < 25:
            gate(
                "relief",
                False,
                "tempo_coverage_low",
                (
                    f"Nur {self.bpm_coverage_pct} % deiner Wiedergaben haben ein gemessenes Tempo (nötig: 25 %).",
                    f"Only {self.bpm_coverage_pct}% of your plays have a measured tempo (needed: 25%).",
                ),
            )
        elif len(self.measured) < 50:
            gate(
                "relief",
                False,
                "tempo_coverage_low",
                _needs(
                    _n(len(self.measured), "Wiedergabe mit gemessenem Tempo", "Wiedergaben mit gemessenem Tempo",
                       "play with a measured tempo", "plays with a measured tempo"),
                    50,
                ),
            )
        elif peak is None:
            gate(
                "relief",
                False,
                "tempo_coverage_low",
                (
                    "Kein Feld aus Monat und Stunde hat mindestens 3 Wiedergaben mit gemessenem Tempo.",
                    "No month-and-hour cell has at least 3 plays with a measured tempo.",
                ),
            )
        else:
            payloads["relief"] = self.ex_relief(grid, counts, peak)
        five_n = len(self.five_candidates())
        top_plays = self.rec_rank[0].plays
        need_first_ever = []
        if five_n >= 3:
            need_first_ever = [r.key for r in self.five_candidates()[:5]]
        if top_plays >= 5 and self.rec_rank[0].key not in need_first_ever:
            need_first_ever.append(self.rec_rank[0].key)
        first_ever = self.load_recording_first_ever(need_first_ever) if need_first_ever else {}
        if gate(
            "die_fuenf",
            five_n >= 3,
            "too_few_tracks",
            _needs(_n(five_n, "Song mit mindestens zwei Wiedergaben", "Songs mit mindestens zwei Wiedergaben",
                      "song with at least two plays", "songs with at least two plays"), 3),
        ):
            payloads["die_fuenf"] = self.ex_die_fuenf(first_ever)
        if gate(
            "ohrwurm",
            top_plays >= 5,
            "too_few_plays",
            (
                f"Dein meistgehörter Song hat erst {_n(top_plays, 'Wiedergabe', 'Wiedergaben', 'play', 'plays')[0]}"
                " – dieses Bild braucht mindestens 5.",
                f"Your most-played song has only {_n(top_plays, 'Play', 'Plays', 'play', 'plays')[1]} so far"
                " – this exhibit needs at least 5.",
            ),
        ):
            payloads["ohrwurm"] = self.ex_ohrwurm(first_ever)
        vielfalt = self.klangvielfalt()
        if gate("selbstportraet", plays >= 50, "too_few_plays", _needs(play_words, 50)):
            payloads["selbstportraet"] = self.ex_selbstportraet("relief" in payloads, vielfalt)
        payloads["finissage"] = ExFinissage(
            last=self.moment(self.plays[-1]),
            summary=self.ex_summary(payloads.get("salon")),
        )

        exhibits = []
        for eid, number, hall in EXHIBIT_ORDER:
            if eid in unavailable:
                reason, de, en = unavailable[eid]
                exhibits.append(
                    ExhibitState(id=eid, number=number, hall=hall, available=False, reason=reason, detail_de=de, detail_en=en)
                )
            else:
                exhibits.append(
                    ExhibitState(id=eid, number=number, hall=hall, available=True, reason=None, detail_de=None, detail_en=None)
                )

        totals = self.ex_totals()
        streaks = self.ex_streaks()
        calendar = self.ex_calendar()
        months = self.ex_months()
        palette = self.ex_palette()
        tempo_clock = self.ex_tempo_clock()
        # Shared blocks are built last: every ref used above is registered by now.
        tracks = []
        for rkey in self.track_order:
            rep = self.rep[rkey]
            tracks.append(
                ExTrack(
                    key=rkey,
                    deezer_id=rep.deezer_id,
                    deezer_ids=self.rep_ids[rkey],
                    title=rep.title,
                    artist=rep.artist,
                    artist_id=rep.artist_id,
                    album=rep.album,
                    album_id=rep.album_id,
                    cover=rep.cover,
                    duration_sec=rep.sec,
                    pigment=self.track_pig(rkey),
                )
            )
        artists = [
            ExArtist(
                key=akey,
                artist_id="" if akey.startswith("name:") else akey,
                name=self.latest_name[akey][1],
                pigment=self.artist_pig(akey),
            )
            for akey in self.artist_order
        ]
        diagnostics = ExDiagnostics(
            tz=self.tz,
            cutoff_local=iso_local(self.cutoff_local),
            signatur_sampled=len(self.plays) > MAX_POINTS,
            plays_per_point=self.plays_per_point,
            grisaille_pct=self.grisaille_pct,
            covers_considered=self.covers_considered,
            covers_failed=self.cover_failures,
            plays_without_cover=self.plays_without_cover,
            artist_pictures_failed=self.artist_failures,
            album_meta_failed=self.album_failures,
            bpm_coverage_pct=self.bpm_coverage_pct,
            snapshot=ExSnapshotInfo(
                cache_hit=False,
                built_ms=0,
                watermark_max_id=0,
                watermark_count=0,
                built_at=self.now_utc.replace(microsecond=0),
            ),
        )
        return WrappedExhibition(
            schema_version=EXHIBITION_SCHEMA_VERSION,
            revision=EXHIBITION_REVISION,
            snapshot_id="0" * 64,
            year=self.year,
            tz=self.tz,
            edition=self.edition,
            period_start=self.start_local,
            period_end=self.end_local,
            generated_at=self.now_utc.replace(microsecond=0),
            cutoff_local=iso_local(self.cutoff_local),
            unikat=self.unikat,
            seed=self.seed,
            user=_user_block(self.user),
            palette=palette,
            tempo_clock=tempo_clock,
            totals=totals,
            streaks=streaks,
            tracks=tracks,
            artists=artists,
            calendar=calendar,
            months=months,
            exhibits=exhibits,
            diagnostics=diagnostics,
            **{eid: payloads.get(eid) for eid, _, _ in EXHIBIT_ORDER},
        )


# --- snapshot id ------------------------------------------------------------------------


def compute_snapshot_id(payload: dict) -> str:
    """sha256 of the canonical payload without generated_at, user and diagnostics.snapshot."""
    content = {k: v for k, v in payload.items() if k not in ("generated_at", "user", "snapshot_id")}
    diagnostics = dict(content["diagnostics"])
    diagnostics.pop("snapshot", None)
    content["diagnostics"] = diagnostics
    canonical = json.dumps(content, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _watermark(db: Session, user_id: int) -> tuple[int, int]:
    max_id, count = db.execute(
        select(func.max(Play.id), func.count(Play.id)).where(Play.user_id == user_id)
    ).one()
    return int(max_id or 0), int(count or 0)


def _has_retryable_failures(diagnostics: ExDiagnostics) -> bool:
    """Failures a rebuild could fix. An artist or album without a Deezer id
    stays in the diagnostics, but no retry can ever load it, so it must not
    make the snapshot expire."""
    return bool(
        diagnostics.covers_failed
        or any(f.artist_id for f in diagnostics.artist_pictures_failed)
        or any(f.album_id for f in diagnostics.album_meta_failed)
    )


def _build_fresh(
    db: Session,
    user: User,
    year: int,
    zone: ZoneInfo,
    tz: str,
    now_utc: datetime,
    started: float,
    watermark: tuple[int, int],
) -> WrappedExhibition:
    exhibition = _Builder(db, user, year, zone, tz, now_utc).build()
    exhibition.snapshot_id = compute_snapshot_id(exhibition.model_dump(mode="json"))
    exhibition.diagnostics.snapshot = ExSnapshotInfo(
        cache_hit=False,
        built_ms=int((time.perf_counter() - started) * 1000),
        watermark_max_id=watermark[0],
        watermark_count=watermark[1],
        built_at=now_utc.replace(microsecond=0),
    )
    return exhibition


def build_wrapped_exhibition(
    db: Session, user: User, year: int, tz: str, *, now: datetime | None = None
) -> WrappedExhibition:
    """Build the exhibition for ``year`` in ``tz`` without consulting the snapshot cache.

    Enrichment results (swatches, portraits, album facts) are committed per
    phase, right after that phase's fetches finished, so no network wait ever
    holds the database write lock. Raises HTTPException 422
    (tz/year), 409 (no plays) or :class:`PaletteUnavailable`.
    """
    started = time.perf_counter()
    now_utc = _now(now)
    zone = resolve_zone(tz)
    validate_year(year, zone, now_utc)
    return _build_fresh(db, user, year, zone, tz, now_utc, started, _watermark(db, user.id))


# --- snapshot cache ----------------------------------------------------------------------


def get_wrapped_exhibition_json(
    db: Session, user: User, year: int, tz: str, *, now: datetime | None = None
) -> tuple[str, str]:
    """The exhibition as JSON text plus its snapshot id (the ETag), cached per watermark."""
    started = time.perf_counter()
    now_utc = _now(now)
    zone = resolve_zone(tz)
    validate_year(year, zone, now_utc)
    now_naive = _naive_utc(now_utc)
    today_local = now_utc.astimezone(zone).date().isoformat()
    year_end_naive = _naive_utc(datetime(year + 1, 1, 1, tzinfo=zone))
    finished_year = now_naive >= year_end_naive
    max_id, count = _watermark(db, user.id)

    row = db.scalar(
        select(WrappedSnapshot).where(
            WrappedSnapshot.user_id == user.id,
            WrappedSnapshot.year == year,
            WrappedSnapshot.tz == tz,
            WrappedSnapshot.schema_version == EXHIBITION_REVISION,
        )
    )
    if (
        row is not None
        and row.watermark_max_id == max_id
        and row.watermark_count == count
        # A Jahresausgabe must have been built after the year ended: a
        # Vorpremiere row from 31 Dec is stale on 1 Jan even without new plays.
        and (row.built_at >= year_end_naive if finished_year else row.built_local_date == today_local)
        and (row.expires_at is None or row.expires_at > now_naive)
    ):
        payload = json.loads(row.payload_json)
        payload["user"] = _user_block(user).model_dump(mode="json")
        payload["diagnostics"]["snapshot"] = {
            "cache_hit": True,
            "built_ms": int((time.perf_counter() - started) * 1000),
            "watermark_max_id": max_id,
            "watermark_count": count,
            "built_at": iso_utc(row.built_at),
        }
        return json.dumps(payload, ensure_ascii=False, separators=(",", ":")), row.snapshot_id

    try:
        exhibition = _build_fresh(db, user, year, zone, tz, now_utc, started, (max_id, count))
    except BaseException:
        # Enrichment rows are already committed per phase (a PaletteUnavailable
        # retry only refetches the failures); nothing else of the build is kept.
        db.rollback()
        raise
    snapshot_id = exhibition.snapshot_id
    payload_json = exhibition.model_dump_json()
    expires_at = now_naive + SNAPSHOT_FAILURE_TTL if _has_retryable_failures(exhibition.diagnostics) else None
    db.execute(
        delete(WrappedSnapshot).where(
            WrappedSnapshot.user_id == user.id,
            WrappedSnapshot.year == year,
            WrappedSnapshot.tz == tz,
            WrappedSnapshot.schema_version == EXHIBITION_REVISION,
        )
    )
    db.add(
        WrappedSnapshot(
            user_id=user.id,
            year=year,
            tz=tz,
            # The column stores the payload revision: rows of an older
            # revision lack newer fields and are never served again.
            schema_version=EXHIBITION_REVISION,
            watermark_max_id=max_id,
            watermark_count=count,
            built_local_date=today_local,
            built_at=now_naive.replace(microsecond=0),
            expires_at=expires_at,
            snapshot_id=snapshot_id,
            payload_json=payload_json,
        )
    )
    try:
        db.flush()
    except IntegrityError:
        # A concurrent request stored the same key first; its payload is
        # equivalent, so keep the enrichment rows and serve this build.
        log.info("Hörjahr snapshot race user=%s year=%s tz=%s: kept the other build", user.id, year, tz)
        db.rollback()
        return payload_json, snapshot_id
    stale = db.scalars(
        select(WrappedSnapshot.id)
        .where(WrappedSnapshot.user_id == user.id)
        .order_by(WrappedSnapshot.built_at.desc(), WrappedSnapshot.id.desc())
        .offset(SNAPSHOT_KEEP_PER_USER)
    ).all()
    if stale:
        db.execute(delete(WrappedSnapshot).where(WrappedSnapshot.id.in_(stale)))
    db.commit()
    return payload_json, snapshot_id


# --- years -----------------------------------------------------------------------------------


def wrapped_years(db: Session, user: User, tz: str, *, now: datetime | None = None) -> WrappedYears:
    now_utc = _now(now)
    zone = resolve_zone(tz)
    current = now_utc.astimezone(zone).year
    lo, hi = db.execute(
        select(func.min(Play.played_at), func.max(Play.played_at)).where(Play.user_id == user.id)
    ).one()
    years: list[int] = []
    if lo is not None and hi is not None:
        first_year = lo.replace(tzinfo=timezone.utc).astimezone(zone).year if lo.tzinfo is None else lo.astimezone(zone).year
        last_year = hi.replace(tzinfo=timezone.utc).astimezone(zone).year if hi.tzinfo is None else hi.astimezone(zone).year
        for year in range(min(last_year, current), max(first_year, MIN_YEAR) - 1, -1):
            start = _naive_utc(datetime(year, 1, 1, tzinfo=zone))
            end = _naive_utc(datetime(year + 1, 1, 1, tzinfo=zone))
            exists = db.scalar(
                select(Play.id)
                .where(Play.user_id == user.id, Play.played_at >= start, Play.played_at < end)
                .limit(1)
            )
            if exists is not None:
                years.append(year)
    return WrappedYears(years=years, current_year=current)
