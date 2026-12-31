import { NativeEventEmitter, NativeModules } from 'react-native';
import {
  Event,
  PlayerCommand,
  PlaybackState,
  RepeatMode,
  requirePlayerSessionBinding,
  type BackgroundEvent,
  type BackgroundEventHandler,
  type BrowseCategory,
  type BrowseCatalogSession,
  type BrowseItem,
  type CommandRejectedEvent,
  type EventPayloadByEvent,
  type MediaItem,
  type MediaItemTransitionEvent,
  type PlayerConfig,
  type PlayerOperationName,
  type PlayerPort,
  type PlayerPortCommandName,
  type PlayerSessionBinding,
  type PlayerSnapshot,
  type PlayerSubscription,
  type Progress,
  type QueueMediaItem,
  type QueuePersistenceState,
  type RemoteControlConfig,
  type SleepTimerState,
} from './playerPort';
import {
  createInitialPlayerSnapshot,
  deepFreeze,
  nextSnapshot,
  parseJson,
  requireFinitePosition,
  requireMediaId,
  requireQueueIndex,
  publicViewOfValidated,
  sanitizeMediaItemForPublic,
  validateBrowseTree,
  validateMediaItem,
  validateMediaItems,
  validateQueuePersistenceState,
} from './playerState';
import { reportPlayerFault, type PlayerFault } from './playerFaults';
import { reasonCodeOf } from './reasonCode';

export const NATIVE_SNAPSHOT_EVENT = 'LoggeRythmPlayerSnapshot';
export const NATIVE_PLAYER_EVENT = 'LoggeRythmPlayerEvent';
/** Small per-second payload (position, play state, current item); never carries the queue. */
export const NATIVE_PROGRESS_EVENT = 'LoggeRythmPlayerProgress';
/** Matches LoggeRythmPlayerProtocol.MAX_QUEUE_ITEMS. */
const MAX_NATIVE_QUEUE_ITEMS = 2_000;

export type NativePlayerCommandName =
  | 'setQueue'
  | 'replaceQueue'
  | 'addQueueItems'
  | 'moveQueueItem'
  | 'reorderUpcomingItems'
  | 'removeQueueItems'
  | 'replaceQueueItem'
  | 'skipToIndex'
  | 'play'
  | 'pause'
  | 'seekTo'
  | 'skipToNext'
  | 'skipToPrevious'
  | 'setRepeatMode'
  | 'stop'
  | 'clearQueue'
  | 'refreshSnapshot'
  | 'setQueuePersistenceState'
  | 'setCommands'
  | 'setShuffleEnabled'
  | 'setAutoRadioEnabled'
  | 'sleepAfterTime'
  | 'sleepAfterMediaItemAtIndex'
  | 'cancelSleepTimer';

export interface NativeCommandTranslation {
  nativeName: NativePlayerCommandName;
  support: 'vertical-slice';
}

/** One reviewable map keeps native growth independent from consumer imports. */
export const NATIVE_COMMAND_TRANSLATION = deepFreeze({
  play: { nativeName: 'play', support: 'vertical-slice' },
  pause: { nativeName: 'pause', support: 'vertical-slice' },
  stop: { nativeName: 'stop', support: 'vertical-slice' },
  seekTo: { nativeName: 'seekTo', support: 'vertical-slice' },
  skipToNext: { nativeName: 'skipToNext', support: 'vertical-slice' },
  skipToPrevious: { nativeName: 'skipToPrevious', support: 'vertical-slice' },
  skipToIndex: { nativeName: 'skipToIndex', support: 'vertical-slice' },
  setMediaItem: { nativeName: 'setQueue', support: 'vertical-slice' },
  setMediaItems: { nativeName: 'setQueue', support: 'vertical-slice' },
  addMediaItem: { nativeName: 'addQueueItems', support: 'vertical-slice' },
  addMediaItems: { nativeName: 'addQueueItems', support: 'vertical-slice' },
  insertMediaItem: { nativeName: 'addQueueItems', support: 'vertical-slice' },
  removeMediaItem: { nativeName: 'removeQueueItems', support: 'vertical-slice' },
  removeMediaItems: { nativeName: 'removeQueueItems', support: 'vertical-slice' },
  replaceMediaItem: { nativeName: 'replaceQueueItem', support: 'vertical-slice' },
  moveMediaItem: { nativeName: 'moveQueueItem', support: 'vertical-slice' },
  reorderUpcomingItems: { nativeName: 'reorderUpcomingItems', support: 'vertical-slice' },
  replaceQueue: { nativeName: 'replaceQueue', support: 'vertical-slice' },
  clear: { nativeName: 'clearQueue', support: 'vertical-slice' },
  setRepeatMode: { nativeName: 'setRepeatMode', support: 'vertical-slice' },
  setQueuePersistenceState: {
    nativeName: 'setQueuePersistenceState',
    support: 'vertical-slice',
  },
  setCommands: { nativeName: 'setCommands', support: 'vertical-slice' },
  setShuffleEnabled: { nativeName: 'setShuffleEnabled', support: 'vertical-slice' },
  setAutoRadioEnabled: { nativeName: 'setAutoRadioEnabled', support: 'vertical-slice' },
  sleepAfterTime: { nativeName: 'sleepAfterTime', support: 'vertical-slice' },
  sleepAfterMediaItemAtIndex: {
    nativeName: 'sleepAfterMediaItemAtIndex',
    support: 'vertical-slice',
  },
  cancelSleepTimer: { nativeName: 'cancelSleepTimer', support: 'vertical-slice' },
} satisfies Record<PlayerPortCommandName, NativeCommandTranslation>);

export interface LoggeRythmPlayerNativeModule {
  readonly LoggeRythmPlayerSnapshot?: unknown;
  getConstants?(): Readonly<Record<string, unknown>>;
  setup(optionsJson: string): Promise<unknown>;
  command(name: string, payloadJson: string): Promise<unknown>;
  setBrowseTree(treeJson: string): Promise<unknown>;
  rotateSessionCookie(sessionJson: string): Promise<unknown>;
  clearPersistedState(): Promise<unknown>;
  clearCache(): Promise<unknown>;
  /** Full `{ snapshotJson }`, read when a progress payload shows the held queue is stale. */
  getSnapshot(): Promise<unknown>;
  claimPlaybackEvents(maxEvents: number, leaseMs: number): Promise<string>;
  ackPlaybackEvent(leaseId: string, eventId: string): Promise<unknown>;
  retryPlaybackEvent(
    leaseId: string,
    eventId: string,
    notBeforeEpochMs: number,
  ): Promise<unknown>;
  completeRadioPlaybackEvent(
    leaseId: string,
    eventId: string,
    payloadJson: string,
  ): Promise<unknown>;
  setNotificationFavoriteState(mediaId: string | null, liked: boolean | null): Promise<unknown>;
  addListener(eventName: string): void;
  removeListeners(count: number): void;
}

export type PlaybackEventJournalNativePort = Pick<
  LoggeRythmPlayerNativeModule,
  | 'claimPlaybackEvents'
  | 'ackPlaybackEvent'
  | 'retryPlaybackEvent'
  | 'completeRadioPlaybackEvent'
>;

export interface NativeEventSubscription {
  remove(): void;
}

export interface NativePlayerEventEmitter {
  addListener(eventName: string, listener: (payload: unknown) => void): NativeEventSubscription;
}

export interface NativePlayerPortDependencies {
  nativeModule: LoggeRythmPlayerNativeModule;
  emitter: NativePlayerEventEmitter;
  now?: () => number;
  /** Receives every native message this port cannot read, with its cause. */
  reportFault: (fault: PlayerFault) => void;
}

interface PendingCommand {
  sequence: number;
  logicalName: PlayerPortCommandName;
  reducer: (snapshot: Readonly<PlayerSnapshot>) => Readonly<PlayerSnapshot>;
  expectedQueueIds?: readonly string[];
  payload: Readonly<Record<string, unknown>>;
  conflicted: boolean;
  sourceUpdates: ReadonlyMap<string, QueueMediaItem>;
  /** Awaited commands report their own failure instead of leaving it for another flush. */
  complete?: (failure?: PlayerNativeCommandError) => void;
}

interface NativeQueueItemV1 {
  id: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  artworkUrl: string | null;
  durationMs: number | null;
  extras: Record<string, unknown>;
}

export interface NativeSnapshotV1 {
  schemaVersion: 1;
  playbackState: 'idle' | 'buffering' | 'ready' | 'ended';
  playWhenReady: boolean;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number | null;
  bufferedPositionMs: number;
  currentIndex: number | null;
  currentItemId: string | null;
  repeatMode: 'off' | 'one' | 'all';
  queuePersistence: {
    contextShuffleEnabled: boolean;
    contextShuffleRestoreOrder: string[];
  };
  shuffleEnabled: boolean;
  autoRadioEnabled: boolean;
  sleepTimer:
    | null
    | { type: 'time'; remainingMs: number; fadeOutMs: number }
    | { type: 'mediaItem'; index: number };
  queue: NativeQueueItemV1[];
  errorCode: string | null;
}

export interface NativeQueueWireItem {
  id: string;
  url: string;
  title?: string;
  artist?: string;
  album?: string;
  artworkUrl?: string;
  durationMs?: number;
  headers?: { Cookie: string };
  extras?: Readonly<Record<string, unknown>>;
}

export interface NativeBrowseNodeV1 {
  id: string;
  title: string;
  subtitle?: string;
  artist?: string;
  album?: string;
  artworkUrl?: string;
  durationMs?: number;
  playable: boolean;
  url?: string;
  headers?: { Cookie: string };
  contentStyleBrowsable?: 'grid' | 'list';
  contentStylePlayable?: 'grid' | 'list';
  mediaType?: BrowseItem['mediaType'];
  groupTitle?: string;
  /** Sanitized app-private sidecar of a playable leaf; never Media3 metadata. */
  extras?: Readonly<Record<string, unknown>>;
  children?: readonly NativeBrowseNodeV1[];
}

export interface NativeBrowseTreeV1 {
  root: NativeBrowseNodeV1;
}

interface NativePlayerEventV1 {
  schemaVersion: 1;
  type: 'error' | 'media-item-transition' | 'notification-favorite-request';
  code?: 'player-error';
  category?: 'network' | 'source' | 'renderer';
  status?: number;
  retryAfterSeconds?: number;
  errorCode?: number;
  errorName?: string;
  itemId?: string | null;
  reason?: 'auto' | 'seek' | 'repeat' | 'playlist-changed' | 'unknown';
  requestedLiked?: boolean;
}

class ReconciliationConflictError extends Error {}

export class PlayerNativeCommandError extends Error {
  /** The native rejection's reason code (`player-operation-failed`, ...); never its message. */
  readonly nativeCode: string | null;

  constructor(
    readonly operation: PlayerOperationName,
    readonly code: CommandRejectedEvent['code'],
    rejection?: unknown,
  ) {
    const nativeCode = reasonCodeOf((rejection as { code?: unknown } | null | undefined)?.code);
    super(`Player command could not be applied (${operation}: ${code}${
      nativeCode === null ? '' : `, native ${nativeCode}`
    })`);
    this.name = 'PlayerNativeCommandError';
    this.nativeCode = nativeCode;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sameSessionBinding(
  left: Readonly<PlayerSessionBinding>,
  right: Readonly<PlayerSessionBinding>,
): boolean {
  return left.accountScope === right.accountScope && left.origin === right.origin;
}

function exactInteger(value: unknown, label: string, nullable = false): number | null {
  if (nullable && value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative integer`);
  }
  return value;
}

function exactSafeInteger(value: unknown, label: string): number {
  const exact = exactInteger(value, label) as number;
  if (!Number.isSafeInteger(exact)) throw new TypeError(`${label} must be a safe integer`);
  return exact;
}

function requireExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  label: string,
): void {
  const actual = Object.keys(value).sort();
  const exact = [...expected].sort();
  if (!sameStrings(actual, exact)) throw new TypeError(`${label} has invalid fields`);
}

function nullableString(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new TypeError(`${label} must be a string or null`);
  return value;
}

/**
 * Private copy for the source vault, headers included. Callers validate first: every item is
 * checked exactly once where it enters the port, because each check parses its URLs.
 */
function copyValidatedItem(item: Readonly<QueueMediaItem>): QueueMediaItem {
  return JSON.parse(JSON.stringify(item)) as QueueMediaItem;
}

function queueIds(snapshot: Readonly<PlayerSnapshot>): string[] {
  return snapshot.queue.map((item) => item.mediaId);
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function jsonValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (
    typeof left !== 'object'
    || left === null
    || typeof right !== 'object'
    || right === null
  ) {
    return false;
  }
  const leftIsArray = Array.isArray(left);
  if (leftIsArray !== Array.isArray(right)) return false;
  if (leftIsArray) {
    const rightArray = right as readonly unknown[];
    if (left.length !== rightArray.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!jsonValuesEqual(left[index], rightArray[index])) return false;
    }
    return true;
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord);
  const rightKeys = Object.keys(rightRecord);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(rightRecord, key)) return false;
    if (!jsonValuesEqual(leftRecord[key], rightRecord[key])) return false;
  }
  return true;
}

function sanitizedMediaUrlEquals(
  candidate: MediaItem['url'] | undefined,
  previous: MediaItem['url'] | undefined,
): boolean {
  if (candidate === previous) return true;
  if (
    typeof candidate !== 'object'
    || candidate === null
    || typeof previous !== 'object'
    || previous === null
  ) {
    return false;
  }
  return candidate.uri === previous.uri && candidate.bundle === previous.bundle;
}

function matchesSanitizedQueueItem(
  candidate: MediaItem,
  previous: Readonly<QueueMediaItem>,
): boolean {
  return (
    candidate.mediaId === previous.mediaId
    && candidate.title === previous.title
    && candidate.artist === previous.artist
    && candidate.albumTitle === previous.albumTitle
    && candidate.duration === previous.duration
    && candidate.isLive === previous.isLive
    && candidate.mimeType === previous.mimeType
    && sanitizedMediaUrlEquals(candidate.url, previous.url)
    && sanitizedMediaUrlEquals(candidate.artworkUrl, previous.artworkUrl)
    && jsonValuesEqual(candidate.extras, previous.extras)
  );
}

function sleepTimersEqual(left: SleepTimerState, right: SleepTimerState): boolean {
  if (left === right) return true;
  if (left === null || right === null || left.type !== right.type) return false;
  if (left.type === 'mediaItem' && right.type === 'mediaItem') {
    return left.index === right.index;
  }
  if (left.type === 'time' && right.type === 'time') {
    return (
      left.remainingSeconds === right.remainingSeconds
      && left.fadeOutSeconds === right.fadeOutSeconds
    );
  }
  return false;
}

function snapshotsSemanticallyEqual(
  left: Readonly<PlayerSnapshot>,
  right: Readonly<PlayerSnapshot>,
): boolean {
  if (
    left.isSetup !== right.isSetup
    || left.activeIndex !== right.activeIndex
    || left.playbackState !== right.playbackState
    || left.isPlaying !== right.isPlaying
    || left.repeatMode !== right.repeatMode
    || left.autoRadioEnabled !== right.autoRadioEnabled
    || left.shuffleEnabled !== right.shuffleEnabled
    || left.volume !== right.volume
    || left.progress.position !== right.progress.position
    || left.progress.duration !== right.progress.duration
    || left.progress.buffered !== right.progress.buffered
    || left.progress.cached !== right.progress.cached
  ) {
    return false;
  }
  if (!sleepTimersEqual(left.sleepTimer, right.sleepTimer)) return false;
  if (
    left.queuePersistence !== right.queuePersistence
    && (
      left.queuePersistence.contextShuffleEnabled !== right.queuePersistence.contextShuffleEnabled
      || !sameStrings(
        left.queuePersistence.contextShuffleRestoreOrder,
        right.queuePersistence.contextShuffleRestoreOrder,
      )
    )
  ) {
    return false;
  }
  if (left.queue === right.queue) return true;
  if (left.queue.length !== right.queue.length) return false;
  for (let index = 0; index < left.queue.length; index += 1) {
    const leftItem = left.queue[index];
    const rightItem = right.queue[index];
    if (leftItem === rightItem) continue;
    if (!jsonValuesEqual(leftItem, rightItem)) return false;
  }
  return true;
}

function secondsToMilliseconds(value: number, label: string): number {
  const seconds = requireFinitePosition(value, label);
  const milliseconds = Math.round(seconds * 1_000);
  if (!Number.isSafeInteger(milliseconds)) throw new RangeError(`${label} is too large`);
  return milliseconds;
}

function millisecondsToSeconds(value: number): number {
  return value / 1_000;
}

function hasIsoControl(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
  });
}

function decodeNativeQueuePersistence(
  value: unknown,
  queueLength: number,
): Readonly<QueuePersistenceState> {
  if (!isRecord(value)) throw new TypeError('Native queue persistence is invalid');
  requireExactKeys(
    value,
    ['contextShuffleEnabled', 'contextShuffleRestoreOrder'],
    'Native queue persistence',
  );
  if (typeof value.contextShuffleEnabled !== 'boolean') {
    throw new TypeError('Native queue persistence is invalid');
  }
  if (
    !Array.isArray(value.contextShuffleRestoreOrder)
    || value.contextShuffleRestoreOrder.length > MAX_NATIVE_QUEUE_ITEMS
    || value.contextShuffleRestoreOrder.length > queueLength
  ) {
    throw new TypeError('Native queue persistence restore order is invalid');
  }
  const seen = new Set<string>();
  const restoreOrder = value.contextShuffleRestoreOrder.map((id) => {
    if (
      typeof id !== 'string'
      || id.trim().length === 0
      || id.length > 512
      || hasIsoControl(id)
      || seen.has(id)
    ) {
      throw new TypeError('Native queue persistence restore order is invalid');
    }
    seen.add(id);
    return id;
  });
  if (!value.contextShuffleEnabled && restoreOrder.length > 0) {
    throw new TypeError('Native queue persistence restore order is invalid');
  }
  return deepFreeze({
    contextShuffleEnabled: value.contextShuffleEnabled,
    contextShuffleRestoreOrder: restoreOrder,
  });
}

function decodeNativeSleepTimer(value: unknown, queueLength: number): SleepTimerState {
  if (value === null) return null;
  if (!isRecord(value) || typeof value.type !== 'string') {
    throw new TypeError('Native sleep timer is invalid');
  }
  if (value.type === 'time') {
    requireExactKeys(value, ['type', 'remainingMs', 'fadeOutMs'], 'Native sleep timer');
    const remainingMs = exactSafeInteger(value.remainingMs, 'Native sleep remainingMs');
    const fadeOutMs = exactSafeInteger(value.fadeOutMs, 'Native sleep fadeOutMs');
    if (fadeOutMs > 86_400_000) throw new TypeError('Native sleep timer is invalid');
    return deepFreeze({
      type: 'time',
      remainingSeconds: millisecondsToSeconds(remainingMs),
      fadeOutSeconds: millisecondsToSeconds(fadeOutMs),
    });
  }
  if (value.type === 'mediaItem') {
    requireExactKeys(value, ['type', 'index'], 'Native sleep timer');
    const index = exactSafeInteger(value.index, 'Native sleep item index');
    requireQueueIndex(index, queueLength, 'Native sleep item');
    return deepFreeze({ type: 'mediaItem', index });
  }
  throw new TypeError('Native sleep timer is invalid');
}

function unavailableSourceUrl(mediaId: string): string {
  return `file:///__loggerythm_source_unavailable__/${encodeURIComponent(mediaId)}`;
}

function requireAbsentFromQueue(
  added: readonly Readonly<QueueMediaItem>[],
  queue: readonly Readonly<QueueMediaItem>[],
): void {
  const queued = new Set(queue.map((item) => item.mediaId));
  for (const { mediaId } of added) {
    if (queued.has(mediaId)) throw new Error(`mediaItems contains duplicate mediaId ${mediaId}`);
  }
}

function isUnavailableSourcePlaceholder(item: QueueMediaItem): boolean {
  const uri = typeof item.url === 'string'
    ? item.url
    : typeof item.url === 'object' && item.url !== null && typeof item.url.uri === 'string'
      ? item.url.uri
      : null;
  return uri === unavailableSourceUrl(item.mediaId);
}

function requireSafeCookie(headers: Readonly<Record<string, string>>): string {
  const names = Object.keys(headers);
  const cookie = headers.Cookie;
  if (
    names.length !== 1
    || names[0] !== 'Cookie'
    || typeof cookie !== 'string'
    || cookie.length < 1
    || cookie.length > 4_096
    || /[\r\n]/.test(cookie)
  ) {
    throw new TypeError('Playback headers may contain only one safe Cookie value');
  }
  return cookie;
}

function withCookie(item: QueueMediaItem, cookie: string): QueueMediaItem {
  const source = item.url;
  return typeof source === 'object' && source !== null && source.headers !== undefined
    ? { ...item, url: { ...source, headers: { Cookie: cookie } } }
    : item;
}

function sourceUrl(item: MediaItem): { url: string; headers?: { Cookie: string } } {
  const source = item.url;
  if (typeof source === 'number') throw new TypeError('Playback assets are not native queue URLs');
  if (typeof source === 'string') return { url: source };
  if (typeof source.uri !== 'string') throw new TypeError('Playback asset URI is not supported');
  if (source.headers === undefined) return { url: source.uri };
  const cookie = requireSafeCookie(source.headers);
  if (source.uri.startsWith('file:')) {
    throw new TypeError('Local file playback must not carry Cookie headers');
  }
  return { url: source.uri, headers: { Cookie: cookie } };
}

function artworkUrl(item: MediaItem): string | undefined {
  const artwork = item.artworkUrl;
  if (typeof artwork === 'string') return artwork;
  if (typeof artwork === 'object' && artwork !== null && typeof artwork.uri === 'string') {
    return artwork.uri;
  }
  return undefined;
}

export function mapMediaItemToNativeQueueItem(item: MediaItem): NativeQueueWireItem {
  return wireItemOf(item as QueueMediaItem, sanitizeMediaItemForPublic(item));
}

/** `publicItem` is the validated public view of `item`; only its URL and cookie come from `item`. */
function wireItemOf(
  item: Readonly<QueueMediaItem>,
  publicItem: Readonly<QueueMediaItem>,
): NativeQueueWireItem {
  const source = sourceUrl(item);
  const artwork = artworkUrl(item);
  return {
    id: item.mediaId,
    url: source.url,
    ...(item.title === undefined ? {} : { title: item.title }),
    ...(item.artist === undefined ? {} : { artist: item.artist }),
    ...(item.albumTitle === undefined ? {} : { album: item.albumTitle }),
    ...(artwork === undefined ? {} : { artworkUrl: artwork }),
    ...(item.duration === undefined
      ? {}
      : { durationMs: secondsToMilliseconds(item.duration, 'media duration') }),
    ...(source.headers === undefined ? {} : { headers: source.headers }),
    ...(publicItem.extras === undefined ? {} : { extras: publicItem.extras }),
  };
}

/**
 * Exact in-process native browse schema. Playable leaves carry the same sanitized
 * private extras as queue items so a car selection keeps its Track; native code
 * keeps them out of Media3 browse results and external controllers.
 */
export function mapBrowseTreeToNative(
  categories: readonly BrowseCategory[],
): NativeBrowseTreeV1 {
  validateBrowseTree(categories);
  if (categories.some((category) => category.mediaId === 'loggerythm:root')) {
    throw new Error('Browse tree collides with the synthetic root ID');
  }
  let nodeCount = 1;
  const mapItem = (item: BrowseItem, depth: number): NativeBrowseNodeV1 => {
    if (item.mediaId === 'loggerythm:root') {
      throw new Error('Browse tree collides with the synthetic root ID');
    }
    if (depth > 8) throw new RangeError('Browse tree exceeds native depth 8');
    nodeCount += 1;
    if (nodeCount > 5_000) throw new RangeError('Browse tree exceeds 5000 nodes');
    if ((item.children?.length ?? 0) > 1_000) {
      throw new RangeError('Browse node exceeds 1000 children');
    }
    if (item.url !== undefined && (item.children?.length ?? 0) > 0) {
      throw new Error(`Playable browse item ${item.mediaId} cannot have children`);
    }
    const artwork = artworkUrl({
      mediaId: item.mediaId,
      url: item.url ?? 'https://redacted.invalid/container',
      artworkUrl: item.artworkUrl,
    });
    if (item.url !== undefined) {
      const source = sourceUrl({ mediaId: item.mediaId, url: item.url });
      const privateExtras = item.extras === undefined
        ? undefined
        : publicViewOfValidated({
          mediaId: item.mediaId,
          url: item.url,
          extras: item.extras,
        }).extras;
      return {
        id: item.mediaId,
        title: item.title,
        ...(item.artist === undefined ? {} : { artist: item.artist }),
        ...(item.albumTitle === undefined ? {} : { album: item.albumTitle }),
        ...(artwork === undefined ? {} : { artworkUrl: artwork }),
        ...(item.duration === undefined
          ? {}
          : { durationMs: secondsToMilliseconds(item.duration, 'browse duration') }),
        playable: true,
        url: source.url,
        ...(source.headers === undefined ? {} : { headers: source.headers }),
        ...(item.mediaType === undefined ? {} : { mediaType: item.mediaType }),
        ...(item.groupTitle === undefined ? {} : { groupTitle: item.groupTitle }),
        ...(privateExtras === undefined ? {} : { extras: privateExtras }),
      };
    }
    const browsableStyle = item.contentStyleBrowsable ?? item.contentStyle;
    return {
      id: item.mediaId,
      title: item.title,
      ...(item.artist === undefined ? {} : { subtitle: item.artist }),
      ...(artwork === undefined ? {} : { artworkUrl: artwork }),
      playable: false,
      ...(browsableStyle === undefined ? {} : { contentStyleBrowsable: browsableStyle }),
      ...(item.contentStylePlayable === undefined
        ? {}
        : { contentStylePlayable: item.contentStylePlayable }),
      ...(item.mediaType === undefined ? {} : { mediaType: item.mediaType }),
      ...(item.groupTitle === undefined ? {} : { groupTitle: item.groupTitle }),
      children: item.children?.map((child) => mapItem(child, depth + 1)) ?? [],
    };
  };
  if (categories.length > 1_000) throw new RangeError('Browse root exceeds 1000 children');
  return {
    root: {
      id: 'loggerythm:root',
      title: 'LoggeRythm',
      playable: false,
      children: categories.map((category) => {
        nodeCount += 1;
        if (nodeCount > 5_000) throw new RangeError('Browse tree exceeds 5000 nodes');
        if (category.items.length > 1_000) {
          throw new RangeError('Browse category exceeds 1000 children');
        }
        const browsableStyle = category.contentStyleBrowsable ?? category.contentStyle;
        return {
          id: category.mediaId,
          title: category.title,
          playable: false,
          ...(browsableStyle === undefined ? {} : { contentStyleBrowsable: browsableStyle }),
          ...(category.contentStylePlayable === undefined
            ? {}
            : { contentStylePlayable: category.contentStylePlayable }),
          ...(category.mediaType === undefined ? {} : { mediaType: category.mediaType }),
          ...(category.groupTitle === undefined ? {} : { groupTitle: category.groupTitle }),
          children: category.items.map((item) => mapItem(item, 2)),
        };
      }),
    },
  };
}

function safeJson(value: unknown): string {
  return JSON.stringify(value);
}

function requireNativeRemoteControlConfig(
  value: RemoteControlConfig,
): Readonly<{ capabilities: readonly PlayerCommand[]; handling: 'native' }> {
  if (!isRecord(value)) throw new TypeError('Remote control configuration is invalid');
  const keys = Object.keys(value);
  if (keys.some((key) => key !== 'capabilities' && key !== 'handling')) {
    throw new TypeError('Remote control configuration contains unsupported fields');
  }
  if (value.handling !== undefined && value.handling !== 'native') {
    throw new TypeError('Remote command handling must be native');
  }
  if (!Array.isArray(value.capabilities)) {
    throw new TypeError('Remote capabilities must be an array');
  }
  const supported = new Set<string>(Object.values(PlayerCommand));
  const seen = new Set<PlayerCommand>();
  const capabilities = value.capabilities.map((capability) => {
    if (typeof capability !== 'string' || !supported.has(capability)) {
      throw new TypeError('Remote capability is invalid');
    }
    const exact = capability as PlayerCommand;
    if (seen.has(exact)) throw new TypeError('Remote capabilities must be unique');
    seen.add(exact);
    return exact;
  });
  return deepFreeze({ capabilities, handling: 'native' as const });
}

export class NativeBackedPlayerPort implements PlayerPort {
  private authoritative: Readonly<PlayerSnapshot> = createInitialPlayerSnapshot();
  private visible: Readonly<PlayerSnapshot> = this.authoritative;
  private readonly snapshotListeners = new Set<() => void>();
  private readonly eventListeners = new Map<Event, Set<(payload: unknown) => void>>();
  private readonly sourceVault = new Map<string, QueueMediaItem>();
  private readonly browseSourceVault = new Map<string, QueueMediaItem>();
  private readonly unavailableSourceIds = new Set<string>();
  private readonly pending: PendingCommand[] = [];
  private readonly nativeSubscriptions: NativeEventSubscription[] = [];
  private backgroundFactory: (() => BackgroundEventHandler) | null = null;
  private tail: Promise<void> = Promise.resolve();
  private sequence = 0;
  private readonly failures: PlayerNativeCommandError[] = [];
  private sessionBinding: Readonly<PlayerSessionBinding> | null = null;
  private disposed = false;
  // Only an acknowledged setup + remote policy may be restored after a service restart.
  private recoverySession: { binding: Readonly<PlayerSessionBinding>; commandsJson: string } | null = null;
  private cleanupGeneration = 0;
  /**
   * `snapshotRevision` of the native snapshot decoded last. Every decode is adopted as the
   * authoritative state in the same turn, so this is the revision `authoritative` came from.
   */
  private nativeRevision: number | null = null;
  private snapshotResyncInFlight = false;
  private readonly now: () => number;

  constructor(private readonly dependencies: NativePlayerPortDependencies) {
    this.now = dependencies.now ?? Date.now;
    this.nativeSubscriptions.push(
      dependencies.emitter.addListener(NATIVE_SNAPSHOT_EVENT, (payload) => {
        this.handleNativeSnapshot(payload);
      }),
      dependencies.emitter.addListener(NATIVE_PLAYER_EVENT, (payload) => {
        this.handleNativeEvent(payload);
      }),
      dependencies.emitter.addListener(NATIVE_PROGRESS_EVENT, (payload) => {
        this.handleNativeProgress(payload);
      }),
    );

    const constants = dependencies.nativeModule.getConstants?.();
    const initial = constants?.LoggeRythmPlayerSnapshot
      ?? dependencies.nativeModule.LoggeRythmPlayerSnapshot;
    if (initial !== undefined && initial !== NATIVE_SNAPSHOT_EVENT) {
      this.handleNativeSnapshot(initial);
    }
  }

  setupPlayer(options: PlayerConfig): Promise<void> {
    const binding = requirePlayerSessionBinding(
      isRecord(options) ? options.sessionBinding : undefined,
    );
    if (this.sessionBinding !== null && !sameSessionBinding(this.sessionBinding, binding)) {
      throw new PlayerNativeCommandError('setupPlayer', 'reconciliation-conflict');
    }
    // Reserve the identity before the awaitable is queued. Concurrent setup calls
    // can share this exact binding, while a different account fails closed even if
    // the first native connection has not settled yet. Only atomic cleanup releases it.
    this.sessionBinding = binding;
    return this.scheduleAwaitable(
      'setupPlayer',
      () => this.dependencies.nativeModule.setup(safeJson(binding)),
      (result) => {
        const reconciled = this.snapshotFromResult(result, this.authoritative);
        this.authoritative = nextSnapshot(reconciled ?? this.authoritative, { isSetup: true });
        this.recomputeVisible();
      },
    );
  }

  registerBackgroundEventHandler(factory: () => BackgroundEventHandler): void {
    this.assertUsable();
    this.backgroundFactory = factory;
  }

  addEventListener<T extends Event>(
    event: T,
    listener: (payload: EventPayloadByEvent[T]) => void,
  ): PlayerSubscription {
    this.assertUsable();
    const listeners = this.eventListeners.get(event) ?? new Set<(payload: unknown) => void>();
    listeners.add(listener as (payload: unknown) => void);
    this.eventListeners.set(event, listeners);
    return {
      remove: () => {
        listeners.delete(listener as (payload: unknown) => void);
      },
    };
  }

  subscribe(listener: () => void): () => void {
    this.assertUsable();
    this.snapshotListeners.add(listener);
    return () => this.snapshotListeners.delete(listener);
  }

  getSnapshot(): Readonly<PlayerSnapshot> {
    return this.visible;
  }

  play(): void {
    this.enqueue('play', (snapshot) => nextSnapshot(snapshot, {
      isPlaying: snapshot.queue.length > 0,
      playbackState: snapshot.queue.length > 0 ? PlaybackState.Ready : snapshot.playbackState,
    }), {}, queueIds(this.visible));
  }

  pause(): void {
    this.enqueue('pause', (snapshot) => nextSnapshot(snapshot, { isPlaying: false }), {});
  }

  stop(): void {
    this.enqueue('stop', (snapshot) => nextSnapshot(snapshot, {
      isPlaying: false,
      playbackState: snapshot.queue.length === 0 ? PlaybackState.Idle : PlaybackState.Ready,
      progress: { ...snapshot.progress, position: 0 },
    }), {});
  }

  seekTo(position: number): void {
    const exact = requireFinitePosition(position);
    this.enqueue('seekTo', (snapshot) => nextSnapshot(snapshot, {
      progress: { ...snapshot.progress, position: exact },
    }), { positionMs: secondsToMilliseconds(exact, 'seek position') });
  }

  skipToNext(): void {
    const before = this.visible;
    const current = before.activeIndex;
    const nextIndex = current === null
      ? null
      : current + 1 < before.queue.length
        ? current + 1
        : before.repeatMode === RepeatMode.All && before.queue.length > 0
          ? 0
          : current;
    this.enqueue('skipToNext', (snapshot) => nextSnapshot(snapshot, {
      activeIndex: nextIndex,
      isPlaying: nextIndex === current && current === before.queue.length - 1
        && before.repeatMode !== RepeatMode.All
        ? false
        : snapshot.isPlaying,
      playbackState: nextIndex === current && current === before.queue.length - 1
        && before.repeatMode !== RepeatMode.All
        ? PlaybackState.Ended
        : snapshot.playbackState,
      progress: { position: 0, duration: 0, buffered: 0, cached: 0 },
    }), {});
  }

  skipToPrevious(): void {
    const before = this.visible;
    const current = before.activeIndex;
    const previousIndex = current === null
      ? null
      : current > 0
        ? current - 1
        : before.repeatMode === RepeatMode.All && before.queue.length > 0
          ? before.queue.length - 1
          : 0;
    this.enqueue('skipToPrevious', (snapshot) => nextSnapshot(snapshot, {
      activeIndex: previousIndex,
      progress: { position: 0, duration: 0, buffered: 0, cached: 0 },
    }), {});
  }

  skipToIndex(index: number): void {
    requireQueueIndex(index, this.visible.queue.length, 'Skip');
    const expected = queueIds(this.visible);
    this.enqueue(
      'skipToIndex',
      (snapshot) => {
        requireQueueIndex(index, snapshot.queue.length, 'Skip');
        return nextSnapshot(snapshot, {
          activeIndex: index,
          playbackState: snapshot.playbackState === PlaybackState.Idle && snapshot.queue.length > 0
            ? PlaybackState.Ready
            : snapshot.playbackState,
          progress: { position: 0, duration: 0, buffered: 0, cached: 0 },
        });
      },
      { index },
      expected,
    );
  }

  setMediaItem(mediaItem: MediaItem): void {
    this.setMediaItems([mediaItem], 0, 'setMediaItem');
  }

  setMediaItems(
    mediaItems: readonly MediaItem[],
    startIndex = 0,
    logicalName: 'setMediaItems' | 'setMediaItem' = 'setMediaItems',
  ): void {
    if (mediaItems.length === 0) {
      if (startIndex !== 0) throw new RangeError('Empty queue startIndex must be 0');
      this.clear();
      return;
    }
    this.enqueueQueue(logicalName, mediaItems, startIndex, 0, false);
  }

  async startQueue(mediaItems: readonly MediaItem[], startIndex: number, position = 0): Promise<void> {
    // A separate play command could resume the previous song if native rejects
    // the new timeline. replaceQueue validates the whole request before playing.
    if (mediaItems.length > MAX_NATIVE_QUEUE_ITEMS) {
      throw new RangeError(
        `Queue start exceeds the native limit of ${MAX_NATIVE_QUEUE_ITEMS} items (${mediaItems.length})`,
      );
    }
    return new Promise<void>((resolve, reject) => {
      this.enqueueQueue('replaceQueue', mediaItems, startIndex, position, true, (failure) => {
        if (failure !== undefined) reject(failure);
        else resolve();
      });
    });
  }

  addMediaItem(mediaItem: MediaItem): void {
    this.addMediaItems([mediaItem], 'addMediaItem');
  }

  addMediaItems(
    mediaItems: readonly MediaItem[],
    logicalName: 'addMediaItems' | 'addMediaItem' = 'addMediaItems',
  ): void {
    this.enqueueInsertQueueItems(logicalName, this.visible.queue.length, mediaItems);
  }

  insertMediaItem(index: number, mediaItem: MediaItem): void {
    this.enqueueInsertQueueItems('insertMediaItem', index, [mediaItem]);
  }

  removeMediaItem(index: number): void {
    requireQueueIndex(index, this.visible.queue.length, 'Remove');
    this.removeMediaItems(index, index + 1, 'removeMediaItem');
  }

  removeMediaItems(
    fromIndex: number,
    toIndex: number,
    logicalName: 'removeMediaItems' | 'removeMediaItem' = 'removeMediaItems',
  ): void {
    requireQueueIndex(fromIndex, this.visible.queue.length, 'Remove start');
    if (!Number.isInteger(toIndex) || toIndex <= fromIndex || toIndex > this.visible.queue.length) {
      throw new RangeError('Remove end must be after start and inside the queue');
    }
    const expected = queueIds(this.visible);
    this.enqueue(
      logicalName,
      (snapshot) => {
        requireQueueIndex(fromIndex, snapshot.queue.length, 'Remove start');
        if (toIndex <= fromIndex || toIndex > snapshot.queue.length) {
          throw new RangeError('Remove end must be after start and inside the queue');
        }
        const oldActiveId = snapshot.activeIndex === null
          ? null
          : snapshot.queue[snapshot.activeIndex].mediaId;
        const nextQueue = snapshot.queue.filter(
          (_item, index) => index < fromIndex || index >= toIndex,
        );
        if (nextQueue.length === 0) {
          return nextSnapshot(snapshot, {
            queue: [],
            activeIndex: null,
            isPlaying: false,
            playbackState: PlaybackState.Idle,
            progress: { position: 0, duration: 0, buffered: 0, cached: 0 },
          });
        }
        const retainedActiveIndex = oldActiveId === null
          ? 0
          : nextQueue.findIndex((item) => item.mediaId === oldActiveId);
        if (retainedActiveIndex >= 0) {
          return nextSnapshot(snapshot, {
            queue: nextQueue,
            activeIndex: retainedActiveIndex,
          });
        }
        const nextActiveIndex =
          snapshot.repeatMode === RepeatMode.All && fromIndex >= nextQueue.length
            ? 0
            : Math.min(fromIndex, nextQueue.length - 1);
        return nextSnapshot(snapshot, {
          queue: nextQueue,
          activeIndex: nextActiveIndex,
          progress: { position: 0, duration: 0, buffered: 0, cached: 0 },
        });
      },
      { fromIndex, toIndex },
      expected,
    );
  }

  replaceMediaItem(index: number, mediaItem: MediaItem): void {
    validateMediaItem(mediaItem);
    requireQueueIndex(index, this.visible.queue.length, 'Replace');
    requireAbsentFromQueue(
      [mediaItem],
      this.visible.queue.filter((_item, position) => position !== index),
    );
    if (isUnavailableSourcePlaceholder(mediaItem)) {
      this.enqueueSourceUnavailable('replaceMediaItem');
      return;
    }
    const safeItem = publicViewOfValidated(mediaItem);
    const source = copyValidatedItem(mediaItem);
    const expected = queueIds(this.visible);
    const updates = new Map<string, QueueMediaItem>([[source.mediaId, source]]);
    this.enqueue(
      'replaceMediaItem',
      (snapshot) => {
        requireQueueIndex(index, snapshot.queue.length, 'Replace');
        const nextQueue = [...snapshot.queue];
        nextQueue[index] = safeItem;
        const replacesActive = index === snapshot.activeIndex;
        return nextSnapshot(snapshot, {
          queue: nextQueue,
          ...(replacesActive
            ? {
                playbackState: PlaybackState.Ready,
                progress: { position: 0, duration: 0, buffered: 0, cached: 0 },
              }
            : {}),
        });
      },
      {
        index,
        item: wireItemOf(source, safeItem),
      },
      expected,
      updates,
    );
  }

  moveMediaItem(fromIndex: number, toIndex: number): void {
    requireQueueIndex(fromIndex, this.visible.queue.length, 'Move source');
    requireQueueIndex(toIndex, this.visible.queue.length, 'Move target');
    if (fromIndex === toIndex) return;
    const expected = queueIds(this.visible);
    this.enqueue(
      'moveMediaItem',
      (snapshot) => {
        requireQueueIndex(fromIndex, snapshot.queue.length, 'Move source');
        requireQueueIndex(toIndex, snapshot.queue.length, 'Move target');
        const nextQueue = [...snapshot.queue];
        const [moved] = nextQueue.splice(fromIndex, 1);
        nextQueue.splice(toIndex, 0, moved);
        const activeId = snapshot.activeIndex === null
          ? null
          : snapshot.queue[snapshot.activeIndex].mediaId;
        const nextActiveIndex = activeId === null
          ? 0
          : nextQueue.findIndex((item) => item.mediaId === activeId);
        return nextSnapshot(snapshot, {
          queue: nextQueue,
          activeIndex: nextActiveIndex,
        });
      },
      { fromIndex, toIndex },
      expected,
    );
  }

  async reorderUpcomingItems(upcomingMediaIds: readonly string[]): Promise<void> {
    const { queue, activeIndex } = this.visible;
    if (activeIndex === null) throw new Error('Reordering upcoming items needs an active item');
    const activeId = queue[activeIndex].mediaId;
    const expectedUpcomingIds = queue.slice(activeIndex + 1).map((item) => item.mediaId);
    const expected = new Set(expectedUpcomingIds);
    const order = [...upcomingMediaIds];
    if (
      order.length !== expectedUpcomingIds.length
      || new Set(order).size !== order.length
      || order.some((id) => !expected.has(id))
    ) {
      throw new Error('Reordering must name every upcoming queue item exactly once');
    }
    return new Promise<void>((resolve, reject) => {
      this.enqueue(
        'reorderUpcomingItems',
        (snapshot) => {
          if (
            snapshot.activeIndex === null
            || snapshot.queue[snapshot.activeIndex].mediaId !== activeId
          ) {
            throw new Error('The active item changed before the queue was reordered');
          }
          const byId = new Map(snapshot.queue.map((item) => [item.mediaId, item] as const));
          return nextSnapshot(snapshot, {
            queue: [
              ...snapshot.queue.slice(0, snapshot.activeIndex + 1),
              ...order.map((id) => {
                const item = byId.get(id);
                if (item === undefined) throw new Error(`Reordered item ${id} left the queue`);
                return item;
              }),
            ],
          });
        },
        { activeId, expectedUpcomingIds, upcomingIds: order },
        queueIds(this.visible),
        undefined,
        (failure) => {
          if (failure !== undefined) reject(failure);
          else resolve();
        },
      );
    });
  }

  replaceQueue(
    mediaItems: readonly MediaItem[],
    activeIndex: number,
    position: number,
    resume: boolean,
  ): void {
    if (mediaItems.length === 0) throw new RangeError('replaceQueue needs items; use clear for an empty queue');
    requireQueueIndex(activeIndex, mediaItems.length, 'Queue replace');
    if (!Number.isFinite(position) || position < 0) {
      throw new RangeError(`Queue replace position must be finite and non-negative, got ${position}`);
    }
    this.enqueueQueue('replaceQueue', mediaItems, activeIndex, position, resume);
  }

  clear(): void {
    this.enqueue('clear', (snapshot) => nextSnapshot(snapshot, {
      queue: [],
      activeIndex: null,
      isPlaying: false,
      playbackState: PlaybackState.Idle,
      progress: { position: 0, duration: 0, buffered: 0, cached: 0 },
    }), {}, queueIds(this.visible));
  }

  getPlaybackState(): PlaybackState {
    return this.visible.playbackState;
  }

  isPlaying(): boolean {
    return this.visible.isPlaying;
  }

  getProgress(): Progress {
    return { ...this.visible.progress };
  }

  getActiveMediaItem(): MediaItem | null {
    return this.visible.activeIndex === null
      ? null
      : this.visible.queue[this.visible.activeIndex] as MediaItem;
  }

  getActiveMediaItemIndex(): number | null {
    return this.visible.activeIndex;
  }

  getQueue(): MediaItem[] {
    return [...this.visible.queue] as MediaItem[];
  }

  getQueuePersistenceState(): Readonly<QueuePersistenceState> {
    return this.visible.queuePersistence;
  }

  getRepeatMode(): RepeatMode {
    return this.visible.repeatMode;
  }

  isShuffleEnabled(): boolean {
    return this.visible.shuffleEnabled;
  }

  isAutoRadioEnabled(): boolean {
    return this.visible.autoRadioEnabled;
  }

  getSleepTimer(): SleepTimerState {
    return this.visible.sleepTimer;
  }

  setQueuePersistenceState(state: QueuePersistenceState): void {
    const safe = validateQueuePersistenceState(state);
    this.enqueue('setQueuePersistenceState', (snapshot) => nextSnapshot(snapshot, {
      queuePersistence: safe,
    }), {
      contextShuffleEnabled: safe.contextShuffleEnabled,
      contextShuffleRestoreOrder: safe.contextShuffleRestoreOrder,
    });
  }

  setCommands(commands: RemoteControlConfig): Promise<void> {
    const safe = requireNativeRemoteControlConfig(commands);
    const translation = NATIVE_COMMAND_TRANSLATION.setCommands;
    const generation = this.cleanupGeneration;
    const commandsJson = safeJson(safe);
    return this.scheduleAwaitable(
      'setCommands',
      () => this.dependencies.nativeModule.command(translation.nativeName, commandsJson),
      (result) => {
        const fromNative = this.snapshotFromResult(result, this.authoritative);
        if (fromNative !== null) this.authoritative = fromNative;
        if (this.sessionBinding !== null && this.authoritative.isSetup && generation === this.cleanupGeneration) {
          this.recoverySession = { binding: this.sessionBinding, commandsJson };
        }
        this.recomputeVisible();
      },
      false,
    );
  }

  async setNotificationFavoriteState(
    mediaId: string | null,
    liked: boolean | null,
  ): Promise<void> {
    this.assertUsable();
    if ((mediaId === null) !== (liked === null)) {
      throw new TypeError('Notification favorite mediaId and liked state must both be null or set');
    }
    if (mediaId !== null) requireMediaId(mediaId, 'notification favorite mediaId');
    try {
      await this.dependencies.nativeModule.setNotificationFavoriteState(mediaId, liked);
    } catch (error) {
      throw new PlayerNativeCommandError(
        'setNotificationFavoriteState',
        'native-rejected',
        error,
      );
    }
  }

  setRepeatMode(mode: RepeatMode): void {
    if (!Object.values(RepeatMode).includes(mode)) throw new TypeError('Repeat mode is invalid');
    this.enqueue('setRepeatMode', (snapshot) => nextSnapshot(snapshot, { repeatMode: mode }), {
      mode,
    });
  }

  setShuffleEnabled(enabled: boolean): void {
    if (typeof enabled !== 'boolean') throw new TypeError('Shuffle state must be boolean');
    if (enabled) throw new RangeError('Native global shuffle cannot be enabled');
    this.enqueue('setShuffleEnabled', (snapshot) => nextSnapshot(snapshot, {
      shuffleEnabled: false,
    }), { enabled: false });
  }

  setAutoRadioEnabled(enabled: boolean): void {
    if (typeof enabled !== 'boolean') throw new TypeError('Autoplay state must be boolean');
    this.enqueue('setAutoRadioEnabled', (snapshot) => nextSnapshot(snapshot, {
      autoRadioEnabled: enabled,
    }), { enabled });
  }

  setBrowseTree(categories: readonly BrowseCategory[], catalog?: BrowseCatalogSession, invalidate?: string): Promise<void> {
    const nativeTree = mapBrowseTreeToNative(categories);
    this.rememberBrowseSources(categories);
    return this.scheduleAwaitable(
      'setBrowseTree',
      () => this.dependencies.nativeModule.setBrowseTree(safeJson(catalog ? { ...nativeTree, catalog, invalidate } : nativeTree)),
      () => undefined,
      false,
    );
  }

  async rotateSessionCookie(session: BrowseCatalogSession): Promise<void> {
    const binding = requirePlayerSessionBinding({
      accountScope: session.accountScope,
      origin: session.origin,
    });
    if (this.sessionBinding === null || !sameSessionBinding(this.sessionBinding, binding)) {
      throw new PlayerNativeCommandError('rotateSessionCookie', 'reconciliation-conflict');
    }
    const cookie = requireSafeCookie(session.headers);
    // Sources are sent again from here (undo, reorder, restored removals): renew them first, so a
    // command queued behind the native call never brings the old cookie back.
    const renew = (sources: ReadonlyMap<string, QueueMediaItem>): Map<string, QueueMediaItem> =>
      new Map([...sources].map(([id, item]) => [id, withCookie(item, cookie)]));
    renew(this.sourceVault).forEach((item, id) => this.sourceVault.set(id, item));
    renew(this.browseSourceVault).forEach((item, id) => this.browseSourceVault.set(id, item));
    this.pending.forEach((entry) => { entry.sourceUpdates = renew(entry.sourceUpdates); });
    await this.scheduleAwaitable(
      'rotateSessionCookie',
      () => this.dependencies.nativeModule.rotateSessionCookie(
        safeJson({ ...binding, headers: { Cookie: cookie } }),
      ),
      () => undefined,
      false,
    );
  }

  sleepAfterTime(seconds: number, options?: { fadeOutSeconds?: number }): void {
    const exact = requireFinitePosition(seconds, 'Sleep timer seconds');
    if (exact <= 0) throw new RangeError('Sleep timer seconds must be positive');
    const fadeOutSeconds = options?.fadeOutSeconds ?? 0;
    requireFinitePosition(fadeOutSeconds, 'Sleep timer fade');
    if (fadeOutSeconds > exact) throw new RangeError('Sleep timer fade exceeds timer');
    this.enqueue('sleepAfterTime', (snapshot) => nextSnapshot(snapshot, {
      sleepTimer: { type: 'time', remainingSeconds: exact, fadeOutSeconds },
    }), { seconds: exact, fadeOutSeconds });
  }

  sleepAfterMediaItemAtIndex(index = this.visible.activeIndex ?? 0): void {
    requireQueueIndex(index, this.visible.queue.length, 'Sleep timer');
    this.enqueue('sleepAfterMediaItemAtIndex', (snapshot) => nextSnapshot(snapshot, {
      sleepTimer: { type: 'mediaItem', index },
    }), { index });
  }

  cancelSleepTimer(): void {
    this.enqueue('cancelSleepTimer', (snapshot) => nextSnapshot(snapshot, {
      sleepTimer: null,
    }), {});
  }

  clearPersistedQueue(): Promise<void> {
    // Invalidate immediately, before this cleanup gets its turn on the serial command tail.
    this.cleanupGeneration += 1;
    this.recoverySession = null;
    return this.scheduleAwaitable(
      'clearPersistedQueue',
      () => this.dependencies.nativeModule.clearPersistedState(),
      (result) => {
        this.sourceVault.clear();
        this.browseSourceVault.clear();
        this.unavailableSourceIds.clear();
        const fromNative = this.snapshotFromResult(result, this.authoritative);
        const cleaned = fromNative ?? nextSnapshot(this.authoritative, {
          queue: [],
          activeIndex: null,
          playbackState: PlaybackState.Idle,
          isPlaying: false,
          progress: { position: 0, duration: 0, buffered: 0, cached: 0 },
          sleepTimer: null,
          queuePersistence: {
            contextShuffleEnabled: false,
            contextShuffleRestoreOrder: [],
          },
        });
        if (cleaned.queue.length !== 0 || cleaned.activeIndex !== null || cleaned.isPlaying) {
          throw new TypeError('Native player cleanup result is invalid');
        }
        this.authoritative = nextSnapshot(cleaned, { isSetup: false });
        this.sessionBinding = null;
        this.recomputeVisible();
      },
    );
  }

  clearCache(): Promise<void> {
    return this.scheduleAwaitable(
      'clearCache',
      () => this.dependencies.nativeModule.clearCache(),
      () => undefined,
    );
  }

  async flush(): Promise<void> {
    const barrier = this.tail;
    await barrier;
    const failure = this.failures.shift();
    if (failure !== undefined) throw failure;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.nativeSubscriptions.splice(0).forEach((subscription) => subscription.remove());
    this.snapshotListeners.clear();
    this.eventListeners.clear();
    this.sourceVault.clear();
    this.browseSourceVault.clear();
    this.unavailableSourceIds.clear();
    this.backgroundFactory = null;
  }

  private assertUsable(): void {
    if (this.disposed) throw new Error('PlayerPort has been disposed');
  }

  private sourceById(mediaId: string): QueueMediaItem | null {
    for (let index = this.pending.length - 1; index >= 0; index -= 1) {
      const pendingSource = this.pending[index].sourceUpdates.get(mediaId);
      if (pendingSource !== undefined) return pendingSource;
    }
    return this.sourceVault.get(mediaId)
      ?? this.browseSourceVault.get(mediaId)
      ?? null;
  }

  /** `categories` has passed `validateBrowseTree`. */
  private rememberBrowseSources(categories: readonly BrowseCategory[]): void {
    this.browseSourceVault.clear();
    const visit = (item: BrowseItem): void => {
      if (item.url !== undefined) {
        this.browseSourceVault.set(item.mediaId, copyValidatedItem({
          mediaId: item.mediaId,
          url: item.url,
          title: item.title,
          artist: item.artist,
          albumTitle: item.albumTitle,
          artworkUrl: item.artworkUrl,
          duration: item.duration,
          isLive: item.isLive,
          mimeType: item.mimeType,
          extras: item.extras,
        }));
      }
      item.children?.forEach(visit);
    };
    categories.forEach((category) => category.items.forEach(visit));
  }

  private enqueueInsertQueueItems(
    logicalName: 'addMediaItem' | 'addMediaItems' | 'insertMediaItem',
    index: number,
    mediaItems: readonly MediaItem[],
  ): void {
    validateMediaItems(mediaItems);
    if (mediaItems.length === 0) return;
    requireQueueIndex(index, this.visible.queue.length, 'Insert', true);
    // What is already queued was validated when it came in.
    requireAbsentFromQueue(mediaItems, this.visible.queue);
    if (mediaItems.some(isUnavailableSourcePlaceholder)) {
      this.enqueueSourceUnavailable(logicalName);
      return;
    }
    const safeAdded = mediaItems.map(publicViewOfValidated);
    const rawAdded = mediaItems.map(copyValidatedItem);
    const expected = queueIds(this.visible);
    const updates = new Map(rawAdded.map((item) => [item.mediaId, item] as const));
    this.enqueue(
      logicalName,
      (snapshot) => {
        requireQueueIndex(index, snapshot.queue.length, 'Insert', true);
        const nextQueue = [...snapshot.queue];
        nextQueue.splice(index, 0, ...safeAdded);
        const wasEmpty = snapshot.queue.length === 0;
        const nextActiveIndex = snapshot.activeIndex === null
          ? 0
          : index <= snapshot.activeIndex
            ? snapshot.activeIndex + safeAdded.length
            : snapshot.activeIndex;
        return nextSnapshot(snapshot, {
          queue: nextQueue,
          activeIndex: nextActiveIndex,
          ...(wasEmpty
            ? {
                playbackState: PlaybackState.Ready,
                progress: { position: 0, duration: 0, buffered: 0, cached: 0 },
              }
            : {}),
        });
      },
      {
        index,
        items: rawAdded.map((item, position) => wireItemOf(item, safeAdded[position])),
      },
      expected,
      updates,
    );
  }

  private enqueueQueue(
    logicalName: 'setMediaItems' | 'setMediaItem' | 'replaceQueue',
    targetItems: readonly MediaItem[],
    activeIndex: number,
    startPosition: number,
    resume: boolean,
    complete?: PendingCommand['complete'],
  ): void {
    validateMediaItems(targetItems);
    if (targetItems.length === 0) throw new Error('Use clear for an empty native queue');
    requireQueueIndex(activeIndex, targetItems.length, 'Queue start');
    const expected = queueIds(this.visible);
    // Items handed back from our own public queue carry no headers: their source is the vault's.
    const visibleQueueRefs = new Set<Readonly<QueueMediaItem>>(this.visible.queue);
    const updates = new Map<string, QueueMediaItem>();
    const safeItems: Readonly<QueueMediaItem>[] = [];
    const wireItems: NativeQueueWireItem[] = [];
    for (const item of targetItems) {
      const isPublicRef = visibleQueueRefs.has(item);
      const isUpdate = !isPublicRef && !isUnavailableSourcePlaceholder(item);
      const source = isUpdate ? copyValidatedItem(item) : this.sourceById(item.mediaId);
      if (source === null) {
        this.enqueueSourceUnavailable(logicalName, complete);
        return;
      }
      if (isUpdate) updates.set(item.mediaId, source);
      const safeItem = isPublicRef ? item : publicViewOfValidated(item);
      safeItems.push(safeItem);
      wireItems.push(wireItemOf(source, isUpdate ? safeItem : publicViewOfValidated(source)));
    }
    const basePayload = {
      items: wireItems,
      startIndex: activeIndex,
      startPositionMs: secondsToMilliseconds(startPosition, 'queue start position'),
    };
    const payload = logicalName === 'replaceQueue'
      ? { ...basePayload, resume }
      : basePayload;
    this.enqueue(
      logicalName,
      (snapshot) => {
        const previousActiveId = snapshot.activeIndex === null
          ? null
          : snapshot.queue[snapshot.activeIndex]?.mediaId ?? null;
        const keepsActive = logicalName === 'replaceQueue'
          && previousActiveId !== null
          && safeItems[activeIndex]?.mediaId === previousActiveId;
        return nextSnapshot(snapshot, {
          queue: safeItems,
          activeIndex,
          isPlaying: resume ? true : snapshot.isPlaying,
          playbackState: keepsActive ? snapshot.playbackState : PlaybackState.Ready,
          progress: keepsActive
            ? snapshot.progress
            : {
                position: startPosition,
                duration: 0,
                buffered: 0,
                cached: 0,
              },
        });
      },
      payload,
      expected,
      updates,
      complete,
    );
  }

  private enqueue(
    logicalName: PlayerPortCommandName,
    reducer: PendingCommand['reducer'],
    payload: Readonly<Record<string, unknown>>,
    expectedQueueIds?: readonly string[],
    sourceUpdates: ReadonlyMap<string, QueueMediaItem> = new Map(),
    complete?: PendingCommand['complete'],
  ): void {
    this.assertUsable();
    const entry: PendingCommand = {
      sequence: ++this.sequence,
      logicalName,
      reducer,
      expectedQueueIds,
      payload,
      conflicted: false,
      sourceUpdates,
      complete,
    };
    const optimistic = reducer(this.visible);
    this.pending.push(entry);
    this.publish(optimistic);
    this.tail = this.tail.then(async () => {
      const translation = NATIVE_COMMAND_TRANSLATION[logicalName];
      let result: unknown;
      try {
        if (entry.conflicted) throw new ReconciliationConflictError();
        const module = this.dependencies.nativeModule;
        const payload = safeJson(entry.payload);
        const session = this.recoverySession;
        try {
          result = await module.command(translation.nativeName, payload);
        } catch (error) {
          // A fresh start is a complete, validated queue. Edits, seeks and toggles depend on
          // the previous timeline and must never be replayed against a restored one.
          if (logicalName !== 'replaceQueue' || entry.complete === undefined || session === null
            || !isRecord(error) || error.code !== 'player-session-not-ready') throw error;
          const requireSameSession = () => {
            if (this.disposed || this.recoverySession !== session || this.sessionBinding !== session.binding) {
              throw error;
            }
          };
          requireSameSession();
          console.warn('[LoggeRythm] Player session lost before queue start. Rebinding once.');
          // Stay on this turn of the tail. Calling setupPlayer() here would wait on ourselves.
          const setup = await module.setup(safeJson(session.binding));
          requireSameSession();
          this.authoritative = this.snapshotFromResult(setup, this.authoritative) ?? this.authoritative;
          const policy = await module.command(NATIVE_COMMAND_TRANSLATION.setCommands.nativeName, session.commandsJson);
          requireSameSession();
          this.authoritative = this.snapshotFromResult(policy, this.authoritative) ?? this.authoritative;
          result = await module.command(translation.nativeName, payload);
        }
      } catch (error) {
        const code: CommandRejectedEvent['code'] = error instanceof ReconciliationConflictError
          ? 'reconciliation-conflict'
          : 'native-rejected';
        this.rejectCommand(entry, code, error);
        return;
      }
      this.settleCommand(entry, result);
    });
  }

  private enqueueSourceUnavailable(
    logicalName: PlayerPortCommandName,
    complete?: PendingCommand['complete'],
  ): void {
    this.assertUsable();
    this.tail = this.tail.then(() => {
      const failure = this.recordFailure(logicalName, 'source-unavailable', complete === undefined);
      complete?.(failure);
    });
  }

  private settleCommand(entry: PendingCommand, result: unknown): void {
    this.removePending(entry);
    entry.sourceUpdates.forEach((item, id) => {
      this.sourceVault.set(id, item);
      this.unavailableSourceIds.delete(id);
    });
    let fromNative: Readonly<PlayerSnapshot> | null;
    try {
      fromNative = this.snapshotFromResult(result, this.authoritative);
    } catch (error) {
      this.dependencies.reportFault({ source: 'command-result', error });
      // Native acknowledged the mutation, so rolling it back locally would be
      // less safe than retaining the validated optimistic state until the next
      // authoritative snapshot event.
      try {
        this.authoritative = entry.reducer(this.authoritative);
      } catch {
        // Keep the last authoritative snapshot; the reconciliation event below
        // makes the mismatch visible without exposing native payload details.
      }
      this.rejectCommand(entry, 'reconciliation-conflict');
      return;
    }
    if (fromNative !== null) {
      this.authoritative = fromNative;
    } else {
      try {
        this.authoritative = entry.reducer(this.authoritative);
      } catch {
        this.rejectCommand(entry, 'reconciliation-conflict');
        return;
      }
    }
    this.recomputeVisible();
    entry.complete?.();
  }

  private rejectCommand(
    entry: PendingCommand,
    code: CommandRejectedEvent['code'],
    rejection?: unknown,
  ): void {
    this.removePending(entry);
    const failure = this.recordFailure(entry.logicalName, code, entry.complete === undefined, rejection);
    this.recomputeVisible();
    entry.complete?.(failure);
  }

  private removePending(entry: PendingCommand): void {
    const index = this.pending.indexOf(entry);
    if (index >= 0) this.pending.splice(index, 1);
  }

  private recomputeVisible(): void {
    let candidate = this.authoritative;
    for (const entry of this.pending) {
      if (
        entry.expectedQueueIds !== undefined
        && !sameStrings(queueIds(candidate), entry.expectedQueueIds)
      ) {
        entry.conflicted = true;
        continue;
      }
      try {
        candidate = entry.reducer(candidate);
      } catch {
        entry.conflicted = true;
      }
    }
    this.publish(candidate);
  }

  private publish(candidate: Readonly<PlayerSnapshot>): void {
    const previous = this.visible;
    const next = deepFreeze({ ...candidate, revision: previous.revision + 1 });
    if (snapshotsSemanticallyEqual(previous, next)) return;
    this.visible = next;
    this.snapshotListeners.forEach((listener) => listener());

    const previousQueue = previous.queue.map((item) => item.mediaId);
    const nextQueue = this.visible.queue.map((item) => item.mediaId);
    // Product shuffle is committed only after native accepts the replacement.
    // Repaint queue controls even if that acknowledgement leaves the IDs intact.
    if (
      !sameStrings(previousQueue, nextQueue)
      || previous.queuePersistence.contextShuffleEnabled !== this.visible.queuePersistence.contextShuffleEnabled
    ) this.dispatch(Event.QueueChanged, undefined);
    // Snapshot publication is presentation state, including optimistic queue state.
    // Product transition side effects run only from a confirmed native transition event.
    const nextItem = this.visible.activeIndex === null
      ? null
      : this.visible.queue[this.visible.activeIndex];
    if (previous.isPlaying !== this.visible.isPlaying) {
      this.dispatch(Event.IsPlayingChanged, { playing: this.visible.isPlaying });
    }
    if (previous.playbackState !== this.visible.playbackState) {
      this.dispatch(Event.PlaybackStateChanged, { state: this.visible.playbackState });
    }
    if (
      nextItem !== null
      && (
        previous.progress.position !== this.visible.progress.position
        || previous.progress.duration !== this.visible.progress.duration
      )
    ) {
      this.dispatch(Event.PlaybackProgressUpdated, {
        mediaId: nextItem.mediaId,
        position: this.visible.progress.position,
        duration: this.visible.progress.duration,
        timestamp: this.now(),
      });
    }
  }

  private dispatch<T extends Event>(event: T, payload: EventPayloadByEvent[T]): void {
    const safePayload = payload === undefined ? undefined : deepFreeze(payload);
    this.eventListeners.get(event)?.forEach((listener) => listener(safePayload));
  }

  private recordFailure(
    operation: PlayerOperationName,
    code: CommandRejectedEvent['code'],
    queueForFlush = true,
    rejection?: unknown,
  ): PlayerNativeCommandError {
    const failure = new PlayerNativeCommandError(operation, code, rejection);
    if (queueForFlush) {
      this.failures.push(failure);
      // Bound the flush queue: without a regular flush() consumer a long
      // session with intermittent rejections would leak Error objects forever.
      if (this.failures.length > 32) this.failures.shift();
    }
    this.dispatch(Event.CommandRejected, {
      command: operation,
      code,
      ...(failure.nativeCode !== null && { nativeCode: failure.nativeCode }),
      message: 'Player command could not be applied',
    });
    return failure;
  }

  private scheduleAwaitable(
    operation: PlayerOperationName,
    task: () => Promise<unknown>,
    onSuccess: (result: unknown) => void,
    queueFailureForFlush = true,
  ): Promise<void> {
    this.assertUsable();
    let resolveResult!: () => void;
    let rejectResult!: (error: PlayerNativeCommandError) => void;
    const resultPromise = new Promise<void>((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });
    this.tail = this.tail.then(async () => {
      try {
        const result = await task();
        try {
          onSuccess(result);
        } catch (error) {
          this.dependencies.reportFault({ source: 'command-result', error });
          throw error;
        }
        resolveResult();
      } catch (error) {
        const failure = this.recordFailure(
          operation,
          'native-rejected',
          queueFailureForFlush,
          error,
        );
        rejectResult(failure);
      }
    });
    return resultPromise;
  }

  private snapshotFromResult(
    result: unknown,
    fallback: Readonly<PlayerSnapshot>,
  ): Readonly<PlayerSnapshot> | null {
    if (result === undefined || result === null) return null;
    const parsed = typeof result === 'string' ? parseJson(result, 'native command result') : result;
    if (!isRecord(parsed)) throw new TypeError('Native command result is invalid');
    const snapshotJson = parsed.snapshotJson;
    if (typeof snapshotJson !== 'string') return null;
    return this.decodeNativeV1(snapshotJson, fallback);
  }

  private decodeNativeV1(
    snapshotJson: string,
    fallback: Readonly<PlayerSnapshot>,
  ): Readonly<PlayerSnapshot> {
    const raw = parseJson(snapshotJson, 'native snapshot');
    if (!isRecord(raw) || raw.schemaVersion !== 1) {
      throw new TypeError('Native snapshot schema is unsupported');
    }
    const snapshotRevision = exactSafeInteger(raw.snapshotRevision, 'snapshotRevision');
    // Command replies and event notifications use separate delivery paths. A late reply
    // must not rewind the playhead or bring back a source that was just replaced.
    if (this.nativeRevision !== null && snapshotRevision < this.nativeRevision) return fallback;
    const states = ['idle', 'buffering', 'ready', 'ended'] as const;
    if (!states.includes(raw.playbackState as typeof states[number])) {
      throw new TypeError('Native playback state is invalid');
    }
    if (typeof raw.playWhenReady !== 'boolean' || typeof raw.isPlaying !== 'boolean') {
      throw new TypeError('Native playback flags are invalid');
    }
    const positionMs = exactInteger(raw.positionMs, 'positionMs') as number;
    const durationMs = exactInteger(raw.durationMs, 'durationMs', true);
    const bufferedMs = exactInteger(raw.bufferedPositionMs, 'bufferedPositionMs') as number;
    if (!Array.isArray(raw.queue) || raw.queue.length > MAX_NATIVE_QUEUE_ITEMS) {
      throw new TypeError('Native queue is invalid');
    }
    const seen = new Set<string>();
    // A started or reordered queue moves items to other positions; reuse them all the same.
    const known = new Map<string, Readonly<QueueMediaItem>>();
    for (const held of [this.visible.queue, fallback.queue]) {
      for (const item of held) known.set(item.mediaId, item);
    }
    const queue = raw.queue.map((entry, index): Readonly<QueueMediaItem> => {
      if (!isRecord(entry)) throw new TypeError(`Native queue item ${index} is invalid`);
      const id = requireMediaId(entry.id, `Native queue item ${index}.id`);
      if (seen.has(id)) throw new Error(`Native queue contains duplicate mediaId ${id}`);
      seen.add(id);
      const nativeItem: NativeQueueItemV1 = {
        id,
        title: nullableString(entry.title, 'Native title'),
        artist: nullableString(entry.artist, 'Native artist'),
        album: nullableString(entry.album, 'Native album'),
        artworkUrl: nullableString(entry.artworkUrl, 'Native artwork'),
        durationMs: exactInteger(entry.durationMs, 'Native duration', true),
        extras: isRecord(entry.extras) ? entry.extras : {},
      };
      const source = this.sourceById(id);
      if (source === null) this.unavailableSourceIds.add(id);
      else this.unavailableSourceIds.delete(id);
      // Legacy native sidecars may report `{}`; never let that erase this account's
      // known private metadata (e.g. a car-selected browse leaf's Track).
      const extras = Object.keys(nativeItem.extras).length === 0 && source?.extras !== undefined
        ? source.extras
        : nativeItem.extras;
      const item: MediaItem = {
        ...(source ?? { mediaId: id, url: unavailableSourceUrl(id) }),
        mediaId: id,
        ...(nativeItem.title === null ? {} : { title: nativeItem.title }),
        ...(nativeItem.artist === null ? {} : { artist: nativeItem.artist }),
        ...(nativeItem.album === null ? {} : { albumTitle: nativeItem.album }),
        ...(nativeItem.artworkUrl === null ? {} : { artworkUrl: nativeItem.artworkUrl }),
        ...(nativeItem.durationMs === null
          ? {}
          : { duration: millisecondsToSeconds(nativeItem.durationMs) }),
        extras,
      };
      const previousItem = known.get(id);
      if (previousItem !== undefined && matchesSanitizedQueueItem(item, previousItem)) {
        return previousItem;
      }
      return sanitizeMediaItemForPublic(item);
    });
    const stableQueue =
      queue.length === fallback.queue.length
      && queue.every((entry, index) => entry === fallback.queue[index])
        ? fallback.queue
        : queue;
    const reportedCurrentIndex = exactInteger(raw.currentIndex, 'currentIndex', true);
    const currentItemId = raw.currentItemId === null
      ? null
      : requireMediaId(raw.currentItemId, 'currentItemId');
    // Media3 reports index 0 for an empty timeline even though there is no
    // current MediaItem. Canonicalize only that documented empty sentinel to
    // the PlayerPort's null/null representation; every other index/ID
    // contradiction remains a rejected native snapshot.
    const currentIndex = stableQueue.length === 0
      && reportedCurrentIndex === 0
      && currentItemId === null
      ? null
      : reportedCurrentIndex;
    if ((currentIndex === null) !== (currentItemId === null)) {
      throw new Error('Native current index and item ID must both be null or non-null');
    }
    if (currentIndex !== null) {
      requireQueueIndex(currentIndex, stableQueue.length, 'Native current');
      if (stableQueue[currentIndex].mediaId !== currentItemId) {
        throw new Error('Native current item ID does not match its exact queue index');
      }
    }
    if (!Object.values(RepeatMode).includes(raw.repeatMode as RepeatMode)) {
      throw new TypeError('Native repeat mode is invalid');
    }
    if (typeof raw.shuffleEnabled !== 'boolean') {
      throw new TypeError('Native shuffle state is invalid');
    }
    if (typeof raw.autoRadioEnabled !== 'boolean') {
      throw new TypeError('Native autoplay state is invalid');
    }
    const decodedQueuePersistence = decodeNativeQueuePersistence(
      raw.queuePersistence,
      stableQueue.length,
    );
    const queuePersistence =
      decodedQueuePersistence.contextShuffleEnabled === fallback.queuePersistence.contextShuffleEnabled
      && sameStrings(
        decodedQueuePersistence.contextShuffleRestoreOrder,
        fallback.queuePersistence.contextShuffleRestoreOrder,
      )
        ? fallback.queuePersistence
        : decodedQueuePersistence;
    const decodedSleepTimer = decodeNativeSleepTimer(raw.sleepTimer, stableQueue.length);
    const sleepTimer = sleepTimersEqual(decodedSleepTimer, fallback.sleepTimer)
      ? fallback.sleepTimer
      : decodedSleepTimer;
    if (raw.errorCode !== null && typeof raw.errorCode !== 'string') {
      throw new TypeError('Native error code is invalid');
    }
    const playbackState = raw.errorCode === null
      ? raw.playbackState as PlaybackState
      : PlaybackState.Error;
    this.nativeRevision = snapshotRevision;
    return nextSnapshot(fallback, {
      isSetup: true,
      queue: stableQueue,
      activeIndex: currentIndex,
      playbackState,
      isPlaying: raw.isPlaying,
      progress: {
        position: millisecondsToSeconds(positionMs),
        duration: durationMs === null ? 0 : millisecondsToSeconds(durationMs),
        buffered: millisecondsToSeconds(bufferedMs),
        cached: 0,
      },
      repeatMode: raw.repeatMode as RepeatMode,
      queuePersistence,
      shuffleEnabled: raw.shuffleEnabled,
      autoRadioEnabled: raw.autoRadioEnabled,
      sleepTimer,
    });
  }

  private handleNativeSnapshot(payload: unknown): void {
    if (this.disposed) return;
    try {
      const parsed = typeof payload === 'string' ? parseJson(payload, 'native snapshot event') : payload;
      const snapshotJson = isRecord(parsed) && typeof parsed.snapshotJson === 'string'
        ? parsed.snapshotJson
        : typeof payload === 'string' && isRecord(parsed) && parsed.schemaVersion === 1
          ? payload
          : null;
      if (snapshotJson === null) throw new TypeError('Native snapshot event is invalid');
      this.authoritative = this.decodeNativeV1(snapshotJson, this.authoritative);
      this.recomputeVisible();
    } catch (error) {
      this.dependencies.reportFault({ source: 'snapshot', error });
    }
  }

  /**
   * Applies the native 1 Hz progress payload to the authoritative snapshot without touching
   * the queue. The payload is checked against the held queue first: when native built a newer
   * full snapshot than the one held (revision), or its current item/queue length disagree,
   * the full snapshot is re-read; a misaligned position is never applied to the wrong item.
   */
  private handleNativeProgress(payload: unknown): void {
    if (this.disposed) return;
    try {
      if (!isRecord(payload) || typeof payload.progressJson !== 'string') {
        throw new TypeError('Native progress event is invalid');
      }
      const raw = parseJson(payload.progressJson, 'native progress');
      if (!isRecord(raw) || raw.schemaVersion !== 1) {
        throw new TypeError('Native progress schema is unsupported');
      }
      requireExactKeys(raw, [
        'schemaVersion',
        'snapshotRevision',
        'playbackState',
        'isPlaying',
        'positionMs',
        'durationMs',
        'bufferedPositionMs',
        'currentIndex',
        'currentItemId',
        'queueLength',
        'sleepTimer',
        'errorCode',
      ], 'Native progress');
      const revision = exactSafeInteger(raw.snapshotRevision, 'progress snapshotRevision');
      if (this.nativeRevision !== null && revision < this.nativeRevision) return;
      const states = ['idle', 'buffering', 'ready', 'ended'] as const;
      if (!states.includes(raw.playbackState as typeof states[number])) {
        throw new TypeError('Native progress playback state is invalid');
      }
      if (typeof raw.isPlaying !== 'boolean') {
        throw new TypeError('Native progress playing flag is invalid');
      }
      const positionMs = exactInteger(raw.positionMs, 'progress positionMs') as number;
      const durationMs = exactInteger(raw.durationMs, 'progress durationMs', true);
      const bufferedMs = exactInteger(raw.bufferedPositionMs, 'progress bufferedPositionMs') as number;
      const queueLength = exactInteger(raw.queueLength, 'progress queueLength') as number;
      if (queueLength > MAX_NATIVE_QUEUE_ITEMS) throw new TypeError('Native progress queue length is invalid');
      const currentIndex = exactInteger(raw.currentIndex, 'progress currentIndex', true);
      const currentItemId = raw.currentItemId === null
        ? null
        : requireMediaId(raw.currentItemId, 'progress currentItemId');
      if ((currentIndex === null) !== (currentItemId === null)) {
        throw new Error('Native progress index and item ID must both be null or non-null');
      }
      if (currentIndex !== null) requireQueueIndex(currentIndex, queueLength, 'Native progress');
      if (raw.errorCode !== null && typeof raw.errorCode !== 'string') {
        throw new TypeError('Native progress error code is invalid');
      }

      const base = this.authoritative;
      const aligned = queueLength === base.queue.length
        && currentIndex === base.activeIndex
        && (currentIndex === null || base.queue[currentIndex].mediaId === currentItemId);
      if (!aligned || revision !== this.nativeRevision) this.requestSnapshotResync();
      if (!aligned) return;

      const decodedSleepTimer = decodeNativeSleepTimer(raw.sleepTimer, base.queue.length);
      this.authoritative = nextSnapshot(base, {
        playbackState: raw.errorCode === null
          ? raw.playbackState as PlaybackState
          : PlaybackState.Error,
        isPlaying: raw.isPlaying,
        progress: {
          position: millisecondsToSeconds(positionMs),
          duration: durationMs === null ? 0 : millisecondsToSeconds(durationMs),
          buffered: millisecondsToSeconds(bufferedMs),
          cached: 0,
        },
        sleepTimer: sleepTimersEqual(decodedSleepTimer, base.sleepTimer)
          ? base.sleepTimer
          : decodedSleepTimer,
      });
      this.recomputeVisible();
    } catch (error) {
      this.dependencies.reportFault({ source: 'progress', error });
    }
  }

  /** One full-snapshot re-read at a time, ordered behind any queued command. */
  private requestSnapshotResync(): void {
    if (this.snapshotResyncInFlight || this.disposed) return;
    this.snapshotResyncInFlight = true;
    const release = () => {
      this.snapshotResyncInFlight = false;
    };
    // A failed re-read is already reported through recordFailure (CommandRejected); the
    // returned rejection only mirrors it, so both outcomes just release the guard.
    this.scheduleAwaitable(
      'resyncSnapshot',
      () => this.dependencies.nativeModule.getSnapshot(),
      (result) => {
        const fromNative = this.snapshotFromResult(result, this.authoritative);
        if (fromNative === null) throw new TypeError('Native snapshot re-read returned no snapshot');
        this.authoritative = fromNative;
        this.recomputeVisible();
      },
      false,
    ).then(release, release);
  }

  private handleNativeEvent(payload: unknown): void {
    if (this.disposed) return;
    try {
      const wrapper = typeof payload === 'string' ? parseJson(payload, 'native player event') : payload;
      if (!isRecord(wrapper) || typeof wrapper.eventJson !== 'string') {
        throw new TypeError('Native player event is invalid');
      }
      const raw = parseJson(wrapper.eventJson, 'native player event payload');
      if (!isRecord(raw) || raw.schemaVersion !== 1) {
        throw new TypeError('Native player event schema is invalid');
      }
      const event = raw as unknown as NativePlayerEventV1;
      let backgroundEvent: BackgroundEvent;
      let dispatchForeground: () => void;
      if (event.type === 'error' && event.code === 'player-error') {
        // Never run recovery for an old stream against a newly selected download.
        if (typeof event.itemId === 'string' && event.itemId !== this.getActiveMediaItem()?.mediaId) return;
        this.authoritative = nextSnapshot(this.authoritative, {
          playbackState: PlaybackState.Error,
          isPlaying: false,
        });
        this.recomputeVisible();
        const wait = event.retryAfterSeconds;
        const kind = event.category;
        let { errorCode, errorName } = event;
        // The stream did fail, so recovery still runs; only the unreadable detail is dropped.
        if (
          (errorCode !== undefined && !Number.isSafeInteger(errorCode))
          || (errorName !== undefined && typeof errorName !== 'string')
        ) {
          this.dependencies.reportFault({
            source: 'event',
            error: new TypeError('Native player error code or name is invalid'),
          });
          errorCode = undefined;
          errorName = undefined;
        }
        const safe = {
          code: kind === 'network' || kind === 'source' || kind === 'renderer' ? kind : 'unknown' as const,
          message: 'Playback failed',
          ...(errorCode !== undefined && { errorCode }),
          ...(errorName !== undefined && { errorName }),
          ...(event.status === 429 && {
            status: 429 as const,
            ...(typeof wait === 'number' && Number.isSafeInteger(wait) && wait > 0 && { retryAfterSeconds: wait }),
          }),
        };
        backgroundEvent = { type: Event.PlaybackError, ...safe };
        dispatchForeground = () => this.dispatch(Event.PlaybackError, safe);
      } else if (event.type === 'media-item-transition') {
        const itemId = event.itemId === null ? null : requireMediaId(event.itemId, 'transition itemId');
        const reason = event.reason;
        if (!['auto', 'seek', 'repeat', 'playlist-changed', 'unknown'].includes(reason ?? '')) {
          throw new TypeError('Native transition reason is invalid');
        }
        // Resolve against the authoritative (native-confirmed) queue: the
        // transition callback can arrive before the snapshot that carries a
        // natively-replaced queue (Android Auto, service restore), and the
        // optimistic visible queue may not contain the item yet. An unknown
        // item is reported as a null transition — the follow-up snapshot
        // reconciles it — instead of being escalated to a fake PlaybackError.
        const queue = this.authoritative.queue;
        const index = itemId === null
          ? -1
          : queue.findIndex((item) => item.mediaId === itemId);
        const safe: MediaItemTransitionEvent = {
          item: index < 0 ? null : queue[index],
          index,
          reason,
        };
        backgroundEvent = { type: Event.MediaItemTransition, ...safe };
        dispatchForeground = () => this.dispatch(Event.MediaItemTransition, safe);
      } else if (event.type === 'notification-favorite-request') {
        const requestedLiked = event.requestedLiked;
        if (typeof requestedLiked !== 'boolean') {
          throw new TypeError('Native notification favorite event state is invalid');
        }
        const safe = {
          mediaId: requireMediaId(event.itemId, 'notification favorite event mediaId'),
          requestedLiked,
        };
        backgroundEvent = { type: Event.RemoteToggleFavorite, ...safe };
        dispatchForeground = () => this.dispatch(Event.RemoteToggleFavorite, safe);
      } else {
        throw new TypeError('Native player event type is invalid');
      }
      if (wrapper.background === true && this.backgroundFactory !== null) {
        void this.backgroundFactory()(deepFreeze(backgroundEvent)).catch((error: unknown) => {
          this.dependencies.reportFault({ source: 'background-handler', error });
        });
      } else {
        dispatchForeground();
      }
    } catch (error) {
      this.dependencies.reportFault({ source: 'event', error });
    }
  }
}

export function createNativePlayerPort(
  dependencies: NativePlayerPortDependencies,
): NativeBackedPlayerPort {
  return new NativeBackedPlayerPort(dependencies);
}

/** Runtime-checked native journal seam used by foreground and Headless JS drains. */
export function getPlaybackEventJournalNativePort(): PlaybackEventJournalNativePort {
  const candidate = NativeModules.LoggeRythmPlayer as
    | Partial<LoggeRythmPlayerNativeModule>
    | undefined;
  if (
    candidate === undefined
    || typeof candidate.claimPlaybackEvents !== 'function'
    || typeof candidate.ackPlaybackEvent !== 'function'
    || typeof candidate.retryPlaybackEvent !== 'function'
    || typeof candidate.completeRadioPlaybackEvent !== 'function'
  ) {
    throw new Error('Playback event native contract is unavailable');
  }
  return {
    claimPlaybackEvents: (maxEvents, leaseMs) =>
      candidate.claimPlaybackEvents!(maxEvents, leaseMs),
    ackPlaybackEvent: (leaseId, eventId) =>
      candidate.ackPlaybackEvent!(leaseId, eventId),
    retryPlaybackEvent: (leaseId, eventId, notBeforeEpochMs) =>
      candidate.retryPlaybackEvent!(leaseId, eventId, notBeforeEpochMs),
    completeRadioPlaybackEvent: (leaseId, eventId, payloadJson) =>
      candidate.completeRadioPlaybackEvent!(leaseId, eventId, payloadJson),
  };
}

function nativeDependencies(): NativePlayerPortDependencies {
  const nativeModule = NativeModules.LoggeRythmPlayer as LoggeRythmPlayerNativeModule | undefined;
  if (nativeModule === undefined) {
    throw new Error('LoggeRythmPlayer native module is not linked');
  }
  return {
    nativeModule,
    emitter: new NativeEventEmitter(nativeModule as never),
    reportFault: reportPlayerFault,
  };
}

let defaultPlayerPort: PlayerPort | null = null;
let injectedPlayerPort: PlayerPort | null = null;

export function getDefaultPlayerPort(): PlayerPort {
  if (injectedPlayerPort !== null) return injectedPlayerPort;
  defaultPlayerPort ??= createNativePlayerPort(nativeDependencies());
  return defaultPlayerPort;
}

/** Injection seam for Vitest; returns an exact restoration callback. */
export function setPlayerPortForTests(player: PlayerPort): () => void {
  const previous = injectedPlayerPort;
  injectedPlayerPort = player;
  return () => {
    injectedPlayerPort = previous;
  };
}

export function resetPlayerPortForTests(): void {
  injectedPlayerPort = null;
  defaultPlayerPort?.dispose();
  defaultPlayerPort = null;
}
