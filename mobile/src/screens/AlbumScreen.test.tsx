import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlbumDetail } from '../api/types';
import { queryKeys } from '../data';
import { resetServer, server } from '../test/app';
import { elements, textContent } from '../test/render';
import { openScreen, queryClient, song, type OpenScreen } from '../test/screen';
import { setTvModeOverride } from '../tv';
import AlbumScreen from './AlbumScreen';
import { catalogStrings } from './catalogStrings';

const player = vi.hoisted(() => ({ playTrackRow: vi.fn(), playTracks: vi.fn(), togglePlay: vi.fn() }));
const openShareSheet = vi.hoisted(() => vi.fn());

vi.mock('react-native', async () => (await import('../test/app')).reactNative());
vi.mock('../api/client', async () => (await import('../test/app')).apiClient());
vi.mock('../api/endpoints', async (original) => (await import('../test/app')).endpoints(await original()));
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: async () => null } }));
vi.mock('@react-native-community/netinfo', () => ({ default: { addEventListener: () => () => undefined } }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 7 } }) }));
vi.mock('../hooks/useBottomInset', () => ({ useBottomInset: () => 96 }));
vi.mock('../hooks/useHaptics', () => ({ triggerHaptic: vi.fn(), useHaptics: () => ({ trigger: vi.fn() }) }));
vi.mock('../components/AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../components/track/StandardTrackRow', () => ({ default: 'StandardTrackRow' }));
vi.mock('../components/trackActions', () => ({ showTrackActions: vi.fn() }));
vi.mock('../components/library/autoBrowse', () => ({ refreshAutoBrowse: vi.fn(), refreshOfflineAutoBrowse: vi.fn() }));
vi.mock('../offline/runtime', () => ({}));
vi.mock('../offline/wifiQueue', () => ({}));
vi.mock('../player/controller', () => player);
vi.mock('../player/player', () => ({ default: {} }));
vi.mock('../social/sendToFriend/shareSheetStore', () => ({ openShareSheet }));

const album: AlbumDetail = {
  id: '55', title: 'Horizon', artist: 'Solstice', artist_id: '9', cover: '', release_date: '2026-01-01',
  nb_tracks: 2, tracks: [song('1', 'First'), song('2', 'Second')],
};
const SAVE = 'PUT /api/me/albums/55';

let screen: OpenScreen;
const open = (client = queryClient()) => {
  screen = openScreen(<AlbumScreen albumId="55" onOpenAlbum={vi.fn()} onOpenArtist={onOpenArtist} />, client);
};
const onOpenArtist = vi.fn();

beforeEach(() => {
  resetServer();
  vi.clearAllMocks();
  server.getAlbum = () => album;
  server[SAVE] = () => { throw new Error('HTTP 503'); };
  server['GET /api/me/albums/contains?ids=55'] = () => ({ 55: false });
  server['GET /api/me/library/pins'] = () => [];
  player.playTracks.mockResolvedValue(undefined);
  player.playTrackRow.mockResolvedValue(undefined);
});
afterEach(() => {
  screen.unmount();
  setTvModeOverride(null);
});

describe('AlbumScreen', () => {
  it('shows a cover already known from a list while the album loads', async () => {
    const client = queryClient();
    client.setQueryData(queryKeys.catalog.newReleases(), [album]);
    open(client);
    expect(screen.props('album-title').children).toBe('Horizon');
    expect(screen.shows('album-loading')).toBe(true);
    expect(screen.props('album-shuffle').disabled).toBe(true);
    await screen.settle();
    expect(screen.shows('album-loading')).toBe(false);
  });

  it('plays the album shuffled and from a tapped song', async () => {
    open();
    await screen.settle();
    await screen.press('album-shuffle');
    expect(player.playTracks).toHaveBeenCalledExactlyOnceWith(
      album.tracks, 0, expect.objectContaining({ shuffleAll: true }),
    );
    (screen.props('album-track-2-1').onPlay as () => void)();
    expect(player.playTrackRow).toHaveBeenCalledExactlyOnceWith(album.tracks, 1, expect.anything());
    expect(player.playTrackRow.mock.calls[0][2]).toMatchObject({ context: { type: 'album', id: '55' } });
  });

  it('opens the artist, whose link keeps its focus ring while the page updates', async () => {
    open();
    await screen.settle();
    const link = () => JSON.stringify(screen.props('album-artist-9').children);
    const unfocused = link();
    (screen.props('album-artist-9').onFocus as () => void)();
    const focused = link();
    expect(focused).not.toBe(unfocused);
    await screen.press('album-save');
    expect(screen.shows('album-runtime-error')).toBe(true);
    expect(link()).toBe(focused);
    await screen.press('album-artist-9');
    expect(onOpenArtist).toHaveBeenCalledWith({ artistId: '9', name: 'Solstice' });
  });

  it('offers save, download and more, in that order', async () => {
    open();
    await screen.settle();
    const ids = elements(screen.tree).map(({ props }) => props.testID);
    const actions = ['album-save', 'album-download', 'album-more'];
    expect(ids.filter((id) => actions.includes(id as string))).toEqual(actions);
  });

  it('shares the album from the more menu', async () => {
    open();
    await screen.settle();
    await screen.press('album-more');
    await screen.press('album-share');
    expect(openShareSheet).toHaveBeenCalledExactlyOnceWith({
      kind: 'album', albumId: '55', title: 'Horizon', artist: 'Solstice', cover: null,
    });
  });

  it('shows that saving failed until it works', async () => {
    open();
    await screen.settle();
    expect(screen.shows('album-runtime-error')).toBe(false);
    await screen.press('album-save');
    expect(textContent(screen.tree)).toContain(catalogStrings.album.saveFailed);
    server[SAVE] = () => undefined;
    await screen.press('album-save');
    expect(screen.shows('album-runtime-error')).toBe(false);
  });

  it('leaves only Save beside Play and Shuffle on TV', async () => {
    setTvModeOverride(true);
    open();
    await screen.settle();
    expect(screen.shows('album-save')).toBe(true);
    expect(screen.shows('album-download')).toBe(false);
    expect(screen.shows('album-more')).toBe(false);
    expect(screen.props('album-play-all').hasTVPreferredFocus).toBe(true);
  });
});
