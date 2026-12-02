import { ApiError } from '../api/error';

/*
 * Pure „Angeheftet“ model: types, decoders and list helpers. No API client
 * imports, so presentational components can use it without the network layer.
 */

/** „Angeheftet“: what the Library can pin to its top. */
export const LIBRARY_PIN_KINDS = ['playlist', 'folder', 'album', 'artist', 'liked'] as const;
export type LibraryPinKind = (typeof LIBRARY_PIN_KINDS)[number];

/** Mirrors the server limit (`MAX_LIBRARY_PINS`). */
export const MAX_LIBRARY_PINS = 8;
/** The fixed `item_id` of the liked-tracks collection. */
export const LIKED_PIN_ITEM_ID = 'liked';

export interface LibraryPinRef {
  kind: LibraryPinKind;
  item_id: string;
}

/** Display snapshot the server resolves for a pinned item. */
export interface LibraryPinSnapshot {
  title: string;
  /** Playlist owner or album artist; empty for folders, artists and liked. */
  subtitle: string;
  cover: string | null;
  /** Tracks (playlist, album, liked) or playlists (folder); null for artists. */
  item_count: number | null;
}

export interface LibraryPin extends LibraryPinRef, LibraryPinSnapshot {
  position: number;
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

function nonNegativeInteger(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${path} must be a non-negative integer`);
  }
  return value;
}

function pinKind(value: unknown, path: string): LibraryPinKind {
  if (typeof value !== 'string' || !(LIBRARY_PIN_KINDS as readonly string[]).includes(value)) {
    throw new Error(`${path} must be one of ${LIBRARY_PIN_KINDS.join(', ')}, got ${JSON.stringify(value)}`);
  }
  return value as LibraryPinKind;
}

/** Validates a ref before it reaches a URL path; ids are numeric except `liked`. */
export function libraryPinRef(kind: LibraryPinKind, itemId: string | number): LibraryPinRef {
  const item_id = String(itemId).trim();
  if (kind === 'liked') {
    if (item_id !== LIKED_PIN_ITEM_ID) {
      throw new Error(`The liked pin must use item_id "${LIKED_PIN_ITEM_ID}", got ${JSON.stringify(itemId)}`);
    }
  } else if (!/^\d{1,32}$/.test(item_id)) {
    throw new Error(`A ${kind} pin needs a numeric id, got ${JSON.stringify(itemId)}`);
  }
  return { kind, item_id };
}

export function libraryPinKey(ref: LibraryPinRef): string {
  return `${ref.kind}:${ref.item_id}`;
}

function sameRef(left: LibraryPinRef, right: LibraryPinRef): boolean {
  return left.kind === right.kind && left.item_id === right.item_id;
}

export function decodeLibraryPin(value: unknown, path = 'LibraryPin'): LibraryPin {
  const raw = object(value, path);
  const cover = raw.cover ?? null;
  const itemCount = raw.item_count ?? null;
  return {
    kind: pinKind(raw.kind, `${path}.kind`),
    item_id: string(raw.item_id, `${path}.item_id`),
    position: nonNegativeInteger(raw.position, `${path}.position`),
    title: string(raw.title, `${path}.title`),
    subtitle: string(raw.subtitle, `${path}.subtitle`),
    cover: cover === null ? null : string(cover, `${path}.cover`),
    item_count: itemCount === null ? null : nonNegativeInteger(itemCount, `${path}.item_count`),
  };
}

export function decodeLibraryPins(value: unknown): LibraryPin[] {
  if (!Array.isArray(value)) throw new Error('LibraryPin[] must be an array');
  return value.map((item, index) => decodeLibraryPin(item, `LibraryPin[${index}]`));
}

// ---------------------------------------------------------------- model

/** Pins in display order (position, then their list order for ties). */
export function orderedLibraryPins(pins: readonly LibraryPin[]): LibraryPin[] {
  return pins
    .map((pin, index) => ({ pin, index }))
    .sort((left, right) => left.pin.position - right.pin.position || left.index - right.index)
    .map(({ pin }) => pin);
}

export function isLibraryItemPinned(
  pins: readonly LibraryPinRef[] | undefined,
  ref: LibraryPinRef,
): boolean {
  return pins?.some((pin) => sameRef(pin, ref)) === true;
}

/** Keys of every pinned item of one kind, for the pin glyph on Library rows. */
export function pinnedItemIds(
  pins: readonly LibraryPinRef[] | undefined,
  kind: LibraryPinKind,
): ReadonlySet<string> {
  return new Set((pins ?? []).filter((pin) => pin.kind === kind).map((pin) => pin.item_id));
}

/** Whether pinning `ref` would exceed the limit (re-pinning is always allowed). */
export function libraryPinLimitReached(
  pins: readonly LibraryPinRef[],
  ref: LibraryPinRef,
): boolean {
  return !isLibraryItemPinned(pins, ref) && pins.length >= MAX_LIBRARY_PINS;
}

function renumbered(pins: readonly LibraryPin[]): LibraryPin[] {
  return pins.map((pin, position) => (pin.position === position ? pin : { ...pin, position }));
}

/**
 * The optimistic list after a pin/unpin: a new pin goes to the end (like the
 * server); pinning beyond the limit leaves the list unchanged so the server's
 * 409 decides.
 */
export function withLibraryPinToggled(
  current: readonly LibraryPin[],
  ref: LibraryPinRef,
  nextPinned: boolean,
  snapshot: LibraryPinSnapshot,
): LibraryPin[] {
  const ordered = orderedLibraryPins(current);
  if (!nextPinned) return renumbered(ordered.filter((pin) => !sameRef(pin, ref)));
  if (isLibraryItemPinned(ordered, ref) || libraryPinLimitReached(ordered, ref)) return ordered;
  return renumbered([...ordered, { ...ref, ...snapshot, position: ordered.length }]);
}

/** Applies a complete new order; anything but the same set is a programming error. */
export function withLibraryPinsOrdered(
  current: readonly LibraryPin[],
  order: readonly LibraryPinRef[],
): LibraryPin[] {
  const byKey = new Map(current.map((pin) => [libraryPinKey(pin), pin]));
  const seen = new Set<string>();
  const next = order.map((ref) => {
    const key = libraryPinKey(ref);
    const pin = byKey.get(key);
    if (pin === undefined || seen.has(key)) {
      throw new Error(`Pin order must list every current pin exactly once; bad entry ${key}`);
    }
    seen.add(key);
    return pin;
  });
  if (next.length !== current.length) {
    throw new Error(`Pin order lists ${next.length} pins, but ${current.length} are pinned`);
  }
  return renumbered(next);
}

/**
 * The text shown for a failed pin action: the server's own message for 409
 * (limit, stale order) and 404 (target gone) verbatim, else `fallback`.
 */
export function libraryPinFailureMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
    let detail: unknown;
    try {
      detail = (JSON.parse(error.body) as { detail?: unknown }).detail;
    } catch {
      detail = undefined;
    }
    if (typeof detail === 'string' && detail.trim().length > 0) return detail;
  }
  return fallback;
}
