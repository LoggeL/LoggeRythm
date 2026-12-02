import { describe, expect, it, vi } from 'vitest';
import type { Track } from '../../api/types';
import { recommendationPlaylistId } from './useQueueRecommendationAdd';

vi.mock('react-native', () => ({ AccessibilityInfo: { announceForAccessibility: vi.fn() } }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: vi.fn() }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: vi.fn() }));
vi.mock('../../config', () => ({ getCurrentApiBase: vi.fn() }));
vi.mock('../../data', () => ({
  invalidatePlaylistCaches: vi.fn(),
  musicCacheScope: vi.fn(),
  musicRepository: { addToPlaylist: vi.fn() },
}));
vi.mock('../../player/errors', () => ({ reportPlayerError: vi.fn() }));
vi.mock('../library/autoBrowse', () => ({ refreshAutoBrowse: vi.fn() }));

const track = { id: 'r1', title: 'Suggestion' } as Track;

describe('recommendationPlaylistId', () => {
  it('reads the playlist a Smart Shuffle suggestion was mixed into', () => {
    expect(
      recommendationPlaylistId({
        stableId: 's',
        context: { type: 'playlist', id: '42', label: 'Night Drive' },
        track,
      }),
    ).toBe(42);
  });

  it('refuses to guess a playlist for a suggestion without playlist context', () => {
    expect(() =>
      recommendationPlaylistId({
        stableId: 's',
        context: { type: 'album', id: '7', label: 'Album' },
        track,
      }),
    ).toThrow('has no playlist context');
    expect(() => recommendationPlaylistId({ stableId: 's', context: null, track })).toThrow(
      'has no playlist context',
    );
    expect(() =>
      recommendationPlaylistId({
        stableId: 's',
        context: { type: 'playlist', id: 'abc', label: 'Broken' },
        track,
      }),
    ).toThrow('invalid playlist id abc');
  });
});
