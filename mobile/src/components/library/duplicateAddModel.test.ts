import { describe, expect, it, vi } from 'vitest';
import type { PlaylistAddDuplicateCheck, TrackInput } from '../../api/types';
import { activateLocale } from '../../localization';
import { checkAddDuplicates, multiTrackPrompt, singleTrackPrompt } from './duplicateAddModel';

function check(duplicates: PlaylistAddDuplicateCheck['duplicates'], checked = 1): PlaylistAddDuplicateCheck {
  return { playlist_id: 3, checked, duplicate_count: duplicates.length, duplicates };
}

const dup = (trackId: string, match: 'id' | 'recording' = 'id', title = 'Song') => ({
  track_id: trackId,
  entry_id: 9,
  title,
  artist: 'Band',
  match,
});

describe('duplicate add prompts', () => {
  it('returns null when nothing is duplicated', () => {
    activateLocale('de');
    expect(singleTrackPrompt({ id: '1', title: 'Song' }, [{ playlistName: 'Mix', check: check([]) }]))
      .toBeNull();
    expect(multiTrackPrompt([{ id: '1' }], 'Mix', check([]))).toBeNull();
  });

  it('names every playlist that already has the track, in German and English', () => {
    activateLocale('de');
    const checks = [
      { playlistName: 'Mix', check: check([dup('1')]) },
      { playlistName: 'Leer', check: check([]) },
      { playlistName: 'Roadtrip', check: check([dup('1')]) },
    ];
    expect(singleTrackPrompt({ id: '1', title: 'Song' }, checks)).toEqual({
      kind: 'single',
      title: 'Schon in „Mix“ und „Roadtrip“',
      message: '„Song“ ist dort bereits enthalten. Trotzdem noch einmal hinzufügen?',
    });
    activateLocale('en');
    expect(singleTrackPrompt({ id: '1', title: 'Song' }, checks)?.title)
      .toBe('Already in “Mix” and “Roadtrip”');
    activateLocale('de');
  });

  it('explains a same-recording match with the existing title', () => {
    activateLocale('de');
    const prompt = singleTrackPrompt(
      { id: '1', title: 'Song (Single)' },
      [{ playlistName: 'Mix', check: check([dup('1', 'recording', 'Song')]) }],
    );
    expect(prompt?.message).toContain('als „Song“ enthalten (gleiche Aufnahme)');
  });

  it('splits a multi-add into new tracks and "N von M schon vorhanden"', () => {
    activateLocale('de');
    const tracks: TrackInput[] = [{ id: '1' }, { id: '2' }, { id: '3' }];
    const prompt = multiTrackPrompt(tracks, 'Mix', check([dup('2'), dup('3', 'recording')], 3));
    expect(prompt).toMatchObject({
      kind: 'multi',
      title: '2 von 3 schon vorhanden',
      newTracks: [{ id: '1' }],
      total: 3,
    });
  });

  it('says "Alle N schon vorhanden" when nothing is new', () => {
    activateLocale('de');
    const prompt = multiTrackPrompt([{ id: '1' }, { id: '2' }], 'Mix', check([dup('1'), dup('2')], 2));
    expect(prompt).toMatchObject({ title: 'Alle 2 schon vorhanden', newTracks: [] });
  });

  it('fails loudly when the server reports duplicates for unknown IDs', () => {
    expect(() => multiTrackPrompt([{ id: '1' }], 'Mix', check([dup('7')]))).toThrow(/none match/);
  });

  it('requires the repository to support the dry run', () => {
    expect(() => checkAddDuplicates({}, 3, [{ id: '1' }])).toThrow(/not configured/);
    const checkPlaylistAddDuplicates = vi.fn(async () => check([]));
    void checkAddDuplicates({ checkPlaylistAddDuplicates }, 3, [{ id: '1' }]);
    expect(checkPlaylistAddDuplicates).toHaveBeenCalledWith(3, [{ id: '1' }]);
  });
});
