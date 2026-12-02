import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  ExhibitionContractError,
  absolutizeExhibitionImageUrls,
  decodeWrappedExhibition,
  decodeWrappedYears,
} from './wrappedExhibition';

type Json = Record<string, unknown>;

function fixture(): Json {
  return JSON.parse(readFileSync('src/test/fixtures/wrappedExhibition.json', 'utf8')) as Json;
}

function mutated(edit: (root: Json) => void): Json {
  const root = fixture();
  edit(root);
  return root;
}

function obj(value: unknown): Json {
  return value as Json;
}

describe('decodeWrappedExhibition', () => {
  it('decodes the full fixture', () => {
    const ex = decodeWrappedExhibition(fixture());
    expect(ex.year).toBe(2026);
    expect(ex.edition).toBe('vorpremiere');
    expect(ex.exhibits).toHaveLength(16);
    expect(ex.exhibits.every((state) => state.available)).toBe(true);
    expect(ex.tracks).toHaveLength(24);
    expect(ex.tracks[23].cover).toBeNull();
    expect(ex.die_fuenf?.guess_ranks).toEqual([3, 1, 2]);
    expect(ex.palette.pigments).toHaveLength(5);
  });

  it('names the path of a missing field', () => {
    expect(() => decodeWrappedExhibition(mutated((root) => delete root.year))).toThrow(ExhibitionContractError);
    expect(() => decodeWrappedExhibition(mutated((root) => delete root.year))).toThrow(/year/);
  });

  it('rejects a wrong schema version', () => {
    expect(() => decodeWrappedExhibition(mutated((root) => (root.schema_version = 2)))).toThrow(/schema_version/);
  });

  it('rejects an available exhibit without its payload', () => {
    expect(() => decodeWrappedExhibition(mutated((root) => (root.relief = null)))).toThrow(/relief/);
  });

  it('rejects a payload for an unavailable exhibit', () => {
    const broken = mutated((root) => {
      const states = root.exhibits as Json[];
      const relief = states.find((state) => state.id === 'relief');
      if (relief === undefined) throw new Error('fixture has no relief');
      Object.assign(relief, { available: false, reason: 'tempo_coverage_low', detail_de: 'zu wenig', detail_en: 'too little' });
    });
    expect(() => decodeWrappedExhibition(broken)).toThrow(/relief/);
  });

  it('rejects exhibits out of order', () => {
    const broken = mutated((root) => {
      const states = root.exhibits as Json[];
      [states[1], states[2]] = [states[2], states[1]];
    });
    expect(() => decodeWrappedExhibition(broken)).toThrow(/exhibits/);
  });

  it('rejects out-of-range references', () => {
    expect(() => decodeWrappedExhibition(mutated((root) => (obj(root.ohrwurm).track = 999)))).toThrow(/ohrwurm/);
  });

  it('rejects guess ranks without the winner', () => {
    expect(() =>
      decodeWrappedExhibition(mutated((root) => (obj(root.die_fuenf).guess_ranks = [2, 3, 4]))),
    ).toThrow(/guess_ranks/);
  });

  it('rejects an unknown edition', () => {
    expect(() => decodeWrappedExhibition(mutated((root) => (root.edition = 'sonderausgabe')))).toThrow(/edition/);
  });
});

describe('decodeWrappedYears', () => {
  it('accepts strictly descending years', () => {
    expect(decodeWrappedYears({ years: [2026, 2024], current_year: 2026 })).toEqual({ years: [2026, 2024], current_year: 2026 });
    expect(decodeWrappedYears({ years: [], current_year: 2026 })).toEqual({ years: [], current_year: 2026 });
  });

  it('rejects unordered or malformed years', () => {
    expect(() => decodeWrappedYears({ years: [2024, 2026], current_year: 2026 })).toThrow(/descending/);
    expect(() => decodeWrappedYears({ years: ['2026'], current_year: 2026 })).toThrow(/years/);
    expect(() => decodeWrappedYears({ years: [2026] })).toThrow(/current_year/);
  });
});

describe('absolutizeExhibitionImageUrls', () => {
  it('prefixes only server-relative cover/picture paths and copies the value', () => {
    const raw = { tracks: [{ cover: '/api/c/1.jpg', title: '/not-a-url' }], salon: { artists: [{ picture: 'https://cdn.example/p.jpg' }] } };
    const out = absolutizeExhibitionImageUrls(raw, 'https://api.example/') as typeof raw;
    expect(out.tracks[0].cover).toBe('https://api.example/api/c/1.jpg');
    expect(out.tracks[0].title).toBe('/not-a-url');
    expect(out.salon.artists[0].picture).toBe('https://cdn.example/p.jpg');
    expect(raw.tracks[0].cover).toBe('/api/c/1.jpg');
  });

  it('refuses a non-https API base', () => {
    expect(() => absolutizeExhibitionImageUrls({}, 'http://api.example')).toThrow(/https/);
  });
});
