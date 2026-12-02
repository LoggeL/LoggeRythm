import {
  AXIS_IDS,
  EXHIBIT_HALLS,
  EXHIBIT_IDS,
  PIGMENT_ROLES,
  UNAVAILABLE_REASONS,
  type AxisId,
  type ExAlbum,
  type ExArtist,
  type ExAxis,
  type ExBinge,
  type ExBohrkern,
  type ExDayCell,
  type ExDiagnostics,
  type ExDieFuenf,
  type ExErsterTon,
  type ExFiveEntry,
  type ExFluss,
  type ExFries,
  type ExFinissage,
  type ExGap,
  type ExhibitId,
  type ExhibitState,
  type ExJahresuhr,
  type ExMoment,
  type ExMonth,
  type ExOhrwurm,
  type ExPalette,
  type ExPerWall,
  type ExPigment,
  type ExPigmentExhibit,
  type ExPlattenregal,
  type ExPortrait,
  type ExRelief,
  type ExSalon,
  type ExSelbstportraet,
  type ExSession,
  type ExShift,
  type ExSpan,
  type ExStar,
  type ExSternbild,
  type ExSummary,
  type ExSummaryArtist,
  type ExSummaryTrack,
  type ExTotals,
  type ExTrack,
  type ExTrait,
  type ExVernissage,
  type ExWallColors,
  type ExWebteppich,
  type WrappedExhibition,
  type WrappedYears,
} from '../../api/wrappedExhibitionTypes';

/**
 * Strict decoder for the Hörjahr exhibition payload (API schema `WrappedExhibition` v1).
 *
 * Every field is required; `null` is accepted only where the schema types `| None`. Unknown keys
 * are ignored. Any missing or wrong-typed value throws {@link ExhibitionContractError} naming the
 * JSON path, so a server/client drift surfaces as one precise message instead of a broken frame.
 * Cross-field invariants (exhibit order, available ⇔ payload, ref ranges, matrix shapes) are
 * checked after the structural decode.
 */
export class ExhibitionContractError extends Error {
  readonly path: string;

  constructor(path: string, problem: string) {
    super(`wrapped.${path}: ${problem}`);
    this.name = 'ExhibitionContractError';
    this.path = path;
  }
}

/** Minimum payload revision this client draws (additive fields such as `finissage.summary`). */
export const MIN_EXHIBITION_REVISION = 2;

/** The server answered with an exhibition built before the fields this client needs existed. */
export class ExhibitionRevisionError extends ExhibitionContractError {
  constructor(found: number | null) {
    super('root.revision', `below ${MIN_EXHIBITION_REVISION}`);
    this.name = 'ExhibitionRevisionError';
    this.message =
      `Hörjahr: Der Server liefert eine ältere Ausstellung (Revision ${found === null ? 'fehlt' : found}); ` +
      'bitte später erneut laden.';
  }
}

type Obj = Record<string, unknown>;

const HEX_RE = /^#[0-9A-F]{6}$/u;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/u;
const LOCAL_DT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;
const UNIKAT_RE = /^[0-9A-F]{4}$/u;

function fail(path: string, problem: string): never {
  throw new ExhibitionContractError(path, problem);
}

function obj(value: unknown, path: string): Obj {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(path, 'must be an object');
  return value as Obj;
}

function field(o: Obj, key: string, path: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(o, key)) fail(`${path}.${key}`, 'is missing');
  return o[key];
}

function str(value: unknown, path: string): string {
  if (typeof value !== 'string') fail(path, 'must be a string');
  return value;
}

function nstr(value: unknown, path: string): string | null {
  return value === null ? null : str(value, path);
}

function bool(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail(path, 'must be a boolean');
  return value;
}

function int(value: unknown, path: string, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail(path, 'must be an integer');
  if (value < min || value > max) fail(path, `must be between ${min} and ${max} (got ${value})`);
  return value;
}

function nint(value: unknown, path: string, min?: number, max?: number): number | null {
  return value === null ? null : int(value, path, min, max);
}

function num(value: unknown, path: string, min = -Infinity, max = Infinity): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(path, 'must be a finite number');
  if (value < min || value > max) fail(path, `must be between ${min} and ${max} (got ${value})`);
  return value;
}

function nnum(value: unknown, path: string): number | null {
  return value === null ? null : num(value, path);
}

function hex(value: unknown, path: string): string {
  const raw = str(value, path);
  if (!HEX_RE.test(raw)) fail(path, `must be an uppercase #RRGGBB colour (got ${raw})`);
  return raw;
}

function date(value: unknown, path: string): string {
  const raw = str(value, path);
  if (!DATE_RE.test(raw)) fail(path, `must be a YYYY-MM-DD date (got ${raw})`);
  return raw;
}

function localDateTime(value: unknown, path: string): string {
  const raw = str(value, path);
  if (!LOCAL_DT_RE.test(raw)) fail(path, `must be an ISO 8601 datetime with offset (got ${raw})`);
  return raw;
}

function isoDateTime(value: unknown, path: string): string {
  const raw = str(value, path);
  if (!Number.isFinite(Date.parse(raw))) fail(path, `must be an ISO 8601 datetime (got ${raw})`);
  return raw;
}

function arr<T>(value: unknown, path: string, item: (v: unknown, p: string) => T, minLen = 0, maxLen = Infinity): T[] {
  if (!Array.isArray(value)) fail(path, 'must be an array');
  if (value.length < minLen || value.length > maxLen) {
    fail(path, `must have between ${minLen} and ${maxLen} items (got ${value.length})`);
  }
  return value.map((entry, index) => item(entry, `${path}[${index}]`));
}

function oneOf<const T extends string>(value: unknown, path: string, allowed: readonly T[]): T {
  const raw = str(value, path);
  if (!(allowed as readonly string[]).includes(raw)) fail(path, `must be one of ${allowed.join(', ')} (got ${raw})`);
  return raw as T;
}

function nullable<T>(value: unknown, path: string, decode: (v: unknown, p: string) => T): T | null {
  return value === null ? null : decode(value, path);
}

/** Read helper bound to one object and its path. */
function reader(value: unknown, path: string) {
  const o = obj(value, path);
  const at = (key: string) => `${path}.${key}`;
  const get = (key: string) => field(o, key, path);
  return {
    str: (k: string) => str(get(k), at(k)),
    nstr: (k: string) => nstr(get(k), at(k)),
    bool: (k: string) => bool(get(k), at(k)),
    int: (k: string, min?: number, max?: number) => int(get(k), at(k), min, max),
    nint: (k: string, min?: number, max?: number) => nint(get(k), at(k), min, max),
    num: (k: string, min?: number, max?: number) => num(get(k), at(k), min, max),
    nnum: (k: string) => nnum(get(k), at(k)),
    hex: (k: string) => hex(get(k), at(k)),
    date: (k: string) => date(get(k), at(k)),
    ldt: (k: string) => localDateTime(get(k), at(k)),
    iso: (k: string) => isoDateTime(get(k), at(k)),
    arr: <T,>(k: string, item: (v: unknown, p: string) => T, minLen?: number, maxLen?: number) =>
      arr(get(k), at(k), item, minLen, maxLen),
    one: <const T extends string>(k: string, allowed: readonly T[]) => oneOf(get(k), at(k), allowed),
    sub: <T,>(k: string, decode: (v: unknown, p: string) => T) => decode(get(k), at(k)),
    opt: <T,>(k: string, decode: (v: unknown, p: string) => T) => nullable(get(k), at(k), decode),
  };
}

const intItem = (v: unknown, p: string) => int(v, p);
const nonNegItem = (v: unknown, p: string) => int(v, p, 0);
const DAY = [0, 365] as const;

function decodeMoment(v: unknown, p: string): ExMoment {
  const r = reader(v, p);
  return {
    at_local: r.ldt('at_local'),
    date: r.date('date'),
    day_index: r.int('day_index', ...DAY),
    minute_of_day: r.int('minute_of_day', 0, 1439),
    track: r.int('track', 0),
  };
}

function decodeSpan(v: unknown, p: string): ExSpan {
  const r = reader(v, p);
  return {
    days: r.int('days', 0),
    start: r.date('start'),
    end: r.date('end'),
    start_index: r.int('start_index', ...DAY),
    end_index: r.int('end_index', ...DAY),
  };
}

function decodeGap(v: unknown, p: string): ExGap {
  return { ...decodeSpan(v, p), comeback: reader(v, p).sub('comeback', decodeMoment) };
}

function decodeTrack(v: unknown, p: string): ExTrack {
  const r = reader(v, p);
  return {
    key: r.str('key'),
    deezer_id: r.str('deezer_id'),
    deezer_ids: r.arr('deezer_ids', str, 1),
    title: r.str('title'),
    artist: r.str('artist'),
    artist_id: r.str('artist_id'),
    album: r.str('album'),
    album_id: r.str('album_id'),
    cover: r.nstr('cover'),
    duration_sec: r.int('duration_sec', 0),
    pigment: r.int('pigment', 0, 5),
  };
}

function decodeArtist(v: unknown, p: string): ExArtist {
  const r = reader(v, p);
  return { key: r.str('key'), artist_id: r.str('artist_id'), name: r.str('name'), pigment: r.int('pigment', 0, 5) };
}

function decodeDayCell(v: unknown, p: string): ExDayCell {
  const r = reader(v, p);
  return {
    day_index: r.int('day_index', ...DAY),
    sec: r.int('sec', 0),
    plays: r.int('plays', 0),
    pigment: r.nint('pigment', 0, 5),
    top_track: r.nint('top_track', 0),
  };
}

function decodeMonth(v: unknown, p: string): ExMonth {
  const r = reader(v, p);
  return {
    month: r.int('month', 1, 12),
    elapsed: r.bool('elapsed'),
    sec: r.int('sec', 0),
    plays: r.int('plays', 0),
    active_days: r.int('active_days', 0),
    pigment: r.nint('pigment', 0, 5),
    top: r.arr('top', (tv, tp) => {
      const t = reader(tv, tp);
      return { track: t.int('track', 0), plays: t.int('plays', 1) };
    }, 0, 3),
    new_artists: r.int('new_artists', 0),
  };
}

function decodePerWall(v: unknown, p: string): ExPerWall {
  const r = reader(v, p);
  return { nacht: r.hex('nacht'), tag: r.hex('tag'), pigment: r.hex('pigment') };
}

function decodeWallColors(v: unknown, p: string): ExWallColors {
  const r = reader(v, p);
  return { bg: r.hex('bg'), ink: r.hex('ink'), muted: r.hex('muted'), grisaille: r.hex('grisaille') };
}

function decodePigment(v: unknown, p: string): ExPigment {
  const r = reader(v, p);
  const oklch = r.arr('oklch', (x, xp) => num(x, xp), 3, 3);
  return {
    idx: r.int('idx', 0, 4),
    role: r.one('role', PIGMENT_ROLES),
    pigment_id: r.str('pigment_id'),
    name_de: r.str('name_de'),
    name_en: r.str('name_en'),
    plain_de: r.str('plain_de'),
    plain_en: r.str('plain_en'),
    hex: r.hex('hex'),
    oklch: [oklch[0], oklch[1], oklch[2]],
    on_wall: r.sub('on_wall', decodePerWall),
    text: r.sub('text', decodePerWall),
    clamped: r.bool('clamped'),
    share: r.num('share', 0, 1),
    share_pct: r.int('share_pct', 0, 100),
    dominant_month: r.nint('dominant_month', 1, 12),
    top_cover_track: r.nint('top_cover_track', 0),
  };
}

function decodePalette(v: unknown, p: string): ExPalette {
  const r = reader(v, p);
  const gold = r.arr('gold', hex, 3, 3);
  const pigments = r.arr('pigments', decodePigment, 5, 5);
  pigments.forEach((pigment, index) => {
    if (pigment.idx !== index) fail(`${p}.pigments[${index}].idx`, `must equal its position ${index}`);
    if (pigment.role !== PIGMENT_ROLES[index]) {
      fail(`${p}.pigments[${index}].role`, `must be ${PIGMENT_ROLES[index]} at position ${index}`);
    }
  });
  return {
    source: r.one('source', ['covers', 'monochrome'] as const),
    default_wall: r.one('default_wall', ['nacht', 'tag'] as const),
    walls: r.sub('walls', (wv, wp) => {
      const w = reader(wv, wp);
      return {
        nacht: w.sub('nacht', decodeWallColors),
        tag: w.sub('tag', decodeWallColors),
        pigment: w.sub('pigment', decodeWallColors),
      };
    }),
    gold: [gold[0], gold[1], gold[2]],
    pigments,
    covers_sampled: r.int('covers_sampled', 0),
  };
}

function decodeTotals(v: unknown, p: string): ExTotals {
  const r = reader(v, p);
  return {
    play_count: r.int('play_count', 0),
    listening_sec: r.int('listening_sec', 0),
    unique_recordings: r.int('unique_recordings', 0),
    unique_artists: r.int('unique_artists', 0),
    unique_albums: r.int('unique_albums', 0),
    new_artists: r.int('new_artists', 0),
    active_days: r.int('active_days', 0),
    total_days: r.int('total_days', 0),
    days_in_year: r.int('days_in_year', 365, 366),
    avg_active_day_sec: r.int('avg_active_day_sec', 0),
    sessions: r.int('sessions', 0),
    avg_session_sec: r.int('avg_session_sec', 0),
    sessions_over_3h: r.int('sessions_over_3h', 0),
    jan1_weekday: r.int('jan1_weekday', 0, 6),
  };
}

function decodeExhibitState(v: unknown, p: string): ExhibitState {
  const r = reader(v, p);
  return {
    id: r.one('id', EXHIBIT_IDS),
    number: r.int('number', 1, 16),
    hall: r.opt('hall', (hv, hp) => oneOf(hv, hp, ['saal_1', 'saal_2', 'saal_3'] as const)),
    available: r.bool('available'),
    reason: r.opt('reason', (rv, rp) => oneOf(rv, rp, UNAVAILABLE_REASONS)),
    detail_de: r.nstr('detail_de'),
    detail_en: r.nstr('detail_en'),
  };
}

function decodeVernissage(v: unknown, p: string): ExVernissage {
  const r = reader(v, p);
  const points = r.arr('points', intItem);
  const pointCount = r.int('point_count', 0, 6000);
  if (points.length !== pointCount * 4) {
    fail(`${p}.points`, `must hold 4 ints per point (${pointCount} points → ${pointCount * 4}, got ${points.length})`);
  }
  for (let i = 0; i < pointCount; i += 1) {
    const at = `${p}.points[${i * 4}]`;
    int(points[i * 4], at, 0, 365);
    int(points[i * 4 + 1], `${p}.points[${i * 4 + 1}]`, 0, 1439);
    int(points[i * 4 + 2], `${p}.points[${i * 4 + 2}]`, 0, 5);
    int(points[i * 4 + 3], `${p}.points[${i * 4 + 3}]`, 0, 3);
  }
  return {
    points,
    point_count: pointCount,
    sampled: r.bool('sampled'),
    plays_per_point: r.num('plays_per_point', 0),
    grisaille_pct: r.int('grisaille_pct', 0, 100),
  };
}

function decodeErsterTon(v: unknown, p: string): ExErsterTon {
  const r = reader(v, p);
  return {
    first: r.sub('first', decodeMoment),
    first_track_plays_in_year: r.int('first_track_plays_in_year', 1),
    last: r.sub('last', decodeMoment),
    first_is_last: r.bool('first_is_last'),
    first_like: r.opt('first_like', (lv, lp) => {
      const l = reader(lv, lp);
      return {
        at_local: l.ldt('at_local'),
        date: l.date('date'),
        deezer_id: l.str('deezer_id'),
        title: l.str('title'),
        artist: l.str('artist'),
        cover: l.nstr('cover'),
      };
    }),
  };
}

function decodePigmentExhibit(v: unknown, p: string): ExPigmentExhibit {
  return {
    tiles: reader(v, p).arr('tiles', (tv, tp) => {
      const t = reader(tv, tp);
      return { track: t.int('track', 0), sec: t.int('sec', 0), pigment: t.int('pigment', 0, 4) };
    }, 1, 50),
  };
}

function decodeSession(v: unknown, p: string): ExSession {
  const r = reader(v, p);
  return {
    start_local: r.ldt('start_local'),
    end_local: r.ldt('end_local'),
    date: r.date('date'),
    duration_sec: r.int('duration_sec', 0),
    track_count: r.int('track_count', 0),
    tracks: r.arr('tracks', nonNegItem, 0, 60),
  };
}

function decodeBohrkern(v: unknown, p: string): ExBohrkern {
  const r = reader(v, p);
  return {
    heaviest_day: r.sub('heaviest_day', (dv, dp) => {
      const d = reader(dv, dp);
      return {
        date: d.date('date'),
        day_index: d.int('day_index', ...DAY),
        sec: d.int('sec', 0),
        plays: d.int('plays', 0),
        top_track: d.int('top_track', 0),
      };
    }),
    longest_session: r.opt('longest_session', decodeSession),
    equivalents: r.arr('equivalents', (ev, ep) => {
      const e = reader(ev, ep);
      return {
        kind: e.one('kind', ['top_track_loops', 'top_album_runs'] as const),
        times: e.int('times', 1),
        unit_sec: e.int('unit_sec', 0),
        track: e.nint('track', 0),
        album_title: e.nstr('album_title'),
        album_artist: e.nstr('album_artist'),
      };
    }, 0, 2),
  };
}

function matrix(v: unknown, p: string, rows: number, cols: number, cell: (x: unknown, xp: string) => number): number[][] {
  return arr(v, p, (row, rp) => arr(row, rp, cell, cols, cols), rows, rows);
}

function nullableMatrix(v: unknown, p: string, rows: number, cols: number): (number | null)[][] {
  return arr(v, p, (row, rp) => arr(row, rp, (x, xp) => nnum(x, xp), cols, cols), rows, rows);
}

function decodeJahresuhr(v: unknown, p: string): ExJahresuhr {
  const r = reader(v, p);
  return {
    matrix: r.sub('matrix', (mv, mp) => matrix(mv, mp, 12, 24, nonNegItem)),
    hour_top_track: r.arr('hour_top_track', (x, xp) => nint(x, xp, 0), 24, 24),
    peak_hour: r.int('peak_hour', 0, 23),
    night_share_pct: r.int('night_share_pct', 0, 100),
    weekend_share_pct: r.int('weekend_share_pct', 0, 100),
    latest_night: r.opt('latest_night', decodeMoment),
    earliest_morning: r.opt('earliest_morning', decodeMoment),
    weekday_top_track: r.nint('weekday_top_track', 0),
    weekend_top_track: r.nint('weekend_top_track', 0),
  };
}

function decodeWebteppich(v: unknown, p: string): ExWebteppich {
  const r = reader(v, p);
  return {
    busiest_month: r.sub('busiest_month', (bv, bp) => {
      const b = reader(bv, bp);
      return { month: b.int('month', 1, 12), active_days: b.int('active_days', 0) };
    }),
    weeks: r.int('weeks', 1, 54),
  };
}

function decodeFries(v: unknown, p: string): ExFries {
  const r = reader(v, p);
  return {
    seasons: r.arr('seasons', (sv, sp) => {
      const s = reader(sv, sp);
      return {
        season: s.one('season', ['winter', 'fruehling', 'sommer', 'herbst'] as const),
        months: s.arr('months', (x, xp) => int(x, xp, 1, 12)),
        top_track: s.nint('top_track', 0),
        sec: s.int('sec', 0),
      };
    }, 0, 4),
    busiest_month: r.int('busiest_month', 1, 12),
    discovery_month: r.opt('discovery_month', (dv, dp) => {
      const d = reader(dv, dp);
      return { month: d.int('month', 1, 12), new_artists: d.int('new_artists', 0) };
    }),
  };
}

function decodeShift(v: unknown, p: string): ExShift {
  const r = reader(v, p);
  return { artist: r.int('artist', 0), h1_share_pct: r.int('h1_share_pct', 0, 100), h2_share_pct: r.int('h2_share_pct', 0, 100) };
}

function decodeFluss(v: unknown, p: string): ExFluss {
  const r = reader(v, p);
  return {
    layers: r.arr('layers', (lv, lp) => {
      const l = reader(lv, lp);
      return {
        artist: l.int('artist', 0),
        values: l.arr('values', nonNegItem, 12, 12),
        y0: l.arr('y0', (x, xp) => num(x, xp), 12, 12),
      };
    }, 3, 8),
    y_min: r.num('y_min'),
    y_max: r.num('y_max'),
    months_elapsed: r.int('months_elapsed', 0, 12),
    loyal: r.sub('loyal', (lv, lp) => {
      const l = reader(lv, lp);
      return { artist: l.int('artist', 0), months: l.int('months', 0, 12) };
    }),
    riser: r.opt('riser', decodeShift),
    fader: r.opt('fader', decodeShift),
    halves_comparable: r.bool('halves_comparable'),
    strohfeuer: r.opt('strohfeuer', (sv, sp) => {
      const s = reader(sv, sp);
      return {
        artist: s.int('artist', 0),
        plays: s.int('plays', 0),
        window_plays: s.int('window_plays', 0),
        share_pct: s.int('share_pct', 0, 100),
        start: s.date('start'),
        end: s.date('end'),
      };
    }),
  };
}

function decodeStar(v: unknown, p: string): ExStar {
  const r = reader(v, p);
  return {
    artist: r.int('artist', 0),
    x: r.num('x'),
    y: r.num('y'),
    plays: r.int('plays', 0),
    sec: r.int('sec', 0),
    first_ever: r.date('first_ever'),
    is_new: r.bool('is_new'),
    discovery_month: r.nint('discovery_month', 1, 12),
    recency: r.num('recency', 0, 1),
    constellation: r.nint('constellation', 0),
  };
}

function decodeSternbild(v: unknown, p: string): ExSternbild {
  const r = reader(v, p);
  return {
    nodes: r.arr('nodes', decodeStar, 0, 60),
    edges: r.arr('edges', (ev, ep) => {
      const e = reader(ev, ep);
      return { a: e.int('a', 0), b: e.int('b', 0), w: e.int('w', 1) };
    }, 0, 150),
    constellations: r.arr('constellations', (cv, cp) => {
      const c = reader(cv, cp);
      return { id: c.int('id', 0), name_artist: c.int('name_artist', 0), members: c.arr('members', nonNegItem) };
    }, 0, 6),
    unique_artists: r.int('unique_artists', 0),
    new_artists: r.int('new_artists', 0),
    new_per_month: r.arr('new_per_month', nonNegItem, 12, 12),
    klangvielfalt: r.int('klangvielfalt', 0, 100),
    top10_share_pct: r.int('top10_share_pct', 0, 100),
    breakout: r.opt('breakout', (bv, bp) => {
      const b = reader(bv, bp);
      return {
        artist: b.int('artist', 0),
        first_local: b.ldt('first_local'),
        first_track: b.int('first_track', 0),
        rank: b.int('rank', 1),
        days_to_top10: b.int('days_to_top10', 0),
      };
    }),
    collaborator: r.opt('collaborator', (cv, cp) => {
      const c = reader(cv, cp);
      return { name: c.str('name'), artist_id: c.str('artist_id'), plays: c.int('plays', 0) };
    }),
  };
}

function decodeAlbum(v: unknown, p: string): ExAlbum {
  const r = reader(v, p);
  return {
    album_id: r.str('album_id'),
    title: r.str('title'),
    artist: r.str('artist'),
    cover: r.nstr('cover'),
    plays: r.int('plays', 0),
    sec: r.int('sec', 0),
    distinct_played: r.int('distinct_played', 0),
    track_count: r.nint('track_count', 0),
    track_count_source: r.opt('track_count_source', (x, xp) => oneOf(x, xp, ['saved', 'deezer'] as const)),
    complete: r.opt('complete', bool),
    release_year: r.nint('release_year'),
    pigment: r.int('pigment', 0, 5),
    top_track: r.int('top_track', 0),
  };
}

function decodePlattenregal(v: unknown, p: string): ExPlattenregal {
  const r = reader(v, p);
  return {
    albums: r.arr('albums', decodeAlbum, 3, 12),
    albums_count: r.int('albums_count', 0),
    complete_count: r.int('complete_count', 0),
    durchgehoert: r.opt('durchgehoert', (dv, dp) => {
      const d = reader(dv, dp);
      return { album: d.int('album', 0), runs: d.int('runs', 1) };
    }),
    era: r.opt('era', (ev, ep) => {
      const e = reader(ev, ep);
      return {
        decades: e.arr('decades', (dv, dp) => {
          const d = reader(dv, dp);
          return { decade: d.int('decade'), albums: d.int('albums', 0) };
        }),
        oldest: e.int('oldest'),
      };
    }),
  };
}

function decodePortrait(v: unknown, p: string): ExPortrait {
  const r = reader(v, p);
  return {
    artist: r.int('artist', 0),
    rank: r.int('rank', 1, 9),
    plays: r.int('plays', 0),
    sec: r.int('sec', 0),
    share_pct: r.int('share_pct', 0, 100),
    distinct_tracks: r.int('distinct_tracks', 0),
    top_track: r.int('top_track', 0),
    first_local: r.ldt('first_local'),
    picture: r.nstr('picture'),
    picture_error: r.nstr('picture_error'),
    frame: r.one('frame', ['gold', 'lack', 'eiche', 'zinn'] as const),
  };
}

function decodeSalon(v: unknown, p: string): ExSalon {
  const r = reader(v, p);
  const artists = r.arr('artists', decodePortrait, 3, 9);
  return { artists, deepest: r.int('deepest', 0, artists.length - 1) };
}

function decodeRelief(v: unknown, p: string): ExRelief {
  const r = reader(v, p);
  const bpmTrack = (bv: unknown, bp: string) => {
    const b = reader(bv, bp);
    return { track: b.int('track', 0), bpm: b.int('bpm', 0) };
  };
  return {
    coverage_pct: r.int('coverage_pct', 0, 100),
    measured_plays: r.int('measured_plays', 0),
    median_bpm: r.int('median_bpm', 0),
    min_bpm: r.int('min_bpm', 0),
    max_bpm: r.int('max_bpm', 0),
    slowest: r.sub('slowest', bpmTrack),
    fastest: r.sub('fastest', bpmTrack),
    grid: r.sub('grid', (gv, gp) => nullableMatrix(gv, gp, 12, 24)),
    counts: r.sub('counts', (cv, cp) => matrix(cv, cp, 12, 24, nonNegItem)),
    dayparts: r.sub('dayparts', (dv, dp) => {
      const d = reader(dv, dp);
      return { morgens: d.nint('morgens'), tags: d.nint('tags'), abends: d.nint('abends'), nachts: d.nint('nachts') };
    }),
    fastest_month: r.nint('fastest_month', 1, 12),
    peak: r.sub('peak', (pv, pp) => {
      const k = reader(pv, pp);
      return { month: k.int('month', 1, 12), hour: k.int('hour', 0, 23), bpm: k.int('bpm', 0) };
    }),
  };
}

function decodeBinge(v: unknown, p: string): ExBinge {
  const r = reader(v, p);
  return { date: r.date('date'), plays: r.int('plays', 0) };
}

function sparseDaily(v: unknown, p: string): number[] {
  const flat = arr(v, p, nonNegItem);
  if (flat.length % 2 !== 0) fail(p, 'must be a flat [day_index, plays, …] list of even length');
  let previous = -1;
  for (let i = 0; i < flat.length; i += 2) {
    if (flat[i] > 365 || flat[i] <= previous) fail(`${p}[${i}]`, 'day indices must ascend within 0..365');
    previous = flat[i];
  }
  return flat;
}

function decodeFiveEntry(v: unknown, p: string): ExFiveEntry {
  const r = reader(v, p);
  return {
    track: r.int('track', 0),
    rank: r.int('rank', 1, 5),
    plays: r.int('plays', 0),
    sec: r.int('sec', 0),
    share_pct: r.int('share_pct', 0, 100),
    first_local: r.ldt('first_local'),
    binge: r.sub('binge', decodeBinge),
    daily: r.sub('daily', sparseDaily),
  };
}

function decodeDieFuenf(v: unknown, p: string): ExDieFuenf {
  const r = reader(v, p);
  const entries = r.arr('entries', decodeFiveEntry, 3, 5);
  entries.forEach((entry, index) => {
    if (entry.rank !== index + 1) fail(`${p}.entries[${index}].rank`, `must be ${index + 1}`);
  });
  const guess = r.arr('guess_ranks', (x, xp) => int(x, xp, 1, entries.length), 3, 3);
  if (!guess.includes(1)) fail(`${p}.guess_ranks`, 'must contain rank 1');
  return { entries, guess_ranks: [guess[0], guess[1], guess[2]] };
}

function decodeOhrwurm(v: unknown, p: string): ExOhrwurm {
  const r = reader(v, p);
  return {
    track: r.int('track', 0),
    plays: r.int('plays', 0),
    sec: r.int('sec', 0),
    share_pct: r.int('share_pct', 0, 100),
    days_played: r.int('days_played', 0),
    first_ever_local: r.ldt('first_ever_local'),
    first_in_year_local: r.ldt('first_in_year_local'),
    last_in_year_local: r.ldt('last_in_year_local'),
    peak_week: r.sub('peak_week', (wv, wp) => {
      const w = reader(wv, wp);
      return { start: w.date('start'), plays: w.int('plays', 0) };
    }),
    longest_pause: r.opt('longest_pause', (pv, pp) => {
      const k = reader(pv, pp);
      return { days: k.int('days', 1), start: k.date('start'), end: k.date('end') };
    }),
    top_hour: r.int('top_hour', 0, 23),
    session_opener_days: r.int('session_opener_days', 0),
    binge: r.sub('binge', decodeBinge),
    outplayed_artists: r.int('outplayed_artists', 0),
    loops: r.int('loops', 0),
    daily: r.sub('daily', sparseDaily),
  };
}

function decodeAxis(v: unknown, p: string): ExAxis {
  const r = reader(v, p);
  return {
    axis: r.one('axis', AXIS_IDS),
    value: r.nint('value', 0, 100),
    raw: r.nnum('raw'),
    raw_label_de: r.str('raw_label_de'),
    raw_label_en: r.str('raw_label_en'),
  };
}

function decodeTrait(v: unknown, p: string): ExTrait {
  const r = reader(v, p);
  return { axis: r.one('axis', AXIS_IDS) as AxisId, text_de: r.str('text_de'), text_en: r.str('text_en') };
}

function decodeSelbstportraet(v: unknown, p: string): ExSelbstportraet {
  const r = reader(v, p);
  const axes = r.arr('axes', decodeAxis, 6, 6);
  axes.forEach((axis, index) => {
    if (axis.axis !== AXIS_IDS[index]) fail(`${p}.axes[${index}].axis`, `must be ${AXIS_IDS[index]}`);
  });
  const traits = r.arr('traits', decodeTrait, 3, 3);
  return {
    axes,
    archetype: r.sub('archetype', (av, ap) => {
      const a = reader(av, ap);
      return {
        id: a.str('id'),
        name_de: a.str('name_de'),
        name_en: a.str('name_en'),
        meaning_de: a.str('meaning_de'),
        meaning_en: a.str('meaning_en'),
        distance: a.num('distance', 0),
      };
    }),
    neighbour: r.sub('neighbour', (nv, np) => {
      const n = reader(nv, np);
      return { id: n.str('id'), name_de: n.str('name_de'), name_en: n.str('name_en'), distance: n.num('distance', 0) };
    }),
    traits: [traits[0], traits[1], traits[2]],
  };
}

function decodeDiagnostics(v: unknown, p: string): ExDiagnostics {
  const r = reader(v, p);
  return {
    tz: r.str('tz'),
    cutoff_local: r.ldt('cutoff_local'),
    signatur_sampled: r.bool('signatur_sampled'),
    plays_per_point: r.num('plays_per_point', 0),
    grisaille_pct: r.int('grisaille_pct', 0, 100),
    covers_considered: r.int('covers_considered', 0),
    covers_failed: r.arr('covers_failed', (cv, cp) => {
      const c = reader(cv, cp);
      return { url: c.str('url'), track: c.nint('track', 0), error: c.str('error') };
    }),
    plays_without_cover: r.int('plays_without_cover', 0),
    artist_pictures_failed: r.arr('artist_pictures_failed', (av, ap) => {
      const a = reader(av, ap);
      return { artist_id: a.str('artist_id'), name: a.str('name'), error: a.str('error') };
    }),
    album_meta_failed: r.arr('album_meta_failed', (av, ap) => {
      const a = reader(av, ap);
      return { album_id: a.str('album_id'), title: a.str('title'), error: a.str('error') };
    }),
    bpm_coverage_pct: r.int('bpm_coverage_pct', 0, 100),
    snapshot: r.sub('snapshot', (sv, sp) => {
      const s = reader(sv, sp);
      return {
        cache_hit: s.bool('cache_hit'),
        built_ms: s.int('built_ms', 0),
        watermark_max_id: s.int('watermark_max_id', 0),
        watermark_count: s.int('watermark_count', 0),
        built_at: s.iso('built_at'),
      };
    }),
  };
}

type OptionalExhibitKey = Exclude<ExhibitId, 'vernissage' | 'erster_ton' | 'finissage'>;

const OPTIONAL_DECODERS: { readonly [K in OptionalExhibitKey]: (v: unknown, p: string) => NonNullable<WrappedExhibition[K]> } = {
  pigment: decodePigmentExhibit,
  bohrkern: decodeBohrkern,
  jahresuhr: decodeJahresuhr,
  webteppich: decodeWebteppich,
  fries: decodeFries,
  fluss: decodeFluss,
  sternbild: decodeSternbild,
  plattenregal: decodePlattenregal,
  salon: decodeSalon,
  relief: decodeRelief,
  die_fuenf: decodeDieFuenf,
  ohrwurm: decodeOhrwurm,
  selbstportraet: decodeSelbstportraet,
};

function checkRef(value: number | null, size: number, path: string): void {
  if (value !== null && (value < 0 || value >= size)) fail(path, `reference ${value} is out of range (0..${size - 1})`);
}

/** Cross-field invariants of the model validator (§3.7). */
function validateInvariants(ex: WrappedExhibition): void {
  ex.exhibits.forEach((state, index) => {
    const path = `exhibits[${index}]`;
    if (state.id !== EXHIBIT_IDS[index]) fail(`${path}.id`, `must be ${EXHIBIT_IDS[index]} at position ${index}`);
    if (state.number !== index + 1) fail(`${path}.number`, `must be ${index + 1}`);
    if (state.hall !== EXHIBIT_HALLS[state.id]) fail(`${path}.hall`, `must be ${String(EXHIBIT_HALLS[state.id])}`);
    const detailNull = state.reason === null && state.detail_de === null && state.detail_en === null;
    const detailSet = state.reason !== null && state.detail_de !== null && state.detail_en !== null;
    if (state.available && !detailNull) fail(`${path}.reason`, 'reason/detail must be null when available');
    if (!state.available && !detailSet) fail(`${path}.reason`, 'reason/detail_de/detail_en are required when unavailable');
    if (state.id === 'vernissage' || state.id === 'erster_ton' || state.id === 'finissage') {
      if (!state.available) fail(`${path}.available`, `${state.id} is always available`);
      return;
    }
    const payload = ex[state.id];
    if (state.available && payload === null) fail(state.id, 'payload is null although the exhibit is available');
    if (!state.available && payload !== null) fail(state.id, 'payload must be null when the exhibit is unavailable');
  });

  const nTracks = ex.tracks.length;
  const nArtists = ex.artists.length;
  const track = (value: number | null, path: string) => checkRef(value, nTracks, path);
  const artist = (value: number | null, path: string) => checkRef(value, nArtists, path);
  const moment = (m: ExMoment | null, path: string) => {
    if (m !== null) track(m.track, `${path}.track`);
  };

  if (ex.calendar.length < 1 || ex.calendar.length > ex.totals.days_in_year) {
    fail('calendar', `must have one cell per elapsed day (1..${ex.totals.days_in_year}, got ${ex.calendar.length})`);
  }
  ex.calendar.forEach((cell, i) => {
    if (cell.day_index !== i) fail(`calendar[${i}].day_index`, `must be ${i}`);
    track(cell.top_track, `calendar[${i}].top_track`);
  });
  ex.months.forEach((month, i) => {
    if (month.month !== i + 1) fail(`months[${i}].month`, `must be ${i + 1}`);
    month.top.forEach((entry, j) => track(entry.track, `months[${i}].top[${j}].track`));
  });
  ex.palette.pigments.forEach((pigment, i) => track(pigment.top_cover_track, `palette.pigments[${i}].top_cover_track`));
  moment(ex.streaks.longest_gap?.comeback ?? null, 'streaks.longest_gap.comeback');
  moment(ex.erster_ton.first, 'erster_ton.first');
  moment(ex.erster_ton.last, 'erster_ton.last');
  moment(ex.finissage.last, 'finissage.last');
  const summary = ex.finissage.summary;
  summary.top_artists.forEach((a, i) => {
    artist(a.artist, `finissage.summary.top_artists[${i}].artist`);
    if (a.rank !== i + 1) fail(`finissage.summary.top_artists[${i}].rank`, `must be ${i + 1}`);
    if ((a.picture === null) === (a.picture_error === null)) {
      fail(`finissage.summary.top_artists[${i}]`, 'exactly one of picture and picture_error must be set');
    }
  });
  summary.top_tracks.forEach((t, i) => {
    track(t.track, `finissage.summary.top_tracks[${i}].track`);
    if (t.rank !== i + 1) fail(`finissage.summary.top_tracks[${i}].rank`, `must be ${i + 1}`);
  });
  if (summary.listening_min !== Math.floor(ex.totals.listening_sec / 60)) {
    fail('finissage.summary.listening_min', `must be ${Math.floor(ex.totals.listening_sec / 60)} (totals.listening_sec / 60)`);
  }
  if (new Set(ex.palette.pigments.map((pg) => pg.plain_de)).size !== ex.palette.pigments.length) {
    fail('palette.pigments', 'plain_de must be unique');
  }
  if (ex.streaks.longest === null) fail('streaks.longest', 'missing although the year has plays');
  ex.pigment?.tiles.forEach((tile, i) => track(tile.track, `pigment.tiles[${i}].track`));
  if (ex.bohrkern) {
    track(ex.bohrkern.heaviest_day.top_track, 'bohrkern.heaviest_day.top_track');
    ex.bohrkern.longest_session?.tracks.forEach((t, i) => track(t, `bohrkern.longest_session.tracks[${i}]`));
    ex.bohrkern.equivalents.forEach((e, i) => track(e.track, `bohrkern.equivalents[${i}].track`));
  }
  if (ex.jahresuhr) {
    const j = ex.jahresuhr;
    j.hour_top_track.forEach((t, i) => track(t, `jahresuhr.hour_top_track[${i}]`));
    moment(j.latest_night, 'jahresuhr.latest_night');
    moment(j.earliest_morning, 'jahresuhr.earliest_morning');
    track(j.weekday_top_track, 'jahresuhr.weekday_top_track');
    track(j.weekend_top_track, 'jahresuhr.weekend_top_track');
  }
  ex.fries?.seasons.forEach((s, i) => track(s.top_track, `fries.seasons[${i}].top_track`));
  if (ex.fluss) {
    const f = ex.fluss;
    f.layers.forEach((l, i) => artist(l.artist, `fluss.layers[${i}].artist`));
    artist(f.loyal.artist, 'fluss.loyal.artist');
    artist(f.riser?.artist ?? null, 'fluss.riser.artist');
    artist(f.fader?.artist ?? null, 'fluss.fader.artist');
    artist(f.strohfeuer?.artist ?? null, 'fluss.strohfeuer.artist');
  }
  if (ex.sternbild) {
    const s = ex.sternbild;
    s.nodes.forEach((n, i) => {
      artist(n.artist, `sternbild.nodes[${i}].artist`);
      checkRef(n.constellation, s.constellations.length, `sternbild.nodes[${i}].constellation`);
    });
    s.edges.forEach((e, i) => {
      checkRef(e.a, s.nodes.length, `sternbild.edges[${i}].a`);
      checkRef(e.b, s.nodes.length, `sternbild.edges[${i}].b`);
    });
    s.constellations.forEach((c, i) => {
      artist(c.name_artist, `sternbild.constellations[${i}].name_artist`);
      c.members.forEach((m, j) => checkRef(m, s.nodes.length, `sternbild.constellations[${i}].members[${j}]`));
    });
    if (s.breakout) {
      artist(s.breakout.artist, 'sternbild.breakout.artist');
      track(s.breakout.first_track, 'sternbild.breakout.first_track');
    }
  }
  if (ex.plattenregal) {
    const pr = ex.plattenregal;
    pr.albums.forEach((a, i) => track(a.top_track, `plattenregal.albums[${i}].top_track`));
    checkRef(pr.durchgehoert?.album ?? null, pr.albums.length, 'plattenregal.durchgehoert.album');
  }
  ex.salon?.artists.forEach((a, i) => {
    artist(a.artist, `salon.artists[${i}].artist`);
    track(a.top_track, `salon.artists[${i}].top_track`);
    if (a.rank !== i + 1) fail(`salon.artists[${i}].rank`, `must be ${i + 1}`);
  });
  if (ex.relief) {
    track(ex.relief.slowest.track, 'relief.slowest.track');
    track(ex.relief.fastest.track, 'relief.fastest.track');
  }
  ex.die_fuenf?.entries.forEach((e, i) => track(e.track, `die_fuenf.entries[${i}].track`));
  if (ex.ohrwurm) track(ex.ohrwurm.track, 'ohrwurm.track');
  ex.diagnostics.covers_failed.forEach((c, i) => track(c.track, `diagnostics.covers_failed[${i}].track`));
}

function decodeSummaryArtist(v: unknown, p: string): ExSummaryArtist {
  const r = reader(v, p);
  return {
    artist: r.int('artist', 0),
    rank: r.int('rank', 1, 5),
    sec: r.int('sec', 0),
    plays: r.int('plays', 1),
    picture: r.nstr('picture'),
    picture_error: r.nstr('picture_error'),
  };
}

function decodeSummaryTrack(v: unknown, p: string): ExSummaryTrack {
  const r = reader(v, p);
  return { track: r.int('track', 0), rank: r.int('rank', 1, 5), plays: r.int('plays', 1), sec: r.int('sec', 0) };
}

function decodeSummary(v: unknown, p: string): ExSummary {
  const r = reader(v, p);
  return {
    listening_min: r.int('listening_min', 0),
    peak_hour: r.int('peak_hour', 0, 23),
    top_artists: r.arr('top_artists', decodeSummaryArtist, 1, 5),
    top_tracks: r.arr('top_tracks', decodeSummaryTrack, 1, 5),
  };
}

function decodeFinissage(v: unknown, p: string): ExFinissage {
  const r = reader(v, p);
  return { last: r.sub('last', decodeMoment), summary: r.sub('summary', decodeSummary) };
}

export function decodeWrappedExhibition(value: unknown): WrappedExhibition {
  const r = reader(value, 'root');
  const schemaVersion = r.int('schema_version');
  if (schemaVersion !== 1) fail('root.schema_version', `must be 1 (got ${schemaVersion})`);
  const root = obj(value, 'root');
  if (!Object.prototype.hasOwnProperty.call(root, 'revision')) throw new ExhibitionRevisionError(null);
  const revision = r.int('revision', 0);
  if (revision < MIN_EXHIBITION_REVISION) throw new ExhibitionRevisionError(revision);
  const unikat = r.str('unikat');
  if (!UNIKAT_RE.test(unikat)) fail('root.unikat', `must be 4 uppercase hex digits (got ${unikat})`);
  const exhibits = r.arr('exhibits', decodeExhibitState, 16, 16);
  const optional = {} as { [K in OptionalExhibitKey]: WrappedExhibition[K] };
  (Object.keys(OPTIONAL_DECODERS) as OptionalExhibitKey[]).forEach((key) => {
    const decode = OPTIONAL_DECODERS[key] as (v: unknown, p: string) => unknown;
    (optional as Record<string, unknown>)[key] = r.opt(key, decode);
  });
  const ex: WrappedExhibition = {
    schema_version: 1,
    revision,
    snapshot_id: r.str('snapshot_id'),
    year: r.int('year', 2000, 9999),
    tz: r.str('tz'),
    edition: r.one('edition', ['vorpremiere', 'jahresausgabe'] as const),
    period_start: r.iso('period_start'),
    period_end: r.iso('period_end'),
    generated_at: r.iso('generated_at'),
    cutoff_local: r.ldt('cutoff_local'),
    unikat,
    seed: r.int('seed', 0, 4294967295),
    user: r.sub('user', (uv, up) => {
      const u = reader(uv, up);
      return { display_name: u.str('display_name'), avatar_url: u.str('avatar_url') };
    }),
    palette: r.sub('palette', decodePalette),
    tempo_clock: r.sub('tempo_clock', (tv, tp) => {
      const t = reader(tv, tp);
      return {
        bpm: t.num('bpm', 40, 220),
        source: t.one('source', ['measured', 'default'] as const),
        coverage_pct: t.int('coverage_pct', 0, 100),
      };
    }),
    totals: r.sub('totals', decodeTotals),
    streaks: r.sub('streaks', (sv, sp) => {
      const s = reader(sv, sp);
      return {
        longest: s.opt('longest', decodeSpan),
        current: s.opt('current', decodeSpan),
        longest_gap: s.opt('longest_gap', decodeGap),
      };
    }),
    tracks: r.arr('tracks', decodeTrack),
    artists: r.arr('artists', decodeArtist),
    calendar: r.arr('calendar', decodeDayCell),
    months: r.arr('months', decodeMonth, 12, 12),
    exhibits,
    vernissage: r.sub('vernissage', decodeVernissage),
    erster_ton: r.sub('erster_ton', decodeErsterTon),
    ...optional,
    finissage: r.sub('finissage', decodeFinissage),
    diagnostics: r.sub('diagnostics', decodeDiagnostics),
  };
  validateInvariants(ex);
  return ex;
}

export function decodeWrappedYears(value: unknown): WrappedYears {
  const r = reader(value, 'years');
  const years = r.arr('years', (v, p) => int(v, p, 2000, 9999));
  for (let i = 1; i < years.length; i += 1) {
    if (years[i] >= years[i - 1]) fail(`years.years[${i}]`, 'years must be strictly descending');
  }
  return { years, current_year: r.int('current_year', 2000, 9999) };
}

/**
 * Turns server-relative image paths (`/api/…`) in `cover`/`picture` fields into absolute URLs on
 * the API origin, so the native renderer can fetch them with the session cookie. Returns a deep
 * copy of the raw JSON value; it never alters anything else.
 */
export function absolutizeExhibitionImageUrls(raw: unknown, apiBase: string): unknown {
  const base = apiBase.replace(/\/+$/u, '');
  if (!/^https:\/\//u.test(base)) throw new Error(`API base must be https for the Hörjahr images (got ${apiBase})`);
  const walk = (value: unknown, key: string | null): unknown => {
    if (Array.isArray(value)) return value.map((entry) => walk(entry, null));
    if (typeof value === 'object' && value !== null) {
      const out: Obj = {};
      for (const [k, v] of Object.entries(value as Obj)) out[k] = walk(v, k);
      return out;
    }
    if ((key === 'cover' || key === 'picture') && typeof value === 'string' && value.startsWith('/')) {
      return `${base}${value}`;
    }
    return value;
  };
  return walk(raw, null);
}

export type { WrappedExhibition, WrappedYears };
// Re-exported for decoder consumers that only need the per-exhibit types.
export type { ExDayCell, ExFiveEntry, ExSession };
