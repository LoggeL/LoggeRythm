import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentApiBase } from '../config';
import { musicCacheScope, queryKeys } from '../data';
import { requests, resetServer, server } from '../test/app';
import { textContent } from '../test/render';
import { openScreen, queryClient, song, type OpenScreen } from '../test/screen';
import { resetTvFocusRegistryForTests, setTvModeOverride } from '../tv';
import type { RadioStationParams } from '../navigationLinks';
import RadioStationScreen from './RadioStationScreen';
import { strings } from '../localization';

const player = vi.hoisted(() => ({ playTrackRow: vi.fn(), playTracks: vi.fn(), togglePlay: vi.fn() }));

vi.mock('react-native', async () => (await import('../test/app')).reactNative());
vi.mock('../api/client', async () => (await import('../test/app')).apiClient());
vi.mock('../api/endpoints', async (original) => (await import('../test/app')).endpoints(await original()));
const onAir = vi.hoisted(() => ({ value: null as { id: string; playing: boolean } | null }));
vi.mock('../components/radio/useOnAirStation', () => ({ useOnAirStation: () => onAir.value }));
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

const seed = song('42', 'Sonne');
const nextTrack = song('73', 'Mond');
const bySong = { kind: 'song', stationId: '42' } as const;
const element = (station: RadioStationParams) => (
  <RadioStationScreen station={station} onOpenAlbum={vi.fn()} onOpenArtist={vi.fn()} />
);
let screen: OpenScreen;
const open = (station: RadioStationParams, client = queryClient()) => {
  screen = openScreen(element(station), client);
};
function expectUnchanged() {
  expect(player.playTracks).not.toHaveBeenCalled();
  expect(player.playTrackRow).not.toHaveBeenCalled();
  expect(player.togglePlay).not.toHaveBeenCalled();
}
beforeEach(() => {
  resetServer();
  vi.clearAllMocks();
  onAir.value = null;
  server.getTrack = () => seed;
  server.getRadio = () => [nextTrack, seed, nextTrack];
  server.getMood = () => [nextTrack, nextTrack];
  player.playTracks.mockResolvedValue(undefined);
  player.playTrackRow.mockResolvedValue(undefined);
});
afterEach(() => {
  screen.unmount();
  setTvModeOverride(null);
  resetTvFocusRegistryForTests();
});

describe('RadioStationScreen', () => {
  it.each([false, true])('shows the seed once and only plays when pressed (TV %s)', async (tv) => {
    setTvModeOverride(tv);
    open(bySong);
    expect(screen.shows('radio-station-loading')).toBe(true);
    await screen.settle();
    expect(screen.props('radio-station-title').children).toBe('Sonne');
    expect(screen.shows('radio-station-track-42-0')).toBe(true);
    expect(screen.shows('radio-station-track-73-1')).toBe(true);
    expect(screen.props('radio-station-play').accessibilityLabel).toBe(strings.radio.playStation);
    expectUnchanged();
    await screen.press('radio-station-play');
    expect(player.playTracks).toHaveBeenCalledExactlyOnceWith([seed, nextTrack], 0, {
      radio: true, context: { type: 'radio', id: '42', label: strings.queue.trackRadioContext('Sonne') },
    });
  });

  it('starts on the selected row even if a different station is on air', async () => {
    onAir.value = { id: 'mood:chill', playing: true };
    open(bySong);
    await screen.settle();
    expectUnchanged();
    (screen.props('radio-station-track-73-1').onPlay as () => void)();
    await screen.settle();
    expect(player.playTracks).toHaveBeenCalledWith([seed, nextTrack], 1, expect.objectContaining({ radio: true }));
    expect(player.togglePlay).not.toHaveBeenCalled();
  });

  it.each([true, false])('keeps the active radio at its current position (playing %s)', async (playing) => {
    onAir.value = { id: '42', playing };
    open(bySong);
    await screen.settle();
    expectUnchanged();
    expect(screen.props('radio-station-play').accessibilityLabel).toBe(playing ? strings.common.pause : strings.common.play);
    await screen.press('radio-station-play');
    expect(player.togglePlay).toHaveBeenCalledOnce();
    expect(player.playTracks).not.toHaveBeenCalled();
    (screen.props('radio-station-track-73-1').onPlay as () => void)();
    await screen.settle();
    expect(player.playTrackRow).toHaveBeenCalledWith([seed, nextTrack], 1, expect.objectContaining({ radio: true }));
  });

  it('retries an empty station without playing the seed alone', async () => {
    server.getRadio = () => [seed];
    open(bySong);
    await screen.settle();
    expect(screen.shows('radio-station-empty')).toBe(true);
    expect(screen.props('radio-station-play').disabled).toBe(true);
    server.getRadio = () => [nextTrack];
    await screen.press('radio-station-empty-refresh');
    expect(screen.shows('radio-station-track-73-1')).toBe(true);
    expectUnchanged();
  });

  it('rejects a wrong seed, lets users retry and reports a later playback failure separately', async () => {
    server.getTrack = () => nextTrack;
    open(bySong);
    await screen.settle();
    expect(screen.shows('radio-station-error')).toBe(true);
    expect(screen.shows('radio-station-play')).toBe(false);
    server.getTrack = () => seed;
    await screen.press('radio-station-retry');
    expectUnchanged();
    player.playTracks.mockRejectedValueOnce(new Error('InternalPlayerDetails'));
    await screen.press('radio-station-play');
    expect(screen.shows('radio-station-runtime-error')).toBe(true);
    expect(textContent(screen.tree)).not.toContain('InternalPlayerDetails');
  });

  it('aborts an old query and ignores a late response when the station changes', async () => {
    let finish!: (tracks: typeof seed[]) => void;
    let pendingSignal: AbortSignal | undefined;
    server.getRadio = (_id: string, signal?: AbortSignal) => {
      pendingSignal = signal;
      return new Promise<typeof seed[]>((resolve) => { finish = resolve; });
    };
    open(bySong);
    await screen.settle();
    screen.rerender(element({ kind: 'mood', stationId: 'chill' }));
    await screen.settle();
    expect(pendingSignal?.aborted).toBe(true);
    finish([nextTrack]);
    await screen.settle();
    expect(screen.props('radio-station-title').children).toBe(strings.radio.moods.chill.title);
    expect(screen.shows('radio-station-track-42-0')).toBe(false);
    expectUnchanged();
  });

  it('uses the cached genre, keeps the first result and retains the genre context', async () => {
    const cache = queryClient();
    cache.setQueryData(queryKeys.catalog.genres(), [{ id: '132', name: 'Pop' }]);
    server.getGenreChart = () => ({ tracks: [seed, seed, nextTrack] });
    open({ kind: 'genre', stationId: '132' }, cache);
    await screen.settle();
    expect(requests).not.toContain('getGenreProfile');
    expectUnchanged();
    await screen.press('radio-station-play');
    expect(player.playTracks).toHaveBeenCalledWith([seed, nextTrack], 0, {
      radio: true, context: { type: 'radio', id: 'genre:132', label: strings.radio.genreRadio('Pop') },
    });
  });

  it('keeps an artist tag distinct from a mood with the same name', async () => {
    onAir.value = { id: 'mood:chill', playing: true };
    open({ kind: 'tag', stationId: 'chill' });
    await screen.settle();
    expectUnchanged();
    await screen.press('radio-station-play');
    expect(player.playTracks).toHaveBeenCalledWith([nextTrack], 0, {
      radio: true, context: { type: 'radio', id: 'tag:chill', label: strings.radio.genreRadio('chill') },
    });
  });

  it.each(['liked', 'playlist'] as const)('uses only this account’s %s tracks, once per id', async (kind) => {
    const cache = queryClient();
    const seeds = Array.from({ length: 11 }, (_, i) => song(String(i + 1), 'Song'));
    for (const user of [7, 8]) {
      const tracks = user === 7 ? [seeds[0], ...seeds] : [seed];
      const scope = musicCacheScope(getCurrentApiBase(), user);
      cache.setQueryData(queryKeys.library.likes(scope), tracks);
      cache.setQueryData(queryKeys.playlists.detail(scope, 9), { id: 9, name: 'Liste', tracks });
    }
    const radio = vi.fn(() => [nextTrack, nextTrack]);
    server.getSeededRadio = radio;
    open(kind === 'liked' ? { kind } : { kind, stationId: '9' }, cache);
    await screen.settle();
    expect(radio).toHaveBeenCalledExactlyOnceWith(
      { track_ids: seeds.slice(0, 10).map((track) => track.id), limit: 30 },
      expect.any(AbortSignal),
    );
    expectUnchanged();
    await screen.press('radio-station-play');
    expect(player.playTracks).toHaveBeenCalledWith([nextTrack], 0, {
      radio: true, context: expect.objectContaining({ type: 'radio', id: kind === 'liked' ? 'liked-radio' : 'playlist-radio:9' }),
    });
  });
});
