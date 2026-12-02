import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { fillTemplate, templatePlaceholders, tx, txn, WRAPPED_EXHIBITION_CATALOGS } from './wrappedExhibitionStrings';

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

  it('has a singular form for every count key in both locales', () => {
    expect(Object.keys(en.singular).sort()).toEqual(Object.keys(de.singular).sort());
    for (const catalog of [de, en]) {
      const orphans = Object.keys(catalog.singular).filter((key) => catalog.templates[key] === undefined);
      expect(orphans).toEqual([]);
      const extra = Object.keys(catalog.singular).filter((key) => {
        const allowed = templatePlaceholders(catalog.templates[key]);
        return templatePlaceholders(catalog.singular[key]).some((name) => !allowed.includes(name));
      });
      expect(extra).toEqual([]);
    }
  });

  it('singularises the same count keys as the web catalog, in both directions', () => {
    const web = webCatalog();
    // Web counts with a key Android also has → Android has its singular.
    expect([...web.singular].filter((key) => de.templates[key] !== undefined && de.singular[key] === undefined)).toEqual([]);
    // Android has a real DE singular for a key web also has → web has it too (no „1 Tage“ on web only).
    const missingOnWeb = Object.keys(de.singular).filter(
      (key) => web.templates.has(key) && de.singular[key] !== de.templates[key] && !web.singular.has(key),
    );
    expect(missingOnWeb).toEqual([]);
  });

  it('picks the singular for exactly one and the plural otherwise', () => {
    expect(txn('regal.complete', 1, { n: 1 }, 'de')).toBe('Komplett gehört: 1 Album.');
    expect(txn('regal.complete', 2, { n: 2 }, 'de')).toBe('Komplett gehört: 2 Alben.');
    expect(txn('regal.complete', 0, { n: 0 }, 'de')).toBe('Komplett gehört: 0 Alben.');
    expect(txn('webteppich.current', 1, { days: 1 }, 'de')).toBe('Gerade läuft eine neue Serie: 1 Tag.');
    expect(txn('webteppich.current', 4, { days: 4 }, 'de')).toBe('Gerade läuft eine Serie: 4 Tage in Folge.');
    expect(txn('webteppich.display', 1, { days: 1 }, 'de')).toBe('1 Tag');
    expect(txn('webteppich.lead', 1, { start: '3. Mai', end: '3. Mai' }, 'de')).toBe(
      'Deine längste Serie war ein einzelner Tag: 3. Mai.',
    );
    expect(txn('webteppich.month', 1, { month: 'Mai', n: 1 }, 'de')).toBe('Der dichteste Monat: Mai mit 1 aktiven Tag.');
    expect(tx('fries.discovery', { month: 'Mai', n: 1 }, 'de')).toBe('Die meisten neuen Künstler kamen im Mai dazu: 1.');
    expect(txn('sternbild.guest', 1, { name: 'Ava', plays: '1' }, 'de')).toBe('Häufigster Gast: Ava (1 Play als Feature).');
    expect(txn('werkschild.imagesFailed', 1, { n: 1, names: 'X' }, 'de')).toBe('1 BILD NICHT GELADEN: X');
    expect(txn('ersterTon.repeat', 1, { n: '1' }, 'en')).toBe('You played it once more.');
    expect(txn('ersterTon.repeat', 3, { n: '3' }, 'en')).toBe('You played it 3 more times.');
    expect(txn('regal.complete', 1, { n: 1 }, 'en')).toBe('Heard in full: 1 album.');
    expect(txn('fin.statStreak', 1, {}, 'de')).toBe('Tag am Stück');
    expect(txn('fin.statNew', 1, {}, 'en')).toBe('new artist found');
    const count = (plays: number, distinct: number) =>
      tx('salon.count', { plays: txn('count.times', plays, { n: plays }, 'de'), distinct: txn('salon.distinct', distinct, { n: distinct }, 'de') }, 'de');
    expect(count(1, 1)).toBe('einmal gehört, 1 Song.');
    expect(count(312, 24)).toBe('312-mal gehört, 24 verschiedene Songs.');
  });

  it('keeps museum jargon and „Plays“ out of the new plain copy', () => {
    const plainKeys = Object.keys(de.templates).filter(
      (key) => /^(fin\.|werk\.plate|edition\.preview|chrome\.(hero|open|finShare|shareText|restoration))/u.test(key) || /\.(eyebrow|lead|legend|howto)$/u.test(key),
    );
    const retired = /^(sternbild|relief|finissage|cat|catLabel)\./u;
    const offenders = plainKeys
      .filter((key) => !retired.test(key))
      // „auf Play gedrückt“ is the one allowed use (Vernissage).
      .filter((key) =>
        /\b(Plays?|PLAYS?|MATERIAL|MASSE|UNIKAT|EXPONAT|VORPREMIERE)\b/u.test(de.templates[key].replace('auf Play gedrückt', '')),
      );
    expect(offenders).toEqual([]);
  });

  it('rejects counts for keys without a singular and invalid counts', () => {
    expect(() => txn('header.title', 1, { year: 2026 }, 'de')).toThrow(/header\.title/);
    expect(() => txn('regal.complete', Number.NaN, { n: 1 }, 'de')).toThrow(/NaN/);
  });
});

/** Template and singular keys of the web catalog (web/src/lib/exhibition/strings.ts), read as text. */
function webCatalog(): { templates: Set<string>; singular: Set<string> } {
  const source = readFileSync(new URL('../../../web/src/lib/exhibition/strings.ts', import.meta.url), 'utf8');
  const block = (name: string): Set<string> => {
    const start = source.indexOf(`export const ${name} = {`);
    if (start < 0) throw new Error(`web strings.ts has no ${name} map`);
    const end = source.indexOf('\n} as const', start);
    if (end < 0) throw new Error(`web strings.ts: ${name} map is not closed by "} as const"`);
    const keys = [...source.slice(start, end).matchAll(/^\s*"([^"]+)":/gmu)].map((match) => match[1]);
    if (keys.length === 0) throw new Error(`web strings.ts: ${name} map has no keys`);
    return new Set(keys);
  };
  return { templates: block('STRINGS'), singular: block('SINGULAR') };
}
