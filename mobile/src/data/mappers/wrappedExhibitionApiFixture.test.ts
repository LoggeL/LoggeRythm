import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { buildStoryPlan, guessCandidates, printableExhibits } from '../../wrapped/exhibitionModel';
import { absolutizeExhibitionImageUrls, decodeWrappedExhibition } from './wrappedExhibition';

/**
 * Cross-contract check against the API's generated fixtures
 * (api/tests/fixtures/wrapped_exhibition_{example,sparse}.json). The copies in src/test/fixtures (TS)
 * and in the native module's test resources (Kotlin parser) must stay byte-identical to them, so a
 * server-side contract change fails here instead of drifting silently.
 */
const FIXTURES = {
  full: {
    api: '../api/tests/fixtures/wrapped_exhibition_example.json',
    copies: [
      'src/test/fixtures/wrappedExhibitionApi.json',
      'modules/loggerythm-player/android/src/test/resources/wrappedExhibitionApi.json',
    ],
  },
  sparse: {
    api: '../api/tests/fixtures/wrapped_exhibition_sparse.json',
    copies: [
      'src/test/fixtures/wrappedExhibitionApiSparse.json',
      'modules/loggerythm-player/android/src/test/resources/wrappedExhibitionApiSparse.json',
    ],
  },
} as const;

function load(name: keyof typeof FIXTURES): unknown {
  return JSON.parse(readFileSync(FIXTURES[name].copies[0], 'utf8')) as unknown;
}

describe('API Hörjahr fixtures', () => {
  it('client copies are byte-identical to the API fixtures', () => {
    for (const { api, copies } of Object.values(FIXTURES)) {
      const expected = readFileSync(api, 'utf8');
      for (const copy of copies) {
        expect(readFileSync(copy, 'utf8'), `${copy} drifted from ${api}; copy the API fixture over it`).toBe(expected);
      }
    }
  });

  it('decodes the full API fixture and plans every exhibit', () => {
    const ex = decodeWrappedExhibition(load('full'));
    expect(ex.tracks).toHaveLength(125);
    expect(ex.artists).toHaveLength(24);
    expect(ex.exhibits.every((state) => state.available)).toBe(true);
    expect(ex.palette.source).toBe('covers');
    const plan = buildStoryPlan(ex);
    expect(plan.segments).toHaveLength(16);
    expect(plan.items.filter((item) => item.kind === 'saal').map((item) => item.hall)).toEqual([
      'saal_1',
      'saal_2',
      'saal_3',
    ]);
    expect(guessCandidates(ex).map((c) => c.rank)).toEqual([5, 1, 2]);
    expect(printableExhibits(ex)).toHaveLength(16);
  });

  it('decodes the sparse API fixture: unavailable exhibits are skipped, empty halls dropped', () => {
    const ex = decodeWrappedExhibition(load('sparse'));
    expect(ex.palette.source).toBe('monochrome');
    expect(ex.tempo_clock).toEqual({ bpm: 60, source: 'default', coverage_pct: 0 });
    expect(ex.pigment).toBeNull();
    expect(ex.die_fuenf).toBeNull();
    const plan = buildStoryPlan(ex);
    expect(plan.segments).toEqual(['vernissage', 'erster_ton', 'bohrkern', 'fries', 'finissage']);
    expect(plan.items.map((item) => item.key)).toEqual([
      'vernissage',
      'saal:saal_1',
      'erster_ton',
      'bohrkern',
      'fries',
      'finissage',
    ]);
    const saal = plan.items[1];
    expect(saal.kind === 'saal' ? saal.numbers : null).toEqual([2, 4, 7]);
    expect(printableExhibits(ex)).toEqual(plan.segments);
    const unavailable = ex.exhibits.filter((state) => !state.available);
    expect(unavailable).toHaveLength(11);
    for (const state of unavailable) {
      expect(state.reason, state.id).not.toBeNull();
      // Threshold details name their numbers (§2); no_covers has none to name.
      const numbered = state.reason === 'no_covers' ? /Cover/u : /\d/u;
      expect(state.detail_de, state.id).toMatch(numbered);
      expect(state.detail_en, state.id).toMatch(state.reason === 'no_covers' ? /cover/u : /\d/u);
    }
    expect(() => guessCandidates(ex)).toThrow(/die_fuenf/);
  });

  it('absolutizes the server-relative images of the API fixture for the native renderer', () => {
    const out = absolutizeExhibitionImageUrls(load('full'), 'https://api.example.test/') as {
      salon: { artists: { picture: string | null }[] };
      tracks: { cover: string | null }[];
    };
    for (const portrait of out.salon.artists) {
      if (portrait.picture !== null) expect(portrait.picture).toMatch(/^https:\/\//u);
    }
    for (const track of out.tracks) {
      if (track.cover !== null) expect(track.cover).toMatch(/^https:\/\//u);
    }
  });
});
