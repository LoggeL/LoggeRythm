"""One persistent singing rotation per Karaoke Jam. No personal queue mutations."""
from collections import defaultdict, deque

from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..db.models import PartySession
from ..party_auth import PartyActor
from ..schemas.party import KaraokeCommand, KaraokeSong, KaraokeTurn, PartyKaraoke
from .karaoke import service as karaoke


class Rotation(BaseModel):
    songs: list[KaraokeSong]
    current: KaraokeTurn | None = None
    pending: list[KaraokeTurn] = Field(default_factory=list)
    # Oldest turn first. Only the last turn per singer matters.
    served: list[str] = Field(default_factory=list)
    serial: int = 0
    revision: int = 0

    def snapshot(self) -> PartyKaraoke:
        # First wish determines order among newcomers, then longest-waiting
        # singers. Keep FIFO within each singer even after cancellations.
        by_singer: dict[str, deque[KaraokeTurn]] = defaultdict(deque)
        for turn in self.pending:
            by_singer[turn.singer_key].append(turn)
        history = set(self.served)
        order = deque([key for key in by_singer if key not in history]
                      + [key for key in self.served if key in by_singer])
        queue = []
        while order:
            key = order.popleft()
            queue.append(by_singer[key].popleft())
            if by_singer[key]:
                order.append(key)
        return PartyKaraoke(revision=self.revision, songs=self.songs, current=self.current, queue=queue)


def create(db: Session, ids: list[str]) -> str:
    if len(set(ids)) != len(ids):
        raise HTTPException(422, "Jeden Song nur einmal freigeben.")
    library = {entry.track.id: entry.track for entry in karaoke.list_library(db=db).tracks}
    missing = [tid for tid in ids if tid not in library]
    if missing:
        raise HTTPException(409, f"Nicht mehr singbereit: {', '.join(missing)}")
    return Rotation(songs=[
        KaraokeSong(track_id=tid, title=library[tid].title, artist=library[tid].artist)
        for tid in ids
    ]).model_dump_json()


def snapshot(session: PartySession) -> PartyKaraoke | None:
    if session.karaoke_json is None:
        return None
    return Rotation.model_validate_json(session.karaoke_json).snapshot()


def depart(session: PartySession, key: str) -> None:
    if session.karaoke_json is None:
        return
    room = Rotation.model_validate_json(session.karaoke_json)
    room.pending = [t for t in room.pending if t.singer_key != key]
    room.served = [s for s in room.served if s != key]
    if room.current and room.current.singer_key == key:
        room.current = None
    room.revision += 1
    session.karaoke_json = room.model_dump_json()


def _ready(song: KaraokeSong) -> None:
    try:
        if karaoke.get_status(song.track_id).status != "ready":
            raise HTTPException(409, f"{song.title} ist nicht mehr singbereit.")
    except karaoke.KaraokeCorruptCacheError as exc:
        raise HTTPException(409, f"Die Karaoke-Dateien zu {song.title} sind beschädigt.") from exc


def apply(session: PartySession, actor: PartyActor, command: KaraokeCommand) -> bool:
    """Apply one member action under the Jam's write lock. Duplicate wishes have no effect."""
    if session.karaoke_json is None:
        raise HTTPException(409, "Diese Jam ist keine Karaoke-Runde.")
    room = Rotation.model_validate_json(session.karaoke_json)
    host = actor.user is not None and actor.user.id == session.host_id
    target = command.target
    if command.action == "request":
        song = next((s for s in room.songs if s.track_id == target), None)
        if song is None:
            raise HTTPException(403, "Dieser Song ist in der Runde nicht freigegeben.")
        own = [t for t in room.pending if t.singer_key == actor.key]
        if room.current and room.current.singer_key == actor.key:
            own.append(room.current)
        if any(t.song.track_id == target for t in own):
            return False
        if len(own) >= 10 or len(room.pending) >= 200:
            raise HTTPException(409, "Die Wunschliste ist voll. Warte, bis ein Platz frei wird.")
        _ready(song)
        room.serial += 1
        room.pending.append(KaraokeTurn(id=str(room.serial), singer_key=actor.key,
                                        singer=actor.display_name, song=song))
    elif command.action == "remove":
        turn = next((t for t in room.pending if t.id == target), None)
        if turn is None:
            raise HTTPException(409, "Der Wunsch ist nicht mehr auf der Liste.")
        if not host and turn.singer_key != actor.key:
            raise HTTPException(403, "Nur eigene Wünsche können zurückgezogen werden.")
        room.pending.remove(turn)
    elif not host:
        raise HTTPException(403, "Nur der Host steuert die Bühne.")
    elif command.action == "start":
        if room.current is not None and room.current.id == target:
            return False
        queue = room.snapshot().queue
        if room.current or not queue or queue[0].id != target:
            raise HTTPException(409, "Die Reihenfolge hat sich geändert. Prüfe den nächsten Auftritt.")
        turn = queue[0]
        _ready(turn.song)
        room.pending.remove(turn)
        room.current = turn
        room.served = [s for s in room.served if s != turn.singer_key] + [turn.singer_key]
    elif command.action == "finish":
        if not room.current or room.current.id != target:
            raise HTTPException(409, "Dieser Auftritt ist nicht mehr aktiv.")
        room.current = None
    room.revision += 1
    session.karaoke_json = room.model_dump_json()
    return True
