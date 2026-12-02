import { strings } from '../localization';
import { useReleasesSnapshot } from './useCatalogSnapshot';
import React, { useCallback, useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { useQuery } from '@tanstack/react-query';
import type { AlbumSummary, Track } from '../api/types';
import {
  CatalogAlbumCard,
  CatalogPlaylistCard,
  CatalogTrackCard,
  HorizontalCatalogRail,
} from '../components/catalog/CatalogCards';
import { CatalogRuntimeError, CatalogSection } from '../components/catalog/CatalogStates';
import { ScreenHeader } from '../components/ui';
import { showTrackActions } from '../components/trackActions';
import { useAuth } from '../auth/AuthContext';
import { getCurrentApiBase } from '../config';
import { musicCacheScope, musicQueries } from '../data';
import { useBottomInset } from '../hooks/useBottomInset';
import { playTrackRow } from '../player/controller';
import { colors, layout, spacing } from '../theme';
import { TvFocusScope, useTvEnvironment, useTvFocusReturn } from '../tv';
import {
  assertDiscoverRouteCallbacks,
  catalogTestIdSegment,
  playbackSelection,
  trackContextKey,
  type DiscoverRouteCallbacks,
} from './catalogModel';
import { catalogFailureMessage } from './catalogFeedback';
import { catalogStrings } from './catalogStrings';
import { resolveDiscoverPlaylistsSection } from './discoverPlaylistsModel';
import { TabRootProfileAction } from '../navigation/headerChrome';

export type DiscoverScreenProps = DiscoverRouteCallbacks;
export type {
  AlbumRouteParams,
  ArtistRouteParams,
  GenreRouteParams,
  PublicPlaylistRouteParams,
} from './catalogModel';

const EMPTY_TRACKS: readonly Track[] = [];
const EMPTY_ALBUMS: readonly AlbumSummary[] = [];

export default function DiscoverScreen(props: DiscoverScreenProps) {
  assertDiscoverRouteCallbacks(props);
  const { onOpenAlbum, onOpenArtist, onOpenPlaylist } = props;
  const { user } = useAuth();
  if (user === null) throw new Error('DiscoverScreen requires an authenticated user');

  const apiBase = getCurrentApiBase();
  const scope = musicCacheScope(apiBase, user.id);
  const isFocused = useIsFocused();
  const tv = useTvEnvironment();
  useTvFocusReturn({ scope: 'discover', active: isFocused, enabled: tv.isTv });
  const charts = useQuery(musicQueries.charts());
  const releases = useReleasesSnapshot();
  const ownPlaylists = useQuery(musicQueries.playlists(scope));
  const communityPlaylists = useQuery(musicQueries.publicPlaylists(scope));
  const playlistsModel = useMemo(
    () =>
      resolveDiscoverPlaylistsSection(
        {
          data: ownPlaylists.data,
          isPending: ownPlaylists.isPending,
          isFetching: ownPlaylists.isFetching,
          isStale: ownPlaylists.isStale,
          fetchStatus: ownPlaylists.fetchStatus,
          error: ownPlaylists.error,
        },
        {
          data: communityPlaylists.data,
          isPending: communityPlaylists.isPending,
          isFetching: communityPlaylists.isFetching,
          isStale: communityPlaylists.isStale,
          fetchStatus: communityPlaylists.fetchStatus,
          error: communityPlaylists.error,
        },
      ),
    [
      ownPlaylists.data,
      ownPlaylists.isPending,
      ownPlaylists.isFetching,
      ownPlaylists.isStale,
      ownPlaylists.fetchStatus,
      ownPlaylists.error,
      communityPlaylists.data,
      communityPlaylists.isPending,
      communityPlaylists.isFetching,
      communityPlaylists.isStale,
      communityPlaylists.fetchStatus,
      communityPlaylists.error,
    ],
  );
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const bottomInset = useBottomInset();

  const refresh = useCallback(() => {
    setManualRefreshing(true);
    void Promise.allSettled([
      charts.refetch(),
      releases.refetch(),
      ownPlaylists.refetch(),
      communityPlaylists.refetch(),
    ]).finally(() => setManualRefreshing(false));
  }, [charts, communityPlaylists, ownPlaylists, releases]);

  const chartTracks = charts.data ?? EMPTY_TRACKS;
  const releaseAlbums = releases.data ?? EMPTY_ALBUMS;

  const playChartTrack = useCallback((tracks: readonly Track[], index: number) => {
    let selected: ReturnType<typeof playbackSelection>;
    try {
      selected = playbackSelection([...tracks], index);
    } catch (error) {
      setRuntimeError(catalogFailureMessage('playback', error));
      return;
    }
    setRuntimeError(null);
    void playTrackRow(selected.tracks, selected.startIndex, {
      context: { type: 'chart', id: 'discover', label: catalogStrings.discover.charts },
    }).catch((error) =>
      setRuntimeError(catalogFailureMessage('playback', error)),
    );
  }, []);

  const contentStyle = tv.isTv
    ? [
        styles.content,
        {
          gap: tv.sectionGap,
          paddingBottom: bottomInset,
        },
      ]
    : [styles.content, { paddingBottom: bottomInset }];
  const tvRailStyle = tv.isTv
    ? { gap: tv.gridGap, paddingHorizontal: tv.contentPaddingHorizontal }
    : undefined;

  return (
    <TvFocusScope scope="discover">
      <View testID="discover-screen" style={styles.container}>
        <ScrollView
          testID="discover-scroll"
          refreshControl={
            <RefreshControl
              refreshing={manualRefreshing}
              onRefresh={refresh}
              accessibilityLabel={catalogStrings.common.refreshing}
              tintColor={colors.accent}
              colors={[colors.accent]}
              progressBackgroundColor={colors.surfaceElevated}
            />
          }
          contentContainerStyle={contentStyle}
        >
          <ScreenHeader
            titleTestID="discover-title"
            title={catalogStrings.discover.title}
            action={<TabRootProfileAction />}
            style={tv.isTv ? { paddingHorizontal: tv.contentPaddingHorizontal } : styles.gutter}
          />
          <CatalogRuntimeError id="discover" message={runtimeError} />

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
              data={chartTracks}
              contentContainerStyle={tvRailStyle}
              keyExtractor={(track, index) => `${track.id}:${index}`}
              renderItem={(track, index) => (
                <CatalogTrackCard
                  track={track}
                  rank={index + 1}
                  testID={`discover-chart-${trackContextKey(track, index)}`}
                  occurrence={{
                    queueContext: { type: 'chart', id: 'discover' },
                    originalContextOrder: index,
                  }}
                  onPress={() => playChartTrack(chartTracks, index)}
                  onLongPress={() =>
                    showTrackActions(track, (message) => setRuntimeError(message))
                  }
                  onOpenAlbum={onOpenAlbum}
                  onOpenArtist={onOpenArtist}
                />
              )}
            />
          </CatalogSection>

          <CatalogSection
            id="new-releases"
            title={catalogStrings.discover.newReleases}
            subtitle={[
              releases.updatedAt && strings.home.lastUpdated(new Date(releases.updatedAt).toLocaleString()),
              releases.isFetching && releases.total ? `${releases.completed}/${releases.total}` : null,
            ].filter(Boolean).join(' · ') || undefined}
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
              data={releaseAlbums}
              contentContainerStyle={tvRailStyle}
              keyExtractor={(album) => album.id}
              renderItem={(album) => (
                <CatalogAlbumCard
                  album={album}
                  cardSize={tv.isTv ? tv.cardSize : undefined}
                  testID={`discover-album-${catalogTestIdSegment(album.id)}`}
                  onPress={() => onOpenAlbum({ albumId: album.id, title: album.title })}
                />
              )}
            />
          </CatalogSection>

          <CatalogSection
            id="playlists"
            title={catalogStrings.discover.playlists}
            skeleton="playlists"
            {...playlistsModel.state}
            empty={playlistsModel.empty}
            onRetry={() => {
              void Promise.allSettled([ownPlaylists.refetch(), communityPlaylists.refetch()]);
            }}
          >
            <HorizontalCatalogRail
              id="discover-playlists"
              data={playlistsModel.entries}
              contentContainerStyle={tvRailStyle}
              keyExtractor={({ playlist }) => String(playlist.id)}
              renderItem={({ playlist, own }) => (
                <CatalogPlaylistCard
                  titleLines={1}
                  playlist={playlist}
                  own={own}
                  apiBase={apiBase}
                  testID={`discover-playlist-${catalogTestIdSegment(playlist.id)}`}
                  onPress={() => onOpenPlaylist({ playlistId: playlist.id, name: playlist.name })}
                />
              )}
            />
          </CatalogSection>
        </ScrollView>
      </View>
    </TvFocusScope>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { gap: layout.sectionGap, paddingTop: spacing.md },
  gutter: { paddingHorizontal: layout.pagePadding },
});
