import { useSyncExternalStore } from 'react';
import type { Track } from '../api/types';
import { getWifiOnlyDownloadsSnapshot, WifiOnlyDownloadError } from './downloadSettings';
import { offlineTrackId, type OfflineManifest } from './model';
import { getOfflineSnapshot } from './registry';

// The runtime (auth + native bridge) loads lazily so screens can read this store without it.
const loadRuntime = () => import('./runtime');
// The browse-tree republish pulls in the native player; loaded only after a pass changed files.
const loadBrowseRefresh = () => import('./likedBrowseRefresh');

/**
 * "Lieblingstitel automatisch offline": keeps every liked song downloaded under its own
 * `likedAutoDownload` owner. Unliking releases only that owner, so a download the listener made
 * explicitly (or through a playlist) is never deleted. Per-track failures stay in this store and
 * are shown in Downloads and in the storage settings until retried. Network use follows the
 * global "Nur über WLAN herunterladen" setting (there is no feature-specific Wi-Fi switch).
 */

export interface AutoLikedSettings {
  enabled: boolean;
}

export const DEFAULT_AUTO_LIKED_SETTINGS: Readonly<AutoLikedSettings> = Object.freeze({
  enabled: false,
});

export type AutoLikedStatus = 'off' | 'idle' | 'syncing' | 'waiting-for-wifi' | 'error';

export interface AutoLikedFailure {
  trackId: string;
  code: string;
}

export interface AutoLikedState {
  scope: string | null;
  hydrated: boolean;
  settings: AutoLikedSettings;
  status: AutoLikedStatus;
  failures: readonly AutoLikedFailure[];
  /** The persisted setting could not be read; the toggle is unusable until it is. */
  settingsError: boolean;
  /**
   * Liked songs the listener removed via "Download entfernen": never auto-downloaded again until
   * the exclusion is undone in Downloads. Sorted, unique offline track ids.
   */
  excludedTrackIds: readonly string[];
  /** The Downloads "Rückgängig" action: running, or failed (shown in the notice). */
  exclusionUndo: 'idle' | 'busy' | 'failed';
}

export interface AutoLikedStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface AutoLikedNetState {
  type: string;
}

export interface AutoLikedDeps {
  storage?: AutoLikedStorage;
  fetchNetState?: () => Promise<AutoLikedNetState>;
  /** The global Wi-Fi-only setting (default: the downloadSettings store). */
  isWifiOnly?: () => boolean;
  /** Republish the native liked-songs browse node (default: refreshBrowseTree('likes')). */
  refreshLikedBrowse?: () => Promise<void>;
}

const STORAGE_PREFIX = 'lr.offline-auto-liked.v2:';
/** v1 stored `{ enabled, wifiOnly }` (a feature-specific Wi-Fi switch); migrated to v2 and dropped. */
const LEGACY_V1_STORAGE_PREFIX = 'lr.offline-auto-liked.v1:';
const EXCLUSIONS_PREFIX = 'lr.offline-auto-liked-excluded.v1:';

export function autoLikedStorageKey(scope: string): string {
  if (scope.trim().length === 0) throw new Error('Auto-liked offline scope must not be empty');
  return `${STORAGE_PREFIX}${scope}`;
}

export function legacyAutoLikedStorageKey(scope: string): string {
  if (scope.trim().length === 0) throw new Error('Auto-liked offline scope must not be empty');
  return `${LEGACY_V1_STORAGE_PREFIX}${scope}`;
}

export function autoLikedExclusionsStorageKey(scope: string): string {
  if (scope.trim().length === 0) throw new Error('Auto-liked offline scope must not be empty');
  return `${EXCLUSIONS_PREFIX}${scope}`;
}

export function decodeAutoLikedExclusions(raw: string | null, key: string): string[] {
  if (raw === null) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid persisted auto-liked exclusions in ${key}: ${(error as Error).message}`);
  }
  if (!Array.isArray(value)) {
    throw new Error(`Invalid persisted auto-liked exclusions in ${key}: ${raw}`);
  }
  const ids = value.map((id: unknown) => {
    if (typeof id !== 'string') {
      throw new Error(`Invalid persisted auto-liked exclusions in ${key}: ${raw}`);
    }
    return offlineTrackId(id);
  });
  if (new Set(ids).size !== ids.length) {
    throw new Error(`Invalid persisted auto-liked exclusions in ${key}: duplicate track ids`);
  }
  return [...ids].sort();
}

export function decodeAutoLikedSettings(raw: string | null, key: string): AutoLikedSettings {
  if (raw === null) return { ...DEFAULT_AUTO_LIKED_SETTINGS };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid persisted auto-liked offline setting in ${key}: ${(error as Error).message}`);
  }
  if (
    typeof value !== 'object'
    || value === null
    || Object.keys(value).join(',') !== 'enabled'
    || typeof (value as AutoLikedSettings).enabled !== 'boolean'
  ) {
    throw new Error(`Invalid persisted auto-liked offline setting in ${key}: ${raw}`);
  }
  return { enabled: (value as AutoLikedSettings).enabled };
}

/** Strict decode of the v1 value `{ enabled, wifiOnly }`; only `enabled` survives the migration. */
export function decodeLegacyAutoLikedSettings(raw: string, key: string): AutoLikedSettings {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid legacy auto-liked offline setting in ${key}: ${(error as Error).message}`);
  }
  if (
    typeof value !== 'object'
    || value === null
    || Object.keys(value).sort().join(',') !== 'enabled,wifiOnly'
    || typeof (value as { enabled?: unknown }).enabled !== 'boolean'
    || typeof (value as { wifiOnly?: unknown }).wifiOnly !== 'boolean'
  ) {
    throw new Error(`Invalid legacy auto-liked offline setting in ${key}: ${raw}`);
  }
  return { enabled: (value as AutoLikedSettings).enabled };
}

/**
 * Read the v2 setting, migrating a v1 value first: v1's `enabled` is written to v2, then the v1
 * key (with its feature-specific Wi-Fi flag) is removed. A v1 key left over next to v2 (an
 * interrupted migration) is removed as well.
 */
async function readAutoLikedSettings(
  scope: string,
  storage: AutoLikedStorage,
): Promise<AutoLikedSettings> {
  const key = autoLikedStorageKey(scope);
  const legacyKey = legacyAutoLikedStorageKey(scope);
  const raw = await storage.getItem(key);
  const legacyRaw = await storage.getItem(legacyKey);
  if (raw !== null) {
    const settings = decodeAutoLikedSettings(raw, key);
    if (legacyRaw !== null) await storage.removeItem(legacyKey);
    return settings;
  }
  if (legacyRaw === null) return { ...DEFAULT_AUTO_LIKED_SETTINGS };
  const migrated = decodeLegacyAutoLikedSettings(legacyRaw, legacyKey);
  await storage.setItem(key, JSON.stringify(migrated));
  await storage.removeItem(legacyKey);
  return migrated;
}

async function defaultStorage(): Promise<AutoLikedStorage> {
  const mod = await import('@react-native-async-storage/async-storage');
  return mod.default;
}

async function defaultFetchNetState(): Promise<AutoLikedNetState> {
  const mod = await import('@react-native-community/netinfo');
  return mod.default.fetch();
}

// ---- store -------------------------------------------------------------------------------------

const INITIAL_STATE: AutoLikedState = {
  scope: null,
  hydrated: false,
  settings: { ...DEFAULT_AUTO_LIKED_SETTINGS },
  status: 'off',
  failures: [],
  settingsError: false,
  excludedTrackIds: [],
  exclusionUndo: 'idle',
};

let state: AutoLikedState = INITIAL_STATE;
const listeners = new Set<() => void>();

function publish(patch: Partial<AutoLikedState>): void {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

export function getAutoLikedSnapshot(): AutoLikedState {
  return state;
}

export function subscribeAutoLiked(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAutoLikedOffline(): AutoLikedState {
  return useSyncExternalStore(subscribeAutoLiked, getAutoLikedSnapshot, getAutoLikedSnapshot);
}

export async function hydrateAutoLikedSettings(
  scope: string,
  storage?: AutoLikedStorage,
): Promise<AutoLikedSettings> {
  const exclusionsKey = autoLikedExclusionsStorageKey(scope);
  let settings: AutoLikedSettings;
  let excludedTrackIds: string[];
  try {
    const resolved = storage ?? await defaultStorage();
    settings = await readAutoLikedSettings(scope, resolved);
    excludedTrackIds = decodeAutoLikedExclusions(
      await resolved.getItem(exclusionsKey),
      exclusionsKey,
    );
  } catch (error) {
    publish({ ...INITIAL_STATE, scope, settingsError: true });
    throw error;
  }
  publish({
    scope,
    hydrated: true,
    settingsError: false,
    settings,
    excludedTrackIds,
    exclusionUndo: 'idle',
    status: settings.enabled ? 'idle' : 'off',
    failures: state.scope === scope ? state.failures : [],
  });
  return settings;
}

export async function setAutoLikedSettings(
  scope: string,
  patch: Partial<AutoLikedSettings>,
  storage?: AutoLikedStorage,
): Promise<AutoLikedSettings> {
  if (!state.hydrated || state.scope !== scope) {
    throw new Error('Auto-liked offline settings are not hydrated for this account');
  }
  const next: AutoLikedSettings = { ...state.settings, ...patch };
  const resolved = storage ?? await defaultStorage();
  await resolved.setItem(autoLikedStorageKey(scope), JSON.stringify(next));
  publish({
    settings: next,
    status: next.enabled ? 'idle' : 'off',
    // A fresh enable retries everything that failed before.
    failures: next.enabled ? [] : state.failures,
  });
  return next;
}

function requireHydratedScope(scope: string): void {
  if (!state.hydrated || state.scope !== scope) {
    throw new Error('Auto-liked offline settings are not hydrated for this account');
  }
}

async function persistExclusions(
  scope: string,
  ids: readonly string[],
  storage?: AutoLikedStorage,
): Promise<void> {
  const resolved = storage ?? await defaultStorage();
  await resolved.setItem(autoLikedExclusionsStorageKey(scope), JSON.stringify(ids));
}

/**
 * "Download entfernen" on a song kept by "Lieblingstitel automatisch offline": persist the
 * exclusion first (so no concurrent pass re-downloads it), then release the liked-auto owner.
 * Explicit and playlist downloads of the same song are untouched.
 */
export async function excludeAutoLikedTrack(
  scope: string,
  trackIdValue: unknown,
  storage?: AutoLikedStorage,
): Promise<void> {
  requireHydratedScope(scope);
  const trackId = offlineTrackId(trackIdValue);
  if (!state.excludedTrackIds.includes(trackId)) {
    const next = [...state.excludedTrackIds, trackId].sort();
    await persistExclusions(scope, next, storage);
    if (state.scope !== scope) throw new Error('Account changed while excluding a liked song');
    publish({
      excludedTrackIds: next,
      failures: state.failures.filter((failure) => failure.trackId !== trackId),
    });
  }
  const { removeLikedAutoDownloadsOffline } = await loadRuntime();
  await removeLikedAutoDownloadsOffline(scope, [trackId]);
  await refreshLikedBrowse(scope);
}

/** Undo every "Download entfernen" exclusion; the next pass downloads those songs again. */
export async function clearAutoLikedExclusions(
  scope: string,
  storage?: AutoLikedStorage,
): Promise<void> {
  requireHydratedScope(scope);
  if (state.excludedTrackIds.length === 0) return;
  publish({ exclusionUndo: 'busy' });
  try {
    await persistExclusions(scope, [], storage);
    if (state.scope !== scope) throw new Error('Account changed while restoring liked songs');
  } catch (error) {
    if (state.scope === scope) publish({ exclusionUndo: 'failed' });
    throw error;
  }
  publish({ excludedTrackIds: [], exclusionUndo: 'idle' });
  const input = latestInput;
  if (input === null || input.scope !== scope) return;
  // Downloads can take long; the undo itself is done. A failing pass marks the store as 'error'
  // (shown in Downloads and the storage settings) and is logged here.
  void requestAutoLikedSync(input.scope, input.likes).catch((error: unknown) => {
    console.error('[LoggeRythm] Auto-offline liked songs sync after undo failed:', error);
  });
}

// ---- planning ----------------------------------------------------------------------------------

export interface AutoLikedPlan {
  /** Liked tracks that still lack the liked-auto owner (existing files only gain the owner). */
  download: Track[];
  /** Track ids whose liked-auto owner must be released (unliked, or feature turned off). */
  release: string[];
}

function uniqueLiked(likes: readonly Track[]): Map<string, Track> {
  const byId = new Map<string, Track>();
  for (const track of likes) {
    const id = offlineTrackId(track.id);
    if (!byId.has(id)) byId.set(id, track);
  }
  return byId;
}

/**
 * @param skippedTrackIds recorded failures: not retried automatically.
 * @param excludedTrackIds the listener's "Download entfernen" exclusions: never downloaded, and a
 *   liked-auto owner that a concurrent pass re-attached is released again.
 */
export function planAutoLikedSync(
  manifest: OfflineManifest,
  likes: readonly Track[] | null,
  settings: AutoLikedSettings,
  skippedTrackIds: ReadonlySet<string> = new Set(),
  excludedTrackIds: ReadonlySet<string> = new Set(),
): AutoLikedPlan {
  const autoOwned = Object.entries(manifest.tracks)
    .filter(([, entry]) => entry.likedAutoDownload === true)
    .map(([trackId]) => trackId);
  if (!settings.enabled) return { download: [], release: autoOwned };
  // Without a loaded likes list nothing is known to be unliked: release only exclusions.
  if (likes === null) {
    return { download: [], release: autoOwned.filter((trackId) => excludedTrackIds.has(trackId)) };
  }
  const liked = uniqueLiked(likes);
  return {
    download: [...liked].filter(([trackId]) =>
      manifest.tracks[trackId]?.likedAutoDownload !== true
      && !skippedTrackIds.has(trackId)
      && !excludedTrackIds.has(trackId)).map(([, track]) => track),
    release: autoOwned.filter((trackId) => !liked.has(trackId) || excludedTrackIds.has(trackId)),
  };
}

export interface AutoLikedProgress {
  offline: number;
  total: number;
}

/** "x von y Lieblingstiteln offline": a liked song counts once a verified file exists (any owner). */
export function autoLikedProgress(
  downloadedTrackIds: ReadonlySet<string>,
  likes: readonly Track[],
): AutoLikedProgress {
  const liked = uniqueLiked(likes);
  return {
    offline: [...liked.keys()].filter((trackId) => downloadedTrackIds.has(trackId)).length,
    total: liked.size,
  };
}

/** Native code for a job (or its rest) stopped because no unmetered network is active. */
const WIFI_REQUIRED_CODE = 'wifi-required';

function failureCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && /^[a-z][a-z0-9-]{1,63}$/.test(code)) return code;
  }
  return 'download-failed';
}

function mergeFailures(
  current: readonly AutoLikedFailure[],
  added: readonly AutoLikedFailure[],
  likedIds: ReadonlySet<string>,
): AutoLikedFailure[] {
  const byId = new Map<string, AutoLikedFailure>();
  for (const failure of [...current, ...added]) {
    if (likedIds.has(failure.trackId)) byId.set(failure.trackId, failure);
  }
  return [...byId.values()];
}

// ---- sync runner -------------------------------------------------------------------------------

interface SyncInput {
  scope: string;
  likes: readonly Track[] | null;
}

let latestInput: SyncInput | null = null;
let running: Promise<void> | null = null;
let dirty = false;
let runnerDeps: AutoLikedDeps = {};

async function syncOnce(input: SyncInput): Promise<void> {
  if (!state.hydrated || state.scope !== input.scope) return;
  const offline = getOfflineSnapshot();
  if (!offline.hydrated || offline.scope !== input.scope || offline.manifest === null) return;
  const settings = state.settings;
  const plan = planAutoLikedSync(
    offline.manifest,
    input.likes,
    settings,
    new Set(state.failures.map((failure) => failure.trackId)),
    new Set(state.excludedTrackIds),
  );

  const { downloadLikedTracksAutoOffline, removeLikedAutoDownloadsOffline } = await loadRuntime();
  if (plan.release.length > 0) {
    await removeLikedAutoDownloadsOffline(input.scope, plan.release);
  }
  if (!settings.enabled) {
    publish({ status: 'off' });
    if (plan.release.length > 0) await refreshLikedBrowse(input.scope);
    return;
  }
  const likedIds = new Set(input.likes === null ? [] : uniqueLiked(input.likes).keys());
  const prunedFailures = input.likes === null
    ? state.failures
    : mergeFailures(state.failures, [], likedIds);
  if (plan.download.length === 0) {
    publish({ failures: prunedFailures, status: prunedFailures.length > 0 ? 'error' : 'idle' });
    if (plan.release.length > 0) await refreshLikedBrowse(input.scope);
    return;
  }

  // The global "Nur über WLAN herunterladen" setting; runtime re-checks it (hydrating it if
  // needed) and the native job enforces it per track via WorkManager's UNMETERED constraint.
  if ((runnerDeps.isWifiOnly ?? getWifiOnlyDownloadsSnapshot)()) {
    const net = await (runnerDeps.fetchNetState ?? defaultFetchNetState)();
    if (net.type !== 'wifi' && net.type !== 'ethernet') {
      publish({ failures: prunedFailures, status: 'waiting-for-wifi' });
      if (plan.release.length > 0) await refreshLikedBrowse(input.scope);
      return;
    }
  }

  publish({ failures: prunedFailures, status: 'syncing' });
  let added: AutoLikedFailure[];
  let waitingForWifi = 0;
  try {
    // With global Wi-Fi-only on, the native worker enforces it per job (WorkManager UNMETERED
    // constraint plus a per-track check), so a switch to mobile data mid-batch stops it.
    const result = await downloadLikedTracksAutoOffline(
      input.scope,
      plan.download[0].id,
      plan.download,
    );
    // Tracks the native job stopped for lack of Wi-Fi are pending, not failed.
    waitingForWifi = result.failures.filter(({ code }) => code === WIFI_REQUIRED_CODE).length;
    added = result.failures
      .filter(({ code }) => code !== WIFI_REQUIRED_CODE)
      .map(({ trackId, code }) => ({ trackId, code }));
  } catch (error) {
    if (error instanceof WifiOnlyDownloadError || failureCode(error) === WIFI_REQUIRED_CODE) {
      // The global "Nur über WLAN herunterladen" guard: wait for Wi-Fi instead of failing.
      publish({ status: 'waiting-for-wifi' });
      if (plan.release.length > 0) await refreshLikedBrowse(input.scope);
      return;
    }
    console.error('[LoggeRythm] Auto-offline liked songs download failed:', error);
    const code = failureCode(error);
    added = plan.download.map((track) => ({ trackId: offlineTrackId(track.id), code }));
  }
  if (state.scope !== input.scope) return;
  const failures = mergeFailures(state.failures, added, likedIds);
  if (added.length > 0) {
    console.error(
      `[LoggeRythm] Auto-offline liked songs: ${added.length} of ${plan.download.length} downloads failed`,
      added,
    );
  }
  publish({
    failures,
    status: failures.length > 0 ? 'error' : waitingForWifi > 0 ? 'waiting-for-wifi' : 'idle',
  });
  const completed = plan.download.length - added.length - waitingForWifi;
  if (completed > 0 || plan.release.length > 0) await refreshLikedBrowse(input.scope);
}

/**
 * New liked-auto files (or released ones) change what the native Lieblingstitel node must point
 * at: without a republish it keeps stream URLs, and the alarm's Offline-Ersatz finds no file.
 */
async function refreshLikedBrowse(scope: string): Promise<void> {
  if (state.scope !== scope) return;
  await (runnerDeps.refreshLikedBrowse ?? (async () => (await loadBrowseRefresh()).refreshLikedAutoBrowse()))();
}

/**
 * Reconcile liked-auto ownership with the current likes. Coalesces bursts: while one pass runs,
 * further requests mark the runner dirty and the latest input is replayed once afterwards.
 */
export function requestAutoLikedSync(
  scope: string,
  likes: readonly Track[] | null,
): Promise<void> {
  latestInput = { scope, likes };
  if (running !== null) {
    dirty = true;
    return running;
  }
  const run = (async () => {
    try {
      do {
        dirty = false;
        const input = latestInput;
        if (input === null) break;
        try {
          await syncOnce(input);
        } catch (error) {
          // Removal or planning failed: show it, never pretend the library is in sync.
          console.error('[LoggeRythm] Auto-offline liked songs sync failed:', error);
          if (state.scope === input.scope) publish({ status: 'error' });
          throw error;
        }
      } while (dirty);
    } finally {
      running = null;
    }
  })();
  running = run;
  return run;
}

/** Clear recorded failures and try those liked songs again with the latest likes. */
export function retryAutoLikedFailures(): Promise<void> {
  publish({ failures: [] });
  const input = latestInput;
  if (input === null) return Promise.resolve();
  return requestAutoLikedSync(input.scope, input.likes);
}

/** Test-only reset. */
export function resetAutoLikedForTests(deps: AutoLikedDeps = {}): void {
  state = INITIAL_STATE;
  latestInput = null;
  running = null;
  dirty = false;
  runnerDeps = deps;
  listeners.forEach((listener) => listener());
}
