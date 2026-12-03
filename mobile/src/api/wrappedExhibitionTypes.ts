/**
 * Wire types of `GET /api/me/stats/wrapped/exhibition` („Hörjahr – Die Ausstellung“).
 *
 * Hand-written mirror of the API schema `WrappedExhibition` (schema_version 1). Field names stay
 * snake_case exactly as on the wire; the strict decoder lives in
 * `src/data/mappers/wrappedExhibition.ts`. Track/artist references are indices into
 * `WrappedExhibition.tracks` / `.artists`.
 */

export const EXHIBIT_IDS = [
  'vernissage',
  'erster_ton',
  'pigment',
  'bohrkern',
  'jahresuhr',
  'webteppich',
  'fries',
  'fluss',
  'sternbild',
  'plattenregal',
  'salon',
  'relief',
  'die_fuenf',
  'ohrwurm',
  'selbstportraet',
  'finissage',
] as const;
export type ExhibitId = (typeof EXHIBIT_IDS)[number];

export const HALL_IDS = ['saal_1', 'saal_2', 'saal_3'] as const;
export type HallId = (typeof HALL_IDS)[number];

/** Hall of each exhibit in §2 order (null = Vernissage/Finissage, outside the halls). */
export const EXHIBIT_HALLS: Readonly<Record<ExhibitId, HallId | null>> = {
  vernissage: null,
  erster_ton: 'saal_1',
  pigment: 'saal_1',
  bohrkern: 'saal_1',
  jahresuhr: 'saal_1',
  webteppich: 'saal_1',
  fries: 'saal_1',
  fluss: 'saal_2',
  sternbild: 'saal_2',
  plattenregal: 'saal_2',
  salon: 'saal_2',
  relief: 'saal_3',
  die_fuenf: 'saal_3',
  ohrwurm: 'saal_3',
  selbstportraet: 'saal_3',
  finissage: null,
};

export const UNAVAILABLE_REASONS = [
  'too_few_plays',
  'too_few_active_days',
  'too_few_months',
  'too_few_artists',
  'too_few_albums',
  'too_few_tracks',
  'too_few_edges',
  'tempo_coverage_low',
  'no_covers',
] as const;
export type UnavailableReason = (typeof UNAVAILABLE_REASONS)[number];

export const WALL_IDS = ['nacht', 'tag', 'pigment'] as const;
export type WallId = (typeof WALL_IDS)[number];

export const PIGMENT_ROLES = ['leit', 'gegen', 'akzent', 'tiefe', 'licht'] as const;
export type PigmentRole = (typeof PIGMENT_ROLES)[number];

export const AXIS_IDS = ['nacht', 'treue', 'entdeckung', 'vielfalt', 'tempo', 'wochenende'] as const;
export type AxisId = (typeof AXIS_IDS)[number];

export type SeasonId = 'winter' | 'fruehling' | 'sommer' | 'herbst';
export type FrameStyle = 'gold' | 'lack' | 'eiche' | 'zinn';

export interface ExTrack {
  key: string;
  deezer_id: string;
  deezer_ids: string[];
  title: string;
  artist: string;
  artist_id: string;
  album: string;
  album_id: string;
  cover: string | null;
  duration_sec: number;
  /** 0..4 palette pigment, 5 = Grisaille (cover not measured). */
  pigment: number;
}

export interface ExArtist {
  key: string;
  artist_id: string;
  name: string;
  pigment: number;
}

export interface ExMoment {
  at_local: string;
  date: string;
  day_index: number;
  minute_of_day: number;
  track: number;
}

export interface ExDayCell {
  day_index: number;
  sec: number;
  plays: number;
  pigment: number | null;
  top_track: number | null;
}

export interface ExRankedPlays {
  track: number;
  plays: number;
}

export interface ExMonth {
  month: number;
  elapsed: boolean;
  sec: number;
  plays: number;
  active_days: number;
  pigment: number | null;
  top: ExRankedPlays[];
  new_artists: number;
}

export interface ExPerWall {
  nacht: string;
  tag: string;
  pigment: string;
}

export interface ExWallColors {
  bg: string;
  ink: string;
  muted: string;
  grisaille: string;
}

export interface ExWalls {
  nacht: ExWallColors;
  tag: ExWallColors;
  pigment: ExWallColors;
}

export interface ExPigment {
  idx: number;
  role: PigmentRole;
  pigment_id: string;
  name_de: string;
  name_en: string;
  /** Everyday colour word („Blau“, „Hellblau“), unique across the five pigments (revision 2). */
  plain_de: string;
  plain_en: string;
  hex: string;
  oklch: [number, number, number];
  on_wall: ExPerWall;
  text: ExPerWall;
  clamped: boolean;
  share: number;
  share_pct: number;
  dominant_month: number | null;
  top_cover_track: number | null;
}

export interface ExPalette {
  source: 'covers' | 'monochrome';
  default_wall: 'nacht' | 'tag';
  walls: ExWalls;
  gold: [string, string, string];
  pigments: ExPigment[];
  covers_sampled: number;
}

export interface ExTempoClock {
  bpm: number;
  source: 'measured' | 'default';
  coverage_pct: number;
}

export interface ExTotals {
  play_count: number;
  listening_sec: number;
  unique_recordings: number;
  unique_artists: number;
  unique_albums: number;
  new_artists: number;
  active_days: number;
  total_days: number;
  days_in_year: number;
  avg_active_day_sec: number;
  sessions: number;
  avg_session_sec: number;
  sessions_over_3h: number;
  jan1_weekday: number;
}

export interface ExSpan {
  days: number;
  start: string;
  end: string;
  start_index: number;
  end_index: number;
}

export interface ExGap extends ExSpan {
  comeback: ExMoment;
}

export interface ExStreaks {
  longest: ExSpan | null;
  current: ExSpan | null;
  longest_gap: ExGap | null;
}

export interface ExhibitState {
  id: ExhibitId;
  number: number;
  hall: HallId | null;
  available: boolean;
  reason: UnavailableReason | null;
  detail_de: string | null;
  detail_en: string | null;
}

export interface ExVernissage {
  /** Flat list, 4 ints per point: [day_index, minute_of_day, pigment(0..5), weight]. */
  points: number[];
  point_count: number;
  sampled: boolean;
  plays_per_point: number;
  grisaille_pct: number;
}

export interface ExLike {
  at_local: string;
  date: string;
  deezer_id: string;
  title: string;
  artist: string;
  cover: string | null;
}

export interface ExErsterTon {
  first: ExMoment;
  first_track_plays_in_year: number;
  last: ExMoment;
  first_is_last: boolean;
  first_like: ExLike | null;
}

export interface ExTile {
  track: number;
  sec: number;
  pigment: number;
}

export interface ExPigmentExhibit {
  tiles: ExTile[];
}

export interface ExDay {
  date: string;
  day_index: number;
  sec: number;
  plays: number;
  top_track: number;
}

export interface ExSession {
  start_local: string;
  end_local: string;
  date: string;
  duration_sec: number;
  track_count: number;
  tracks: number[];
}

export interface ExEquivalent {
  kind: 'top_track_loops' | 'top_album_runs';
  times: number;
  unit_sec: number;
  track: number | null;
  album_title: string | null;
  album_artist: string | null;
}

export interface ExBohrkern {
  heaviest_day: ExDay;
  longest_session: ExSession | null;
  equivalents: ExEquivalent[];
}

export interface ExJahresuhr {
  /** 12×24 seconds. */
  matrix: number[][];
  hour_top_track: (number | null)[];
  peak_hour: number;
  night_share_pct: number;
  weekend_share_pct: number;
  latest_night: ExMoment | null;
  earliest_morning: ExMoment | null;
  weekday_top_track: number | null;
  weekend_top_track: number | null;
}

export interface ExWebteppich {
  busiest_month: { month: number; active_days: number };
  weeks: number;
}

export interface ExSeason {
  season: SeasonId;
  months: number[];
  top_track: number | null;
  sec: number;
}

export interface ExFries {
  seasons: ExSeason[];
  busiest_month: number;
  discovery_month: { month: number; new_artists: number } | null;
}

export interface ExLayer {
  artist: number;
  values: number[];
  y0: number[];
}

export interface ExShift {
  artist: number;
  h1_share_pct: number;
  h2_share_pct: number;
}

export interface ExStrohfeuer {
  artist: number;
  plays: number;
  window_plays: number;
  share_pct: number;
  start: string;
  end: string;
}

export interface ExFluss {
  layers: ExLayer[];
  y_min: number;
  y_max: number;
  months_elapsed: number;
  loyal: { artist: number; months: number };
  riser: ExShift | null;
  fader: ExShift | null;
  halves_comparable: boolean;
  strohfeuer: ExStrohfeuer | null;
}

export interface ExStar {
  artist: number;
  x: number;
  y: number;
  plays: number;
  sec: number;
  first_ever: string;
  is_new: boolean;
  discovery_month: number | null;
  recency: number;
  constellation: number | null;
}

export interface ExEdge {
  a: number;
  b: number;
  w: number;
}

export interface ExConstellation {
  id: number;
  name_artist: number;
  members: number[];
}

export interface ExBreakout {
  artist: number;
  first_local: string;
  first_track: number;
  rank: number;
  days_to_top10: number;
}

export interface ExCollaborator {
  name: string;
  artist_id: string;
  plays: number;
}

export interface ExSternbild {
  nodes: ExStar[];
  edges: ExEdge[];
  constellations: ExConstellation[];
  unique_artists: number;
  new_artists: number;
  new_per_month: number[];
  klangvielfalt: number;
  top10_share_pct: number;
  breakout: ExBreakout | null;
  collaborator: ExCollaborator | null;
}

export interface ExAlbum {
  album_id: string;
  title: string;
  artist: string;
  cover: string | null;
  plays: number;
  sec: number;
  distinct_played: number;
  track_count: number | null;
  track_count_source: 'saved' | 'deezer' | null;
  complete: boolean | null;
  release_year: number | null;
  pigment: number;
  top_track: number;
}

export interface ExPlattenregal {
  albums: ExAlbum[];
  albums_count: number;
  complete_count: number;
  durchgehoert: { album: number; runs: number } | null;
  era: { decades: { decade: number; albums: number }[]; oldest: number } | null;
}

export interface ExPortrait {
  artist: number;
  rank: number;
  plays: number;
  sec: number;
  share_pct: number;
  distinct_tracks: number;
  top_track: number;
  first_local: string;
  picture: string | null;
  picture_error: string | null;
  frame: FrameStyle;
}

export interface ExSalon {
  artists: ExPortrait[];
  deepest: number;
}

export interface ExBpmTrack {
  track: number;
  bpm: number;
}

export interface ExDayparts {
  morgens: number | null;
  tags: number | null;
  abends: number | null;
  nachts: number | null;
}

export interface ExRelief {
  coverage_pct: number;
  measured_plays: number;
  median_bpm: number;
  min_bpm: number;
  max_bpm: number;
  slowest: ExBpmTrack;
  fastest: ExBpmTrack;
  grid: (number | null)[][];
  counts: number[][];
  dayparts: ExDayparts;
  fastest_month: number | null;
  peak: { month: number; hour: number; bpm: number };
}

export interface ExBinge {
  date: string;
  plays: number;
}

export interface ExFiveEntry {
  track: number;
  rank: number;
  plays: number;
  sec: number;
  share_pct: number;
  first_local: string;
  binge: ExBinge;
  /** Flat sparse list [day_index, plays, …] ascending. */
  daily: number[];
}

export interface ExDieFuenf {
  entries: ExFiveEntry[];
  guess_ranks: [number, number, number];
}

export interface ExOhrwurm {
  track: number;
  plays: number;
  sec: number;
  share_pct: number;
  days_played: number;
  first_ever_local: string;
  first_in_year_local: string;
  last_in_year_local: string;
  peak_week: { start: string; plays: number };
  longest_pause: { days: number; start: string; end: string } | null;
  top_hour: number;
  session_opener_days: number;
  binge: ExBinge;
  outplayed_artists: number;
  loops: number;
  daily: number[];
}

export interface ExAxis {
  axis: AxisId;
  value: number | null;
  raw: number | null;
  raw_label_de: string;
  raw_label_en: string;
}

export interface ExArchetype {
  id: string;
  name_de: string;
  name_en: string;
  meaning_de: string;
  meaning_en: string;
  distance: number;
}

export interface ExNeighbour {
  id: string;
  name_de: string;
  name_en: string;
  distance: number;
}

export interface ExTrait {
  axis: AxisId;
  text_de: string;
  text_en: string;
}

export interface ExSelbstportraet {
  axes: ExAxis[];
  archetype: ExArchetype;
  neighbour: ExNeighbour;
  traits: [ExTrait, ExTrait, ExTrait];
}

export interface ExSummaryArtist {
  artist: number;
  rank: number;
  sec: number;
  plays: number;
  /** Exactly one of picture and picture_error is set. */
  picture: string | null;
  picture_error: string | null;
}

export interface ExSummaryTrack {
  track: number;
  rank: number;
  plays: number;
  sec: number;
}

/** The at-a-glance year card of the Finissage (revision 2), present for every user. */
export interface ExSummary {
  /** totals.listening_sec // 60 */
  listening_min: number;
  peak_hour: number;
  /** Salon order (sec desc, plays desc), at most five. */
  top_artists: ExSummaryArtist[];
  /** Die Fünf / Ohrwurm order (plays desc, sec desc), at most five, no ≥2-plays filter. */
  top_tracks: ExSummaryTrack[];
}

export interface ExFinissage {
  last: ExMoment;
  summary: ExSummary;
}

export interface ExCoverFailure {
  url: string;
  track: number | null;
  error: string;
}

export interface ExArtistFailure {
  artist_id: string;
  name: string;
  error: string;
}

export interface ExAlbumFailure {
  album_id: string;
  title: string;
  error: string;
}

export interface ExSnapshotInfo {
  cache_hit: boolean;
  built_ms: number;
  watermark_max_id: number;
  watermark_count: number;
  built_at: string;
}

export interface ExDiagnostics {
  tz: string;
  cutoff_local: string;
  signatur_sampled: boolean;
  plays_per_point: number;
  grisaille_pct: number;
  covers_considered: number;
  covers_failed: ExCoverFailure[];
  plays_without_cover: number;
  artist_pictures_failed: ExArtistFailure[];
  album_meta_failed: ExAlbumFailure[];
  bpm_coverage_pct: number;
  snapshot: ExSnapshotInfo;
}

export interface ExUser {
  display_name: string;
  avatar_url: string;
}

export interface WrappedExhibition {
  schema_version: 1;
  /** Payload revision (additive fields within schema_version 1); this client needs ≥ 2. */
  revision: number;
  snapshot_id: string;
  year: number;
  tz: string;
  edition: 'vorpremiere' | 'jahresausgabe';
  period_start: string;
  period_end: string;
  generated_at: string;
  cutoff_local: string;
  unikat: string;
  seed: number;
  user: ExUser;
  palette: ExPalette;
  tempo_clock: ExTempoClock;
  totals: ExTotals;
  streaks: ExStreaks;
  tracks: ExTrack[];
  artists: ExArtist[];
  calendar: ExDayCell[];
  months: ExMonth[];
  exhibits: ExhibitState[];
  vernissage: ExVernissage;
  erster_ton: ExErsterTon;
  pigment: ExPigmentExhibit | null;
  bohrkern: ExBohrkern | null;
  jahresuhr: ExJahresuhr | null;
  webteppich: ExWebteppich | null;
  fries: ExFries | null;
  fluss: ExFluss | null;
  sternbild: ExSternbild | null;
  plattenregal: ExPlattenregal | null;
  salon: ExSalon | null;
  relief: ExRelief | null;
  die_fuenf: ExDieFuenf | null;
  ohrwurm: ExOhrwurm | null;
  selbstportraet: ExSelbstportraet | null;
  finissage: ExFinissage;
  diagnostics: ExDiagnostics;
}

export interface WrappedYears {
  years: number[];
  current_year: number;
}
