import { getStateFromPath } from '@react-navigation/core';
import { describe, expect, it } from 'vitest';
import {
  appLinkingConfig,
  getAppStateFromPath,
  isAppLinkAllowedForActiveServer,
  validateAppLinkedState,
} from './navigationLinking';
import { activateApiBase, resetApiBase } from './config';
import { sanitizeNavigationState } from './navigationPersistence';

interface RouteLike {
  name?: string;
  params?: Record<string, unknown>;
  state?: unknown;
}

function findRoute(state: unknown, name: string): RouteLike | undefined {
  if (state === null || typeof state !== 'object') return undefined;
  const routes = (state as { routes?: unknown }).routes;
  if (!Array.isArray(routes)) return undefined;
  for (const value of routes) {
    if (value === null || typeof value !== 'object') continue;
    const route = value as RouteLike;
    if (route.name === name) return route;
    const nested = findRoute(route.state, name);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

describe('cold app-link state construction', () => {
  it('passes exact song links and old search links through without persisting search text', () => {
    const search = 'search?q=Sch%C3%B6n%20%26%20laut';
    expect(findRoute(getAppStateFromPath(search), 'Search')?.params).toEqual({ q: 'Schön & laut' });
    const state = getAppStateFromPath(`${search}&track=123`);
    expect(findRoute(state, 'Search')?.params).toEqual({ q: 'Schön & laut', track: '123' });
    expect(findRoute(sanitizeNavigationState(state), 'Search')).toEqual({ name: 'Search' });
  });

  it.each([
    'search?q=foo&track=12%2F34',
    'search?q=first&q=second',
    'search?track=42',
    'search?q=%20',
    `search?q=${'x'.repeat(513)}`,
  ])('rejects malformed or ambiguous search links (%s)', (path) => {
    expect(getAppStateFromPath(path)).toBeUndefined();
  });

  it.each([
    ['album/302127', 'Album', { albumId: '302127' }],
    ['artist/42', 'Artist', { artistId: '42' }],
    ['genre/7', 'Genre', { genreId: '7' }],
    ['playlist/17-road-trip', 'Playlist', { playlistId: 17 }],
  ])('uses React Navigation for %s and seeds Discover Back', (path, target, params) => {
    const parsed = getStateFromPath(path, appLinkingConfig);
    expect(findRoute(parsed, 'Discover')).toBeDefined();
    expect(findRoute(parsed, target)?.params).toMatchObject(params);

    const validated = getAppStateFromPath(path);
    expect(findRoute(validated, 'Discover')).toBeDefined();
    expect(findRoute(validated, target)?.params).toMatchObject(params);
  });

  it.each([
    'album/0',
    'album/not-a-number',
    'artist/-1',
    'genre/12%2Fprivate',
    'playlist/0-list',
    'playlist/name-only',
  ])('rejects an unsafe detail parameter in %s', (path) => {
    expect(getAppStateFromPath(path)).toBeUndefined();
  });

  it.each([
    ['account', 'Profile'],
    ['now-playing', 'NowPlaying'],
    ['queue', 'Queue'],
    ['party/start', 'PartyStart'],
  ])('retains the validated transient destination for %s', (path, target) => {
    const state = getAppStateFromPath(path);
    expect(state?.index).toBe(1);
    expect(state?.routes.map((route) => route.name)).toEqual(['Tabs', target]);
    expect(findRoute(state, 'Home')).toBeDefined();
    expect(findRoute(state, target)).toBeDefined();
  });

  it.each([
    ['search', 'Search'],
    ['library', 'Library'],
    ['radar', 'Radar'],
  ])('resolves Android launcher shortcut deep link %s to %s', (path, target) => {
    const state = getAppStateFromPath(path);
    expect(findRoute(state, target)).toBeDefined();
  });

  it.each([
    ['radio/song/123', { kind: 'song', stationId: '123' }],
    ['radio/liked', { kind: 'liked' }],
    ['radio/playlist/5', { kind: 'playlist', stationId: '5' }],
    ['radio/genre/132', { kind: 'genre', stationId: '132' }],
    ['radio/tag/Deep%20House', { kind: 'tag', stationId: 'Deep House' }],
    ['radio/mood/chill', { kind: 'mood', stationId: 'chill' }],
  ] as const)('opens %s above Discover and persists only its locator', (path, params) => {
    const state = getAppStateFromPath(path + '?play=1&queue=bad');
    expect(findRoute(state, 'Discover')).toBeDefined();
    expect(findRoute(state, 'RadioStation')?.params).toMatchObject(params);
    expect(findRoute(sanitizeNavigationState(state), 'RadioStation')?.params).toEqual(params);
  });

  it.each([
    'radio/song', 'radio/mood/not-here', 'radio/song/0', 'radio/playlist/-1', 'radio/liked/3',
    'radio/playlist/999999999999999999999999', 'radio/tag/%20', 'radio/seed/2',
  ])('does not open a malformed radio link %s', (path) => {
    expect(getAppStateFromPath(path)).toBeUndefined();
  });

  it.each(['radio', 'genre'])('opens Entdecken (with its radio shelves) for %s', (path) => {
    const state = getAppStateFromPath(path);
    const tabs = findRoute(state, 'Tabs')?.state as { index?: number; routes?: RouteLike[] } | undefined;
    expect(tabs?.routes?.[tabs.index ?? -1]?.name).toBe('DiscoverTab');
    expect(tabs?.routes?.map((route) => route.name)).not.toContain('RadioTab');
    expect(findRoute(state, 'Discover')).toBeDefined();
    expect(findRoute(state, 'Radio')).toBeUndefined();
    expect(findRoute(state, 'RadioTab')).toBeUndefined();
  });

  it('opens a party link with its normalised code above Home, and rejects bad codes', () => {
    const state = getAppStateFromPath('party/abc123');
    expect(state?.index).toBe(1);
    expect(state?.routes.map((route) => route.name)).toEqual(['Tabs', 'Party']);
    expect(findRoute(state, 'Party')?.params).toEqual({ code: 'ABC123' });
    expect(findRoute(state, 'Home')).toBeDefined();

    expect(getAppStateFromPath('party/ABC')).toBeUndefined();
    expect(getAppStateFromPath('party/ABC%2F123')).toBeUndefined();
    expect(validateAppLinkedState({
      routes: [{ name: 'Party', params: { code: 'ABC123', extra: true } }],
    })).toBeUndefined();
  });

  it('routes no screen for the Google callback link; GoogleLinkCallbackHost owns it', () => {
    expect(getAppStateFromPath('auth/google/callback?code=link-code')).toBeUndefined();
    expect(getAppStateFromPath('auth/google/callback?error=access_denied')).toBeUndefined();
  });

  it('opens inbox notification links without their mark-read parameter', () => {
    expect(findRoute(getAppStateFromPath('album/302127?inbox=45'), 'Album')?.params)
      .toEqual({ albumId: '302127' });
    expect(findRoute(getAppStateFromPath('playlist/42?inbox=7'), 'Playlist')?.params)
      .toEqual({ playlistId: 42 });
    expect(findRoute(getAppStateFromPath('account?inbox=9'), 'Profile')).toBeDefined();
  });

  it('no longer opens playlist invite links; invitations are answered in the Library', () => {
    expect(getAppStateFromPath('playlist/join/demo_invite-token_1234567890')).toBeUndefined();
    expect(validateAppLinkedState({
      routes: [{ name: 'PlaylistInvite', params: { token: 'demo_invite-token_1234567890' } }],
    })).toBeUndefined();
    // Plain playlist links keep working.
    expect(findRoute(getAppStateFromPath('playlist/42'), 'Playlist')?.params)
      .toEqual({ playlistId: 42 });
  });

  it('rejects a malformed Tabs route even when followed by a params-free transient route', () => {
    expect(validateAppLinkedState({
      routes: [
        { name: 'Tabs', state: { routes: [{ name: 'UnknownTab' }] } },
        { name: 'Profile' },
      ],
    })).toBeUndefined();
  });

  it('does not bind production or originless app links to a custom session', () => {
    resetApiBase();
    expect(isAppLinkAllowedForActiveServer(
      'https://loggerythm.logge.top/playlist/7',
    )).toBe(true);
    expect(isAppLinkAllowedForActiveServer('loggerythm://playlist/7')).toBe(true);

    activateApiBase('https://music.example.test');
    expect(isAppLinkAllowedForActiveServer(
      'https://loggerythm.logge.top/playlist/7',
    )).toBe(false);
    expect(isAppLinkAllowedForActiveServer('loggerythm://playlist/7')).toBe(false);
    resetApiBase();
  });
});
