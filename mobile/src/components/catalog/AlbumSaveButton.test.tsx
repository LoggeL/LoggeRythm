/* eslint-disable import/first */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  useQuery: vi.fn(),
  useMutation: vi.fn(),
  mutate: vi.fn(),
  announce: vi.fn(),
  options: null as null | Record<string, unknown>,
}));

vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: mocks.announce },
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../../api/generatedOperationClient', () => ({ requestGeneratedOperation: vi.fn() }));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: mocks.useQuery,
  useMutation: mocks.useMutation,
  useQueryClient: () => ({ cancelQueries: vi.fn(), invalidateQueries: vi.fn() }),
}));
vi.mock('../../data', async () => ({
  ...(await vi.importActual<typeof import('../../data/savedAlbums')>('../../data/savedAlbums')),
  musicQueries: {
    savedAlbumsContains: (scope: string, ids: string[]) => ({
      queryKey: ['savedAlbumsContains', scope, ids],
    }),
  },
}));

import type React from 'react';
import type { AlbumDetail } from '../../api/types';
import { catalogStrings } from '../../screens/catalogStrings';
import { byTestId } from '../../test/render';
import { AlbumSaveButton, albumSaveFailureMessage } from './AlbumSaveButton';

const detail: AlbumDetail = {
  id: '302127',
  title: 'Discovery',
  artist: 'Daft Punk',
  artist_id: '27',
  cover: '',
  release_date: '2001-03-07',
  nb_tracks: 14,
  tracks: [],
};

function query(overrides: Record<string, unknown> = {}) {
  return {
    data: { '302127': false } as Record<string, boolean> | undefined,
    error: null as Error | null,
    isFetching: false,
    refetch: vi.fn(async () => undefined),
    ...overrides,
  };
}

function render(props: Partial<React.ComponentProps<typeof AlbumSaveButton>> = {}) {
  const onResult = props.onResult ?? vi.fn();
  return {
    onResult,
    button: byTestId(
      <AlbumSaveButton
        scope="account-7"
        albumId="302127"
        detail={'detail' in props ? props.detail : detail}
        onResult={onResult}
      />,
      'album-save',
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.options = null;
  mocks.useMutation.mockImplementation((options: Record<string, unknown>) => {
    mocks.options = options;
    return { mutate: mocks.mutate, isPending: false };
  });
});

describe('AlbumSaveButton', () => {
  it('saves an unsaved album with haptics and the "Album speichern" label', () => {
    mocks.useQuery.mockReturnValue(query());
    const { button, onResult } = render();

    expect(mocks.useQuery).toHaveBeenCalledWith({
      queryKey: ['savedAlbumsContains', 'account-7', ['302127']],
    });
    expect(button.props.accessibilityLabel).toBe(catalogStrings.album.save);
    expect(button.props.accessibilityState).toMatchObject({ selected: false, disabled: false });
    (button.props.onPress as () => void)();
    expect(onResult).toHaveBeenCalledWith(null);
    expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('offers "Aus Bibliothek entfernen" for a saved album and unsaves it', () => {
    mocks.useQuery.mockReturnValue(query({ data: { '302127': true } }));
    const { button } = render();

    expect(button.props.accessibilityLabel).toBe(catalogStrings.album.unsave);
    expect(button.props.accessibilityState).toMatchObject({ selected: true });
    (button.props.onPress as () => void)();
    expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('shows a visible failure message when the toggle fails and announces success', () => {
    mocks.useQuery.mockReturnValue(query());
    const { onResult } = render();
    const options = mocks.options as {
      onError: (error: unknown, nextSaved: boolean, snapshot: undefined) => void;
      onSuccess: (result: undefined, nextSaved: boolean) => void;
    };

    options.onError(new Error('HTTP 503'), true, undefined);
    expect(onResult).toHaveBeenLastCalledWith(catalogStrings.album.saveFailed);
    options.onError(new Error('HTTP 503'), false, undefined);
    expect(onResult).toHaveBeenLastCalledWith(catalogStrings.album.unsaveFailed);
    expect(albumSaveFailureMessage(true)).toBe(catalogStrings.album.saveFailed);

    options.onSuccess(undefined, true);
    expect(onResult).toHaveBeenLastCalledWith(null);
    expect(mocks.announce).toHaveBeenCalledWith(catalogStrings.album.saved);
  });

  it('stays disabled until the album detail and saved state are known', () => {
    mocks.useQuery.mockReturnValue(query());
    const { button } = render({ detail: undefined });
    expect(button.props.accessibilityState).toMatchObject({ disabled: true });
    expect(mocks.useMutation).not.toHaveBeenCalled();

    mocks.useQuery.mockReturnValue(query({ data: undefined, isFetching: true }));
    const loading = render().button;
    expect(loading.props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('turns a failed saved-state lookup into a visible retry instead of guessing', () => {
    const state = query({ data: undefined, error: new Error('offline') });
    mocks.useQuery.mockReturnValue(state);
    const { button } = render();

    expect(button.props.accessibilityLabel).toBe(catalogStrings.album.saveStateFailed);
    (button.props.onPress as () => void)();
    expect(state.refetch).toHaveBeenCalledOnce();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });
});
