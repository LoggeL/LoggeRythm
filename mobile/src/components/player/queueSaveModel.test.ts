import { afterEach, describe, expect, it } from 'vitest';
import type { Track } from '../../api/types';
import { activateLocale } from '../../localization';
import { queueSaveStrings } from '../../localization/queueSaveStrings';
import { queueTracksToSave, skippedCount } from './queueSaveModel';

const track = (id: string) => ({ id, title: `T${id}` }) as Track;
const rows = ['1', '2', '3', '4'].map((id) => ({ track: track(id) }));

describe('queueTracksToSave', () => {
  it('keeps the current and every upcoming track in order, without history', () => {
    expect(queueTracksToSave(rows, 1).map((t) => t.id)).toEqual(['2', '3', '4']);
    expect(queueTracksToSave(rows, 3).map((t) => t.id)).toEqual(['4']);
  });

  it('saves the whole queue when nothing is active yet', () => {
    expect(queueTracksToSave(rows, null).map((t) => t.id)).toEqual(['1', '2', '3', '4']);
  });

  it('rejects an active index outside the queue instead of guessing', () => {
    expect(() => queueTracksToSave(rows, 4)).toThrow(/outside 4 rows/);
    expect(() => queueTracksToSave(rows, -1)).toThrow(/outside/);
  });
});

describe('skippedCount', () => {
  it('reports tracks the server skipped', () => {
    expect(skippedCount(5, 3)).toBe(2);
    expect(skippedCount(5, 5)).toBe(0);
  });

  it('fails loudly on an impossible server count', () => {
    expect(() => skippedCount(2, 3)).toThrow(/3 added of 2/);
    expect(() => skippedCount(2, -1)).toThrow();
  });
});

describe('queueSaveStrings', () => {
  afterEach(() => {
    activateLocale('de');
  });

  it('names a new queue playlist after the date in both languages', () => {
    const date = new Date(2026, 11, 2);
    activateLocale('de');
    expect(queueSaveStrings.defaultName(date)).toBe('Warteschlange 2.12.2026');
    expect(queueSaveStrings.saved(3, 'Mix', 1)).toBe(
      '3 Titel in „Mix“ gespeichert. 1 Titel war schon enthalten oder doppelt in der Warteschlange.',
    );
    activateLocale('en');
    expect(queueSaveStrings.defaultName(date)).toBe('Queue 2026-12-02');
    expect(queueSaveStrings.saved(1, 'Mix', 0)).toBe('Saved 1 track to “Mix”.');
  });
});
