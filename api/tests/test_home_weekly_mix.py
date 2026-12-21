"""„Dein Mix der Woche" is one selection per listener and ISO week.

The shelf is cached for an hour only, and the client's "Mixe offline halten"
sync keeps whatever 30 tracks it holds. An unseeded shuffle reshuffled the
pool on every rebuild, so the kept downloads were swapped about every hour.
"""
from __future__ import annotations

import unittest
from datetime import date
from types import SimpleNamespace
from unittest.mock import patch

from sqlalchemy.orm import Session

from app.routers import home


def _pool(ids: range | list[int]) -> list[dict]:
    return [{"id": str(i), "title": f"Song {i}", "artist": f"Artist {i}"} for i in ids]


class WeeklyMixDrawTests(unittest.TestCase):
    def build(self, pool: list[dict], *, user_id: int = 7, today: date = date(2026, 12, 2)) -> list[str]:
        user = SimpleNamespace(id=user_id)

        class FrozenDate(date):
            @classmethod
            def today(cls) -> date:  # type: ignore[override]
                return today

        with (
            patch.object(home, "date", FrozenDate),
            patch.object(home, "_user_seed_tracks", return_value=["1", "2", "3"]),
            patch.object(home.deezer_discovery, "track_mix_pool", return_value=pool),
            patch.object(home, "_dedupe", side_effect=lambda tracks: list(tracks)),
        ):
            shelves = home._build_mixes(user, db=Session(), key="weekly", hidden_artist_ids=frozenset())
        self.assertEqual([shelf.key for shelf in shelves], ["weekly"])
        return [track.id for track in shelves[0].tracks]

    def test_rebuilds_in_the_same_week_keep_the_same_thirty_tracks(self) -> None:
        pool = _pool(range(100, 180))
        first = self.build(pool)
        self.assertEqual(len(first), 30)
        # Deezer interleaves the mixes in another order on the next build.
        again = self.build(list(reversed(pool)), today=date(2026, 12, 6))
        self.assertEqual(again, first)

    def test_a_new_week_or_another_listener_draws_another_selection(self) -> None:
        pool = _pool(range(100, 180))
        this_week = self.build(pool)
        self.assertNotEqual(self.build(pool, today=date(2026, 12, 7)), this_week)
        self.assertNotEqual(self.build(pool, user_id=8), this_week)

    def test_a_slightly_changed_pool_keeps_the_rest_of_the_draw(self) -> None:
        pool = _pool(range(100, 180))
        first = self.build(pool)
        dropped = first[0]
        changed = [track for track in pool if track["id"] != dropped] + _pool([999])
        second = self.build(changed)
        self.assertEqual(len(set(first) - set(second)), 1)

    def test_seed_names_the_iso_week_and_listener(self) -> None:
        user = SimpleNamespace(id=7)
        # 2026-12-28 lies in ISO week 53 of 2026; 2027-01-04 starts week 1 of 2027.
        self.assertEqual(home._weekly_draw_seed(user, date(2026, 12, 28)), "home-mix:weekly:2026-W53:user:7")
        self.assertEqual(home._weekly_draw_seed(user, date(2027, 1, 4)), "home-mix:weekly:2027-W01:user:7")
        with self.assertRaisesRegex(RuntimeError, "persisted user"):
            home._weekly_draw_seed(SimpleNamespace(id=None), date(2026, 12, 2))

    def test_a_pool_track_without_id_fails_loudly(self) -> None:
        with self.assertRaisesRegex(ValueError, "without an id"):
            home._weekly_draw([{"id": "1"}, {"title": "no id"}], "seed")


if __name__ == "__main__":
    unittest.main()
