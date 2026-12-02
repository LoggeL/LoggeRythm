import { describe, expect, it, vi } from 'vitest';
import type { LibraryPin } from '../../data/libraryPinsModel';
import { libraryStrings } from '../../screens/libraryStrings';
import { byTestId, byType, elements, queryByTestId, textContent } from '../../test/render';
import {
  LibraryPinActionRow,
  LibraryPinButton,
  LibraryPinnedGlyph,
  LibraryPinnedGrid,
  LibraryPinOrderSheet,
  type LibraryPinControlState,
} from './LibraryPins';
import {
  libraryPinGridRows,
  libraryPinSubtitle,
  libraryPinTitle,
  openLibraryPin,
} from './libraryPinsModel';
import { FolderActionsSheet } from './PlaylistFolderSheets';

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('./DragReorderList', () => ({ DragReorderList: 'DragReorderList' }));
vi.mock('../ui', async (original) => ({
  ...(await original<typeof import('../ui')>()),
  Artwork: 'Artwork',
  BottomSheet: 'BottomSheet',
}));

const API = 'https://music.example.test';

function pin(overrides: Partial<LibraryPin> & Pick<LibraryPin, 'kind' | 'item_id'>): LibraryPin {
  return { position: 0, title: 'T', subtitle: '', cover: null, item_count: null, ...overrides };
}

const pins: LibraryPin[] = [
  pin({ kind: 'playlist', item_id: '12', title: 'Morgens', cover: '/api/playlists/12/cover', item_count: 3 }),
  pin({ kind: 'folder', item_id: '4', title: 'Sport', item_count: 1, position: 1 }),
  pin({ kind: 'album', item_id: '302127', title: 'Discovery', subtitle: 'Daft Punk', position: 2 }),
  pin({ kind: 'artist', item_id: '27', title: 'Daft Punk', cover: 'https://img.test/dp.jpg', position: 3 }),
  pin({ kind: 'liked', item_id: 'liked', title: 'Lieblingstitel', item_count: 42, position: 4 }),
];

function control(overrides: Partial<LibraryPinControlState> = {}): LibraryPinControlState {
  return {
    pinned: false,
    ready: true,
    failed: false,
    loading: false,
    busy: false,
    toggle: vi.fn(),
    retry: vi.fn(),
    ...overrides,
  };
}

describe('pin model', () => {
  it('opens every kind through the existing Library routes', () => {
    const callbacks = {
      onOpenPlaylist: vi.fn(),
      onOpenFolder: vi.fn(),
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
    };
    for (const item of pins) openLibraryPin(item, callbacks);
    expect(callbacks.onOpenPlaylist.mock.calls).toEqual([
      [{ kind: 'playlist', playlistId: 12, name: 'Morgens' }],
      [{ kind: 'liked', name: libraryStrings.library.likedTracks }],
    ]);
    expect(callbacks.onOpenFolder).toHaveBeenCalledWith({ folderId: 4, name: 'Sport' });
    expect(callbacks.onOpenAlbum).toHaveBeenCalledWith({ albumId: '302127', title: 'Discovery' });
    expect(callbacks.onOpenArtist).toHaveBeenCalledWith({ artistId: '27', name: 'Daft Punk' });
    expect(() => openLibraryPin(pin({ kind: 'folder', item_id: 'x' }), callbacks)).toThrow('invalid id');
  });

  it('groups pins into two-column rows in their order', () => {
    expect(libraryPinGridRows(pins).map((row) => row.map((p) => p.item_id))).toEqual([
      ['12', '4'],
      ['302127', '27'],
      ['liked'],
    ]);
    expect(() => libraryPinGridRows(pins, 0)).toThrow('positive column count');
  });

  it('describes each tile with its kind and size', () => {
    expect(libraryPinSubtitle(pins[0])).toBe(`${libraryStrings.pins.kindPlaylist} · ${libraryStrings.common.tracks(3)}`);
    expect(libraryPinSubtitle(pins[1])).toBe(`${libraryStrings.pins.kindFolder} · ${libraryStrings.pins.folderCount(1)}`);
    expect(libraryPinSubtitle(pins[2])).toBe(`${libraryStrings.pins.kindAlbum} · Daft Punk`);
    expect(libraryPinSubtitle(pins[3])).toBe(libraryStrings.pins.kindArtist);
    expect(libraryPinTitle(pins[4])).toBe(libraryStrings.library.likedTracks);
  });

  it('uses the server limit text in German', () => {
    expect(libraryStrings.pins.limitReached(8)).toBe('Du kannst höchstens 8 Einträge anheften');
  });
});

describe('LibraryPinnedGrid', () => {
  it('renders „Angeheftet“ as a two-column grid whose tiles open their target', () => {
    const onOpenPin = vi.fn();
    const onSort = vi.fn();
    const grid = LibraryPinnedGrid({ pins, apiBase: API, onOpenPin, onSort });
    expect(textContent(grid)).toContain(libraryStrings.pins.title);
    const tiles = pins.map((item) => byTestId(grid, `library-pin-${item.kind}-${item.item_id}`));
    expect(tiles).toHaveLength(5);
    (tiles[2].props.onPress as () => void)();
    expect(onOpenPin).toHaveBeenCalledWith(pins[2]);
    expect(tiles[0].props.accessibilityLabel).toBe(
      libraryStrings.pins.open('Morgens', libraryStrings.pins.kindPlaylist),
    );
    // The playlist cover is resolved against the API; the artist is round.
    const artworks = byType(grid, 'Artwork');
    expect(artworks.map((art) => art.props.uri)).toContain(`${API}/api/playlists/12/cover`);
    expect(artworks.find((art) => art.props.shape === 'round')?.props.uri).toBe('https://img.test/dp.jpg');
    (byTestId(grid, 'library-pinned-sort').props.onPress as () => void)();
    expect(onSort).toHaveBeenCalledOnce();
  });

  it('has no sort button for a single pin or on TV, and refuses to render empty', () => {
    expect(
      queryByTestId(LibraryPinnedGrid({ pins: [pins[0]], apiBase: API, onOpenPin: vi.fn(), onSort: vi.fn() }), 'library-pinned-sort'),
    ).toBeNull();
    expect(
      queryByTestId(LibraryPinnedGrid({ pins, apiBase: API, onOpenPin: vi.fn() }), 'library-pinned-sort'),
    ).toBeNull();
    expect(() => LibraryPinnedGrid({ pins: [], apiBase: API, onOpenPin: vi.fn() })).toThrow('without pins');
  });

  it('marks pinned rows with a labelled glyph', () => {
    const glyph = LibraryPinnedGlyph({ testID: 'g' });
    expect(byTestId(glyph, 'g').props.accessibilityLabel).toBe(libraryStrings.pins.pinnedBadge);
  });
});

describe('pin controls', () => {
  it('offers „Anheften“ and „Lösen“ in sheets', () => {
    const state = control();
    const row = LibraryPinActionRow({ state, testID: 'pin' });
    expect(byTestId(row, 'pin').props.accessibilityLabel).toBe(libraryStrings.pins.pin);
    (byTestId(row, 'pin').props.onPress as () => void)();
    expect(state.toggle).toHaveBeenCalledOnce();

    const pinned = LibraryPinActionRow({ state: control({ pinned: true }), testID: 'pin' });
    expect(byTestId(pinned, 'pin').props.accessibilityLabel).toBe(libraryStrings.pins.unpin);

    const loading = LibraryPinActionRow({ state: control({ ready: false }), testID: 'pin' });
    expect(byTestId(loading, 'pin').props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('turns a failed pin-state load into a visible retry, not a guess', () => {
    const state = control({ failed: true, ready: false });
    const row = LibraryPinActionRow({ state, testID: 'pin' });
    expect(byTestId(row, 'pin').props.accessibilityLabel).toBe(libraryStrings.pins.loadFailed);
    (byTestId(row, 'pin').props.onPress as () => void)();
    expect(state.retry).toHaveBeenCalledOnce();
    expect(state.toggle).not.toHaveBeenCalled();

    const button = LibraryPinButton({ state, title: 'Discovery', testID: 'album-pin' });
    expect(byTestId(button, 'album-pin').props.accessibilityLabel).toBe(libraryStrings.pins.loadFailed);
  });

  it('labels the hero toggle with the item name and its state', () => {
    const off = LibraryPinButton({ state: control(), title: 'Discovery', testID: 'album-pin' });
    expect(byTestId(off, 'album-pin').props).toMatchObject({
      accessibilityLabel: libraryStrings.pins.pinItem('Discovery'),
      accessibilityState: { selected: false, disabled: false },
    });
    const on = LibraryPinButton({ state: control({ pinned: true, busy: true }), title: 'Discovery', testID: 'album-pin' });
    expect(byTestId(on, 'album-pin').props).toMatchObject({
      accessibilityLabel: libraryStrings.pins.unpinItem('Discovery'),
      accessibilityState: { selected: true, disabled: true },
    });
  });
});

describe('FolderActionsSheet pin action', () => {
  it('pins the folder from its ⋯ sheet and shows a toggle failure there', () => {
    const state = control({ pinned: true });
    const sheet = FolderActionsSheet({
      visible: true,
      onClose: vi.fn(),
      busy: false,
      error: 'Du kannst höchstens 8 Einträge anheften',
      onRename: vi.fn(),
      onDelete: vi.fn(),
      pin: state,
    });
    const row = byTestId(sheet, 'folder-pin');
    expect(row.props.accessibilityLabel).toBe(libraryStrings.pins.unpin);
    (row.props.onPress as () => void)();
    expect(state.toggle).toHaveBeenCalledOnce();
    expect(textContent(byTestId(sheet, 'folder-actions-error'))).toEqual([
      'Du kannst höchstens 8 Einträge anheften',
    ]);
  });
});

describe('LibraryPinOrderSheet', () => {
  it('lists pins with drag handles, saves the new order and shows a save error', () => {
    const onReorder = vi.fn();
    const sheet = LibraryPinOrderSheet({
      visible: true,
      onClose: vi.fn(),
      pins,
      apiBase: API,
      busy: false,
      error: 'Die Reihenfolge konnte nicht gespeichert werden.',
      onReorder,
    });
    expect(byTestId(sheet, 'library-pin-order-error').props.accessibilityRole).toBe('alert');
    const list = elements(sheet).find((element) => element.type === 'DragReorderList');
    if (list === undefined) throw new Error('DragReorderList missing');
    expect(list.props.items).toBe(pins);
    expect((list.props.keyOf as (p: LibraryPin) => string)(pins[1])).toBe('folder:4');
    expect((list.props.labelOf as (p: LibraryPin) => string)(pins[4])).toBe(libraryStrings.library.likedTracks);
    const reversed = [...pins].reverse();
    (list.props.onReorder as (next: LibraryPin[]) => void)(reversed);
    expect(onReorder).toHaveBeenCalledWith(reversed);
  });
});
