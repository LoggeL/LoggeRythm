"""Find a line in the listener's saved lyrics, without making provider requests."""
from __future__ import annotations

import json
import math
import re
import unicodedata
from dataclasses import dataclass

from pydantic import BaseModel, Field
from sqlalchemy import func, select, text, union
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from ..db.models import Like, Play, Playlist, PlaylistTrack, StoredLyrics
from ..db.session import begin_sqlite_write
from ..schemas.track import Track, load_artists


class LyricSearchBody(BaseModel):
    q: str = Field(min_length=1, max_length=160)


class LineHit(BaseModel):
    track: Track
    # Short, plain-text excerpt. Each highlighted index names a space-separated word.
    excerpt: str
    highlights: list[int]
    approximate: bool
    times: list[float]


def install_index(engine: Engine) -> None:
    """Atomic SQLite FTS5 backfill; normal SQL writes also update the index.

    A portable, streamed matcher handles other SQLAlchemy dialects. We deliberately
    do not scan the full library if SQLite fails to create its index.
    """
    if engine.dialect.name != "sqlite":
        return
    with Session(engine) as db:
        begin_sqlite_write(db)
        sql = db.connection().exec_driver_sql
        installed = set(sql(
            "SELECT name FROM sqlite_master WHERE name IN "
            "('lr_lyrics_v1','lr_lyrics_insert','lr_lyrics_update','lr_lyrics_delete')"
        ).scalars())
        if installed:
            if len(installed) != 4:
                raise RuntimeError(f"Incomplete lyric search index: {sorted(installed)}")
            return
        sql("CREATE VIRTUAL TABLE lr_lyrics_v1 USING fts5("
            "key, track_id UNINDEXED, body, tokenize='unicode61 remove_diacritics 2')")

        def insert(row: str, table: str) -> str:
            # One indexed key token per track. Unlike rowid, this also survives
            # VACUUM and replacement of a row with a varchar primary key.
            return f"""INSERT INTO lr_lyrics_v1(key,track_id,body)
                SELECT 'x'||hex({row}.deezer_id), {row}.deezer_id,
                  (SELECT group_concat(replace(replace(replace(replace(replace(
                    json_extract(value,'$.text'),char(39),''),'’',''),'‘',''),'ß','ss'),'ẞ','ss'),' ')
                   FROM json_each({row}.lines_json))
                {table} WHERE {row}.instrumental=0;"""

        remove = "DELETE FROM lr_lyrics_v1 WHERE key MATCH 'x'||hex(OLD.deezer_id);"
        replace = "DELETE FROM lr_lyrics_v1 WHERE key MATCH 'x'||hex(NEW.deezer_id);"
        add = insert("NEW", "")
        sql(insert("s", "FROM stored_lyrics s"))
        sql(f"CREATE TRIGGER lr_lyrics_insert AFTER INSERT ON stored_lyrics BEGIN {replace} {add} END")
        sql(f"""CREATE TRIGGER lr_lyrics_update AFTER UPDATE OF lines_json,instrumental,deezer_id
            ON stored_lyrics BEGIN {remove} {add} END""")
        sql(f"CREATE TRIGGER lr_lyrics_delete AFTER DELETE ON stored_lyrics BEGIN {remove} END")
        db.commit()


_WORDS = re.compile(r"[^\W_]+", re.UNICODE)
_APOSTROPHES = str.maketrans("", "", "'’‘")


def tokens(value: str) -> list[str]:
    folded = unicodedata.normalize("NFD", value.casefold().translate(_APOSTROPHES))
    return _WORDS.findall("".join(c for c in folded if not unicodedata.combining(c)))


def _phrase(words: list[str]) -> str:
    # Only word tokens are admitted to the FTS grammar.
    return '"' + " ".join(words) + '"'


def _match_expression(words: list[str], approximate: bool) -> str:
    if not approximate:
        return "body: " + _phrase(words)
    options = [_phrase(words[1:]), _phrase(words[:-1])]
    for i in range(1, len(words) - 1):
        options.append(f"NEAR({_phrase(words[:i])} {_phrase(words[i + 1:])}, 2)")
    return "body: (" + " OR ".join(options) + ")"


def _visible(uid: int):
    return union(
        select(Like.deezer_id).where(Like.user_id == uid),
        select(Play.deezer_id).where(Play.user_id == uid),
        select(PlaylistTrack.deezer_id).join(Playlist).where(Playlist.user_id == uid),
    )


def _candidates(db: Session, uid: int, words: list[str], approximate: bool):
    if db.get_bind().dialect.name == "sqlite":
        # Scope before ranking and limiting: even a perfect match in someone
        # else's history cannot crowd out a match the listener may see.
        # A second sort key disables FTS5's rank iterator. Keep the LIMIT on
        # that iterator so a common word can stop after 60 authorized rows.
        matches = text("""SELECT l.deezer_id, l.lines_json, l.synced
            FROM lr_lyrics_v1 AS f JOIN stored_lyrics l ON l.deezer_id=f.track_id
            WHERE lr_lyrics_v1 MATCH :expression AND l.instrumental=0 AND
              (EXISTS (SELECT 1 FROM likes WHERE user_id=:uid AND deezer_id=f.track_id)
               OR EXISTS (SELECT 1 FROM plays WHERE user_id=:uid AND deezer_id=f.track_id)
               OR EXISTS (SELECT 1 FROM playlist_tracks pt JOIN playlists p ON p.id=pt.playlist_id
                          WHERE p.user_id=:uid AND pt.deezer_id=f.track_id))
            ORDER BY rank LIMIT 60""")
        return db.execute(matches, {"uid": uid, "expression": _match_expression(words, approximate)})
    return db.execute(select(StoredLyrics.deezer_id, StoredLyrics.lines_json, StoredLyrics.synced)
                      .where(StoredLyrics.deezer_id.in_(_visible(uid)), ~StoredLyrics.instrumental)
                      .order_by(StoredLyrics.deezer_id).execution_options(yield_per=40))


@dataclass(frozen=True)
class Word:
    token: str
    raw: str
    source: int
    line: int
    time: float | None


def _words(raw: str, synced: bool) -> list[Word]:
    out = []
    source = 0
    for ordinal, line in enumerate(json.loads(raw)):
        time = line.get("t")
        valid = (synced and type(time) in (float, int) and math.isfinite(time) and time >= 0)
        for word in line["text"].split():
            for token in tokens(word):
                out.append(Word(token, word, source, ordinal, float(time) if valid else None))
            source += 1
    return out


def _occurrences(values: list[str], query: list[str], approximate: bool):
    """Keep order and require the retained words to occur in the same short span."""
    for start, value in enumerate(values):
        if not approximate:
            if value == query[0] and values[start:start + len(query)] == query:
                yield list(range(start, start + len(query)))
            continue
        if value not in query[:2]:
            continue
        for missing in range(len(query)):
            prefix, suffix = query[:missing], query[missing + 1:]
            split = start + len(prefix)
            if values[start:split] != prefix:
                continue
            for gap in (1, 0, 2) if prefix and suffix else (0,):
                right = split + gap
                if values[right:right + len(suffix)] == suffix:
                    yield [*range(start, split), *range(right, right + len(suffix))]
                    break
            else:
                continue
            break


def _tracks(db: Session, uid: int, ids: list[str]) -> dict[str, Track]:
    # Metadata comes only from the same authorized sources as the text hit.
    # Resolve at most one row per track and source. A song can have thousands
    # of plays or be in several playlists, including those of other listeners.
    playlist_rows = select(func.max(PlaylistTrack.id)).join_from(PlaylistTrack, Playlist).where(
        Playlist.user_id == uid, PlaylistTrack.deezer_id.in_(ids)
    ).group_by(PlaylistTrack.deezer_id)
    play_rows = select(func.max(Play.id)).where(
        Play.user_id == uid, Play.deezer_id.in_(ids)
    ).group_by(Play.deezer_id)
    tracks = {}
    for stmt in (
        select(Like).where(Like.user_id == uid, Like.deezer_id.in_(ids)),
        select(PlaylistTrack).where(PlaylistTrack.id.in_(playlist_rows)),
        select(Play).where(Play.id.in_(play_rows)),
    ):
        for row in db.scalars(stmt):
            if row.deezer_id in tracks:
                continue
            artists = load_artists(row.artists_json, row.artist, getattr(row, "artist_id", ""))
            tracks[row.deezer_id] = Track(
                id=row.deezer_id, title=row.title, artist=row.artist,
                artist_id=artists[0].id if artists else "", artists=artists,
                album=row.album, album_id=row.album_id, cover=row.cover_url or "",
                duration_sec=row.duration_sec, isrc=getattr(row, "isrc", ""),
                loudness_gain_db=getattr(row, "loudness_gain_db", None),
            )
        if len(tracks) == len(ids):
            break
    return tracks


def search(db: Session, user_id: int, query: str, limit: int = 12) -> list[LineHit]:
    words = tokens(query)
    if not words or (len(words) == 1 and len(words[0]) < 4):
        return []
    if len(words) > 24:
        raise ValueError("A lyric search accepts at most 24 words")
    hits = {}
    for approximate in (False, True):
        if approximate and (hits or len(words) < 5):
            break
        for track_id, raw, synced in _candidates(db, user_id, words, approximate):
            body = _words(raw, synced)
            positions = list(_occurrences([w.token for w in body], words, approximate))
            if not positions:
                continue
            first = positions[0]
            # Keep context on the lines that actually matched. Do not append
            # stray words from the preceding or following line.
            start, stop = first[0], first[-1] + 1
            while start > max(0, first[0] - 2) and body[start - 1].line == body[first[0]].line:
                start -= 1
            while stop < min(len(body), first[-1] + 4) and body[stop].line == body[first[-1]].line:
                stop += 1
            # Several indexed tokens can refer to one printed word (e.g. "U-Bahn").
            shown = {w.source: w.raw for w in body[start:stop]}
            marked = {body[i].source for i in first}
            highlights = [i for i, source in enumerate(shown) if source in marked]
            times = sorted({body[p[0]].time for p in positions if body[p[0]].time is not None})
            hits[track_id] = (" ".join(shown.values()), highlights, approximate, times)
            if len(hits) >= limit:
                break
    if not hits:
        return []
    metadata = _tracks(db, user_id, list(hits))
    result = []
    for tid, (excerpt, highlights, approximate, times) in hits.items():
        track = metadata.get(tid)
        if track is None:
            continue  # Permission can disappear between the two SELECTs.
        result.append(LineHit(track=track, excerpt=excerpt, highlights=highlights,
                              approximate=approximate,
                              times=[t for t in times if not track.duration_sec or t < track.duration_sec]))
    return result
