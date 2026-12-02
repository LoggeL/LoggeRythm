"""Deterministic synthetic listening years for the Hörjahr exhibition tests.

Not a test module (no ``test_`` prefix): ``test_wrapped_exhibition`` imports it.
Everything is seeded, so the same call always yields the same plays.
"""
from __future__ import annotations

import hashlib
import io
import json
import random
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from PIL import Image
from sqlalchemy import insert
from sqlalchemy.orm import Session

from app.db.models import FollowedArtist, Like, Play, SavedAlbum, StoredTrack

ARTIST_NAMES = (
    "Nachtfalter",
    "Kältewelle",
    "Lumen Öst",
    "Die Brücken",
    "Sommerhaus",
    "Ferne Funken",
    "Glasperlen",
    "Mondkalb",
    "Rauschgold",
    "Wellenbrecher",
    "Zugvögel",
    "Kupferdach",
    "Neonherz",
    "Bernstein Ensemble",
    "Fräulein Echo",
    "Stadtrand",
    "Weiße Rauschen",
    "Polarlicht",
    "Tannengrün",
    "Morgenrot",
    "Silberfisch",
    "Leuchtfeuer",
    "Abendland Trio",
    "Grauzone",
)
GUEST_ID = "1999"
GUEST_NAME = "Gastsängerin"
# Index of the artist without a Deezer id (keyed by name).
NAMELESS_INDEX = 17
# Index of the artist first heard in June (a breakout candidate).
BREAKOUT_INDEX = 5


def cover_url(album_id: str) -> str:
    digest = hashlib.md5(album_id.encode()).hexdigest()
    return f"https://e-cdns-images.dzcdn.net/images/cover/{digest}/500x500-000000-80-0-0.jpg"


def portrait_url(artist_id: str) -> str:
    digest = hashlib.md5(f"artist-{artist_id}".encode()).hexdigest()
    return f"https://e-cdns-images.dzcdn.net/images/artist/{digest}/1000x1000-000000-80-0-0.jpg"


_PNG_CACHE: dict[str, bytes] = {}


def cover_png(url: str) -> bytes:
    """A two-colour PNG derived from the URL hash (stands in for a real cover)."""
    hit = _PNG_CACHE.get(url)
    if hit is not None:
        return hit
    h = hashlib.sha256(url.encode()).digest()
    a = (h[0], h[1], h[2])
    b = (h[3] // 2, h[4] // 2, h[5] // 2)
    img = Image.new("RGB", (60, 60), a)
    for x in range(30, 60):
        for y in range(60):
            img.putpixel((x, y), b)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    _PNG_CACHE[url] = buf.getvalue()
    return _PNG_CACHE[url]


def solid_png(rgb: tuple[int, int, int], size: int = 24) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (size, size), rgb).save(buf, format="PNG")
    return buf.getvalue()


@dataclass(frozen=True)
class CatTrack:
    deezer_id: str
    title: str
    duration: int
    artist_index: int
    album_id: str
    album: str
    cover: str


def catalog() -> list[dict]:
    rng = random.Random(7)
    artists = []
    for i, name in enumerate(ARTIST_NAMES):
        artist_id = "" if i == NAMELESS_INDEX else str(1000 + i)
        albums = []
        for j in range(2):
            album_id = str(50000 + i * 10 + j)
            tracks = [
                CatTrack(
                    deezer_id=str(700000 + i * 100 + j * 10 + k),
                    title=f"{name} – Stück {j + 1}.{k + 1}",
                    duration=rng.randint(150, 330),
                    artist_index=i,
                    album_id=album_id,
                    album=f"{name} – Album {j + 1}",
                    cover=cover_url(album_id),
                )
                for k in range(6)
            ]
            albums.append(tracks)
        artists.append({"id": artist_id, "name": name, "albums": albums})
    return artists


def _artists_json(cat: list[dict], track: CatTrack) -> str:
    artist = cat[track.artist_index]
    refs = [{"id": artist["id"], "name": artist["name"]}]
    if track.artist_index == 0 and track.title.endswith("1.1"):
        refs.append({"id": GUEST_ID, "name": GUEST_NAME})
    return json.dumps(refs, ensure_ascii=False)


def _play_row(user_id: int, cat: list[dict], track: CatTrack, at_utc: datetime, *, title: str | None = None,
              deezer_id: str | None = None, album_id: str | None = None, album: str | None = None) -> dict:
    artist = cat[track.artist_index]
    return {
        "user_id": user_id,
        "deezer_id": deezer_id or track.deezer_id,
        "title": title or track.title,
        "artist": artist["name"],
        "artist_id": artist["id"],
        "artists_json": _artists_json(cat, track),
        "album": album or track.album,
        "album_id": album_id or track.album_id,
        "cover_url": track.cover,
        "duration_sec": track.duration,
        "played_at": at_utc.replace(tzinfo=None),
    }


def generate_plays(
    user_id: int,
    *,
    year: int = 2026,
    until: date = date(2026, 12, 2),
    tz: str = "Europe/Berlin",
    sessions: tuple[int, int] = (1, 2),
    per_session: tuple[int, int] = (3, 9),
    seed: int = 42,
    prior_year: bool = True,
) -> list[dict]:
    """A year of plays: Zipf-weighted artists, album runs, an earworm, a silent
    stretch in April, a June breakout artist and plays from the year before."""
    rng = random.Random(seed)
    zone = ZoneInfo(tz)
    cat = catalog()
    weights = [1 / (i + 1) ** 1.05 for i in range(len(cat))]
    earworm = cat[0]["albums"][0][0]
    remaster_of = cat[1]["albums"][0][0]
    hours = [7, 8, 12, 13, 17, 18, 19, 20, 21, 21, 22, 22, 23, 23, 0, 1]
    rows: list[dict] = []

    def session_at(local_start: datetime, tracks: list[CatTrack]) -> None:
        t = local_start.astimezone(timezone.utc)
        for track in tracks:
            if track is remaster_of and rng.random() < 0.5:
                rows.append(
                    _play_row(
                        user_id, cat, track, t,
                        title=track.title + " (Remastered 2011)",
                        deezer_id=str(int(track.deezer_id) + 90000),
                        album_id="59999",
                        album="Gesammelte Werke",
                    )
                )
            else:
                rows.append(_play_row(user_id, cat, track, t))
            t += timedelta(seconds=track.duration + rng.randint(0, 25))

    def pick_track(allowed: list[int]) -> CatTrack:
        idx = rng.choices(allowed, weights=[weights[i] for i in allowed])[0]
        album = rng.choice(cat[idx]["albums"])
        return rng.choices(album, weights=[6, 5, 4, 3, 2, 1])[0]

    if prior_year:
        for n in range(120):
            local = datetime(year - 1, 11, 1, 20, 0, tzinfo=zone) + timedelta(hours=n * 11)
            allowed = [i for i in range(len(cat)) if i not in (BREAKOUT_INDEX, 20, 21, 22, 23)]
            session_at(local, [pick_track(allowed) for _ in range(3)])

    day = date(year, 1, 1)
    while day < until and day.year == year:
        silent = date(year, 4, 8) <= day <= date(year, 4, 19)
        if not silent and rng.random() >= 0.1:
            allowed = [i for i in range(len(cat)) if i != BREAKOUT_INDEX or day >= date(year, 6, 3)]
            for _ in range(rng.randint(*sessions)):
                local = datetime(day.year, day.month, day.day, rng.choice(hours), rng.randint(0, 59), tzinfo=zone)
                if rng.random() < 0.15:
                    artist = cat[rng.choices(allowed, weights=[weights[i] for i in allowed])[0]]
                    tracks = list(rng.choice(artist["albums"]))
                else:
                    tracks = [pick_track(allowed) for _ in range(rng.randint(*per_session))]
                    if day >= date(year, 6, 3) and rng.random() < 0.35:
                        tracks.insert(0, pick_track([BREAKOUT_INDEX]))
                    if rng.random() < 0.3:
                        tracks.insert(rng.randint(0, len(tracks)), earworm)
                session_at(local, tracks)
        day += timedelta(days=1)
    return rows


def seed_year(db: Session, user_id: int, **kwargs) -> list[dict]:
    rows = generate_plays(user_id, **kwargs)
    db.execute(insert(Play), rows)
    cat = catalog()
    for artist in cat:
        for album in artist["albums"]:
            for track in album:
                h = int(hashlib.sha256(track.deezer_id.encode()).hexdigest()[:6], 16)
                if h % 10 < 7:
                    db.add(StoredTrack(deezer_id=track.deezer_id, file_path=f"/tmp/{track.deezer_id}.mp3",
                                       bpm=80 + (h % 90) + 0.4))
    db.add(
        Like(
            user_id=user_id,
            deezer_id=cat[3]["albums"][0][1].deezer_id,
            title=cat[3]["albums"][0][1].title,
            artist=cat[3]["name"],
            cover_url=cat[3]["albums"][0][1].cover,
            created_at=datetime(2026, 2, 14, 18, 30),
        )
    )
    db.add(FollowedArtist(user_id=user_id, artist_id=cat[2]["id"], name=cat[2]["name"],
                          picture_url="https://cdn.example/followed-portrait.jpg"))
    db.add(SavedAlbum(user_id=user_id, album_id=cat[0]["albums"][0][0].album_id, title="x",
                      track_count=6, release_date="1987-05-04"))
    db.commit()
    return rows
