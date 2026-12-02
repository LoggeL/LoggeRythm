import { describe, expect, it } from 'vitest';
import type { Track } from '../../api/types';
import {
  newRecommendationSeed,
  recommendationsQueueContext,
  SmartShuffleUnavailableError,
  smartShuffleSuggestions,
  visibleRecommendations,
} from './playlistRecommendationsModel';

const track = (id: string) => ({ id, title: `Song ${id}` }) as Track;

describe('playlist recommendations model', () => {
  it('drops songs already in the playlist and repeated suggestions', () => {
    const shown = visibleRecommendations(
      [track('1'), track('2'), track('3'), track('2')],
      new Set(['1']),
    );
    expect(shown.map((t) => t.id)).toEqual(['2', '3']);
  });

  it('keeps only new Smart Shuffle suggestions and fails loudly when none remain', () => {
    expect(
      smartShuffleSuggestions([track('1'), track('2'), track('2')], [track('1')]).map((t) => t.id),
    ).toEqual(['2']);
    expect(() => smartShuffleSuggestions([track('1')], [track('1')])).toThrow(
      SmartShuffleUnavailableError,
    );
  });

  it('draws distinct non-empty seeds', () => {
    expect(newRecommendationSeed(() => 0)).toBe('0');
    expect(newRecommendationSeed(() => 0.5)).not.toBe(newRecommendationSeed(() => 0.25));
  });

  it('builds a discover queue context per playlist and rejects bad ids', () => {
    expect(recommendationsQueueContext(4, 'Passende Titel')).toEqual({
      type: 'discover',
      id: 'playlist-recommendations:4',
      label: 'Passende Titel',
    });
    expect(() => recommendationsQueueContext(0, 'x')).toThrow('positive playlist id');
  });
});
