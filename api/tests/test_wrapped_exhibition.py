"""Tests for „Hörjahr – Die Ausstellung“ (GET /api/me/stats/wrapped/exhibition).

Network is fully mocked: cover fetches return Pillow-generated PNGs and the
Deezer helpers are patched. No audio is ever played.
"""
from __future__ import annotations

import json
import os
import time
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, delete, func, insert, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import create_token
from app.config import SESSION_COOKIE
from app.db.models import (
    AlbumMeta,
    ArtistMeta,
    CoverSwatch,
    FollowedArtist,
    Play,
    StoredTrack,
    User,
    WrappedSnapshot,
)
from app.db.session import Base, get_db
from app.main import app
from app.openapi_contract import build_schema
from app.schemas.wrapped_exhibition import EXHIBIT_ORDER, EXHIBITION_REVISION, WrappedExhibition
from app.services import wrapped_exhibition as svc
from app.services.deezer_client import DeezerClientError
from app.services.wrapped import ARTWORK_CACHE
from app.services.wrapped_layout import force_layout, inside_out_order, stream_baselines
from app.services.wrapped_palette import (
    PIGMENT_LEXICON,
    build_cover_palette,
    plain_base_name,
    plain_color_names,
    contrast_ratio,
    hex_to_oklab,
    oklab_to_oklch,
    largest_remainder_pct,
    srgb_to_oklab,
)

import numpy as np

from wrapped_exhibition_data import (
    BREAKOUT_INDEX,
    GUEST_NAME,
    catalog,
    cover_png,
    portrait_url,
    seed_year,
    solid_png,
)

NOW = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)
TZ = "Europe/Berlin"
FIXTURE_PATH = Path(__file__).parent / "fixtures" / "wrapped_exhibition_example.json"
SPARSE_FIXTURE_PATH = Path(__file__).parent / "fixtures" / "wrapped_exhibition_sparse.json"
REPO_ROOT = Path(__file__).resolve().parents[2]
# Client copies of the API fixtures: their decoders run against these, so they must stay byte-identical.
CLIENT_FIXTURE_COPIES = {
    FIXTURE_PATH: [
        REPO_ROOT / "web" / "tests" / "fixtures" / "wrapped-exhibition-api.json",
        REPO_ROOT / "mobile" / "src" / "test" / "fixtures" / "wrappedExhibitionApi.json",
        REPO_ROOT / "mobile" / "modules" / "loggerythm-player" / "android" / "src" / "test" / "resources" / "wrappedExhibitionApi.json",
    ],
    SPARSE_FIXTURE_PATH: [
        REPO_ROOT / "web" / "tests" / "fixtures" / "wrapped-exhibition-api-sparse.json",
        REPO_ROOT / "mobile" / "src" / "test" / "fixtures" / "wrappedExhibitionApiSparse.json",
        REPO_ROOT / "mobile" / "modules" / "loggerythm-player" / "android" / "src" / "test" / "resources" / "wrappedExhibitionApiSparse.json",
    ],
}


def _album_meta(album_id: str) -> dict:
    return {"nb_tracks": 6, "release_date": f"{1990 + int(album_id) % 30}-03-01", "genres": ["Pop"]}


class _Base(unittest.TestCase):
    """In-memory SQLite, one approved user, mocked network."""

    def setUp(self) -> None:
        self.engine = create_engine(
            "sqlite+pysqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
            future=True,
        )
        Base.metadata.create_all(self.engine)
        self.SessionLocal = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)
        self.db = self.SessionLocal()
        self.user = User(
            email="hoerjahr@example.test",
            password_hash="x",
            display_name="Lena Ö.",
            avatar_url="/api/users/1/avatar?v=1",
            is_approved=True,
        )
        self.db.add(self.user)
        self.db.commit()
        self.cover_mock = patch("app.services.wrapped_enrichment.fetch_cover_bytes", side_effect=cover_png)
        self.picture_mock = patch("app.services.deezer_client.artist_picture_xl", side_effect=portrait_url)
        self.album_mock = patch("app.services.deezer_client.album_meta_basic", side_effect=_album_meta)
        self.cover_fetch = self.cover_mock.start()
        self.picture_fetch = self.picture_mock.start()
        self.album_fetch = self.album_mock.start()
        self.addCleanup(patch.stopall)

    def tearDown(self) -> None:
        self.db.close()
        self.engine.dispose()

    def add_play(
        self,
        at_utc: datetime,
        *,
        deezer_id: str = "1",
        title: str = "Song",
        artist: str = "Artist",
        artist_id: str = "10",
        artists_json: str = "[]",
        album: str = "Album",
        album_id: str = "100",
        cover: str | None = "https://e-cdns-images.dzcdn.net/images/cover/aa/500x500-0.jpg",
        duration: int = 200,
    ) -> None:
        self.db.add(
            Play(
                user_id=self.user.id,
                deezer_id=deezer_id,
                title=title,
                artist=artist,
                artist_id=artist_id,
                artists_json=artists_json,
                album=album,
                album_id=album_id,
                cover_url=cover,
                duration_sec=duration,
                played_at=at_utc.astimezone(timezone.utc).replace(tzinfo=None),
            )
        )

    def build(self, year: int = 2026, tz: str = TZ, now: datetime = NOW) -> WrappedExhibition:
        return svc.build_wrapped_exhibition(self.db, self.user, year, tz, now=now)

    def state(self, ex: WrappedExhibition, eid: str):
        return next(s for s in ex.exhibits if s.id == eid)


class FullYearTests(_Base):
    """A realistic, seeded listening year (~2 700 plays)."""

    def setUp(self) -> None:
        super().setUp()
        self.rows = seed_year(self.db, self.user.id)
        self.ex = self.build()

    def test_every_exhibit_is_available_in_order_and_refs_are_valid(self) -> None:
        ex = self.ex
        self.assertEqual([(s.id, s.number, s.hall) for s in ex.exhibits], list(EXHIBIT_ORDER))
        for state in ex.exhibits:
            with self.subTest(exhibit=state.id):
                self.assertTrue(state.available, state.detail_de)
                self.assertIsNotNone(getattr(ex, state.id))
        # Round trip through the strict schema (all invariants re-checked).
        WrappedExhibition.model_validate_json(ex.model_dump_json())
        self.assertEqual(ex.edition, "vorpremiere")
        self.assertEqual(ex.cutoff_local, "2026-12-02T13:00:00+01:00")
        self.assertEqual(len(ex.calendar), 336)  # 1 Jan … 2 Dec
        self.assertEqual(ex.totals.days_in_year, 365)
        self.assertEqual(ex.totals.jan1_weekday, 3)  # 1 Jan 2026 is a Thursday

    def test_year_bounds_exclude_prior_year_and_new_artists_are_first_ever(self) -> None:
        ex = self.ex
        in_year = [r for r in self.rows if r["played_at"] >= datetime(2025, 12, 31, 23, 0)]
        self.assertEqual(ex.totals.play_count, len(in_year))
        self.assertEqual(ex.totals.listening_sec, sum(r["duration_sec"] for r in in_year))
        new_names = {ex.artists[n.artist].name for n in ex.sternbild.nodes if n.is_new}
        self.assertIn(catalog()[BREAKOUT_INDEX]["name"], new_names)
        self.assertEqual(ex.totals.new_artists, 5)  # breakout + the four never heard in 2025
        self.assertEqual(sum(ex.sternbild.new_per_month), 5)
        self.assertEqual(sum(m.new_artists for m in ex.months), 5)

    def test_shared_blocks_are_consistent(self) -> None:
        ex = self.ex
        self.assertEqual(sum(c.plays for c in ex.calendar), ex.totals.play_count)
        self.assertEqual(sum(c.sec for c in ex.calendar), ex.totals.listening_sec)
        self.assertEqual(sum(m.plays for m in ex.months), ex.totals.play_count)
        self.assertEqual(ex.totals.active_days, sum(1 for c in ex.calendar if c.plays))
        self.assertEqual([m.elapsed for m in ex.months], [True] * 12)
        self.assertEqual(sum(sum(row) for row in ex.jahresuhr.matrix), ex.totals.listening_sec)
        self.assertEqual(sum(p.share_pct for p in ex.palette.pigments), 100)
        self.assertEqual([p.role for p in ex.palette.pigments], ["leit", "gegen", "akzent", "tiefe", "licht"])
        for track in ex.tracks:
            self.assertEqual(track.deezer_ids[0], track.deezer_id)

    def test_streaks_gap_and_current(self) -> None:
        streaks = self.ex.streaks
        gap = streaks.longest_gap
        self.assertEqual((gap.start, gap.end, gap.days), ("2026-04-08", "2026-04-19", 12))
        self.assertEqual(gap.comeback.date, "2026-04-20")
        self.assertEqual(gap.comeback.day_index, (date(2026, 4, 20) - date(2026, 1, 1)).days)
        self.assertIsNotNone(streaks.longest)
        self.assertIsNotNone(streaks.current)  # plays until 1 Dec, today is 2 Dec
        self.assertEqual(streaks.current.end, "2026-12-01")

    def test_remaster_merges_into_one_recording(self) -> None:
        merged = [t for t in self.ex.tracks if len(t.deezer_ids) > 1]
        self.assertTrue(merged)
        self.assertNotIn("remaster", merged[0].key)

    def test_collaborator_breakout_and_constellations(self) -> None:
        s = self.ex.sternbild
        self.assertEqual(s.collaborator.name, GUEST_NAME)
        self.assertGreaterEqual(s.collaborator.plays, 5)
        self.assertIsNotNone(s.breakout)
        self.assertEqual(self.ex.artists[s.breakout.artist].name, catalog()[BREAKOUT_INDEX]["name"])
        self.assertGreaterEqual(s.breakout.days_to_top10, 0)
        for node in s.nodes:
            self.assertTrue(0.08 <= node.x <= 0.92 and 0.08 <= node.y <= 0.92)

    def test_salon_plattenregal_relief_and_portrait(self) -> None:
        ex = self.ex
        salon = ex.salon
        self.assertEqual(salon.artists[0].frame, "gold")
        followed = next(p for p in salon.artists if ex.artists[p.artist].name == catalog()[2]["name"])
        self.assertEqual(followed.picture, "https://cdn.example/followed-portrait.jpg")
        nameless = [p for p in salon.artists if ex.artists[p.artist].artist_id == ""]
        for p in nameless:
            self.assertIsNone(p.picture)
            self.assertEqual(p.picture_error, "Keine Deezer-Künstler-ID")
        saved = next(a for a in ex.plattenregal.albums if a.album_id == catalog()[0]["albums"][0][0].album_id)
        self.assertEqual(saved.track_count_source, "saved")
        self.assertEqual(saved.release_year, 1987)
        self.assertIsNotNone(ex.plattenregal.durchgehoert)
        self.assertIsNotNone(ex.plattenregal.era)
        relief = ex.relief
        self.assertGreaterEqual(relief.coverage_pct, 25)
        self.assertEqual(ex.tempo_clock.source, "measured")
        self.assertEqual(ex.tempo_clock.bpm, relief.median_bpm)
        self.assertGreaterEqual(relief.counts[relief.peak.month - 1][relief.peak.hour], 3)

    def test_die_fuenf_and_ohrwurm(self) -> None:
        ex = self.ex
        fuenf = ex.die_fuenf
        self.assertIn(1, fuenf.guess_ranks)
        self.assertIn(2, fuenf.guess_ranks)
        self.assertEqual(len(set(fuenf.guess_ranks)), 3)
        ohr = ex.ohrwurm
        self.assertEqual(ohr.track, fuenf.entries[0].track)
        self.assertEqual(sum(ohr.daily[1::2]), ohr.plays)
        self.assertEqual(ohr.loops, ex.totals.listening_sec // ex.tracks[ohr.track].duration_sec)
        # First ever comes from the prior year when the earworm was heard then.
        self.assertLessEqual(ohr.first_ever_local, ohr.first_in_year_local)
        self.assertEqual(ex.die_fuenf, self.build().die_fuenf)

    def test_selbstportraet_axes_and_traits(self) -> None:
        sp = self.ex.selbstportraet
        self.assertEqual([a.axis for a in sp.axes], ["nacht", "treue", "entdeckung", "vielfalt", "tempo", "wochenende"])
        self.assertNotEqual(sp.archetype.id, sp.neighbour.id)
        self.assertLessEqual(sp.archetype.distance, sp.neighbour.distance)
        values = {a.axis: a.value for a in sp.axes}
        expected = sorted(values, key=lambda a: (-abs(values[a] - 50), list(values).index(a)))[:3]
        self.assertEqual([t.axis for t in sp.traits], expected)

    def test_fluss_baseline_matches_the_formula(self) -> None:
        f = self.ex.fluss
        k = len(f.layers)
        for layer in f.layers:
            self.assertEqual(len(layer.values), 12)
            self.assertEqual(len(layer.y0), 12)
        for m in range(12):
            g0 = -sum((k - i) * f.layers[i].values[m] for i in range(k)) / (k + 1)
            self.assertAlmostEqual(f.layers[0].y0[m], g0, places=3)
            for i in range(1, k):
                self.assertAlmostEqual(
                    f.layers[i].y0[m], f.layers[i - 1].y0[m] + f.layers[i - 1].values[m], places=3
                )
        self.assertAlmostEqual(f.y_min, min(min(layer.y0) for layer in f.layers), places=3)

    def test_build_is_deterministic(self) -> None:
        again = self.build()
        self.assertEqual(again.snapshot_id, self.ex.snapshot_id)
        self.assertEqual(again.sternbild.nodes, self.ex.sternbild.nodes)
        self.assertEqual([p.hex for p in again.palette.pigments], [p.hex for p in self.ex.palette.pigments])


class TimeZoneTests(_Base):
    def _filler(self) -> None:
        for i in range(30):
            self.add_play(datetime(2026, 6, 1, 12, tzinfo=timezone.utc) + timedelta(hours=i), deezer_id=f"f{i}", title=f"F{i}")

    def test_local_day_and_new_year_boundary(self) -> None:
        self.add_play(datetime(2026, 3, 14, 23, 30, tzinfo=timezone.utc), deezer_id="m")
        self.add_play(datetime(2025, 12, 31, 23, 30, tzinfo=timezone.utc), deezer_id="ny", title="Neujahr")
        self.add_play(datetime(2025, 12, 31, 22, 30, tzinfo=timezone.utc), deezer_id="old", title="Silvester")
        self.db.commit()
        ex = self.build()
        self.assertEqual(ex.totals.play_count, 2)
        self.assertEqual(ex.erster_ton.first.at_local, "2026-01-01T00:30:00+01:00")
        self.assertEqual(ex.tracks[ex.erster_ton.first.track].title, "Neujahr")
        march_15 = (date(2026, 3, 15) - date(2026, 1, 1)).days
        self.assertEqual(ex.calendar[march_15].plays, 1)
        self.assertEqual(ex.calendar[march_15 - 1].plays, 0)
        utc = self.build(tz="UTC")
        self.assertEqual(utc.totals.play_count, 1)

    def test_dst_switch_days_map_to_local_hours(self) -> None:
        self._filler()
        self.add_play(datetime(2026, 3, 29, 0, 30, tzinfo=timezone.utc), deezer_id="d1")  # 01:30 CET
        self.add_play(datetime(2026, 3, 29, 1, 30, tzinfo=timezone.utc), deezer_id="d2")  # 03:30 CEST
        self.add_play(datetime(2026, 10, 25, 0, 30, tzinfo=timezone.utc), deezer_id="d3")  # 02:30 CEST
        self.add_play(datetime(2026, 10, 25, 1, 30, tzinfo=timezone.utc), deezer_id="d4")  # 02:30 CET
        self.db.commit()
        ex = self.build()
        m = ex.jahresuhr.matrix
        self.assertEqual(m[2][1], 200)
        self.assertEqual(m[2][3], 200)
        self.assertEqual(m[2][2], 0)
        self.assertEqual(m[9][2], 400)
        points = ex.vernissage.points
        triples = {(points[i], points[i + 1]) for i in range(0, len(points), 4)}
        self.assertIn(((date(2026, 3, 29) - date(2026, 1, 1)).days, 90), triples)
        self.assertIn(((date(2026, 3, 29) - date(2026, 1, 1)).days, 210), triples)

    def test_jahresausgabe_for_a_finished_year(self) -> None:
        self.add_play(datetime(2025, 5, 1, 12, tzinfo=timezone.utc))
        self.db.commit()
        ex = self.build(year=2025)
        self.assertEqual(ex.edition, "jahresausgabe")
        self.assertEqual(len(ex.calendar), 365)
        self.assertIsNone(ex.streaks.current)


class ValidationTests(_Base):
    def test_invalid_tz_future_year_and_empty_year(self) -> None:
        with self.assertRaises(HTTPException) as ctx:
            self.build(tz="Mars/Olympus_Mons")
        self.assertEqual(ctx.exception.status_code, 422)
        self.assertEqual(ctx.exception.detail, "Unbekannte Zeitzone: Mars/Olympus_Mons")
        with self.assertRaises(HTTPException) as ctx:
            self.build(year=2027)
        self.assertEqual(ctx.exception.status_code, 422)
        self.assertEqual(ctx.exception.detail, "Jahr 2027 liegt außerhalb des gültigen Bereichs.")
        with self.assertRaises(HTTPException) as ctx:
            self.build(year=1999)
        self.assertEqual(ctx.exception.status_code, 422)
        with self.assertRaises(HTTPException) as ctx:
            self.build(year=2026)
        self.assertEqual(ctx.exception.status_code, 409)
        self.assertEqual(ctx.exception.detail, "Für 2026 gibt es noch keine Wiedergaben.")

    def test_new_year_in_kiribati_is_already_valid(self) -> None:
        self.add_play(datetime(2026, 12, 31, 11, 30, tzinfo=timezone.utc))
        self.db.commit()
        now = datetime(2026, 12, 31, 11, 45, tzinfo=timezone.utc)  # 2027-01-01 01:45 in Kiritimati
        ex = svc.build_wrapped_exhibition(self.db, self.user, 2027, "Pacific/Kiritimati", now=now)
        self.assertEqual(ex.totals.play_count, 1)
        with self.assertRaises(HTTPException):
            svc.build_wrapped_exhibition(self.db, self.user, 2027, "Europe/Berlin", now=now)


class IdentityAndSessionTests(_Base):
    def test_recording_key_merges_remasters_only(self) -> None:
        a = svc.recording_key("Song (Remastered 2011)", "7", "X")
        b = svc.recording_key("Song - 2011 Remaster", "7", "X")
        c = svc.recording_key("Song", "7", "X")
        d = svc.recording_key("Song (Live)", "7", "X")
        e = svc.recording_key("Song [feat. Y]", "7", "X")
        self.assertEqual(a, b)
        self.assertEqual(a, c)
        self.assertEqual(c, e)
        self.assertNotEqual(c, d)
        self.assertEqual(svc.recording_key("ÄRGER  im Paradies", "", "Die  Ärzte"), "name:die ärzte|ärger im paradies")

    def test_remasters_merge_in_the_payload(self) -> None:
        base = datetime(2026, 2, 1, 12, tzinfo=timezone.utc)
        self.add_play(base, deezer_id="1", title="Song (Remastered 2011)", artist_id="7")
        self.add_play(base + timedelta(hours=1), deezer_id="2", title="Song - 2011 Remaster", artist_id="7")
        self.add_play(base + timedelta(hours=2), deezer_id="2", title="Song - 2011 Remaster", artist_id="7")
        self.db.commit()
        ex = self.build()
        self.assertEqual(ex.totals.unique_recordings, 1)
        self.assertEqual(ex.tracks[0].deezer_ids, ["2", "1"])
        self.assertEqual(ex.tracks[0].title, "Song - 2011 Remaster")

    def test_same_name_different_ids_are_two_artists_and_features_count(self) -> None:
        base = datetime(2026, 2, 1, 12, tzinfo=timezone.utc)
        feat = json.dumps([{"id": "7", "name": "Nova"}, {"id": "99", "name": "Gast"}])
        for i in range(6):
            self.add_play(base + timedelta(hours=i), deezer_id=f"a{i}", artist="Nova", artist_id="7", artists_json=feat)
        self.add_play(base + timedelta(days=1), deezer_id="b", artist="Nova", artist_id="8")
        self.db.commit()
        ex = self.build()
        self.assertEqual(ex.totals.unique_artists, 2)
        builder = svc._Builder(self.db, self.user, 2026, svc.resolve_zone(TZ), TZ, NOW)
        builder.load()
        builder.cutoff_date = builder.cutoff_local.date()
        builder.aggregate()
        self.assertEqual(builder.featured["99"], 6)

    def test_sessions_split_after_thirty_minutes_of_silence(self) -> None:
        base = datetime(2026, 2, 1, 12, tzinfo=timezone.utc)
        # 200 s track: next start at +200 s +29 min stays, +31 min splits.
        self.add_play(base, deezer_id="1", title="A")
        self.add_play(base + timedelta(seconds=200, minutes=29), deezer_id="2", title="B")
        self.add_play(base + timedelta(seconds=400, minutes=29 + 31), deezer_id="3", title="C")
        self.add_play(base + timedelta(seconds=600, minutes=29 + 31, ), deezer_id="4", title="D")
        self.add_play(base + timedelta(days=1), deezer_id="5", title="E")
        self.add_play(base + timedelta(days=2), deezer_id="6", title="F")
        self.db.commit()
        ex = self.build()
        self.assertEqual(ex.totals.sessions, 4)
        session = ex.bohrkern.longest_session
        self.assertEqual([ex.tracks[t].title for t in session.tracks], ["A", "B"])
        self.assertEqual(session.duration_sec, 200 + 29 * 60 + 200)
        self.assertEqual(session.track_count, 2)


class AvailabilityTests(_Base):
    def _days(self, n: int, plays_per_day: int = 1, artists: int = 1) -> None:
        base = datetime(2026, 1, 5, 12, tzinfo=timezone.utc)
        for d in range(n):
            for k in range(plays_per_day):
                a = (d * plays_per_day + k) % artists
                self.add_play(
                    base + timedelta(days=d, minutes=10 * k),
                    deezer_id=f"{a}-{k}",
                    title=f"T{a}-{k}",
                    artist=f"A{a}",
                    artist_id=str(100 + a),
                    album=f"Alb{a}",
                    album_id=str(500 + a),
                )
        self.db.commit()

    def test_sparse_user_gets_reasons_with_numbers(self) -> None:
        self._days(2)
        ex = self.build()
        self.assertTrue(self.state(ex, "vernissage").available)
        self.assertTrue(self.state(ex, "erster_ton").available)
        self.assertTrue(self.state(ex, "finissage").available)
        bohrkern = self.state(ex, "bohrkern")
        self.assertFalse(bohrkern.available)
        self.assertEqual(bohrkern.reason, "too_few_active_days")
        self.assertEqual(bohrkern.detail_de, "Erst 2 aktive Tage – dieses Bild braucht mindestens 3.")
        self.assertEqual(bohrkern.detail_en, "Only 2 active days so far – this exhibit needs at least 3.")
        self.assertIsNone(ex.bohrkern)
        self.assertEqual(self.state(ex, "jahresuhr").detail_de, "Erst 2 Wiedergaben – dieses Bild braucht mindestens 30.")
        self.assertEqual(self.state(ex, "fries").reason, "too_few_months")
        self.assertEqual(self.state(ex, "salon").detail_de, "Erst 1 Künstler – dieses Bild braucht mindestens 3.")
        self.assertEqual(self.state(ex, "ohrwurm").reason, "too_few_plays")
        self.assertEqual(self.state(ex, "relief").reason, "tempo_coverage_low")
        self.assertEqual(
            self.state(ex, "relief").detail_de, "Nur 0 % deiner Wiedergaben haben ein gemessenes Tempo (nötig: 25 %)."
        )
        self.assertEqual(ex.tempo_clock.source, "default")
        self.assertEqual(ex.tempo_clock.bpm, 60)
        for state in ex.exhibits:
            self.assertEqual(state.available, getattr(ex, state.id) is not None)

    def test_thresholds_flip_exactly(self) -> None:
        self._days(6, artists=3)
        ex = self.build()
        self.assertTrue(self.state(ex, "bohrkern").available)
        self.assertTrue(self.state(ex, "salon").available)
        webteppich = self.state(ex, "webteppich")
        self.assertFalse(webteppich.available)
        self.assertEqual(webteppich.detail_de, "Erst 6 aktive Tage – dieses Bild braucht mindestens 7.")
        self.add_play(datetime(2026, 2, 20, 12, tzinfo=timezone.utc), deezer_id="day7")
        self.db.commit()
        ex = self.build()
        self.assertTrue(self.state(ex, "webteppich").available)
        self.assertEqual(ex.webteppich.weeks, 53)
        self.assertTrue(self.state(ex, "fries").available)  # January + February

    def test_jahresuhr_needs_thirty_plays(self) -> None:
        self._days(29)
        self.assertFalse(self.state(self.build(), "jahresuhr").available)
        self.add_play(datetime(2026, 3, 1, 12, tzinfo=timezone.utc), deezer_id="x30")
        self.db.commit()
        self.assertTrue(self.state(self.build(), "jahresuhr").available)

    def test_no_covers_gives_monochrome_palette(self) -> None:
        base = datetime(2026, 1, 5, 12, tzinfo=timezone.utc)
        for i in range(5):
            self.add_play(base + timedelta(days=i), deezer_id=str(i), cover=None)
        self.db.commit()
        ex = self.build()
        self.assertEqual(ex.palette.source, "monochrome")
        self.assertEqual(
            [p.pigment_id for p in ex.palette.pigments],
            ["paynes_grau", "davygrau", "silbergrau", "elfenbeinschwarz", "bleiweiss"],
        )
        self.assertEqual([p.share_pct for p in ex.palette.pigments], [20] * 5)
        self.assertEqual(self.state(ex, "pigment").reason, "no_covers")
        self.assertEqual(ex.vernissage.grisaille_pct, 100)
        self.assertEqual(ex.diagnostics.plays_without_cover, 5)
        self.cover_fetch.assert_not_called()

    def test_relief_unavailable_at_24_percent_coverage(self) -> None:
        base = datetime(2026, 1, 5, 20, tzinfo=timezone.utc)
        for i in range(250):
            self.add_play(base + timedelta(hours=i), deezer_id=f"t{i}", title=f"T{i}")
        for i in range(60):
            self.db.add(StoredTrack(deezer_id=f"t{i}", file_path="/tmp/x", bpm=120.0))
        self.db.commit()
        ex = self.build()
        relief = self.state(ex, "relief")
        self.assertFalse(relief.available)
        self.assertEqual(relief.detail_de, "Nur 24 % deiner Wiedergaben haben ein gemessenes Tempo (nötig: 25 %).")
        self.assertEqual(relief.detail_en, "Only 24% of your plays have a measured tempo (needed: 25%).")
        self.assertEqual(ex.tempo_clock.source, "default")
        self.assertEqual(ex.tempo_clock.bpm, 60.0)
        tempo_axis = next(a for a in ex.selbstportraet.axes if a.axis == "tempo")
        self.assertIsNone(tempo_axis.value)
        self.assertEqual(tempo_axis.raw_label_de, "nicht vermessen")

    def test_validator_rejects_payload_mismatch(self) -> None:
        self._days(2)
        ex = self.build()
        data = json.loads(ex.model_dump_json())
        data["bohrkern"] = {"heaviest_day": {"date": "2026-01-05", "day_index": 4, "sec": 1, "plays": 1, "top_track": 0},
                            "longest_session": None, "equivalents": []}
        with self.assertRaisesRegex(ValidationError, "bohrkern: payload present although the exhibit is unavailable"):
            WrappedExhibition.model_validate(data)
        data = json.loads(ex.model_dump_json())
        data["erster_ton"]["first"]["track"] = 999
        with self.assertRaisesRegex(ValidationError, r"erster_ton\.first\.track: track ref 999"):
            WrappedExhibition.model_validate(data)
        data = json.loads(ex.model_dump_json())
        data["exhibits"][3]["available"] = True
        with self.assertRaisesRegex(ValidationError, "exhibits\\[3\\]"):
            WrappedExhibition.model_validate(data)


class PaletteTests(unittest.TestCase):
    FIVE = ((220, 30, 40), (30, 60, 200), (240, 220, 60), (20, 20, 25), (245, 240, 230))

    def _covers(self, weights=(50, 20, 15, 10, 5)):
        covers = []
        for rgb, w in zip(self.FIVE, weights):
            pixels = srgb_to_oklab(np.tile(np.array(rgb) / 255.0, (144, 1)))
            covers.append((float(w), np.round(pixels, 4)))
        return covers

    def test_roles_on_a_five_colour_fixture(self) -> None:
        pal = build_cover_palette(self._covers(), 1234, night_share_pct=10, peak_hour=14)
        by_role = {p.role: p for p in pal.pigments}
        self.assertEqual(by_role["leit"].share_pct, 50)  # red has the most weight
        self.assertLess(by_role["tiefe"].lab[0], 0.3)  # near-black
        self.assertGreater(by_role["licht"].lab[0], 0.9)  # near-white
        akzent, gegen = by_role["akzent"], by_role["gegen"]
        self.assertGreater(np.hypot(*akzent.lab[1:]), np.hypot(*gegen.lab[1:]))
        self.assertEqual(sum(p.share_pct for p in pal.pigments), 100)
        self.assertEqual(pal.default_wall, "tag")
        self.assertEqual(len({p.pigment_id for p in pal.pigments}), 5)

    def test_deterministic_for_a_seed(self) -> None:
        a = build_cover_palette(self._covers(), 99, night_share_pct=40, peak_hour=2)
        b = build_cover_palette(self._covers(), 99, night_share_pct=40, peak_hour=2)
        self.assertEqual([p.hex for p in a.pigments], [p.hex for p in b.pigments])
        self.assertEqual(a.default_wall, "nacht")

    def test_contrast_clamp_on_every_wall(self) -> None:
        pal = build_cover_palette(self._covers(), 5, night_share_pct=0, peak_hour=12)
        for p in pal.pigments:
            for wall in ("nacht", "tag", "pigment"):
                bg = pal.walls[wall]["bg"]
                with self.subTest(pigment=p.pigment_id, wall=wall):
                    self.assertGreaterEqual(contrast_ratio(p.on_wall[wall], bg), 3.0)
                    self.assertGreaterEqual(contrast_ratio(p.text[wall], bg), 4.5)
            self.assertEqual(p.clamped, any(p.on_wall[w] != p.hex for w in ("nacht", "tag", "pigment")))

    def test_lexicon_is_unique_and_valid(self) -> None:
        ids = [e[0] for e in PIGMENT_LEXICON]
        names = [e[1] for e in PIGMENT_LEXICON]
        self.assertEqual(len(ids), 50)
        self.assertEqual(len(set(ids)), 50)
        self.assertEqual(len(set(names)), 50)
        for entry in PIGMENT_LEXICON:
            self.assertRegex(entry[3], r"^#[0-9A-F]{6}$")
            hex_to_oklab(entry[3])

    def test_largest_remainder(self) -> None:
        self.assertEqual(largest_remainder_pct([1, 1, 1]), [34, 33, 33])
        self.assertEqual(sum(largest_remainder_pct([0.123, 0.456, 0.2, 0.1, 0.121])), 100)


class LayoutTests(unittest.TestCase):
    def test_force_layout_is_deterministic_and_bounded(self) -> None:
        edges = [(0, 1, 5), (1, 2, 3), (2, 3, 1), (3, 4, 2), (4, 0, 1), (5, 6, 4)]
        a = force_layout(8, edges, 42)
        b = force_layout(8, edges, 42)
        self.assertEqual(a, b)
        xs = [p[0] for p in a]
        ys = [p[1] for p in a]
        for v in xs + ys:
            self.assertTrue(0.08 <= v <= 0.92)
        span = max(max(xs) - min(xs), max(ys) - min(ys))
        self.assertAlmostEqual(span, 0.84, places=3)
        self.assertNotEqual(force_layout(8, edges, 43), a)

    def test_inside_out_and_baseline(self) -> None:
        series = [[0, 9, 1], [5, 1, 0], [0, 0, 7], [1, 1, 1]]
        order = inside_out_order(series)
        self.assertEqual(sorted(order), [0, 1, 2, 3])
        # peaks: s1@0, s3@0, s0@1, s2@2 → bottom, top, bottom, top
        self.assertEqual(order, [0, 1, 3, 2])
        y0, y_min, y_max = stream_baselines([series[i] for i in order])
        self.assertEqual(len(y0), 4)
        k = 4
        stacked = [series[i] for i in order]
        for m in range(3):
            g0 = -sum((k - i) * stacked[i][m] for i in range(k)) / (k + 1)
            self.assertAlmostEqual(y0[0][m], g0, places=4)
        self.assertAlmostEqual(y_max, max(y0[i][m] + stacked[i][m] for i in range(4) for m in range(3)), places=3)


class EnrichmentFailureTests(_Base):
    def _fifty_covers(self) -> list[str]:
        urls = []
        base = datetime(2026, 3, 1, 12, tzinfo=timezone.utc)
        for i in range(50):
            url = f"https://e-cdns-images.dzcdn.net/images/cover/{i:032x}/500x500-0.jpg"
            urls.append(url)
            self.add_play(base + timedelta(hours=i), deezer_id=f"c{i}", title=f"Cover {i}", cover=url, duration=400 - i)
        self.db.commit()
        return urls

    def test_more_than_twenty_percent_failures_is_a_loud_500(self) -> None:
        urls = self._fifty_covers()
        failing = set(urls[:11])

        def fetch(url: str) -> bytes:
            if url in failing:
                raise HTTPException(status_code=500, detail="Artwork-Upstream antwortete mit HTTP 404.")
            return cover_png(url)

        self.cover_fetch.side_effect = fetch
        with self.assertLogs("app.services", "ERROR") as logs, self.assertRaises(svc.PaletteUnavailable) as ctx:
            self.build()
        self.assertEqual(sum("cover swatch failed user=1 year=2026" in line for line in logs.output), 11)
        self.assertTrue(any("palette failed" in line for line in logs.output))
        self.assertEqual(ctx.exception.detail, "Pigmente nicht bestimmbar: 11 von 50 Covern nicht ladbar.")
        self.assertEqual({f["url"] for f in ctx.exception.failures}, failing)
        self.assertEqual(ctx.exception.failures[0]["title"], "Cover 0")
        self.assertEqual(ctx.exception.failures[0]["error"], "Artwork-Upstream antwortete mit HTTP 404.")

    def test_five_failures_are_listed_in_diagnostics(self) -> None:
        urls = self._fifty_covers()
        failing = set(urls[10:15])
        self.cover_fetch.side_effect = lambda url: (_ for _ in ()).throw(OSError("timeout")) if url in failing else cover_png(url)
        with self.assertLogs("app.services.wrapped_enrichment", "ERROR") as logs:
            ex = self.build()
        self.assertEqual(len(logs.output), 5)
        self.assertEqual({f.url for f in ex.diagnostics.covers_failed}, failing)
        self.assertEqual(ex.diagnostics.covers_failed[0].error, "OSError: timeout")
        self.assertEqual(ex.palette.covers_sampled, 45)
        self.assertEqual(len(ex.pigment.tiles), 45)
        failed_tracks = {ex.tracks[f.track].title for f in ex.diagnostics.covers_failed}
        self.assertEqual(failed_tracks, {f"Cover {i}" for i in range(10, 15)})
        # Swatches of the 45 successes are cached; failures are not.
        self.assertEqual(self.db.scalar(select(func.count()).select_from(CoverSwatch)), 45)

    def test_artist_picture_failure_and_followed_preference(self) -> None:
        base = datetime(2026, 3, 1, 12, tzinfo=timezone.utc)
        for i, (aid, name) in enumerate((("1", "Eins"), ("2", "Zwei"), ("3", "Drei"))):
            for k in range(3 - i):
                self.add_play(base + timedelta(days=i, hours=k), deezer_id=f"{aid}{k}", artist=name, artist_id=aid,
                              title=f"{name}{k}")
        self.db.add(FollowedArtist(user_id=self.user.id, artist_id="2", name="Zwei", picture_url="https://cdn.example/zwei.jpg"))
        self.db.commit()

        def picture(artist_id: str) -> str:
            if artist_id == "1":
                raise DeezerClientError("Deezer artist 1 has no picture_xl")
            return portrait_url(artist_id)

        self.picture_fetch.side_effect = picture
        with self.assertLogs("app.services.wrapped_enrichment", "ERROR") as logs:
            ex = self.build()
        self.assertIn("artist_id='1' name='Eins'", logs.output[0])
        salon = {ex.artists[p.artist].name: p for p in ex.salon.artists}
        self.assertIsNone(salon["Eins"].picture)
        self.assertEqual(salon["Eins"].picture_error, "DeezerClientError: Deezer artist 1 has no picture_xl")
        self.assertEqual(salon["Zwei"].picture, "https://cdn.example/zwei.jpg")
        self.assertEqual(salon["Drei"].picture, portrait_url("3"))
        for p in ex.salon.artists:
            self.assertNotIn("/cover/", p.picture or "")
        self.assertEqual([f.artist_id for f in ex.diagnostics.artist_pictures_failed], ["1"])
        called = sorted(call.args[0] for call in self.picture_fetch.call_args_list)
        self.assertEqual(called, ["1", "3"])
        self.assertEqual(self.db.get(ArtistMeta, "3").picture_url, portrait_url("3"))
        self.assertIsNone(self.db.get(ArtistMeta, "1"))

    def test_album_meta_failure_is_reported(self) -> None:
        base = datetime(2026, 3, 1, 12, tzinfo=timezone.utc)
        for a in range(3):
            for k in range(3):
                self.add_play(base + timedelta(days=a, hours=k), deezer_id=f"{a}{k}", title=f"S{a}{k}",
                              album=f"Platte {a}", album_id=str(900 + a))
        self.db.commit()
        self.album_fetch.side_effect = lambda album_id: (
            (_ for _ in ()).throw(DeezerClientError("boom")) if album_id == "900" else _album_meta(album_id)
        )
        with self.assertLogs("app.services.wrapped_enrichment", "ERROR") as logs:
            ex = self.build()
        self.assertIn("album_id='900'", logs.output[0])
        shelf = {a.album_id: a for a in ex.plattenregal.albums}
        self.assertIsNone(shelf["900"].track_count)
        self.assertIsNone(shelf["900"].complete)
        self.assertIsNone(shelf["900"].track_count_source)
        self.assertEqual(shelf["901"].track_count, 6)
        self.assertEqual(shelf["901"].track_count_source, "deezer")
        self.assertFalse(shelf["901"].complete)
        self.assertEqual([f.album_id for f in ex.diagnostics.album_meta_failed], ["900"])
        self.assertEqual(self.db.get(AlbumMeta, "901").nb_tracks, 6)


class SamplingAndGuessTests(_Base):
    def test_vernissage_samples_seven_thousand_plays_to_six_thousand_points(self) -> None:
        base = datetime(2026, 1, 1, 0, 30, tzinfo=timezone.utc)
        rows = [
            {
                "user_id": self.user.id,
                "deezer_id": str(i % 40),
                "title": f"T{i % 40}",
                "artist": f"A{i % 7}",
                "artist_id": str(i % 7),
                "artists_json": "[]",
                "album": "X",
                "album_id": "1",
                "cover_url": None,
                "duration_sec": 60,
                "played_at": (base + timedelta(minutes=60 * i)).replace(tzinfo=None),
            }
            for i in range(7000)
        ]
        self.db.execute(insert(Play), rows)
        self.db.commit()
        ex = self.build()
        v = ex.vernissage
        self.assertTrue(v.sampled)
        self.assertEqual(v.point_count, 6000)
        self.assertEqual(len(v.points), 24000)
        self.assertAlmostEqual(v.plays_per_point, 7000 / 6000, places=4)
        first = ex.erster_ton.first
        last = ex.erster_ton.last
        self.assertEqual(v.points[:2], [first.day_index, first.minute_of_day])
        self.assertEqual(v.points[-4:-2], [last.day_index, last.minute_of_day])
        self.assertTrue(ex.diagnostics.signatur_sampled)

    def test_guess_ranks_with_three_and_five_entries(self) -> None:
        base = datetime(2026, 2, 1, 12, tzinfo=timezone.utc)
        for t, plays in enumerate((6, 5, 4)):
            for k in range(plays):
                self.add_play(base + timedelta(days=t, hours=k), deezer_id=f"g{t}", title=f"G{t}")
        self.db.commit()
        ex = self.build()
        self.assertEqual(sorted(ex.die_fuenf.guess_ranks), [1, 2, 3])
        for t, plays in ((3, 3), (4, 2)):
            for k in range(plays):
                self.add_play(base + timedelta(days=10 + t, hours=k), deezer_id=f"g{t}", title=f"G{t}")
        self.db.commit()
        ex5 = self.build()
        ranks = ex5.die_fuenf.guess_ranks
        self.assertEqual(len(ex5.die_fuenf.entries), 5)
        self.assertTrue({1, 2} <= set(ranks))
        self.assertEqual(ranks, self.build().die_fuenf.guess_ranks)


class SnapshotTests(_Base):
    def setUp(self) -> None:
        super().setUp()
        seed_year(self.db, self.user.id, sessions=(1, 1), per_session=(2, 4))

    def fetch(self, now: datetime = NOW) -> dict:
        body, snapshot_id = svc.get_wrapped_exhibition_json(self.db, self.user, 2026, TZ, now=now)
        payload = json.loads(body)
        self.assertEqual(payload["snapshot_id"], snapshot_id)
        return payload

    def test_hit_and_watermark_invalidation(self) -> None:
        first = self.fetch()
        self.assertFalse(first["diagnostics"]["snapshot"]["cache_hit"])
        second = self.fetch()
        self.assertTrue(second["diagnostics"]["snapshot"]["cache_hit"])
        self.assertEqual(second["snapshot_id"], first["snapshot_id"])
        self.assertEqual(second["palette"], first["palette"])
        # Insert → max id changes.
        self.add_play(datetime(2026, 12, 1, 20, tzinfo=timezone.utc), deezer_id="new", title="Neu")
        self.db.commit()
        third = self.fetch()
        self.assertFalse(third["diagnostics"]["snapshot"]["cache_hit"])
        self.assertNotEqual(third["snapshot_id"], first["snapshot_id"])
        # Delete an older play → count changes, max id stays.
        oldest = self.db.scalar(select(Play.id).where(Play.user_id == self.user.id).order_by(Play.id).limit(1))
        self.db.execute(delete(Play).where(Play.id == oldest))
        self.db.commit()
        fourth = self.fetch()
        self.assertFalse(fourth["diagnostics"]["snapshot"]["cache_hit"])
        self.assertTrue(self.fetch()["diagnostics"]["snapshot"]["cache_hit"])

    def test_vorpremiere_snapshot_expires_at_local_midnight(self) -> None:
        self.fetch()
        tomorrow = datetime(2026, 12, 2, 23, 30, tzinfo=timezone.utc)  # 3 Dec 00:30 in Berlin
        self.assertFalse(self.fetch(now=tomorrow)["diagnostics"]["snapshot"]["cache_hit"])

    def test_failure_snapshot_expires_after_ten_minutes(self) -> None:
        self.picture_fetch.side_effect = DeezerClientError("down")
        with self.assertLogs("app.services.wrapped_enrichment", "ERROR"):
            built = self.fetch()
        self.assertTrue(built["diagnostics"]["artist_pictures_failed"])
        self.assertTrue(self.fetch(now=NOW + timedelta(minutes=9))["diagnostics"]["snapshot"]["cache_hit"])
        self.picture_fetch.side_effect = portrait_url  # Deezer is back
        rebuilt = self.fetch(now=NOW + timedelta(minutes=11))
        self.assertFalse(rebuilt["diagnostics"]["snapshot"]["cache_hit"])
        self.assertEqual(rebuilt["diagnostics"]["artist_pictures_failed"], [])
        # Without failures the snapshot no longer expires on its own.
        self.assertTrue(self.fetch(now=NOW + timedelta(minutes=40))["diagnostics"]["snapshot"]["cache_hit"])

    def test_user_block_is_live_on_a_hit_and_rows_are_capped(self) -> None:
        self.fetch()
        self.user.display_name = "Neuer Name"
        self.db.commit()
        hit = self.fetch()
        self.assertTrue(hit["diagnostics"]["snapshot"]["cache_hit"])
        self.assertEqual(hit["user"]["display_name"], "Neuer Name")
        for tz in ("UTC", "Europe/London", "America/New_York", "Asia/Tokyo", "Europe/Paris"):
            svc.get_wrapped_exhibition_json(self.db, self.user, 2026, tz, now=NOW)
        count = self.db.scalar(select(func.count()).select_from(WrappedSnapshot).where(WrappedSnapshot.user_id == self.user.id))
        self.assertEqual(count, 4)

    def test_vorpremiere_row_is_rebuilt_as_jahresausgabe_after_the_year(self) -> None:
        during = self.fetch(now=datetime(2026, 12, 2, 12, tzinfo=timezone.utc))
        self.assertEqual(during["edition"], "vorpremiere")
        # 1 Jan, no new plays: the Vorpremiere row must not be served as the year's edition.
        after = self.fetch(now=datetime(2027, 1, 5, 12, tzinfo=timezone.utc))
        self.assertFalse(after["diagnostics"]["snapshot"]["cache_hit"])
        self.assertEqual(after["edition"], "jahresausgabe")
        self.assertNotEqual(after["snapshot_id"], during["snapshot_id"])
        # The Jahresausgabe itself stays valid across days.
        later = self.fetch(now=datetime(2027, 2, 1, 12, tzinfo=timezone.utc))
        self.assertTrue(later["diagnostics"]["snapshot"]["cache_hit"])
        self.assertEqual(later["snapshot_id"], after["snapshot_id"])

    def test_missing_deezer_ids_are_reported_but_do_not_expire_the_snapshot(self) -> None:
        base = datetime(2026, 11, 1, 12, tzinfo=timezone.utc)
        for i in range(400):  # enough to rank first among artists and albums
            self.add_play(base + timedelta(minutes=4 * i), deezer_id="noid", title="Ohne ID",
                          artist="Namenlos", artist_id="", album="Lose", album_id="")
        self.db.commit()
        with self.assertLogs("app.services.wrapped_enrichment", "ERROR"):
            built = self.fetch()
        diagnostics = built["diagnostics"]
        self.assertIn({"artist_id": "", "name": "Namenlos", "error": "Keine Deezer-Künstler-ID"},
                      diagnostics["artist_pictures_failed"])
        self.assertIn({"album_id": "", "title": "Lose", "error": "Keine Deezer-Album-ID"},
                      diagnostics["album_meta_failed"])
        row = self.db.scalar(select(WrappedSnapshot).where(WrappedSnapshot.user_id == self.user.id))
        self.assertIsNone(row.expires_at)
        self.assertTrue(self.fetch(now=NOW + timedelta(minutes=30))["diagnostics"]["snapshot"]["cache_hit"])

    def test_no_write_transaction_is_open_while_fetching(self) -> None:
        raw = self.engine.raw_connection().driver_connection  # StaticPool: the session's connection
        seen: list[tuple[str, bool]] = []

        def watch(name, real):
            def side_effect(arg):
                seen.append((name, raw.in_transaction))
                return real(arg)
            return side_effect

        self.cover_fetch.side_effect = watch("cover", cover_png)
        self.picture_fetch.side_effect = watch("picture", portrait_url)
        self.album_fetch.side_effect = watch("album", _album_meta)
        self.fetch()
        self.assertEqual({name for name, _ in seen}, {"cover", "picture", "album"})
        self.assertEqual([entry for entry in seen if entry[1]], [])
        # Every phase committed its cache rows.
        self.assertGreater(self.db.scalar(select(func.count()).select_from(CoverSwatch)), 0)
        self.assertGreater(self.db.scalar(select(func.count()).select_from(ArtistMeta)), 0)
        self.assertGreater(self.db.scalar(select(func.count()).select_from(AlbumMeta)), 0)


class EndpointTests(_Base):
    def setUp(self) -> None:
        super().setUp()
        self.other = User(email="other@example.test", password_hash="x", display_name="O", is_approved=True)
        self.db.add(self.other)
        self.db.commit()
        prev = dict(app.dependency_overrides)

        def override_get_db():
            db = self.SessionLocal()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = override_get_db
        self.addCleanup(lambda: setattr(app, "dependency_overrides", prev))
        self.client = TestClient(app)
        self.headers = {"Cookie": f"{SESSION_COOKIE}={create_token(self.user.id)}"}
        self.now_mock = patch("app.services.wrapped_exhibition._now", return_value=NOW)
        self.now_mock.start()
        ARTWORK_CACHE.clear()
        self.addCleanup(ARTWORK_CACHE.clear)

    def get(self, path: str, **params):
        return self.client.get(path, params=params, headers=self.headers)

    def test_status_codes_etag_and_304(self) -> None:
        self.assertEqual(self.client.get("/api/me/stats/wrapped/exhibition", params={"year": 2026, "tz": TZ}).status_code, 401)
        r = self.get("/api/me/stats/wrapped/exhibition", year=2026, tz=TZ)
        self.assertEqual(r.status_code, 409)
        self.assertEqual(r.json(), {"detail": "Für 2026 gibt es noch keine Wiedergaben."})
        r = self.get("/api/me/stats/wrapped/exhibition", year=2026, tz="Nowhere/City")
        self.assertEqual(r.status_code, 422)
        self.assertEqual(r.json(), {"detail": "Unbekannte Zeitzone: Nowhere/City"})
        r = self.get("/api/me/stats/wrapped/exhibition", year=2031, tz=TZ)
        self.assertEqual(r.json(), {"detail": "Jahr 2031 liegt außerhalb des gültigen Bereichs."})
        self.assertEqual(self.get("/api/me/stats/wrapped/exhibition", year=2026, tz="x" * 65).status_code, 422)

        seed_year(self.db, self.user.id, sessions=(1, 1), per_session=(2, 4))
        r = self.get("/api/me/stats/wrapped/exhibition", year=2026, tz=TZ)
        self.assertEqual(r.status_code, 200)
        etag = r.headers["etag"]
        self.assertEqual(etag, f'"{r.json()["snapshot_id"]}"')
        self.assertEqual(r.headers["cache-control"], "private, no-cache")
        WrappedExhibition.model_validate(r.json())
        r304 = self.client.get(
            "/api/me/stats/wrapped/exhibition",
            params={"year": 2026, "tz": TZ},
            headers={**self.headers, "If-None-Match": etag},
        )
        self.assertEqual(r304.status_code, 304)
        self.assertEqual(r304.content, b"")
        self.assertEqual(r304.headers["etag"], etag)
        stale = self.client.get(
            "/api/me/stats/wrapped/exhibition",
            params={"year": 2026, "tz": TZ},
            headers={**self.headers, "If-None-Match": '"0000"'},
        )
        self.assertEqual(stale.status_code, 200)

    def test_palette_failure_endpoint_lists_every_cover(self) -> None:
        base = datetime(2026, 3, 1, 12, tzinfo=timezone.utc)
        for i in range(10):
            self.add_play(base + timedelta(hours=i), deezer_id=f"c{i}", title=f"Cover {i}",
                          cover=f"https://e-cdns-images.dzcdn.net/images/cover/{i:032x}/500x500-0.jpg")
        self.db.commit()
        self.cover_fetch.side_effect = HTTPException(status_code=500, detail="kaputt")
        with self.assertLogs("app.services", "ERROR"):
            r = self.get("/api/me/stats/wrapped/exhibition", year=2026, tz=TZ)
        self.assertEqual(r.status_code, 500)
        body = r.json()
        self.assertEqual(body["detail"], "Pigmente nicht bestimmbar: 10 von 10 Covern nicht ladbar.")
        self.assertEqual(len(body["failures"]), 10)
        self.assertEqual(set(body["failures"][0]), {"url", "title", "artist", "error"})

    def test_years(self) -> None:
        self.add_play(datetime(2024, 6, 1, tzinfo=timezone.utc))
        self.add_play(datetime(2025, 12, 31, 23, 30, tzinfo=timezone.utc))  # 2026 in Berlin
        self.add_play(datetime(2026, 2, 1, tzinfo=timezone.utc))
        self.db.commit()
        r = self.get("/api/me/stats/wrapped/years", tz=TZ)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json(), {"years": [2026, 2024], "current_year": 2026})
        r = self.get("/api/me/stats/wrapped/years", tz="UTC")
        self.assertEqual(r.json(), {"years": [2026, 2025, 2024], "current_year": 2026})
        self.assertEqual(self.get("/api/me/stats/wrapped/years", tz="Bad/Zone").status_code, 422)

    def test_artwork_proxy_allows_portraits_of_played_artists_only(self) -> None:
        mine = "https://e-cdns-images.dzcdn.net/images/artist/mine/1000x1000-0.jpg"
        theirs = "https://e-cdns-images.dzcdn.net/images/artist/theirs/1000x1000-0.jpg"
        self.db.add_all([
            ArtistMeta(artist_id="10", picture_url=mine, fetched_at=datetime(2026, 12, 1)),
            ArtistMeta(artist_id="77", picture_url=theirs, fetched_at=datetime(2026, 12, 1)),
        ])
        self.add_play(datetime(2026, 2, 1, tzinfo=timezone.utc), artist_id="10")
        self.db.add(Play(user_id=self.other.id, deezer_id="9", artist_id="77", played_at=datetime(2026, 2, 1)))
        self.db.commit()
        calls = []

        def fake_fetch(url, *, timeout=10):
            calls.append(url)
            return b"\x89PNG\r\n\x1a\nfake", "image/png"

        with patch("app.services.wrapped.fetch_remote_artwork", side_effect=fake_fetch):
            ok = self.get("/api/me/stats/wrapped/artwork", url=mine)
            again = self.get("/api/me/stats/wrapped/artwork", url=mine)
            denied = self.get("/api/me/stats/wrapped/artwork", url=theirs)
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(again.content, ok.content)
        self.assertEqual(calls, [mine])  # second request served from the LRU
        self.assertEqual(denied.status_code, 403)

    def test_openapi_documents_the_new_routes(self) -> None:
        schema = build_schema()
        op = schema["paths"]["/api/me/stats/wrapped/exhibition"]["get"]
        for code in ("200", "304", "401", "409", "422", "500"):
            self.assertIn(code, op["responses"])
        self.assertIn("WrappedExhibition", schema["components"]["schemas"])
        self.assertTrue(schema["paths"]["/api/me/stats/wrapped"]["get"]["deprecated"])
        self.assertTrue(schema["paths"]["/api/me/stats/wrapped/card.svg"]["get"]["deprecated"])
        self.assertIn("/api/me/stats/wrapped/years", schema["paths"])


class SwatchTests(unittest.TestCase):
    def test_fetch_url_asks_for_a_small_rendition(self) -> None:
        from app.services.wrapped_enrichment import swatch_fetch_url

        self.assertEqual(
            swatch_fetch_url("https://e-cdns-images.dzcdn.net/images/cover/abc/500x500-000000-80-0-0.jpg"),
            "https://e-cdns-images.dzcdn.net/images/cover/abc/120x120-000000-80-0-0.jpg",
        )
        self.assertEqual(
            swatch_fetch_url("https://api.deezer.com/album/302127/image?size=big"),
            "https://api.deezer.com/album/302127/image?size=medium",
        )
        self.assertEqual(swatch_fetch_url("https://cdn.example/a.jpg"), "https://cdn.example/a.jpg")

    def test_compute_swatch_measures_the_dominant_colour(self) -> None:
        from io import BytesIO

        from PIL import Image

        from app.services.wrapped_palette import SWATCH_PIXELS, compute_swatch

        img = Image.new("RGB", (40, 40), (200, 30, 30))
        for x in range(30, 40):
            for y in range(40):
                img.putpixel((x, y), (10, 10, 200))
        buf = BytesIO()
        img.save(buf, format="PNG")
        swatch = compute_swatch(buf.getvalue(), "ab" * 32)
        self.assertEqual(swatch.pixels.shape, (SWATCH_PIXELS, 3))
        red = srgb_to_oklab(np.array([200, 30, 30]) / 255.0)
        self.assertLess(float(np.linalg.norm(swatch.dominant - red)), 0.01)
        again = compute_swatch(buf.getvalue(), "ab" * 32)
        self.assertTrue(np.array_equal(swatch.dominant, again.dominant))
        with self.assertRaises(Exception):
            compute_swatch(b"not an image", "cd" * 32)

    def test_compute_swatch_refuses_oversized_covers_before_decoding(self) -> None:
        from io import BytesIO

        from PIL import Image

        from app.services.wrapped_palette import compute_swatch

        buf = BytesIO()
        Image.new("1", (5000, 5000), 0).save(buf, format="PNG")  # a few KB, 25 MP decoded
        self.assertLess(len(buf.getvalue()), 1_000_000)
        with patch.object(Image.Image, "load", side_effect=AssertionError("decoded a bomb")):
            with self.assertRaisesRegex(ValueError, "Cover zu groß für die Farbmessung: 5000×5000 Pixel"):
                compute_swatch(buf.getvalue(), "ef" * 32)

    def test_cover_download_has_a_wall_clock_deadline(self) -> None:
        from unittest.mock import MagicMock

        from app.services import wrapped as wrapped_svc

        clock = iter(range(0, 1000, 3))  # every read1 takes 3 s of a slow-drip host
        resp = MagicMock(status_code=200, headers={"Content-Type": "image/png"})
        resp.raw.read1.return_value = b"x"
        with patch("app.services.wrapped.requests.get", return_value=resp), \
                patch("app.services.wrapped.time.monotonic", side_effect=lambda: next(clock)):
            with self.assertRaises(HTTPException) as caught:
                wrapped_svc.fetch_remote_artwork("https://slow.example/c.png", timeout=4, total_timeout=8)
        self.assertEqual(caught.exception.detail, "Artwork-Download überschritt das Zeitlimit von 8 s.")
        self.assertLessEqual(resp.raw.read1.call_count, 3)
        resp.close.assert_called_once()

    def test_swatch_phase_budget_reports_stragglers_without_waiting(self) -> None:
        import threading

        from app.services import wrapped_enrichment as enrichment

        engine = create_engine("sqlite+pysqlite:///:memory:", connect_args={"check_same_thread": False},
                               poolclass=StaticPool, future=True)
        Base.metadata.create_all(engine)
        db = sessionmaker(bind=engine)()
        self.addCleanup(engine.dispose)
        self.addCleanup(db.close)
        release = threading.Event()
        self.addCleanup(release.set)

        def fetch(url: str) -> bytes:
            if "slow" in url:
                release.wait(10)
            return solid_png((200, 20, 20))

        urls = ["https://cdn.example/fast.png", "https://cdn.example/slow.png"]
        with patch.object(enrichment, "fetch_cover_bytes", side_effect=fetch), \
                patch.object(enrichment, "SWATCH_PHASE_BUDGET_SEC", 0.3):
            started = time.perf_counter()
            with self.assertLogs("app.services.wrapped_enrichment", "ERROR"):
                swatches, errors = enrichment.load_swatches(db, urls, user_id=1, year=2026)
            elapsed = time.perf_counter() - started
        self.assertLess(elapsed, 3)
        self.assertEqual(list(swatches), ["https://cdn.example/fast.png"])
        self.assertEqual(errors, {"https://cdn.example/slow.png":
                                  "Zeitbudget der Cover-Messung (0.3 s) überschritten, Cover nicht gemessen."})
        self.assertEqual(db.scalar(select(func.count()).select_from(CoverSwatch)), 1)


class ArtworkCacheTests(unittest.TestCase):
    def test_lru_is_byte_bounded(self) -> None:
        from app.services.wrapped import _ArtworkLru

        lru = _ArtworkLru(10)
        lru.put("a", b"12345", "image/png")
        lru.put("b", b"12345", "image/png")
        self.assertIsNotNone(lru.get("a"))  # a becomes most recent
        lru.put("c", b"123", "image/png")
        self.assertIsNone(lru.get("b"))
        self.assertIsNotNone(lru.get("a"))
        self.assertEqual(lru.size_bytes, 8)
        lru.put("huge", b"x" * 11, "image/png")
        self.assertIsNone(lru.get("huge"))


class PerformanceTests(_Base):
    def test_twenty_thousand_plays_build_fast_with_warm_caches(self) -> None:
        rows = seed_year(self.db, self.user.id, sessions=(5, 9), per_session=(6, 12))
        self.assertGreater(len(rows), 18000)
        svc.get_wrapped_exhibition_json(self.db, self.user, 2026, TZ, now=NOW)  # warms swatches & meta
        self.db.execute(delete(WrappedSnapshot))
        self.db.commit()
        self.cover_fetch.side_effect = AssertionError("network during a warm build")
        self.picture_fetch.side_effect = AssertionError("network during a warm build")
        self.album_fetch.side_effect = AssertionError("network during a warm build")
        started = time.perf_counter()
        body, _ = svc.get_wrapped_exhibition_json(self.db, self.user, 2026, TZ, now=NOW)
        cold = time.perf_counter() - started
        self.assertFalse(json.loads(body)["diagnostics"]["snapshot"]["cache_hit"])
        self.assertLess(cold, 1.5)
        started = time.perf_counter()
        body, _ = svc.get_wrapped_exhibition_json(self.db, self.user, 2026, TZ, now=NOW)
        hit = time.perf_counter() - started
        self.assertTrue(json.loads(body)["diagnostics"]["snapshot"]["cache_hit"])
        self.assertLess(hit, 0.06)


class SummaryTests(_Base):
    """The Finissage summary card (revision 2): top artists, top songs, peak hour."""

    def _low_data(self) -> None:
        """Five plays, two artists, two songs: salon, jahresuhr and die_fuenf are unavailable."""
        base = datetime(2026, 2, 3, 9, tzinfo=timezone.utc)
        rows = [("1", "Eins", "A1"), ("1", "Eins", "A1"), ("1", "Eins", "A1"), ("2", "Zwei", "B1"), ("2", "Zwei", "B1")]
        for i, (aid, name, title) in enumerate(rows):
            self.add_play(base + timedelta(days=i), deezer_id=f"{aid}-{title}", artist=name, artist_id=aid,
                          title=title, duration=180 + 10 * int(aid))
        self.db.commit()

    def test_full_year_summary_matches_salon_die_fuenf_and_jahresuhr(self) -> None:
        seed_year(self.db, self.user.id)
        ex = self.build()
        self.assertEqual(ex.revision, EXHIBITION_REVISION)
        self.assertEqual(ex.revision, 2)
        s = ex.finissage.summary
        self.assertEqual(s.listening_min, ex.totals.listening_sec // 60)
        self.assertEqual(s.peak_hour, ex.jahresuhr.peak_hour)
        self.assertEqual(len(s.top_artists), 5)
        self.assertEqual(len(s.top_tracks), 5)
        self.assertEqual([a.artist for a in s.top_artists], [p.artist for p in ex.salon.artists[:5]])
        self.assertEqual([a.picture for a in s.top_artists], [p.picture for p in ex.salon.artists[:5]])
        self.assertEqual([a.sec for a in s.top_artists], [p.sec for p in ex.salon.artists[:5]])
        self.assertEqual([t.track for t in s.top_tracks[: len(ex.die_fuenf.entries)]],
                         [e.track for e in ex.die_fuenf.entries])
        self.assertEqual(s.top_tracks[0].track, ex.ohrwurm.track)
        self.assertEqual([a.rank for a in s.top_artists], [1, 2, 3, 4, 5])
        plays = [t.plays for t in s.top_tracks]
        self.assertEqual(plays, sorted(plays, reverse=True))
        plain = [p.plain_de for p in ex.palette.pigments]
        self.assertEqual(len(set(plain)), 5, plain)
        self.assertEqual(len({p.plain_en for p in ex.palette.pigments}), 5)

    def test_low_data_user_still_gets_a_summary(self) -> None:
        self._low_data()
        ex = self.build()
        for eid in ("salon", "jahresuhr", "die_fuenf"):
            self.assertFalse(self.state(ex, eid).available, eid)
        s = ex.finissage.summary
        self.assertEqual([ex.artists[a.artist].name for a in s.top_artists], ["Eins", "Zwei"])
        self.assertEqual([(a.plays, a.sec) for a in s.top_artists], [(3, 3 * 190), (2, 2 * 200)])
        self.assertEqual(s.top_artists[0].picture, portrait_url("1"))
        self.assertIsNone(s.top_artists[0].picture_error)
        self.assertEqual([ex.tracks[t.track].title for t in s.top_tracks], ["A1", "B1"])
        self.assertEqual([t.plays for t in s.top_tracks], [3, 2])
        self.assertEqual(s.peak_hour, 10)  # 09:00 UTC = 10:00 Berlin
        self.assertEqual(s.listening_min, (3 * 190 + 2 * 200) // 60)

    def test_summary_picture_failure_is_reported_once(self) -> None:
        self._low_data()

        def picture(artist_id: str) -> str:
            if artist_id == "1":
                raise DeezerClientError("Deezer artist 1 has no picture_xl")
            return portrait_url(artist_id)

        self.picture_fetch.side_effect = picture
        with self.assertLogs("app.services.wrapped_enrichment", "ERROR"):
            ex = self.build()
        first = ex.finissage.summary.top_artists[0]
        self.assertIsNone(first.picture)
        self.assertEqual(first.picture_error, "DeezerClientError: Deezer artist 1 has no picture_xl")
        self.assertEqual([f.artist_id for f in ex.diagnostics.artist_pictures_failed], ["1"])

    def test_salon_and_summary_share_one_failure_entry(self) -> None:
        base = datetime(2026, 3, 1, 12, tzinfo=timezone.utc)
        for i, (aid, name) in enumerate((("1", "Eins"), ("2", "Zwei"), ("3", "Drei"))):
            for k in range(3 - i):
                self.add_play(base + timedelta(days=i, hours=k), deezer_id=f"{aid}{k}", artist=name, artist_id=aid,
                              title=f"{name}{k}")
        self.db.commit()
        self.picture_fetch.side_effect = lambda aid: (_ for _ in ()).throw(DeezerClientError("kaputt")) if aid == "1" else portrait_url(aid)
        with self.assertLogs("app.services.wrapped_enrichment", "ERROR"):
            ex = self.build()
        self.assertTrue(self.state(ex, "salon").available)
        self.assertEqual([f.artist_id for f in ex.diagnostics.artist_pictures_failed], ["1"])
        self.assertEqual(ex.finissage.summary.top_artists[0].picture_error, ex.salon.artists[0].picture_error)

    def test_validator_rejects_a_summary_out_of_salon_order(self) -> None:
        seed_year(self.db, self.user.id, sessions=(1, 1), per_session=(2, 4))
        ex = self.build()
        self.assertIsNotNone(ex.salon)
        data = json.loads(ex.model_dump_json())
        arts = data["finissage"]["summary"]["top_artists"]
        arts[0]["artist"], arts[1]["artist"] = arts[1]["artist"], arts[0]["artist"]
        with self.assertRaisesRegex(ValidationError, r"finissage\.summary\.top_artists\[0\]\.artist: must match salon"):
            WrappedExhibition.model_validate(data)
        data = json.loads(ex.model_dump_json())
        data["finissage"]["summary"]["listening_min"] += 1
        with self.assertRaisesRegex(ValidationError, r"finissage\.summary\.listening_min"):
            WrappedExhibition.model_validate(data)
        data = json.loads(ex.model_dump_json())
        data["palette"]["pigments"][1]["plain_de"] = data["palette"]["pigments"][0]["plain_de"]
        with self.assertRaisesRegex(ValidationError, "plain_de must be unique"):
            WrappedExhibition.model_validate(data)
        data = json.loads(ex.model_dump_json())
        del data["revision"]
        with self.assertRaises(ValidationError):
            WrappedExhibition.model_validate(data)

    def test_snapshot_of_an_older_revision_is_not_served(self) -> None:
        self._low_data()
        body, _ = svc.get_wrapped_exhibition_json(self.db, self.user, 2026, TZ, now=NOW)
        row = self.db.scalar(select(WrappedSnapshot))
        self.assertEqual(row.schema_version, EXHIBITION_REVISION)
        # Pretend the cached row was built by revision 1 (no summary).
        old = json.loads(body)
        old.pop("revision")
        old["finissage"].pop("summary")
        row.schema_version = 1
        row.payload_json = json.dumps(old)
        self.db.commit()
        body, _ = svc.get_wrapped_exhibition_json(self.db, self.user, 2026, TZ, now=NOW)
        payload = json.loads(body)
        self.assertFalse(payload["diagnostics"]["snapshot"]["cache_hit"])
        self.assertEqual(payload["revision"], 2)
        self.assertIn("summary", payload["finissage"])
        versions = sorted(self.db.scalars(select(WrappedSnapshot.schema_version)).all())
        self.assertEqual(versions, [1, 2])


class PlainColourNameTests(unittest.TestCase):
    def test_base_names(self) -> None:
        cases = [
            ((0.9, 0.01, 0.0), "Weiß"), ((0.2, 0.01, 0.0), "Schwarz"), ((0.5, 0.02, 90.0), "Grau"),
            ((0.6, 0.15, 10.0), "Rot"), ((0.8, 0.1, 0.0), "Rosa"), ((0.4, 0.1, 30.0), "Braun"),
            ((0.7, 0.15, 55.0), "Orange"), ((0.45, 0.1, 90.0), "Oliv"), ((0.85, 0.15, 95.0), "Gelb"),
            ((0.6, 0.15, 140.0), "Grün"), ((0.6, 0.1, 190.0), "Türkis"), ((0.5, 0.15, 250.0), "Blau"),
            ((0.5, 0.15, 290.0), "Violett"), ((0.6, 0.2, 330.0), "Pink"), ((0.75, 0.1, 330.0), "Rosa"),
            ((0.45, 0.15, 330.0), "Lila"), ((0.865, 0.023, 87.0), "Beige"), ((0.3, 0.033, 250.0), "Blau"),
        ]
        for oklch, want in cases:
            with self.subTest(oklch=oklch):
                self.assertEqual(plain_base_name(*oklch), want)

    def test_named_colours_read_as_they_look(self) -> None:
        """Real swatches get the word a viewer would use (purple is not „Pink“, dark red not „Braun“)."""
        cases = {
            "#800080": "Lila", "#6A367C": "Violett", "#FF00FF": "Pink", "#E5609A": "Pink", "#FF69B4": "Pink",
            "#FFC0CB": "Rosa", "#8B0000": "Rot", "#B22222": "Rot", "#E34234": "Rot", "#592720": "Braun",
            "#8B4513": "Braun", "#C2643B": "Orange", "#E0B43A": "Gelb", "#003153": "Blau", "#22303F": "Blau",
            "#D9D2C2": "Beige", "#FADA5E": "Gelb", "#E8A0A8": "Rosa",
        }
        for hex_color, want in cases.items():
            with self.subTest(hex=hex_color):
                self.assertEqual(plain_base_name(*oklab_to_oklch(hex_to_oklab(hex_color))), want)

    def test_two_blues_become_light_and_dark(self) -> None:
        names = plain_color_names([
            (0.40, 0.12, 250.0), (0.6, 0.15, 30.0), (0.75, 0.12, 240.0), (0.2, 0.01, 0.0), (0.9, 0.01, 80.0),
        ])
        self.assertEqual(names, [
            ("Dunkelblau", "Dark blue"), ("Rot", "Red"), ("Hellblau", "Light blue"),
            ("Schwarz", "Black"), ("Weiß", "White"),
        ])

    def test_five_greys_are_distinct(self) -> None:
        names = plain_color_names([(L, 0.01, 0.0) for L in (0.3, 0.4, 0.5, 0.6, 0.7)])
        self.assertEqual([de for de, _ in names], ["Tiefgrau", "Dunkelgrau", "Grau", "Hellgrau", "Blassgrau"])
        self.assertEqual(names[4][1], "Pale grey")

    def test_invalid_colour_raises(self) -> None:
        with self.assertRaisesRegex(ValueError, "Ungültige OKLCH-Farbe"):
            plain_base_name(1.5, 0.1, 10.0)


class FixtureTests(_Base):
    """``tests/fixtures/wrapped_exhibition_example.json`` is the cross-client decoder fixture.

    Regenerate with ``WRAPPED_EXHIBITION_FIXTURE_UPDATE=1``.
    """

    def test_example_fixture_round_trips_and_matches_the_seeded_build(self) -> None:
        seed_year(self.db, self.user.id)
        ex = self.build()
        if os.environ.get("WRAPPED_EXHIBITION_FIXTURE_UPDATE") == "1":
            FIXTURE_PATH.parent.mkdir(parents=True, exist_ok=True)
            FIXTURE_PATH.write_text(json.dumps(json.loads(ex.model_dump_json()), ensure_ascii=False, indent=1) + "\n",
                                    encoding="utf-8")
        raw = FIXTURE_PATH.read_text(encoding="utf-8")
        parsed = WrappedExhibition.model_validate_json(raw)
        self.assertEqual(json.loads(parsed.model_dump_json()), json.loads(raw))
        self.assertEqual(
            parsed.snapshot_id,
            ex.snapshot_id,
            "Seeded build changed: regenerate with WRAPPED_EXHIBITION_FIXTURE_UPDATE=1",
        )

    def _seed_sparse(self) -> None:
        """Six cover-less plays on four days in three months, two artists: 11 of 16 exhibits unavailable."""
        plays = [
            (datetime(2026, 1, 5, 7, 10, tzinfo=timezone.utc), "1", "Erster Song", "Anna Ö", "10", "100"),
            (datetime(2026, 1, 5, 7, 14, tzinfo=timezone.utc), "1", "Erster Song", "Anna Ö", "10", "100"),
            (datetime(2026, 1, 6, 21, 30, tzinfo=timezone.utc), "2", "Zweiter Song", "Bruno", "20", "200"),
            (datetime(2026, 3, 2, 12, 0, tzinfo=timezone.utc), "1", "Erster Song", "Anna Ö", "10", "100"),
            (datetime(2026, 3, 2, 12, 4, tzinfo=timezone.utc), "3", "Dritter Song", "Bruno", "20", "200"),
            (datetime(2026, 11, 30, 23, 50, tzinfo=timezone.utc), "2", "Zweiter Song", "Bruno", "20", "200"),
        ]
        for at, deezer_id, title, artist, artist_id, album_id in plays:
            self.add_play(at, deezer_id=deezer_id, title=title, artist=artist, artist_id=artist_id,
                          album=f"Album {artist}", album_id=album_id, cover=None)
        self.db.commit()

    def test_sparse_fixture_round_trips_and_matches_the_seeded_build(self) -> None:
        self._seed_sparse()
        ex = self.build()
        if os.environ.get("WRAPPED_EXHIBITION_FIXTURE_UPDATE") == "1":
            SPARSE_FIXTURE_PATH.write_text(
                json.dumps(json.loads(ex.model_dump_json()), ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
            )
        raw = SPARSE_FIXTURE_PATH.read_text(encoding="utf-8")
        parsed = WrappedExhibition.model_validate_json(raw)
        self.assertEqual(json.loads(parsed.model_dump_json()), json.loads(raw))
        self.assertEqual(
            parsed.snapshot_id,
            ex.snapshot_id,
            "Seeded sparse build changed: regenerate with WRAPPED_EXHIBITION_FIXTURE_UPDATE=1",
        )
        self.assertEqual(parsed.palette.source, "monochrome")
        unavailable = {s.id for s in parsed.exhibits if not s.available}
        self.assertTrue({"pigment", "jahresuhr", "webteppich", "fluss", "sternbild", "plattenregal",
                         "salon", "relief", "die_fuenf", "ohrwurm", "selbstportraet"} <= unavailable, unavailable)
        self.assertTrue(unavailable.isdisjoint({"vernissage", "erster_ton", "finissage"}))

    def test_client_fixture_copies_are_identical(self) -> None:
        for source, copies in CLIENT_FIXTURE_COPIES.items():
            expected = source.read_bytes()
            for copy in copies:
                with self.subTest(copy=str(copy.relative_to(REPO_ROOT))):
                    self.assertTrue(copy.exists(), f"missing client fixture copy {copy}; cp {source} {copy}")
                    self.assertEqual(
                        copy.read_bytes(),
                        expected,
                        f"client fixture copy {copy} drifted from {source}; cp {source} {copy}",
                    )


if __name__ == "__main__":
    unittest.main()
