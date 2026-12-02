import type { Track } from "@/types";

/**
 * "An Freund:in senden" and the "Gesendet an dich" inbox: wire decoders and
 * request building. Same API as the Android app (`/api/me/friends`,
 * `/api/users/{id}/follow`, `/api/inbox`). Decoders throw on any unexpected
 * shape so a contract drift surfaces instead of rendering placeholder rows.
 */

export type SharedItemType = "track" | "album" | "playlist";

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
  item_type: SharedItemType;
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
  item_type: SharedItemType;
  item_id: string;
  title: string;
  subtitle: string;
  cover_url: string | null;
  track: Track | null;
  message: string | null;
}

/** What the send dialog sends: one track, album or LoggeRythm playlist. */
export type ShareTarget =
  | { kind: "track"; track: Track }
  | { kind: "album"; albumId: string | number; title: string; artist: string; cover: string | null }
  | { kind: "playlist"; playlistId: string | number; title: string; owner: string; cover: string | null };

/** Same limit as the server (`MESSAGE_MAX_LENGTH`). */
/**
 * React Query root of friends, inbox and unread count. Not persisted (always fetched fresh) and
 * account-private: lib/queryPersistence removes it on logout and account change.
 */
export const SOCIAL_QUERY_ROOT = "social-friends-inbox";
export const socialKeys = {
  root: [SOCIAL_QUERY_ROOT] as const,
  friends: [SOCIAL_QUERY_ROOT, "friends"] as const,
  inbox: [SOCIAL_QUERY_ROOT, "inbox"] as const,
  unread: [SOCIAL_QUERY_ROOT, "inbox-unread"] as const,
};

/**
 * Newest listed inbox id for "Alle als gelesen markieren": the server marks every unread item up
 * to it read, also those older than the listed page. Null when nothing is listed.
 */
export function newestInboxId(items: readonly Pick<InboxEntry, "id">[]): number | null {
  return items.reduce<number | null>((max, entry) => (max === null || entry.id > max ? entry.id : max), null);
}

export const MESSAGE_MAX_LENGTH = 280;
/** Same limit as the server (`MAX_RECIPIENTS`). */
export const MAX_RECIPIENTS = 20;

type JsonObject = Record<string, unknown>;

function object(value: unknown, path: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${path} muss ein Objekt sein`);
  }
  return value as JsonObject;
}

function string(value: unknown, path: string): string {
  if (typeof value !== "string") throw new Error(`${path} muss ein Text sein`);
  return value;
}

function optionalString(value: unknown, path: string): string | null {
  return value === undefined || value === null ? null : string(value, path);
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${path} muss ein Wahrheitswert sein`);
  return value;
}

function count(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${path} muss eine nicht-negative Ganzzahl sein`);
  }
  return value;
}

function positiveId(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${path} muss eine positive Konto-ID sein`);
  }
  return value;
}

function array<T>(value: unknown, path: string, decode: (item: unknown, path: string) => T): T[] {
  if (!Array.isArray(value)) throw new Error(`${path} muss eine Liste sein`);
  return value.map((item, index) => decode(item, `${path}[${index}]`));
}

const ITEM_TYPES: readonly SharedItemType[] = ["track", "album", "playlist"];

function itemType(value: unknown, path: string): SharedItemType {
  const parsed = string(value, path);
  if (!ITEM_TYPES.includes(parsed as SharedItemType)) {
    throw new Error(`${path} muss einer von ${ITEM_TYPES.join(", ")} sein, war „${parsed}“`);
  }
  return parsed as SharedItemType;
}

function decodeSentTrack(value: unknown, path: string): Track {
  const source = object(value, path);
  string(source.id, `${path}.id`);
  string(source.title, `${path}.title`);
  string(source.artist, `${path}.artist`);
  return source as unknown as Track;
}

export function decodeSocialUser(value: unknown, path = "SocialUser"): SocialUser {
  const source = object(value, path);
  return {
    id: positiveId(source.id, `${path}.id`),
    display_name: optionalString(source.display_name, `${path}.display_name`),
    avatar_url: optionalString(source.avatar_url, `${path}.avatar_url`),
  };
}

export function decodeFriends(value: unknown): Friend[] {
  return array(value, "Friends", (item, path) => {
    const source = object(item, path);
    return {
      ...decodeSocialUser(source, path),
      following: boolean(source.following, `${path}.following`),
      follows_you: boolean(source.follows_you, `${path}.follows_you`),
    };
  });
}

export function decodeInboxEntry(value: unknown, path = "InboxEntry"): InboxEntry {
  const source = object(value, path);
  const type = itemType(source.item_type, `${path}.item_type`);
  const track =
    source.track === undefined || source.track === null ? null : decodeSentTrack(source.track, `${path}.track`);
  if (type === "track" && track === null) {
    throw new Error(`${path}.track fehlt für einen gesendeten Titel`);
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
  const source = object(value, "Inbox");
  return {
    items: array(source.items, "Inbox.items", decodeInboxEntry),
    unread_count: count(source.unread_count, "Inbox.unread_count"),
  };
}

export function decodeUnreadCount(value: unknown): number {
  return count(object(value, "InboxUnreadCount").unread_count, "InboxUnreadCount.unread_count");
}

export function decodeSendResult(value: unknown): number {
  return count(object(value, "SendItemResult").sent, "SendItemResult.sent");
}

/** Display name of another account; never an empty string. */
export function friendName(user: SocialUser): string {
  const name = user.display_name?.trim();
  return name ? name : `Konto #${user.id}`;
}

export function friendRelation(friend: Pick<Friend, "following" | "follows_you">): string {
  if (friend.following && friend.follows_you) return "Ihr folgt euch";
  return friend.following ? "Du folgst" : "Folgt dir";
}

export function shareTargetSummary(target: ShareTarget): { title: string; subtitle: string; cover: string | null } {
  switch (target.kind) {
    case "track": {
      const credits = target.track.artists?.map((artist) => artist.name).filter(Boolean) ?? [];
      return {
        title: target.track.title,
        subtitle: credits.length > 0 ? credits.join(", ") : target.track.artist,
        cover: target.track.cover ? target.track.cover : null,
      };
    }
    case "album":
      return { title: target.title, subtitle: target.artist, cover: target.cover || null };
    case "playlist":
      return { title: target.title, subtitle: target.owner, cover: target.cover || null };
  }
}

function numericId(value: string | number, kind: string): string {
  const id = String(value).trim();
  if (!/^\d+$/u.test(id)) throw new Error(`${kind} mit ungültiger ID „${id}“ kann nicht gesendet werden`);
  return id;
}

/** Build the inbox send request; the message is trimmed and dropped when empty. */
export function buildSendRequest(
  target: ShareTarget,
  recipientIds: readonly number[],
  message: string,
): SendItemRequest {
  if (recipientIds.length === 0) throw new Error("Zum Senden fehlt mindestens ein:e Empfänger:in");
  if (recipientIds.length > MAX_RECIPIENTS) {
    throw new Error(`Höchstens ${MAX_RECIPIENTS} Empfänger:innen auf einmal`);
  }
  const summary = shareTargetSummary(target);
  const trimmed = message.trim();
  if (trimmed.length > MESSAGE_MAX_LENGTH) {
    throw new Error(`Die Nachricht ist länger als ${MESSAGE_MAX_LENGTH} Zeichen`);
  }
  const base = {
    recipient_ids: [...recipientIds],
    title: summary.title,
    subtitle: summary.subtitle,
    cover_url: summary.cover,
    message: trimmed.length > 0 ? trimmed : null,
  };
  switch (target.kind) {
    case "track":
      return { ...base, item_type: "track", item_id: String(target.track.id), track: target.track };
    case "album":
      return { ...base, item_type: "album", item_id: numericId(target.albumId, "Album"), track: null };
    case "playlist":
      return { ...base, item_type: "playlist", item_id: numericId(target.playlistId, "Playlist"), track: null };
  }
}

export function inboxKindLabel(type: SharedItemType): string {
  return type === "track" ? "Titel" : type === "album" ? "Album" : "Playlist";
}

/** Route of a sent album or playlist; tracks play in place and have none. */
export function inboxEntryHref(entry: Pick<InboxEntry, "id" | "item_type" | "item_id">): string | null {
  switch (entry.item_type) {
    case "track":
      return null;
    case "album":
      return `/album/${encodeURIComponent(numericId(entry.item_id, "Album"))}`;
    case "playlist":
      return `/playlist/${encodeURIComponent(numericId(entry.item_id, "Playlist"))}`;
  }
}

export function sendSubmitLabel(selected: number): string {
  return selected <= 1 ? "Senden" : `An ${selected} senden`;
}

export function sentToast(sent: number): string {
  return sent === 1 ? "Gesendet." : `An ${sent} Personen gesendet.`;
}

export function unreadLabel(unread: number): string {
  return unread === 1 ? "1 neue Empfehlung" : `${unread} neue Empfehlungen`;
}
