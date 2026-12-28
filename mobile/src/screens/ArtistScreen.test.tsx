import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentApiBase } from '../config';
import { musicCacheScope, queryKeys } from '../data';
import { requests, resetServer, server } from '../test/app';
import { flatStyle, textContent } from '../test/render';
import { openScreen, queryClient, song, type OpenScreen } from '../test/screen';
import { setTvModeOverride } from '../tv';
import ArtistScreen from './ArtistScreen';
import { catalogStrings } from './catalogStrings';

const player = vi.hoisted(() => ({ playTrackRow: vi.fn(), playTracks: vi.fn(), togglePlay: vi.fn() }));

vi.mock('react-native', async () => (await import('../test/app')).reactNative());
vi.mock('../api/client', async () => (await import('../test/app')).apiClient());
vi.mock('../api/endpoints', async (original) => (await import('../test/app')).endpoints(await original()));
const openRadio = vi.hoisted(() => vi.fn(() => 'opened'));
vi.mock('../navigation/rootNavigation', () => ({ openRadioInActiveTab: openRadio }));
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

const solstice = { id: '9', name: 'Solstice', picture: '' };
const popular = { ...song('1', 'First'), artist: 'Solstice', artist_id: '9', artists: [{ id: '9', name: 'Solstice' }] };
const heard = (playCount: number) => ({
  artistId: '9', playCount, listeningSec: 0, firstPlayedAt: null, lastPlayedAt: null, topTracks: [],
});
const unreachable = () => { throw new Error('HTTP 503'); };

let screen: OpenScreen;
const open = (client = queryClient()) => {
  screen = openScreen(<ArtistScreen artistId="9" onOpenAlbum={vi.fn()} onOpenArtist={vi.fn()} />, client);
};

beforeEach(() => {
  resetServer();
  vi.clearAllMocks();
  Object.assign(server, {
    getArtistProfile: () => ({ ...solstice, fans: 500, albums_count: 2 }),
    getArtistTop: () => [popular],
    getArtistAlbums: () => [],
    getArtistRelated: () => [],
    getArtistAbout: () => ({ bio: '', tags: [], listeners: 0 }),
    getTrackPlayCounts: () => ({ 1: 3 }),
    getPersonalArtistStats: () => heard(0),
    getLikes: () => [],
    followingContains: () => ({ 9: false }),
    'GET /api/me/library/pins': () => [],
  });
  player.playTracks.mockResolvedValue(undefined);
});
afterEach(() => {
  screen.unmount();
  setTvModeOverride(null);
});

describe('ArtistScreen', () => {
  it('opens a tag station without starting playback or loading its recommendations on the artist screen', async () => {
    server.getArtistAbout = () => ({ bio: '', tags: ['deep house'], listeners: 0 });
    open();
    await screen.settle();
    await screen.press('artist-tag-0');
    expect(openRadio).toHaveBeenCalledWith({ kind: 'tag', stationId: 'deep house' });
    expect(player.playTracks).not.toHaveBeenCalled();
    expect(requests).not.toContain('getMood');
  });

  it('shows an artist already known from a list while the page loads', async () => {
    const client = queryClient();
    client.setQueryData(queryKeys.follows.artists(musicCacheScope(getCurrentApiBase(), 7)), [solstice]);
    open(client);
    expect(screen.props('artist-title').children).toBe('Solstice');
    expect(screen.shows('artist-track-1-0')).toBe(false);
    await screen.settle();
    expect(screen.shows('artist-track-1-0')).toBe(true);
  });

  it('leaves out „Du & {Name}" for an artist never played', async () => {
    open();
    await screen.settle();
    expect(requests).toContain('getPersonalArtistStats');
    expect(screen.shows('artist-personal-stats')).toBe(false);
  });

  it('says when the personal numbers failed to load and tries again', async () => {
    server.getPersonalArtistStats = unreachable;
    open();
    await screen.settle();
    expect(textContent(screen.tree)).toContain(catalogStrings.artist.personal.failed);
    server.getPersonalArtistStats = () => heard(0);
    await screen.press('artist-personal-stats-retry');
    expect(screen.shows('artist-personal-stats')).toBe(false);
  });

  it('is only for playing on TV, side by side, even when a shelf fails', async () => {
    setTvModeOverride(true);
    server.getArtistRelated = unreachable;
    open();
    await screen.settle();
    // The app shell already keeps the overscan free.
    expect(flatStyle(screen.props('artist-screen').style)).not.toHaveProperty('paddingTop');
    expect(screen.props('artist-tv-hero-pane').contentContainerStyle).toEqual({ paddingBottom: 96 });
    expect(screen.shows('artist-tv-tracks-pane')).toBe(true);
    expect(screen.shows('artist-track-1-0')).toBe(true);
    await screen.press('artist-shuffle');
    expect(player.playTracks.mock.calls[0][0]).toEqual([popular]);
    expect(screen.shows('artist-song-search')).toBe(false);
    expect(screen.shows('artist-personal-stats')).toBe(false);
    expect(requests).not.toContain('getArtistAbout');
    expect(requests).not.toContain('getPersonalArtistStats');
  });
});
