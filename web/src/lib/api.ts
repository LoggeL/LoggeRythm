import type {
  Track,
  User,
  AuthProviders,
  Passkey,
  PasskeyCeremony,
  AdminUser,
  Album,
  AlbumSummary,
  CatalogState,
  Artist,
  ArtistAbout,
  ArtistSummary,
  Playlist,
  PlaylistIncomingInvitation,
  PlaylistInviteCandidate,
  PlaylistJoinResult,
  PlaylistOutgoingInvitation,
  PlaylistSummary,
  PlaylistFolder,
  Genre,
  GenreDetail,
  HomeShelf,
  ImportJobDetail,
  ImportJobStatus,
  PartyState,
  PartyStart,
  KaraokeAction,
  PartySettingsUpdate,
  ConnectState,
  ConnectTicket,
  StorageInfo,
  LikesDeduplicationResult,
  InviteInfo,
  SystemStatus,
  AdminUsageRange,
  AudioQuality,
  BlendResult,
  DeezerPlaylistDetail,
  ImportJobCreateOptions,
  PublicProfile,
  PlaybackSettings,
  PlaybackSettingsUpdate,
  PlaylistDeduplicateResponse,
  PlaylistAddDuplicateCheck,
  PlaylistDuplicatesResponse,
  PlaylistSyncManifest,
  DownloadTemplate,
  DownloadTemplateInput,
  DownloadTemplateList,
  LyricsResponse,
  LyricsTranslationLanguage,
  LyricsTranslationResponse,
  KaraokeBatchStatusResponse,
  KaraokeLibraryResponse,
  KaraokePayloadResponse,
  KaraokePrepareRequest,
  KaraokeReadyListResponse,
  KaraokeStatusResponse,
  PartyReaction,
  PartyVoteSkipResult,
  RadarTrack,
  SocialActivityResponse,
  StatsInsightsRange,
} from "@/types";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/browser";
import { apiStrings } from "@/lib/apiStrings";
import { decodeReleaseRadar } from "@/lib/releaseRadar";
import { decodeAlbumList, decodeGenreChart, decodeSnapshot } from "@/lib/catalogResponses";
import { decodeFriends } from "@/lib/sendToFriend";
import { decodeLyricHits, decodeSearchArtists, decodeSearchPlaylists, decodeSearchTracks, decodeSearchUsers } from "@/lib/searchDecoders";
import {
  decodeWrappedExhibition,
  decodeWrappedYears,
  type WrappedExhibition,
  type WrappedYears,
} from "@/lib/exhibition/contract";

const BASE = "/api";
// Cold personalized discovery resolves many provider records before replying.
const DISCOVERY_TIMEOUT_MS = 90_000;

function playlistRevision(revision: number): number {
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new Error(apiStrings.playlistRevision);
  }
  return revision;
}

type ApiErrorMeta = {
  retryAfterSec?: number | null;
  retryAfterAt?: number | null;
  /** Names the request in `message` ("API /path: "); left out of `userMessage`. */
  prefix?: string;
};

/**
 * Parse an HTTP `Retry-After` header (delta-seconds or RFC HTTP-date) into
 * whole seconds, or `null` when absent/unparseable.
 */
export function parseRetryAfterHeader(
  value: string | null | undefined,
  nowMs = Date.now(),
): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return seconds === 0 ? 0 : Math.max(1, Math.ceil(seconds));
  }
  const timestamp = Date.parse(trimmed);
  if (!Number.isFinite(timestamp)) return null;
  const deltaSec = Math.ceil((timestamp - nowMs) / 1000);
  return deltaSec > 0 ? deltaSec : 0;
}

/** Extract an explicit numeric `retry_after` / `retry_after_sec` from a JSON error body. */
export function parseRetryAfterBody(body: unknown): number | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  for (const key of ["retry_after", "retry_after_sec"]) {
    const raw = record[key];
    if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
      return raw === 0 ? 0 : Math.max(1, Math.ceil(raw));
    }
  }
  return null;
}

class ApiError extends Error {
  status: number;
  /** The cause alone, for the interface. `message` also names the request, for logs. */
  userMessage: string;
  /** Full parsed error body from the server (may carry error_type/traceback). */
  body?: unknown;
  /** Server-requested wait in seconds (from `Retry-After` header or 429 payload). */
  retryAfterSec: number | null;
  /** Epoch ms when the server-requested `Retry-After` cooldown expires. */
  retryAfterAt: number | null;
  constructor(status: number, detail: string, body?: unknown, meta?: ApiErrorMeta) {
    super(`${meta?.prefix ?? ""}${detail}`);
    this.userMessage = detail;
    this.status = status;
    this.body = body;
    this.retryAfterSec = meta?.retryAfterSec ?? null;
    this.retryAfterAt = meta?.retryAfterAt ?? null;
    this.name = "ApiError";
  }
}

type ApiRequestOptions = RequestInit & { timeoutMs?: number; errorPrefix?: string };

/** Run a strict decoder on a 2xx payload; a contract violation surfaces as an ApiError naming the path. */
function decodeOrThrow<T>(path: string, payload: unknown, decode: (raw: unknown) => T): T {
  try {
    return decode(payload);
  } catch (cause) {
    const error = new ApiError(200, cause instanceof Error ? cause.message : String(cause), payload, { prefix: `API ${path}: ` });
    error.cause = cause;
    throw error;
  }
}

function isHtmlResponse(res: Response, text: string): boolean {
  if (res.headers.get("content-type")?.includes("text/html")) return true;
  const start = text.trimStart().slice(0, 15).toLowerCase();
  return start.startsWith("<!doctype html") || start.startsWith("<html");
}

async function req<T>(
  path: string,
  { timeoutMs = 30_000, errorPrefix = `API ${path}: `, ...options }: ApiRequestOptions = {},
): Promise<T> {
  const failure = (status: number, detail: string, body?: unknown, meta?: ApiErrorMeta) =>
    new ApiError(status, detail, body, { ...meta, prefix: errorPrefix });
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener("abort", abortFromCaller, { once: true });
  if (options.signal?.aborted) abortFromCaller();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const headers = new Headers(options.headers);
    const isForm = typeof FormData !== "undefined" && options.body instanceof FormData;
    if (options.body && !isForm && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const res = await fetch(`${BASE}${path}`, {
      ...options,
      credentials: "include",
      headers,
      signal: controller.signal,
    });
    // Keep the deadline active until the body has arrived, not just the headers.
    const text = await res.text();
    if (!res.ok) {
      const nowMs = Date.now();
      const headerRetryAfter = parseRetryAfterHeader(res.headers.get("retry-after"), nowMs);
      let body: unknown = text;
      let message = text || res.statusText || `HTTP ${res.status}`;
      if (isHtmlResponse(res, text)) {
        // A proxy (Cloudflare replaces origin 502/504 bodies) answered with an
        // HTML page; the markup is unreadable in a toast but stays on `body`.
        // i18n-ignore: userMessage recognizes this text and translates it
        message = `HTTP ${res.status} – der Server antwortete mit einer HTML-Fehlerseite statt einer API-Antwort.`;
      } else if (res.headers.get("content-type")?.includes("application/json")) {
        try {
          body = JSON.parse(text);
        } catch {
          const retryMeta = headerRetryAfter !== null
            ? { retryAfterSec: headerRetryAfter, retryAfterAt: nowMs + headerRetryAfter * 1000 }
            : undefined;
          throw failure(res.status, apiStrings.invalidErrorBody(res.status), text, retryMeta);
        }
        if (body && typeof body === "object") {
          if ("detail" in body && typeof body.detail === "string") message = body.detail;
          else if ("message" in body && typeof body.message === "string") message = body.message;
        }
      }
      const retryAfterSec = headerRetryAfter ?? parseRetryAfterBody(body);
      const retryMeta = retryAfterSec !== null
        ? { retryAfterSec, retryAfterAt: nowMs + retryAfterSec * 1000 }
        : undefined;
      throw failure(res.status, message, body, retryMeta);
    }
    if (res.status === 204) return undefined as T;
    if (!res.headers.get("content-type")?.includes("application/json")) {
      throw failure(res.status, apiStrings.notJson(res.headers.get("content-type")), text);
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw failure(res.status, apiStrings.invalidJson, text);
    }
  } catch (error) {
    if (timedOut) {
      // i18n-ignore: userMessage recognizes this text and translates it
      throw failure(0, `Zeitüberschreitung nach ${timeoutMs / 1000} Sekunden.`);
    }
    if (options.signal?.aborted) throw error;
    if (error instanceof ApiError) throw error;
    // i18n-ignore: userMessage recognizes this text and translates it
    throw failure(0, `Netzwerkfehler (${error instanceof Error ? error.message : String(error)}).`);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abortFromCaller);
  }
}

async function searchReq<T>(path: string, decode: (value: unknown) => T, signal?: AbortSignal): Promise<T> {
  // Keep the search interactive even if the proxy never delivers the API's
  // own timeout. Superseded input still cancels immediately via the caller.
  const payload = await req<unknown>(path, { signal, timeoutMs: 10_000 });
  try {
    return decode(payload);
  } catch (cause) {
    const error = new ApiError(200, cause instanceof Error ? cause.message : apiStrings.invalidSearch, undefined, { prefix: `API ${path}: ` });
    error.cause = cause;
    throw error;
  }
}

export const api = {
  // Discovery / catalog
  search: (q: string, type: "track" | "album" = "track", signal?: AbortSignal) =>
    searchReq(`/search?q=${encodeURIComponent(q)}&type=${type}`, decodeSearchTracks, signal),
  searchLyrics: async (q: string, signal?: AbortSignal) =>
    decodeLyricHits(await req<unknown>("/search/lyrics", { method: "POST", body: JSON.stringify({ q }), signal })),
  searchArtists: (q: string, signal?: AbortSignal) =>
    searchReq(`/search/artist?q=${encodeURIComponent(q)}`, decodeSearchArtists, signal),
  searchPlaylists: (q: string, signal?: AbortSignal) =>
    searchReq(`/search/playlist?q=${encodeURIComponent(q)}`, decodeSearchPlaylists, signal),
  /** Approved listeners on this server by display name (at least 2 characters), with follow state. */
  searchUsers: (q: string, signal?: AbortSignal) =>
    searchReq(`/users?q=${encodeURIComponent(q)}`, decodeSearchUsers, signal),
  charts: () => req<Track[]>(`/charts`),
  // Home / discovery shelves
  homeMixes: () => req<HomeShelf[]>(`/home/mixes`, { timeoutMs: DISCOVERY_TIMEOUT_MS }),
  homePersonalMixes: () => req<HomeShelf[]>(`/home/personal-mixes`),
  becauseYouListened: () => req<HomeShelf[]>(`/home/because-you-listened`, { timeoutMs: DISCOVERY_TIMEOUT_MS }),
  sectionKeys: (group: string) => req<string[]>(`/home/sections/${group}`),
  sectionItems: (group: string, key: string) =>
    req<HomeShelf[]>(`/home/sections/${group}/items?key=${encodeURIComponent(key)}`, { timeoutMs: DISCOVERY_TIMEOUT_MS }),
  homeChartsCollections: () => req<HomeShelf[]>(`/home/charts-collections`, { timeoutMs: DISCOVERY_TIMEOUT_MS }),
  /** Every track carries `radar_reason`: the watched artist that put it in the radar. */
  releaseRadar: async (refresh = false): Promise<RadarTrack[]> => {
    const path = `/home/release-radar${refresh ? "?refresh=true" : ""}`;
    const payload = await req<unknown>(path, {
      timeoutMs: DISCOVERY_TIMEOUT_MS,
      cache: refresh ? "no-store" : undefined,
    });
    try {
      return decodeReleaseRadar(payload);
    } catch (cause) {
      const error = new ApiError(200, cause instanceof Error ? cause.message : String(cause), undefined, { prefix: `API ${path}: ` });
      error.cause = cause;
      throw error;
    }
  },
  homeMood: (tag: string, signal?: AbortSignal) =>
    req<Track[]>(`/home/mood/${encodeURIComponent(tag)}`, { timeoutMs: DISCOVERY_TIMEOUT_MS, signal }),
  genres: () => req<Genre[]>(`/genres`),
  genreProfile: (id: string, signal?: AbortSignal) => req<Genre>(`/genres/${encodeURIComponent(id)}/profile`, { signal }),
  genreChart: async (id: string, signal?: AbortSignal) => {
    const path = `/genres/${encodeURIComponent(id)}/chart`;
    return decodeOrThrow(path, await req<unknown>(path, { signal }), decodeGenreChart);
  },
  albumGenres: (id: string) => req<Album["genres"]>(`/albums/${encodeURIComponent(id)}/genres`),
  genre: (id: string) => req<GenreDetail>(`/genres/${encodeURIComponent(id)}?summary=true`),
  radarState: async (refresh = false, signal?: AbortSignal): Promise<CatalogState<RadarTrack>> => {
    const path = `/home/release-radar/state?refresh=${refresh}`;
    return decodeOrThrow(path, await req<unknown>(path, { signal }), (value) => decodeSnapshot(value, decodeReleaseRadar));
  },
  releasesState: async (refresh = false, signal?: AbortSignal): Promise<CatalogState<AlbumSummary>> => {
    const path = `/home/new-releases/state?refresh=${refresh}`;
    return decodeOrThrow(path, await req<unknown>(path, { signal }), (value) => decodeSnapshot(value, decodeAlbumList));
  },
  newReleases: () => req<AlbumSummary[]>(`/new-releases`),
  track: (id: string, signal?: AbortSignal) =>
    req<Track>(`/tracks/${encodeURIComponent(id)}`, { signal }),
  trackAudioMeta: (id: string) =>
    req<unknown>(`/tracks/${encodeURIComponent(id)}/audio-meta`, { timeoutMs: 60_000 }),
  album: (id: string) => req<Album>(`/albums/${encodeURIComponent(id)}?summary=true`),
  artistProfile: (id: string) => req<Omit<Artist, "top" | "albums" | "related">>(`/artists/${encodeURIComponent(id)}/profile`),
  artistTop: (id: string, signal?: AbortSignal) =>
    req<Track[]>(`/artists/${encodeURIComponent(id)}/top`, { signal }),
  artistAlbums: (id: string) => req<AlbumSummary[]>(`/artists/${encodeURIComponent(id)}/albums`),
  artistRelated: (id: string) => req<ArtistSummary[]>(`/artists/${encodeURIComponent(id)}/related`),
  artist: (id: string) => req<Artist>(`/artists/${encodeURIComponent(id)}`),
  artistAbout: (name: string) =>
    req<ArtistAbout>(`/artist-about?name=${encodeURIComponent(name)}`),

  // Auth
  authProviders: async (): Promise<AuthProviders> => {
    const path = "/auth/providers";
    return decodeOrThrow(path, await req<unknown>(path), (raw) => {
      if (!raw || typeof raw !== "object" ||
          !("google" in raw) || typeof raw.google !== "boolean" ||
          !("passkey" in raw) || typeof raw.passkey !== "boolean") {
        throw new Error(apiStrings.signInOptions);
      }
      return { google: raw.google, passkey: raw.passkey };
    });
  },
  me: () => req<User>(`/auth/me`),
  login: (email: string, password: string) =>
    req<User>(`/auth/login`, {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  register: (
    email: string,
    password: string,
    display_name: string,
    invite?: string,
  ) =>
    req<User>(`/auth/register`, {
      method: "POST",
      body: JSON.stringify({ email, password, display_name, invite }),
    }),
  logout: () => req<void>(`/auth/logout`, { method: "POST" }),
  // Passkeys (WebAuthn)
  passkeyLoginOptions: () =>
    req<PasskeyCeremony<PublicKeyCredentialRequestOptionsJSON>>(`/auth/passkeys/login/options`, { method: "POST" }),
  passkeyLoginVerify: (challenge_id: string, credential: AuthenticationResponseJSON) =>
    req<User>(`/auth/passkeys/login/verify`, { method: "POST", body: JSON.stringify({ challenge_id, credential }) }),
  passkeySignupOptions: (email: string, display_name: string, invite?: string) =>
    req<PasskeyCeremony<PublicKeyCredentialCreationOptionsJSON>>(`/auth/passkeys/signup/options`, {
      method: "POST",
      body: JSON.stringify({ email, display_name, invite }),
    }),
  passkeySignupVerify: (challenge_id: string, credential: RegistrationResponseJSON, name: string) =>
    req<User>(`/auth/passkeys/signup/verify`, { method: "POST", body: JSON.stringify({ challenge_id, credential, name }) }),
  passkeys: () => req<Passkey[]>(`/auth/passkeys`),
  passkeyRegisterOptions: () =>
    req<PasskeyCeremony<PublicKeyCredentialCreationOptionsJSON>>(`/auth/passkeys/register/options`, { method: "POST" }),
  passkeyRegisterVerify: (challenge_id: string, credential: RegistrationResponseJSON, name: string) =>
    req<Passkey>(`/auth/passkeys/register/verify`, { method: "POST", body: JSON.stringify({ challenge_id, credential, name }) }),
  renamePasskey: (id: number, name: string) =>
    req<Passkey>(`/auth/passkeys/${encodeURIComponent(String(id))}`, { method: "PATCH", body: JSON.stringify({ name }) }),
  deletePasskey: (id: number) =>
    req<void>(`/auth/passkeys/${encodeURIComponent(String(id))}`, { method: "DELETE" }),
  forgotPassword: (email: string) =>
    req<void>(`/auth/password/forgot`, { method: "POST", body: JSON.stringify({ email }) }),
  resetPassword: (token: string, password: string) =>
    req<User>(`/auth/password/reset`, { method: "POST", body: JSON.stringify({ token, password }) }),
  updateMe: (patch: {
    display_name?: string;
    email?: string;
    password?: string;
    /** Required with a new email or password unless the account has none. */
    current_password?: string;
  }) => req<User>(`/me`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteMe: () => req<void>(`/me`, { method: "DELETE" }),
  settings: () => req<PlaybackSettings>(`/me/settings`),
  updateSettings: (patch: PlaybackSettingsUpdate) =>
    req<PlaybackSettings>(`/me/settings`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  /** Delete every diagnostic event this account uploaded from the Android app. */
  deleteMyDiagnostics: () =>
    req<{ deleted: number }>(`/diagnostics/events`, { method: "DELETE" }),

  downloadTemplates: () => req<DownloadTemplateList>(`/me/download-templates`),
  createDownloadTemplate: (body: DownloadTemplateInput) =>
    req<DownloadTemplate>(`/me/download-templates`, { method: "POST", body: JSON.stringify(body) }),
  updateDownloadTemplate: (id: number, patch: Partial<DownloadTemplateInput>) =>
    req<DownloadTemplate>(`/me/download-templates/${encodeURIComponent(String(id))}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteDownloadTemplate: (id: number) =>
    req<void>(`/me/download-templates/${encodeURIComponent(String(id))}`, { method: "DELETE" }),

  // Admin
  adminUsers: () => req<AdminUser[]>(`/admin/users`),
  approveUser: (id: string | number) =>
    req<void>(`/admin/users/${encodeURIComponent(String(id))}/approve`, {
      method: "PUT",
    }),
  deleteUser: (id: string | number) =>
    req<void>(`/admin/users/${encodeURIComponent(String(id))}`, {
      method: "DELETE",
    }),

  // Likes
  likes: (signal?: AbortSignal) => req<Track[]>(`/me/likes`, { signal }),
  likedContains: (ids: string[]) =>
    req<Record<string, boolean>>(
      `/me/likes/contains?ids=${encodeURIComponent(ids.join(","))}`,
    ),
  like: (track: Track) =>
    req<void>(`/me/likes/${encodeURIComponent(track.id)}`, {
      method: "PUT",
      body: JSON.stringify(track),
    }),
  unlike: (deezerId: string) =>
    req<void>(`/me/likes/${encodeURIComponent(deezerId)}`, {
      method: "DELETE",
    }),

  // Follows
  following: () => req<ArtistSummary[]>(`/me/following/artists`),
  followContains: (ids: string[]) =>
    req<Record<string, boolean>>(
      `/me/following/artists/contains?ids=${encodeURIComponent(ids.join(","))}`,
    ),
  follow: (artist: ArtistSummary) =>
    req<void>(`/me/following/artists/${encodeURIComponent(String(artist.id))}`, {
      method: "PUT",
      body: JSON.stringify(artist),
    }),
  unfollow: (artistId: string) =>
    req<void>(`/me/following/artists/${encodeURIComponent(artistId)}`, {
      method: "DELETE",
    }),

  // Playlists
  playlists: (scope?: "all" | "owned" | "collaborative") =>
    req<PlaylistSummary[]>(
      scope ? `/playlists?scope=${encodeURIComponent(scope)}` : `/playlists`,
    ),
  playlistFolders: (signal?: AbortSignal) => req<PlaylistFolder[]>(`/playlist-folders`, { signal }),
  createPlaylistFolder: (name: string) =>
    req<PlaylistFolder>(`/playlist-folders`, {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  renamePlaylistFolder: (id: number, name: string) =>
    req<PlaylistFolder>(`/playlist-folders/${encodeURIComponent(String(id))}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),
  deletePlaylistFolder: (id: number) =>
    req<void>(`/playlist-folders/${encodeURIComponent(String(id))}`, { method: "DELETE" }),
  movePlaylistToFolder: (folderId: number, playlistId: number) =>
    req<PlaylistFolder[]>(
      `/playlist-folders/${encodeURIComponent(String(folderId))}/playlists/${encodeURIComponent(String(playlistId))}`,
      { method: "PUT" },
    ),
  removePlaylistFromFolder: (folderId: number, playlistId: number) =>
    req<PlaylistFolder>(
      `/playlist-folders/${encodeURIComponent(String(folderId))}/playlists/${encodeURIComponent(String(playlistId))}`,
      { method: "DELETE" },
    ),
  publicPlaylists: () => req<PlaylistSummary[]>(`/playlists/public`),
  createPlaylist: (name: string, description?: string, isCollaborative?: boolean) =>
    req<PlaylistSummary>(`/playlists`, {
      method: "POST",
      body: JSON.stringify({
        name,
        description,
        ...(isCollaborative !== undefined ? { is_collaborative: isCollaborative } : {}),
      }),
    }),
  playlist: (id: string, signal?: AbortSignal) =>
    req<Playlist>(`/playlists/${encodeURIComponent(id)}`, { signal }),
  updatePlaylist: (
    id: string,
    patch: { name?: string; description?: string },
  ) =>
    req<PlaylistSummary>(`/playlists/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deletePlaylist: (id: string) =>
    req<void>(`/playlists/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** `allowDuplicates` adds an ID again that the playlist already has (after the warning). */
  addToPlaylist: (id: string, track: Track, options?: { allowDuplicates?: boolean }) =>
    req<void>(
      `/playlists/${encodeURIComponent(id)}/tracks${
        options?.allowDuplicates ? "?allow_duplicates=true" : ""
      }`,
      {
        method: "POST",
        body: JSON.stringify(track),
      },
    ),
  /** Which of `tracks` the playlist already has (same ID or recording); adds nothing. */
  checkPlaylistAddDuplicates: (id: string, tracks: Track[]) => {
    if (tracks.length === 0) throw new Error("checkPlaylistAddDuplicates needs at least one track");
    return req<PlaylistAddDuplicateCheck>(
      `/playlists/${encodeURIComponent(id)}/tracks/duplicate-check`,
      { method: "POST", body: JSON.stringify(tracks) },
    );
  },
  removeFromPlaylist: (id: string, deezerId: string) =>
    req<void>(
      `/playlists/${encodeURIComponent(id)}/tracks/${encodeURIComponent(
        deezerId,
      )}`,
      { method: "DELETE" },
    ),
  removePlaylistEntry: (id: string, entryId: number, revision: number) =>
    req<void>(
      `/playlists/${encodeURIComponent(id)}/tracks/entries/${encodeURIComponent(
        String(entryId),
      )}?expected_revision=${playlistRevision(revision)}`,
      { method: "DELETE" },
    ),
  reorderPlaylistTracks: (id: string, deezerIds: string[]) =>
    req<void>(`/playlists/${encodeURIComponent(id)}/tracks/order`, {
      method: "PATCH",
      body: JSON.stringify({ deezer_ids: deezerIds }),
    }),
  reorderPlaylistEntries: (id: string, entryIds: number[], revision: number) =>
    req<void>(`/playlists/${encodeURIComponent(id)}/tracks/entries/order?expected_revision=${playlistRevision(revision)}`, {
      method: "PATCH",
      body: JSON.stringify({ entry_ids: entryIds }),
    }),
  addTracksBulk: (id: string, tracks: Track[]) =>
    req<{ added: number }>(`/playlists/${encodeURIComponent(id)}/tracks/bulk`, {
      method: "POST",
      body: JSON.stringify(tracks),
    }),
  setPlaylistCollaborative: (id: string, isCollaborative: boolean) =>
    req<PlaylistSummary>(
      `/playlists/${encodeURIComponent(id)}/collaborative`,
      {
        method: "PATCH",
        body: JSON.stringify({ is_collaborative: isCollaborative }),
      },
    ),
  /** Owner-only: approved accounts whose display name contains `query`. */
  playlistInviteCandidates: (id: string, query: string, signal?: AbortSignal) =>
    req<PlaylistInviteCandidate[]>(
      `/playlists/${encodeURIComponent(id)}/invite-candidates?q=${encodeURIComponent(query)}`,
      { signal },
    ),
  /** Owner-only: invitations the invitees have not answered yet. */
  playlistInvitations: (id: string) =>
    req<PlaylistOutgoingInvitation[]>(
      `/playlists/${encodeURIComponent(id)}/invitations`,
    ),
  inviteToPlaylist: (id: string, userId: number) =>
    req<PlaylistOutgoingInvitation>(
      `/playlists/${encodeURIComponent(id)}/invitations`,
      {
        method: "POST",
        body: JSON.stringify({ user_id: userId }),
      },
    ),
  withdrawPlaylistInvitation: (id: string, userId: number) =>
    req<void>(
      `/playlists/${encodeURIComponent(id)}/invitations/${encodeURIComponent(
        String(userId),
      )}`,
      { method: "DELETE" },
    ),
  /** Pending invitations addressed to the current account, newest first. */
  myPlaylistInvitations: () =>
    req<PlaylistIncomingInvitation[]>(`/playlists/invitations`),
  acceptPlaylistInvitation: (invitationId: number) =>
    req<PlaylistJoinResult>(
      `/playlists/invitations/${encodeURIComponent(String(invitationId))}/accept`,
      { method: "POST" },
    ),
  declinePlaylistInvitation: (invitationId: number) =>
    req<void>(
      `/playlists/invitations/${encodeURIComponent(String(invitationId))}/decline`,
      { method: "POST" },
    ),
  removePlaylistCollaborator: (id: string, userId: string | number) =>
    req<void>(
      `/playlists/${encodeURIComponent(id)}/collaborators/${encodeURIComponent(
        String(userId),
      )}`,
      { method: "DELETE" },
    ),
  leavePlaylist: (id: string) =>
    req<void>(`/playlists/${encodeURIComponent(id)}/leave`, {
      method: "POST",
    }),

  uploadPlaylistCover: (id: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return req<PlaylistSummary>(`/playlists/${encodeURIComponent(id)}/cover`, {
      method: "PUT",
      body: form,
    });
  },

  // Spotify link import (Spotify -> Deezer-playable) as a background job:
  // start it, poll its progress, fetch the result whenever convenient.
  startImportJob: (url: string, options?: ImportJobCreateOptions) =>
    req<ImportJobStatus>(`/resolve/jobs`, {
      method: "POST",
      body: JSON.stringify({
        url,
        ...(options?.target_playlist_id != null
          ? { target_playlist_id: options.target_playlist_id }
          : {}),
        ...(options?.create_playlist_name
          ? { create_playlist_name: options.create_playlist_name }
          : {}),
      }),
    }),
  importJobs: () => req<ImportJobStatus[]>(`/resolve/jobs`),
  importJob: (id: string) => req<ImportJobDetail>(`/resolve/jobs/${encodeURIComponent(id)}`),
  deleteImportJob: (id: string, cancelOnly: boolean) =>
    req<void>(`/resolve/jobs/${encodeURIComponent(id)}${cancelOnly ? "?cancel_only=true" : ""}`, { method: "DELETE" }),

  // Synchronized lyrics (lrclib LRC, parsed to timestamped lines; cached
  // server-side). The local vocal recognizer works outside the HTTP request.
  lyrics: async (
    artist: string,
    title: string,
    deezerId?: string,
    variant?: "ai" | "words",
    options?: { album?: string; duration_sec?: number; action?: "poll" | "retry"; signal?: AbortSignal },
  ) => {
    const parts = [
      `artist=${encodeURIComponent(artist)}`,
      `title=${encodeURIComponent(title)}`,
    ];
    if (deezerId) parts.push(`deezer_id=${encodeURIComponent(deezerId)}`);
    if (variant) parts.push(`variant=${encodeURIComponent(variant)}`);
    if (options?.album) parts.push(`album=${encodeURIComponent(options.album)}`);
    if (typeof options?.duration_sec === "number" && Number.isFinite(options.duration_sec) && options.duration_sec > 0) {
      parts.push(`duration_sec=${encodeURIComponent(String(Math.round(options.duration_sec)))}`);
    }
    const data = await req<LyricsResponse>(`/lyrics?${parts.join("&")}`, {
      signal: options?.signal,
      headers: {
        Prefer: "respond-async",
        ...(options?.action ? { "X-Lyrics-Action": options.action } : {}),
      },
      cache: "no-store",
      errorPrefix: "",
    });
    // A provider miss is explicitly lines:null. An empty 2xx or blank AI result
    // must not enter the one-hour query cache as a successful lyrics lookup.
    if (!data || typeof data.synced !== "boolean") {
      throw new ApiError(data === undefined ? 204 : 200, apiStrings.lyricsEmpty, data);
    }
    const job = data.transcription;
    if (job !== undefined && !(
      (job?.state === "queued" && Number.isInteger(job.position) && job.position > 0) ||
      (job?.state === "processing" && ["preparing", "separating", "transcribing"].includes(job.stage)
        && (job.stage_percent === undefined || (job.stage === "separating"
          && Number.isInteger(job.stage_percent) && job.stage_percent >= 0 && job.stage_percent <= 100))) ||
      (job?.state === "failed" && typeof job.message === "string" && job.message.trim())
    )) {
      throw new ApiError(200, apiStrings.lyricsJob, data);
    }
    const missing = (!variant || !!job) && data.lines === null && !data.ai_generated && !data.source && !data.synced && !data.instrumental;
    if (missing || (!variant && data.instrumental === true && Array.isArray(data.lines) && data.lines.length === 0)) return data;
    if (!Array.isArray(data.lines)
      || !data.lines.every((line) => line && typeof line.text === "string" && Number.isFinite(line.t) &&
        (line.words == null || (Array.isArray(line.words) && line.words.every((word) => word &&
          typeof word.text === "string" && Number.isFinite(word.t) && Number.isFinite(word.end) && word.end >= word.t))))
      || !data.lines.some((line) => line.text.trim())) {
      throw new ApiError(200, apiStrings.lyricsLines, data);
    }
    return data;
  },

  // Line-by-line Groq translation of the lyrics the server stored for a track
  // (load them via `lyrics` first). Synced lines keep their timestamps.
  lyricsTranslation: (deezerId: string, lang: LyricsTranslationLanguage, variant: "default" | "ai") =>
    req<LyricsTranslationResponse>(
      `/lyrics/translation?deezer_id=${encodeURIComponent(deezerId)}&lang=${lang}&variant=${variant}`,
      { timeoutMs: 120_000 },
    ),

  // Deezer playlist (public) → playable tracks
  deezerPlaylist: (id: string) =>
    req<DeezerPlaylistDetail>(`/deezer-playlist/${encodeURIComponent(id)}?summary=true`),

  // Song radio (seed track → similar tracks) & multi-seed radio (playlists/liked)
  radio: (deezerId: string, signal?: AbortSignal) =>
    req<Track[]>(`/radio/${encodeURIComponent(deezerId)}`, { timeoutMs: DISCOVERY_TIMEOUT_MS, signal }),
  radioSeed: (body: {
    track_ids?: string[];
    exclude_ids?: string[];
    mood_tag?: string;
    limit?: number;
  }, signal?: AbortSignal) =>
    req<Track[]>(`/radio/seed`, {
      signal,
      method: "POST",
      body: JSON.stringify(body),
      timeoutMs: DISCOVERY_TIMEOUT_MS,
    }),

  /** "Passende Titel" and Smart Shuffle: a new `seed` draws a new batch; `limit` ≤ 30 (server default 10). */
  playlistRecommendations: (id: string, seed: string, limit?: number) =>
    req<Track[]>(
      `/playlists/${encodeURIComponent(id)}/recommendations?seed=${encodeURIComponent(seed)}${
        limit === undefined ? "" : `&limit=${encodeURIComponent(String(limit))}`
      }`,
      { timeoutMs: DISCOVERY_TIMEOUT_MS },
    ),

  // Playlist deduplication, offline sync manifest & taste blend
  playlistDuplicates: (id: string) =>
    req<PlaylistDuplicatesResponse>(`/playlists/${encodeURIComponent(id)}/duplicates`),
  deduplicatePlaylist: (id: string, revision: number, removedEntryIds: number[]) =>
    req<PlaylistDeduplicateResponse>(`/playlists/${encodeURIComponent(id)}/deduplicate`, {
      method: "POST",
      body: JSON.stringify({
        expected_revision: playlistRevision(revision),
        expected_removed_entry_ids: removedEntryIds,
      }),
    }),
  playlistSyncManifest: (
    id: string,
    options?: { include_lyrics?: boolean; preload?: boolean },
  ) => {
    const params = new URLSearchParams();
    if (options?.include_lyrics) params.set("include_lyrics", "true");
    if (options?.preload !== undefined) params.set("preload", String(options.preload));
    const qs = params.toString();
    return req<PlaylistSyncManifest>(
      `/playlists/${encodeURIComponent(id)}/sync-manifest${qs ? `?${qs}` : ""}`,
      { timeoutMs: 60_000 },
    );
  },
  playlistBlend: (otherUserId: string | number) =>
    req<BlendResult>(`/playlists/blend/${encodeURIComponent(String(otherUserId))}`, {
      method: "POST",
      timeoutMs: DISCOVERY_TIMEOUT_MS,
    }),

  // Profile / avatar / public profile / social activity
  uploadAvatar: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return req<User>(`/me/avatar`, { method: "PUT", body: form });
  },
  publicProfile: (id: string) => req<PublicProfile>(`/users/${encodeURIComponent(id)}`),
  socialActivity: () => req<SocialActivityResponse>(`/social/activity`),

  // Friends (account follows)
  friends: async (signal?: AbortSignal) => decodeFriends(await req<unknown>(`/me/friends`, { signal })),
  followUser: (userId: number) =>
    req<void>(`/users/${encodeURIComponent(String(userId))}/follow`, { method: "PUT" }),
  unfollowUser: (userId: number) =>
    req<void>(`/users/${encodeURIComponent(String(userId))}/follow`, { method: "DELETE" }),

  // Play tracking + stats
  recordPlay: (track: Track, idempotencyKey?: string) => {
    const key =
      idempotencyKey ??
      (typeof globalThis.crypto?.randomUUID === "function"
        ? globalThis.crypto.randomUUID()
        : `play-${String(track.id)}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    return req<void>(`/me/plays`, {
      method: "POST",
      headers: { "Idempotency-Key": key },
      body: JSON.stringify(track),
    });
  },
  stats: () => req<unknown>(`/me/stats`),
  statsInsights: (range: StatsInsightsRange = "30d") =>
    req<unknown>(`/me/stats/insights?range=${encodeURIComponent(range)}`),
  /** Years with at least one play in `tz` (Hörjahr year chips). */
  statsWrappedYears: async (tz: string): Promise<WrappedYears> => {
    const path = `/me/stats/wrapped/years?tz=${encodeURIComponent(tz)}`;
    return decodeOrThrow(path, await req<unknown>(path), decodeWrappedYears);
  },
  /** The Hörjahr exhibition of `year`, strictly decoded (§3.7). */
  statsWrappedExhibition: async (year: number, tz: string): Promise<WrappedExhibition> => {
    const path = `/me/stats/wrapped/exhibition?year=${encodeURIComponent(String(year))}&tz=${encodeURIComponent(tz)}`;
    return decodeOrThrow(path, await req<unknown>(path, { timeoutMs: 120_000 }), decodeWrappedExhibition);
  },

  // Track ids cached on the server (no Deezer re-fetch needed)
  cachedTracks: () => req<{ ids: string[] }>(`/cached-tracks`),
  preloadTrack: (deezerId: string, quality?: AudioQuality) =>
    req<void>(`/tracks/${encodeURIComponent(deezerId)}/preload${quality ? `?quality=${quality}` : ""}`, {
      method: "POST",
      timeoutMs: 180_000,
    }),

  // Batched Last.fm play counts → { [trackId]: { plays, listeners } }
  trackPlays: (
    tracks: { id: string; artist: string; title: string }[],
    signal?: AbortSignal,
  ) =>
    req<Record<string, { plays: number; listeners: number }>>(`/track-plays`, {
      method: "POST",
      body: JSON.stringify({ tracks }),
      signal,
    }),

  // Admin system status / health & usage
  adminStatus: () => req<SystemStatus>("/admin/status?check_deezer=false"),
  adminDeezerStatus: (signal?: AbortSignal) =>
    req<boolean>("/admin/status/deezer", { signal, cache: "no-store", errorPrefix: "" }),
  adminSetDeezerArl: async (arl: string) => {
    const result = await req<unknown>("/admin/settings/deezer", {
      method: "PUT",
      cache: "no-store",
      redirect: "error",
      body: JSON.stringify({ arl }),
      errorPrefix: "",
    });
    if (result !== undefined) throw new ApiError(200, apiStrings.unexpectedSaveAnswer);
  },
  adminUsage: (range: AdminUsageRange = "all") =>
    req<unknown>(`/admin/usage?range=${encodeURIComponent(range)}`),
  adminUsageUser: (userId: string | number, range: AdminUsageRange = "all") =>
    req<unknown>(
      `/admin/usage/users/${encodeURIComponent(String(userId))}?range=${encodeURIComponent(range)}`,
    ),
  /** Android client diagnostics per (kind, code); decode with `decodeAdminDiagnosticsOverview`. */
  adminDiagnostics: (days: number) =>
    req<unknown>(`/admin/diagnostics?days=${encodeURIComponent(String(days))}`),
  /** Newest diagnostic events; decode with `decodeAdminDiagnosticEventsPage`. */
  adminDiagnosticEvents: (query: { kind?: string; code?: string; limit?: number; before?: number | null }) => {
    const params = new URLSearchParams();
    if (query.kind) params.set("kind", query.kind);
    if (query.code) params.set("code", query.code);
    if (query.limit !== undefined) params.set("limit", String(query.limit));
    if (query.before !== undefined && query.before !== null) params.set("before", String(query.before));
    const suffix = params.toString();
    return req<unknown>(`/admin/diagnostics/events${suffix ? `?${suffix}` : ""}`);
  },

  // Admin storage overview + invites
  adminStorage: () => req<StorageInfo>(`/admin/storage`),
  adminStorageCleanup: () =>
    req<{ removed: number; freed_bytes: number }>(`/admin/storage/cleanup`, {
      method: "POST",
    }),
  adminDeduplicateLikes: () =>
    req<LikesDeduplicationResult>(`/admin/likes/deduplicate`, {
      method: "POST",
      timeoutMs: 300_000,
    }),
  adminInvites: () => req<InviteInfo[]>(`/admin/invites`),
  adminCreateInvite: () => req<InviteInfo>(`/admin/invites`, { method: "POST" }),

  // Party mode (collaborative Jam shared queue)
  /** Return the signed-in user's active Jam session, or null. */
  activeParty: () => req<PartyState | null>(`/party/active`),
  createKaraokeJam: (trackIds: string[]) =>
    req<PartyState>("/party/karaoke", {
      method: "POST",
      body: JSON.stringify({ karaoke_ids: trackIds }),
    }),
  karaokeTurn: (code: string, action: KaraokeAction, target: string) =>
    req<PartyState>('/party/' + encodeURIComponent(code) + '/karaoke', {
      method: "POST",
      body: JSON.stringify({ action, target }),
    }),
  /** Start a party; `start` seeds it with the host's queue and playhead. */
  createParty: (name?: string, start?: PartyStart) =>
    req<PartyState>(`/party`, {
      method: "POST",
      body: JSON.stringify({ name: name ?? "", ...start }),
    }),
  getParty: (code: string) => req<PartyState>(`/party/${encodeURIComponent(code)}`),
  /** Track ids stored on the server, scoped to any valid party actor (including anonymous guests). */
  partyCachedTracks: (code: string) =>
    req<{ ids: string[] }>(`/party/${encodeURIComponent(code)}/cached-tracks`),
  joinParty: (code: string) =>
    req<PartyState>(`/party/${encodeURIComponent(code)}/join`, { method: "POST" }),
  /** Join anonymously with a nickname; the server sets a party-scoped cookie. */
  joinPartyAsGuest: (code: string, nickname: string) =>
    req<PartyState>(`/party/${encodeURIComponent(code)}/guest`, {
      method: "POST",
      body: JSON.stringify({ nickname }),
    }),
  partyUpdateSettings: (code: string, patch: PartySettingsUpdate) =>
    req<PartyState>(`/party/${encodeURIComponent(code)}/settings?defer_auto_dj=true`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  partyAddTrack: (code: string, track: Track, insert: "end" | "next" = "end") =>
    req<void>(
      `/party/${encodeURIComponent(code)}/tracks${insert === "next" ? "?insert=next" : ""}`,
      {
        method: "POST",
        body: JSON.stringify(track),
      },
    ),
  partyRemoveTrack: (code: string, itemId: number) =>
    req<void>(`/party/${encodeURIComponent(code)}/tracks/${itemId}?defer_auto_dj=true`, {
      method: "DELETE",
    }),
  partyReorder: (code: string, ids: number[]) =>
    req<void>(`/party/${encodeURIComponent(code)}/tracks/order`, {
      method: "PATCH",
      body: JSON.stringify({ ids }),
    }),
  partySetCurrent: (code: string, index: number) =>
    req<void>(`/party/${encodeURIComponent(code)}/current?defer_auto_dj=true`, {
      method: "PATCH",
      body: JSON.stringify({ index }),
    }),
  partyPatchPlayback: (code: string, isPlaying: boolean, positionSec: number) =>
    req<void>(`/party/${encodeURIComponent(code)}/playback`, {
      method: "PATCH",
      body: JSON.stringify({ is_playing: isPlaying, position_sec: positionSec }),
    }),
  leaveParty: (code: string) =>
    req<void>(`/party/${encodeURIComponent(code)}/leave`, { method: "POST" }),
  endParty: (code: string) =>
    req<void>(`/party/${encodeURIComponent(code)}`, { method: "DELETE" }),
  kickPartyMember: (code: string, memberKey: string) =>
    req<void>(
      `/party/${encodeURIComponent(code)}/members/${encodeURIComponent(memberKey)}`,
      { method: "DELETE" },
    ),
  partySavePlaylist: (
    code: string,
    body: { name?: string; collaborative?: boolean },
  ) =>
    req<PlaylistSummary>(`/party/${encodeURIComponent(code)}/save-playlist`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  partyTransferHost: (code: string, memberKey: string) =>
    req<PartyState>(`/party/${encodeURIComponent(code)}/host`, {
      method: "PATCH",
      body: JSON.stringify({ member_key: memberKey }),
    }),
  partyAutoDjFill: (code: string, count = 5, seedItemId?: number) =>
    req<PartyState>(
      `/party/${encodeURIComponent(code)}/auto-dj/fill?count=${encodeURIComponent(String(count))}${seedItemId === undefined ? "" : `&seed_item_id=${encodeURIComponent(String(seedItemId))}`}`,
      { method: "POST", timeoutMs: DISCOVERY_TIMEOUT_MS },
    ),
  partyReact: (code: string, emoji: string) =>
    req<PartyReaction>(`/party/${encodeURIComponent(code)}/react`, {
      method: "POST",
      body: JSON.stringify({ emoji }),
    }),
  partyVoteSkip: (code: string) =>
    req<PartyVoteSkipResult>(`/party/${encodeURIComponent(code)}/vote-skip?defer_auto_dj=true`, {
      method: "POST",
    }),

  // Personal multi-device Connect mode (Spotify Connect-like WS)
  connectTicket: () => req<ConnectTicket>(`/connect/ticket`, { method: "POST" }),
  connectState: () => req<ConnectState>(`/connect/state`),

  // Playlist visibility
  setPlaylistVisibility: (id: string, isPublic: boolean) =>
    req<PlaylistSummary>(`/playlists/${encodeURIComponent(id)}/visibility`, {
      method: "PATCH",
      body: JSON.stringify({ is_public: isPublic }),
    }),

  // Karaoke Web Beta: on-demand separation, vocal alignment, and SingStar pitch data
  getKaraokeStatus: (trackId: string) =>
    req<KaraokeStatusResponse>(`/karaoke/${encodeURIComponent(trackId)}`),
  getKaraokeStatusBatch: (trackIds: string[]) =>
    req<KaraokeBatchStatusResponse>(`/karaoke/status/batch`, {
      method: "POST",
      body: JSON.stringify({ track_ids: trackIds }),
    }),
  reorderKaraokeQueue: (trackIds: string[]) =>
    req<KaraokeBatchStatusResponse>(`/karaoke/queue/reorder`, {
      method: "POST",
      body: JSON.stringify({ track_ids: trackIds }),
    }),
  getKaraokeReadyTrackIds: () =>
    req<KaraokeReadyListResponse>(`/karaoke/ready`),
  getKaraokeLibrary: (signal?: AbortSignal) =>
    req<KaraokeLibraryResponse>(`/karaoke/library`, { signal }),
  prepareKaraoke: (trackId: string, body: KaraokePrepareRequest = {}) =>
    req<KaraokeStatusResponse>(`/karaoke/${encodeURIComponent(trackId)}/prepare`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  cancelKaraoke: (trackId: string) =>
    req<KaraokeStatusResponse>(`/karaoke/${encodeURIComponent(trackId)}/prepare`, {
      method: "DELETE",
    }),
  deleteKaraokeTrack: (trackId: string) =>
    req<KaraokeStatusResponse>(`/karaoke/${encodeURIComponent(trackId)}`, {
      method: "DELETE",
    }),
  getKaraokeData: (trackId: string) =>
    req<KaraokePayloadResponse>(`/karaoke/${encodeURIComponent(trackId)}/data`, {
      timeoutMs: 60_000,
    }),
};

export { ApiError };

export function streamUrl(trackId: string, quality?: AudioQuality): string {
  const base = `${BASE}/tracks/${encodeURIComponent(trackId)}/stream`;
  return quality ? `${base}?quality=${encodeURIComponent(quality)}` : base;
}

function templateQuery(templateId: number | null): string {
  return templateId === null ? "" : `?template_id=${encodeURIComponent(String(templateId))}`;
}

/** ZIP export; `templateId` null uses the user's default (or built-in) template. */
export function playlistExportUrl(playlistId: string, templateId: number | null = null): string {
  return `${BASE}/playlists/${encodeURIComponent(playlistId)}/export${templateQuery(templateId)}`;
}

/** Single MP3 as an attachment named by the download template. */
export function trackDownloadUrl(trackId: string, templateId: number | null = null): string {
  return `${BASE}/tracks/${encodeURIComponent(trackId)}/download${templateQuery(templateId)}`;
}

export function playlistEventsUrl(playlistId: string): string {
  return `${BASE}/playlists/${encodeURIComponent(playlistId)}/events`;
}

export function socialActivityEventsUrl(): string {
  return `${BASE}/social/activity/events`;
}

export function karaokeEventsUrl(trackId: string): string {
  return `${BASE}/karaoke/${encodeURIComponent(trackId)}/events`;
}

export function karaokeGlobalEventsUrl(): string {
  return `${BASE}/karaoke/events`;
}

export function karaokeStemUrl(trackId: string, stem: "instrumental" | "vocals"): string {
  return `${BASE}/karaoke/${encodeURIComponent(trackId)}/stems/${stem}`;
}
