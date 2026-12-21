import { offlineScopeOrigin } from './scope';
import { authenticatedHeadersFor } from '../api/client';
import type { Playlist, Track } from '../api/types';
import { getApiBase } from '../config';
import {
  BACKGROUND_FAILURE_CODES,
  backgroundDiagnosticMessage,
  recordBackgroundNote,
  reportBackgroundFailure,
} from '../diagnostics/backgroundFailure';
import { buildOfflineTrackStreamUri } from '../player/qualityPreference';
import { assertDownloadNetworkAllowed, WifiOnlyDownloadError } from './downloadSettings';
import {
  attachDownloadedTrack,
  attachIndividualDownloadedTrack,
  attachLikedAutoDownloadedTrack,
  attachMixAutoDownloadedTrack,
  beginPlaylistDownload,
  createEmptyOfflineManifest,
  decodeOfflineManifest,
  offlinePlaylistId,
  offlineTrackFileName,
  offlineTrackId,
  reconcileOfflineManifest,
  removeIndividualDownload,
  removeLikedAutoDownload,
  removeMixAutoDownload,
  removePlaylistDownload,
  validateOfflineTrack,
  settlePlaylistDownload,
  type OfflineManifest,
  type OfflineTrackFailureInput,
} from './model';
import {
  clearAllNativeOfflineScopes,
  clearNativeOfflineScope,
  hydrateNativeOffline,
  persistNativeOfflineManifest,
  removeNativeOfflineFiles,
  startNativePlaylistDownload,
  subscribeNativeOfflineProgress,
  type NativeOfflineDownloadResult,
  type NativeOfflineHydration,
  type NativeOfflineTrackFailure,
  type NativeOfflineTrackRequest,
} from './native';
import {
  getOfflineSnapshot,
  publishOfflineError,
  publishOfflineManifest,
  publishOfflineProgress,
  resetOfflineSnapshot,
  type OfflineDownloadProgress,
} from './registry';

interface OfflineRuntimeContext {
  scope: string;
  generation: number;
  directoryUri: string;
  manifest: OfflineManifest;
  trackUris: Record<string, string>;
  availableDiskBytes: number;
  pendingOrphanedFiles: Set<string>;
  epoch: number;
}

interface ActiveDownload {
  scope: string;
  playlistId: string;
  publishPlaylistProgress: boolean;
  epoch: number;
}

let context: OfflineRuntimeContext | null = null;
let runtimeEpoch = 0;
let operationTail: Promise<void> = Promise.resolve();
let clearBarrier: Promise<void> = Promise.resolve();
let activeClear: Promise<void> | null = null;
let activeClearScope: string | null | undefined;
let activeDownload: ActiveDownload | null = null;
let unsubscribeProgress: (() => void) | null = null;

function now(): string {
  return new Date().toISOString();
}

function cleanupDiagnosticCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && /^[a-z][a-z0-9-]{1,63}$/.test(code)) return code;
  }
  if (
    error instanceof Error
    && error.message === 'Explicit downloads are unavailable in this Android build'
  ) {
    return 'module-unavailable';
  }
  return 'unknown';
}

function serialized<T>(operation: () => Promise<T>): Promise<T> {
  const result = operationTail.then(operation, operation);
  operationTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function assertCurrent(value: OfflineRuntimeContext): void {
  if (
    context !== value
    || value.epoch !== runtimeEpoch
    || context.scope !== value.scope
    || context.generation !== value.generation
  ) {
    throw new Error('Offline operation was invalidated by an account cleanup');
  }
}

function recoverableNativeManifestError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === 'manifest-read-failed' || code === 'manifest-corrupt';
}

function hydrationTrackUris(
  hydration: NativeOfflineHydration,
  manifest: OfflineManifest,
): Record<string, string> {
  const files = new Map(hydration.files.map((file) => [file.trackId, file]));
  return Object.fromEntries(Object.entries(manifest.tracks).map(([trackId, entry]) => {
    const file = files.get(trackId);
    if (
      file === undefined
      || file.fileName !== entry.fileName
      || file.sizeBytes !== entry.sizeBytes
      || file.uri !== `${hydration.directoryUri}${entry.fileName}`
    ) {
      throw new Error(`Offline track ${trackId} lacks verified native evidence`);
    }
    return [trackId, file.uri];
  }));
}

function publishContext(
  value: OfflineRuntimeContext,
  options: {
    progress?: Parameters<typeof publishOfflineManifest>[0]['progress'];
    error?: Parameters<typeof publishOfflineManifest>[0]['error'];
  } = {},
): void {
  assertCurrent(value);
  publishOfflineManifest({
    manifest: value.manifest,
    directoryUri: value.directoryUri,
    trackUris: value.trackUris,
    availableDiskBytes: value.availableDiskBytes,
    progress: options.progress,
    error: options.error,
  });
}

/**
 * Native emits progress every 256 KiB of every track. While the published
 * manifest is this context's, only the progress field changes; rebuilding the
 * manifest snapshot (URIs, id Set, playlist views) per event re-rendered every
 * track row in the app during a playlist download.
 */
function publishProgress(value: OfflineRuntimeContext, progress: OfflineDownloadProgress): void {
  assertCurrent(value);
  const published = getOfflineSnapshot();
  if (
    published.hydrated
    && published.scope === value.scope
    && published.manifest === value.manifest
    && published.directoryUri === value.directoryUri
    && published.availableDiskBytes === value.availableDiskBytes
  ) {
    publishOfflineProgress(progress);
    return;
  }
  publishContext(value, { progress });
}

function ensureProgressSubscription(): void {
  if (unsubscribeProgress !== null) return;
  unsubscribeProgress = subscribeNativeOfflineProgress(
    (progress) => {
      const active = activeDownload;
      const current = context;
      if (
        active === null
        || current === null
        || active.epoch !== runtimeEpoch
        || active.scope !== current.scope
        || active.playlistId !== progress.playlistId
        || !active.publishPlaylistProgress
      ) return;
      publishProgress(current, {
        phase: 'downloading',
        playlistId: progress.playlistId,
        done: progress.done,
        total: progress.total,
        currentTrackId: progress.currentTrackId,
        bytesWritten: progress.bytesWritten,
        // Native exposes the current file length, not a trustworthy aggregate.
        totalBytes: null,
      });
    },
    () => {
      if (activeDownload !== null) publishOfflineError('download-failed');
    },
  );
}

async function persistManifest(
  value: OfflineRuntimeContext,
  manifest: OfflineManifest,
): Promise<void> {
  assertCurrent(value);
  await persistNativeOfflineManifest(
    value.scope,
    value.generation,
    JSON.stringify(manifest),
  );
  assertCurrent(value);
}

/** The clear that follows deletes every download of the account, so its cause is stored first. */
async function recordManifestReset(error: unknown): Promise<void> {
  const code = BACKGROUND_FAILURE_CODES.offlineManifestReset;
  const message = backgroundDiagnosticMessage(error);
  console.error(`[LoggeRythm] Offline manifest unreadable, removing all downloads (${code}): ${message}`);
  await recordBackgroundNote(code, { message });
}

async function hydrateContext(scope: string, epoch: number): Promise<OfflineRuntimeContext> {
  offlineScopeOrigin(scope);
  if (context !== null && context.scope !== scope) {
    throw new Error('Clear the previous offline account before hydrating another account');
  }
  resetOfflineSnapshot(scope);

  let recoveredCorruption = false;
  let hydration: NativeOfflineHydration;
  try {
    hydration = await hydrateNativeOffline(scope);
  } catch (error) {
    if (!recoverableNativeManifestError(error)) throw error;
    await recordManifestReset(error);
    await clearNativeOfflineScope(scope);
    if (epoch !== runtimeEpoch) {
      throw new Error('Offline recovery was invalidated by an account cleanup');
    }
    hydration = await hydrateNativeOffline(scope);
    recoveredCorruption = true;
  }
  if (epoch !== runtimeEpoch) {
    throw new Error('Offline hydration was invalidated by an account cleanup');
  }

  let manifest: OfflineManifest;
  try {
    manifest = decodeOfflineManifest(hydration.manifestJson, scope);
  } catch (error) {
    // A corrupt or obsolete encrypted payload must never publish file:// URIs.
    await recordManifestReset(error);
    await clearNativeOfflineScope(scope);
    if (epoch !== runtimeEpoch) {
      throw new Error('Offline recovery was invalidated by an account cleanup');
    }
    hydration = await hydrateNativeOffline(scope);
    manifest = createEmptyOfflineManifest(scope);
    recoveredCorruption = true;
  }

  const fileSizes = Object.fromEntries(
    hydration.files.map((file) => [file.fileName, file.sizeBytes]),
  );
  const reconciled = reconcileOfflineManifest(manifest, fileSizes, now(), {
    invalidTrackIds: hydration.invalidTrackIds,
    interruptedTrackIds: hydration.interruptedTrackIds,
  });
  const serializedManifest = JSON.stringify(reconciled);
  if (hydration.manifestJson !== serializedManifest) {
    await persistNativeOfflineManifest(
      scope,
      hydration.generation,
      serializedManifest,
    );
  }
  if (epoch !== runtimeEpoch) {
    throw new Error('Offline hydration was invalidated by an account cleanup');
  }

  const next: OfflineRuntimeContext = {
    scope,
    generation: hydration.generation,
    directoryUri: hydration.directoryUri,
    manifest: reconciled,
    trackUris: hydrationTrackUris(hydration, reconciled),
    availableDiskBytes: hydration.availableDiskBytes,
    pendingOrphanedFiles: new Set(),
    epoch,
  };
  ensureProgressSubscription();
  context = next;
  publishContext(next, {
    error: recoveredCorruption ? 'storage-unavailable' : null,
  });
  return next;
}

async function requireContext(
  scope: string,
  requestedEpoch: number,
): Promise<OfflineRuntimeContext> {
  await clearBarrier;
  if (requestedEpoch !== runtimeEpoch) {
    throw new Error('Offline operation was invalidated by an account cleanup');
  }
  if (context !== null) {
    if (context.scope !== scope) {
      runtimeEpoch += 1;
      context = null;
      activeDownload = null;
      resetOfflineSnapshot(scope);
      publishOfflineError('storage-unavailable');
      throw new Error('Offline data belongs to another account');
    }
    assertCurrent(context);
    return context;
  }
  return hydrateContext(scope, requestedEpoch);
}

/** Hydrate encrypted, verified offline state without blocking the online app on failure. */
export function initializeOfflineDownloads(scope: string): Promise<void> {
  const requestedEpoch = runtimeEpoch;
  return serialized(async () => {
    try {
      await requireContext(scope, requestedEpoch);
    } catch (error) {
      if (requestedEpoch !== runtimeEpoch) return;
      reportBackgroundFailure(BACKGROUND_FAILURE_CODES.offlineHydration, 'Opening offline storage', error);
      if (context === null) resetOfflineSnapshot(scope);
      publishOfflineError('storage-unavailable');
    }
  });
}

function uniqueTracks(playlist: Playlist): Map<string, Track> {
  const tracks = new Map<string, Track>();
  for (const track of playlist.tracks) {
    const trackId = offlineTrackId(track.id);
    if (!tracks.has(trackId)) tracks.set(trackId, track);
  }
  return tracks;
}

function trackOwnedByPlaylist(
  manifest: OfflineManifest,
  playlistId: string,
  trackId: string,
): boolean {
  return manifest.tracks[trackId]?.ownerPlaylistIds.includes(playlistId) ?? false;
}

function pendingFailures(
  manifest: OfflineManifest,
  playlist: Playlist,
  code: string,
  retryable: boolean,
): OfflineTrackFailureInput[] {
  const playlistId = offlinePlaylistId(playlist.id);
  return [...uniqueTracks(playlist).keys()]
    .filter((trackId) => !trackOwnedByPlaylist(manifest, playlistId, trackId))
    .map((trackId) => ({ trackId, code, retryable }));
}

function authenticatedCookie(headers: Record<string, string>): { Cookie: string } {
  const keys = Object.keys(headers);
  if (keys.length !== 1 || keys[0] !== 'Cookie') {
    throw new Error('Offline download authentication returned unsafe headers');
  }
  const cookie = headers.Cookie;
  if (typeof cookie !== 'string' || cookie.length === 0) {
    throw new Error('Offline download authentication is unavailable');
  }
  return { Cookie: cookie };
}

function validateNativeOutcomes(
  requested: ReadonlySet<string>,
  successes: readonly { trackId: string }[],
  failures: readonly { trackId: string }[],
): void {
  const outcomes = [...successes, ...failures].map(({ trackId }) => trackId);
  if (
    new Set(outcomes).size !== outcomes.length
    || outcomes.some((trackId) => !requested.has(trackId))
  ) {
    throw new Error('Native offline result does not match the requested tracks');
  }
}

/** Native code for a file the server refused with 401 or 403. */
const AUTH_REFUSED_CODE = 'auth';

/**
 * A password change ends the cookie a running batch was started with. What the server refused for
 * that is loaded once more with the new one.
 */
async function downloadWithCurrentSession(
  value: OfflineRuntimeContext,
  input: Parameters<typeof startNativePlaylistDownload>[0],
): Promise<NativeOfflineDownloadResult> {
  const first = await startNativePlaylistDownload(input);
  const refusedIds = new Set(
    first.failures.filter(({ code }) => code === AUTH_REFUSED_CODE).map(({ trackId }) => trackId),
  );
  const refused = input.tracks.filter(({ trackId }) => refusedIds.has(trackId));
  if (refused.length === 0) return first;
  assertCurrent(value);
  const headers = authenticatedCookie(await authenticatedHeadersFor(refused[0].url));
  if (headers.Cookie === refused[0].headers.Cookie) return first;
  assertCurrent(value);
  const second = await startNativePlaylistDownload({
    ...input,
    tracks: refused.map((track) => ({ ...track, headers })),
  });
  return {
    ...second,
    successes: [...first.successes, ...second.successes],
    failures: [
      ...first.failures.filter(({ trackId }) => !refusedIds.has(trackId)),
      ...second.failures,
    ],
  };
}

async function settleFailedDownload(
  value: OfflineRuntimeContext,
  playlist: Playlist,
  error: unknown,
): Promise<never> {
  assertCurrent(value);
  const failures = pendingFailures(
    value.manifest,
    playlist,
    'download-failed',
    true,
  );
  const settled = settlePlaylistDownload(value.manifest, playlist, now(), failures);
  await persistManifest(value, settled);
  value.manifest = settled;
  publishContext(value, { error: 'download-failed' });
  throw error;
}

/** Persist an exact playlist snapshot, then download only its missing unique files. */
export function downloadPlaylistForOffline(scope: string, playlist: Playlist): Promise<void> {
  const requestedEpoch = runtimeEpoch;
  return serialized(async () => {
    const value = await requireContext(scope, requestedEpoch);
    const playlistId = offlinePlaylistId(playlist.id);
    let pending = beginPlaylistDownload(value.manifest, playlist, now());

    // A verified deduplicated file can gain another playlist owner without network.
    for (const [trackId, track] of uniqueTracks(playlist)) {
      const existing = pending.tracks[trackId];
      if (existing !== undefined && !existing.ownerPlaylistIds.includes(playlistId)) {
        pending = attachDownloadedTrack(
          pending,
          playlistId,
          track,
          existing.sizeBytes,
          now(),
        );
      }
    }

    await persistManifest(value, pending);
    value.manifest = pending;
    publishContext(value);

    const missing = [...uniqueTracks(playlist)].filter(([trackId]) =>
      !trackOwnedByPlaylist(value.manifest, playlistId, trackId));
    if (missing.length === 0) {
      const complete = settlePlaylistDownload(value.manifest, playlist, now());
      await persistManifest(value, complete);
      value.manifest = complete;
      publishContext(value);
      return;
    }

    let waitingForWifi = false;
    try {
      await assertDownloadNetworkAllowed();
      const origin = offlineScopeOrigin(scope);
      const configuredOrigin = new URL(await getApiBase()).origin;
      if (origin !== configuredOrigin) {
        throw new Error('Offline download scope does not match the configured server');
      }
      const firstUrl = buildOfflineTrackStreamUri(origin, missing[0][0]);
      const headers = authenticatedCookie(await authenticatedHeadersFor(firstUrl));
      assertCurrent(value);
      const requests: NativeOfflineTrackRequest[] = missing.map(([trackId]) => ({
        trackId,
        fileName: offlineTrackFileName(trackId),
        url: buildOfflineTrackStreamUri(origin, trackId),
        headers,
      }));
      activeDownload = {
        scope,
        playlistId,
        publishPlaylistProgress: true,
        epoch: value.epoch,
      };
      const result = await downloadWithCurrentSession(value, {
        scope,
        generation: value.generation,
        playlistId,
        tracks: requests,
        directoryUri: value.directoryUri,
      });
      assertCurrent(value);
      validateNativeOutcomes(
        new Set(requests.map((request) => request.trackId)),
        result.successes,
        result.failures,
      );

      let completed = value.manifest;
      const sourceTracks = uniqueTracks(playlist);
      const nextTrackUris = { ...value.trackUris };
      const completedAt = now();
      for (const success of result.successes) {
        const track = sourceTracks.get(success.trackId);
        if (track === undefined) {
          throw new Error('Native offline result lacks matching source metadata');
        }
        completed = attachDownloadedTrack(
          completed,
          playlistId,
          track,
          success.sizeBytes,
          completedAt,
        );
        nextTrackUris[success.trackId] = success.uri;
        // A re-download owns its file again — a stale pending orphan entry
        // from an earlier failed removal must not delete it later.
        value.pendingOrphanedFiles.delete(offlineTrackFileName(success.trackId));
      }
      completed = settlePlaylistDownload(
        completed,
        playlist,
        completedAt,
        result.failures,
      );
      await persistManifest(value, completed);
      value.manifest = completed;
      value.trackUris = nextTrackUris;
      value.availableDiskBytes = result.availableDiskBytes;
      publishContext(value);
      waitingForWifi = result.failures.some((failure) => failure.code === WIFI_REQUIRED_CODE);
    } catch (error) {
      if (value.epoch !== runtimeEpoch || context !== value) throw error;
      await settleFailedDownload(value, playlist, error);
    } finally {
      if (
        activeDownload?.epoch === value.epoch
        && activeDownload.scope === value.scope
        && activeDownload.playlistId === playlistId
      ) activeDownload = null;
    }
    if (waitingForWifi) throw new WifiOnlyDownloadError();
  });
}

/** Download one track with ownership independent from every offline playlist. */
export function downloadTrackForOffline(scope: string, track: Track): Promise<void> {
  const requestedEpoch = runtimeEpoch;
  return serialized(async () => {
    const value = await requireContext(scope, requestedEpoch);
    const trackId = offlineTrackId(track.id);
    const existing = value.manifest.tracks[trackId];
    if (existing?.individualDownload === true) return;
    if (existing !== undefined) {
      const attached = attachIndividualDownloadedTrack(
        value.manifest,
        track,
        existing.sizeBytes,
        now(),
      );
      await persistManifest(value, attached);
      value.manifest = attached;
      publishContext(value);
      return;
    }

    try {
      await assertDownloadNetworkAllowed();
      // Reject metadata the manifest cannot record before the native download
      // runs; otherwise the audio file would land on disk without an owner.
      validateOfflineTrack(track, 'Individually downloaded track');
      const origin = offlineScopeOrigin(scope);
      const configuredOrigin = new URL(await getApiBase()).origin;
      if (origin !== configuredOrigin) {
        throw new Error('Offline download scope does not match the configured server');
      }
      const url = buildOfflineTrackStreamUri(origin, trackId);
      const headers = authenticatedCookie(await authenticatedHeadersFor(url));
      assertCurrent(value);
      const request: NativeOfflineTrackRequest = {
        trackId,
        fileName: offlineTrackFileName(trackId),
        url,
        headers,
      };
      activeDownload = {
        scope,
        playlistId: trackId,
        publishPlaylistProgress: false,
        epoch: value.epoch,
      };
      const result = await downloadWithCurrentSession(value, {
        scope,
        generation: value.generation,
        playlistId: trackId,
        tracks: [request],
        directoryUri: value.directoryUri,
      });
      assertCurrent(value);
      validateNativeOutcomes(
        new Set([trackId]),
        result.successes,
        result.failures,
      );
      if (result.failures.some((failure) => failure.code === WIFI_REQUIRED_CODE)) {
        throw new WifiOnlyDownloadError();
      }
      const success = result.successes[0];
      if (
        success === undefined
        || success.trackId !== trackId
        || result.successes.length !== 1
        || result.failures.length !== 0
      ) {
        throw new Error('Native individual track download did not complete');
      }
      const completed = attachIndividualDownloadedTrack(
        value.manifest,
        track,
        success.sizeBytes,
        now(),
      );
      await persistManifest(value, completed);
      value.manifest = completed;
      value.trackUris = { ...value.trackUris, [trackId]: success.uri };
      value.availableDiskBytes = result.availableDiskBytes;
      // A re-download owns its file again — drop any stale pending orphan.
      value.pendingOrphanedFiles.delete(offlineTrackFileName(trackId));
      publishContext(value);
    } catch (error) {
      if (value.epoch === runtimeEpoch && context === value) {
        publishContext(value, { error: 'download-failed' });
      }
      throw error;
    } finally {
      if (
        activeDownload?.epoch === value.epoch
        && activeDownload.scope === value.scope
        && activeDownload.playlistId === trackId
        && !activeDownload.publishPlaylistProgress
      ) activeDownload = null;
    }
  });
}

/**
 * Download a collection of tracks (e.g., an Album or Liked Songs) as individual
 * verified downloads using one native batch job with a positive decimal job ID.
 */
export async function downloadTracksBatchForOffline(
  scope: string,
  jobIdValue: unknown,
  tracks: readonly Track[],
): Promise<void> {
  const { failures, requested } = await runTrackBatch(
    scope,
    jobIdValue,
    tracks,
    'individual',
  );
  if (failures.some((failure) => failure.code === WIFI_REQUIRED_CODE)) throw new WifiOnlyDownloadError();
  if (failures.length > 0) {
    throw new Error(
      `Offline collection download incomplete: ${failures.length} of ${requested} tracks failed`,
    );
  }
}

export interface LikedAutoBatchResult {
  /** Per-track native failures; the caller must surface them (never skip silently). */
  failures: readonly NativeOfflineTrackFailure[];
  requested: number;
}

/**
 * Keep liked tracks offline under the liked-auto owner only. Files already present (explicit or
 * playlist downloads) just gain the extra owner. Partial native failures are returned, and the
 * offline snapshot shows `download-failed`; transport/network errors throw.
 *
 * The global "Nur über WLAN herunterladen" setting is enforced natively for this job: the
 * WorkManager request carries `NetworkType.UNMETERED` and the worker stops with `wifi-required`
 * failures for the remaining tracks once no unmetered network is active. For liked-auto jobs
 * those are pending (the runner waits for Wi-Fi), not failures.
 */
export function downloadLikedTracksAutoOffline(
  scope: string,
  jobIdValue: unknown,
  tracks: readonly Track[],
): Promise<LikedAutoBatchResult> {
  return runTrackBatch(scope, jobIdValue, tracks, 'liked-auto');
}

/**
 * Keep the "Für dich" mixes offline under the mix-auto owner only ("Mixe offline halten").
 * Same contract as {@link downloadLikedTracksAutoOffline}: partial native failures are returned,
 * `wifi-required` failures are pending (the mix runner waits for Wi-Fi), transport errors throw.
 */
export function downloadMixTracksAutoOffline(
  scope: string,
  jobIdValue: unknown,
  tracks: readonly Track[],
): Promise<LikedAutoBatchResult> {
  return runTrackBatch(scope, jobIdValue, tracks, 'mix-auto');
}

type BatchOwner = 'individual' | 'liked-auto' | 'mix-auto';

/** Native code for a job (or its rest) stopped because no unmetered network is active. */
const WIFI_REQUIRED_CODE = 'wifi-required';

function nativeErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

/**
 * Tracks per native job of an auto-offline pass (liked songs, mixes). Each chunk holds the
 * offline operation lock only for its own short job, so a user's "Download entfernen" or an
 * explicit download waits for at most one chunk, not for the whole (possibly hours-long) pass.
 */
export const AUTO_BATCH_CHUNK_SIZE = 25;

function runTrackBatch(
  scope: string,
  jobIdValue: unknown,
  tracks: readonly Track[],
  owner: BatchOwner,
): Promise<LikedAutoBatchResult> {
  const requestedEpoch = runtimeEpoch;
  if (owner === 'individual') {
    // A user's explicit collection download stays one job under the lock.
    return serialized(() =>
      runTrackBatchLocked(scope, requestedEpoch, jobIdValue, tracks, owner));
  }
  return runAutoTrackBatch(scope, requestedEpoch, jobIdValue, tracks, owner);
}

function batchFailureCode(error: unknown): string {
  const code = nativeErrorCode(error);
  return code !== null && /^[a-z][a-z0-9-]{1,63}$/.test(code) ? code : 'download-failed';
}

async function runAutoTrackBatch(
  scope: string,
  requestedEpoch: number,
  jobIdValue: unknown,
  tracks: readonly Track[],
  owner: 'liked-auto' | 'mix-auto',
): Promise<LikedAutoBatchResult> {
  const unique = new Map<string, Track>();
  for (const track of tracks) {
    const trackId = offlineTrackId(track.id);
    if (!unique.has(trackId)) {
      validateOfflineTrack(track, 'Collection downloaded track');
      unique.set(trackId, track);
    }
  }
  const ordered = [...unique.entries()];
  const failures: NativeOfflineTrackFailure[] = [];
  let requested = 0;
  // The tracks from `start` on were never attempted; they are reported per track, never dropped.
  const unattempted = (start: number, code: string): LikedAutoBatchResult => {
    const rest = ordered.slice(start).map(([trackId]) => ({ trackId, code, retryable: true }));
    return { failures: [...failures, ...rest], requested: requested + rest.length };
  };
  for (let start = 0; start < ordered.length; start += AUTO_BATCH_CHUNK_SIZE) {
    const chunk = ordered.slice(start, start + AUTO_BATCH_CHUNK_SIZE).map(([, track]) => track);
    let result: LikedAutoBatchResult;
    try {
      result = await serialized(() =>
        runTrackBatchLocked(scope, requestedEpoch, jobIdValue, chunk, owner));
    } catch (error) {
      // Before any chunk completed (or after an account cleanup) the caller sees the error
      // itself, exactly as for a single job.
      if (start === 0 || requestedEpoch !== runtimeEpoch) throw error;
      const code = batchFailureCode(error);
      if (code !== WIFI_REQUIRED_CODE) {
        console.error(
          `[LoggeRythm] Auto-offline ${owner} download stopped after ${start} of ${ordered.length} tracks:`,
          error,
        );
      }
      return unattempted(start, code);
    }
    failures.push(...result.failures);
    requested += result.requested;
    // Wi-Fi went away under "Nur über WLAN herunterladen": the rest waits for Wi-Fi too.
    if (result.failures.some((failure) => failure.code === WIFI_REQUIRED_CODE)) {
      return unattempted(start + chunk.length, WIFI_REQUIRED_CODE);
    }
  }
  return { failures, requested };
}

function runTrackBatchLocked(
  scope: string,
  requestedEpoch: number,
  jobIdValue: unknown,
  tracks: readonly Track[],
  owner: BatchOwner,
): Promise<LikedAutoBatchResult> {
  const attachOwner = owner === 'individual'
    ? attachIndividualDownloadedTrack
    : owner === 'liked-auto'
      ? attachLikedAutoDownloadedTrack
      : attachMixAutoDownloadedTrack;
  const alreadyOwned = (entry: OfflineManifest['tracks'][string] | undefined): boolean =>
    owner === 'individual'
      ? entry?.individualDownload === true
      : owner === 'liked-auto'
        ? entry?.likedAutoDownload === true
        : entry?.mixAutoDownload === true;
  return (async () => {
    const value = await requireContext(scope, requestedEpoch);
    const unique = new Map<string, Track>();
    for (const track of tracks) {
      const trackId = offlineTrackId(track.id);
      if (!unique.has(trackId)) {
        validateOfflineTrack(track, 'Collection downloaded track');
        unique.set(trackId, track);
      }
    }
    if (unique.size === 0) return { failures: [], requested: 0 };

    const jobId = offlinePlaylistId(jobIdValue);
    let updatedManifest = value.manifest;
    let attachedAnyExisting = false;
    const missing: [string, Track][] = [];
    const attachedAt = now();
    for (const [trackId, track] of unique) {
      const existing = updatedManifest.tracks[trackId];
      if (alreadyOwned(existing)) continue;
      if (existing !== undefined) {
        updatedManifest = attachOwner(
          updatedManifest,
          track,
          existing.sizeBytes,
          attachedAt,
        );
        attachedAnyExisting = true;
      } else {
        missing.push([trackId, track]);
      }
    }
    if (attachedAnyExisting) {
      await persistManifest(value, updatedManifest);
      value.manifest = updatedManifest;
      publishContext(value);
    }
    if (missing.length === 0) return { failures: [], requested: 0 };

    try {
      await assertDownloadNetworkAllowed();
      const origin = offlineScopeOrigin(scope);
      const configuredOrigin = new URL(await getApiBase()).origin;
      if (origin !== configuredOrigin) {
        throw new Error('Offline download scope does not match the configured server');
      }
      const firstUrl = buildOfflineTrackStreamUri(origin, missing[0][0]);
      const headers = authenticatedCookie(await authenticatedHeadersFor(firstUrl));
      assertCurrent(value);
      const requests: NativeOfflineTrackRequest[] = missing.map(([trackId]) => ({
        trackId,
        fileName: offlineTrackFileName(trackId),
        url: buildOfflineTrackStreamUri(origin, trackId),
        headers,
      }));
      activeDownload = {
        scope,
        playlistId: jobId,
        publishPlaylistProgress: false,
        epoch: value.epoch,
      };
      const result = await downloadWithCurrentSession(value, {
        scope,
        generation: value.generation,
        playlistId: jobId,
        tracks: requests,
        directoryUri: value.directoryUri,
      });
      assertCurrent(value);
      validateNativeOutcomes(
        new Set(requests.map((request) => request.trackId)),
        result.successes,
        result.failures,
      );

      let completed = value.manifest;
      const nextTrackUris = { ...value.trackUris };
      const completedAt = now();
      for (const success of result.successes) {
        const track = unique.get(success.trackId);
        if (track === undefined) {
          throw new Error('Native offline result lacks matching source metadata');
        }
        completed = attachOwner(
          completed,
          track,
          success.sizeBytes,
          completedAt,
        );
        nextTrackUris[success.trackId] = success.uri;
        value.pendingOrphanedFiles.delete(offlineTrackFileName(success.trackId));
      }
      await persistManifest(value, completed);
      value.manifest = completed;
      value.trackUris = nextTrackUris;
      value.availableDiskBytes = result.availableDiskBytes;
      // An auto job (liked or mix) stopped because Wi-Fi went away (global Wi-Fi-only) is
      // pending, not failed: its runner waits for Wi-Fi and resumes those tracks.
      const realFailures = result.failures.filter((failure) =>
        !(owner !== 'individual' && failure.code === WIFI_REQUIRED_CODE));
      publishContext(value, {
        error: realFailures.length > 0 ? 'download-failed' : null,
      });
      return { failures: result.failures, requested: requests.length };
    } catch (error) {
      const waitingForWifi = owner !== 'individual' && nativeErrorCode(error) === WIFI_REQUIRED_CODE;
      if (value.epoch === runtimeEpoch && context === value && !waitingForWifi) {
        publishContext(value, { error: 'download-failed' });
      }
      throw error;
    } finally {
      if (
        activeDownload?.epoch === value.epoch
        && activeDownload.scope === value.scope
        && activeDownload.playlistId === jobId
        && !activeDownload.publishPlaylistProgress
      ) activeDownload = null;
    }
  })();
}

/** Remove individual download ownership for a batch of tracks in one manifest commit. */
export function removeTracksBatchOffline(
  scope: string,
  trackIdValues: readonly unknown[],
): Promise<void> {
  return removeOwnersBatch(scope, trackIdValues, removeIndividualDownload);
}

/** Release the liked-auto owner of tracks; explicit and playlist downloads keep their files. */
export function removeLikedAutoDownloadsOffline(
  scope: string,
  trackIdValues: readonly unknown[],
): Promise<void> {
  return removeOwnersBatch(scope, trackIdValues, removeLikedAutoDownload);
}

/** Release the mix-auto owner of tracks; every other owner keeps its file. */
export function removeMixAutoDownloadsOffline(
  scope: string,
  trackIdValues: readonly unknown[],
): Promise<void> {
  return removeOwnersBatch(scope, trackIdValues, removeMixAutoDownload);
}

function removeOwnersBatch(
  scope: string,
  trackIdValues: readonly unknown[],
  release: typeof removeIndividualDownload,
): Promise<void> {
  const requestedEpoch = runtimeEpoch;
  return serialized(async () => {
    const value = await requireContext(scope, requestedEpoch);
    const ids = [...new Set(trackIdValues.map((id) => offlineTrackId(id)))];
    let nextManifest = value.manifest;
    const orphanedFiles: string[] = [];
    for (const trackId of ids) {
      const removal = release(nextManifest, trackId);
      nextManifest = removal.manifest;
      orphanedFiles.push(...removal.orphanedFiles);
    }
    if (nextManifest === value.manifest && value.pendingOrphanedFiles.size === 0) return;

    if (nextManifest !== value.manifest) {
      await persistManifest(value, nextManifest);
      value.manifest = nextManifest;
      value.trackUris = Object.fromEntries(
        Object.entries(value.trackUris).filter(([id]) => value.manifest.tracks[id] !== undefined),
      );
      orphanedFiles.forEach((fileName) => value.pendingOrphanedFiles.add(fileName));
    }
    publishContext(value);

    try {
      if (value.pendingOrphanedFiles.size > 0) {
        const pendingFiles = [...value.pendingOrphanedFiles].sort();
        value.availableDiskBytes = await removeNativeOfflineFiles(
          value.scope,
          value.generation,
          pendingFiles,
        );
        assertCurrent(value);
        pendingFiles.forEach((fileName) => value.pendingOrphanedFiles.delete(fileName));
      }
      publishContext(value);
    } catch (error) {
      if (value.epoch === runtimeEpoch && context === value) {
        publishContext(value, { error: 'remove-failed' });
      }
      throw error;
    }
  });
}

/** Remove only the track's individual owner; playlist references remain intact. */
export function removeOfflineTrack(scope: string, trackIdValue: unknown): Promise<void> {
  const requestedEpoch = runtimeEpoch;
  return serialized(async () => {
    const value = await requireContext(scope, requestedEpoch);
    const trackId = offlineTrackId(trackIdValue);
    const removal = removeIndividualDownload(value.manifest, trackId);
    if (removal.manifest === value.manifest && value.pendingOrphanedFiles.size === 0) return;

    if (removal.manifest !== value.manifest) {
      await persistManifest(value, removal.manifest);
      value.manifest = removal.manifest;
      value.trackUris = Object.fromEntries(
        Object.entries(value.trackUris).filter(([id]) =>
          value.manifest.tracks[id] !== undefined),
      );
      removal.orphanedFiles.forEach((fileName) => value.pendingOrphanedFiles.add(fileName));
    }
    publishContext(value);

    try {
      if (value.pendingOrphanedFiles.size > 0) {
        const pendingFiles = [...value.pendingOrphanedFiles].sort();
        value.availableDiskBytes = await removeNativeOfflineFiles(
          value.scope,
          value.generation,
          pendingFiles,
        );
        assertCurrent(value);
        pendingFiles.forEach((fileName) => value.pendingOrphanedFiles.delete(fileName));
      }
      publishContext(value);
    } catch (error) {
      if (value.epoch === runtimeEpoch && context === value) {
        publishContext(value, { error: 'remove-failed' });
      }
      throw error;
    }
  });
}

/** Remove playlist ownership first; orphaned files are never published afterward. */
export function removeOfflinePlaylist(scope: string, playlistIdValue: unknown): Promise<void> {
  const requestedEpoch = runtimeEpoch;
  return serialized(async () => {
    const value = await requireContext(scope, requestedEpoch);
    const playlistId = offlinePlaylistId(playlistIdValue);
    const removal = removePlaylistDownload(value.manifest, playlistId);
    if (removal.manifest === value.manifest && value.pendingOrphanedFiles.size === 0) return;

    const progress = {
      phase: 'removing' as const,
      playlistId,
      done: 0,
      total: Math.max(
        1,
        new Set([...value.pendingOrphanedFiles, ...removal.orphanedFiles]).size,
      ),
      currentTrackId: null,
      bytesWritten: 0,
      totalBytes: null,
    };
    if (removal.manifest !== value.manifest) {
      await persistManifest(value, removal.manifest);
      value.manifest = removal.manifest;
      value.trackUris = Object.fromEntries(
        Object.entries(value.trackUris).filter(([trackId]) =>
          value.manifest.tracks[trackId] !== undefined),
      );
      removal.orphanedFiles.forEach((fileName) => value.pendingOrphanedFiles.add(fileName));
    }
    publishContext(value, { progress });

    try {
      if (value.pendingOrphanedFiles.size > 0) {
        const pendingFiles = [...value.pendingOrphanedFiles].sort();
        value.availableDiskBytes = await removeNativeOfflineFiles(
          value.scope,
          value.generation,
          pendingFiles,
        );
        assertCurrent(value);
        pendingFiles.forEach((fileName) => value.pendingOrphanedFiles.delete(fileName));
      }
      publishContext(value);
    } catch (error) {
      if (value.epoch === runtimeEpoch && context === value) {
        publishContext(value, { error: 'remove-failed' });
      }
      throw error;
    }
  });
}

/**
 * Clear immediately invalidates JS state. A null/unknown account uses the
 * native all-scopes eraser so a cold authoritative 401 cannot leave old audio.
 */
export function clearOfflineDownloads(scope: string | null): Promise<void> {
  if (activeClear !== null) {
    if (activeClearScope === null || activeClearScope === scope) return activeClear;
    const narrowerClear = activeClear;
    const promotedClear = narrowerClear
      .catch(() => undefined)
      .then(() => {
        if (activeClear === narrowerClear) {
          activeClear = null;
          activeClearScope = undefined;
        }
        return clearOfflineDownloads(null);
      });
    clearBarrier = promotedClear;
    return promotedClear;
  }
  runtimeEpoch += 1;
  const previousContext = context;
  context = null;
  activeDownload = null;
  resetOfflineSnapshot();
  const clearAll = scope === null
    || (previousContext !== null && previousContext.scope !== scope);

  const clear = (async () => {
    try {
      if (clearAll) {
        await clearAllNativeOfflineScopes();
      } else {
        await clearNativeOfflineScope(scope);
      }
    } catch (error) {
      publishOfflineError('storage-unavailable');
      console.warn(
        `[LoggeRythm] offline audio cleanup failed: ${cleanupDiagnosticCode(error)}`,
      );
      throw error;
    }
  })();
  activeClear = clear;
  activeClearScope = clearAll ? null : scope;
  clearBarrier = clear;
  void clear.finally(() => {
    if (activeClear === clear) {
      activeClear = null;
      activeClearScope = undefined;
    }
  }).catch(() => undefined);
  return clear;
}

/** Test-only reset; never erases native user data. */
export function resetOfflineRuntimeStateForTests(): void {
  runtimeEpoch += 1;
  context = null;
  activeDownload = null;
  activeClear = null;
  activeClearScope = undefined;
  operationTail = Promise.resolve();
  clearBarrier = Promise.resolve();
  unsubscribeProgress?.();
  unsubscribeProgress = null;
  resetOfflineSnapshot();
}
