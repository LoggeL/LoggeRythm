import { describe, expect, it, vi } from 'vitest';
import { mountWithHooks } from '../components/blend/blendTestHarness';
import type { SharedSearch } from '../navigationLinks';
import { initialSearchInput } from '../screens/searchModel';
import { getSpotifyImportRequestForScope, receiveSpotifySharedText } from '../share/spotifyImport';
import { useSharedSearch } from './useSharedSearch';

vi.mock('react', async (importOriginal) =>
  (await import('../components/blend/blendTestHarness')).mockReact(await importOriginal<object>()),
);

describe('shared search handoff', () => {
  it('initializes a cold link, replaces an existing search, and accepts a repeated link', () => {
    const acknowledge = vi.fn();
    const screen = mountWithHooks<Partial<SharedSearch>>((params) => {
      const { serial, search } = useSharedSearch(params, 'scope', acknowledge);
      const state = initialSearchInput(search?.q);
      return [serial, state.input, state.publishedQuery, search?.track];
    }, { q: 'Winter Window' });
    try {
      expect(screen.tree()).toEqual([1, 'Winter Window', 'Winter Window', undefined]);
      screen.update({ q: undefined, track: undefined });
      expect(screen.tree()).toEqual([1, 'Winter Window', 'Winter Window', undefined]);
      receiveSpotifySharedText('spotify:track:123', 'scope');
      screen.update({ q: 'Schön  &  laut', track: '345' });
      expect(getSpotifyImportRequestForScope('scope')).toBeNull();
      expect(screen.tree()).toEqual([2, 'Schön & laut', 'Schön & laut', '345']);
      screen.update({});
      screen.update({ q: 'Schön  &  laut', track: '345' });
      expect(screen.tree()).toEqual([3, 'Schön & laut', 'Schön & laut', '345']);
      expect(acknowledge).toHaveBeenCalledTimes(3);
    } finally {
      screen.unmount();
    }
  });
});
