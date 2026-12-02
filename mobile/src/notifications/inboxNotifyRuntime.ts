import AsyncStorage from '@react-native-async-storage/async-storage';
import { hasSession, hydrateApiBaseFromStoredSession } from '../api/client';
import { me } from '../api/endpoints';
import { getCurrentApiBase } from '../config';
import { musicCacheScope } from '../data/queryClient';
import { activateLocale } from '../localization';
import { readPersistedLocale } from '../localization/localeStorage';
import { sendToFriendStrings } from '../localization/sendToFriendStrings';
import { finishInboxNotifyRun, postInboxNotifications } from '../player/nativeAudioCraft';
import { getInbox, type InboxEntry } from '../social/sendToFriend/api';
import { friendName } from '../social/sendToFriend/names';
import {
  decodeInboxNotifyState,
  INBOX_DEEP_LINK,
  inboxItemDeepLink,
  inboxNotifyStorageKey,
  planInboxNotifications,
} from './inboxNotify';

export const INBOX_NOTIFY_HEADLESS_TASK = 'LoggeRythmInboxNotify';

export interface InboxNotifyDeps {
  prepare(): Promise<void>;
  hasSession(): Promise<boolean>;
  accountScope(): Promise<string>;
  fetchInbox(): Promise<readonly InboxEntry[]>;
  readState(key: string): Promise<string | null>;
  writeState(key: string, value: string): Promise<void>;
  post(items: InboxEntry[], accountScope: string): Promise<number>;
}

export type InboxNotifyResult =
  | { kind: 'no-session' }
  | { kind: 'seeded'; lastNotifiedId: number }
  | { kind: 'checked'; posted: number };

/**
 * One background check. Notifications are posted before the state is saved: a failed save
 * repeats them on the next run instead of silently losing items, and the failure is reported.
 */
export async function checkNewInboxItems(deps: InboxNotifyDeps): Promise<InboxNotifyResult> {
  await deps.prepare();
  // Logged out: nothing to check until someone signs in again; not a failure.
  if (!(await deps.hasSession())) return { kind: 'no-session' };
  const accountScope = await deps.accountScope();
  const key = inboxNotifyStorageKey(accountScope);
  const state = decodeInboxNotifyState(await deps.readState(key));
  const plan = planInboxNotifications(await deps.fetchInbox(), state);
  const posted = plan.items.length > 0 ? await deps.post(plan.items, accountScope) : 0;
  if (posted !== plan.items.length) {
    throw new Error(`Posted ${posted} of ${plan.items.length} inbox notifications`);
  }
  await deps.writeState(key, JSON.stringify(plan.nextState));
  return plan.seeded
    ? { kind: 'seeded', lastNotifiedId: plan.nextState.lastNotifiedId }
    : { kind: 'checked', posted };
}

function kindLabel(item: InboxEntry): string {
  const copy = sendToFriendStrings.inbox;
  return item.item_type === 'track'
    ? copy.kindTrack
    : item.item_type === 'album'
      ? copy.kindAlbum
      : copy.kindPlaylist;
}

/** The sender's message, or what was sent ("Album · Künstler") when there is none. */
function notificationText(item: InboxEntry): string {
  const message = item.message?.trim();
  if (message !== undefined && message.length > 0) return message;
  return [kindLabel(item), item.subtitle.trim()].filter((part) => part.length > 0).join(' · ');
}

export function inboxNotificationBatch(items: InboxEntry[], accountScope: string) {
  const copy = sendToFriendStrings.notifications;
  return {
    channelName: copy.channelName,
    channelDescription: copy.channelDescription,
    summaryTitle: copy.summaryTitle(items.length),
    summaryUrl: INBOX_DEEP_LINK,
    items: items.map((item) => ({
      itemId: String(item.id),
      title: copy.notificationTitle(friendName(item.sender), item.title),
      text: notificationText(item),
      url: inboxItemDeepLink(item, accountScope),
    })),
  };
}

const appDeps: InboxNotifyDeps = {
  prepare: async () => {
    activateLocale(await readPersistedLocale(AsyncStorage));
    await hydrateApiBaseFromStoredSession();
  },
  hasSession,
  accountScope: async () => musicCacheScope(getCurrentApiBase(), (await me()).id),
  fetchInbox: async () => (await getInbox()).items,
  readState: (key) => AsyncStorage.getItem(key),
  writeState: (key, value) => AsyncStorage.setItem(key, value),
  post: (items, accountScope) => postInboxNotifications(inboxNotificationBatch(items, accountScope)),
};

function headlessRunId(data: unknown): string {
  const runId = (data as { runId?: unknown } | null | undefined)?.runId;
  if (typeof runId !== 'string' || runId.length === 0) {
    throw new Error('Inbox notify headless task started without a runId');
  }
  return runId;
}

/**
 * Headless task "LoggeRythmInboxNotify" (started by LoggeRythmInboxNotifyWorker). A failure is
 * reported as "retry" with its message: native records it in the diagnostics outbox and
 * WorkManager backs off. It is logged and rethrown, never shown to the listener as a toast.
 */
export async function runInboxNotifyHeadlessTask(
  data: unknown,
  deps: InboxNotifyDeps = appDeps,
  finish: typeof finishInboxNotifyRun = finishInboxNotifyRun,
): Promise<void> {
  const runId = headlessRunId(data);
  try {
    await checkNewInboxItems(deps);
  } catch (error) {
    console.error('[LoggeRythm] Inbox notification check failed; WorkManager retries it:', error);
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    await finish(runId, 'retry', message);
    throw error;
  }
  await finish(runId, 'done', null);
}
