import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Track } from './types';
import type { AuthenticatedRequestAuthority } from './client';
import {
  addToPlaylist,
  addTracksBulk,
  checkPlaylistAddDuplicates,
  approveAdminUser,
  cleanupAdminStorage,
  createAdminInvite,
  createConnectTicket,
  createParty,
  createPlaylist,
  deduplicatePlaylist,
  deleteAdminUser,
  deleteDiagnosticEvents,
  deleteImportJob,
  deletePlaylist,
  DISCOVERY_TIMEOUT_MS,
  endParty,
  exchangeGoogleMobileLink,
  getActiveParty,
  getAdminInvites,
  getAdminStatus,
  getAdminStorage,
  getAdminUsage,
  getAdminUsers,
  getAdminUserUsage,
  getAlbum,
  getBecauseYouListened,
  getCachedTrackIds,
  getConnectState,
  getDeezerPlaylist,
  getHomeChartCollections,
  getHomeMixes,
  getImportJob,
  getImportJobs,
  getLyrics,
  getLyricsTranslation,
  getMood,
  getParty,
  getPartyCachedTrackIds,
  getPlaylist,
  getPlaylistRecommendations,
  getPlaylists,
  getPublicPlaylists,
  getRadio,
  getReleaseRadar,
  fetchWrappedExhibition,
  fetchWrappedYears,
  deviceTimeZone,
  searchAlbums,
  getTrack,
  getTrackPlayCounts,
  joinParty,
  leaveParty,
  leavePlaylist,
  likeTrack,
  likesContains,
  logout,
  partyAddTrack,
  partyKickMember,
  partyRemoveTrack,
  partyReorder,
  partySetCurrent,
  partySetPlayback,
  partyUpdateSettings,
  preloadTrack,
  recordPlay,
  register,
  removeFromPlaylist,
  removePlaylistCollaborator,
  acceptPlaylistInvitation,
  declinePlaylistInvitation,
  getMyPlaylistInvitations,
  getPlaylistOutgoingInvitations,
  invitePlaylistCollaborator,
  searchPlaylistInviteCandidates,
  withdrawPlaylistInvitation,
  removePlaylistEntry,
  removePlaylistEntries,
  reorderPlaylistEntries,
  reorderPlaylistTracks,
  setPlaylistCollaborative,
  setPlaylistVisibility,
  startGoogleMobileLink,
  startImportJob,
  unlikeTrack,
  unlikeTracks,
  updatePlaylist,
  updatePlaybackSettings,
  uploadDiagnosticEvents,
} from './endpoints';

const mocks = vi.hoisted(() => ({ apiRequest: vi.fn() }));

vi.mock('./client', () => ({ apiRequest: mocks.apiRequest }));
vi.mock('../config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config')>()),
  getApiBase: () => Promise.resolve('https://api.example.test'),
}));

describe('cold discovery request deadlines', () => {
  beforeEach(() => {
    mocks.apiRequest.mockReset();
    mocks.apiRequest.mockResolvedValue(undefined);
  });

  it.each([
    ['personal mixes', getHomeMixes, '/api/home/mixes'],
    ['listening recommendations', getBecauseYouListened, '/api/home/because-you-listened'],
    ['chart collections', getHomeChartCollections, '/api/home/charts-collections'],
    ['release radar', getReleaseRadar, '/api/home/release-radar'],
    ['mood discovery', (signal?: AbortSignal) => getMood('focus', signal), '/api/home/mood/focus'],
    ['track radio', (signal?: AbortSignal) => getRadio('42', signal), '/api/radio/42'],
    [
      'playlist recommendations',
      (signal?: AbortSignal) => getPlaylistRecommendations(7, 'a b', signal),
      '/api/playlists/7/recommendations?seed=a%20b',
    ],
    [
      'Smart Shuffle suggestions',
      (signal?: AbortSignal) => getPlaylistRecommendations(7, 's1', signal, 12),
      '/api/playlists/7/recommendations?seed=s1&limit=12',
    ],
  ] as const)('allows cold provider resolution for %s while retaining caller cancellation', async (_name, request, path) => {
    const caller = new AbortController();

    await request(caller.signal);

    expect(DISCOVERY_TIMEOUT_MS).toBe(90_000);
    expect(mocks.apiRequest).toHaveBeenCalledWith(path, expect.objectContaining({
      signal: caller.signal,
      timeoutMs: 90_000,
    }));
  });

  it('retains the shorter journal radio deadline and the same authority and signal', async () => {
    const caller = new AbortController();
    const authority = Object.freeze({}) as AuthenticatedRequestAuthority;

    await getRadio('42', caller.signal, 4_000, authority);

    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/radio/42', expect.objectContaining({
      signal: caller.signal,
      timeoutMs: 4_000,
      authenticatedRequestAuthority: authority,
    }));
  });

  it('uses the discovery deadline with an explicit radio authority when no override is supplied', async () => {
    const caller = new AbortController();
    const authority = Object.freeze({}) as AuthenticatedRequestAuthority;

    await getRadio('42', caller.signal, undefined, authority);

    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/radio/42', expect.objectContaining({
      signal: caller.signal,
      timeoutMs: 90_000,
      authenticatedRequestAuthority: authority,
    }));
  });
});

describe('API endpoint URL construction', () => {
  beforeEach(() => {
    mocks.apiRequest.mockReset();
    mocks.apiRequest.mockResolvedValue(undefined);
  });

  it.each([
    ['track metadata', () => getTrack('12/../admin?x=1#fragment'), '/api/tracks/12%2F..%2Fadmin%3Fx%3D1%23fragment'],
    ['album metadata', () => getAlbum('12/../admin?x=1#fragment'), '/api/albums/12%2F..%2Fadmin%3Fx%3D1%23fragment?summary=true'],
    ['radio', () => getRadio('12/../admin?x=1#fragment'), '/api/radio/12%2F..%2Fadmin%3Fx%3D1%23fragment'],
    ['unlike', () => unlikeTrack('12/../admin?x=1#fragment'), '/api/me/likes/12%2F..%2Fadmin%3Fx%3D1%23fragment'],
  ])('encodes the dynamic path segment for %s', (_label, request, expectedPath) => {
    request();
    expect(mocks.apiRequest).toHaveBeenCalledWith(expectedPath, expect.any(Object));
  });

  it('starts, lists and removes Spotify import jobs with their documented statuses', () => {
    startImportJob('https://open.spotify.com/playlist/abc');
    getImportJobs();
    deleteImportJob('job/../1', false);
    deleteImportJob('job/../1', true);

    expect(mocks.apiRequest).toHaveBeenNthCalledWith(1, '/api/resolve/jobs', expect.objectContaining({
      method: 'POST',
      body: { url: 'https://open.spotify.com/playlist/abc' },
      successStatuses: [202],
      decode: expect.any(Function),
    }));
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(2, '/api/resolve/jobs', expect.objectContaining({
      decode: expect.any(Function),
    }));
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(3, '/api/resolve/jobs/job%2F..%2F1', {
      method: 'DELETE',
      successStatuses: [204],
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(4, '/api/resolve/jobs/job%2F..%2F1?cancel_only=true', {
      method: 'DELETE',
      successStatuses: [204],
    });
  });

  it('encodes the track id used by the like endpoint', () => {
    const track = { id: '12/../admin?x=1#fragment' } as Track;
    likeTrack(track);
    expect(mocks.apiRequest).toHaveBeenCalledWith(
      '/api/me/likes/12%2F..%2Fadmin%3Fx%3D1%23fragment',
      { method: 'PUT', body: track },
    );
  });

  it('encodes playlist ids through the same path-segment boundary', () => {
    getPlaylist(42);
    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/playlists/42', expect.any(Object));
  });

  it('encodes the complete comma-separated likes query value', () => {
    likesContains(['12', '34']);
    expect(mocks.apiRequest).toHaveBeenCalledWith(
      '/api/me/likes/contains?ids=12%2C34',
      expect.any(Object),
    );
  });

  it('forwards a native play-event UUID as the idempotency header contract', () => {
    const track = { id: '42' } as Track;
    const eventId = '123e4567-e89b-42d3-a456-426614174000';

    recordPlay(track, 4_000, eventId);

    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/me/plays', {
      method: 'POST',
      body: track,
      timeoutMs: 4_000,
      idempotencyKey: eventId,
    });
  });

  it('sends when a journaled play happened so privacy follows the play, not the delivery', () => {
    const track = { id: '42' } as Track;
    const eventId = '123e4567-e89b-42d3-a456-426614174000';
    const playedAtMs = Date.UTC(2026, 11, 1, 22, 15, 30, 250);

    recordPlay(track, 4_000, eventId, undefined, playedAtMs);

    expect(mocks.apiRequest).toHaveBeenCalledWith(
      '/api/me/plays?played_at=2026-12-01T22%3A15%3A30.250Z',
      { method: 'POST', body: track, timeoutMs: 4_000, idempotencyKey: eventId },
    );
    expect(() => recordPlay(track, 4_000, eventId, undefined, 0)).toThrow(/playedAtMs/);
    expect(() => recordPlay(track, 4_000, eventId, undefined, Number.NaN)).toThrow(/playedAtMs/);
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 53])(
    'rejects an invalid playedAtMs %s before any request',
    (playedAtMs) => {
      expect(() => recordPlay({ id: '42' } as Track, 4_000, undefined, undefined, playedAtMs))
        .toThrow(/playedAtMs/);
      expect(mocks.apiRequest).not.toHaveBeenCalled();
    },
  );

  it('threads one opaque journal authority through PLAY and RADIO requests', () => {
    const authority = Object.freeze({}) as AuthenticatedRequestAuthority;
    const track = { id: '42' } as Track;

    recordPlay(track, 4_000, '123e4567-e89b-42d3-a456-426614174000', authority);
    getRadio('42', undefined, 4_000, authority);

    expect(mocks.apiRequest).toHaveBeenNthCalledWith(1, '/api/me/plays', {
      method: 'POST',
      body: track,
      timeoutMs: 4_000,
      authenticatedRequestAuthority: authority,
      idempotencyKey: '123e4567-e89b-42d3-a456-426614174000',
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(2, '/api/radio/42', {
      signal: undefined,
      timeoutMs: 4_000,
      authenticatedRequestAuthority: authority,
      decode: expect.any(Function),
    });
  });
});

describe('Google link endpoints', () => {
  beforeEach(() => {
    mocks.apiRequest.mockReset();
    mocks.apiRequest.mockResolvedValue(undefined);
  });

  it('use the signed-in session: no explicit origin, no noAuth, no session capture', () => {
    startGoogleMobileLink();
    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/auth/google/mobile/link/start', {
      method: 'POST',
      decode: expect.any(Function),
    });

    exchangeGoogleMobileLink('link-code', 'link-secret');
    expect(mocks.apiRequest).toHaveBeenLastCalledWith('/api/auth/google/mobile/link/exchange', {
      method: 'POST',
      body: { code: 'link-code', handoff_secret: 'link-secret' },
      decode: expect.any(Function),
    });
  });

  it('decode strictly like the sign-in start and the user payload', () => {
    startGoogleMobileLink();
    exchangeGoogleMobileLink('link-code', 'link-secret');
    const [startOptions, exchangeOptions] = mocks.apiRequest.mock.calls.map(
      (call) => call[1] as { decode: (value: unknown) => unknown },
    );
    expect(() => startOptions.decode({ auth_url: '', handoff_secret: 's', expires_in_sec: 600 }))
      .toThrow(/auth_url/);
    expect(
      startOptions.decode({
        auth_url: 'https://accounts.google.com/o/oauth2/v2/auth',
        handoff_secret: 'secret',
        expires_in_sec: 600,
      }),
    ).toEqual({
      auth_url: 'https://accounts.google.com/o/oauth2/v2/auth',
      handoff_secret: 'secret',
      expires_in_sec: 600,
    });
    expect(() => exchangeOptions.decode({ id: 1, email: 'x@example.test', google_linked: 'yes' }))
      .toThrow();
    expect(
      exchangeOptions.decode({
        id: 7,
        email: 'person@example.test',
        display_name: null,
        is_admin: false,
        is_approved: true,
        avatar_url: null,
        google_linked: true,
      }),
    ).toMatchObject({ id: 7, google_linked: true });
  });
});

describe('registration endpoint', () => {
  beforeEach(() => {
    mocks.apiRequest.mockReset();
  });

  it('posts the exact backend body and captures the new session like login', async () => {
    const request = {
      email: 'person@example.test',
      password: 'correct horse battery staple',
      display_name: 'Person',
      invite: 'invite-code',
    };
    const user = {
      id: 7,
      email: request.email,
      display_name: request.display_name,
      is_admin: false,
      is_approved: true,
      avatar_url: null,
    };
    mocks.apiRequest.mockResolvedValueOnce(user);

    await expect(register(request)).resolves.toBe(user);
    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/auth/register', {
      method: 'POST',
      body: request,
      captureSession: true,
      noAuth: true,
      decode: expect.any(Function),
    });
  });

  it('includes explicit nulls for optional backend fields', () => {
    const request = {
      email: 'person@example.test',
      password: 'password',
      display_name: null,
      invite: null,
    };

    register(request);
    expect(mocks.apiRequest).toHaveBeenCalledWith(
      '/api/auth/register',
      expect.objectContaining({ body: request }),
    );
  });
});

describe('logout endpoint', () => {
  beforeEach(() => {
    mocks.apiRequest.mockReset();
    mocks.apiRequest.mockResolvedValue({ ok: true });
  });

  it('uses a bounded unauthenticated consistency call after local logout', async () => {
    await logout();
    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/auth/logout', {
      method: 'POST',
      decode: expect.any(Function),
      noAuth: true,
      timeoutMs: 2_000,
    });
  });
});

describe('web-parity endpoint contracts', () => {
  beforeEach(() => {
    mocks.apiRequest.mockReset();
    mocks.apiRequest.mockResolvedValue(undefined);
  });

  it('constructs every playlist CRUD body and encoded membership path', () => {
    const track = { id: '12', title: 'Song' };
    getPublicPlaylists();
    createPlaylist({ name: 'Mix', description: null });
    updatePlaylist(7, { name: 'Renamed' });
    deletePlaylist(7);
    addToPlaylist(7, track);
    removeFromPlaylist(7, '12/../34');
    reorderPlaylistTracks(7, ['34', '12']);
    addTracksBulk(7, [track]);
    setPlaylistVisibility(7, true);

    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      1,
      '/api/playlists/public',
      expect.objectContaining({ decode: expect.any(Function) }),
    );
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(2, '/api/playlists', {
      method: 'POST',
      body: { name: 'Mix', description: null },
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(3, '/api/playlists/7', {
      method: 'PATCH',
      body: { name: 'Renamed' },
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(4, '/api/playlists/7', {
      method: 'DELETE',
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(5, '/api/playlists/7/tracks', {
      method: 'POST',
      body: track,
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      6,
      '/api/playlists/7/tracks/12%2F..%2F34',
      { method: 'DELETE' },
    );
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(7, '/api/playlists/7/tracks/order', {
      method: 'PATCH',
      body: { deezer_ids: ['34', '12'] },
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(8, '/api/playlists/7/tracks/bulk', {
      method: 'POST',
      body: [track],
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(9, '/api/playlists/7/visibility', {
      method: 'PATCH',
      body: { is_public: true },
      decode: expect.any(Function),
    });
  });

  it('checks for duplicates as a dry run and opts into duplicate adds explicitly', () => {
    const track = { id: '12', title: 'Song' };
    void checkPlaylistAddDuplicates(7, [track]);
    addToPlaylist(7, track, { allowDuplicates: true });
    addTracksBulk(7, [track], { allowDuplicates: true });
    addTracksBulk(7, [track], { allowDuplicates: false });

    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      1,
      '/api/playlists/7/tracks/duplicate-check',
      { method: 'POST', body: [track], signal: undefined, decode: expect.any(Function) },
    );
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      2,
      '/api/playlists/7/tracks?allow_duplicates=true',
      { method: 'POST', body: track },
    );
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      3,
      '/api/playlists/7/tracks/bulk?allow_duplicates=true',
      { method: 'POST', body: [track], decode: expect.any(Function) },
    );
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      4,
      '/api/playlists/7/tracks/bulk',
      { method: 'POST', body: [track], decode: expect.any(Function) },
    );
    expect(() => checkPlaylistAddDuplicates(7, [])).toThrow(/at least one track/);
  });

  it('binds duplicate cleanup to the revision and occurrences displayed in the preview', () => {
    const preview = {
      playlist_id: 7, revision: 3, total_duplicates: 2,
      groups: [{ keep_entry_id: 12, duplicate_entry_ids: [11, 13], title: 'Echo', artist: 'A', isrc: '' }],
    };
    deduplicatePlaylist(7, preview);
    expect(mocks.apiRequest).toHaveBeenCalledExactlyOnceWith(
      '/api/playlists/7/deduplicate',
      {
        method: 'POST',
        body: { expected_revision: 3, expected_removed_entry_ids: [11, 13] },
        decode: expect.any(Function),
      },
    );
    expect(() => deduplicatePlaylist(8, preview)).toThrow('Invalid duplicate preview');
    expect(() => deduplicatePlaylist(7, { ...preview, revision: -1 })).toThrow('Invalid duplicate preview');
  });

  it('uses stable playlist-entry paths without removing the legacy contract', () => {
    removePlaylistEntry(7, 91, 0);
    reorderPlaylistEntries(7, [92, 91], 6);

    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      1,
      '/api/playlists/7/tracks/entries/91?expected_revision=0',
      { method: 'DELETE' },
    );
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      2,
      '/api/playlists/7/tracks/entries/order?expected_revision=6',
      { method: 'PATCH', body: { entry_ids: [92, 91] } },
    );
  });

  it('posts atomic multi-select removals and rejects malformed id lists before sending', () => {
    removePlaylistEntries(7, [91, 93], 6);
    unlikeTracks(['12', '13']);

    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      1,
      '/api/playlists/7/tracks/entries/remove?expected_revision=6',
      { method: 'POST', body: { entry_ids: [91, 93] } },
    );
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      2,
      '/api/me/likes/remove',
      { method: 'POST', body: { deezer_ids: ['12', '13'] } },
    );
    expect(() => removePlaylistEntries(7, [], 6)).toThrow(/at least one id/);
    expect(() => removePlaylistEntries(7, [1, 1], 6)).toThrow(/repeated id/);
    expect(() => removePlaylistEntries(7, [1], -1)).toThrow(/Invalid playlist revision/);
    expect(() => unlikeTracks(Array.from({ length: 501 }, (_, i) => String(i)))).toThrow(/at most 500/);
    expect(mocks.apiRequest).toHaveBeenCalledTimes(2);
  });

  it('constructs every collaborative playlist endpoint with exact paths, encoding, bodies, and statuses', () => {
    const signal = new AbortController().signal;
    getPlaylists(signal);
    getPlaylists(signal, 'collaborative');
    createPlaylist({ name: 'Shared', description: null, is_collaborative: true });
    setPlaylistCollaborative(7, true);
    searchPlaylistInviteCandidates(7, '  Jule & Co/  ', signal);
    getPlaylistOutgoingInvitations(7, signal);
    invitePlaylistCollaborator(7, 9);
    withdrawPlaylistInvitation(7, 9);
    getMyPlaylistInvitations(signal);
    acceptPlaylistInvitation(77);
    declinePlaylistInvitation(77);
    removePlaylistCollaborator(7, 9);
    leavePlaylist(7);

    expect(mocks.apiRequest).toHaveBeenNthCalledWith(1, '/api/playlists', {
      signal,
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(2, '/api/playlists?scope=collaborative', {
      signal,
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(3, '/api/playlists', {
      method: 'POST',
      body: { name: 'Shared', description: null, is_collaborative: true },
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(4, '/api/playlists/7/collaborative', {
      method: 'PATCH',
      body: { is_collaborative: true },
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      5,
      '/api/playlists/7/invite-candidates?q=Jule%20%26%20Co%2F',
      { signal, decode: expect.any(Function) },
    );
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(6, '/api/playlists/7/invitations', {
      signal,
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(7, '/api/playlists/7/invitations', {
      method: 'POST',
      body: { user_id: 9 },
      successStatuses: [201],
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(8, '/api/playlists/7/invitations/9', {
      method: 'DELETE',
      successStatuses: [204],
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(9, '/api/playlists/invitations', {
      signal,
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(10, '/api/playlists/invitations/77/accept', {
      method: 'POST',
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(11, '/api/playlists/invitations/77/decline', {
      method: 'POST',
      successStatuses: [204],
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(12, '/api/playlists/7/collaborators/9', {
      method: 'DELETE',
      successStatuses: [204],
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(13, '/api/playlists/7/leave', {
      method: 'POST',
      successStatuses: [204],
    });
  });

  it('refuses a blank invite-candidate search before any request', () => {
    expect(() => searchPlaylistInviteCandidates(7, '   ')).toThrow(/non-empty display-name query/);
    expect(mocks.apiRequest).not.toHaveBeenCalled();
  });

  it('routes album search through the generated operation descriptor', () => {
    const signal = new AbortController().signal;
    searchAlbums('AC/DC & Friends', signal);

    expect(mocks.apiRequest).toHaveBeenCalledWith(
      '/api/search?q=AC%2FDC%20%26%20Friends&type=album',
      expect.objectContaining({
        method: 'GET',
        noAuth: true,
        signal,
        successStatuses: [200],
        decode: expect.any(Function),
      }),
    );
  });

  it('requests lyrics translations with a Groq-sized timeout', () => {
    getLyricsTranslation('12', 'en', 'ai');
    expect(mocks.apiRequest).toHaveBeenCalledWith(
      '/api/lyrics/translation?deezer_id=12&lang=en&variant=ai',
      expect.objectContaining({ decode: expect.any(Function), timeoutMs: 120_000 }),
    );
  });

  it('asks for word times with its own variant and none for the default text', () => {
    getLyrics('Artist', 'Title', '12', undefined, 'words');
    getLyrics('Artist', 'Title', '12', undefined, 'default');

    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      1,
      '/api/lyrics?artist=Artist&title=Title&deezer_id=12&variant=words',
      expect.objectContaining({ timeoutMs: 30_000, lyricAction: 'open' }),
    );
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      2,
      '/api/lyrics?artist=Artist&title=Title&deezer_id=12',
      expect.objectContaining({ timeoutMs: 30_000, lyricAction: 'open' }),
    );
  });

  it('encodes resolve, lyrics, import, cache, preload, and play-count requests', () => {
    getImportJob('ab/../cd');
    getDeezerPlaylist('12/../34');
    getLyrics('AC/DC', 'One & Two', '12');
    getCachedTrackIds();
    preloadTrack('12/../34');
    getTrackPlayCounts([{ id: '12', artist: 'AC/DC', title: 'One & Two' }]);

    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      1,
      '/api/resolve/jobs/ab%2F..%2Fcd',
      expect.objectContaining({
        decode: expect.any(Function),
        signal: undefined,
      }),
    );
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      2,
      '/api/deezer-playlist/12%2F..%2F34?summary=true',
      expect.objectContaining({ decode: expect.any(Function) }),
    );
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      3,
      '/api/lyrics?artist=AC%2FDC&title=One%20%26%20Two&deezer_id=12',
      expect.objectContaining({
        decode: expect.any(Function),
        signal: undefined,
        timeoutMs: 30_000, lyricAction: 'open',
      }),
    );
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      4,
      '/api/cached-tracks',
      expect.objectContaining({ decode: expect.any(Function) }),
    );
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(5, '/api/tracks/12%2F..%2F34/preload', {
      method: 'POST',
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(6, '/api/track-plays', {
      method: 'POST',
      body: { tracks: [{ id: '12', artist: 'AC/DC', title: 'One & Two' }] },
      signal: undefined,
      decode: expect.any(Function),
    });
  });

  it('forwards an optional cancellation signal and bounded preload timeout', () => {
    const controller = new AbortController();
    preloadTrack('12', { signal: controller.signal, timeoutMs: 900 });

    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/tracks/12/preload', {
      method: 'POST',
      signal: controller.signal,
      timeoutMs: 900,
    });
    preloadTrack('12', { quality: 'saver' });
    expect(mocks.apiRequest).toHaveBeenLastCalledWith('/api/tracks/12/preload?quality=saver', { method: 'POST' });
  });

  it('refreshes a party without joining again after a missed kick', () => {
    getParty('AB/C?');
    expect(mocks.apiRequest).toHaveBeenCalledWith(
      '/api/party/AB%2FC%3F?require_member=true',
      expect.objectContaining({ decode: expect.any(Function) }),
    );
  });

  it('constructs encoded party REST actions and authoritative playback bodies', () => {
    createParty({ name: 'Night' });
    joinParty('AB/C?');
    partyAddTrack('AB/C?', { id: '12' });
    partyRemoveTrack('AB/C?', 9);
    partyReorder('AB/C?', [9, 4]);
    partySetCurrent('AB/C?', 1);
    partySetPlayback('AB/C?', { is_playing: true, position_sec: 4.5 });
    leaveParty('AB/C?');

    expect(mocks.apiRequest).toHaveBeenNthCalledWith(1, '/api/party', {
      method: 'POST',
      body: { name: 'Night' },
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(2, '/api/party/AB%2FC%3F/join', {
      method: 'POST',
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(3, '/api/party/AB%2FC%3F/tracks', {
      method: 'POST',
      body: { id: '12' },
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(4, '/api/party/AB%2FC%3F/tracks/9?defer_auto_dj=true', {
      method: 'DELETE',
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(5, '/api/party/AB%2FC%3F/tracks/order', {
      method: 'PATCH',
      body: { ids: [9, 4] },
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(6, '/api/party/AB%2FC%3F/current?defer_auto_dj=true', {
      method: 'PATCH',
      body: { index: 1 },
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(7, '/api/party/AB%2FC%3F/playback', {
      method: 'PATCH',
      body: { is_playing: true, position_sec: 4.5 },
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(8, '/api/party/AB%2FC%3F/leave', {
      method: 'POST',
    });
  });

  it('constructs Jam management and Connect REST requests with exact paths and queries', () => {
    getActiveParty();
    partyAddTrack('AB/C?', { id: '12' }, 'next');
    partyUpdateSettings('AB/C?', { name: 'Friday Jam', guests_can_control: true });
    endParty('AB/C?');
    partyKickMember('AB/C?', 'u:9/test');
    getPartyCachedTrackIds('AB/C?');
    createConnectTicket();
    getConnectState();

    expect(mocks.apiRequest).toHaveBeenNthCalledWith(1, '/api/party/active', {
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(2, '/api/party/AB%2FC%3F/tracks?insert=next', {
      method: 'POST',
      body: { id: '12' },
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(3, '/api/party/AB%2FC%3F/settings?defer_auto_dj=true', {
      method: 'PATCH',
      body: { name: 'Friday Jam', guests_can_control: true },
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(4, '/api/party/AB%2FC%3F', {
      method: 'DELETE',
      successStatuses: [204],
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(5, '/api/party/AB%2FC%3F/members/u%3A9%2Ftest', {
      method: 'DELETE',
      successStatuses: [204],
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(6, '/api/party/AB%2FC%3F/cached-tracks', {
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(7, '/api/connect/ticket', {
      method: 'POST',
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(8, '/api/connect/state', {
      decode: expect.any(Function),
    });
  });

  it('uses strict decoders for admin reads/results and exact mutation routes', () => {
    getAdminUsers();
    approveAdminUser(4);
    deleteAdminUser(5);
    getAdminStatus();
    getAdminStorage();
    cleanupAdminStorage();
    getAdminInvites();
    createAdminInvite();
    getAdminUsage('7d');
    getAdminUserUsage(9, '30d');

    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      1,
      '/api/admin/users',
      expect.objectContaining({ decode: expect.any(Function) }),
    );
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(2, '/api/admin/users/4/approve', {
      method: 'PUT',
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(3, '/api/admin/users/5', {
      method: 'DELETE',
    });
    for (const call of [4, 5, 6, 7, 8, 9, 10]) {
      expect(mocks.apiRequest.mock.calls[call - 1]?.[1]).toEqual(
        expect.objectContaining({ decode: expect.any(Function) }),
      );
    }
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      9,
      '/api/admin/usage?range=7d',
      expect.objectContaining({ decode: expect.any(Function) }),
    );
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(
      10,
      '/api/admin/usage/users/9?range=30d',
      expect.objectContaining({ decode: expect.any(Function) }),
    );
    expect(() => getAdminUsage('invalid' as never)).toThrow(/Unsupported admin usage range/);
    expect(() => getAdminUserUsage(0, 'all')).toThrow(/positive integer userId/);
  });

  it('requests the Hörjahr years with the encoded device zone and a strict decoder', () => {
    const controller = new AbortController();
    void fetchWrappedYears('America/Argentina/Buenos_Aires', controller.signal);

    expect(mocks.apiRequest).toHaveBeenCalledWith(
      '/api/me/stats/wrapped/years?tz=America%2FArgentina%2FBuenos_Aires',
      expect.objectContaining({ signal: controller.signal, decode: expect.any(Function) }),
    );
    const decode = mocks.apiRequest.mock.calls[0][1].decode as (value: unknown) => unknown;
    expect(decode({ years: [2026, 2025], current_year: 2026 })).toEqual({ years: [2026, 2025], current_year: 2026 });
    expect(() => decode({ years: [2025, 2026], current_year: 2026 })).toThrow(/descending/);
  });

  it('returns the decoded exhibition plus native JSON with absolute image URLs', async () => {
    const raw = JSON.parse(readFileSync('src/test/fixtures/wrappedExhibition.json', 'utf8')) as {
      tracks: { cover: string | null }[];
    };
    raw.tracks[0].cover = '/api/media/cover/1.jpg';
    mocks.apiRequest.mockImplementation((_path: string, opts: { decode: (value: unknown) => unknown }) =>
      Promise.resolve(opts.decode(raw)),
    );
    const result = await fetchWrappedExhibition(2026, 'Europe/Berlin');

    expect(mocks.apiRequest).toHaveBeenCalledWith(
      '/api/me/stats/wrapped/exhibition?year=2026&tz=Europe%2FBerlin',
      expect.objectContaining({ decode: expect.any(Function) }),
    );
    expect(result.data.year).toBe(2026);
    // The decoded data keeps the server path; the native JSON gets the API origin.
    expect(result.data.tracks[0].cover).toBe('/api/media/cover/1.jpg');
    const native = JSON.parse(result.json) as { tracks: { cover: string | null }[] };
    expect(native.tracks[0].cover).toBe('https://api.example.test/api/media/cover/1.jpg');
    await expect(fetchWrappedExhibition(2026.5, 'Europe/Berlin')).rejects.toThrow(/integer/);
  });

  it('names an unknown device time zone instead of guessing one', () => {
    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockReturnValue({
      resolvedOptions: () => ({ timeZone: '' }),
    } as unknown as Intl.DateTimeFormat);
    try {
      expect(() => deviceTimeZone()).toThrow('Gerätezeitzone unbekannt');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('client diagnostics endpoints', () => {
  beforeEach(() => {
    mocks.apiRequest.mockReset();
    mocks.apiRequest.mockResolvedValue(undefined);
  });

  it('uploads events, deletes them and patches a partial privacy object', () => {
    const event = {
      event_id: '00000000-0000-4000-8000-000000000001',
      created_at_ms: 1_790_000_000_000,
      kind: 'mixer' as const,
      code: 'mixer-clipping',
      detail: { clipped_frames: 480 },
      from_track_id: null,
      to_track_id: null,
      app_version: '1.0.36 (136)',
      device_model: 'Test Phone',
      android_sdk: 35,
    };
    uploadDiagnosticEvents([event]);
    deleteDiagnosticEvents();
    updatePlaybackSettings({ privacy: { diagnostics_include_tracks: false } });

    expect(mocks.apiRequest).toHaveBeenNthCalledWith(1, '/api/diagnostics/events', {
      method: 'POST',
      body: { events: [event] },
      successStatuses: [200],
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(2, '/api/diagnostics/events', {
      method: 'DELETE',
      successStatuses: [200],
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(3, '/api/me/settings', expect.objectContaining({
      method: 'PATCH',
      body: { privacy: { diagnostics_include_tracks: false } },
    }));
    const uploadDecode = mocks.apiRequest.mock.calls[0]?.[1].decode as (value: unknown) => unknown;
    expect(uploadDecode({ accepted: 1, duplicates: 0 })).toEqual({ accepted: 1, duplicates: 0 });
    const deleteDecode = mocks.apiRequest.mock.calls[1]?.[1].decode as (value: unknown) => unknown;
    expect(() => deleteDecode({})).toThrow('DiagnosticEventsDeleted.deleted');
  });
});
