/**
 * Account follows / friends wire decoders (`/api/me/friends`,
 * `/api/users/{id}/follow`). Decoders throw on any unexpected shape so a
 * contract drift surfaces loudly instead of rendering placeholder rows.
 */

import { sendToFriendStrings } from "./sendToFriendStrings";

export interface SocialUser {
  id: number;
  display_name: string | null;
  avatar_url: string | null;
}

export interface Friend extends SocialUser {
  following: boolean;
  follows_you: boolean;
}

/**
 * React Query root for account friends/follows. Not persisted (always fetched
 * fresh) and account-private: `lib/queryPersistence` removes it on logout and
 * account change.
 */
export const SOCIAL_QUERY_ROOT = "social-friends-inbox";
export const socialKeys = {
  root: [SOCIAL_QUERY_ROOT] as const,
  friends: [SOCIAL_QUERY_ROOT, "friends"] as const,
};

type JsonObject = Record<string, unknown>;

function object(value: unknown, path: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(sendToFriendStrings.mustBeObject(path));
  }
  return value as JsonObject;
}

function string(value: unknown, path: string): string {
  if (typeof value !== "string") throw new Error(sendToFriendStrings.mustBeText(path));
  return value;
}

function optionalString(value: unknown, path: string): string | null {
  return value === undefined || value === null ? null : string(value, path);
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") throw new Error(sendToFriendStrings.mustBeBoolean(path));
  return value;
}

function positiveId(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(sendToFriendStrings.mustBeAccountId(path));
  }
  return value;
}

function array<T>(value: unknown, path: string, decode: (item: unknown, path: string) => T): T[] {
  if (!Array.isArray(value)) throw new Error(sendToFriendStrings.mustBeList(path));
  return value.map((item, index) => decode(item, `${path}[${index}]`));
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
