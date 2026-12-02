import React, { useCallback } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { AlbumSummary, Track } from '../../api/types';
import { strings } from '../../localization';
import {
  catalogTestIdSegment,
  trackContextKey,
  type DiscoverRouteCallbacks,
} from '../../screens/catalogModel';
import { catalogStrings } from '../../screens/catalogStrings';
import type { DiscoverCatalog } from '../../screens/useDiscoverCatalog';
import { showTrackActions } from '../trackActions';
import {
  CatalogAlbumCard,
  CatalogPlaylistCard,
  CatalogTrackCard,
  HorizontalCatalogRail,
} from './CatalogCards';
import { layout } from '../../theme';
import { CatalogRuntimeError, CatalogSection } from './CatalogStates';

/**
 * The catalog shelves of the Entdecken screen (charts, new releases,
 * playlists). Each takes its slice of `useDiscoverCatalog()`; load failures
 * render in the shelf's own error state. A failed chart start or chart track
 * action renders as `runtimeError` directly under the Charts rail, where the
 * user tapped, not at the top of the long Entdecken scroll.
 *
 * Every rail gets a memoized `renderItem` so HorizontalCatalogRail's own
 * memoization holds when the screen re-renders for an unrelated reason.
 */
const EMPTY_TRACKS: readonly Track[] = [];
const EMPTY_ALBUMS: readonly AlbumSummary[] = [];

interface RailProps {
  /** TV overrides for the rail gap/padding; phones keep the rail's own style. */
  railStyle?: StyleProp<ViewStyle>;
}

export function DiscoverChartsSection({
  charts,
  railStyle,
  runtimeError,
  onPlay,
  onError,
  onOpenAlbum,
  onOpenArtist,
}: RailProps & Pick<DiscoverRouteCallbacks, 'onOpenAlbum' | 'onOpenArtist'> & {
  charts: DiscoverCatalog['charts'];
  /** A failed chart start or chart track action; shown under the rail. */
  runtimeError: string | null;
  onPlay: (tracks: readonly Track[], index: number) => void;
  onError: (message: string) => void;
}) {
  const tracks = charts.data ?? EMPTY_TRACKS;
  const renderTrack = useCallback(
    (track: Track, index: number) => (
      <CatalogTrackCard
        track={track}
        rank={index + 1}
        testID={`discover-chart-${trackContextKey(track, index)}`}
        occurrence={{
          queueContext: { type: 'chart', id: 'discover' },
          originalContextOrder: index,
        }}
        onPress={() => onPlay(tracks, index)}
        onLongPress={() => showTrackActions(track, onError)}
        onOpenAlbum={onOpenAlbum}
        onOpenArtist={onOpenArtist}
      />
    ),
    [tracks, onPlay, onError, onOpenAlbum, onOpenArtist],
  );
  return (
    <View style={styles.chartsShelf}>
      <CatalogSection
        id="charts"
        title={catalogStrings.discover.charts}
        skeleton="tracks"
        hasData={charts.data !== undefined}
        empty={(charts.data?.length ?? 0) === 0}
        isPending={charts.isPending}
        isFetching={charts.isFetching}
        isStale={charts.isStale}
        fetchStatus={charts.fetchStatus}
        error={charts.error}
        onRetry={() => void charts.refetch()}
      >
        <HorizontalCatalogRail
          id="discover-charts"
          data={tracks}
          contentContainerStyle={railStyle}
          keyExtractor={chartKey}
          renderItem={renderTrack}
        />
      </CatalogSection>
      <CatalogRuntimeError id="discover" message={runtimeError} />
    </View>
  );
}

function chartKey(track: Track, index: number) {
  return `${track.id}:${index}`;
}

export function DiscoverNewReleasesSection({
  releases,
  railStyle,
  cardSize,
  onOpenAlbum,
}: RailProps & Pick<DiscoverRouteCallbacks, 'onOpenAlbum'> & {
  releases: DiscoverCatalog['releases'];
  /** TV card size; phones use the card's default. */
  cardSize?: number;
}) {
  const subtitle = [
    releases.updatedAt && strings.home.lastUpdated(new Date(releases.updatedAt).toLocaleString()),
    releases.isFetching && releases.total ? `${releases.completed}/${releases.total}` : null,
  ].filter(Boolean).join(' · ') || undefined;
  const renderAlbum = useCallback(
    (album: AlbumSummary) => (
      <CatalogAlbumCard
        album={album}
        cardSize={cardSize}
        testID={`discover-album-${catalogTestIdSegment(album.id)}`}
        onPress={() => onOpenAlbum({ albumId: album.id, title: album.title })}
      />
    ),
    [cardSize, onOpenAlbum],
  );
  return (
    <CatalogSection
      id="new-releases"
      title={catalogStrings.discover.newReleases}
      subtitle={subtitle}
      skeleton="rail"
      hasData={releases.data !== undefined}
      empty={(releases.data?.length ?? 0) === 0}
      isPending={releases.isPending}
      isFetching={releases.isFetching}
      isStale={releases.isStale}
      fetchStatus={releases.fetchStatus}
      error={releases.error}
      onRetry={() => void releases.refetch()}
    >
      <HorizontalCatalogRail
        id="discover-new-releases"
        data={releases.data ?? EMPTY_ALBUMS}
        contentContainerStyle={railStyle}
        keyExtractor={albumKey}
        renderItem={renderAlbum}
      />
    </CatalogSection>
  );
}

export function DiscoverPlaylistsSection({
  catalog,
  railStyle,
  onOpenPlaylist,
}: RailProps & Pick<DiscoverRouteCallbacks, 'onOpenPlaylist'> & {
  catalog: Pick<DiscoverCatalog, 'apiBase' | 'playlists' | 'retryPlaylists'>;
}) {
  const { apiBase, playlists, retryPlaylists } = catalog;
  const renderPlaylist = useCallback(
    ({ playlist, own }: PlaylistEntry) => (
      <CatalogPlaylistCard
        titleLines={1}
        playlist={playlist}
        own={own}
        apiBase={apiBase}
        testID={`discover-playlist-${catalogTestIdSegment(playlist.id)}`}
        onPress={() => onOpenPlaylist({ playlistId: playlist.id, name: playlist.name })}
      />
    ),
    [apiBase, onOpenPlaylist],
  );
  return (
    <CatalogSection
      id="playlists"
      title={catalogStrings.discover.playlists}
      skeleton="playlists"
      {...playlists.state}
      empty={playlists.empty}
      onRetry={() => void retryPlaylists()}
    >
      <HorizontalCatalogRail
        id="discover-playlists"
        data={playlists.entries}
        contentContainerStyle={railStyle}
        keyExtractor={playlistKey}
        renderItem={renderPlaylist}
      />
    </CatalogSection>
  );
}

type PlaylistEntry = DiscoverCatalog['playlists']['entries'][number];

function albumKey(album: AlbumSummary) {
  return album.id;
}

function playlistKey({ playlist }: PlaylistEntry) {
  return String(playlist.id);
}

const styles = StyleSheet.create({
  chartsShelf: { gap: layout.headerGap },
});
