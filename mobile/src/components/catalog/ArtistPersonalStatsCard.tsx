import React from 'react';
import { StyleSheet, View } from 'react-native';
import type { Track } from '../../api/types';
import type { PersonalArtistStats } from '../../domain/listeningStats';
import { getActiveLocale, strings, type AppLocale } from '../../localization';
import type { AlbumRouteParams, ArtistRouteParams } from '../../screens/catalogModel';
import { catalogStrings } from '../../screens/catalogStrings';
import {
  personalArtistSummary,
  personalTopTrackQueue,
  personalTopTracksExpandable,
  personalTopTracksVisible,
} from '../../screens/personalStatsModel';
import { layout, spacing } from '../../theme';
import { InlineNotice } from '../library/InlineNotice';
import StandardTrackRow from '../track/StandardTrackRow';
import { AppText, Card, SectionHeader } from '../ui';
import { CatalogBlockSkeleton } from './CatalogSkeletons';
import type { CatalogQueryFlags } from './catalogQueryState';

export type ArtistPersonalStatsQuery = Pick<CatalogQueryFlags, 'error' | 'isFetching'> & {
  data: PersonalArtistStats | undefined;
  refetch: () => unknown;
};

export type ArtistPersonalStatsView =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'hidden' }
  | { kind: 'ready'; stats: PersonalArtistStats };

/**
 * Never having played the artist hides the card: that is a real answer, not
 * a failure. A failed load is always shown (with retry), even over data that
 * said "0", so the card never disappears because of an error.
 */
export function artistPersonalStatsView(query: ArtistPersonalStatsQuery): ArtistPersonalStatsView {
  if (query.error !== null && query.error !== undefined) return { kind: 'error' };
  if (query.data === undefined) return { kind: 'loading' };
  if (query.data.playCount === 0) return { kind: 'hidden' };
  return { kind: 'ready', stats: query.data };
}

export interface ArtistPersonalStatsCardProps {
  artistName: string;
  stats: ArtistPersonalStatsQuery;
  expanded: boolean;
  onToggleExpanded: () => void;
  /** Queue identity of the listed rows, e.g. `artistTrackPlaybackContextId(id, 'personal')`. */
  playbackContextId: string;
  /** Plays `tracks` (the listed rows, in order) from `index` as one context. */
  onPlayTrack: (tracks: Track[], index: number) => void;
  onTrackActions: (track: Track) => void;
  onOpenAlbum: (params: AlbumRouteParams) => void;
  onOpenArtist: (params: ArtistRouteParams) => void;
  now: Date;
  locale?: AppLocale;
}

/**
 * „Du & {Name}" on the artist page: the listener's own plays of this artist
 * (count, listening time, since when, last play) and „Deine meistgehörten"
 * with their play counts. Hook-free; the page owns the query and the
 * expanded state.
 */
export function ArtistPersonalStatsCard({
  artistName,
  stats,
  expanded,
  onToggleExpanded,
  playbackContextId,
  onPlayTrack,
  onTrackActions,
  onOpenAlbum,
  onOpenArtist,
  now,
  locale = getActiveLocale(),
}: ArtistPersonalStatsCardProps) {
  const copy = catalogStrings.artist.personal;
  const view = artistPersonalStatsView(stats);
  if (view.kind === 'hidden') return null;
  if (view.kind === 'loading') {
    return (
      <View testID="artist-personal-stats" style={styles.gutter}>
        <CatalogBlockSkeleton
          testID="artist-personal-stats-loading"
          accessibilityLabel={copy.loading}
          shape="text"
          padded={false}
        />
      </View>
    );
  }
  if (view.kind === 'error') {
    return (
      <View testID="artist-personal-stats" style={styles.gutter}>
        <InlineNotice
          testID="artist-personal-stats-error"
          tone="danger"
          message={copy.failed}
          retry={{
            testID: 'artist-personal-stats-retry',
            busy: stats.isFetching,
            accessibilityLabel: catalogStrings.common.retrySection(copy.title(artistName)),
            onRetry: () => void stats.refetch(),
          }}
        />
      </View>
    );
  }

  const summary = personalArtistSummary(
    view.stats,
    now,
    locale,
    copy,
    strings.home.radarRelativeDate,
  );
  const listed = personalTopTracksVisible(view.stats.topTracks, expanded);
  const queue = personalTopTrackQueue(listed);
  const expandable = personalTopTracksExpandable(view.stats.topTracks);

  return (
    <View testID="artist-personal-stats" style={styles.section}>
      <View style={styles.gutter}>
        <Card testID="artist-personal-stats-card" level="raised" style={styles.card}>
          <AppText accessibilityRole="header" variant="bodyStrong" numberOfLines={1}>
            {copy.title(artistName)}
          </AppText>
          <AppText testID="artist-personal-stats-summary" variant="callout" color="secondary">
            {summary}
          </AppText>
        </Card>
      </View>
      <SectionHeader
        testID="artist-personal-top-tracks-header"
        title={copy.topTracks}
        onShowAll={expandable ? onToggleExpanded : undefined}
        showAllLabel={expanded ? copy.showLess : copy.showAll}
        showAllAccessibilityLabel={
          expanded ? copy.showLess : copy.showAllLabel(view.stats.topTracks.length)
        }
        showAllTestID="artist-personal-top-tracks-toggle"
      />
      <View testID="artist-personal-top-tracks">
        {listed.map((entry, index) => {
          const track = queue[index];
          return (
            <StandardTrackRow
              key={`${String(track.id)}:${index}`}
              track={track}
              testID={`artist-personal-track-${String(track.id)}`}
              occurrence={{
                queueContext: { type: 'artist', id: playbackContextId },
                originalContextOrder: index,
              }}
              position={index + 1}
              badge={{
                text: copy.trackBadge(entry.playCount),
                accessibilityLabel: copy.trackBadgeLabel(entry.playCount),
              }}
              onPlay={() => onPlayTrack(queue, index)}
              onActions={() => onTrackActions(track)}
              onOpenAlbum={onOpenAlbum}
              onOpenArtist={onOpenArtist}
            />
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: layout.headerGap },
  gutter: { paddingHorizontal: layout.pagePadding },
  card: { gap: spacing.xxs },
});
