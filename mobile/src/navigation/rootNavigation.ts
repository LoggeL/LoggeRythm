import {
  createNavigationContainerRef,
  StackActions,
  type NavigationState,
  type PartialState,
} from '@react-navigation/native';
import type { Track } from '../api/types';
import { navigateToSearch } from '../navigationActions';
import { radioStationFromParams, trackAlbumRoute, trackArtistRoute, type RadioStationParams } from '../navigationLinks';
import type { AlbumRouteParams, ArtistRouteParams } from '../screens/catalogModel';
import type { OwnedPlaylistRouteParams } from '../screens/libraryModel';
import type { TvNavDestinationKey } from '../tv';
import type { RootStackParams } from './types';

/** The one container ref: imperative navigation from outside the React tree. */
export const rootNavigation = createNavigationContainerRef<RootStackParams>();

export type TrackDetailNavigationResult = 'opened' | 'invalid-track' | 'not-ready';

export const APP_TAB_NAMES = [
  'HomeTab',
  'DiscoverTab',
  'SearchTab',
  'LibraryTab',
] as const;

export type AppTabName = (typeof APP_TAB_NAMES)[number];

type NavStateLike =
  | NavigationState
  | PartialState<NavigationState>
  | {
      readonly key?: string;
      readonly index?: number;
      readonly routes?: readonly {
        readonly name: string;
        readonly params?: Record<string, unknown>;
        readonly state?: NavStateLike;
      }[];
    }
  | null
  | undefined;

function isAppTabName(value: unknown): value is AppTabName {
  return typeof value === 'string' && (APP_TAB_NAMES as readonly string[]).includes(value);
}

function activeChildRoute(state: NavStateLike) {
  const routes = state?.routes;
  if (!Array.isArray(routes) || routes.length === 0) return null;
  const rawIndex = state?.index;
  const index =
    typeof rawIndex === 'number' && Number.isInteger(rawIndex) && rawIndex >= 0 && rawIndex < routes.length
      ? rawIndex
      : routes.length - 1;
  return routes[index] ?? null;
}

/** The `Tabs` instance on screen: a second one can be stacked above the first (deep links). */
function findTabsRoute(state: NavStateLike) {
  const routes = state?.routes;
  if (!Array.isArray(routes)) return null;
  for (let index = routes.length - 1; index >= 0; index -= 1) {
    if (routes[index].name === 'Tabs') return routes[index];
  }
  return null;
}

/**
 * Closes whatever root screen lies above `Tabs` and shows the requested tab.
 * `pop` matters: React Navigation 7 otherwise stacks a second `Tabs` on top,
 * with fresh navigators and the old ones hidden underneath.
 */
export function returnToTabs(params: RootStackParams['Tabs']): void {
  rootNavigation.navigate('Tabs', params, { pop: true });
}

/**
 * Resolves the currently active tab inside `Tabs`, even while a transient root
 * modal (`NowPlaying`, `Queue`, `Profile`, `Party`) is stacked above `Tabs`.
 * Defaults to `'HomeTab'` before tab state is initialized.
 */
export function resolveActiveTabName(state: NavStateLike): AppTabName {
  const tabsRoute = findTabsRoute(state);
  const activeTab = activeChildRoute(tabsRoute?.state);
  if (activeTab !== null && isAppTabName(activeTab.name)) {
    return activeTab.name;
  }
  return 'HomeTab';
}

const PROFILE_FAMILY_ROUTES: ReadonlySet<string> = new Set([
  'Profile',
  'PlaybackSettings',
  'DevicesStorageSettings',
  'AccountAppSettings',
  'Administration',
  'Insights',
  'ListeningHistory',
]);

/** Resolves the active destination key for the Android TV left navigation rail. */
export function resolveActiveTvRoute(state: NavStateLike): TvNavDestinationKey {
  const topRoot = activeChildRoute(state);
  if (topRoot?.name === 'NowPlaying' || topRoot?.name === 'Queue') {
    return topRoot.name;
  }
  if (topRoot !== null && PROFILE_FAMILY_ROUTES.has(topRoot.name)) {
    return 'Profile';
  }
  return resolveActiveTabName(state);
}

type SectionDetail =
  | { screen: 'Album'; params: AlbumRouteParams }
  | { screen: 'Artist'; params: ArtistRouteParams }
  | { screen: 'RadioStation'; params: RadioStationParams };

function matchesDetailRoute(
  topRoute: { readonly name: string; readonly params?: Readonly<object> } | null,
  detail: SectionDetail,
): boolean {
  if (!topRoute?.params || topRoute.name !== detail.screen) return false;
  const routeParams = topRoute.params as Record<string, unknown>;
  switch (detail.screen) {
    case 'Album':
      return String(routeParams.albumId ?? '') === String(detail.params.albumId);
    case 'Artist':
      return String(routeParams.artistId ?? '') === String(detail.params.artistId);
    case 'RadioStation':
      return routeParams.kind === detail.params.kind && routeParams.stationId === detail.params.stationId;
  }
}

function openDetailInActiveTab(detail: SectionDetail): 'opened' | 'not-ready' {
  if (!rootNavigation.isReady()) return 'not-ready';
  const rootState = typeof rootNavigation.getRootState === 'function'
    ? rootNavigation.getRootState()
    : undefined;
  const activeTab = resolveActiveTabName(rootState);
  const topRoot = activeChildRoute(rootState);
  const onTabsRoot = topRoot === null || topRoot.name === 'Tabs';
  const tabsRoute = findTabsRoute(rootState);
  const tabRoute = activeChildRoute(tabsRoute?.state);
  const sectionState = tabRoute?.state;
  const topSectionRoute = activeChildRoute(sectionState);

  // If the active tab is already displaying this detail, avoid pushing a duplicate.
  if (matchesDetailRoute(topSectionRoute, detail)) {
    if (!onTabsRoot) returnToTabs({ screen: activeTab });
    return 'opened';
  }

  // Push onto the active tab's own section stack so Back always returns to the caller's screen.
  const sectionKey = sectionState && 'key' in sectionState && typeof sectionState.key === 'string'
    ? sectionState.key
    : null;
  if (sectionKey !== null && typeof rootNavigation.dispatch === 'function') {
    if (!onTabsRoot) returnToTabs({ screen: activeTab });
    rootNavigation.dispatch({
      ...StackActions.push(detail.screen, detail.params),
      target: sectionKey,
    });
    return 'opened';
  }

  // Before the active tab stack has a mounted navigator key, navigate into the active tab.
  returnToTabs({ screen: activeTab, params: detail });
  return 'opened';
}

/** Push a validated album detail screen onto the active tab's stack (never hijacking to DiscoverTab). */
export function openAlbumInActiveTab(params: AlbumRouteParams): 'opened' | 'not-ready' {
  return openDetailInActiveTab({ screen: 'Album', params });
}

/** Push a validated artist detail screen onto the active tab's stack (never hijacking to DiscoverTab). */
export function openArtistInActiveTab(params: ArtistRouteParams): 'opened' | 'not-ready' {
  return openDetailInActiveTab({ screen: 'Artist', params });
}

/**
 * Push a LoggeRythm playlist onto the active tab's stack, e.g. from the
 * "Gesendet an dich" inbox above Profile. Back returns to the tab's screen.
 */
export function openPlaylistInActiveTab(params: OwnedPlaylistRouteParams): 'opened' | 'not-ready' {
  if (!rootNavigation.isReady()) return 'not-ready';
  const rootState = typeof rootNavigation.getRootState === 'function'
    ? rootNavigation.getRootState()
    : undefined;
  const activeTab = resolveActiveTabName(rootState);
  const topRoot = activeChildRoute(rootState);
  const tabRoute = activeChildRoute(findTabsRoute(rootState)?.state);
  const sectionState = tabRoute?.state;
  const sectionKey = sectionState && 'key' in sectionState && typeof sectionState.key === 'string'
    ? sectionState.key
    : null;
  if (topRoot !== null && topRoot.name !== 'Tabs') returnToTabs({ screen: activeTab });
  if (sectionKey !== null && typeof rootNavigation.dispatch === 'function') {
    rootNavigation.dispatch({ ...StackActions.push('Playlist', params), target: sectionKey });
    return 'opened';
  }
  returnToTabs({ screen: activeTab, params: { screen: 'Playlist', params } });
  return 'opened';
}

/** Route global track actions through the active tab's stack while validating track refs. */
export function openTrackAlbum(track: Track): TrackDetailNavigationResult {
  const params = trackAlbumRoute(track);
  if (params === null) return 'invalid-track';
  return openAlbumInActiveTab(params);
}

export function openRadioInActiveTab(station: RadioStationParams): TrackDetailNavigationResult {
  const params = radioStationFromParams(station);
  if (!params) return 'invalid-track';
  return openDetailInActiveTab({ screen: 'RadioStation', params });
}

export function openTrackRadio(track: Track): TrackDetailNavigationResult {
  return openRadioInActiveTab({ kind: 'song', stationId: String(track.id) });
}

export function openTrackArtist(track: Track): TrackDetailNavigationResult {
  const params = trackArtistRoute(track);
  if (params === null) return 'invalid-track';
  return openArtistInActiveTab(params);
}

/** Shared-text import lands on the Search tab; false while the container is not mounted. */
export function openSpotifyImport(): boolean {
  if (!rootNavigation.isReady()) return false;
  navigateToSearch(rootNavigation);
  return true;
}
