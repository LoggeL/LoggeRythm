import { describe, expect, it } from 'vitest';
import type { MediaItem } from './player';
import {
  queueIsRecommendationOf,
  smartShuffleOrder,
  smartShuffleRecommendationTarget,
  withQueueRecommendation,
} from './queueContract';

const identity = () => 0.999999;

function describeSlots(playlistCount: number, recommendationCount: number, random = identity) {
  return smartShuffleOrder(playlistCount, recommendationCount, random).map((slot) =>
    slot.kind === 'playlist' ? `p${slot.index}` : `r${slot.index}`);
}

describe('Smart Shuffle queue order', () => {
  it('puts one suggestion after every three playlist songs while suggestions remain', () => {
    expect(describeSlots(7, 5)).toEqual(['p0', 'p1', 'p2', 'r0', 'p3', 'p4', 'p5', 'r1', 'p6']);
    expect(describeSlots(9, 1)).toEqual(['p0', 'p1', 'p2', 'r0', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8']);
  });

  it('ends a playlist shorter than one run with a single suggestion', () => {
    expect(describeSlots(2, 3)).toEqual(['p0', 'p1', 'r0']);
  });

  it('shuffles every playlist song exactly once and starts with a playlist song', () => {
    const slots = smartShuffleOrder(12, 4, () => 0);
    expect(slots[0].kind).toBe('playlist');
    const playlist = slots.filter((slot) => slot.kind === 'playlist').map((slot) => slot.index);
    expect([...playlist].sort((a, b) => a - b)).toEqual([...Array(12).keys()]);
    expect(playlist).not.toEqual([...Array(12).keys()]);
    expect(slots.filter((slot) => slot.kind === 'recommendation')).toHaveLength(4);
  });

  it('rejects empty inputs and a broken random source loudly', () => {
    expect(() => smartShuffleOrder(0, 1, identity)).toThrow('at least one playlist song');
    expect(() => smartShuffleOrder(3, 0, identity)).toThrow('at least one suggestion');
    expect(() => smartShuffleOrder(3, 1, () => 1)).toThrow('random source returned 1');
  });

  it('asks for one suggestion per run, at least one and at most the API bound', () => {
    expect(smartShuffleRecommendationTarget(1)).toBe(1);
    expect(smartShuffleRecommendationTarget(10)).toBe(3);
    expect(smartShuffleRecommendationTarget(500)).toBe(30);
    expect(() => smartShuffleRecommendationTarget(0)).toThrow('at least one playlist song');
  });
});

describe('Smart Shuffle recommendation marker', () => {
  const plain: MediaItem = { mediaId: 'queue:1:0:a', url: 'https://a', extras: { radio: false } };

  it('marks suggestions and reads unmarked items as ordinary', () => {
    expect(queueIsRecommendationOf(plain)).toBe(false);
    const marked = withQueueRecommendation(plain);
    expect(queueIsRecommendationOf(marked)).toBe(true);
    expect(marked.extras?.radio).toBe(false);
  });

  it('treats any other marker value as corrupt', () => {
    expect(() =>
      queueIsRecommendationOf({ ...plain, extras: { queueRecommendation: 'yes' } }),
    ).toThrow('invalid queueRecommendation "yes"');
  });
});
