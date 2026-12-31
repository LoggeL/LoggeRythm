"""One accepted weekly draw per account. The provider pool can change between requests."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta
from uuid import uuid4

from fastapi import HTTPException
from pydantic import TypeAdapter
from sqlalchemy import select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from ..db.models import User, WeeklySelection
from ..db.session import begin_sqlite_write
from ..schemas.track import Track

_tracks = TypeAdapter(list[Track])


def _superseded() -> HTTPException:
    return HTTPException(409, "Der Wochenmix hat sich geändert. Bitte neu laden.")


@dataclass(frozen=True)
class WeeklyDraw:
    engine: Engine
    uid: int
    ticket: str
    tracks: list[Track] | None

    @classmethod
    def open(cls, engine: Engine, uid: int, created_at: datetime, today: date) -> WeeklyDraw:
        """Reserve the draw before reading the seeds. Never hold a lock over provider I/O."""
        monday = (today - timedelta(days=today.weekday())).isoformat()
        with Session(engine) as db:
            begin_sqlite_write(db)
            owner = select(User.id).where(User.id == uid, User.created_at == created_at)
            if db.scalar(owner.with_for_update()) is None:
                raise _superseded()
            row = db.get(WeeklySelection, uid, with_for_update=True)
            if row and row.monday > monday:
                raise _superseded()
            if row is None:
                row = WeeklySelection(user_id=uid, monday=monday, ticket=uuid4().hex)
                db.add(row)
            elif row.monday != monday:
                row.monday = monday
                row.ticket = uuid4().hex
                row.tracks_json = None
            tracks = _tracks.validate_json(row.tracks_json) if row.tracks_json else None
            draw = cls(engine, uid, row.ticket, tracks)
            db.commit()
            return draw

    def publish(self, tracks: list[Track]) -> list[Track]:
        """First successful non-empty draw wins, even across simultaneous requests."""
        if not tracks:
            raise ValueError("Cannot publish an empty weekly mix")
        with Session(self.engine) as db:
            begin_sqlite_write(db)
            row = db.get(WeeklySelection, self.uid, with_for_update=True)
            if row is None or row.ticket != self.ticket:
                # A history deletion or new week also invalidates requests already in flight.
                raise _superseded()
            if row.tracks_json is not None:
                return _tracks.validate_json(row.tracks_json)
            row.tracks_json = _tracks.dump_json(tracks).decode()
            db.commit()
            return tracks
