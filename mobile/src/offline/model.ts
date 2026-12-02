import type { Playlist, PlaylistCollaboratorUser, Track } from '../api/types';
import { decodePlaylistCollaboratorUser, decodeTrack } from '../api/decoders';
import { withoutUntrustedLoudness } from '../player/loudness';

/**
 * v3: written after the Deezer GAIN fix. v2 manifests were written by app versions that stored
 * the raw Deezer loudness in `loudness_gain_db`; they are migrated on read (untrusted loudness
 * is dropped, every download is kept) and written back as v3.
 */
export const OFFLINE_MANIFEST_VERSION = 3 as const;
const PRE_LOUDNESS_FIX_MANIFEST_VERSION = 2;

const FAILURE_CODE = /^[a-z][a-z0-9-]{1,63}$/;

/** Optional wire fields of a Track that the strict offline track shape accepts. */
const OPTIONAL_LOUDNESS_KEYS = ['loudness_gain_db', 'loudness_lufs', 'loudness_peak'] as const;

export type OfflinePlaylistStatus = 'complete' | 'partial';

/** One source occurrence. `position` makes repeated track IDs unambiguous. */
export interface OfflineSourceTrackOccurrence {
  position: number;
  track: Track;
}

export interface OfflineTrackFailure {
  trackId: string;
  code: string;
  retryable: boolean;
  failedAt: string;
}

export interface OfflineTrackFailureInput {
  trackId: string;
  code: string;
  retryable: boolean;
}

export interface OfflineTrackEntry {
  track: Track;
  fileName: string;
  sizeBytes: number;
  ownerPlaylistIds: string[];
  /** Keeps the file independently of every downloaded playlist reference. */
  individualDownload: boolean;
  /**
   * Owned by "Lieblingstitel automatisch offline". Present only when true so manifests written
   * before the feature keep their exact shape. Never implies an explicit user download.
   */
  likedAutoDownload?: true;
  /**
   * Owned by "Mixe offline halten" (the "Für dich" mixes). Present only when true, like
   * `likedAutoDownload`. Never implies an explicit user download.
   */
  mixAutoDownload?: true;
  downloadedAt: string;
}

/** True when any owner (playlist, explicit, liked-auto or mix-auto) still keeps the file. */
export function offlineTrackHasOwner(entry: OfflineTrackEntry): boolean {
  return entry.ownerPlaylistIds.length > 0
    || entry.individualDownload
    || entry.likedAutoDownload === true
    || entry.mixAutoDownload === true;
}

export interface OfflinePlaylistEntry {
  id: string;
  name: string;
  description: string | null;
  cover_url: string | null;
  is_public: boolean;
  is_owner: boolean;
  owner_name: string | null;
  /** Optional v2-compatible collaboration metadata (absent on manifests written before collaborative playlists). */
  owner_id?: number | null;
  owner_avatar_url?: string | null;
  is_collaborative?: boolean;
  is_collaborator?: boolean;
  collaborator_count?: number;
  /**
   * Blend metadata for the avatar cover. Absent on manifests written before
   * blends were flagged; when present, both keys are present together.
   */
  is_blend?: boolean;
  blend_members?: PlaylistCollaboratorUser[];
  /**
   * The exact, ordered source IDs are the authoritative snapshot version.
   * Do not replace this array in place when the remote playlist changes.
   */
  sourceTrackIds: string[];
  /** Exact source metadata aligned one-to-one with `sourceTrackIds`. */
  sourceTracks: OfflineSourceTrackOccurrence[];
  status: OfflinePlaylistStatus;
  failures: OfflineTrackFailure[];
  completedAt: string | null;
  updatedAt: string;
}

export interface OfflineManifest {
  version: typeof OFFLINE_MANIFEST_VERSION;
  scope: string;
  tracks: Record<string, OfflineTrackEntry>;
  playlists: Record<string, OfflinePlaylistEntry>;
}

export interface OfflineReconciliationEvidence {
  invalidTrackIds?: readonly string[];
  interruptedTrackIds?: readonly string[];
}

export interface OfflinePlaylistView extends OfflinePlaylistEntry {
  downloadedOccurrences: number;
  failedOccurrences: number;
  pendingOccurrences: number;
  totalOccurrences: number;
  sizeBytes: number;
  failedTrackIds: string[];
  pendingTrackIds: string[];
}

// Blend metadata is required on every new download source so snapshots written
// by this app version always carry it; only legacy manifests may lack it.
type OfflinePlaylistSource = Pick<Playlist, 'id' | 'name' | 'tracks' | 'is_blend' | 'blend_members'>
  & Partial<Pick<
    Playlist,
    | 'description'
    | 'cover_url'
    | 'is_public'
    | 'is_owner'
    | 'owner_name'
    | 'owner_id'
    | 'owner_avatar_url'
    | 'is_collaborative'
    | 'is_collaborator'
    | 'collaborator_count'
  >>;

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function exactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  label: string,
): void {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    throw new Error(`${label} has unexpected fields`);
  }
}

function nonEmpty(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value.trim();
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`);
  return value;
}

function nullableString(value: unknown, label: string): string | null {
  return value === null ? null : string(value, label);
}

function boolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean`);
  return value;
}

/** Deezer identities are positive decimal path segments in every supported source. */
export function offlineTrackId(value: unknown): string {
  const id = nonEmpty(value, 'Offline track id');
  if (!/^[1-9][0-9]{0,31}$/.test(id)) {
    throw new Error('Offline track id must be a positive decimal Deezer id');
  }
  return id;
}

export function offlinePlaylistId(value: unknown): string {
  const id = nonEmpty(String(value), 'Offline playlist id');
  if (!/^[0-9]{1,16}$/.test(id) || /^0+$/.test(id)) {
    throw new Error('Offline playlist id must be a positive decimal id');
  }
  return id;
}

export function offlineTrackFileName(trackId: unknown): string {
  return `${offlineTrackId(trackId)}.mp3`;
}

export function offlineManifestStorageKey(accountScope: string): string {
  return `lr.offline-downloads.v2:${encodeURIComponent(nonEmpty(accountScope, 'Offline account scope'))}`;
}

export function createEmptyOfflineManifest(accountScope: string): OfflineManifest {
  return {
    version: OFFLINE_MANIFEST_VERSION,
    scope: nonEmpty(accountScope, 'Offline account scope'),
    tracks: {},
    playlists: {},
  };
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function requireUnique(values: readonly string[], label: string): string[] {
  if (new Set(values).size !== values.length) throw new Error(`${label} must not contain duplicates`);
  return [...values];
}

function isoTimestamp(value: unknown, label: string): string {
  const timestamp = nonEmpty(value, label);
  const epoch = Date.parse(timestamp);
  if (Number.isNaN(epoch) || new Date(epoch).toISOString() !== timestamp) {
    throw new Error(`${label} must be a canonical ISO timestamp`);
  }
  return timestamp;
}

function positiveSize(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive byte count`);
  }
  return value;
}

function nonNegativeInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer`);
  }
  return value;
}

function failureCode(value: unknown, label: string): string {
  const code = nonEmpty(value, label);
  if (!FAILURE_CODE.test(code)) throw new Error(`${label} is invalid`);
  return code;
}

function decodeStrictTrack(value: unknown, label: string): Track {
  const record = object(value, label);
  const keys = [
    'id',
    'title',
    'artist',
    'artist_id',
    'artists',
    'album',
    'album_id',
    'cover',
    'duration_sec',
    'preview_url',
    'rank',
    'release_date',
  ];
  // Offline manifest v2 predates stable playlist-entry identity and track attribution.
  // Preserve them for new playlist snapshots while continuing to decode legacy manifests.
  if ('playlist_entry_id' in record) keys.push('playlist_entry_id');
  if ('added_by' in record) keys.push('added_by');
  if ('added_at' in record) keys.push('added_at');
  // The API serialises the loudness fields on every track (usually as null),
  // so a live track always carries them while manifests written before they
  // were accepted do not. Keep them when present: offline playback derives its
  // loudness normalization from them. `decodeTrack` validates their values.
  for (const key of OPTIONAL_LOUDNESS_KEYS) {
    if (key in record) keys.push(key);
  }
  exactKeys(record, keys, label);
  if (!Array.isArray(record.artists)) throw new Error(`${label}.artists must be an array`);
  record.artists.forEach((artist, index) => {
    exactKeys(object(artist, `${label}.artists[${index}]`), ['id', 'name'], `${label}.artists[${index}]`);
  });
  if ('added_by' in record && record.added_by !== null) {
    exactKeys(
      object(record.added_by, `${label}.added_by`),
      ['id', 'display_name', 'avatar_url'],
      `${label}.added_by`,
    );
  }
  const track = decodeTrack(record, label);
  offlineTrackId(track.id);
  return track;
}

/**
 * Strictly validate a track for offline storage. Callers that download first
 * and record afterwards use this to fail before any audio reaches the disk.
 */
export function validateOfflineTrack(value: Track, label: string): Track {
  return decodeStrictTrack(value, label);
}

function tracksEqual(left: Track, right: Track): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function decodeFailure(value: unknown, label: string): OfflineTrackFailure {
  const record = object(value, label);
  exactKeys(record, ['trackId', 'code', 'retryable', 'failedAt'], label);
  return {
    trackId: offlineTrackId(record.trackId),
    code: failureCode(record.code, `${label} code`),
    retryable: boolean(record.retryable, `${label} retryable`),
    failedAt: isoTimestamp(record.failedAt, `${label} timestamp`),
  };
}

function decodeFailureInput(value: unknown, label: string): OfflineTrackFailureInput {
  const record = object(value, label);
  exactKeys(record, ['trackId', 'code', 'retryable'], label);
  return {
    trackId: offlineTrackId(record.trackId),
    code: failureCode(record.code, `${label} code`),
    retryable: boolean(record.retryable, `${label} retryable`),
  };
}

function decodeTrackEntry(key: string, value: unknown): OfflineTrackEntry {
  const record = object(value, `Offline track ${key}`);
  const legacyKeys = ['track', 'fileName', 'sizeBytes', 'ownerPlaylistIds', 'downloadedAt'];
  exactKeys(
    record,
    [
      ...legacyKeys,
      ...('individualDownload' in record ? ['individualDownload'] : []),
      ...('likedAutoDownload' in record ? ['likedAutoDownload'] : []),
      ...('mixAutoDownload' in record ? ['mixAutoDownload'] : []),
    ],
    `Offline track ${key}`,
  );
  const track = decodeStrictTrack(record.track, `Offline track ${key} metadata`);
  const id = offlineTrackId(track.id);
  if (id !== key) throw new Error(`Offline track key ${key} does not match its payload`);
  const fileName = nonEmpty(record.fileName, `Offline track ${key} file`);
  if (fileName !== offlineTrackFileName(id)) {
    throw new Error(`Offline track ${key} has an unsafe file name`);
  }
  if (!Array.isArray(record.ownerPlaylistIds)) {
    throw new Error(`Offline track ${key} owners must be an array`);
  }
  const ownerPlaylistIds = requireUnique(
    record.ownerPlaylistIds.map((owner) => offlinePlaylistId(owner)),
    `Offline track ${key} owners`,
  );
  const individualDownload = 'individualDownload' in record
    ? boolean(record.individualDownload, `Offline track ${key} individual ownership`)
    : false;
  const likedAutoDownload = 'likedAutoDownload' in record
    ? boolean(record.likedAutoDownload, `Offline track ${key} liked-auto ownership`)
    : false;
  const mixAutoDownload = 'mixAutoDownload' in record
    ? boolean(record.mixAutoDownload, `Offline track ${key} mix-auto ownership`)
    : false;
  if (ownerPlaylistIds.length === 0 && !individualDownload && !likedAutoDownload && !mixAutoDownload) {
    throw new Error(
      `Offline track ${key} must have an individual, liked-auto, mix-auto or playlist owner`,
    );
  }
  return {
    track,
    fileName,
    sizeBytes: positiveSize(record.sizeBytes, `Offline track ${key} size`),
    ownerPlaylistIds,
    individualDownload,
    ...(likedAutoDownload ? { likedAutoDownload: true as const } : {}),
    ...(mixAutoDownload ? { mixAutoDownload: true as const } : {}),
    downloadedAt: isoTimestamp(record.downloadedAt, `Offline track ${key} timestamp`),
  };
}

const OPTIONAL_PLAYLIST_COLLAB_KEYS = [
  'owner_id',
  'owner_avatar_url',
  'is_collaborative',
  'is_collaborator',
  'collaborator_count',
  'is_blend',
  'blend_members',
] as const;

/**
 * Strictly decodes a blend flag + member list pair with the same invariants as
 * the API decoder: members match the flag, the owner comes first and the
 * partner is someone else.
 */
function decodeBlendSnapshot(
  isBlendValue: unknown,
  membersValue: unknown,
  ownerId: number | null | undefined,
  label: string,
): { is_blend: boolean; blend_members: PlaylistCollaboratorUser[] } {
  const isBlend = boolean(isBlendValue, `${label} blend flag`);
  if (!Array.isArray(membersValue)) {
    throw new Error(`${label} blend members must be an array`);
  }
  const members = membersValue.map((member, index) =>
    decodePlaylistCollaboratorUser(member, `${label} blend member ${index}`));
  if (!isBlend && members.length !== 0) {
    throw new Error(`${label} is not a blend but lists blend members`);
  }
  if (isBlend && (members.length < 1 || members.length > 2)) {
    throw new Error(`${label} blend must list the owner and at most one partner`);
  }
  if (isBlend) {
    if (ownerId === undefined || ownerId === null) {
      throw new Error(`${label} blend has no owner id`);
    }
    if (members[0].id !== ownerId) {
      throw new Error(`${label} blend member 0 must be the playlist owner ${ownerId}`);
    }
    if (members.length === 2 && members[1].id === ownerId) {
      throw new Error(`${label} blend member 1 must differ from the playlist owner`);
    }
  }
  return { is_blend: isBlend, blend_members: members };
}

function assertBlendKeysPaired(hasFlag: boolean, hasMembers: boolean, label: string): void {
  if (hasFlag !== hasMembers) {
    throw new Error(`${label} must carry is_blend and blend_members together`);
  }
}

function decodePlaylistEntry(key: string, value: unknown): OfflinePlaylistEntry {
  const record = object(value, `Offline playlist ${key}`);
  const expectedKeys: string[] = [
    'id',
    'name',
    'description',
    'cover_url',
    'is_public',
    'is_owner',
    'owner_name',
    'sourceTrackIds',
    'sourceTracks',
    'status',
    'failures',
    'completedAt',
    'updatedAt',
  ];
  for (const optionalKey of OPTIONAL_PLAYLIST_COLLAB_KEYS) {
    if (optionalKey in record) expectedKeys.push(optionalKey);
  }
  exactKeys(record, expectedKeys, `Offline playlist ${key}`);
  const id = offlinePlaylistId(record.id);
  if (id !== key) throw new Error(`Offline playlist key ${key} does not match its payload`);
  if (!Array.isArray(record.sourceTrackIds) || record.sourceTrackIds.length === 0) {
    throw new Error(`Offline playlist ${key} must contain source tracks`);
  }
  const sourceTrackIds = record.sourceTrackIds.map(offlineTrackId);
  if (!Array.isArray(record.sourceTracks) || record.sourceTracks.length !== sourceTrackIds.length) {
    throw new Error(`Offline playlist ${key} source metadata is not occurrence-aligned`);
  }
  const sourceTracks = record.sourceTracks.map((value, index) => {
    const occurrence = object(value, `Offline playlist ${key} occurrence ${index}`);
    exactKeys(
      occurrence,
      ['position', 'track'],
      `Offline playlist ${key} occurrence ${index}`,
    );
    const position = nonNegativeInteger(
      occurrence.position,
      `Offline playlist ${key} occurrence ${index} position`,
    );
    if (position !== index) {
      throw new Error(`Offline playlist ${key} source occurrence order is invalid`);
    }
    const track = decodeStrictTrack(
      occurrence.track,
      `Offline playlist ${key} occurrence ${index} track`,
    );
    if (offlineTrackId(track.id) !== sourceTrackIds[index]) {
      throw new Error(`Offline playlist ${key} source metadata does not match its ordered IDs`);
    }
    return { position, track };
  });
  if (!Array.isArray(record.failures)) {
    throw new Error(`Offline playlist ${key} failures must be an array`);
  }
  const failures = record.failures.map((failure, index) =>
    decodeFailure(failure, `Offline playlist ${key} failure ${index}`));
  requireUnique(failures.map((failure) => failure.trackId), `Offline playlist ${key} failures`);
  const expectedIds = new Set(sourceTrackIds);
  if (failures.some((failure) => !expectedIds.has(failure.trackId))) {
    throw new Error(`Offline playlist ${key} has an unrelated failed track`);
  }
  const status = record.status;
  if (status !== 'complete' && status !== 'partial') {
    throw new Error(`Offline playlist ${key} has an invalid status`);
  }
  const completedAt = record.completedAt;
  if (status === 'complete' && typeof completedAt !== 'string') {
    throw new Error(`Complete offline playlist ${key} needs a completion timestamp`);
  }
  if (status === 'partial' && completedAt !== null) {
    throw new Error(`Partial offline playlist ${key} cannot be marked complete`);
  }
  if (status === 'complete' && failures.length > 0) {
    throw new Error(`Complete offline playlist ${key} cannot contain failures`);
  }
  const entry: OfflinePlaylistEntry = {
    id,
    name: nonEmpty(record.name, `Offline playlist ${key} name`),
    description: nullableString(record.description, `Offline playlist ${key} description`),
    cover_url: nullableString(record.cover_url, `Offline playlist ${key} cover`),
    is_public: boolean(record.is_public, `Offline playlist ${key} visibility`),
    is_owner: boolean(record.is_owner, `Offline playlist ${key} ownership`),
    owner_name: nullableString(record.owner_name, `Offline playlist ${key} owner name`),
    sourceTrackIds,
    sourceTracks,
    status,
    failures,
    completedAt:
      completedAt === null ? null : isoTimestamp(completedAt, `Offline playlist ${key} completion`),
    updatedAt: isoTimestamp(record.updatedAt, `Offline playlist ${key} update`),
  };
  if ('owner_id' in record) {
    entry.owner_id = record.owner_id === null
      ? null
      : nonNegativeInteger(record.owner_id, `Offline playlist ${key} owner id`);
  }
  if ('owner_avatar_url' in record) {
    entry.owner_avatar_url = nullableString(
      record.owner_avatar_url,
      `Offline playlist ${key} owner avatar`,
    );
  }
  if ('is_collaborative' in record) {
    entry.is_collaborative = boolean(
      record.is_collaborative,
      `Offline playlist ${key} collaborative flag`,
    );
  }
  if ('is_collaborator' in record) {
    entry.is_collaborator = boolean(
      record.is_collaborator,
      `Offline playlist ${key} collaborator flag`,
    );
  }
  if ('collaborator_count' in record) {
    entry.collaborator_count = nonNegativeInteger(
      record.collaborator_count,
      `Offline playlist ${key} collaborator count`,
    );
  }
  assertBlendKeysPaired(
    'is_blend' in record,
    'blend_members' in record,
    `Offline playlist ${key}`,
  );
  if ('is_blend' in record) {
    Object.assign(
      entry,
      decodeBlendSnapshot(
        record.is_blend,
        record.blend_members,
        entry.owner_id,
        `Offline playlist ${key}`,
      ),
    );
  }
  return entry;
}

/** Offline playback derives normalization from these copies, so pre-fix values must go. */
function withoutPreFixTrackLoudness(entry: OfflineTrackEntry): OfflineTrackEntry {
  return { ...entry, track: withoutUntrustedLoudness(entry.track) };
}

function withoutPreFixPlaylistLoudness(entry: OfflinePlaylistEntry): OfflinePlaylistEntry {
  return {
    ...entry,
    sourceTracks: entry.sourceTracks.map((occurrence) => ({
      ...occurrence,
      track: withoutUntrustedLoudness(occurrence.track),
    })),
  };
}

export function decodeOfflineManifest(raw: string | null, expectedScope: string): OfflineManifest {
  const scope = nonEmpty(expectedScope, 'Offline account scope');
  if (raw === null) return createEmptyOfflineManifest(scope);
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('Offline download manifest is not valid JSON');
  }
  const record = object(value, 'Offline download manifest');
  exactKeys(record, ['version', 'scope', 'tracks', 'playlists'], 'Offline download manifest');
  if (record.version !== OFFLINE_MANIFEST_VERSION
    && record.version !== PRE_LOUDNESS_FIX_MANIFEST_VERSION) {
    throw new Error('Offline download manifest has an unsupported version');
  }
  const preLoudnessFix = record.version === PRE_LOUDNESS_FIX_MANIFEST_VERSION;
  if (record.scope !== scope) {
    throw new Error('Offline download manifest belongs to another account scope');
  }
  const rawTracks = object(record.tracks, 'Offline download manifest tracks');
  const rawPlaylists = object(record.playlists, 'Offline download manifest playlists');
  const tracks = Object.fromEntries(
    Object.entries(rawTracks).map(([key, entry]) => {
      const id = offlineTrackId(key);
      const decoded = decodeTrackEntry(id, entry);
      return [id, preLoudnessFix ? withoutPreFixTrackLoudness(decoded) : decoded];
    }),
  );
  const playlists = Object.fromEntries(
    Object.entries(rawPlaylists).map(([key, entry]) => {
      const id = offlinePlaylistId(key);
      const decoded = decodePlaylistEntry(id, entry);
      return [id, preLoudnessFix ? withoutPreFixPlaylistLoudness(decoded) : decoded];
    }),
  );
  for (const [id, track] of Object.entries(tracks)) {
    for (const owner of track.ownerPlaylistIds) {
      const playlist = playlists[owner];
      if (playlist === undefined) {
        throw new Error(`Offline track ${id} references an unknown playlist owner`);
      }
      if (!playlist.sourceTrackIds.includes(id)) {
        throw new Error(`Offline track ${id} is unrelated to playlist owner ${owner}`);
      }
    }
  }
  for (const playlist of Object.values(playlists)) {
    const missing = unique(playlist.sourceTrackIds.filter((trackId) =>
      !tracks[trackId]?.ownerPlaylistIds.includes(playlist.id)));
    const missingSet = new Set(missing);
    if (playlist.failures.some((failure) => !missingSet.has(failure.trackId))) {
      throw new Error(`Offline playlist ${playlist.id} records a failure for downloaded audio`);
    }
    if (playlist.status === 'complete' && missing.length > 0) {
      throw new Error(`Complete offline playlist ${playlist.id} has an unverified track`);
    }
  }
  return { version: OFFLINE_MANIFEST_VERSION, scope, tracks, playlists };
}

function playlistSnapshot(source: OfflinePlaylistSource): OfflinePlaylistEntry {
  const id = offlinePlaylistId(source.id);
  if (!Array.isArray(source.tracks) || source.tracks.length === 0) {
    throw new Error('An empty playlist cannot be downloaded');
  }
  const sourceTracks = source.tracks.map((value, position) => ({
    position,
    track: decodeStrictTrack(value, `Offline source track ${position}`),
  }));
  const snapshot: OfflinePlaylistEntry = {
    id,
    name: nonEmpty(source.name, 'Offline playlist name'),
    description: source.description === undefined
      ? null
      : nullableString(source.description, 'Offline playlist description'),
    cover_url: source.cover_url === undefined
      ? null
      : nullableString(source.cover_url, 'Offline playlist cover'),
    is_public: source.is_public === undefined
      ? false
      : boolean(source.is_public, 'Offline playlist visibility'),
    is_owner: source.is_owner === undefined
      ? false
      : boolean(source.is_owner, 'Offline playlist ownership'),
    owner_name: source.owner_name === undefined
      ? null
      : nullableString(source.owner_name, 'Offline playlist owner name'),
    sourceTrackIds: sourceTracks.map(({ track }) => offlineTrackId(track.id)),
    sourceTracks,
    status: 'partial',
    failures: [],
    completedAt: null,
    updatedAt: '',
  };
  if (source.owner_id !== undefined) {
    snapshot.owner_id = source.owner_id === null
      ? null
      : nonNegativeInteger(source.owner_id, 'Offline playlist owner id');
  }
  if (source.owner_avatar_url !== undefined) {
    snapshot.owner_avatar_url = nullableString(
      source.owner_avatar_url,
      'Offline playlist owner avatar',
    );
  }
  if (source.is_collaborative !== undefined) {
    snapshot.is_collaborative = boolean(
      source.is_collaborative,
      'Offline playlist collaborative flag',
    );
  }
  if (source.is_collaborator !== undefined) {
    snapshot.is_collaborator = boolean(
      source.is_collaborator,
      'Offline playlist collaborator flag',
    );
  }
  if (source.collaborator_count !== undefined) {
    snapshot.collaborator_count = nonNegativeInteger(
      source.collaborator_count,
      'Offline playlist collaborator count',
    );
  }
  // Runtime guard for untyped callers: a new snapshot must never be written
  // without blend metadata, or it would browse as a legacy (non-blend) entry.
  const sourceRecord = source as unknown as Record<string, unknown>;
  if (sourceRecord.is_blend === undefined || sourceRecord.blend_members === undefined) {
    throw new Error(
      `Offline playlist source ${id} must carry is_blend and blend_members together`,
    );
  }
  Object.assign(
    snapshot,
    decodeBlendSnapshot(
      source.is_blend,
      source.blend_members,
      snapshot.owner_id,
      'Offline playlist source',
    ),
  );
  return snapshot;
}

function sameOrderedIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function trackOwnedByPlaylist(
  manifest: OfflineManifest,
  playlistId: string,
  trackId: string,
): boolean {
  return manifest.tracks[trackId]?.ownerPlaylistIds.includes(playlistId) ?? false;
}

export function attachDownloadedTrack(
  manifest: OfflineManifest,
  playlistIdValue: unknown,
  trackValue: Track,
  sizeBytes: number,
  downloadedAt: string,
): OfflineManifest {
  const playlistId = offlinePlaylistId(playlistIdValue);
  const track = decodeStrictTrack(trackValue, 'Downloaded track');
  const trackId = offlineTrackId(track.id);
  const playlist = manifest.playlists[playlistId];
  if (playlist === undefined) {
    throw new Error('Downloaded track references an unknown offline playlist');
  }
  if (!playlist.sourceTrackIds.includes(trackId)) {
    throw new Error('Downloaded track is unrelated to its offline playlist');
  }
  if (!playlist.sourceTracks.some((occurrence) => tracksEqual(occurrence.track, track))) {
    throw new Error('Downloaded track metadata does not match its offline source snapshot');
  }
  const size = positiveSize(sizeBytes, 'Downloaded track size');
  const timestamp = isoTimestamp(downloadedAt, 'Downloaded track timestamp');
  const current = manifest.tracks[trackId];
  if (current !== undefined && current.sizeBytes !== size) {
    throw new Error('Downloaded track size conflicts with the deduplicated offline file');
  }
  const ownerPlaylistIds = current?.ownerPlaylistIds.includes(playlistId)
    ? current.ownerPlaylistIds
    : [...(current?.ownerPlaylistIds ?? []), playlistId];
  const failures = playlist.failures.filter((failure) => failure.trackId !== trackId);
  const nextPlaylist = playlist.status === 'complete'
    ? playlist
    : { ...playlist, failures, updatedAt: timestamp };
  return {
    ...manifest,
    tracks: {
      ...manifest.tracks,
      [trackId]: current === undefined
        ? {
          track,
          fileName: offlineTrackFileName(trackId),
          sizeBytes: size,
          ownerPlaylistIds,
          individualDownload: false,
          downloadedAt: timestamp,
        }
        : { ...current, ownerPlaylistIds },
    },
    playlists: { ...manifest.playlists, [playlistId]: nextPlaylist },
  };
}

export function attachIndividualDownloadedTrack(
  manifest: OfflineManifest,
  trackValue: Track,
  sizeBytes: number,
  downloadedAt: string,
): OfflineManifest {
  const track = decodeStrictTrack(trackValue, 'Individually downloaded track');
  const trackId = offlineTrackId(track.id);
  const size = positiveSize(sizeBytes, 'Individually downloaded track size');
  const timestamp = isoTimestamp(downloadedAt, 'Individually downloaded track timestamp');
  const current = manifest.tracks[trackId];
  if (current !== undefined && current.sizeBytes !== size) {
    throw new Error('Individual download size conflicts with the deduplicated offline file');
  }
  return {
    ...manifest,
    tracks: {
      ...manifest.tracks,
      [trackId]: current === undefined
        ? {
          track,
          fileName: offlineTrackFileName(trackId),
          sizeBytes: size,
          ownerPlaylistIds: [],
          individualDownload: true,
          downloadedAt: timestamp,
        }
        : { ...current, individualDownload: true },
    },
  };
}

export function beginPlaylistDownload(
  manifest: OfflineManifest,
  playlist: OfflinePlaylistSource,
  updatedAt: string,
): OfflineManifest {
  const snapshot = playlistSnapshot(playlist);
  const timestamp = isoTimestamp(updatedAt, 'Offline playlist timestamp');
  const existing = manifest.playlists[snapshot.id];
  if (existing !== undefined && !sameOrderedIds(existing.sourceTrackIds, snapshot.sourceTrackIds)) {
    throw new Error('Remove the changed offline playlist snapshot before downloading it again');
  }
  const failures = existing?.failures.filter((failure) =>
    !trackOwnedByPlaylist(manifest, snapshot.id, failure.trackId)) ?? [];
  return {
    ...manifest,
    playlists: {
      ...manifest.playlists,
      [snapshot.id]: {
        ...snapshot,
        failures,
        updatedAt: timestamp,
      },
    },
  };
}

export function settlePlaylistDownload(
  manifest: OfflineManifest,
  playlist: OfflinePlaylistSource,
  updatedAt: string,
  failureValues: readonly OfflineTrackFailureInput[] = [],
): OfflineManifest {
  const snapshot = playlistSnapshot(playlist);
  const pending = manifest.playlists[snapshot.id];
  if (pending === undefined || !sameOrderedIds(pending.sourceTrackIds, snapshot.sourceTrackIds)) {
    throw new Error('Offline playlist settlement does not match the pending snapshot');
  }
  const timestamp = isoTimestamp(updatedAt, 'Offline playlist timestamp');
  const inputs = failureValues.map((failure, index) =>
    decodeFailureInput(failure, `Offline settlement failure ${index}`));
  requireUnique(inputs.map((failure) => failure.trackId), 'Offline settlement failures');
  const sourceIds = new Set(pending.sourceTrackIds);
  if (inputs.some((failure) => !sourceIds.has(failure.trackId))) {
    throw new Error('Offline playlist settlement contains an unrelated failure');
  }
  if (inputs.some((failure) =>
    trackOwnedByPlaylist(manifest, pending.id, failure.trackId))) {
    throw new Error('Offline playlist settlement failed a downloaded track');
  }
  const missing = unique(pending.sourceTrackIds.filter((trackId) =>
    !trackOwnedByPlaylist(manifest, pending.id, trackId)));
  const previous = new Map(pending.failures.map((failure) => [failure.trackId, failure]));
  const reported = new Map(inputs.map((failure) => [failure.trackId, failure]));
  const failures = missing.map((trackId): OfflineTrackFailure => {
    const input = reported.get(trackId);
    if (input !== undefined) return { ...input, failedAt: timestamp };
    return previous.get(trackId) ?? {
      trackId,
      code: 'download-incomplete',
      retryable: true,
      failedAt: timestamp,
    };
  });
  const status: OfflinePlaylistStatus = missing.length === 0 ? 'complete' : 'partial';
  return {
    ...manifest,
    playlists: {
      ...manifest.playlists,
      [pending.id]: {
        ...pending,
        status,
        failures,
        completedAt: status === 'complete' ? timestamp : null,
        updatedAt: timestamp,
      },
    },
  };
}

export function removePlaylistDownload(
  manifest: OfflineManifest,
  playlistIdValue: unknown,
): { manifest: OfflineManifest; orphanedFiles: string[] } {
  const playlistId = offlinePlaylistId(playlistIdValue);
  if (manifest.playlists[playlistId] === undefined) {
    return { manifest, orphanedFiles: [] };
  }
  const playlists = { ...manifest.playlists };
  delete playlists[playlistId];
  const tracks: Record<string, OfflineTrackEntry> = {};
  const orphanedFiles: string[] = [];
  for (const [trackId, entry] of Object.entries(manifest.tracks)) {
    const ownerPlaylistIds = entry.ownerPlaylistIds.filter((owner) => owner !== playlistId);
    const next = { ...entry, ownerPlaylistIds };
    if (!offlineTrackHasOwner(next)) orphanedFiles.push(entry.fileName);
    else tracks[trackId] = next;
  }
  return {
    manifest: { ...manifest, tracks, playlists },
    orphanedFiles,
  };
}

export function removeIndividualDownload(
  manifest: OfflineManifest,
  trackIdValue: unknown,
): { manifest: OfflineManifest; orphanedFiles: string[] } {
  const trackId = offlineTrackId(trackIdValue);
  const current = manifest.tracks[trackId];
  if (current === undefined || !current.individualDownload) {
    return { manifest, orphanedFiles: [] };
  }
  return releaseTrackOwner(manifest, trackId, { ...current, individualDownload: false });
}

function releaseTrackOwner(
  manifest: OfflineManifest,
  trackId: string,
  next: OfflineTrackEntry,
): { manifest: OfflineManifest; orphanedFiles: string[] } {
  const tracks = { ...manifest.tracks };
  if (!offlineTrackHasOwner(next)) {
    delete tracks[trackId];
    return {
      manifest: { ...manifest, tracks },
      orphanedFiles: [next.fileName],
    };
  }
  tracks[trackId] = next;
  return { manifest: { ...manifest, tracks }, orphanedFiles: [] };
}

type AutoOwnerKey = 'likedAutoDownload' | 'mixAutoDownload';

function attachAutoOwner(
  manifest: OfflineManifest,
  trackValue: Track,
  sizeBytes: number,
  downloadedAt: string,
  owner: AutoOwnerKey,
  label: string,
): OfflineManifest {
  const track = decodeStrictTrack(trackValue, label);
  const trackId = offlineTrackId(track.id);
  const size = positiveSize(sizeBytes, `${label} size`);
  const timestamp = isoTimestamp(downloadedAt, `${label} timestamp`);
  const current = manifest.tracks[trackId];
  if (current !== undefined && current.sizeBytes !== size) {
    throw new Error(`${label} size conflicts with the deduplicated offline file`);
  }
  return {
    ...manifest,
    tracks: {
      ...manifest.tracks,
      [trackId]: current === undefined
        ? {
          track,
          fileName: offlineTrackFileName(trackId),
          sizeBytes: size,
          ownerPlaylistIds: [],
          individualDownload: false,
          [owner]: true,
          downloadedAt: timestamp,
        }
        : { ...current, [owner]: true },
    },
  };
}

function removeAutoOwner(
  manifest: OfflineManifest,
  trackIdValue: unknown,
  owner: AutoOwnerKey,
): { manifest: OfflineManifest; orphanedFiles: string[] } {
  const trackId = offlineTrackId(trackIdValue);
  const current = manifest.tracks[trackId];
  if (current === undefined || current[owner] !== true) {
    return { manifest, orphanedFiles: [] };
  }
  const next: OfflineTrackEntry = { ...current };
  delete next[owner];
  return releaseTrackOwner(manifest, trackId, next);
}

/** Add the liked-auto owner to a verified file; explicit and playlist owners stay untouched. */
export function attachLikedAutoDownloadedTrack(
  manifest: OfflineManifest,
  trackValue: Track,
  sizeBytes: number,
  downloadedAt: string,
): OfflineManifest {
  return attachAutoOwner(
    manifest, trackValue, sizeBytes, downloadedAt, 'likedAutoDownload', 'Auto-downloaded liked track',
  );
}

/** Drop only the liked-auto owner; a file the user downloaded explicitly is never orphaned here. */
export function removeLikedAutoDownload(
  manifest: OfflineManifest,
  trackIdValue: unknown,
): { manifest: OfflineManifest; orphanedFiles: string[] } {
  return removeAutoOwner(manifest, trackIdValue, 'likedAutoDownload');
}

/** Add the mix-auto owner ("Mixe offline halten") to a verified file; other owners stay. */
export function attachMixAutoDownloadedTrack(
  manifest: OfflineManifest,
  trackValue: Track,
  sizeBytes: number,
  downloadedAt: string,
): OfflineManifest {
  return attachAutoOwner(
    manifest, trackValue, sizeBytes, downloadedAt, 'mixAutoDownload', 'Auto-downloaded mix track',
  );
}

/** Drop only the mix-auto owner; files kept by any other owner stay on the device. */
export function removeMixAutoDownload(
  manifest: OfflineManifest,
  trackIdValue: unknown,
): { manifest: OfflineManifest; orphanedFiles: string[] } {
  return removeAutoOwner(manifest, trackIdValue, 'mixAutoDownload');
}

function failuresEqual(
  left: readonly OfflineTrackFailure[],
  right: readonly OfflineTrackFailure[],
): boolean {
  return left.length === right.length && left.every((failure, index) => {
    const other = right[index];
    return other !== undefined
      && failure.trackId === other.trackId
      && failure.code === other.code
      && failure.retryable === other.retryable
      && failure.failedAt === other.failedAt;
  });
}

/** Reconcile persisted metadata against files actually present in app-private storage. */
export function reconcileOfflineManifest(
  manifest: OfflineManifest,
  fileSizes: Readonly<Record<string, number>>,
  updatedAt: string,
  evidence: OfflineReconciliationEvidence = {},
): OfflineManifest {
  const timestamp = isoTimestamp(updatedAt, 'Offline reconciliation timestamp');
  const invalidTrackIds = new Set((evidence.invalidTrackIds ?? []).map(offlineTrackId));
  const interruptedTrackIds = new Set(
    (evidence.interruptedTrackIds ?? []).map(offlineTrackId),
  );
  const nativeFailureCode = (trackId: string): string | null =>
    invalidTrackIds.has(trackId)
      ? 'file-integrity'
      : interruptedTrackIds.has(trackId)
        ? 'download-interrupted'
        : null;
  const removed = new Map<string, string>();
  const tracks = Object.fromEntries(
    Object.entries(manifest.tracks).flatMap(([trackId, entry]) => {
      const size = fileSizes[entry.fileName];
      if (typeof size === 'number' && Number.isSafeInteger(size) && size === entry.sizeBytes) {
        return [[trackId, entry]];
      }
      removed.set(
        trackId,
        nativeFailureCode(trackId) ?? (size === undefined ? 'file-missing' : 'file-integrity'),
      );
      return [];
    }),
  );
  const playlists = Object.fromEntries(
    Object.entries(manifest.playlists).map(([playlistId, entry]) => {
      const missing = unique(entry.sourceTrackIds.filter((trackId) =>
        !tracks[trackId]?.ownerPlaylistIds.includes(playlistId)));
      const previous = new Map(entry.failures.map((failure) => [failure.trackId, failure]));
      const failures = missing.map((trackId): OfflineTrackFailure => {
        const removalCode = removed.get(trackId);
        if (removalCode !== undefined
          && manifest.tracks[trackId]?.ownerPlaylistIds.includes(playlistId)) {
          return {
            trackId,
            code: removalCode,
            retryable: true,
            failedAt: timestamp,
          };
        }
        return previous.get(trackId) ?? {
          trackId,
          code: nativeFailureCode(trackId) ?? 'download-incomplete',
          retryable: true,
          failedAt: timestamp,
        };
      });
      const status: OfflinePlaylistStatus = missing.length === 0 ? 'complete' : 'partial';
      const completedAt = status === 'complete'
        ? (entry.completedAt ?? timestamp)
        : null;
      const changed = status !== entry.status
        || completedAt !== entry.completedAt
        || !failuresEqual(failures, entry.failures);
      return [playlistId, {
        ...entry,
        status,
        failures,
        completedAt,
        updatedAt: changed ? timestamp : entry.updatedAt,
      }];
    }),
  );
  return { ...manifest, tracks, playlists };
}

export function offlinePlaylistViews(manifest: OfflineManifest): OfflinePlaylistView[] {
  return Object.values(manifest.playlists)
    .map((playlist) => {
      const uniqueTrackIds = unique(playlist.sourceTrackIds);
      const failureIds = new Set(playlist.failures.map((failure) => failure.trackId));
      const downloaded = (trackId: string) =>
        manifest.tracks[trackId]?.ownerPlaylistIds.includes(playlist.id) ?? false;
      const pendingTrackIds = uniqueTrackIds.filter((trackId) =>
        !downloaded(trackId) && !failureIds.has(trackId));
      return {
        ...playlist,
        downloadedOccurrences: playlist.sourceTrackIds.filter(downloaded).length,
        failedOccurrences: playlist.sourceTrackIds.filter((trackId) => failureIds.has(trackId)).length,
        pendingOccurrences: playlist.sourceTrackIds.filter(
          (trackId) => !downloaded(trackId) && !failureIds.has(trackId),
        ).length,
        totalOccurrences: playlist.sourceTrackIds.length,
        sizeBytes: uniqueTrackIds.reduce(
          (total, trackId) => {
            const entry = manifest.tracks[trackId];
            return total + (entry?.ownerPlaylistIds.includes(playlist.id) ? entry.sizeBytes : 0);
          },
          0,
        ),
        failedTrackIds: playlist.failures.map((failure) => failure.trackId),
        pendingTrackIds,
      };
    })
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function offlineStorageBytes(manifest: OfflineManifest): number {
  return Object.values(manifest.tracks).reduce((total, entry) => total + entry.sizeBytes, 0);
}
