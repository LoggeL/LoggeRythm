import { useEffect } from 'react';
import { Linking, Platform, ToastAndroid } from 'react-native';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { sendToFriendStrings } from '../../localization/sendToFriendStrings';
import { inboxReadIdFromUrl } from '../../notifications/inboxNotify';
import { markInboxRead } from '../../social/sendToFriend/api';
import {
  invalidateSocial,
  setInboxUnreadCount,
  socialFailureMessage,
  useSocialScope,
} from '../../social/sendToFriend/queries';

/** Inbox items whose notification tap was already handled (the launch link repeats on remount). */
const handledIds = new Set<number>();

export interface InboxReadLinkDeps {
  markRead(ids: number[]): Promise<number>;
  onUnreadCount(unread: number): void;
  refresh(): Promise<void>;
  report(message: string): void;
}

/**
 * A tapped "Von Freund:innen" notification opens its item through the normal deep link; its
 * `inbox` parameter names the item to mark read here. Returns what happened for tests.
 */
export async function handleInboxReadLink(
  url: string | null,
  deps: InboxReadLinkDeps,
): Promise<'ignored' | 'marked' | 'failed'> {
  if (url === null) return 'ignored';
  let id: number | null;
  try {
    id = inboxReadIdFromUrl(url);
  } catch (cause) {
    console.error('[LoggeRythm] Notification link has an invalid inbox id:', cause);
    deps.report(sendToFriendStrings.notifications.markReadFailed);
    return 'failed';
  }
  if (id === null || handledIds.has(id)) return 'ignored';
  handledIds.add(id);
  try {
    deps.onUnreadCount(await deps.markRead([id]));
    await deps.refresh();
    return 'marked';
  } catch (cause) {
    console.error(`[LoggeRythm] Marking inbox item ${id} read after its notification tap failed:`, cause);
    deps.report(socialFailureMessage(cause, sendToFriendStrings.notifications.markReadFailed));
    return 'failed';
  }
}

/** Test seam: forget which notification taps were handled. */
export function resetHandledInboxReadLinks(): void {
  handledIds.clear();
}

function appDeps(queryClient: QueryClient, scope: string): InboxReadLinkDeps {
  return {
    markRead: markInboxRead,
    onUnreadCount: (unread) => setInboxUnreadCount(queryClient, scope, unread),
    refresh: () => invalidateSocial(queryClient, scope),
    report: (message) => {
      if (Platform.OS === 'android') ToastAndroid.show(message, ToastAndroid.LONG);
    },
  };
}

/** Mounted for the whole signed-in app so cold-start notification taps are handled too. */
export default function InboxNotificationReadHost() {
  const scope = useSocialScope();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (scope === null) return undefined;
    let active = true;
    const deps = appDeps(queryClient, scope);
    const apply = (url: string | null) => {
      if (active) void handleInboxReadLink(url, deps);
    };
    void Linking.getInitialURL().then(apply, (cause: unknown) => {
      console.error('[LoggeRythm] Could not read the launch link for an inbox notification:', cause);
    });
    const subscription = Linking.addEventListener('url', ({ url }) => apply(url));
    return () => {
      active = false;
      subscription.remove();
    };
  }, [queryClient, scope]);

  return null;
}
