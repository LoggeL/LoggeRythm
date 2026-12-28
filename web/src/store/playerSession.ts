import type { Track } from "@/types";
import { assertStoredTracks } from "./player";
import type { QueueOrigin } from "./queuePolicy";

/**
 * Listening session kept across reloads: the queue, the active entry and the
 * playhead. It is written once when the page is left (not on every playhead
 * tick) and read once when the player mounts. Preferences such as volume,
 * repeat and the open panels live in the store's own `sf_player` entry.
 */
export const PLAYER_SESSION_KEY = "sf_player_session";
const PLAYER_SESSION_VERSION = 1;

export interface PlayerSessionSnapshot {
  version: typeof PLAYER_SESSION_VERSION;
  /** Owner of the session; another account never inherits it. */
  userId: string;
  queue: Track[];
  origins: QueueOrigin[];
  originalQueue: Track[];
  originalOrigins: QueueOrigin[];
  /** Position in the live queue of each canonical occurrence. Absent on older v1 snapshots. */
  originalIndexes?: number[];
  queueContext: string | null;
  index: number;
  currentTime: number;
  shuffle: boolean;
  radioActive: boolean;
  radioStation?: string | null;
}

/** The slice of the player store a snapshot is taken from. */
export interface PlayerSessionSource {
  queue: Track[];
  origins: QueueOrigin[];
  originalQueue: Track[];
  originalOrigins: QueueOrigin[];
  queueContext: string | null;
  index: number;
  currentTime: number;
  shuffle: boolean;
  radioActive: boolean;
  radioStation?: string | null;
  partyBridge: object | null;
  remoteBridge?: object | null;
}

/**
 * Snapshot of the current session, or `null` while a party or remote Connect
 * device owns the queue: that queue is server/remote state.
 */
export function capturePlayerSession(
  state: PlayerSessionSource,
  userId: string,
): PlayerSessionSnapshot | null {
  if (state.partyBridge || state.remoteBridge) return null;
  const liveIndexes = new Map(state.queue.map((track, i) => [track, i]));
  const originalIndexes = state.originalQueue.map((track, i) => {
    const index = liveIndexes.get(track);
    if (index === undefined) throw invalid(`"originalQueue" enthält an Position ${i + 1} einen unbekannten Eintrag.`);
    return index;
  });
  if (new Set(originalIndexes).size !== state.queue.length || originalIndexes.length !== state.queue.length) {
    throw invalid('"originalQueue" muss jeden Eintrag aus "queue" genau einmal enthalten.');
  }
  return {
    version: PLAYER_SESSION_VERSION,
    userId,
    queue: state.queue,
    origins: state.origins,
    originalQueue: state.originalQueue,
    originalOrigins: state.originalOrigins,
    originalIndexes,
    queueContext: state.queueContext,
    index: state.index,
    currentTime: state.currentTime,
    shuffle: state.shuffle,
    radioActive: state.radioActive,
    ...(state.radioActive && state.radioStation ? { radioStation: state.radioStation } : {}),
  };
}

function invalid(detail: string): Error {
  return new Error(`Lokale Daten "${PLAYER_SESSION_KEY}": ${detail}`);
}

function assertOrigins(
  field: string,
  value: unknown,
  length: number,
): asserts value is QueueOrigin[] {
  if (
    !Array.isArray(value) ||
    value.length !== length ||
    value.some((origin) => origin !== "manual" && origin !== "context")
  ) {
    throw invalid(`"${field}" muss ${length} Einträge mit "manual" oder "context" enthalten.`);
  }
}

/**
 * `queue` and `originalQueue` are two orders of the same entries, and the queue
 * engine tells entries apart by object identity. JSON writes every entry once
 * per list, so reading has to join the two copies again. Recorded positions
 * identify exact occurrences even when repeated tracks have identical metadata.
 */
function joinOriginalQueue(
  queue: Track[],
  origins: QueueOrigin[],
  originalQueue: Track[],
  originalOrigins: QueueOrigin[],
  originalIndexes: unknown,
): Pick<PlayerSessionSnapshot, "originalQueue" | "originalIndexes"> {
  if (originalQueue.length !== queue.length) {
    throw invalid(`"originalQueue" hat ${originalQueue.length} Titel, "queue" hat ${queue.length}.`);
  }
  if (originalIndexes !== undefined) {
    if (
      !Array.isArray(originalIndexes) ||
      originalIndexes.length !== queue.length ||
      new Set(originalIndexes).size !== queue.length ||
      originalIndexes.some(i => !Number.isInteger(i) || i < 0 || i >= queue.length)
    ) {
      throw invalid('"originalQueue" braucht in "originalIndexes" jede Position der Warteschlange genau einmal.');
    }
    const joined = originalIndexes.map((i, position) => {
      if (JSON.stringify(queue[i]) !== JSON.stringify(originalQueue[position])) {
        throw invalid(`"originalQueue" stimmt an Position ${position + 1} nicht mit "originalIndexes" überein.`);
      }
      return queue[i];
    });
    return { originalQueue: joined, originalIndexes };
  }

  // Older v1 snapshots stored just the two lists. Match identical songs by
  // origin first, since a manual copy can precede its shuffled playlist entry.
  function contextFirst(values: QueueOrigin[]): number[] {
    const context: number[] = [];
    const manual: number[] = [];
    values.forEach((value, i) => (value === "context" ? context : manual).push(i));
    return context.concat(manual);
  }
  const unclaimed = new Map<string, Track[]>();
  for (const position of contextFirst(origins)) {
    const track = queue[position];
    const key = JSON.stringify(track);
    const copies = unclaimed.get(key);
    if (copies) copies.push(track);
    else unclaimed.set(key, [track]);
  }
  const joined = new Array<Track>(originalQueue.length);
  for (const position of contextFirst(originalOrigins)) {
    const entry = unclaimed.get(JSON.stringify(originalQueue[position]))?.shift();
    if (!entry) {
      throw invalid(`"originalQueue" enthält an Position ${position + 1} einen Titel, der in "queue" fehlt.`);
    }
    joined[position] = entry;
  }
  return { originalQueue: joined };
}

/** Validates a stored snapshot. Corrupt data throws; it is never repaired or ignored. */
export function parsePlayerSession(value: unknown): PlayerSessionSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw invalid("Ein Sitzungsobjekt wurde erwartet.");
  }
  const raw = value as Record<string, unknown>;
  if (raw.version !== PLAYER_SESSION_VERSION) {
    throw invalid(`Version ${PLAYER_SESSION_VERSION} wurde erwartet, gefunden: ${JSON.stringify(raw.version)}.`);
  }
  if (typeof raw.userId !== "string" || raw.userId === "") {
    throw invalid('"userId" muss eine nicht leere Zeichenkette sein.');
  }
  const { queue, origins, originalQueue, originalOrigins, queueContext, index, currentTime, shuffle, radioActive } = raw;
  assertStoredTracks(`${PLAYER_SESSION_KEY}.queue`, queue, "Eine Titelliste");
  assertStoredTracks(`${PLAYER_SESSION_KEY}.originalQueue`, originalQueue, "Eine Titelliste");
  assertOrigins("origins", origins, queue.length);
  assertOrigins("originalOrigins", originalOrigins, originalQueue.length);
  if (queueContext !== null && typeof queueContext !== "string") {
    throw invalid('"queueContext" muss eine Zeichenkette oder null sein.');
  }
  if (typeof index !== "number" || !Number.isInteger(index) || index < -1 || index >= queue.length) {
    throw invalid(`"index" ${JSON.stringify(index)} liegt außerhalb einer Warteschlange mit ${queue.length} Titeln.`);
  }
  if (typeof currentTime !== "number" || !Number.isFinite(currentTime) || currentTime < 0) {
    throw invalid(`"currentTime" muss eine nicht negative Zahl sein, gefunden: ${JSON.stringify(currentTime)}.`);
  }
  const station = raw.radioStation;
  if (station != null && (typeof station !== "string" || !station.startsWith("/radio/") || !radioActive)) {
    throw invalid('Die gespeicherte Radiostation ist ungültig.');
  }
  if (typeof shuffle !== "boolean" || typeof radioActive !== "boolean") {
    throw invalid('"shuffle" und "radioActive" müssen Wahrheitswerte sein.');
  }
  return {
    version: PLAYER_SESSION_VERSION,
    userId: raw.userId,
    queue,
    origins,
    ...joinOriginalQueue(queue, origins, originalQueue, originalOrigins, raw.originalIndexes),
    originalOrigins,
    queueContext,
    index,
    currentTime,
    shuffle,
    radioActive,
    ...(station ? { radioStation: station } : {}),
  };
}

/**
 * Store patch that brings a snapshot back. Playback stays paused (a reload has
 * no user gesture to start audio with) and the engine seeks to the playhead.
 */
export function restoredPlayerState(snapshot: PlayerSessionSnapshot) {
  const active = snapshot.index >= 0;
  return {
    queue: snapshot.queue,
    origins: snapshot.origins,
    originalQueue: snapshot.originalQueue,
    originalOrigins: snapshot.originalOrigins,
    queueContext: snapshot.queueContext,
    index: snapshot.index,
    shuffle: snapshot.shuffle,
    radioActive: snapshot.radioActive,
    radioStation: snapshot.radioStation ?? null,
    isPlaying: false,
    isBuffering: false,
    error: null,
    currentTime: active ? snapshot.currentTime : 0,
    duration: active ? snapshot.queue[snapshot.index].duration_sec : 0,
    seekTo: active ? snapshot.currentTime : null,
    partyQueueItemIds: [] as number[],
    transition: null,
    lastTransitionEnd: null,
  };
}
