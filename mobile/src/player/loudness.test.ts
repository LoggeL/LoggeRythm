import { describe, expect, it } from 'vitest';
import {
  LOUDNESS_TRUST_TOLERANCE_DB,
  calculateLoudnessGain,
  hasTrustedLoudness,
  loudnessMetadataFromTrack,
  withoutUntrustedLoudness,
} from './loudness';

function closeTo(value: number, expected: number): void {
  expect(value).toBeGreaterThan(expected - 0.000001);
  expect(value).toBeLessThan(expected + 0.000001);
}

describe('calculateLoudnessGain', () => {
  it('returns neutral gain when no ReplayGain or R128 metadata exists', () => {
    expect(calculateLoudnessGain(null)).toEqual({
      targetLufs: -14,
      gainDb: 0,
      gainLinear: 1,
      source: 'none',
    });
  });

  it('uses ReplayGain adjustment metadata before integrated loudness', () => {
    const gain = calculateLoudnessGain({ replayGainDb: -6, integratedLoudnessLufs: -9 });
    expect(gain.source).toBe('metadata');
    expect(gain.gainDb).toBe(-6);
    closeTo(gain.gainLinear, 10 ** (-6 / 20));
  });

  it('derives attenuation from integrated LUFS and never boosts quiet tracks', () => {
    expect(calculateLoudnessGain({ integratedLoudnessLufs: -8 }).gainDb).toBe(-6);
    expect(calculateLoudnessGain({ integratedLoudnessLufs: -20 }).gainDb).toBe(0);
  });

  it('bounds extreme attenuation and ignores non-finite metadata', () => {
    expect(calculateLoudnessGain({ replayGainDb: -100 }).gainDb).toBe(-24);
    expect(calculateLoudnessGain({ replayGainDb: Number.NaN }).source).toBe('none');
  });

  it('projects public track fields into calculation metadata', () => {
    expect(loudnessMetadataFromTrack({
      loudness_gain_db: -3,
      loudness_lufs: -11,
      loudness_peak: 0.9,
    })).toEqual({ replayGainDb: -3, integratedLoudnessLufs: -11, peak: 0.9 });
  });
});

describe('pre-fix loudness trust rule', () => {
  it('matches the server rule: gain = -14 - LUFS within 0.05 dB, both present', () => {
    expect(LOUDNESS_TRUST_TOLERANCE_DB).toBe(0.05);
    expect(hasTrustedLoudness({ loudness_gain_db: -5.9, loudness_lufs: -8.1 })).toBe(true);
    expect(hasTrustedLoudness({ loudness_gain_db: 0.5, loudness_lufs: -14.5 })).toBe(true);
    expect(hasTrustedLoudness({ loudness_gain_db: -5.86, loudness_lufs: -8.1 })).toBe(true);
    expect(hasTrustedLoudness({ loudness_gain_db: -5.8, loudness_lufs: -8.1 })).toBe(false);
    // Raw Deezer GAIN stored as a gain before the fix: no LUFS, or a LUFS it does not match.
    expect(hasTrustedLoudness({ loudness_gain_db: -8.1 })).toBe(false);
    expect(hasTrustedLoudness({ loudness_gain_db: -8.1, loudness_lufs: null })).toBe(false);
    expect(hasTrustedLoudness({ loudness_gain_db: -8.1, loudness_lufs: -8.1 })).toBe(false);
    expect(hasTrustedLoudness({ loudness_lufs: -8.1 })).toBe(false);
    expect(hasTrustedLoudness({ loudness_gain_db: Number.NaN, loudness_lufs: -8.1 })).toBe(false);
  });

  it('keeps trusted loudness untouched', () => {
    const track = { id: '1', loudness_gain_db: -5.9, loudness_lufs: -8.1, loudness_peak: 0.97 };
    expect(withoutUntrustedLoudness(track)).toBe(track);
  });

  it('nulls every present loudness field of an untrusted copy and keeps absent keys absent', () => {
    expect(withoutUntrustedLoudness({
      id: '1',
      loudness_gain_db: -13.5,
      loudness_peak: 0.9,
    })).toEqual({ id: '1', loudness_gain_db: null, loudness_peak: null });
    expect(withoutUntrustedLoudness({
      id: '1',
      loudness_gain_db: -8,
      loudness_lufs: -9,
      loudness_peak: null,
    })).toEqual({ id: '1', loudness_gain_db: null, loudness_lufs: null, loudness_peak: null });
  });

  it('returns copies without any loudness value unchanged', () => {
    const absent: { id: string; loudness_gain_db?: number | null } = { id: '1' };
    const nulls = { id: '1', loudness_gain_db: null, loudness_lufs: null, loudness_peak: null };
    expect(withoutUntrustedLoudness(absent)).toBe(absent);
    expect(withoutUntrustedLoudness(nulls)).toBe(nulls);
  });

  it('turns a pre-fix copy into neutral gain instead of an inverted attenuation', () => {
    const quietPreFix = { loudness_gain_db: -13.5, loudness_lufs: null, loudness_peak: null };
    expect(calculateLoudnessGain(loudnessMetadataFromTrack(quietPreFix)).gainDb).toBe(-13.5);
    expect(calculateLoudnessGain(
      loudnessMetadataFromTrack(withoutUntrustedLoudness(quietPreFix)),
    )).toEqual({ targetLufs: -14, gainDb: 0, gainLinear: 1, source: 'none' });
  });
});
