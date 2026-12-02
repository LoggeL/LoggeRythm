import { requestGeneratedOperation } from '../api/generatedOperationClient';
import type { GeneratedApiResponse, HiddenItemInWire } from '../api/generated/contract';
import type { Track } from '../api/types';
import { hideableId } from './ids';

/** „Nicht interessiert": a track or an artist hidden from recommendations. */
export type HiddenKind = 'track' | 'artist';

export interface HiddenItem {
  kind: HiddenKind;
  id: string;
  title: string;
  subtitle: string;
  cover: string | null;
  hidden_at: string;
}

/** What the server stores with a hidden item (display snapshot). */
export interface HiddenTarget {
  kind: HiddenKind;
  id: string;
  title: string;
  subtitle: string;
  cover: string | null;
}

const HIDDEN_KINDS: readonly HiddenKind[] = ['track', 'artist'];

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

function nonEmptyString(value: unknown, path: string): string {
  const parsed = string(value, path);
  if (parsed.trim().length === 0) throw new Error(`${path} must not be empty`);
  return parsed;
}

function nullableString(value: unknown, path: string): string | null {
  if (value === null) return null;
  return string(value, path);
}

function kind(value: unknown, path: string): HiddenKind {
  const parsed = string(value, path);
  if (!HIDDEN_KINDS.includes(parsed as HiddenKind)) {
    throw new Error(`${path} must be one of: ${HIDDEN_KINDS.join(', ')}; got ${JSON.stringify(parsed)}`);
  }
  return parsed as HiddenKind;
}

export function decodeHiddenItem(value: unknown, path = 'HiddenItem'): HiddenItem {
  const source = object(value, path);
  const hiddenAt = nonEmptyString(source.hidden_at, `${path}.hidden_at`);
  if (Number.isNaN(Date.parse(hiddenAt))) {
    throw new Error(`${path}.hidden_at must be an ISO date-time; got ${JSON.stringify(hiddenAt)}`);
  }
  return {
    kind: kind(source.kind, `${path}.kind`),
    id: nonEmptyString(source.id, `${path}.id`),
    title: nonEmptyString(source.title, `${path}.title`),
    subtitle: string(source.subtitle, `${path}.subtitle`),
    cover: nullableString(source.cover, `${path}.cover`),
    hidden_at: hiddenAt,
  };
}

export function decodeHiddenItems(value: unknown): HiddenItem[] {
  if (!Array.isArray(value)) throw new Error('HiddenItems must be an array');
  return value.map((item, index) => decodeHiddenItem(item, `HiddenItems[${index}]`));
}

function decodeNoContent(value: unknown): undefined {
  if (value !== undefined) throw new Error('Expected an empty 204 response');
  return undefined;
}

export function hiddenTrackTarget(track: Track): HiddenTarget {
  const id = hideableId(track.id);
  if (id === null) throw new Error(`Track ${JSON.stringify(track.id)} has no id that can be hidden`);
  if (track.title.trim().length === 0) throw new Error(`Track ${id} has no title to hide it under`);
  return {
    kind: 'track',
    id,
    title: track.title,
    subtitle: track.artist,
    cover: track.cover.trim().length > 0 ? track.cover : null,
  };
}

export function hiddenArtistTarget(track: Track): HiddenTarget {
  const id = hideableId(track.artist_id);
  if (id === null) {
    throw new Error(`Track ${track.id} has no primary artist id that can be hidden`);
  }
  const name = track.artists.find((artist) => String(artist.id) === id)?.name ?? track.artist;
  if (name.trim().length === 0) throw new Error(`Artist ${id} of track ${track.id} has no name`);
  return { kind: 'artist', id, title: name, subtitle: '', cover: null };
}

export async function getHiddenItems(signal?: AbortSignal): Promise<HiddenItem[]> {
  let decoded: HiddenItem[] | null = null;
  await requestGeneratedOperation('list_hidden_api_me_hidden_get', {
    request: {},
    signal,
    decode: (value) => {
      const items = decodeHiddenItems(value);
      decoded = items;
      return items as unknown as GeneratedApiResponse<'list_hidden_api_me_hidden_get'>;
    },
  });
  if (decoded === null) throw new Error('GET /api/me/hidden finished without a decoded body');
  return decoded;
}

export function hideItem(target: HiddenTarget): Promise<void> {
  const body: HiddenItemInWire = {
    title: target.title,
    subtitle: target.subtitle,
    cover: target.cover,
  };
  return requestGeneratedOperation('hide_item_api_me_hidden__kind___item_id__put', {
    request: { path: { kind: target.kind, item_id: target.id }, body },
    decode: decodeNoContent,
  });
}

export function unhideItem(kind: HiddenKind, id: string): Promise<void> {
  return requestGeneratedOperation('unhide_item_api_me_hidden__kind___item_id__delete', {
    request: { path: { kind, item_id: id } },
    decode: decodeNoContent,
  });
}
