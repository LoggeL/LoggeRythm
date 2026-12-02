import { useSyncExternalStore } from 'react';
import { decodeHomeShelves } from '../api/decoders';
import type { HomeShelf, Track } from '../api/types';
import { getWifiOnlyDownloadsSnapshot, WifiOnlyDownloadError } from './downloadSettings';
import { offlineTrackId, type OfflineManifest } from './model';
import { getOfflineSnapshot } from './registry';

// The runtime (auth + native bridge) loads lazily so screens can read this store without it.
const loadRuntime = () => import('./runtime');
// The browse-tree republish pulls in the native player; loaded only after a pass changed files.
const loadBrowseRefresh = () => import('./mixBrowseRefresh');

/**
 * "Mixe offline halten": keeps every track of the "Für dich" mixes (the personal mixes such as
 * Auf Dauerschleife / Wiederentdeckt plus the Home mixes such as Dein Mix der Woche) downloaded
 * under its own `mixAutoDownload` owner. When a mix changes, tracks that are in no kept mix any
 * more lose only that owner, so a file kept by a playlist, an explicit download or "Lieblingstitel
 * automatisch offline" stays. The last known mixes are persisted per account, so Home, the mix
 * page and Android Auto can offer them without a connection. Network use follows the global
 * "Nur über WLAN herunterladen" setting.
 */

export interface AutoMixSettings {
  enabled: boolean;
}

export const DEFAULT_AUTO_MIX_SETTINGS: Readonly<AutoMixSettings> = Object.freeze({
  enabled: false,
});

export type AutoMixStatus = 'off' | 'idle' | 'syncing' | 'waiting-for-wifi' | 'error';

export interface AutoMixFailure {
  trackId: string;
  code: string;
}

/** One loaded mix source: `personal` or `mixes:<shelf key>`, with its shelves in server order. */
export interface KeptMixSource {
  key: string;
  shelves: HomeShelf[];
}

/** The mixes kept offline, persisted per account so they can be opened without a connection. */
export interface KeptMixes {
  savedAt: string;
  sources: KeptMixSource[];
}

export interface AutoMixState {
  scope: string | null;
  hydrated: boolean;
  settings: AutoMixSettings;
  status: AutoMixStatus;
  failures: readonly AutoMixFailure[];
  /** The persisted setting (or kept mixes) could not be read; the toggle is unusable until it is. */
  settingsError: boolean;
  kept: KeptMixes | null;
}

export interface AutoMixStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface AutoMixNetState {
  type: string;
}

export interface AutoMixDeps {
  storage?: AutoMixStorage;
  fetchNetState?: () => Promise<AutoMixNetState>;
  /** The global Wi-Fi-only setting (default: the downloadSettings store). */
  isWifiOnly?: () => boolean;
  /** Republish the native mix nodes (default: refreshBrowseTree('mixes')). */
  refreshMixBrowse?: () => Promise<void>;
  now?: () => string;
}

const SETTINGS_PREFIX = 'lr.offline-auto-mixes.v1:';
const KEPT_PREFIX = 'lr.offline-auto-mixes-kept.v1:';

function requireScope(scope: string): string {
  if (scope.trim().length === 0) throw new Error('Auto-mix offline scope must not be empty');
  return scope;
}

export function autoMixStorageKey(scope: string): string {
  return `${SETTINGS_PREFIX}${requireScope(scope)}`;
}

export function autoMixKeptStorageKey(scope: string): string {
  return `${KEPT_PREFIX}${requireScope(scope)}`;
}

export function decodeAutoMixSettings(raw: string | null, key: string): AutoMixSettings {
  if (raw === null) return { ...DEFAULT_AUTO_MIX_SETTINGS };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid persisted auto-mix offline setting in ${key}: ${(error as Error).message}`);
  }
  if (
    typeof value !== 'object'
    || value === null
    || Object.keys(value).join(',') !== 'enabled'
    || typeof (value as AutoMixSettings).enabled !== 'boolean'
  ) {
    throw new Error(`Invalid persisted auto-mix offline setting in ${key}: ${raw}`);
  }
  return { enabled: (value as AutoMixSettings).enabled };
}

export function decodeKeptMixes(raw: string | null, key: string): KeptMixes | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid persisted offline mixes in ${key}: ${(error as Error).message}`);
  }
  const fail = (detail: string): never => {
    throw new Error(`Invalid persisted offline mixes in ${key}: ${detail}`);
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('not an object');
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== 'savedAt,sources') fail('unexpected keys');
  if (typeof record.savedAt !== 'string' || Number.isNaN(Date.parse(record.savedAt))) {
    fail('savedAt is not a timestamp');
  }
  if (!Array.isArray(record.sources)) fail('sources is not an array');
  const seen = new Set<string>();
  const sources = (record.sources as unknown[]).map((source): KeptMixSource => {
    if (typeof source !== 'object' || source === null) return fail('source is not an object');
    const entry = source as Record<string, unknown>;
    if (Object.keys(entry).sort().join(',') !== 'key,shelves') fail('unexpected source keys');
    if (typeof entry.key !== 'string' || entry.key.trim() === '') fail('source key is empty');
    if (seen.has(entry.key as string)) fail(`source ${String(entry.key)} is listed twice`);
    seen.add(entry.key as string);
    return { key: entry.key as string, shelves: decodeHomeShelves(entry.shelves) };
  });
  return { savedAt: record.savedAt as string, sources };
}

async function defaultStorage(): Promise<AutoMixStorage> {
  const mod = await import('@react-native-async-storage/async-storage');
  return mod.default;
}

async function defaultFetchNetState(): Promise<AutoMixNetState> {
  const mod = await import('@react-native-community/netinfo');
  return mod.default.fetch();
}

// ---- pure helpers ------------------------------------------------------------------------------

/** Every kept shelf in source order, de-duplicated by shelf key (first source wins). */
export function keptMixShelves(kept: KeptMixes | null): HomeShelf[] {
  if (kept === null) return [];
  const seen = new Set<string>();
  const shelves: HomeShelf[] = [];
  for (const source of kept.sources) {
    for (const shelf of source.shelves) {
      if (seen.has(shelf.key)) continue;
      seen.add(shelf.key);
      shelves.push(shelf);
    }
  }
  return shelves;
}

function uniqueMixTracks(kept: KeptMixes | null): Map<string, Track> {
  const byId = new Map<string, Track>();
  for (const shelf of keptMixShelves(kept)) {
    for (const track of shelf.tracks) {
      const id = offlineTrackId(track.id);
      if (!byId.has(id)) byId.set(id, track);
    }
  }
  return byId;
}

/** A mix source as the app currently knows it; `shelves: null` = not loaded (keep the old one). */
export interface MixSourceInput {
  key: string;
  shelves: readonly HomeShelf[] | null;
}

export interface MixSyncSources {
  sources: readonly MixSourceInput[];
  /**
   * The list of sources itself is not known (e.g. the mixes index failed): kept sources that are
   * not listed stay kept instead of being treated as gone.
   */
  retainUnlisted: boolean;
}

/**
 * Shelf keys "Mixe offline halten" never keeps. The Tagesmix („Dein Freitagabend“) changes several
 * times a day, so keeping it would re-download a new mix after every daypart boundary.
 */
export const AUTO_OFFLINE_EXCLUDED_MIX_KEYS: ReadonlySet<string> = new Set(['daypart']);

function keepableShelves(shelves: readonly HomeShelf[]): HomeShelf[] {
  return shelves.filter((shelf) => shelf.tracks.length > 0 && !AUTO_OFFLINE_EXCLUDED_MIX_KEYS.has(shelf.key));
}

/**
 * The next kept mixes: a loaded source replaces its previous shelves, an unloaded one keeps them,
 * and a source that no longer exists is dropped (unless the source list is unknown). Shelves in
 * `AUTO_OFFLINE_EXCLUDED_MIX_KEYS` are never kept.
 */
export function mergeKeptMixSources(
  previous: KeptMixes | null,
  input: MixSyncSources,
): KeptMixSource[] {
  const previousByKey = new Map((previous?.sources ?? []).map((source) => [source.key, source]));
  const listed = new Set<string>();
  const next: KeptMixSource[] = [];
  for (const source of input.sources) {
    if (listed.has(source.key)) throw new Error(`Mix source ${source.key} was listed twice`);
    listed.add(source.key);
    if (source.shelves !== null) {
      next.push({ key: source.key, shelves: keepableShelves(source.shelves) });
      continue;
    }
    const kept = previousByKey.get(source.key);
    if (kept !== undefined) next.push(kept);
  }
  if (input.retainUnlisted) {
    for (const source of previous?.sources ?? []) {
      if (!listed.has(source.key)) next.push(source);
    }
  }
  return next.filter((source) => source.shelves.length > 0);
}

export interface AutoMixPlan {
  /** Mix tracks that still lack the mix-auto owner (existing files only gain the owner). */
  download: Track[];
  /** Track ids whose mix-auto owner must be released (left every kept mix, or feature off). */
  release: string[];
}

/** @param skippedTrackIds recorded failures: not retried automatically. */
export function planAutoMixSync(
  manifest: OfflineManifest,
  kept: KeptMixes | null,
  settings: AutoMixSettings,
  skippedTrackIds: ReadonlySet<string> = new Set(),
): AutoMixPlan {
  const autoOwned = Object.entries(manifest.tracks)
    .filter(([, entry]) => entry.mixAutoDownload === true)
    .map(([trackId]) => trackId);
  if (!settings.enabled) return { download: [], release: autoOwned };
  const tracks = uniqueMixTracks(kept);
  return {
    download: [...tracks].filter(([trackId]) =>
      manifest.tracks[trackId]?.mixAutoDownload !== true
      && !skippedTrackIds.has(trackId)).map(([, track]) => track),
    release: autoOwned.filter((trackId) => !tracks.has(trackId)),
  };
}

export interface AutoMixProgress {
  offline: number;
  total: number;
}

/** "x von y Mix-Titeln offline": a mix track counts once a verified file exists (any owner). */
export function autoMixProgress(
  downloadedTrackIds: ReadonlySet<string>,
  kept: KeptMixes | null,
): AutoMixProgress {
  const tracks = uniqueMixTracks(kept);
  return {
    offline: [...tracks.keys()].filter((trackId) => downloadedTrackIds.has(trackId)).length,
    total: tracks.size,
  };
}

/**
 * The kept mixes reduced to their verified offline tracks, for Home, the mix page and Android
 * Auto without a connection. A mix with no downloaded track is left out.
 */
export function offlinePlayableMixShelves(
  kept: KeptMixes | null,
  downloadedTrackIds: ReadonlySet<string>,
): HomeShelf[] {
  return keptMixShelves(kept).flatMap((shelf) => {
    const tracks = shelf.tracks.filter((track) => downloadedTrackIds.has(offlineTrackId(track.id)));
    return tracks.length > 0 ? [{ ...shelf, tracks }] : [];
  });
}

// ---- store -------------------------------------------------------------------------------------

const INITIAL_STATE: AutoMixState = {
  scope: null,
  hydrated: false,
  settings: { ...DEFAULT_AUTO_MIX_SETTINGS },
  status: 'off',
  failures: [],
  settingsError: false,
  kept: null,
};

let state: AutoMixState = INITIAL_STATE;
const listeners = new Set<() => void>();

function publish(patch: Partial<AutoMixState>): void {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

export function getAutoMixSnapshot(): AutoMixState {
  return state;
}

export function subscribeAutoMix(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAutoMixOffline(): AutoMixState {
  return useSyncExternalStore(subscribeAutoMix, getAutoMixSnapshot, getAutoMixSnapshot);
}

/**
 * The verified offline shelves of the kept mixes for `scope`, read synchronously (no
 * subscription). Empty while the feature is off or another account is active.
 */
export function offlineMixShelvesForScope(scope: string): HomeShelf[] {
  const offline = getOfflineSnapshot();
  if (!state.hydrated || state.scope !== scope || !state.settings.enabled) return [];
  if (!offline.hydrated || offline.scope !== scope) return [];
  return offlinePlayableMixShelves(state.kept, offline.downloadedTrackIds);
}

export async function hydrateAutoMixSettings(
  scope: string,
  storage?: AutoMixStorage,
): Promise<AutoMixSettings> {
  const key = autoMixStorageKey(scope);
  const keptKey = autoMixKeptStorageKey(scope);
  let settings: AutoMixSettings;
  let kept: KeptMixes | null;
  try {
    const resolved = storage ?? await defaultStorage();
    settings = decodeAutoMixSettings(await resolved.getItem(key), key);
    kept = decodeKeptMixes(await resolved.getItem(keptKey), keptKey);
  } catch (error) {
    publish({ ...INITIAL_STATE, scope, settingsError: true });
    throw error;
  }
  publish({
    scope,
    hydrated: true,
    settingsError: false,
    settings,
    kept,
    status: settings.enabled ? 'idle' : 'off',
    failures: state.scope === scope ? state.failures : [],
  });
  return settings;
}

export async function setAutoMixSettings(
  scope: string,
  patch: Partial<AutoMixSettings>,
  storage?: AutoMixStorage,
): Promise<AutoMixSettings> {
  if (!state.hydrated || state.scope !== scope) {
    throw new Error('Auto-mix offline settings are not hydrated for this account');
  }
  const next: AutoMixSettings = { ...state.settings, ...patch };
  const resolved = storage ?? await defaultStorage();
  await resolved.setItem(autoMixStorageKey(scope), JSON.stringify(next));
  publish({
    settings: next,
    status: next.enabled ? 'idle' : 'off',
    // A fresh enable retries everything that failed before.
    failures: next.enabled ? [] : state.failures,
  });
  return next;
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
  current: readonly AutoMixFailure[],
  added: readonly AutoMixFailure[],
  mixIds: ReadonlySet<string>,
): AutoMixFailure[] {
  const byId = new Map<string, AutoMixFailure>();
  for (const failure of [...current, ...added]) {
    if (mixIds.has(failure.trackId)) byId.set(failure.trackId, failure);
  }
  return [...byId.values()];
}

function sameSources(left: readonly KeptMixSource[], right: readonly KeptMixSource[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

// ---- sync runner -------------------------------------------------------------------------------

interface SyncInput {
  scope: string;
  /** `null` while the feature is off: nothing is loaded, every mix-auto owner is released. */
  sources: MixSyncSources | null;
}

let latestInput: SyncInput | null = null;
let running: Promise<void> | null = null;
let dirty = false;
let runnerDeps: AutoMixDeps = {};

/** Persist the next kept mixes when they changed; returns whether they did. */
async function updateKept(scope: string, sources: MixSyncSources | null): Promise<boolean> {
  const storage = runnerDeps.storage ?? await defaultStorage();
  const keptKey = autoMixKeptStorageKey(scope);
  if (!state.settings.enabled) {
    if (state.kept === null) return false;
    await storage.removeItem(keptKey);
    if (state.scope === scope) publish({ kept: null });
    return true;
  }
  if (sources === null) return false;
  const nextSources = mergeKeptMixSources(state.kept, sources);
  if (state.kept !== null && sameSources(state.kept.sources, nextSources)) return false;
  if (state.kept === null && nextSources.length === 0) return false;
  const next: KeptMixes = {
    savedAt: (runnerDeps.now ?? (() => new Date().toISOString()))(),
    sources: nextSources,
  };
  await storage.setItem(keptKey, JSON.stringify(next));
  if (state.scope !== scope) throw new Error('Account changed while saving the offline mixes');
  publish({ kept: next });
  return true;
}

async function syncOnce(input: SyncInput): Promise<void> {
  if (!state.hydrated || state.scope !== input.scope) return;
  const offline = getOfflineSnapshot();
  if (!offline.hydrated || offline.scope !== input.scope || offline.manifest === null) return;
  const keptChanged = await updateKept(input.scope, input.sources);
  const settings = state.settings;
  const kept = state.kept;
  const plan = planAutoMixSync(
    offline.manifest,
    kept,
    settings,
    new Set(state.failures.map((failure) => failure.trackId)),
  );
  const changedWithoutDownload = plan.release.length > 0 || keptChanged;

  const { downloadMixTracksAutoOffline, removeMixAutoDownloadsOffline } = await loadRuntime();
  if (plan.release.length > 0) {
    await removeMixAutoDownloadsOffline(input.scope, plan.release);
  }
  if (!settings.enabled) {
    publish({ status: 'off' });
    if (changedWithoutDownload) await refreshMixBrowse(input.scope);
    return;
  }
  const mixIds = new Set(uniqueMixTracks(kept).keys());
  const prunedFailures = mergeFailures(state.failures, [], mixIds);
  if (plan.download.length === 0) {
    publish({ failures: prunedFailures, status: prunedFailures.length > 0 ? 'error' : 'idle' });
    if (changedWithoutDownload) await refreshMixBrowse(input.scope);
    return;
  }

  // The global "Nur über WLAN herunterladen" setting; runtime re-checks it and the native job
  // enforces it per track via WorkManager's UNMETERED constraint.
  if ((runnerDeps.isWifiOnly ?? getWifiOnlyDownloadsSnapshot)()) {
    const net = await (runnerDeps.fetchNetState ?? defaultFetchNetState)();
    if (net.type !== 'wifi' && net.type !== 'ethernet') {
      publish({ failures: prunedFailures, status: 'waiting-for-wifi' });
      if (changedWithoutDownload) await refreshMixBrowse(input.scope);
      return;
    }
  }

  publish({ failures: prunedFailures, status: 'syncing' });
  let added: AutoMixFailure[];
  let waitingForWifi = 0;
  try {
    const result = await downloadMixTracksAutoOffline(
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
      publish({ status: 'waiting-for-wifi' });
      if (changedWithoutDownload) await refreshMixBrowse(input.scope);
      return;
    }
    console.error('[LoggeRythm] Auto-offline mixes download failed:', error);
    const code = failureCode(error);
    added = plan.download.map((track) => ({ trackId: offlineTrackId(track.id), code }));
  }
  if (state.scope !== input.scope) return;
  const failures = mergeFailures(state.failures, added, mixIds);
  if (added.length > 0) {
    console.error(
      `[LoggeRythm] Auto-offline mixes: ${added.length} of ${plan.download.length} downloads failed`,
      added,
    );
  }
  publish({
    failures,
    status: failures.length > 0 ? 'error' : waitingForWifi > 0 ? 'waiting-for-wifi' : 'idle',
  });
  const completed = plan.download.length - added.length - waitingForWifi;
  if (completed > 0 || changedWithoutDownload) await refreshMixBrowse(input.scope);
}

/**
 * New mix-auto files (or released ones, or a changed mix list) change what the native mix nodes
 * and the Downloads "Mixe" folders must point at.
 */
async function refreshMixBrowse(scope: string): Promise<void> {
  if (state.scope !== scope) return;
  await (runnerDeps.refreshMixBrowse ?? (async () => (await loadBrowseRefresh()).refreshMixAutoBrowse()))();
}

/**
 * Reconcile mix-auto ownership with the current mixes. Coalesces bursts: while one pass runs,
 * further requests mark the runner dirty and the latest input is replayed once afterwards.
 */
export function requestAutoMixSync(
  scope: string,
  sources: MixSyncSources | null,
): Promise<void> {
  latestInput = { scope, sources };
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
          // Removal, persistence or planning failed: show it, never pretend the mixes are kept.
          console.error('[LoggeRythm] Auto-offline mixes sync failed:', error);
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

/** Clear recorded failures and try those mix tracks again with the latest mixes. */
export function retryAutoMixFailures(): Promise<void> {
  publish({ failures: [] });
  const input = latestInput;
  if (input === null) return Promise.resolve();
  return requestAutoMixSync(input.scope, input.sources);
}

/** Test-only reset. */
export function resetAutoMixForTests(deps: AutoMixDeps = {}): void {
  state = INITIAL_STATE;
  latestInput = null;
  running = null;
  dirty = false;
  runnerDeps = deps;
  listeners.forEach((listener) => listener());
}
