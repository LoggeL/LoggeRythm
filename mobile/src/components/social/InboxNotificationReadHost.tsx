import { useEffect } from 'react';
import { Linking } from 'react-native';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { inboxReadLinkFromUrl, type InboxReadLink } from '../../notifications/inboxNotify';
import { recordBackgroundDiagnostic } from '../../player/nativeAudioCraft';
import { markInboxRead } from '../../social/sendToFriend/api';
import {
  invalidateSocial,
  setInboxUnreadCount,
  useSocialScope,
} from '../../social/sendToFriend/queries';

/** Inbox items whose notification tap was already handled (the launch link repeats on remount). */
const handledIds = new Set<number>();

/** Diagnostics outbox codes (kind "background") of this implicit, never user-visible step. */
export const INBOX_READ_DIAGNOSTICS = {
  invalidLink: 'inbox-read-link-invalid',
  otherAccount: 'inbox-read-other-account',
  failed: 'inbox-read-failed',
} as const;

const MAX_ERROR_DETAIL = 160;

export type InboxReadDiagnosticDetail = Record<string, string | number | boolean>;

export interface InboxReadLinkDeps {
  /** The signed-in account (musicCacheScope: server origin + user id). */
  accountScope: string;
  markRead(ids: number[]): Promise<number>;
  onUnreadCount(unread: number): void;
  refresh(): Promise<void>;
  /** Records a failure in the diagnostics outbox; the listener never sees this background step. */
  report(code: string, detail: InboxReadDiagnosticDetail): void;
}

function errorDetail(cause: unknown): string {
  const text = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
  return text.replace(/\s+/g, ' ').slice(0, MAX_ERROR_DETAIL);
}

/**
 * A tapped "Von Freund:innen" notification opens its item through the normal deep link; its
 * `inbox` parameter names the item to mark read here, its `account` parameter the account it was
 * posted for. A tap for another account (or server) is not marked as the signed-in one. Returns
 * what happened for tests.
 */
export async function handleInboxReadLink(
  url: string | null,
  deps: InboxReadLinkDeps,
): Promise<'ignored' | 'marked' | 'other-account' | 'failed'> {
  if (url === null) return 'ignored';
  let link: InboxReadLink | null;
  try {
    link = inboxReadLinkFromUrl(url);
  } catch (cause) {
    console.error('[LoggeRythm] Notification link has an invalid inbox parameter:', cause);
    deps.report(INBOX_READ_DIAGNOSTICS.invalidLink, { error: errorDetail(cause) });
    return 'failed';
  }
  if (link === null || handledIds.has(link.id)) return 'ignored';
  handledIds.add(link.id);
  if (link.account !== deps.accountScope) {
    // Posted for an account that is no longer signed in (or before links named one): marking it
    // read here would run as the wrong account. The item stays unread for its own account.
    console.error(
      `[LoggeRythm] Inbox notification ${link.id} belongs to another account; not marked read.`,
    );
    deps.report(INBOX_READ_DIAGNOSTICS.otherAccount, {
      reason: link.account === null ? 'account-missing' : 'account-mismatch',
    });
    return 'other-account';
  }
  try {
    deps.onUnreadCount(await deps.markRead([link.id]));
    await deps.refresh();
    return 'marked';
  } catch (cause) {
    console.error(`[LoggeRythm] Marking inbox item ${link.id} read after its notification tap failed:`, cause);
    deps.report(INBOX_READ_DIAGNOSTICS.failed, { error: errorDetail(cause) });
    return 'failed';
  }
}

/** Test seam: forget which notification taps were handled. */
export function resetHandledInboxReadLinks(): void {
  handledIds.clear();
}

function appDeps(queryClient: QueryClient, scope: string): InboxReadLinkDeps {
  return {
    accountScope: scope,
    markRead: markInboxRead,
    onUnreadCount: (unread) => setInboxUnreadCount(queryClient, scope, unread),
    refresh: () => invalidateSocial(queryClient, scope),
    report: (code, detail) => {
      void Promise.resolve()
        .then(() => recordBackgroundDiagnostic(code, detail))
        .catch((cause: unknown) => {
          console.error(`[LoggeRythm] Could not record diagnostics event ${code}:`, cause);
        });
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
