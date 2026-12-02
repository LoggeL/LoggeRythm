import type { Track } from '../api/types';

export const LOUDNESS_TARGET_LUFS = -14;
export const MIN_LOUDNESS_GAIN_DB = -24;
export const MAX_LOUDNESS_GAIN_DB = 0;

export interface LoudnessMetadata {
  /** ReplayGain/R128 track gain in dB, when metadata already provides an adjustment. */
  replayGainDb?: number | null;
  /** Integrated track loudness in LUFS/LKFS, when measured or supplied by the backend. */
  integratedLoudnessLufs?: number | null;
  /** True peak/sample peak as a linear ratio where 1.0 is digital full scale. */
  peak?: number | null;
}

export interface LoudnessGain {
  targetLufs: number;
  gainDb: number;
  gainLinear: number;
  source: 'metadata' | 'none';
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clippingCeilingDb(peak: number | null): number {
  if (peak === null || peak <= 0 || peak >= 1) return 0;
  return -20 * Math.log10(peak);
}

export function calculateLoudnessGain(
  metadata: LoudnessMetadata | null | undefined,
  targetLufs = LOUDNESS_TARGET_LUFS,
): LoudnessGain {
  const replayGainDb = finite(metadata?.replayGainDb);
  const integrated = finite(metadata?.integratedLoudnessLufs);
  const peak = finite(metadata?.peak);
  const rawGainDb = replayGainDb ?? (integrated === null ? null : targetLufs - integrated);
  if (rawGainDb === null) {
    return { targetLufs, gainDb: 0, gainLinear: 1, source: 'none' };
  }

  // Every current playback backend exposes a bounded 0..1 output gain. We therefore
  // normalize by attenuating loud tracks and never digitally boost quiet tracks; that
  // keeps clipping impossible and makes Android/web behavior identical.
  const gainDb = clamp(
    rawGainDb,
    MIN_LOUDNESS_GAIN_DB,
    Math.min(MAX_LOUDNESS_GAIN_DB, clippingCeilingDb(peak)),
  );
  const gainLinear = 10 ** (gainDb / 20);
  return { targetLufs, gainDb, gainLinear, source: 'metadata' };
}

/**
 * Maximum distance between `loudness_gain_db` and `LOUDNESS_TARGET_LUFS - loudness_lufs` for a
 * track's loudness to count as trusted. Mirrors the server (api/app/services/loudness.py): it
 * rounds the derived gain to 0.01 dB, anything further off was not derived from that LUFS.
 */
export const LOUDNESS_TRUST_TOLERANCE_DB = 0.05;

const TRACK_LOUDNESS_KEYS = ['loudness_gain_db', 'loudness_lufs', 'loudness_peak'] as const;

type TrackLoudnessFields = Pick<Track, 'loudness_gain_db' | 'loudness_lufs' | 'loudness_peak'>;

/**
 * Whether a track's loudness follows the current rule (gain = target - LUFS), the same check as
 * the server's `has_trusted_loudness`. Since the Deezer GAIN fix the server sends both fields
 * together; copies persisted before it carry the raw Deezer loudness in `loudness_gain_db`
 * (usually without LUFS), which would invert normalization if applied.
 */
export function hasTrustedLoudness(track: TrackLoudnessFields): boolean {
  const gainDb = finite(track.loudness_gain_db);
  const lufs = finite(track.loudness_lufs);
  return gainDb !== null
    && lufs !== null
    && Math.abs(gainDb - (LOUDNESS_TARGET_LUFS - lufs)) <= LOUDNESS_TRUST_TOLERANCE_DB;
}

/**
 * One-shot cleanup for Track copies persisted by app versions before the GAIN fix. Trusted
 * loudness is kept; otherwise every loudness value present is nulled (no normalization is the
 * safe direction, an inverted one is not). Absent keys stay absent so strict persisted shapes
 * keep their fields. Only for data written by older app versions: fresh server responses are
 * correct as sent, including gain-only values.
 */
export function withoutUntrustedLoudness<T extends TrackLoudnessFields>(track: T): T {
  if (hasTrustedLoudness(track)) return track;
  if (TRACK_LOUDNESS_KEYS.every((key) => track[key] === undefined || track[key] === null)) {
    return track;
  }
  const cleaned: TrackLoudnessFields = { ...track };
  for (const key of TRACK_LOUDNESS_KEYS) {
    if (key in cleaned) cleaned[key] = null;
  }
  return cleaned as T;
}

export function loudnessMetadataFromTrack(track: Pick<Track,
  'loudness_gain_db' | 'loudness_lufs' | 'loudness_peak'
>): LoudnessMetadata {
  return {
    replayGainDb: track.loudness_gain_db ?? null,
    integratedLoudnessLufs: track.loudness_lufs ?? null,
    peak: track.loudness_peak ?? null,
  };
}
