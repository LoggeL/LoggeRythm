import { describe, expect, it } from 'vitest';
import {
  NOW_PLAYING_MAX_ARTWORK_SIZE,
  NOW_PLAYING_SHORT_SCREEN_ARTWORK_FLOOR,
  nowPlayingArtworkFloor,
  nowPlayingArtworkSize,
} from './nowPlayingLayout';

describe('Now Playing responsive artwork bounds', () => {
  it('uses the available content width on a portrait phone', () => {
    expect(nowPlayingArtworkSize(360, 800)).toBe(304);
  });

  it('shrinks for a short landscape window so controls can scroll below it', () => {
    expect(nowPlayingArtworkSize(800, 360)).toBeCloseTo(151.2);
  });

  it('caps tablet artwork and never exceeds a very narrow viewport', () => {
    expect(nowPlayingArtworkSize(1000, 1200)).toBe(NOW_PLAYING_MAX_ARTWORK_SIZE);
    expect(nowPlayingArtworkSize(120, 200)).toBe(64);
  });

  it('lets the cover shrink for the controls, but never asks for more than its own size', () => {
    expect(nowPlayingArtworkFloor(nowPlayingArtworkSize(411, 914))).toBe(NOW_PLAYING_SHORT_SCREEN_ARTWORK_FLOOR);
    const tiny = nowPlayingArtworkSize(120, 200);
    expect(nowPlayingArtworkFloor(tiny)).toBe(tiny);
  });

  it('fails closed for non-finite dimensions', () => {
    expect(nowPlayingArtworkSize(Number.NaN, Number.POSITIVE_INFINITY)).toBe(0);
  });
});
