import { describe, expect, it, vi } from 'vitest';
import type { Track } from '../../api/types';
import { byTestId, queryByTestId, textContent } from '../../test/render';
import { PlaylistDuplicatesView } from './PlaylistDuplicatesSheet';

vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
}));
vi.mock('@tanstack/react-query', () => ({
  useMutation: vi.fn(),
  useQuery: vi.fn(),
  useQueryClient: vi.fn(),
}));
vi.mock('../../data', () => ({
  musicQueries: { playlistDuplicates: vi.fn() },
  musicRepository: { deduplicatePlaylist: vi.fn() },
  queryKeys: { playlists: { detail: vi.fn(), duplicates: vi.fn(), owned: vi.fn() } },
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));

describe('PlaylistDuplicatesView', () => {
  function fixture() {
    return {
      playlist: {
        id: 9,
        revision: 3,
        tracks: [
          { playlist_entry_id: 102, album: 'Single release' },
          { playlist_entry_id: 101, album: 'Album release' },
          { playlist_entry_id: 103, album: 'EP release' },
        ].map((entry) => ({ ...entry, title: 'Midnight Signal' } as Track)),
      },
      data: {
        playlist_id: 9,
        revision: 3,
        total_duplicates: 2,
        groups: [
          {
            keep_entry_id: 101,
            duplicate_entry_ids: [102, 103],
            title: 'Midnight Signal',
            artist: 'Neon Pulse',
            isrc: 'USRC17607839',
          },
        ],
      },
      isPending: false,
      isError: false,
      deduplicating: false,
      dedupeError: null,
      removedCount: null,
      onRetry: vi.fn(),
      onDeduplicate: vi.fn(),
      onClose: vi.fn(),
    };
  }

  it('names the later retained album entry and each edition scheduled for removal', () => {
    const props = fixture();
    const tree = PlaylistDuplicatesView(props);

    expect(textContent(byTestId(tree, 'playlist-dup-group-101')).join(' ')).toContain('Midnight Signal');
    expect(textContent(byTestId(tree, 'playlist-dup-keep-101')).join(' ')).toContain('#2 · Album release');
    expect(textContent(byTestId(tree, 'playlist-dup-remove-102')).join(' ')).toContain('#1 · Single release');
    expect(textContent(byTestId(tree, 'playlist-dup-remove-103')).join(' ')).toContain('#3 · EP release');
    (byTestId(tree, 'playlist-duplicates-confirm').props.onPress as () => void)();
    expect(props.onDeduplicate).toHaveBeenCalledExactlyOnceWith(props.data);
  });

  it('requires a new preview if a collaborator changes the playlist', () => {
    const props = fixture();
    props.playlist.revision += 1;
    const tree = PlaylistDuplicatesView(props);
    expect(queryByTestId(tree, 'playlist-duplicates-confirm')).toBeNull();
    (byTestId(tree, 'playlist-duplicates-retry').props.onPress as () => void)();
    expect(props.onRetry).toHaveBeenCalledOnce();
    expect(props.onDeduplicate).not.toHaveBeenCalled();
  });
});
