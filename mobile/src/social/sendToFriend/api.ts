import { decodeTrack } from '../../api/decoders';
import { requestGeneratedOperation } from '../../api/generatedOperationClient';
import type {
  GeneratedApiResponse,
  SendItemRequestWire,
  TrackWire,
} from '../../api/generated/contract';
import type { Track } from '../../api/types';

/** What can be sent now; playlists can no longer be sent to friends. */
export type SendableItemType = 'track' | 'album';
/** What the inbox lists: playlist items received before sending them was removed still show. */
export type InboxItemType = SendableItemType | 'playlist';

export interface SocialUser {
  id: number;
  display_name: string | null;
  avatar_url: string | null;
}

export interface Friend extends SocialUser {
  following: boolean;
  follows_you: boolean;
}

export interface InboxEntry {
  id: number;
  sender: SocialUser;
  item_type: InboxItemType;
  item_id: string;
  title: string;
  subtitle: string;
  cover_url: string | null;
  track: Track | null;
  message: string | null;
  created_at: string;
  read: boolean;
}

export interface Inbox {
  items: InboxEntry[];
  unread_count: number;
}

export interface SendItemRequest {
  recipient_ids: number[];
  item_type: SendableItemType;
  item_id: string;
  title: string;
  subtitle: string;
  cover_url: string | null;
  track: Track | null;
  message: string | null;
}

type JsonObject = Record<string, unknown>;

function object(value: unknown, path: string): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  return value as JsonObject;
}

function string(value: unknown, path: string): string {
  if (typeof value !== 'string') throw new Error(`${path} must be a string`);
  return value;
}

function optionalString(value: unknown, path: string): string | null {
  return value === undefined || value === null ? null : string(value, path);
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${path} must be a boolean`);
  return value;
}

function count(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${path} must be a non-negative integer`);
  }
  return value;
}

function positiveId(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${path} must be a positive integer id`);
  }
  return value;
}

function array<T>(value: unknown, path: string, decode: (item: unknown, path: string) => T): T[] {
  if (!Array.isArray(value)) throw new Error(`${path} must be an array`);
  return value.map((item, index) => decode(item, `${path}[${index}]`));
}

const INBOX_ITEM_TYPES: readonly InboxItemType[] = ['track', 'album', 'playlist'];

function itemType(value: unknown, path: string): InboxItemType {
  const parsed = string(value, path);
  if (!INBOX_ITEM_TYPES.includes(parsed as InboxItemType)) {
    throw new Error(`${path} must be one of: ${INBOX_ITEM_TYPES.join(', ')}`);
  }
  return parsed as InboxItemType;
}

export function decodeSocialUser(value: unknown, path = 'SocialUser'): SocialUser {
  const source = object(value, path);
  return {
    id: positiveId(source.id, `${path}.id`),
    display_name: optionalString(source.display_name, `${path}.display_name`),
    avatar_url: optionalString(source.avatar_url, `${path}.avatar_url`),
  };
}

export function decodeFriends(value: unknown): Friend[] {
  return array(value, 'Friends', (item, path) => {
    const source = object(item, path);
    return {
      ...decodeSocialUser(source, path),
      following: boolean(source.following, `${path}.following`),
      follows_you: boolean(source.follows_you, `${path}.follows_you`),
    };
  });
}

export function decodeInboxEntry(value: unknown, path = 'InboxEntry'): InboxEntry {
  const source = object(value, path);
  const type = itemType(source.item_type, `${path}.item_type`);
  const track =
    source.track === undefined || source.track === null
      ? null
      : decodeTrack(source.track, `${path}.track`);
  if (type === 'track' && track === null) {
    throw new Error(`${path}.track is required for a sent track`);
  }
  return {
    id: positiveId(source.id, `${path}.id`),
    sender: decodeSocialUser(source.sender, `${path}.sender`),
    item_type: type,
    item_id: string(source.item_id, `${path}.item_id`),
    title: string(source.title, `${path}.title`),
    subtitle: string(source.subtitle, `${path}.subtitle`),
    cover_url: optionalString(source.cover_url, `${path}.cover_url`),
    track,
    message: optionalString(source.message, `${path}.message`),
    created_at: string(source.created_at, `${path}.created_at`),
    read: boolean(source.read, `${path}.read`),
  };
}

export function decodeInbox(value: unknown): Inbox {
  const source = object(value, 'Inbox');
  return {
    items: array(source.items, 'Inbox.items', decodeInboxEntry),
    unread_count: count(source.unread_count, 'Inbox.unread_count'),
  };
}

export function decodeUnreadCount(value: unknown): { unread_count: number } {
  const source = object(value, 'InboxUnreadCount');
  return { unread_count: count(source.unread_count, 'InboxUnreadCount.unread_count') };
}

function decodeNoContent(value: unknown): undefined {
  if (value !== undefined) throw new Error('Expected an empty 204 response');
  return undefined;
}

export async function getFriends(signal?: AbortSignal): Promise<Friend[]> {
  let decoded: Friend[] | null = null;
  await requestGeneratedOperation('list_friends_api_me_friends_get', {
    request: {},
    signal,
    decode: (value) => (decoded = decodeFriends(value)),
  });
  if (decoded === null) throw new Error('GET /api/me/friends finished without a decoded body');
  return decoded;
}

/** Approved accounts whose display name contains `query` (at least 2 characters), with follow state. */
export async function searchUsers(query: string, signal?: AbortSignal): Promise<Friend[]> {
  const q = query.trim();
  if (Array.from(q).length < 2) {
    throw new Error(`People search needs at least 2 characters, got "${q}"`);
  }
  let decoded: Friend[] | null = null;
  await requestGeneratedOperation('search_users_api_users_get', {
    request: { query: { q } },
    signal,
    decode: (value) => (decoded = decodeFriends(value)),
  });
  if (decoded === null) throw new Error('GET /api/users finished without a decoded body');
  return decoded;
}

export function followUser(userId: number): Promise<void> {
  return requestGeneratedOperation('follow_user_api_users__user_id__follow_put', {
    request: { path: { user_id: userId } },
    decode: decodeNoContent,
  });
}

export function unfollowUser(userId: number): Promise<void> {
  return requestGeneratedOperation('unfollow_user_api_users__user_id__follow_delete', {
    request: { path: { user_id: userId } },
    decode: decodeNoContent,
  });
}

export async function sendItem(request: SendItemRequest): Promise<number> {
  const body: SendItemRequestWire = {
    recipient_ids: request.recipient_ids,
    item_type: request.item_type,
    item_id: request.item_id,
    title: request.title,
    subtitle: request.subtitle,
    cover_url: request.cover_url,
    track: request.track as TrackWire | null,
    message: request.message,
  };
  const result = await requestGeneratedOperation('send_item_api_inbox_post', {
    request: { body },
    decode: (value) => ({ sent: count(object(value, 'SendItemResult').sent, 'SendItemResult.sent') }),
  });
  return result.sent;
}

export async function getInbox(signal?: AbortSignal): Promise<Inbox> {
  let decoded: Inbox | null = null;
  await requestGeneratedOperation('list_inbox_api_inbox_get', {
    request: { query: { limit: 50 } },
    signal,
    decode: (value) => {
      const inbox = decodeInbox(value);
      decoded = inbox;
      // The transport only needs the wire shape; callers get the decoded value.
      return inbox as unknown as GeneratedApiResponse<'list_inbox_api_inbox_get'>;
    },
  });
  if (decoded === null) throw new Error('GET /api/inbox finished without a decoded body');
  return decoded;
}

export async function getInboxUnreadCount(signal?: AbortSignal): Promise<number> {
  const result = await requestGeneratedOperation(
    'inbox_unread_count_api_inbox_unread_count_get',
    { request: {}, signal, decode: decodeUnreadCount },
  );
  return result.unread_count;
}

export async function markInboxRead(ids: number[]): Promise<number> {
  if (ids.length === 0) throw new Error('markInboxRead requires at least one inbox item id');
  const result = await requestGeneratedOperation('mark_inbox_read_api_inbox_read_post', {
    request: { body: { ids } },
    decode: decodeUnreadCount,
  });
  return result.unread_count;
}

/**
 * Newest listed inbox id for "Alle als gelesen markieren": the server marks every unread item up
 * to it read, also those older than the listed page. Null when nothing is listed.
 */
export function newestInboxId(items: readonly Pick<InboxEntry, 'id'>[]): number | null {
  return items.reduce<number | null>((max, entry) => (max === null || entry.id > max ? entry.id : max), null);
}

/** Marks every unread item up to `upToId` read (also beyond the listed page); returns unread left. */
export async function markInboxReadAll(upToId: number): Promise<number> {
  if (!Number.isSafeInteger(upToId) || upToId <= 0) {
    throw new Error(`markInboxReadAll requires a positive inbox item id, got ${upToId}`);
  }
  const result = await requestGeneratedOperation('mark_inbox_read_all_api_inbox_read_all_post', {
    request: { body: { up_to_id: upToId } },
    decode: decodeUnreadCount,
  });
  return result.unread_count;
}
