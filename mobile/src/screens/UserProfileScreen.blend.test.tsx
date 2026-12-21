/* eslint-disable import/first */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
  options: null as null | {
    onSuccess: (created: unknown) => void;
    onError: (cause: unknown) => void;
  },
  invalidate: vi.fn(),
  user: { id: 3, display_name: 'Logge', avatar_url: '/api/users/3/avatar?v=2' } as
    | { id: number; display_name: string | null; avatar_url: string | null }
    | null,
  isTv: false,
  profile: undefined as unknown,
}));

vi.mock('react', async (importOriginal) =>
  (await import('../components/blend/blendTestHarness')).mockReact(await importOriginal<object>()),
);
vi.mock('react-native', () => ({
  Animated: { View: 'Animated.View' },
  Easing: {},
  Image: 'Image',
  Modal: 'Modal',
  RefreshControl: 'RefreshControl',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: mocks.profile, isPending: false, isError: false, isFetching: false }),
  useQueryClient: () => ({ invalidateQueries: mocks.invalidate }),
  useMutation: (options: typeof mocks.options) => {
    mocks.options = options;
    return { mutate: mocks.mutate, isPending: mocks.isPending };
  },
}));
vi.mock('../components/blend/BlendCreationOverlay', () => ({
  BlendCreationOverlay: 'BlendCreationOverlay',
}));
vi.mock('../components/catalog/CatalogCards', () => ({
  CatalogArtistCard: 'CatalogArtistCard',
  HorizontalCatalogRail: 'HorizontalCatalogRail',
}));
vi.mock('../components/library/LibraryRows', () => ({ LibraryPlaylistRow: 'LibraryPlaylistRow' }));
vi.mock('../components/library/InlineNotice', () => ({ InlineNotice: 'InlineNotice' }));
vi.mock('../components/ui', () => ({
  ActionButton: 'ActionButton',
  AppText: 'AppText',
  Artwork: 'Artwork',
  BlendCover: 'BlendCover',
  EmptyState: 'EmptyState',
  ErrorState: 'ErrorState',
  SectionHeader: 'SectionHeader',
  Surface: 'Surface',
  TrackRowSkeleton: 'TrackRowSkeleton',
}));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('../config', () => ({ getCurrentApiBase: () => 'https://music.example.test' }));
vi.mock('../data', () => ({
  musicCacheScope: () => 'scope',
  musicQueries: { publicProfile: vi.fn() },
  musicRepository: { createPlaylistBlend: vi.fn() },
  queryKeys: { playlists: { owned: (scope: string) => ['playlists', 'owned', scope] } },
}));
vi.mock('../hooks/useBottomInset', () => ({ useBottomInset: () => 96 }));
vi.mock('../components/social/FollowUserButton', () => ({ FollowUserButton: 'FollowUserButton' }));
vi.mock('../tv', () => ({
  TvFocusScope: 'TvFocusScope',
  useTvEnvironment: () => ({ isTv: mocks.isTv, cardSize: 160 }),
}));

import type React from 'react';
import type { PlaylistBlendResult, PublicProfile } from '../api/types';
import { mountWithHooks, type MountedComponent } from '../components/blend/blendTestHarness';
import { wave2Strings } from '../localization/wave2Strings';
import { byTestId, elements, queryByTestId, type TestElement } from '../test/render';
import UserProfileScreen, { TasteBlendCard, UserProfileView } from './UserProfileScreen';

const API = 'https://music.example.test';
const partner: PublicProfile = {
  id: 42,
  display_name: 'Jule',
  avatar_url: '/api/users/42/avatar?v=7',
  playlists: [],
  top_artists: [],
};
const result: PlaylistBlendResult = {
  playlist: {
    id: 77,
    name: 'Blend: Logge × Jule',
    description: null,
    cover_url: null,
    is_public: false,
    is_owner: true,
    owner_id: 3,
    owner_name: 'Logge',
    owner_avatar_url: null,
    is_collaborative: true,
    is_collaborator: false,
    can_edit_tracks: true,
    collaborators: [],
    collaborator_count: 1,
    revision: 1,
    is_blend: true,
    blend_members: [
      { id: 3, display_name: 'Logge', avatar_url: '/api/users/3/avatar?v=2' },
      { id: 42, display_name: 'Jule', avatar_url: '/api/users/42/avatar?v=7' },
    ],
    tracks: [],
  },
  match_percent: 81,
  shared_artists: ['Air'],
  shared_tracks_count: 4,
  other_user: { id: 42, display_name: 'Jule', avatar_url: '/api/users/42/avatar?v=7' },
};

type CardProps = Parameters<typeof TasteBlendCard>[0];
let card: MountedComponent<CardProps> | null = null;

function mountCard(onOpenPlaylist = vi.fn()) {
  card = mountWithHooks(TasteBlendCard, {
    partner,
    partnerName: 'Jule',
    apiBase: API,
    onOpenPlaylist,
  });
  return { card, onOpenPlaylist };
}

function overlay(tree: React.ReactNode): TestElement | null {
  return elements(tree).find((element) => element.type === 'BlendCreationOverlay') ?? null;
}

function press(tree: React.ReactNode, testID: string) {
  (byTestId(tree, testID).props.onPress as () => void)();
}

describe('UserProfileScreen social actions', () => {
  afterEach(() => {
    mocks.isTv = false;
    mocks.profile = undefined;
  });

  function blendSection(): React.ReactNode {
    mocks.profile = partner;
    const tree = UserProfileScreen({ userId: partner.id, onOpenPlaylist: vi.fn(), onOpenArtist: vi.fn() });
    const view = (tree as React.ReactElement<{ children: React.ReactElement }>).props.children;
    expect(view.type).toBe(UserProfileView);
    return (view.props as { blendSection: React.ReactNode }).blendSection;
  }

  it('offers follow and Taste Blend on the phone', () => {
    expect(blendSection()).not.toBeNull();
  });

  it('leaves both out on Android TV', () => {
    mocks.isTv = true;
    expect(blendSection()).toBeNull();
  });
});

describe('TasteBlendCard', () => {
  beforeEach(() => {
    mocks.mutate.mockReset();
    mocks.invalidate.mockReset();
    mocks.isPending = false;
    mocks.options = null;
    mocks.user = { id: 3, display_name: 'Logge', avatar_url: '/api/users/3/avatar?v=2' };
  });
  afterEach(() => {
    card?.unmount();
    card = null;
  });

  it('opens the creation overlay with both avatars resolved and starts the request', () => {
    const { card: mounted } = mountCard();
    expect(overlay(mounted.tree())).toBeNull();

    press(mounted.tree(), 'user-profile-create-blend');
    mounted.flush();

    expect(mocks.mutate).toHaveBeenCalledOnce();
    const host = overlay(mounted.tree());
    expect(host?.props).toMatchObject({
      request: { status: 'pending' },
      me: { id: 3, display_name: 'Logge', avatar_url: `${API}/api/users/3/avatar?v=2` },
      partner: { id: 42, display_name: 'Jule', avatar_url: `${API}/api/users/42/avatar?v=7` },
      partnerName: 'Jule',
      apiBase: API,
    });
  });

  it('keeps the created blend in the inline card when the overlay was closed early', () => {
    const { card: mounted } = mountCard();
    press(mounted.tree(), 'user-profile-create-blend');
    mounted.flush();
    (overlay(mounted.tree())?.props.onClose as () => void)();
    mounted.flush();
    expect(overlay(mounted.tree())).toBeNull();

    mocks.options?.onSuccess(result);
    mounted.flush();

    const tree = mounted.tree();
    expect(overlay(tree)).toBeNull();
    expect(byTestId(tree, 'user-profile-blend-result')).toBeDefined();
    expect(byTestId(tree, 'user-profile-blend-cover').props.members).toEqual([
      { id: 3, display_name: 'Logge', avatar_url: `${API}/api/users/3/avatar?v=2` },
      { id: 42, display_name: 'Jule', avatar_url: `${API}/api/users/42/avatar?v=7` },
    ]);
    expect(mocks.invalidate).toHaveBeenCalledWith({ queryKey: ['playlists', 'owned', 'scope'] });
  });

  it('hands the success to the overlay and opens the new playlist from it', () => {
    const { card: mounted, onOpenPlaylist } = mountCard();
    press(mounted.tree(), 'user-profile-create-blend');
    mounted.flush();
    mocks.options?.onSuccess(result);
    mounted.flush();

    const host = overlay(mounted.tree());
    expect(host?.props.request).toEqual({ status: 'success', result });
    (host?.props.onOpenPlaylist as (id: number) => void)(77);
    mounted.flush();

    expect(onOpenPlaylist).toHaveBeenCalledWith({
      kind: 'playlist',
      playlistId: 77,
      name: 'Blend: Logge × Jule',
    });
    expect(overlay(mounted.tree())).toBeNull();
  });

  it('passes a failure with its detail to the overlay and the inline card, and retries', () => {
    const { card: mounted } = mountCard();
    press(mounted.tree(), 'user-profile-create-blend');
    mounted.flush();
    mocks.options?.onError(new Error('HTTP 502: upstream down'));
    mounted.flush();

    const tree = mounted.tree();
    expect(overlay(tree)?.props.request).toEqual({ status: 'error', detail: 'HTTP 502: upstream down' });
    expect(byTestId(tree, 'user-profile-blend-error').props).toMatchObject({
      message: wave2Strings.blend.failed,
      detail: 'HTTP 502: upstream down',
    });

    (overlay(tree)?.props.onRetry as () => void)();
    mounted.flush();
    expect(mocks.mutate).toHaveBeenCalledTimes(2);
    expect(overlay(mounted.tree())?.props.request).toEqual({ status: 'pending' });
    expect(queryByTestId(mounted.tree(), 'user-profile-blend-error')).toBeNull();
  });

  it('sends one request for a double tap and for Retry while a request runs', () => {
    const { card: mounted } = mountCard();
    const create = byTestId(mounted.tree(), 'user-profile-create-blend');
    // Both taps land before React re-renders with isPending.
    (create.props.onPress as () => void)();
    (create.props.onPress as () => void)();
    mounted.flush();
    expect(mocks.mutate).toHaveBeenCalledOnce();

    (overlay(mounted.tree())?.props.onRetry as () => void)();
    expect(mocks.mutate).toHaveBeenCalledOnce();

    mocks.options?.onError(new Error('HTTP 502: upstream down'));
    mounted.flush();
    const retry = overlay(mounted.tree())?.props.onRetry as () => void;
    retry();
    retry();
    mounted.flush();
    expect(mocks.mutate).toHaveBeenCalledTimes(2);
  });

  it('is not offered on your own profile', () => {
    mocks.user = { id: 42, display_name: 'Jule', avatar_url: null };
    const { card: mounted } = mountCard();
    expect(mounted.tree()).toBeNull();
  });
});
