import { describe, expect, it, vi } from 'vitest';
import type { Track } from '../api/types';

vi.mock('../data', () => ({ likesMutationFilter: vi.fn(), musicQueries: {} }));
vi.mock('./autoLikedDownloads', () => ({}));
vi.mock('./downloadSettings', () => ({}));
vi.mock('./hooks', () => ({}));

const { autoLikedSyncLikes } = await import('./useAutoLikedOfflineSync');

const liked = [{ id: '1' }] as Track[];

describe('auto-offline liked songs input', () => {
  it('waits while a like change is pending so an unconfirmed unlike releases no download', () => {
    expect(autoLikedSyncLikes(true, liked, true)).toBeUndefined();
  });

  it('plans from the settled likes, and releases everything when the feature is off', () => {
    expect(autoLikedSyncLikes(true, liked, false)).toBe(liked);
    expect(autoLikedSyncLikes(true, null, false)).toBeNull();
    expect(autoLikedSyncLikes(false, liked, true)).toBeNull();
  });
});
