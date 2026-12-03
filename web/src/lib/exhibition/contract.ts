/**
 * Wire contract of `GET /api/me/stats/wrapped/exhibition` („Hörjahr – Die Ausstellung“).
 *
 * The decoder is strict: every field of the binding spec (§3.7) is required, `null`
 * only where the schema says `| None`, and every index reference is range-checked.
 * Any violation throws {@link ExhibitionContractError} naming the JSON path, so a
 * server/client drift surfaces immediately instead of drawing half an exhibit.
 */

export class ExhibitionContractError extends Error {
  readonly path: string;
  constructor(path: string, problem: string) {
    super(`wrapped.${path}: ${problem}`);
    this.name = "ExhibitionContractError";
    this.path = path;
  }
}

/** Minimum payload revision this client draws (additive fields such as `finissage.summary`). */
export const MIN_EXHIBITION_REVISION = 2;

/** The server answered with an exhibition built before the fields this client needs existed. */
export class ExhibitionRevisionError extends ExhibitionContractError {
  constructor(found: number | null) {
    super("revision", `below ${MIN_EXHIBITION_REVISION}`);
    this.name = "ExhibitionRevisionError";
    this.message =
      `Hörjahr: Der Server liefert eine ältere Ausstellung (Revision ${found === null ? "fehlt" : found}); ` +
      "bitte später erneut laden.";
  }
}

type Decoder<T> = (value: unknown, path: string) => T;
type Infer<D> = D extends Decoder<infer T> ? T : never;

function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "string") return `string ${JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value)}`;
  return `${typeof value} ${typeof value === "object" ? "" : String(value)}`.trim();
}

function fail(path: string, problem: string): never {
  throw new ExhibitionContractError(path, problem);
}

// ---------------------------------------------------------------- primitives --

const str: Decoder<string> = (v, p) => (typeof v === "string" ? v : fail(p, `expected string, got ${describe(v)}`));

const bool: Decoder<boolean> = (v, p) => (typeof v === "boolean" ? v : fail(p, `expected boolean, got ${describe(v)}`));

const num: Decoder<number> = (v, p) =>
  typeof v === "number" && Number.isFinite(v) ? v : fail(p, `expected finite number, got ${describe(v)}`);

function numIn(min: number, max: number): Decoder<number> {
  return (v, p) => {
    const n = num(v, p);
    if (n < min || n > max) fail(p, `expected number in [${min}, ${max}], got ${n}`);
    return n;
  };
}

const int: Decoder<number> = (v, p) =>
  typeof v === "number" && Number.isInteger(v) ? v : fail(p, `expected integer, got ${describe(v)}`);

function intIn(min: number, max: number): Decoder<number> {
  return (v, p) => {
    const n = int(v, p);
    if (n < min || n > max) fail(p, `expected integer in [${min}, ${max}], got ${n}`);
    return n;
  };
}

const nonNeg = intIn(0, Number.MAX_SAFE_INTEGER);

function pattern(re: RegExp, label: string): Decoder<string> {
  return (v, p) => {
    const s = str(v, p);
    if (!re.test(s)) fail(p, `expected ${label}, got ${JSON.stringify(s)}`);
    return s;
  };
}

const hex = pattern(/^#[0-9A-F]{6}$/, "uppercase #RRGGBB");
const localDate = pattern(/^\d{4}-\d{2}-\d{2}$/, "local date YYYY-MM-DD");
const localDateTime = pattern(
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/,
  "ISO local datetime with offset",
);
const isoDateTime = pattern(
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/,
  "ISO datetime",
);

function lit<const T extends readonly string[]>(...values: T): Decoder<T[number]> {
  return (v, p) =>
    typeof v === "string" && (values as readonly string[]).includes(v)
      ? (v as T[number])
      : fail(p, `expected one of ${values.join("|")}, got ${describe(v)}`);
}

function nullable<T>(d: Decoder<T>): Decoder<T | null> {
  return (v, p) => (v === null ? null : d(v, p));
}

function arr<T>(d: Decoder<T>, min = 0, max = Number.MAX_SAFE_INTEGER): Decoder<T[]> {
  return (v, p) => {
    if (!Array.isArray(v)) fail(p, `expected array, got ${describe(v)}`);
    if (v.length < min || v.length > max) fail(p, `expected ${min}–${max} items, got ${v.length}`);
    return v.map((item, i) => d(item, `${p}[${i}]`));
  };
}

function fixedArr<T>(d: Decoder<T>, length: number): Decoder<T[]> {
  return arr(d, length, length);
}

function tuple3(d: Decoder<number>): Decoder<[number, number, number]> {
  return (v, p) => {
    const a = fixedArr(d, 3)(v, p);
    return [a[0], a[1], a[2]];
  };
}

type Shape = Record<string, Decoder<unknown>>;
type FromShape<S extends Shape> = { [K in keyof S]: Infer<S[K]> };

function obj<S extends Shape>(shape: S): Decoder<FromShape<S>> {
  return (v, p) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) fail(p, `expected object, got ${describe(v)}`);
    const record = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(shape)) {
      const childPath = p ? `${p}.${key}` : key;
      if (!(key in record)) fail(childPath, "missing field");
      out[key] = shape[key](record[key], childPath);
    }
    return out as FromShape<S>;
  };
}

// ------------------------------------------------------------- reference sink --
// Track/artist refs are collected while decoding and range-checked at the end,
// because the arrays they point into are decoded in the same pass.

type RefKind = "track" | "artist";
let refSink: { kind: RefKind; path: string; value: number }[] | null = null;

function ref(kind: RefKind): Decoder<number> {
  return (v, p) => {
    const n = intIn(0, Number.MAX_SAFE_INTEGER)(v, p);
    if (!refSink) fail(p, "reference decoded outside decodeWrappedExhibition");
    refSink.push({ kind, path: p, value: n });
    return n;
  };
}
const trackRef = ref("track");
const artistRef = ref("artist");

// ------------------------------------------------------------------ literals --

export const EXHIBIT_IDS = [
  "vernissage", "erster_ton", "pigment", "bohrkern", "jahresuhr", "webteppich", "fries",
  "fluss", "sternbild", "plattenregal", "salon", "relief", "die_fuenf", "ohrwurm", "selbstportraet", "finissage",
] as const;
export type ExhibitId = (typeof EXHIBIT_IDS)[number];

export const HALL_IDS = ["saal_1", "saal_2", "saal_3"] as const;
export type HallId = (typeof HALL_IDS)[number];

/** Fixed hall of each exhibit (spec §2); `null` for Vernissage and Finissage. */
export const EXHIBIT_HALL: Record<ExhibitId, HallId | null> = {
  vernissage: null,
  erster_ton: "saal_1", pigment: "saal_1", bohrkern: "saal_1", jahresuhr: "saal_1", webteppich: "saal_1", fries: "saal_1",
  fluss: "saal_2", sternbild: "saal_2", plattenregal: "saal_2", salon: "saal_2",
  relief: "saal_3", die_fuenf: "saal_3", ohrwurm: "saal_3", selbstportraet: "saal_3",
  finissage: null,
};

export const WALL_IDS = ["nacht", "tag", "pigment"] as const;
export type WallId = (typeof WALL_IDS)[number];

const exhibitId = lit(...EXHIBIT_IDS);
const hallId = lit(...HALL_IDS);
const unavailableReason = lit(
  "too_few_plays", "too_few_active_days", "too_few_months", "too_few_artists",
  "too_few_albums", "too_few_tracks", "too_few_edges", "tempo_coverage_low", "no_covers",
);
const pigmentRole = lit("leit", "gegen", "akzent", "tiefe", "licht");
const dayIndex = intIn(0, 365);
const pct = intIn(0, 100);
const pigmentIdx = intIn(0, 5);
const sec = nonNeg;

// ------------------------------------------------------------------- shapes --

const exTrack = obj({
  key: str, deezer_id: str, deezer_ids: arr(str, 1), title: str, artist: str,
  artist_id: str, album: str, album_id: str, cover: nullable(str), duration_sec: sec, pigment: pigmentIdx,
});
const exArtist = obj({ key: str, artist_id: str, name: str, pigment: pigmentIdx });
const exMoment = obj({
  at_local: localDateTime, date: localDate, day_index: dayIndex, minute_of_day: intIn(0, 1439), track: trackRef,
});
const exDayCell = obj({
  day_index: dayIndex, sec, plays: nonNeg, pigment: nullable(pigmentIdx), top_track: nullable(trackRef),
});
const exRankedPlays = obj({ track: trackRef, plays: intIn(1, Number.MAX_SAFE_INTEGER) });
const exMonth = obj({
  month: intIn(1, 12), elapsed: bool, sec, plays: nonNeg, active_days: nonNeg,
  pigment: nullable(pigmentIdx), top: arr(exRankedPlays, 0, 3), new_artists: nonNeg,
});
const exPerWall = obj({ nacht: hex, tag: hex, pigment: hex });
const exWallColors = obj({ bg: hex, ink: hex, muted: hex, grisaille: hex });
const exWalls = obj({ nacht: exWallColors, tag: exWallColors, pigment: exWallColors });
const exPigment = obj({
  idx: intIn(0, 4), role: pigmentRole, pigment_id: str, name_de: str, name_en: str,
  plain_de: str, plain_en: str, hex, oklch: tuple3(num), on_wall: exPerWall, text: exPerWall, clamped: bool,
  share: numIn(0, 1), share_pct: pct, dominant_month: nullable(intIn(1, 12)), top_cover_track: nullable(trackRef),
});
const exPalette = obj({
  source: lit("covers", "monochrome"), default_wall: lit("nacht", "tag"), walls: exWalls,
  gold: fixedArr(hex, 3), pigments: fixedArr(exPigment, 5), covers_sampled: nonNeg,
});
const exTempoClock = obj({ bpm: numIn(40, 220), source: lit("measured", "default"), coverage_pct: pct });
const exTotals = obj({
  play_count: nonNeg, listening_sec: sec, unique_recordings: nonNeg, unique_artists: nonNeg, unique_albums: nonNeg,
  new_artists: nonNeg, active_days: nonNeg, total_days: nonNeg, days_in_year: intIn(365, 366), avg_active_day_sec: sec,
  sessions: nonNeg, avg_session_sec: sec, sessions_over_3h: nonNeg, jan1_weekday: intIn(0, 6),
});
const spanShape = { days: nonNeg, start: localDate, end: localDate, start_index: dayIndex, end_index: dayIndex };
const exSpan = obj(spanShape);
const exGap = obj({ ...spanShape, comeback: exMoment });
const exStreaks = obj({ longest: nullable(exSpan), current: nullable(exSpan), longest_gap: nullable(exGap) });
const exhibitState = obj({
  id: exhibitId, number: intIn(1, 16), hall: nullable(hallId), available: bool,
  reason: nullable(unavailableReason), detail_de: nullable(str), detail_en: nullable(str),
});

const exVernissage = obj({
  points: arr(int), point_count: nonNeg, sampled: bool, plays_per_point: num, grisaille_pct: pct,
});
const exLike = obj({
  at_local: localDateTime, date: localDate, deezer_id: str, title: str, artist: str, cover: nullable(str),
});
const exErsterTon = obj({
  first: exMoment, first_track_plays_in_year: nonNeg, last: exMoment, first_is_last: bool, first_like: nullable(exLike),
});
const exTile = obj({ track: trackRef, sec, pigment: intIn(0, 4) });
const exPigmentExhibit = obj({ tiles: arr(exTile, 1, 50) });
const exDay = obj({ date: localDate, day_index: dayIndex, sec, plays: nonNeg, top_track: trackRef });
const exSession = obj({
  start_local: localDateTime, end_local: localDateTime, date: localDate, duration_sec: sec,
  track_count: nonNeg, tracks: arr(trackRef, 0, 60),
});
const exEquivalent = obj({
  kind: lit("top_track_loops", "top_album_runs"), times: intIn(1, Number.MAX_SAFE_INTEGER), unit_sec: sec,
  track: nullable(trackRef), album_title: nullable(str), album_artist: nullable(str),
});
const exBohrkern = obj({ heaviest_day: exDay, longest_session: nullable(exSession), equivalents: arr(exEquivalent, 0, 2) });
const exJahresuhr = obj({
  matrix: fixedArr(fixedArr(sec, 24), 12), hour_top_track: fixedArr(nullable(trackRef), 24), peak_hour: intIn(0, 23),
  night_share_pct: pct, weekend_share_pct: pct, latest_night: nullable(exMoment), earliest_morning: nullable(exMoment),
  weekday_top_track: nullable(trackRef), weekend_top_track: nullable(trackRef),
});
const exWebteppich = obj({ busiest_month: obj({ month: intIn(1, 12), active_days: nonNeg }), weeks: intIn(1, 60) });
const exSeason = obj({
  season: lit("winter", "fruehling", "sommer", "herbst"), months: arr(intIn(1, 12), 1, 3), top_track: nullable(trackRef), sec,
});
const exFries = obj({
  seasons: arr(exSeason, 0, 4), busiest_month: intIn(1, 12),
  discovery_month: nullable(obj({ month: intIn(1, 12), new_artists: nonNeg })),
});
const exLayer = obj({ artist: artistRef, values: fixedArr(nonNeg, 12), y0: fixedArr(num, 12) });
const exShift = obj({ artist: artistRef, h1_share_pct: pct, h2_share_pct: pct });
const exStrohfeuer = obj({
  artist: artistRef, plays: nonNeg, window_plays: nonNeg, share_pct: pct, start: localDate, end: localDate,
});
const exFluss = obj({
  layers: arr(exLayer, 3, 8), y_min: num, y_max: num, months_elapsed: intIn(0, 12),
  loyal: obj({ artist: artistRef, months: intIn(0, 12) }), riser: nullable(exShift), fader: nullable(exShift),
  halves_comparable: bool, strohfeuer: nullable(exStrohfeuer),
});
const exStar = obj({
  artist: artistRef, x: num, y: num, plays: nonNeg, sec, first_ever: localDate, is_new: bool,
  discovery_month: nullable(intIn(1, 12)), recency: numIn(0, 1), constellation: nullable(nonNeg),
});
const exEdge = obj({ a: nonNeg, b: nonNeg, w: nonNeg });
const exConstellation = obj({ id: nonNeg, name_artist: artistRef, members: arr(nonNeg) });
const exBreakout = obj({
  artist: artistRef, first_local: localDateTime, first_track: trackRef, rank: intIn(1, 10), days_to_top10: nonNeg,
});
const exCollaborator = obj({ name: str, artist_id: str, plays: nonNeg });
const exSternbild = obj({
  nodes: arr(exStar, 0, 60), edges: arr(exEdge, 0, 150), constellations: arr(exConstellation, 0, 6),
  unique_artists: nonNeg, new_artists: nonNeg, new_per_month: fixedArr(nonNeg, 12), klangvielfalt: pct,
  top10_share_pct: pct, breakout: nullable(exBreakout), collaborator: nullable(exCollaborator),
});
const exAlbum = obj({
  album_id: str, title: str, artist: str, cover: nullable(str), plays: nonNeg, sec, distinct_played: nonNeg,
  track_count: nullable(nonNeg), track_count_source: nullable(lit("saved", "deezer")), complete: nullable(bool),
  release_year: nullable(int), pigment: pigmentIdx, top_track: trackRef,
});
const exPlattenregal = obj({
  albums: arr(exAlbum, 3, 12), albums_count: nonNeg, complete_count: nonNeg,
  durchgehoert: nullable(obj({ album: nonNeg, runs: nonNeg })),
  era: nullable(obj({ decades: arr(obj({ decade: int, albums: nonNeg })), oldest: int })),
});
const exPortrait = obj({
  artist: artistRef, rank: intIn(1, 9), plays: nonNeg, sec, share_pct: pct, distinct_tracks: nonNeg,
  top_track: trackRef, first_local: localDateTime, picture: nullable(str), picture_error: nullable(str),
  frame: lit("gold", "lack", "eiche", "zinn"),
});
const exSalon = obj({ artists: arr(exPortrait, 3, 9), deepest: nonNeg });
const exBpmTrack = obj({ track: trackRef, bpm: int });
const exRelief = obj({
  coverage_pct: pct, measured_plays: nonNeg, median_bpm: int, min_bpm: int, max_bpm: int,
  slowest: exBpmTrack, fastest: exBpmTrack, grid: fixedArr(fixedArr(nullable(num), 24), 12),
  counts: fixedArr(fixedArr(nonNeg, 24), 12),
  dayparts: obj({ morgens: nullable(int), tags: nullable(int), abends: nullable(int), nachts: nullable(int) }),
  fastest_month: nullable(intIn(1, 12)), peak: obj({ month: intIn(1, 12), hour: intIn(0, 23), bpm: int }),
});
const exBinge = obj({ date: localDate, plays: nonNeg });
const exFiveEntry = obj({
  track: trackRef, rank: intIn(1, 5), plays: nonNeg, sec, share_pct: pct, first_local: localDateTime,
  binge: exBinge, daily: arr(nonNeg),
});
const exDieFuenf = obj({ entries: arr(exFiveEntry, 3, 5), guess_ranks: fixedArr(intIn(1, 5), 3) });
const exOhrwurm = obj({
  track: trackRef, plays: nonNeg, sec, share_pct: pct, days_played: nonNeg,
  first_ever_local: localDateTime, first_in_year_local: localDateTime, last_in_year_local: localDateTime,
  peak_week: obj({ start: localDate, plays: nonNeg }),
  longest_pause: nullable(obj({ days: nonNeg, start: localDate, end: localDate })),
  top_hour: intIn(0, 23), session_opener_days: nonNeg, binge: exBinge, outplayed_artists: nonNeg, loops: nonNeg,
  daily: arr(nonNeg),
});
export const AXIS_IDS = ["nacht", "treue", "entdeckung", "vielfalt", "tempo", "wochenende"] as const;
export type AxisId = (typeof AXIS_IDS)[number];
const axisId = lit(...AXIS_IDS);
const exSelbstportraet = obj({
  axes: fixedArr(obj({
    axis: axisId, value: nullable(pct), raw: nullable(num), raw_label_de: str, raw_label_en: str,
  }), 6),
  archetype: obj({
    id: str, name_de: str, name_en: str, meaning_de: str, meaning_en: str, distance: num,
  }),
  neighbour: obj({ id: str, name_de: str, name_en: str, distance: num }),
  traits: fixedArr(obj({ axis: axisId, text_de: str, text_en: str }), 3),
});
const exSummaryArtist = obj({
  artist: artistRef, rank: intIn(1, 5), sec, plays: nonNeg, picture: nullable(str), picture_error: nullable(str),
});
const exSummaryTrack = obj({ track: trackRef, rank: intIn(1, 5), plays: nonNeg, sec });
const exSummary = obj({
  listening_min: nonNeg, peak_hour: intIn(0, 23),
  top_artists: arr(exSummaryArtist, 1, 5), top_tracks: arr(exSummaryTrack, 1, 5),
});
const exFinissage = obj({ last: exMoment, summary: exSummary });

const exDiagnostics = obj({
  tz: str, cutoff_local: localDateTime, signatur_sampled: bool, plays_per_point: num, grisaille_pct: pct,
  covers_considered: nonNeg,
  covers_failed: arr(obj({ url: str, track: nullable(trackRef), error: str })),
  plays_without_cover: nonNeg,
  artist_pictures_failed: arr(obj({ artist_id: str, name: str, error: str })),
  album_meta_failed: arr(obj({ album_id: str, title: str, error: str })),
  bpm_coverage_pct: pct,
  snapshot: obj({
    cache_hit: bool, built_ms: nonNeg, watermark_max_id: nonNeg, watermark_count: nonNeg, built_at: isoDateTime,
  }),
});

const wrappedExhibitionShape = obj({
  schema_version: (v: unknown, p: string) => (v === 1 ? (1 as const) : fail(p, `expected 1, got ${describe(v)}`)),
  revision: intIn(MIN_EXHIBITION_REVISION, 9999),
  snapshot_id: str,
  year: intIn(2000, 9999),
  tz: str,
  edition: lit("vorpremiere", "jahresausgabe"),
  period_start: isoDateTime,
  period_end: isoDateTime,
  generated_at: isoDateTime,
  cutoff_local: localDateTime,
  unikat: pattern(/^[0-9A-F]{4}$/, "4 uppercase hex digits"),
  seed: intIn(0, 4294967295),
  user: obj({ display_name: str, avatar_url: str }),
  palette: exPalette,
  tempo_clock: exTempoClock,
  totals: exTotals,
  streaks: exStreaks,
  tracks: arr(exTrack),
  artists: arr(exArtist),
  calendar: arr(exDayCell),
  months: fixedArr(exMonth, 12),
  exhibits: fixedArr(exhibitState, 16),
  vernissage: exVernissage,
  erster_ton: exErsterTon,
  pigment: nullable(exPigmentExhibit),
  bohrkern: nullable(exBohrkern),
  jahresuhr: nullable(exJahresuhr),
  webteppich: nullable(exWebteppich),
  fries: nullable(exFries),
  fluss: nullable(exFluss),
  sternbild: nullable(exSternbild),
  plattenregal: nullable(exPlattenregal),
  salon: nullable(exSalon),
  relief: nullable(exRelief),
  die_fuenf: nullable(exDieFuenf),
  ohrwurm: nullable(exOhrwurm),
  selbstportraet: nullable(exSelbstportraet),
  finissage: exFinissage,
  diagnostics: exDiagnostics,
});

export type WrappedExhibition = Infer<typeof wrappedExhibitionShape>;
export type ExTrack = Infer<typeof exTrack>;
export type ExArtist = Infer<typeof exArtist>;
export type ExMoment = Infer<typeof exMoment>;
export type ExDayCell = Infer<typeof exDayCell>;
export type ExMonth = Infer<typeof exMonth>;
export type ExPigment = Infer<typeof exPigment>;
export type ExPalette = Infer<typeof exPalette>;
export type ExWallColors = Infer<typeof exWallColors>;
export type ExhibitState = Infer<typeof exhibitState>;
export type ExSpan = Infer<typeof exSpan>;
export type ExVernissage = Infer<typeof exVernissage>;
export type ExErsterTon = Infer<typeof exErsterTon>;
export type ExPigmentExhibit = Infer<typeof exPigmentExhibit>;
export type ExBohrkern = Infer<typeof exBohrkern>;
export type ExJahresuhr = Infer<typeof exJahresuhr>;
export type ExWebteppich = Infer<typeof exWebteppich>;
export type ExFries = Infer<typeof exFries>;
export type ExFluss = Infer<typeof exFluss>;
export type ExLayer = Infer<typeof exLayer>;
export type ExSternbild = Infer<typeof exSternbild>;
export type ExStar = Infer<typeof exStar>;
export type ExPlattenregal = Infer<typeof exPlattenregal>;
export type ExAlbum = Infer<typeof exAlbum>;
export type ExSalon = Infer<typeof exSalon>;
export type ExPortrait = Infer<typeof exPortrait>;
export type ExRelief = Infer<typeof exRelief>;
export type ExDieFuenf = Infer<typeof exDieFuenf>;
export type ExFiveEntry = Infer<typeof exFiveEntry>;
export type ExOhrwurm = Infer<typeof exOhrwurm>;
export type ExSelbstportraet = Infer<typeof exSelbstportraet>;
export type ExFinissage = Infer<typeof exFinissage>;
export type ExSummary = Infer<typeof exSummary>;
export type ExSummaryArtist = Infer<typeof exSummaryArtist>;
export type ExSummaryTrack = Infer<typeof exSummaryTrack>;
export type ExDiagnostics = Infer<typeof exDiagnostics>;

/** Exhibits whose payload is optional (`null` iff `available === false`). */
export const OPTIONAL_EXHIBITS = [
  "pigment", "bohrkern", "jahresuhr", "webteppich", "fries", "fluss", "sternbild",
  "plattenregal", "salon", "relief", "die_fuenf", "ohrwurm", "selbstportraet",
] as const satisfies readonly ExhibitId[];

const ALWAYS_AVAILABLE: readonly ExhibitId[] = ["vernissage", "erster_ton", "finissage"];

const WrappedYearsDecoder = obj({ years: arr(intIn(2000, 9999)), current_year: intIn(2000, 9999) });
export type WrappedYears = Infer<typeof WrappedYearsDecoder>;

export function decodeWrappedYears(raw: unknown): WrappedYears {
  refSink = null;
  const years = WrappedYearsDecoder(raw, "years_response");
  for (let i = 1; i < years.years.length; i++) {
    if (years.years[i] >= years.years[i - 1]) {
      fail(`years_response.years[${i}]`, "years must be strictly descending");
    }
  }
  return years;
}

// ------------------------------------------------------------- invariants --

function checkShapeInvariants(d: WrappedExhibition): void {
  d.exhibits.forEach((state, i) => {
    const path = `exhibits[${i}]`;
    if (state.id !== EXHIBIT_IDS[i]) fail(`${path}.id`, `expected ${EXHIBIT_IDS[i]} at position ${i}, got ${state.id}`);
    if (state.number !== i + 1) fail(`${path}.number`, `expected ${i + 1}, got ${state.number}`);
    if (state.hall !== EXHIBIT_HALL[state.id]) {
      fail(`${path}.hall`, `expected ${String(EXHIBIT_HALL[state.id])}, got ${String(state.hall)}`);
    }
    const reasonFields = [state.reason, state.detail_de, state.detail_en];
    if (state.available && reasonFields.some((f) => f !== null)) {
      fail(path, "available exhibit must have reason/detail_de/detail_en = null");
    }
    if (!state.available && reasonFields.some((f) => f === null)) {
      fail(path, "unavailable exhibit needs reason, detail_de and detail_en");
    }
    if (!state.available && ALWAYS_AVAILABLE.includes(state.id)) {
      fail(`${path}.available`, `${state.id} is always available`);
    }
  });
  for (const id of OPTIONAL_EXHIBITS) {
    const state = d.exhibits[EXHIBIT_IDS.indexOf(id)];
    const payload = d[id];
    if (state.available && payload === null) fail(id, "payload is null although the exhibit is available");
    if (!state.available && payload !== null) fail(id, "payload is present although the exhibit is unavailable");
  }
  d.months.forEach((m, i) => {
    if (m.month !== i + 1) fail(`months[${i}].month`, `expected ${i + 1}, got ${m.month}`);
  });
  d.calendar.forEach((cell, i) => {
    if (cell.day_index !== i) fail(`calendar[${i}].day_index`, `expected ${i}, got ${cell.day_index}`);
  });
  d.palette.pigments.forEach((pig, i) => {
    if (pig.idx !== i) fail(`palette.pigments[${i}].idx`, `expected ${i}, got ${pig.idx}`);
  });
  const vp = d.vernissage;
  if (vp.points.length !== vp.point_count * 4) {
    fail("vernissage.points", `expected ${vp.point_count * 4} ints (4 per point), got ${vp.points.length}`);
  }
  for (let j = 0; j < vp.point_count; j++) {
    const pig = vp.points[j * 4 + 2];
    const weight = vp.points[j * 4 + 3];
    if (pig < 0 || pig > 5) fail(`vernissage.points[${j * 4 + 2}]`, `pigment must be 0..5, got ${pig}`);
    if (weight < 0 || weight > 3) fail(`vernissage.points[${j * 4 + 3}]`, `weight must be 0..3, got ${weight}`);
    if (vp.points[j * 4 + 1] < 0 || vp.points[j * 4 + 1] > 1439) {
      fail(`vernissage.points[${j * 4 + 1}]`, `minute_of_day must be 0..1439`);
    }
  }
  if (d.sternbild) {
    const n = d.sternbild.nodes.length;
    d.sternbild.edges.forEach((e, i) => {
      if (e.a >= n) fail(`sternbild.edges[${i}].a`, `node index ${e.a} out of range (${n} nodes)`);
      if (e.b >= n) fail(`sternbild.edges[${i}].b`, `node index ${e.b} out of range (${n} nodes)`);
    });
    d.sternbild.constellations.forEach((c, i) =>
      c.members.forEach((m, j) => {
        if (m >= n) fail(`sternbild.constellations[${i}].members[${j}]`, `node index ${m} out of range (${n} nodes)`);
      }),
    );
  }
  if (d.plattenregal?.durchgehoert && d.plattenregal.durchgehoert.album >= d.plattenregal.albums.length) {
    fail("plattenregal.durchgehoert.album", `album index out of range (${d.plattenregal.albums.length} albums)`);
  }
  if (d.salon && d.salon.deepest >= d.salon.artists.length) {
    fail("salon.deepest", `index ${d.salon.deepest} out of range (${d.salon.artists.length} portraits)`);
  }
  if (d.die_fuenf) {
    const n = d.die_fuenf.entries.length;
    d.die_fuenf.guess_ranks.forEach((r, i) => {
      if (r > n) fail(`die_fuenf.guess_ranks[${i}]`, `rank ${r} exceeds ${n} entries`);
    });
    d.die_fuenf.entries.forEach((e, i) => {
      if (e.daily.length % 2 !== 0) fail(`die_fuenf.entries[${i}].daily`, "flat [day_index, plays] list must have even length");
    });
  }
  if (d.ohrwurm && d.ohrwurm.daily.length % 2 !== 0) fail("ohrwurm.daily", "flat [day_index, plays] list must have even length");
  const summary = d.finissage.summary;
  summary.top_artists.forEach((a, i) => {
    const path = `finissage.summary.top_artists[${i}]`;
    if (a.rank !== i + 1) fail(`${path}.rank`, `expected ${i + 1}, got ${a.rank}`);
    if ((a.picture === null) === (a.picture_error === null)) {
      fail(path, "exactly one of picture and picture_error must be set");
    }
  });
  summary.top_tracks.forEach((t, i) => {
    if (t.rank !== i + 1) fail(`finissage.summary.top_tracks[${i}].rank`, `expected ${i + 1}, got ${t.rank}`);
  });
  if (summary.listening_min !== Math.floor(d.totals.listening_sec / 60)) {
    fail("finissage.summary.listening_min", `expected ${Math.floor(d.totals.listening_sec / 60)}, got ${summary.listening_min}`);
  }
  if (new Set(d.palette.pigments.map((p) => p.plain_de)).size !== d.palette.pigments.length) {
    fail("palette.pigments", "plain_de must be unique");
  }
  if (d.streaks.longest === null) fail("streaks.longest", "missing although the year has plays");
  if (d.fluss) {
    const k = d.fluss.layers.length;
    if (d.fluss.y_max < d.fluss.y_min) fail("fluss.y_max", `must be ≥ y_min (${d.fluss.y_min})`);
    if (k < 3) fail("fluss.layers", "needs at least 3 layers");
  }
}

/** Strict decoder for the exhibition payload; throws {@link ExhibitionContractError}. */
export function decodeWrappedExhibition(raw: unknown): WrappedExhibition {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const revision = (raw as Record<string, unknown>).revision;
    if (revision === undefined) throw new ExhibitionRevisionError(null);
    if (typeof revision === "number" && revision < MIN_EXHIBITION_REVISION) throw new ExhibitionRevisionError(revision);
  }
  refSink = [];
  try {
    const decoded = wrappedExhibitionShape(raw, "");
    const counts: Record<RefKind, number> = { track: decoded.tracks.length, artist: decoded.artists.length };
    for (const r of refSink) {
      if (r.value >= counts[r.kind]) {
        fail(r.path, `${r.kind} index ${r.value} out of range (${counts[r.kind]} ${r.kind}s)`);
      }
    }
    checkShapeInvariants(decoded);
    return decoded;
  } finally {
    refSink = null;
  }
}

export function getExhibitState(data: WrappedExhibition, id: ExhibitId): ExhibitState {
  return data.exhibits[EXHIBIT_IDS.indexOf(id)];
}
