/* eslint-disable import/first */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../track/StandardTrackRow', () => ({ default: 'StandardTrackRow' }));
vi.mock('./CatalogSkeletons', () => ({ CatalogBlockSkeleton: 'CatalogBlockSkeleton' }));
vi.mock('../library/InlineNotice', () => ({ InlineNotice: 'InlineNotice' }));
vi.mock('../ui', () => ({
  AppText: 'AppText',
  Card: 'Card',
  SectionHeader: 'SectionHeader',
}));

import type React from 'react';
import type { PersonalArtistStats, PersonalArtistTrackStat } from '../../domain/listeningStats';
import { catalogStrings } from '../../screens/catalogStrings';
import { byTestId, elements, queryByTestId } from '../../test/render';
import {
  ArtistPersonalStatsCard,
  artistPersonalStatsView,
  type ArtistPersonalStatsQuery,
} from './ArtistPersonalStatsCard';

const NOW = new Date('2026-12-02T12:00:00Z');

function topTrack(id: string, playCount: number): PersonalArtistTrackStat {
  return {
    playCount,
    track: {
      id,
      title: `Song ${id}`,
      artist: 'Die Ärzte',
      artist_id: '9',
      artists: [{ id: '9', name: 'Die Ärzte' }],
      album: 'Album',
      album_id: '7',
      cover: '',
      duration_sec: 180,
    },
  };
}

const played: PersonalArtistStats = {
  artistId: '9',
  playCount: 42,
  listeningSec: 7_500,
  firstPlayedAt: '2025-11-15T12:00:00Z',
  lastPlayedAt: '2026-12-01T12:00:00Z',
  topTracks: Array.from({ length: 7 }, (_, index) => topTrack(String(100 + index), 7 - index)),
};

const never: PersonalArtistStats = {
  artistId: '9',
  playCount: 0,
  listeningSec: 0,
  firstPlayedAt: null,
  lastPlayedAt: null,
  topTracks: [],
};

function query(overrides: Partial<ArtistPersonalStatsQuery> = {}): ArtistPersonalStatsQuery {
  return {
    data: played,
    error: null,
    isFetching: false,
    refetch: vi.fn(),
    ...overrides,
  };
}

const handlers = {
  onToggleExpanded: vi.fn(),
  onPlayTrack: vi.fn(),
  onTrackActions: vi.fn(),
  onOpenAlbum: vi.fn(),
  onOpenArtist: vi.fn(),
};

function render(stats: ArtistPersonalStatsQuery, expanded = false): React.ReactNode {
  return ArtistPersonalStatsCard({
    artistName: 'Die Ärzte',
    stats,
    expanded,
    playbackContextId: '9:personal',
    now: NOW,
    locale: 'de',
    ...handlers,
  });
}

function rows(tree: React.ReactNode) {
  return elements(tree).filter((element) => element.type === 'StandardTrackRow');
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ArtistPersonalStatsCard', () => {
  it('is hidden entirely when the artist was never played', () => {
    expect(artistPersonalStatsView(query({ data: never }))).toEqual({ kind: 'hidden' });
    expect(render(query({ data: never }))).toBeNull();
  });

  it('shows a skeleton while loading', () => {
    const tree = render(query({ data: undefined, isFetching: true }));
    const skeleton = byTestId(tree, 'artist-personal-stats-loading');
    expect(skeleton.props.accessibilityLabel).toBe(catalogStrings.artist.personal.loading);
  });

  it('shows the standard InlineNotice with a working retry on error, never a silent hide', () => {
    const refetch = vi.fn();
    const tree = render(query({ data: undefined, error: new Error('HTTP 503'), refetch }));
    const notice = byTestId(tree, 'artist-personal-stats-error');
    expect(notice.type).toBe('InlineNotice');
    expect(notice.props.message).toBe(catalogStrings.artist.personal.failed);
    (notice.props.retry as { onRetry: () => void }).onRetry();
    expect(refetch).toHaveBeenCalledTimes(1);

    // A failed refetch over a cached zero still reports instead of hiding.
    const overZero = render(query({ data: never, error: new Error('HTTP 503') }));
    expect(queryByTestId(overZero, 'artist-personal-stats-error')).not.toBeNull();
  });

  it('summarizes the plays and lists five most played rows with „{n}×" badges', () => {
    const tree = render(query());
    const summary = byTestId(tree, 'artist-personal-stats-summary');
    expect(summary.props.children).toBe(
      '42× gehört · 2 Std. 5 Min. · seit November 2025 · zuletzt gestern',
    );
    const title = elements(tree).find(
      (element) => element.type === 'AppText' && element.props.accessibilityRole === 'header',
    );
    expect(title?.props.children).toBe('Du & Die Ärzte');

    const listed = rows(tree);
    expect(listed).toHaveLength(5);
    expect(listed[0].props.badge).toEqual({ text: '7×', accessibilityLabel: '7-mal gehört' });
    expect(listed[0].props.occurrence).toEqual({
      queueContext: { type: 'artist', id: '9:personal' },
      originalContextOrder: 0,
    });

    const header = elements(tree).find((element) => element.type === 'SectionHeader');
    expect(header?.props.title).toBe('Deine meistgehörten');
    expect(header?.props.showAllLabel).toBe('Alle anzeigen');
    (header?.props.onShowAll as () => void)();
    expect(handlers.onToggleExpanded).toHaveBeenCalledTimes(1);
  });

  it('expands to all listed rows and plays them as one context from the tapped row', () => {
    const tree = render(query(), true);
    const listed = rows(tree);
    expect(listed).toHaveLength(7);
    (listed[2].props.onPlay as () => void)();
    const [queue, index] = handlers.onPlayTrack.mock.calls[0] as [{ id: string }[], number];
    expect(queue.map((track) => track.id)).toEqual(played.topTracks.map((t) => t.track.id));
    expect(index).toBe(2);

    (listed[1].props.onActions as () => void)();
    expect(handlers.onTrackActions).toHaveBeenCalledWith(expect.objectContaining({ id: '101' }));
  });

  it('offers no expander when five or fewer tracks exist', () => {
    const tree = render(query({ data: { ...played, topTracks: played.topTracks.slice(0, 3) } }));
    const header = elements(tree).find((element) => element.type === 'SectionHeader');
    expect(header?.props.onShowAll).toBeUndefined();
    expect(rows(tree)).toHaveLength(3);
  });
});
