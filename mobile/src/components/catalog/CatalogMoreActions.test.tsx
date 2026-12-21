import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlbumDetail } from '../../api/types';
import { catalogStrings } from '../../screens/catalogStrings';
import { libraryStrings } from '../../screens/libraryStrings';
import { byTestId, textContent } from '../../test/render';
import type { LibraryPinControlState } from '../library/LibraryPins';
import { AlbumMoreActions } from './AlbumMoreActions';
import { CatalogActionsSheet, type CatalogMoreActionsProps } from './CatalogMoreActions';

const mocks = vi.hoisted(() => ({
  saved: undefined as Record<string, boolean> | undefined,
  usePinToggle: vi.fn(),
}));

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Image: 'Image',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../library/DragReorderList', () => ({ DragReorderList: 'DragReorderList' }));
vi.mock('../ui', async (original) => ({
  ...(await original<typeof import('../ui')>()),
  BottomSheet: 'BottomSheet',
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: mocks.saved }) }));
vi.mock('../../data', () => ({
  libraryPinRef: (kind: string, itemId: string) => ({ kind, item_id: itemId }),
  musicQueries: { savedAlbumsContains: vi.fn() },
}));
vi.mock('../library/useLibraryPins', () => ({ useLibraryPinToggle: mocks.usePinToggle }));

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

const press = (node: ReturnType<typeof byTestId>) => (node.props.onPress as () => void)();

describe('CatalogActionsSheet', () => {
  function sheet(overrides: Partial<Parameters<typeof CatalogActionsSheet>[0]> = {}) {
    const props = {
      id: 'album' as const,
      visible: true,
      title: 'Horizon',
      pin: control(),
      pinBlockedHint: null,
      onShare: vi.fn(),
      onClose: vi.fn(),
      ...overrides,
    };
    return { props, tree: CatalogActionsSheet(props) };
  }

  it('keeps pin and share one tap below ⋯ and closes before running them', () => {
    const { props, tree } = sheet();
    expect(byTestId(tree, 'album-actions-sheet').props.title).toBe('Horizon');
    press(byTestId(tree, 'album-share'));
    expect(props.onClose).toHaveBeenCalledOnce();
    expect(props.onShare).toHaveBeenCalledOnce();
    press(byTestId(tree, 'album-pin'));
    expect(props.onClose).toHaveBeenCalledTimes(2);
    expect(props.pin.toggle).toHaveBeenCalledOnce();
  });

  it('says why an item cannot be pinned yet instead of hiding the action', () => {
    const { tree } = sheet({ id: 'artist', pinBlockedHint: catalogStrings.artist.followToPin });
    const pin = byTestId(tree, 'artist-pin');
    expect(pin.props.disabled).toBe(true);
    expect(textContent(pin)).toEqual([libraryStrings.pins.pin, catalogStrings.artist.followToPin]);
    expect(byTestId(tree, 'artist-share').props.disabled).toBe(false);
  });

  it('keeps the sheet open to retry a failed pin state', () => {
    const { props, tree } = sheet({ pin: control({ failed: true, ready: false }) });
    expect(textContent(byTestId(tree, 'album-pin'))).toContain(libraryStrings.pins.loadFailed);
    press(byTestId(tree, 'album-pin'));
    expect(props.pin.retry).toHaveBeenCalledOnce();
    expect(props.onClose).not.toHaveBeenCalled();
  });
});

describe('AlbumMoreActions', () => {
  const detail: AlbumDetail = {
    id: '55',
    title: 'Horizon',
    artist: 'Solstice',
    artist_id: '7',
    cover: '',
    release_date: '2026-01-01',
    nb_tracks: 12,
    tracks: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.usePinToggle.mockReturnValue(control());
  });

  function actions(overrides: Partial<Parameters<typeof AlbumMoreActions>[0]> = {}) {
    const element = AlbumMoreActions({
      scope: 'account-7',
      albumId: '55',
      title: 'Horizon',
      detail,
      onShare: vi.fn(),
      onResult: vi.fn(),
      ...overrides,
    });
    return element.props as CatalogMoreActionsProps;
  }

  it('pins a saved album with everything the library tile shows', () => {
    mocks.saved = { '55': true };
    expect(actions()).toMatchObject({ id: 'album', disabled: false, pinBlockedHint: null });
    expect(mocks.usePinToggle.mock.lastCall?.[0]).toMatchObject({
      scope: 'account-7',
      target: {
        ref: { kind: 'album', item_id: '55' },
        snapshot: { title: 'Horizon', subtitle: 'Solstice', cover: null, item_count: 12 },
      },
    });
  });

  it('asks to save an unsaved album first, and does not guess while the state is unknown', () => {
    mocks.saved = { '55': false };
    expect(actions().pinBlockedHint).toBe(catalogStrings.album.saveToPin);
    expect(mocks.usePinToggle.mock.lastCall?.[0]).toMatchObject({ target: null });
    mocks.saved = undefined;
    expect(actions().pinBlockedHint).toBeNull();
    expect(mocks.usePinToggle.mock.lastCall?.[0]).toMatchObject({ target: null });
  });

  it('waits for a title before offering anything', () => {
    expect(actions({ title: '', detail: undefined }).disabled).toBe(true);
  });
});
