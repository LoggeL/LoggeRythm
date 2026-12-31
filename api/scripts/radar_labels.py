"""Disambiguate a shared artist page for one listener's release radar.

Run in api/ with `python -m scripts.radar_labels --user-id N --artist-id N
--label 'One Imprint' --label 'Second Imprint'`. Inspect the metadata, then
repeat with --apply --expect-album ID (repeat for each resulting album).
Use --clear instead of --label to restore the unrestricted source.
No playback, media preloads, subscription edits or full-radar rebuilds.
"""
from __future__ import annotations

import argparse
import json
from datetime import date, datetime, timezone

from sqlalchemy import delete
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from app.db.accounts import lock_account
from app.db.models import RadarArtistLabel, RadarSource, User
from app.db.session import engine
from app.identifiers import is_deezer_id
from app.routers import home
from app.schemas.track import Track
from app.services import radar_rotation as rotation
from app.services.deezer_client import record_label_key


def correct(bind: Engine, uid: int, aid: str, labels: list[str], *,
            apply: bool = False, expect: frozenset[str] = frozenset()) -> dict:
    if uid < 1 or not is_deezer_id(aid):
        raise ValueError("Expected a positive user ID and a numeric artist ID")
    selected = frozenset(record_label_key(v) for v in labels)
    if any(not label or len(label) > 255 for label in selected):
        raise ValueError("Every record label must be between 1 and 255 characters")
    if not selected and expect:
        raise ValueError("Clearing a filter does not select a replacement album")

    with Session(bind) as db:
        user = db.get(User, uid)
        if user is None:
            raise ValueError("Unknown radar owner")
        previous = rotation.artist_labels(db, uid).get(aid, frozenset())
        excluded = rotation.excluded_albums(db, uid).get(aid, frozenset())
        db.expunge(user)

    # Keep network calls outside the account lock. The preview and the applied
    # selection use the same release window and catalog code as the real shelf.
    started = datetime.now(timezone.utc).replace(tzinfo=None)
    cutoff = (date.today() - rotation.RELEASE_WINDOW).isoformat()
    tracks = (home._artist_new_tracks(aid, cutoff, refresh=True, labels=selected, excluded_albums=excluded)
              if selected else [])
    checked = [Track.model_validate(t) for t in tracks]
    albums = {str(t.album_id) for t in checked}
    if selected and (not albums or not all(is_deezer_id(a) for a in albums)
                     or not all(is_deezer_id(t.id) for t in checked)):
        raise ValueError("No verifiable recent release for these labels")
    report = {
        "artist_id": aid, "previous": sorted(previous), "labels": sorted(selected),
        "tracks": [{"album_id": str(t.album_id), "album": t.album, "id": t.id,
                    "title": t.title, "artist": t.artist} for t in checked],
        "applied": apply,
    }
    if not apply:
        return report
    if albums != expect:
        raise ValueError(f"Expected albums {sorted(expect)}, found {sorted(albums)}. Review the preview.")

    with Session(bind) as db, db.begin():
        if lock_account(db, user) is None:
            raise rotation.SourcesChanged("Radar owner changed during correction")
        if rotation.artist_labels(db, uid).get(aid, frozenset()) != previous:
            raise rotation.SourcesChanged("Radar labels changed during correction")
        if rotation.excluded_albums(db, uid).get(aid, frozenset()) != excluded:
            raise rotation.SourcesChanged("Radar album exclusions changed during correction")
        if selected and aid not in db.scalars(rotation.eligible_artists(uid, started)):
            raise rotation.SourcesChanged("This listener no longer watches the artist")
        db.execute(delete(RadarArtistLabel).where(
            RadarArtistLabel.user_id == uid, RadarArtistLabel.artist_id == aid,
        ))
        db.add_all(RadarArtistLabel(user_id=uid, artist_id=aid, label=label) for label in selected)
        # Replacing just this source and its labels atomically preserves
        # everyone else's answers and the rotation order of unrelated sources.
        db.execute(delete(RadarSource).where(
            RadarSource.user_id == uid, RadarSource.artist_id == aid,
        ))
        if selected:
            db.add(RadarSource(user_id=uid, artist_id=aid, checked_at=started,
                               tracks_json=json.dumps(tracks, ensure_ascii=False, allow_nan=False)))
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--user-id", type=int, required=True)
    parser.add_argument("--artist-id", required=True)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--label", action="append", default=[])
    group.add_argument("--clear", action="store_true")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--expect-album", action="append", default=[])
    args = parser.parse_args()
    print(json.dumps(correct(engine, args.user_id, args.artist_id, args.label, apply=args.apply,
                             expect=frozenset(args.expect_album)), ensure_ascii=False))


if __name__ == "__main__":
    main()
