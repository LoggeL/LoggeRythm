import { describe, expect, it } from 'vitest';

import { fillTemplate, templatePlaceholders, tx, WRAPPED_EXHIBITION_CATALOGS } from './wrappedExhibitionStrings';

const { de, en } = WRAPPED_EXHIBITION_CATALOGS;

describe('Hörjahr copy catalog', () => {
  it('has the same keys and placeholders in DE and EN', () => {
    expect(Object.keys(en.templates).sort()).toEqual(Object.keys(de.templates).sort());
    const mismatched = Object.keys(de.templates).filter(
      (key) => templatePlaceholders(de.templates[key]).join() !== templatePlaceholders(en.templates[key]).join(),
    );
    expect(mismatched).toEqual([]);
    expect(de.months).toHaveLength(12);
    expect(en.monthsShort).toHaveLength(12);
  });

  it('never says „Wrapped“ and writes real umlauts', () => {
    const all = [...Object.values(de.templates), ...Object.values(en.templates)];
    expect(all.filter((text) => /wrapped/iu.test(text))).toEqual([]);
    expect(Object.values(de.templates).filter((text) => /(^|[^a-z])(ae|oe|ue)[a-z]*hr|Hoerjahr|Ueber|ueber/u.test(text))).toEqual([]);
    expect(de.templates['header.title']).toBe('HÖRJAHR {year}');
  });

  it('throws on missing placeholder values and unknown keys', () => {
    expect(() => fillTemplate('{a} und {b}', { a: 1 })).toThrow(/\{b\}/);
    expect(() => tx('does.not.exist', {}, 'de')).toThrow(/does\.not\.exist/);
    expect(tx('header.title', { year: 2026 }, 'en')).toBe('YEAR IN SOUND 2026');
  });
});
