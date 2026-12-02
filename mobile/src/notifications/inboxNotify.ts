import type { InboxEntry } from '../social/sendToFriend/api';

/*
 * Pure planning for "Benachrichtigungen bei Empfehlungen von Freund:innen": which "Gesendet an
 * dich" items are new since the last check, and the per-account state that remembers the highest
 * inbox item id already handled. Inbox ids only grow, so one number is enough. The first check (no
 * stored state) only seeds it. Items already read elsewhere (web, another device) are skipped.
 */

export const INBOX_NOTIFY_STATE_PREFIX = 'lr.inbox-notify.v1:';

export interface InboxNotifyState {
  version: 1;
  /** Highest inbox item id already notified (or seeded); 0 for an empty inbox. */
  lastNotifiedId: number;
}

export interface InboxNotifyPlan {
  /** Oldest first; empty on the seeding run. */
  items: InboxEntry[];
  nextState: InboxNotifyState;
  seeded: boolean;
}

export function inboxNotifyStorageKey(accountScope: string): string {
  const normalized = accountScope.trim();
  if (normalized.length === 0) throw new Error('Inbox notification storage scope must not be empty');
  return `${INBOX_NOTIFY_STATE_PREFIX}${encodeURIComponent(normalized)}`;
}

export function decodeInboxNotifyState(raw: string | null): InboxNotifyState | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (cause) {
    throw new Error('Saved inbox notification state is not valid JSON', { cause });
  }
  const last = (value as { lastNotifiedId?: unknown } | null)?.lastNotifiedId;
  if (
    (value as { version?: unknown } | null)?.version !== 1
    || typeof last !== 'number'
    || !Number.isSafeInteger(last)
    || last < 0
  ) {
    throw new Error('Saved inbox notification state must be {version: 1, lastNotifiedId: non-negative integer}');
  }
  return { version: 1, lastNotifiedId: last };
}

export function planInboxNotifications(
  items: readonly InboxEntry[],
  state: InboxNotifyState | null,
): InboxNotifyPlan {
  const newest = items.reduce((max, item) => Math.max(max, item.id), 0);
  const lastNotifiedId = Math.max(state?.lastNotifiedId ?? 0, newest);
  const fresh = state === null
    ? []
    : items
      .filter((item) => item.id > state.lastNotifiedId && !item.read)
      .sort((a, b) => a.id - b.id);
  return { items: fresh, nextState: { version: 1, lastNotifiedId }, seeded: state === null };
}

/** Query parameter a notification link carries so the app marks that inbox item read on tap. */
export const INBOX_READ_PARAM = 'inbox';
/**
 * The account (server origin + user id, see musicCacheScope) the notification was posted for:
 * the tap marks the item read only when that account is still the signed-in one.
 */
export const INBOX_ACCOUNT_PARAM = 'account';

function positiveId(value: string | number): number | null {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * The existing deep link that opens the item: the album or playlist itself, a track's album. A
 * track without an album opens the account page, where "Gesendet an dich" lists it.
 */
export function inboxItemDeepLink(item: InboxEntry, accountScope: string): string {
  const account = accountScope.trim();
  if (account.length === 0) throw new Error(`Inbox item ${item.id} notification needs an account scope`);
  const read = `?${INBOX_READ_PARAM}=${item.id}&${INBOX_ACCOUNT_PARAM}=${encodeURIComponent(account)}`;
  switch (item.item_type) {
    case 'album':
      return `loggerythm://album/${encodeURIComponent(item.item_id)}${read}`;
    case 'playlist': {
      const playlistId = positiveId(item.item_id);
      if (playlistId === null) {
        throw new Error(`Inbox item ${item.id} has invalid playlist id ${item.item_id}`);
      }
      return `loggerythm://playlist/${playlistId}${read}`;
    }
    case 'track': {
      if (item.track === null) throw new Error(`Inbox item ${item.id} is a track without track data`);
      const albumId = positiveId(item.track.album_id);
      return albumId === null
        ? `${INBOX_DEEP_LINK}${read}`
        : `loggerythm://album/${albumId}${read}`;
    }
  }
}

/** The account page with the "Gesendet an dich" entry (group summary tap). */
export const INBOX_DEEP_LINK = 'loggerythm://account';

export interface InboxReadLink {
  id: number;
  /** Account the notification was posted for; null for links posted before accounts were named. */
  account: string | null;
}

/** The inbox item a notification link asks to mark read (and for which account), or null. */
export function inboxReadLinkFromUrl(url: string): InboxReadLink | null {
  if (!url.startsWith('loggerythm://')) return null;
  const query = url.split('#', 1)[0]!.split('?')[1];
  if (query === undefined) return null;
  let id: number | null = null;
  let account: string | null = null;
  for (const part of query.split('&')) {
    const separator = part.indexOf('=');
    const key = separator === -1 ? part : part.slice(0, separator);
    const value = separator === -1 ? undefined : part.slice(separator + 1);
    if (key === INBOX_READ_PARAM) {
      const parsed = value === undefined ? null : positiveId(value);
      if (parsed === null || !/^\d+$/.test(value ?? '')) {
        throw new Error(`Notification link has an invalid ${INBOX_READ_PARAM} id: ${url}`);
      }
      id = parsed;
    } else if (key === INBOX_ACCOUNT_PARAM) {
      let decoded: string;
      try {
        decoded = decodeURIComponent(value ?? '');
      } catch (cause) {
        throw new Error(`Notification link has an undecodable ${INBOX_ACCOUNT_PARAM}: ${url}`, { cause });
      }
      if (decoded.trim().length === 0) {
        throw new Error(`Notification link has an empty ${INBOX_ACCOUNT_PARAM}: ${url}`);
      }
      account = decoded;
    }
  }
  if (id === null) {
    if (account !== null) throw new Error(`Notification link names an account but no ${INBOX_READ_PARAM} id: ${url}`);
    return null;
  }
  return { id, account };
}

const NOTIFICATION_PARAMS = new Set([INBOX_READ_PARAM, INBOX_ACCOUNT_PARAM]);

/** Removes the mark-read parameters so navigation only sees the route's own params. */
export function withoutInboxReadParam(path: string): string {
  const hashIndex = path.indexOf('#');
  const hash = hashIndex === -1 ? '' : path.slice(hashIndex);
  const beforeHash = hashIndex === -1 ? path : path.slice(0, hashIndex);
  const queryIndex = beforeHash.indexOf('?');
  if (queryIndex === -1) return path;
  const base = beforeHash.slice(0, queryIndex);
  const kept = beforeHash
    .slice(queryIndex + 1)
    .split('&')
    .filter((part) => part.length > 0 && !NOTIFICATION_PARAMS.has(part.split('=')[0]!));
  return `${base}${kept.length > 0 ? `?${kept.join('&')}` : ''}${hash}`;
}
