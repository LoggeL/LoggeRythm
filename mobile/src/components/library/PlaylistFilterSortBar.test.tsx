import { describe, expect, it, vi } from 'vitest';
import type { Track } from '../../api/types';
import { libraryStrings } from '../../screens/libraryStrings';
import { byTestId, queryByTestId } from '../../test/render';
import {
  PLAYLIST_SORT_OPTIONS,
  PlaylistFilterSortBarView,
  filterAndSortPlaylistTracks,
  playlistSortLabel,
} from './PlaylistFilterSortBar';

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../ui', async (original) => ({
  ...(await original<typeof import('../ui')>()),
  BottomSheet: 'BottomSheet',
}));

const makeTrack = (
  id: string,
  title: string,
  artist: string,
  durationSec: number,
): Track => ({
  id,
  title,
  artist,
  artist_id: '1',
  artists: [{ id: '1', name: artist }],
  album: 'Album',
  album_id: '10',
  cover: '',
  duration_sec: durationSec,
  preview_url: null,
  rank: 1,
  release_date: '',
});

const tracks: Track[] = [
  makeTrack('1', 'Zebra', 'Beta', 240),
  makeTrack('2', 'Alpha', 'Gamma', 120),
  makeTrack('3', 'Middle', 'Alpha Artist', 180),
];

describe('filterAndSortPlaylistTracks', () => {
  it('filters by title or artist while preserving exact canonical sourceIndex', () => {
    const matches = filterAndSortPlaylistTracks(tracks, 'alpha', 'custom');
    expect(matches.map((row) => [row.track.id, row.sourceIndex])).toEqual([
      ['2', 1],
      ['3', 2],
    ]);
  });

  it('sorts by title, artist, and duration without mutating source order', () => {
    expect(
      filterAndSortPlaylistTracks(tracks, '', 'title').map((row) => row.track.id),
    ).toEqual(['2', '3', '1']);
    expect(
      filterAndSortPlaylistTracks(tracks, '', 'artist').map((row) => row.track.id),
    ).toEqual(['3', '1', '2']);
    expect(
      filterAndSortPlaylistTracks(tracks, '', 'duration').map((row) => row.track.id),
    ).toEqual(['2', '3', '1']);
    expect(tracks.map((track) => track.id)).toEqual(['1', '2', '3']);
  });
});

describe('PlaylistFilterSortBarView', () => {
  const baseProps = {
    query: '',
    onChangeQuery: vi.fn(),
    canQuickAdd: false,
  };

  it('shows one chip for the active sort and offers every sort in a sheet', () => {
    const onChangeSort = vi.fn();
    const onOpenSortSheet = vi.fn();
    const onCloseSortSheet = vi.fn();
    const rendered = PlaylistFilterSortBarView({
      ...baseProps,
      sort: 'artist',
      onChangeSort,
      sortSheetOpen: true,
      onOpenSortSheet,
      onCloseSortSheet,
    });

    const chip = byTestId(rendered, 'playlist-sort-open');
    expect(chip.props.accessibilityState).toEqual({ selected: true, disabled: false });
    expect(chip.props.accessibilityLabel).toBe(
      `${libraryStrings.playlist.sortLabel}: ${libraryStrings.playlist.sortArtist}`,
    );
    (chip.props.onPress as () => void)();
    expect(onOpenSortSheet).toHaveBeenCalledOnce();

    const sheet = byTestId(rendered, 'playlist-sort-sheet');
    expect(sheet.props).toMatchObject({
      visible: true,
      title: libraryStrings.playlist.sortLabel,
      closeLabel: libraryStrings.playlist.sortSheetClose,
      onClose: onCloseSortSheet,
    });
    for (const option of PLAYLIST_SORT_OPTIONS) {
      expect(byTestId(rendered, `playlist-sort-${option}`).props).toMatchObject({
        accessibilityRole: 'radio',
        accessibilityLabel: playlistSortLabel(option),
        accessibilityState: { checked: option === 'artist', disabled: false },
      });
    }

    (byTestId(rendered, 'playlist-sort-duration').props.onPress as () => void)();
    expect(onChangeSort).toHaveBeenCalledExactlyOnceWith('duration');
    expect(onCloseSortSheet).toHaveBeenCalledOnce();
  });

  it('keeps the sort options out of the bar itself and marks the default sort unselected', () => {
    const rendered = PlaylistFilterSortBarView({
      ...baseProps,
      sort: 'custom',
      onChangeSort: vi.fn(),
      sortSheetOpen: false,
      onOpenSortSheet: vi.fn(),
      onCloseSortSheet: vi.fn(),
    });

    expect(byTestId(rendered, 'playlist-sort-sheet').props.visible).toBe(false);
    const chip = byTestId(rendered, 'playlist-sort-open');
    expect(chip.props.accessibilityState).toEqual({ selected: false, disabled: false });
    expect(chip.props.accessibilityLabel).toBe(
      `${libraryStrings.playlist.sortLabel}: ${libraryStrings.playlist.sortCustom}`,
    );
    expect(queryByTestId(rendered, 'playlist-quick-add')).toBeNull();
  });
});
