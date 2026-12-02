import { describe, expect, it } from 'vitest';
import {
  decodePersonalArtistStatsWire,
  decodePersonalTrackStatsWire,
  mapPersonalArtistStatsWire,
  mapPersonalTrackStatsWire,
  PersonalStatsContractError,
  requirePersonalStatsId,
} from './personalStats';

const track = {
  id: '3135556',
  title: 'Schrei nach Liebe',
  artist: 'Die Ärzte',
  artist_id: '9',
  artists: [{ id: '9', name: 'Die Ärzte' }],
  album: 'Die Bestie in Menschengestalt',
  album_id: '7',
  cover: '',
  duration_sec: 245,
};

const playedWire = {
  artist_id: '9',
  play_count: 5,
  listening_sec: 1225,
  first_played_at: '2025-11-15T20:00:00Z',
  last_played_at: '2026-12-01T20:00:00Z',
  top_tracks: [{ track, play_count: 5 }],
};

describe('personal stats wire', () => {
  it('maps a played artist into the product model', () => {
    const stats = mapPersonalArtistStatsWire(decodePersonalArtistStatsWire(playedWire), '9');
    expect(stats).toMatchObject({
      artistId: '9',
      playCount: 5,
      listeningSec: 1225,
      firstPlayedAt: '2025-11-15T20:00:00Z',
      lastPlayedAt: '2026-12-01T20:00:00Z',
    });
    expect(stats.topTracks).toEqual([{ track, playCount: 5 }]);
  });

  it('accepts the zero state and rejects contradictions loudly', () => {
    const zero = {
      artist_id: '9', play_count: 0, listening_sec: 0,
      first_played_at: null, last_played_at: null, top_tracks: [],
    };
    expect(mapPersonalArtistStatsWire(decodePersonalArtistStatsWire(zero), '9').playCount).toBe(0);
    expect(() => mapPersonalArtistStatsWire(
      decodePersonalArtistStatsWire({ ...zero, top_tracks: [{ track, play_count: 1 }] }), '9',
    )).toThrow(PersonalStatsContractError);
    expect(() => mapPersonalArtistStatsWire(
      decodePersonalArtistStatsWire({ ...playedWire, last_played_at: null }), '9',
    )).toThrow(/dates are required/);
    expect(() => mapPersonalArtistStatsWire(
      decodePersonalArtistStatsWire({ ...playedWire, top_tracks: [{ track, play_count: 6 }] }), '9',
    )).toThrow(/exceed play_count/);
    expect(() => mapPersonalArtistStatsWire(decodePersonalArtistStatsWire(playedWire), '10'))
      .toThrow(/answered for artist 9/);
    expect(() => decodePersonalArtistStatsWire({ ...playedWire, last_played_at: '2026-12-01T20:00:00' }))
      .toThrow(/with offset/);
  });

  it('maps track stats', () => {
    const wire = decodePersonalTrackStatsWire({
      deezer_id: '3135556', play_count: 0, first_played_at: null, last_played_at: null,
    });
    expect(mapPersonalTrackStatsWire(wire, '3135556')).toEqual({
      deezerId: '3135556', playCount: 0, firstPlayedAt: null, lastPlayedAt: null,
    });
    expect(() => decodePersonalTrackStatsWire({
      deezer_id: '3135556', play_count: -1, first_played_at: null, last_played_at: null,
    })).toThrow(/safe integer/);
  });

  it('refuses ids the API would reject before any request', () => {
    expect(requirePersonalStatsId(' 27 ', 'artist')).toBe('27');
    expect(() => requirePersonalStatsId('0', 'artist')).toThrow(/not a Deezer id/);
    expect(() => requirePersonalStatsId('abc', 'track')).toThrow(/not a Deezer id/);
  });
});
