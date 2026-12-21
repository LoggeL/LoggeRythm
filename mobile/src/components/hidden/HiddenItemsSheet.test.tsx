import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HiddenItem } from '../../hidden/api';
import { byTestId, elements, queryByTestId } from '../../test/render';
import HiddenItemsSheet, {
  HiddenItemsSheetView,
  unhideHiddenItem,
  type HiddenItemsSheetViewProps,
} from './HiddenItemsSheet';
import { HiddenItemsPanelView, hiddenSummaryText } from './HiddenItemsPanel';

const mocks = vi.hoisted(() => ({
  unhideItem: vi.fn(async (_kind: string, _id: string) => undefined),
  invalidate: vi.fn(async (_client: unknown, _scope: string) => undefined),
  removeFromHiddenCache: vi.fn(),
  refreshAutoBrowse: vi.fn(async () => undefined),
  hidden: {
    isPending: false,
    isError: false,
    isFetching: false,
    error: null as unknown,
    data: [] as HiddenItem[],
    refetch: vi.fn(),
  },
  scope: 'account-7' as string | null,
  stateSlots: [] as unknown[],
  stateCursor: 0,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    default: actual,
    useState: <T,>(initial: T): [T, (next: T | ((prev: T) => T)) => void] => {
      const index = mocks.stateCursor++;
      if (!(index in mocks.stateSlots)) mocks.stateSlots[index] = initial;
      const setter = (next: T | ((prev: T) => T)) => {
        mocks.stateSlots[index] = typeof next === 'function'
          ? (next as (prev: T) => T)(mocks.stateSlots[index] as T)
          : next;
      };
      return [mocks.stateSlots[index] as T, setter];
    },
  };
});
vi.mock('react-native', () => ({
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  View: 'View',
}));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ client: true }) }));
vi.mock('../../hidden/api', () => ({ unhideItem: mocks.unhideItem }));
vi.mock('../../hidden/autoBrowse', () => ({ refreshAutoBrowseAfterHiddenChange: mocks.refreshAutoBrowse }));
vi.mock('../../hidden/queries', () => ({
  invalidateAfterHiddenChange: mocks.invalidate,
  removeFromHiddenCache: mocks.removeFromHiddenCache,
  useHiddenItems: () => mocks.hidden,
  useHiddenScope: () => mocks.scope,
  hiddenCounts: vi.fn(),
}));
vi.mock('../library/InlineNotice', () => ({ InlineNotice: 'InlineNotice' }));
vi.mock('../profile/ProfileGroup', () => ({ ProfileGroup: 'ProfileGroup' }));
vi.mock('../ui', () => ({
  ActionButton: 'ActionButton',
  AppText: 'AppText',
  Artwork: 'Artwork',
  BottomSheet: 'BottomSheet',
  EmptyState: 'EmptyState',
  ErrorState: 'ErrorState',
  TrackRowSkeleton: 'TrackRowSkeleton',
}));

const TRACK: HiddenItem = {
  kind: 'track',
  id: '100',
  title: 'Midnight Signal',
  subtitle: 'Primary Artist',
  cover: 'https://cdn.example.test/100.jpg',
  hidden_at: '2026-12-01T10:00:00Z',
};
const ARTIST: HiddenItem = {
  kind: 'artist',
  id: '7',
  title: 'Loud Band',
  subtitle: '',
  cover: null,
  hidden_at: '2026-12-02T10:00:00Z',
};

function view(overrides: Partial<HiddenItemsSheetViewProps> = {}) {
  return HiddenItemsSheetView({
    visible: true,
    onClose: vi.fn(),
    load: { status: 'ready', items: [ARTIST, TRACK] },
    busyKey: null,
    error: null,
    onRetry: vi.fn(),
    onUnhide: vi.fn(),
    ...overrides,
  });
}

function renderSheet(): React.ReactElement<HiddenItemsSheetViewProps> {
  mocks.stateCursor = 0;
  return HiddenItemsSheet({ visible: true, onClose: vi.fn() }) as React.ReactElement<
    HiddenItemsSheetViewProps
  >;
}

describe('HiddenItemsSheetView', () => {
  it('lists hidden tracks and artists in their own sections with cover and name', () => {
    const tree = view();
    expect(byTestId(tree, 'hidden-items-sheet').props.title).toBe('Ausgeblendete Inhalte');
    const tracks = byTestId(tree, 'hidden-items-section-track');
    const artists = byTestId(tree, 'hidden-items-section-artist');
    expect(queryByTestId(tracks, 'hidden-item-track-100')).not.toBeNull();
    expect(queryByTestId(tracks, 'hidden-item-artist-7')).toBeNull();
    expect(queryByTestId(artists, 'hidden-item-artist-7')).not.toBeNull();

    const artwork = elements(byTestId(tree, 'hidden-item-track-100')).find((el) => el.type === 'Artwork');
    expect(artwork?.props).toMatchObject({ uri: TRACK.cover, shape: 'square' });
    const artistArt = elements(byTestId(tree, 'hidden-item-artist-7')).find((el) => el.type === 'Artwork');
    expect(artistArt?.props).toMatchObject({ uri: null, shape: 'round' });

    const unhide = byTestId(tree, 'hidden-item-track-100-unhide');
    expect(unhide.props.label).toBe('Wieder anzeigen');
    expect(unhide.props.accessibilityLabel).toBe('Midnight Signal wieder anzeigen');
  });

  it('says when one section is empty', () => {
    const tree = view({ load: { status: 'ready', items: [ARTIST] } });
    expect(byTestId(tree, 'hidden-items-section-track-empty').props.children).toBe(
      'Keine ausgeblendeten Titel.',
    );
  });

  it('calls onUnhide with the row and marks only that row busy', () => {
    const onUnhide = vi.fn();
    const tree = view({ onUnhide, busyKey: 'artist:7' });
    (byTestId(tree, 'hidden-item-track-100-unhide').props.onPress as () => void)();
    expect(onUnhide).toHaveBeenCalledExactlyOnceWith(TRACK);
    expect(byTestId(tree, 'hidden-item-artist-7-unhide').props.busy).toBe(true);
    expect(byTestId(tree, 'hidden-item-track-100-unhide').props.busy).toBe(false);
    expect(byTestId(tree, 'hidden-item-track-100-unhide').props.disabled).toBe(true);
  });

  it('renders loading, empty and load-error states with retry', () => {
    expect(queryByTestId(view({ load: { status: 'loading' } }), 'hidden-items-loading')).not.toBeNull();
    const empty = byTestId(view({ load: { status: 'ready', items: [] } }), 'hidden-items-empty');
    expect(empty.props.title).toBe('Nichts ausgeblendet');

    const onRetry = vi.fn();
    const failed = byTestId(
      view({ load: { status: 'error', message: 'Kaputt (HTTP 500)', retrying: false }, onRetry }),
      'hidden-items-load-error',
    );
    expect(failed.props.message).toBe('Kaputt (HTTP 500)');
    (failed.props.onRetry as () => void)();
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('shows an action error as an alert', () => {
    const error = byTestId(view({ error: { message: 'Konnte nicht wieder angezeigt werden.', detail: 'offline' } }), 'hidden-items-error');
    expect(error.props).toMatchObject({
      message: 'Konnte nicht wieder angezeigt werden.',
      detail: 'offline',
      live: 'assertive',
    });
  });
});

describe('HiddenItemsSheet', () => {
  beforeEach(() => {
    mocks.stateSlots = [];
    mocks.scope = 'account-7';
    mocks.unhideItem.mockReset();
    mocks.unhideItem.mockResolvedValue(undefined);
    mocks.invalidate.mockReset();
    mocks.invalidate.mockResolvedValue(undefined);
    mocks.removeFromHiddenCache.mockClear();
    mocks.hidden = {
      isPending: false,
      isError: false,
      isFetching: false,
      error: null,
      data: [TRACK, ARTIST],
      refetch: vi.fn(),
    };
  });

  it('unhides an entry and refreshes the hidden list and recommendations', async () => {
    const tree = renderSheet();
    (tree.props.onUnhide as (item: HiddenItem) => void)(TRACK);
    expect(renderSheet().props.busyKey).toBe('track:100');
    await vi.waitFor(() => expect(renderSheet().props.busyKey).toBeNull());
    expect(mocks.unhideItem).toHaveBeenCalledExactlyOnceWith('track', '100');
    expect(mocks.removeFromHiddenCache).toHaveBeenCalledExactlyOnceWith(
      { client: true },
      'account-7',
      TRACK,
    );
    expect(mocks.invalidate).toHaveBeenCalledExactlyOnceWith({ client: true }, 'account-7');
    expect(renderSheet().props.error).toBeNull();
  });

  it('frees the row as soon as the server stored it, without waiting for the refetch', async () => {
    mocks.invalidate.mockReturnValue(new Promise<undefined>(() => undefined));
    (renderSheet().props.onUnhide as (item: HiddenItem) => void)(TRACK);
    await vi.waitFor(() => expect(renderSheet().props.busyKey).toBeNull());
    expect(mocks.removeFromHiddenCache).toHaveBeenCalledOnce();
    expect(mocks.invalidate).toHaveBeenCalledOnce();
  });

  it('shows a failed background refresh instead of swallowing it', async () => {
    mocks.invalidate.mockRejectedValue(new Error('cache gone'));
    (renderSheet().props.onUnhide as (item: HiddenItem) => void)(TRACK);
    await vi.waitFor(() => expect(renderSheet().props.error).not.toBeNull());
    expect(renderSheet().props.error).toEqual({
      message: 'Gespeichert, aber Mixe und Empfehlungen konnten nicht aktualisiert werden.',
      detail: 'cache gone',
    });
  });

  it('keeps a failed unhide visible instead of swallowing it', async () => {
    mocks.unhideItem.mockRejectedValue(new Error('HTTP 502'));
    (renderSheet().props.onUnhide as (item: HiddenItem) => void)(ARTIST);
    await vi.waitFor(() => expect(renderSheet().props.error).not.toBeNull());
    expect(renderSheet().props.error).toEqual({
      message: 'Konnte nicht wieder angezeigt werden.',
      detail: 'HTTP 502',
    });
    expect(mocks.invalidate).not.toHaveBeenCalled();
    expect(mocks.removeFromHiddenCache).not.toHaveBeenCalled();
  });

  it('turns a failed load into an error with the cause and a retry', () => {
    mocks.hidden = {
      ...mocks.hidden,
      isError: true,
      error: new Error('HTTP 500'),
      data: undefined as unknown as HiddenItem[],
    };
    const tree = renderSheet();
    expect(tree.props.load).toEqual({
      status: 'error',
      message: 'Ausgeblendete Inhalte konnten nicht geladen werden.',
      detail: 'HTTP 500',
      retrying: false,
    });
    (tree.props.onRetry as () => void)();
    expect(mocks.hidden.refetch).toHaveBeenCalledOnce();
  });

  it('unhideHiddenItem propagates a server failure', async () => {
    mocks.unhideItem.mockRejectedValue(new Error('HTTP 401'));
    mocks.refreshAutoBrowse.mockClear();
    await expect(unhideHiddenItem({} as never, 'account-7', TRACK, vi.fn())).rejects.toThrow(
      'HTTP 401',
    );
    expect(mocks.refreshAutoBrowse).not.toHaveBeenCalled();
  });

  it('unhideHiddenItem also republishes the car’s inlined mixes', async () => {
    mocks.unhideItem.mockResolvedValue(undefined);
    mocks.refreshAutoBrowse.mockClear();
    await unhideHiddenItem({} as never, 'account-7', ARTIST, vi.fn());
    expect(mocks.refreshAutoBrowse).toHaveBeenCalledOnce();
  });
});

describe('HiddenItemsPanel', () => {
  it('summarises counts as „N Titel, M Künstler" and opens the sheet', () => {
    expect(hiddenSummaryText({ status: 'ready', tracks: 3, artists: 1 })).toBe('3 Titel, 1 Künstler');
    expect(hiddenSummaryText({ status: 'loading' })).toBe('Wird geladen …');
    expect(hiddenSummaryText({ status: 'error' })).toBe('Konnte nicht geladen werden.');

    const onOpen = vi.fn();
    const tree = HiddenItemsPanelView({ summary: { status: 'ready', tracks: 0, artists: 2 }, onOpen });
    expect(tree.props.title).toBe('Ausgeblendete Inhalte');
    expect(byTestId(tree, 'profile-hidden-items-summary').props.children).toBe('0 Titel, 2 Künstler');
    const open = tree.props.trailing as React.ReactElement<{ testID: string; onPress: () => void }>;
    expect(open.props.testID).toBe('profile-hidden-items-open');
    open.props.onPress();
    expect(onOpen).toHaveBeenCalledOnce();
  });
});
