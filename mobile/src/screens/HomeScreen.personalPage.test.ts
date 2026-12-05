import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const homeSource = readFileSync(fileURLToPath(new URL('./HomeScreen.tsx', import.meta.url)), 'utf8');
const feedSource = readFileSync(fileURLToPath(new URL('./useHomeFeed.ts', import.meta.url)), 'utf8');
const modelSource = readFileSync(fileURLToPath(new URL('./homeModel.ts', import.meta.url)), 'utf8');

describe('HomeScreen is the personal page', () => {
  it('keeps the personal sections', () => {
    for (const id of ['recently-heard', 'release-radar', 'because-you-listened', 'mood']) {
      expect(homeSource).toContain(`id="${id}"`);
    }
    expect(homeSource).toContain('<FriendsListeningSection');
    // One "Für dich" rail carries the personal mixes and the other mixes.
    expect(homeSource).toContain('<ForYouHomeSection');
    expect(homeSource).not.toContain('id="mixes"');
    expect(homeSource).not.toContain('PersonalMixesHomeSection');
  });

  it('does not repeat the Entdecken shelves', () => {
    for (const id of ['chart-collections', 'charts', 'new-releases', 'community-playlists', 'genres']) {
      expect(homeSource).not.toContain(`id="${id}"`);
    }
    for (const source of ['musicQueries.charts', 'useReleasesSnapshot', 'musicQueries.publicPlaylists', 'musicQueries.genres', "'charts'"]) {
      expect(feedSource).not.toContain(source);
    }
  });

  it('has no search shortcut of its own; search lives in the Suche tab', () => {
    expect(homeSource).not.toContain('home-search-action');
    expect(homeSource).not.toContain('onOpenSearch');
    expect(homeSource).not.toContain('name="magnify"');
    expect(modelSource).not.toContain('onOpenSearch');
  });

  it('registers TV fallback focus targets, gates preferredFocus on isFocused, and avoids unmatched checkpoint pushes', () => {
    expect(homeSource).toContain('tvFocusRegistry.register(');
    expect(homeSource).toContain('const focusPrimary = tv.isTv && isFocused && primaryFocusRequested;');
    expect(homeSource).not.toContain('pushCheckpoint(');
  });

  it('gives TV focus to something playable instead of a mood chip row', () => {
    expect(homeSource).toContain('{tv.isTv ? null : (');
    expect(homeSource).toContain('hasTVPreferredFocus={focusPrimary && index === 0 ? true : undefined}');
    expect(homeSource).toContain('preferFirstCard={focusPrimary && noHistory}');
  });
});
