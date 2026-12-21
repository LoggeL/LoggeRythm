import { AccessibilityInfo, Platform, ToastAndroid } from 'react-native';
import type { Track } from '../api/types';
import { strings } from '../localization';
import { addToQueue, getQueueSnapshot, playNext, startRadio } from '../player/controller';
import { reportPlayerError } from '../player/errors';
import { activeConnectRouter, type ActiveConnectRouter } from '../connect/activeConnect';
import { activePartyRouter, type ActivePartyRouter } from '../party/activeParty';
import { hideableId } from '../hidden/ids';
import { trackActionFailureMessage } from './trackActionFeedback';

export type TrackQueueAction = 'play-next' | 'add-to-queue' | 'start-radio';
export const TRACK_ACTION_ORDER = [
  'play-next',
  'add-to-queue',
  'start-radio',
  'add-to-playlist',
  'download',
  'open-album',
  'open-artist',
  'share',
  // „Nicht interessiert …": opens a step that hides the track or its artist
  // from mixes, radio and recommendations.
  'not-interested',
] as const;
/** Rows of the „Nicht interessiert …“ step, in focus order. */
export type TrackHideAction = 'hide-track' | 'hide-artist';
export type TrackActionId =
  | (typeof TRACK_ACTION_ORDER)[number]
  | 'remove-download'
  | 'open-visualizer'
  | 'move-next'
  | 'remove';

export interface AuthorizedTrackRemoval {
  /** Exact account-scoped query namespace that granted the remove capability. */
  accountScope: string;
  onRemove: () => Promise<void> | void;
  /** Wording for a list that is not a playlist; the default names the playlist. */
  copy?: { label: string; succeeded: string; failed: string };
}

export interface TrackActionOptions {
  /** Omitted everywhere except a caller that has verified edit ownership. */
  authorizedRemove?: AuthorizedTrackRemoval;
  /** Only Now Playing passes this: the sheet then lists the full-screen Visualizer. */
  openVisualizer?: () => void;
  /**
   * Only the queue passes this: the track already is a queue entry, so "Play
   * next" / "Add to queue" (which add a duplicate) are replaced by moving the
   * existing entry. `moveNext` is null when the entry cannot move up next (the
   * current track, history, a followed Jam, or it already is next).
   */
  queueEntry?: TrackQueueEntryActions;
}

export interface TrackQueueEntryActions {
  moveNext: (() => void) | null;
}

/** What failed, next to the localized message: a short headline and the original error. */
export interface TrackActionFailure {
  headline: string;
  cause: unknown;
}

export type TrackActionErrorHandler = (message: string, failure: TrackActionFailure) => void;

export interface TrackActionRequest {
  requestId: number;
  track: Track;
  onError: TrackActionErrorHandler;
  authorizedRemove?: AuthorizedTrackRemoval;
  openVisualizer?: () => void;
  queueEntry?: TrackQueueEntryActions;
}

export type TrackRemovalResult =
  | { status: 'removed' }
  | { status: 'failed'; message: string }
  | { status: 'stale' };

let requestSequence = 0;
let activeRequest: TrackActionRequest | null = null;
const listeners = new Set<() => void>();

function publish(): void {
  for (const listener of listeners) listener();
}

export function subscribeTrackActions(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getTrackActionRequest(): TrackActionRequest | null {
  return activeRequest;
}

/**
 * What the sheet offers on Android TV: playing and finding music. Downloads,
 * sharing, the visualizer and removing from a playlist stay on the phone.
 */
const TV_TRACK_ACTIONS: ReadonlySet<TrackActionId> = new Set<TrackActionId>([
  'move-next',
  'play-next',
  'add-to-queue',
  'start-radio',
  'add-to-playlist',
  'open-album',
  'open-artist',
  'not-interested',
]);

/** Exact TalkBack/focus order; Remove exists only for the granting account. */
export function trackActionIdsForRequest(
  request: TrackActionRequest | null,
  currentAccountScope: string | null,
  individuallyDownloaded = false,
  tv = false,
): TrackActionId[] {
  const canRemove =
    request?.authorizedRemove !== undefined &&
    request.authorizedRemove.accountScope === currentAccountScope;
  const downloadAction: TrackActionId = individuallyDownloaded ? 'remove-download' : 'download';
  const track = request?.track;
  let actions: TrackActionId[] = TRACK_ACTION_ORDER
    .filter((action) => {
      // The step exists only when it has at least one row to offer.
      if (action === 'not-interested') {
        return track !== undefined && trackHideActionIds(track).length > 0;
      }
      return true;
    })
    .map((action) => (action === 'download' ? downloadAction : action));
  const queueEntry = request?.queueEntry;
  if (queueEntry !== undefined) {
    actions = actions.filter((action) => action !== 'play-next' && action !== 'add-to-queue');
    if (queueEntry.moveNext !== null) actions.unshift('move-next');
  }
  if (request?.openVisualizer !== undefined) actions.push('open-visualizer');
  if (canRemove) actions.push('remove');
  return tv ? actions.filter((action) => TV_TRACK_ACTIONS.has(action)) : actions;
}

/**
 * Rows of the „Nicht interessiert …“ step. Hiding needs a server-accepted id;
 * a track or artist without one has no row.
 */
export function trackHideActionIds(track: Track): TrackHideAction[] {
  const actions: TrackHideAction[] = [];
  if (hideableId(track.id) !== null) actions.push('hide-track');
  if (hideableId(track.artist_id) !== null) actions.push('hide-artist');
  return actions;
}

export function showTrackActions(
  track: Track,
  onError: TrackActionErrorHandler,
  options: TrackActionOptions = {},
): void {
  const authorizedRemove = options.authorizedRemove;
  if (
    authorizedRemove !== undefined &&
    (authorizedRemove.accountScope.trim().length === 0 ||
      typeof authorizedRemove.onRemove !== 'function')
  ) {
    throw new Error('Authorized track removal requires an account scope and callback');
  }
  const openVisualizer = options.openVisualizer;
  if (openVisualizer !== undefined && typeof openVisualizer !== 'function') {
    throw new Error('Track actions openVisualizer option must be a function');
  }
  const queueEntry = options.queueEntry;
  if (
    queueEntry !== undefined &&
    queueEntry.moveNext !== null &&
    typeof queueEntry.moveNext !== 'function'
  ) {
    throw new Error('Track actions queueEntry.moveNext must be a function or null');
  }
  activeRequest = {
    requestId: ++requestSequence,
    track,
    onError,
    ...(authorizedRemove === undefined ? {} : { authorizedRemove }),
    ...(openVisualizer === undefined ? {} : { openVisualizer }),
    ...(queueEntry === undefined ? {} : { queueEntry }),
  };
  publish();
}

export function dismissTrackActions(requestId?: number): void {
  if (requestId !== undefined && activeRequest?.requestId !== requestId) return;
  if (activeRequest === null) return;
  activeRequest = null;
  publish();
}

type QueueTarget =
  | { kind: 'party'; party: ActivePartyRouter }
  | { kind: 'connect'; connect: ActiveConnectRouter }
  | { kind: 'local' };

/**
 * Where "Als Nächstes" / "Zur Warteschlange" go right now. While the player
 * follows a party its queue is the party's: queue actions add the song for
 * everyone instead of editing a queue the party overwrites. While this device
 * controls a remote Connect device, the remote queue is edited. Otherwise the
 * local queue.
 */
function pickQueueTarget(): QueueTarget {
  const party = activePartyRouter();
  if (party?.isFollowingParty() === true) return { kind: 'party', party };
  const connect = activeConnectRouter();
  if (connect?.isControllingRemote() === true) return { kind: 'connect', connect };
  return { kind: 'local' };
}

export type QueueBatchTarget = QueueTarget['kind'];

/** Single-track queue calls of one batch, all bound to the same target. */
export interface QueueBatchRoute {
  target: QueueBatchTarget;
  playNext: (track: Track) => Promise<void>;
  addToQueue: (track: Track) => Promise<void>;
  /**
   * Local target only: true while nothing is loaded, so the first "next"
   * starts playback. Null for a Jam / Connect target, whose queue is not the
   * local player's.
   */
  queueIdle: (() => boolean) | null;
}

/**
 * Routes a multi-track queue batch through the same Jam / Connect / local
 * contract as the single-track sheet. The target is picked once, so a batch
 * never ends up split across two queues when the session changes mid-way.
 */
export function queueBatchRoute(): QueueBatchRoute {
  const target = pickQueueTarget();
  switch (target.kind) {
    case 'party':
      return {
        target: 'party',
        playNext: (track) => target.party.addTrack(track, 'next'),
        addToQueue: (track) => target.party.addTrack(track, 'end'),
        queueIdle: null,
      };
    case 'connect':
      return {
        target: 'connect',
        playNext: (track) => target.connect.sendCommand('queue_play_next', { track }),
        addToQueue: (track) => target.connect.sendCommand('queue_add', { track }),
        queueIdle: null,
      };
    case 'local':
      return {
        target: 'local',
        playNext,
        addToQueue,
        queueIdle: () => getQueueSnapshot().activeIndex === null,
      };
  }
}

function actionContract(action: TrackQueueAction, track: Track) {
  const target = action === 'start-radio' ? ({ kind: 'local' } as const) : pickQueueTarget();
  if (target.kind === 'party') {
    const { party } = target;
    return {
      succeeded:
        action === 'play-next'
          ? strings.party.playNextAdded(track.title)
          : strings.party.addedToParty(track.title),
      run: () => party.addTrack(track, action === 'play-next' ? 'next' : 'end'),
    };
  }
  if (target.kind === 'connect') {
    const { connect } = target;
    return {
      succeeded:
        action === 'play-next'
          ? strings.trackActions.playNextSucceeded(track.title)
          : strings.trackActions.addToQueueSucceeded(track.title),
      run: () =>
        action === 'play-next'
          ? connect.sendCommand('queue_play_next', { track })
          : connect.sendCommand('queue_add', { track }),
    };
  }
  switch (action) {
    case 'play-next':
      return {
        succeeded: strings.trackActions.playNextSucceeded(track.title),
        run: () => playNext(track),
      };
    case 'add-to-queue':
      return {
        succeeded: strings.trackActions.addToQueueSucceeded(track.title),
        run: () => addToQueue(track),
      };
    case 'start-radio':
      return {
        succeeded: strings.trackActions.startRadioSucceeded(track.title),
        run: () => startRadio(track),
      };
  }
}

/**
 * Quick swipe-to-queue helper: routes through active Jam / Connect / local queue
 * and reports failures loudly. A swipe has no sheet that closes on success, so
 * the confirmation is shown as a toast, not only announced.
 */
export async function quickAddTrackToQueue(track: Track): Promise<boolean> {
  const contract = actionContract('add-to-queue', track);
  try {
    await contract.run();
    AccessibilityInfo.announceForAccessibility(contract.succeeded);
    if (Platform.OS === 'android') ToastAndroid.show(contract.succeeded, ToastAndroid.SHORT);
    return true;
  } catch (error) {
    reportPlayerError(trackActionFailureMessage('add-to-queue', error), error);
    return false;
  }
}

/** Execute against the request that opened the sheet; stale sheets cannot close a newer one. */
export async function runTrackQueueAction(
  request: TrackActionRequest,
  action: TrackQueueAction,
): Promise<boolean> {
  const contract = actionContract(action, request.track);
  try {
    await contract.run();
    AccessibilityInfo.announceForAccessibility(contract.succeeded);
    dismissTrackActions(request.requestId);
    return true;
  } catch (error) {
    try {
      const message = trackActionFailureMessage(action, error);
      request.onError(message, { headline: message, cause: error });
    } catch {
      // A presentation callback must never hide the action sheet's recoverable state.
    }
    return false;
  }
}

function requestIsActive(request: TrackActionRequest): boolean {
  return activeRequest?.requestId === request.requestId;
}

/**
 * Run contextual removal only for the still-active request and exact account
 * scope that granted it. Auth transitions and replacement sheets cannot replay
 * an old owner callback.
 */
export async function runAuthorizedTrackRemoval(
  request: TrackActionRequest,
  currentAccountScope: string | null,
): Promise<TrackRemovalResult> {
  const removal = request.authorizedRemove;
  if (
    removal === undefined ||
    currentAccountScope === null ||
    removal.accountScope !== currentAccountScope ||
    !requestIsActive(request)
  ) {
    return { status: 'stale' };
  }

  try {
    await removal.onRemove();
  } catch (error) {
    if (!requestIsActive(request)) return { status: 'stale' };
    const message = removal.copy?.failed ?? trackActionFailureMessage('remove', error);
    try {
      request.onError(message, { headline: message, cause: error });
    } catch {
      // The sheet still receives the returned error even if its caller unmounted.
    }
    return { status: 'failed', message };
  }

  if (!requestIsActive(request)) return { status: 'stale' };
  AccessibilityInfo.announceForAccessibility(
    removal.copy?.succeeded ?? strings.trackActions.removeSucceeded(request.track.title),
  );
  dismissTrackActions(request.requestId);
  return { status: 'removed' };
}
