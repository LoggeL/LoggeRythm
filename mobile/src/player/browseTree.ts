import type { FetchQueryOptions, QueryKey } from '@tanstack/react-query';
import Player, { type BrowseCategory, type BrowseItem, type BrowseCatalogSession } from './player';
import { authenticatedHeadersFor } from '../api/client';
import { resolveServerUrl } from '../api/url';
import type { DaypartMix, HomeShelf, PlaylistFolder, PlaylistSummary, Track } from '../api/types';
import { groupPlaylistsByFolder } from '../components/library/playlistFolderGrouping';
import { trackArtistLabel } from '../api/trackArtists';
import { getApiBase } from '../config';
import { getConnectivitySnapshot } from '../connectivity/store';
import { currentDaypart, daypartRailShelves, deviceTimeZone } from '../data/daypart';
import { musicQueryClient } from '../data/queryClient';
import { musicQueries } from '../data/queryOptions';
import { strings } from '../localization';
import { offlineScopeOrigin } from '../offline/scope';
import { offlineMixShelvesForScope } from '../offline/autoMixDownloads';
import { clearPlayerNotice, getPlayerNotice } from './notices';
import { listOfflinePlaylistsWithOccurrences } from '../offline/browse';
import {
  getOfflineSnapshot,
  offlineUriForTrack,
  type OfflineRuntimeSnapshot,
} from '../offline/registry';
import { isTvMode } from '../tv/tvEnvironment';
import { carBrowseIndex, likedBrowseItems } from './browseIndex';

type BrowseChange = 'all' | 'likes' | 'playlists' | 'radar' | 'mixes';
let publicationRevision = 0;
let activeController: AbortController | null = null;
let lastRemoteTree: { scope: string | null; categories: BrowseCategory[]; catalog: BrowseCatalogSession } | null = null;
let publicationTail: Promise<void> = Promise.resolve();

function retainedRemoteForScope(scope: string | null): BrowseCategory[] {
  // An unhydrated/null scope is not an account identity and cannot authorize
  // retaining a previous user's library during a failed refresh.
  return scope !== null && lastRemoteTree?.scope === scope ? lastRemoteTree.categories : [];
}

// Keep only remote source metadata in the retained tree. A download can be
// added or removed while an unrelated index request is in flight. Resolve its
// file and the current account cookie together at each serialized commit.
function publishIndex(
  remote: readonly BrowseCategory[],
  downloads: BrowseCategory | null,
  catalog: BrowseCatalogSession | undefined,
  invalidate?: string,
): Promise<void> {
  function bind(item: BrowseItem): BrowseItem {
    if (item.children) return { ...item, children: item.children.map(bind) };
    const track = item.extras?.track as Track | undefined;
    if (!catalog || !track || typeof item.url !== 'string') {
      throw new Error(`Android Auto cannot resolve track metadata or session for ${item.mediaId}`);
    }
    const uri = offlineUriForTrack(track.id);
    if (uri !== null) {
      return {
        ...item, url: { uri }, mimeType: 'audio/mpeg',
        extras: { ...item.extras, explicitDownload: true },
      };
    }
    return { ...item, url: { uri: item.url, headers: catalog.headers } };
  }
  const categories: BrowseCategory[] = remote.map((category) => ({ ...category, items: category.items.map(bind) }));
  if (downloads) categories.push(downloads);
  const bounded = carBrowseIndex(categories);
  if (!catalog) return Player.setBrowseTree(bounded);
  if (!invalidate) return Player.setBrowseTree(bounded, catalog);
  return Player.setBrowseTree(bounded, catalog, invalidate);
}

/** Serialize native commits and their cache acknowledgement as one boundary. */
function commitPublication(action: () => Promise<void>): Promise<void> {
  const pending = publicationTail.then(action);
  // The returned promise reports this operation's failure to its caller. A
  // rejected commit must not prevent the next independently reported retry.
  publicationTail = pending.then(() => undefined, () => undefined);
  return pending;
}

export interface OfflineBrowseTreeCopy {
  downloadsTitle: string;
  downloadedSongsTitle?: string;
  /** Subtitle of a kept "Für dich" mix folder ("Mixe offline halten"). */
  offlineMixSubtitle?: string;
  downloadedProgress(downloadedOccurrences: number, totalOccurrences: number): string;
}

export type OfflineTrackUriResolver = (trackId: string) => string | null;

export class BrowseTreePublicationCancelledError extends Error {
  constructor() {
    super('Android Auto library publication was cancelled');
    this.name = 'BrowseTreePublicationCancelledError';
  }
}

function assertCurrent(revision: number, signal?: AbortSignal): void {
  if (signal?.aborted || revision !== publicationRevision) {
    throw new BrowseTreePublicationCancelledError();
  }
}

export function cancelBrowseTreePublication(): void {
  publicationRevision += 1;
  activeController?.abort();
  activeController = null;
}

export async function clearBrowseTree(): Promise<void> {
  cancelBrowseTreePublication();
  lastRemoteTree = null;
  await commitPublication(() => Player.setBrowseTree([]));
}

function currentOfflineCopy(): OfflineBrowseTreeCopy {
  return {
    downloadsTitle: strings.player.autoDownloads,
    downloadedSongsTitle: strings.player.autoDownloadedSongs,
    offlineMixSubtitle: strings.player.autoOfflineMix,
    downloadedProgress: strings.player.autoDownloadedProgress,
  };
}

function browseArtworkUrl(value: string | null | undefined, origin: string): string | undefined {
  if (!value) return undefined;
  // Verified local artwork remains subject to the native file allowlist. Server
  // covers, including uploaded playlist covers, use the bound account's origin.
  return value.startsWith('file:') ? value : resolveServerUrl(value, origin);
}

/**
 * Build Android Auto nodes only from the encrypted manifest and verified native
 * file registry. The caller supplies the resolver so this transformation stays
 * synchronous and cannot cross an authentication or network boundary.
 */
export function buildOfflineDownloadsBrowseCategory(
  snapshot: OfflineRuntimeSnapshot,
  resolveTrackUri: OfflineTrackUriResolver,
  copy: OfflineBrowseTreeCopy,
  /** "Mixe offline halten": kept mixes reduced to their downloaded tracks. */
  offlineMixes: readonly HomeShelf[] = [],
): BrowseCategory | null {
  const { manifest, scope } = snapshot;
  if (
    !snapshot.hydrated
    || manifest === null
    || scope === null
    || manifest.scope !== scope
    || snapshot.directoryUri === null
  ) {
    return null;
  }

  const playlists = listOfflinePlaylistsWithOccurrences(manifest, scope);
  const origin = offlineScopeOrigin(scope);
  // "Heruntergeladene Songs": explicit downloads plus songs kept only by "Lieblingstitel
  // automatisch offline" (they belong to no playlist folder and would be unreachable otherwise).
  const individualItems = Object.values(manifest.tracks)
    .filter((entry) => entry.individualDownload === true || entry.likedAutoDownload === true)
    .sort((left, right) => right.downloadedAt.localeCompare(left.downloadedAt))
    .flatMap((entry, position) => {
      const { track } = entry;
      const uri = resolveTrackUri(track.id);
      if (
        uri === null
        || uri !== snapshot.trackUris[track.id]
        || uri !== `${snapshot.directoryUri}${entry.fileName}`
        || !uri.startsWith('file://')
      ) {
        return [];
      }
      return [{
        mediaId: `download-song:${position}:${track.id}`,
        title: track.title,
        artist: trackArtistLabel(track),
        albumTitle: track.album,
        artworkUrl: browseArtworkUrl(track.cover, origin),
        url: { uri },
        duration: track.duration_sec,
        mimeType: 'audio/mpeg',
        mediaType: 'music',
        extras: {
          track: track as unknown as Record<string, unknown>,
          radio: false,
          explicitDownload: true,
        },
      } satisfies BrowseItem];
    });
  const verifiedUri = (track: Track): string | null => {
    const uri = resolveTrackUri(track.id);
    const entry = manifest.tracks[track.id];
    if (
      uri === null
      || entry === undefined
      || uri !== snapshot.trackUris[track.id]
      || uri !== `${snapshot.directoryUri}${entry.fileName}`
      || !uri.startsWith('file://')
    ) return null;
    return uri;
  };
  // Kept "Für dich" mixes: only verified files, so they play in the car without a connection.
  // The native remote mix folders also swap in these file URIs by track id when opened online.
  const mixItems = offlineMixes.flatMap((shelf): BrowseItem[] => {
    const children = shelf.tracks.flatMap((track, position) => {
      const uri = verifiedUri(track);
      if (uri === null) return [];
      return [{
        mediaId: `download-mix:${shelf.key}:${position}:${track.id}`,
        title: track.title,
        artist: trackArtistLabel(track),
        albumTitle: track.album,
        artworkUrl: browseArtworkUrl(track.cover, origin),
        url: { uri },
        duration: track.duration_sec,
        mimeType: 'audio/mpeg',
        mediaType: 'music',
        extras: {
          track: track as unknown as Record<string, unknown>,
          radio: false,
          explicitDownload: true,
        },
      } satisfies BrowseItem];
    });
    if (children.length === 0) return [];
    return [{
      mediaId: `download-mix:${shelf.key}`,
      title: shelf.title,
      artist: copy.offlineMixSubtitle ?? strings.player.autoOfflineMix,
      artworkUrl: browseArtworkUrl(shelf.cover, origin),
      mediaType: 'playlist',
      children,
    }];
  });
  if (playlists.length === 0 && individualItems.length === 0 && mixItems.length === 0) return null;

  const items: BrowseItem[] = playlists.map(({ summary, occurrences }): BrowseItem => {
      const children = occurrences.flatMap(({ position, track, availability }) => {
        if (availability !== 'downloaded') return [];
        // A manifest ownership claim without matching native file evidence is
        // never exposed as playable, even during a concurrent remove/reconcile.
        const uri = verifiedUri(track);
        if (uri === null) return [];
        return [{
          mediaId: `download:${summary.id}:${position}:${track.id}`,
          title: track.title,
          artist: trackArtistLabel(track),
          albumTitle: track.album,
          artworkUrl: browseArtworkUrl(track.cover, origin),
          url: { uri },
          duration: track.duration_sec,
          mimeType: 'audio/mpeg',
          mediaType: 'music',
          extras: {
            track: track as unknown as Record<string, unknown>,
            radio: false,
            explicitDownload: true,
          },
        } satisfies BrowseItem];
      });
      return {
        mediaId: `download-playlist:${summary.id}`,
        title: summary.name,
        artist: copy.downloadedProgress(children.length, summary.offline.totalOccurrences),
        artworkUrl: browseArtworkUrl(summary.cover_url, origin),
        mediaType: 'playlist',
        children,
      };
    });

  items.push(...mixItems);

  if (individualItems.length > 0) {
    items.push({
      mediaId: 'download-songs:all',
      title: copy.downloadedSongsTitle ?? strings.player.autoDownloadedSongs,
      artist: copy.downloadedProgress(individualItems.length, individualItems.length),
      artworkUrl: individualItems[0]?.artworkUrl,
      mediaType: 'playlist',
      children: individualItems,
    });
  }

  return {
    mediaId: 'library:downloads',
    title: copy.downloadsTitle,
    contentStyle: 'list',
    contentStyleBrowsable: 'grid',
    contentStylePlayable: 'list',
    mediaType: 'folder_playlists',
    items,
  };
}

function offlineCategoryForScope(scope: string | null): BrowseCategory | null {
  const snapshot = getOfflineSnapshot();
  if (snapshot.scope !== scope) throw new BrowseTreePublicationCancelledError();
  return buildOfflineDownloadsBrowseCategory(
    snapshot,
    offlineUriForTrack,
    currentOfflineCopy(),
    scope === null ? [] : offlineMixShelvesForScope(scope),
  );
}

const PERSONAL_MIX_PREFIX = 'home:personal:';

/**
 * Inline car folders for every personal mix the server returned (Auf
 * Wiederholung/Dauerschleife, Vergessene Favoriten/Wiederentdeckt, Unheard
 * Cuts, …), in server order. A mix the server left out (too little history)
 * or returned without tracks gets no folder at all.
 */
export function personalMixBrowseItems(
  shelves: readonly HomeShelf[],
  toItem: (track: Track, mediaId: string) => BrowseItem,
  artworkUrl: (cover: string) => string | undefined,
): BrowseItem[] {
  const seen = new Set<string>();
  return shelves.flatMap((shelf) => {
    if (shelf.key.trim() === '') throw new Error('Personal mix without a key cannot be published to Android Auto');
    if (seen.has(shelf.key)) throw new Error(`Personal mix ${shelf.key} was returned twice`);
    seen.add(shelf.key);
    if (shelf.tracks.length === 0) return [];
    return [{
      mediaId: `${PERSONAL_MIX_PREFIX}${shelf.key}`,
      title: shelf.title,
      mediaType: 'playlist' as const,
      artworkUrl: artworkUrl(shelf.cover),
      children: shelf.tracks.map((track, i) => toItem(track, `personal:${shelf.key}:${i}:${track.id}`)),
    }];
  });
}

const DAYPART_MIX_MEDIA_ID = `${PERSONAL_MIX_PREFIX}daypart`;

/**
 * The Tagesmix („Dein Freitagabend“) as a car folder `home:personal:daypart`, appended after the
 * personal mixes; none when the server has too little history at this daypart.
 */
export function daypartMixBrowseItems(
  mix: DaypartMix,
  toItem: (track: Track, mediaId: string) => BrowseItem,
  artworkUrl: (cover: string) => string | undefined,
): BrowseItem[] {
  return personalMixBrowseItems(daypartRailShelves(mix), toItem, artworkUrl);
}

/**
 * The Playlists node: the user's folders first (saved order, their playlists
 * inside), then the playlists that sit in no folder. A filed playlist is never
 * repeated at the top level. Each playlist stays a remote folder Media3 loads
 * on open; a folder whose playlists are all missing from the list is left out.
 */
export function playlistBrowseItems(
  playlists: readonly PlaylistSummary[],
  folders: readonly PlaylistFolder[],
  artworkUrl: (cover: string | null | undefined) => string | undefined,
): BrowseItem[] {
  const playlistItem = (playlist: PlaylistSummary): BrowseItem => ({
    mediaId: `catalog:playlist:${playlist.id}`,
    title: playlist.name,
    mediaType: 'playlist',
    artworkUrl: artworkUrl(playlist.cover_url),
    children: [],
  });
  const grouped = groupPlaylistsByFolder(playlists, folders);
  const folderItems = grouped.folders.flatMap(({ folder, playlists: filed }): BrowseItem[] => {
    if (filed.length === 0) return [];
    const children = filed.map(playlistItem);
    return [{
      mediaId: `playlist-folder:${folder.id}`,
      title: folder.name,
      artist: strings.player.autoFolderPlaylists(children.length),
      mediaType: 'folder_playlists',
      contentStyle: 'grid',
      artworkUrl: children.find((child) => child.artworkUrl !== undefined)?.artworkUrl,
      children,
    }];
  });
  return [...folderItems, ...grouped.topLevel.map(playlistItem)];
}

/** How long the car waits for every section before it gets the ones that have arrived. */
export const PARTIAL_PUBLICATION_WAIT_MS = 1_500;

/** Settles with `work`, or rejects as soon as `signal` aborts; `work` itself keeps running. */
function unlessAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return work;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new BrowseTreePublicationCancelledError());
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** Whether `work` settled within `ms`; its rejection is passed on. */
async function settledWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Only the index is fetched on the phone. Media3 loads a remote folder when opened. The lists come
 * from the app's query cache: a request a screen has in flight is joined, not repeated. With
 * `acceptCached` a list that is still fresh is taken as it is; after a library change it is not.
 */
export async function publishBrowseTree(
  signal?: AbortSignal,
  change: BrowseChange = 'all',
  acceptCached = change === 'all',
): Promise<void> {
  const revision = ++publicationRevision;
  const publicationScope = getOfflineSnapshot().scope;
  const failures: string[] = [];
  try {
    assertCurrent(revision, signal);
    const initialDownloads = offlineCategoryForScope(publicationScope);
    if (getConnectivitySnapshot().status === 'offline') {
      await commitPublication(async () => {
        assertCurrent(revision, signal);
        await publishIndex([], initialDownloads, undefined);
      });
      return;
    }
    const base = await getApiBase();
    const streamHeaders = await authenticatedHeadersFor(base);
    assertCurrent(revision, signal);
    if (!publicationScope?.startsWith(`${base}::user:`)) {
      throw new Error('Android Auto requires the active library account at the configured origin');
    }
    const catalog = { origin: base, accountScope: publicationScope.slice(base.length + 2), headers: streamHeaders };
    // A TV has no car. The native player still gets the session credentials it
    // uses for artwork, voice requests and DJ analysis, but no library.
    if (isTvMode()) {
      await commitPublication(async () => {
        assertCurrent(revision, signal);
        await Player.setBrowseTree([], catalog);
      });
      return;
    }
    const retained = retainedRemoteForScope(publicationScope);
    if (retained.length === 0) change = 'all';
    const categories = new Map(retained.map((category) => [category.mediaId, category]));
    const folder = (mediaId: string, title: string): BrowseItem => ({ mediaId, title, mediaType: 'playlist', children: [] });
    const previousHome = categories.get('library:home')?.items ?? [];
    // Recent plays and the personal mixes are inlined (their tracks come with
    // the index); the remaining mixes are folders Media3 loads on open.
    let recentItem = previousHome.find((item) => item.mediaId === 'home:recent');
    let personalMixItems = previousHome.filter(
      (item) => item.mediaId.startsWith(PERSONAL_MIX_PREFIX) && item.mediaId !== DAYPART_MIX_MEDIA_ID,
    );
    let daypartMixItems = previousHome.filter((item) => item.mediaId === DAYPART_MIX_MEDIA_ID);
    const remoteMixFolders = [
      folder('catalog:mix:weekly', strings.player.autoWeekly),
      folder('catalog:mix:chill', strings.player.autoChill),
      folder('catalog:mix:discover', strings.player.autoDiscover),
      folder('catalog:radar', strings.player.autoReleaseRadar),
    ];
    const setHome = () => categories.set('library:home', {
      mediaId: 'library:home', title: strings.player.autoHome, contentStyle: 'grid', mediaType: 'folder_mixed',
      items: [...(recentItem ? [recentItem] : []), ...personalMixItems, ...daypartMixItems, ...remoteMixFolders],
    });
    setHome();
    categories.set('library:radio', { mediaId: 'library:radio', title: strings.player.autoRadio,
      contentStyle: 'grid', mediaType: 'folder_radio_stations',
      items: (['chill', 'focus', 'workout', 'party'] as const).map((tag) => ({
        ...folder(`catalog:mood:${tag}`, strings.radio.moods[tag].title), mediaType: 'radio_station',
      })) });
    let invalidate: string | undefined = {
      all: 'catalog:', likes: 'catalog:likes:', playlists: 'catalog:playlist:', radar: 'catalog:radar', mixes: 'catalog:mix:',
    }[change];
    let unpublished = false;
    const commit = () => commitPublication(async () => {
      assertCurrent(revision, signal);
      unpublished = false;
      const downloads = offlineCategoryForScope(publicationScope);
      const remote = ['library:home', 'library:liked', 'library:playlists', 'library:radio']
        .flatMap((id) => categories.has(id) ? [categories.get(id)!] : []);
      await publishIndex(remote, downloads, catalog, invalidate);
      invalidate = undefined;
      assertCurrent(revision, signal);
      lastRemoteTree = { scope: publicationScope, categories: remote, catalog };
    });
    const toItem = (track: Track, mediaId: string): BrowseItem => {
      return {
        mediaId,
        title: track.title,
        artist: trackArtistLabel(track),
        albumTitle: track.album,
        artworkUrl: browseArtworkUrl(track.cover, base),
        url: `${base}/api/tracks/${encodeURIComponent(track.id)}/stream`,
        duration: track.duration_sec,
        mediaType: 'music',
        extras: { track: track as unknown as Record<string, unknown>, radio: false },
      };
    };

    // Folders the car can open right away, before any list has loaded.
    if (retained.length === 0) await commit();
    // Drops the native pages of what changed, even if its list then fails to load.
    else unpublished = true;
    const freshness = acceptCached ? {} : { staleTime: 0 };
    const load = <T, K extends QueryKey>(query: FetchQueryOptions<T, Error, T, K>): Promise<T> =>
      unlessAborted(musicQueryClient.fetchQuery({ ...query, ...freshness }), signal);
    const update = async (label: string, apply: () => Promise<void>) => {
      try {
        await apply();
      } catch (error) {
        assertCurrent(revision, signal);
        failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      unpublished = true;
    };
    const pending: Promise<void>[] = [];
    if (change === 'all' || change === 'likes') pending.push(update('Liked songs', async () => {
      const likes = await load(musicQueries.likes(publicationScope));
      if (!likes.length) categories.delete('library:liked');
      else categories.set('library:liked', {
        mediaId: 'library:liked', title: strings.player.autoLikedSongs, mediaType: 'playlist', contentStyle: 'list',
        items: likedBrowseItems(likes, toItem),
      });
    }));
    if (change === 'all' || change === 'playlists') pending.push(update('Playlists', async () => {
      // Both lists or neither: a failed folder read must never publish the
      // playlists as if they were unfiled (the node keeps its last good state).
      const [summaries, folders] = await Promise.all([
        load(musicQueries.playlists(publicationScope)),
        load(musicQueries.playlistFolders(publicationScope)),
      ]);
      const items = playlistBrowseItems(summaries, folders, (cover) => browseArtworkUrl(cover, base));
      if (!items.length) categories.delete('library:playlists');
      else categories.set('library:playlists', {
        mediaId: 'library:playlists', title: strings.player.autoPlaylists, mediaType: 'folder_playlists', contentStyle: 'grid',
        items,
      });
    }));
    if (change === 'all') pending.push(update('Recent plays', async () => {
      const stats = await load(musicQueries.stats(publicationScope));
      const children = stats.recent.map((play, i) =>
        toItem({ ...play, preview_url: null, rank: 0, release_date: '' }, `recent:${i}:${play.id}`));
      recentItem = children.length ? {
        mediaId: 'home:recent', title: strings.player.autoRecent, mediaType: 'playlist',
        artworkUrl: children[0].artworkUrl, children,
      } : undefined;
      setHome();
    }));
    if (change === 'all' || change === 'mixes') pending.push(update('Personal mixes', async () => {
      const shelves = await load(musicQueries.personalMixes(publicationScope));
      personalMixItems = personalMixBrowseItems(shelves, toItem, (cover) => browseArtworkUrl(cover, base));
      setHome();
    }));
    // Its own update: a Deezer failure keeps the last Tagesmix and never drops the personal mixes.
    if (change === 'all' || change === 'mixes') pending.push(update('Daypart mix', async () => {
      const zone = deviceTimeZone();
      // The car keeps this node until the device's next daypart: it must be that daypart's mix,
      // not the previous one a server clock behind the device still builds at the boundary.
      const query = musicQueries.daypartMix(publicationScope, zone, currentDaypart(new Date(), zone).id);
      const mix = await load(query);
      daypartMixItems = daypartMixBrowseItems(mix, toItem, (cover) => browseArtworkUrl(cover, base));
      setHome();
    }));
    // At most three native publications per refresh, however many sections it loads.
    const settled = Promise.all(pending);
    if (!await settledWithin(settled, PARTIAL_PUBLICATION_WAIT_MS)) {
      if (unpublished) await commit();
      await settled;
    }
    if (unpublished) await commit();
  } catch (error) {
    if (signal?.aborted || revision !== publicationRevision) {
      if (error instanceof BrowseTreePublicationCancelledError) throw error;
      throw new BrowseTreePublicationCancelledError();
    }
    const downloads = offlineCategoryForScope(publicationScope);
    if (downloads !== null) {
      await commitPublication(async () => {
        assertCurrent(revision, signal);
        const retainedRemote = retainedRemoteForScope(publicationScope);
        await publishIndex(retainedRemote, downloads, lastRemoteTree?.scope === publicationScope ? lastRemoteTree.catalog : undefined);
      });
    }
    throw error;
  }
  if (failures.length > 0) {
    throw new Error(`Android Auto library refresh incomplete: ${failures.join('; ')}`);
  }
}

export async function refreshBrowseTree(change: BrowseChange = 'all'): Promise<void> {
  // The refresh this one replaces may have been loading another section.
  const replacesAnother = activeController !== null;
  const acceptCached = change === 'all' && !replacesAnother;
  if (replacesAnother) change = 'all';
  activeController?.abort();
  const controller = new AbortController();
  activeController = controller;
  try {
    await publishBrowseTree(controller.signal, change, acceptCached);
    if (controller.signal.aborted) return;
    const notice = getPlayerNotice();
    if (notice?.dedupeKey === 'auto-library-refresh') clearPlayerNotice(notice.id);
  } catch (error) {
    if (!(error instanceof BrowseTreePublicationCancelledError)) throw error;
  } finally {
    if (activeController === controller) activeController = null;
  }
}

/**
 * Re-publish only verified local Downloads while retaining the last complete
 * same-account remote tree. This never crosses an auth or network boundary.
 */
export async function refreshOfflineBrowseTree(): Promise<void> {
  const scope = getOfflineSnapshot().scope;
  await commitPublication(async () => {
    const downloads = offlineCategoryForScope(scope);
    const retainedRemote = getConnectivitySnapshot().status === 'offline' ? [] : retainedRemoteForScope(scope);
    await publishIndex(
      retainedRemote, downloads,
      retainedRemote.length > 0 && scope !== null && lastRemoteTree?.scope === scope ? lastRemoteTree.catalog : undefined,
      'catalog:',
    );
  });
}
