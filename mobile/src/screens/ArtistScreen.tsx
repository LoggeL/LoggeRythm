import React, { useCallback, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Track } from '../api/types';
import { ArtistFooter } from '../components/catalog/ArtistFooter';
import { ArtistHero } from '../components/catalog/ArtistHero';
import { ArtistLikedTracksHeader } from '../components/catalog/ArtistLikedTracksHeader';
import { ArtistPersonalStatsCard } from '../components/catalog/ArtistPersonalStatsCard';
import { ArtistSongSearchHeader } from '../components/catalog/ArtistSongSearchHeader';
import { ArtistVirtualizedList } from '../components/catalog/ArtistVirtualizedList';
import { CatalogTrackRow } from '../components/catalog/CatalogCards';
import { CatalogMoreActions } from '../components/catalog/CatalogMoreActions';
import {
  CatalogContentStatus,
  CatalogPageGate,
  CatalogRuntimeError,
  CatalogSection,
} from '../components/catalog/CatalogStates';
import {
  catalogQueryFlags,
} from '../components/catalog/catalogQueryState';
import { showTrackActions } from '../components/trackActions';
import { EmptyState } from '../components/ui';
import { useAuth } from '../auth/AuthContext';
import { getCurrentApiBase } from '../config';
import {
  findCachedArtistSummary,
  musicCacheScope,
  musicQueries,
  musicRepository,
} from '../data';
import { libraryPinRef } from '../data/libraryPinsModel';
import { useBottomInset } from '../hooks/useBottomInset';
import { playTracks } from '../player/controller';
import { shareArtist } from '../share/outboundShare';
import { colors, layout } from '../theme';
import { TvFocusScope, useTvEnvironment, useTvFocusReturn } from '../tv';
import { artistLikedSectionVisible } from './artistTrackListModel';
import {
  artistHasContent,
  artistLikedTracks,
  artistPopularTracks,
  artistTrackPlaybackContextId,
  assertArtistScreenContract,
  requireCatalogId,
  trackContextKey,
  type ArtistScreenContract,
} from './catalogModel';
import { catalogStrings } from './catalogStrings';
import { useArtistFollow } from './useArtistFollow';
import { useLibraryPinToggle } from '../components/library/useLibraryPins';
import { useArtistSongSearch } from './useArtistSongSearch';
import { useCatalogPlayback } from './useCatalogPlayback';

export type ArtistScreenProps = ArtistScreenContract;
export type { AlbumRouteParams, ArtistRouteParams } from './catalogModel';

const EMPTY_TRACKS: readonly Track[] = [];

export default function ArtistScreen(props: ArtistScreenProps) {
  assertArtistScreenContract(props);
  const artistId = requireCatalogId(props.artistId, 'artist id');
  const { user } = useAuth();
  if (user === null) throw new Error('ArtistScreen requires an authenticated user');

  const queryClient = useQueryClient();
  const isFocused = useIsFocused();
  const bottomInset = useBottomInset();
  const tv = useTvEnvironment();
  useTvFocusReturn({ scope: 'artist', active: isFocused, enabled: tv.isTv });
  const scope = musicCacheScope(getCurrentApiBase(), user.id);
  const artist = useQuery(musicQueries.artistProfile(artistId));
  const top = useQuery(musicQueries.artistTop(artistId));
  const albums = useQuery(musicQueries.artistAlbums(artistId));
  const related = useQuery(musicQueries.artistRelated(artistId));
  const seededArtist = useMemo(
    () => findCachedArtistSummary(queryClient, artistId, scope),
    [artistId, queryClient, scope],
  );
  const routeName = props.name?.trim() ?? '';
  const artistName = artist.data?.name.trim() ?? seededArtist?.name ?? routeName;
  // TV is for playing: it has no biography, personal stats or song search, so
  // their data is not requested there.
  const aboutEnabled = artistName.length > 0 && !tv.isTv;
  const about = useQuery({
    ...musicQueries.artistAbout(artistName || '__artist_pending__'),
    enabled: aboutEnabled,
  });
  const { runtimeError, setRuntimeError, play, playRow, shuffle } = useCatalogPlayback();
  const follow = useArtistFollow({
    scope,
    artist:
      artist.data === undefined
        ? {
            id: artistId,
            name: seededArtist?.name ?? routeName,
            picture: seededArtist?.picture ?? '',
          }
        : artist.data,
    onResult: setRuntimeError,
  });
  const songSearch = useArtistSongSearch(scope, artistId, artistName);
  // Only a followed artist is in the library and can be pinned.
  const pin = useLibraryPinToggle({
    scope,
    target: follow.following && artistName.length > 0
      ? {
          ref: libraryPinRef('artist', artistId),
          snapshot: {
            title: artistName,
            subtitle: '',
            cover: artist.data?.picture ?? seededArtist?.picture ?? null,
            item_count: null,
          },
        }
      : null,
    onResult: setRuntimeError,
  });
  // The account's likes cache is what every heart control updates optimistically,
  // so the liked block follows a like/unlike made anywhere in the app at once.
  const likes = useQuery(musicQueries.likes(scope));
  const [likedExpanded, setLikedExpanded] = useState(false);
  const [personalExpanded, setPersonalExpanded] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [busyTag, setBusyTag] = useState<string | null>(null);
  const artistLoadedName = artistName;
  const likedTracks = useMemo(
    // The name is needed for likes saved before performer ids were stored;
    // until the artist has loaded, the page shows its gate, not this block.
    () => (likes.data === undefined || !artistLoadedName
      ? []
      : artistLikedTracks(likes.data, artistId, artistLoadedName)),
    [likes.data, artistId, artistLoadedName],
  );

  const popularTracks = useMemo(
    () => artistPopularTracks(top.data ?? EMPTY_TRACKS),
    [top.data],
  );
  const trackPlayRequest = useMemo(
    () => popularTracks.map(({ id, artist: trackArtist, title }) => ({
      id,
      artist: trackArtist,
      title,
    })),
    [popularTracks],
  );
  const hasPopularTracks = trackPlayRequest.length > 0;
  const trackPlays = useQuery({
    ...musicQueries.trackPlayCounts(trackPlayRequest),
    enabled: hasPopularTracks,
  });
  // „Du & {Name}": the listener's own plays of this artist (primary credit).
  const personalStats = useQuery({
    ...musicQueries.personalArtistStats(scope, artistId),
    enabled: !tv.isTv,
  });

  const likedSectionVisible = artistLikedSectionVisible(
    { hasData: likes.data !== undefined, ...catalogQueryFlags(likes) },
    likedTracks.length,
  );
  const likedCollection = useMemo(
    () => (likedSectionVisible ? { tracks: likedTracks, expanded: likedExpanded } : null),
    [likedExpanded, likedSectionVisible, likedTracks],
  );

  const refresh = useCallback(() => {
    setManualRefreshing(true);
    void Promise.allSettled([
      artist.refetch(), top.refetch(), albums.refetch(), related.refetch(),
      follow.state.refetch(),
      likes.refetch(),
      ...(tv.isTv ? [] : [personalStats.refetch()]),
      ...(aboutEnabled ? [about.refetch()] : []),
      ...(hasPopularTracks ? [trackPlays.refetch()] : []),
      ...(songSearch.enabled ? [songSearch.search.refetch()] : []),
    ]).finally(() => setManualRefreshing(false));
  }, [
    about,
    aboutEnabled,
    artist, top, albums, related,
    follow.state,
    hasPopularTracks,
    likes,
    personalStats,
    songSearch.enabled,
    songSearch.search,
    trackPlays,
    tv.isTv,
  ]);

  const startTagRadio = useCallback(async (tag: string) => {
    const normalized = tag.trim();
    if (normalized.length === 0 || busyTag !== null) return;
    setBusyTag(normalized);
    setRuntimeError(null);
    try {
      const tracks = await musicRepository.getMood(normalized);
      if (tracks.length === 0) {
        setRuntimeError(catalogStrings.artist.tagRadioEmpty(normalized));
        return;
      }
      await playTracks(tracks, 0, {
        radio: true,
        context: {
          type: 'radio',
          id: `mood:${normalized.toLocaleLowerCase('en-US')}`,
          label: `${normalized} Radio`,
        },
      });
    } catch {
      setRuntimeError(catalogStrings.artist.tagRadioFailed(normalized));
    } finally {
      setBusyTag(null);
    }
  }, [busyTag, setRuntimeError]);

  const tracks = top.data ?? [];
  const contextLabel = artistName || catalogStrings.artist.topTracks;
  const detail = {
    id: artistId,
    name: artistName,
    picture: artist.data?.picture ?? seededArtist?.picture ?? '',
    fans: artist.data?.fans ?? 0,
    albums_count: artist.data?.albums_count ?? 0,
    top: tracks,
    albums: albums.data ?? [],
    related: related.data ?? [],
  };
  const playArtistAll = () =>
    play(detail.top, 0, {
      type: 'artist',
      id: artistTrackPlaybackContextId(artistId, 'popular'),
      label: contextLabel,
    });
  const shuffleArtistAll = () =>
    shuffle(detail.top, {
      type: 'artist',
      id: artistTrackPlaybackContextId(artistId, 'popular'),
      label: contextLabel,
    });
  const personalContextId = artistTrackPlaybackContextId(artistId, 'personal');
  const playArtistRow = (tracks: Track[], index: number, contextId: string) =>
    playRow(tracks, index, { type: 'artist', id: contextId, label: contextLabel });

  const shareArtistLink = () => {
    setRuntimeError(null);
    void shareArtist(detail.id, detail.name).catch((error: unknown) => {
      console.error('[LoggeRythm] Sharing an artist link failed:', error);
      setRuntimeError(catalogStrings.common.shareFailed);
    });
  };
  const heroBlock = (
    <View style={styles.listHeader}>
      {artistName ? <ArtistHero
        artist={detail}
        followState={follow.state}
        following={follow.following}
        followUpdating={follow.updating}
        onToggleFollow={follow.toggle}
        moreActions={
          <CatalogMoreActions
            id="artist"
            title={artistName}
            pin={pin}
            pinBlockedHint={
              follow.state.data !== undefined && !follow.following
                ? catalogStrings.artist.followToPin
                : null
            }
            onShare={shareArtistLink}
          />
        }
        onPlay={playArtistAll}
        onShuffle={shuffleArtistAll}
        tv={tv}
        preferredPlayFocus={tv.isTv && isFocused && detail.top.length > 0}
      /> : <CatalogPageGate id="artist" variant="artist" hasData={false} {...catalogQueryFlags(artist)}
        loadingLabel={catalogStrings.artist.loading} onRetry={() => void artist.refetch()} />}
      <CatalogRuntimeError id="artist" message={runtimeError} />
      {artistName ? <CatalogContentStatus
        id="artist"
        hasData
        {...catalogQueryFlags(artist)}
        refreshIndicator={false}
        onRetry={() => void artist.refetch()}
      /> : null}
      {artistName && !tv.isTv ? (
        <ArtistPersonalStatsCard
          artistName={artistName}
          stats={personalStats}
          expanded={personalExpanded}
          onToggleExpanded={() => setPersonalExpanded((value) => !value)}
          playbackContextId={personalContextId}
          onPlayTrack={(queue, index) =>
            playRow(queue, index, {
              type: 'artist',
              id: personalContextId,
              label: catalogStrings.artist.personal.contextLabel(artistName),
            })}
          onTrackActions={(track) => showTrackActions(track, setRuntimeError)}
          onOpenAlbum={props.onOpenAlbum}
          onOpenArtist={props.onOpenArtist}
          now={new Date()}
        />
      ) : null}
      {top.data && albums.data && related.data && !artistHasContent(detail) ? (
        <EmptyState
          testID="artist-empty"
          icon="account-music-outline"
          title={catalogStrings.artist.empty}
        />
      ) : null}
    </View>
  );

  const trackList = (
    <ArtistVirtualizedList
      artistName={detail.name}
      liked={likedCollection}
      popularTracks={popularTracks}
      searchTracks={songSearch.results}
      searchActive={songSearch.active}
      refreshing={manualRefreshing}
      refreshAccessibilityLabel={catalogStrings.common.refreshing}
      onRefresh={refresh}
      header={tv.isTv ? null : heroBlock}
      likedHeader={
        <ArtistLikedTracksHeader
          artistName={detail.name}
          likes={likes}
          trackCount={likedTracks.length}
          expanded={likedExpanded}
          onToggleExpanded={() => setLikedExpanded((value) => !value)}
        />
      }
      popularHeader={
        <CatalogSection
          id="artist-top-tracks"
          title={catalogStrings.artist.topTracks}
          hasData={top.data !== undefined}
          empty={popularTracks.length === 0}
          emptyIcon="music-off"
          {...catalogQueryFlags(top)}
          onRetry={() => void top.refetch()}
          skeleton="rows"
        >
          <View testID="artist-track-list">
              {trackPlays.error ? <CatalogContentStatus id="artist-plays" hasData {...catalogQueryFlags(trackPlays)} onRetry={() => void trackPlays.refetch()} /> : null}
            </View>
        </CatalogSection>
      }
      searchHeader={tv.isTv ? null : (
        <ArtistSongSearchHeader
          artistName={detail.name}
          input={songSearch.input}
          onChangeInput={songSearch.setInput}
          onSubmit={songSearch.submit}
          query={songSearch.query}
          search={songSearch.search}
          resultCount={songSearch.results.length}
        />
      )}
      footer={
        <ArtistFooter
          albums={albums}
          related={related}
          about={tv.isTv ? null : about}
          aboutEnabled={aboutEnabled}
          onOpenAlbum={props.onOpenAlbum}
          onOpenArtist={props.onOpenArtist}
          onTagPress={(tag) => void startTagRadio(tag)}
          busyTag={busyTag}
        />
      }
      renderTrackItem={({ kind, track, index }) => {
        const isPopular = kind === 'popular';
        const playbackContextId = artistTrackPlaybackContextId(artistId, kind, songSearch.query);
        const contextTracks = {
          liked: likedTracks,
          popular: popularTracks,
          search: songSearch.results,
        }[kind];
        const testIdPrefix = {
          liked: 'artist-liked-track',
          popular: 'artist-track',
          search: 'artist-song-search-track',
        }[kind];
        return (
          <CatalogTrackRow
            track={track}
            index={index}
            testID={`${testIdPrefix}-${trackContextKey(track, index)}`}
            occurrence={{
              queueContext: { type: 'artist', id: playbackContextId },
              originalContextOrder: index,
            }}
            popularity={isPopular ? 'artist-popular' : 'none'}
            plays={isPopular ? trackPlays.data?.[track.id] : undefined}
            onPress={() => playArtistRow(contextTracks, index, playbackContextId)}
            onLongPress={() => showTrackActions(track, setRuntimeError)}
            onOpenAlbum={props.onOpenAlbum}
            onOpenArtist={props.onOpenArtist}
          />
        );
      }}
    />
  );

  return (
    <TvFocusScope scope="artist">
      <View
        testID="artist-screen"
        style={[
          styles.container,
          tv.isTv ? [styles.tvSplit, { gap: tv.gridGap }] : null,
        ]}
      >
        {tv.isTv ? (
          <>
            <ScrollView
              testID="artist-tv-hero-pane"
              showsVerticalScrollIndicator={false}
              style={{
                width: Math.round(tv.contentWidth * tv.splitPrimaryRatio),
                flexGrow: 0,
                flexShrink: 0,
              }}
              contentContainerStyle={{ paddingBottom: bottomInset }}
            >
              {heroBlock}
            </ScrollView>
            <View testID="artist-tv-tracks-pane" style={styles.tvTracksPane}>
              {trackList}
            </View>
          </>
        ) : (
          trackList
        )}
      </View>
    </TvFocusScope>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  listHeader: { gap: layout.stackGap },
  tvSplit: { flexDirection: 'row', alignItems: 'stretch' },
  tvTracksPane: { flex: 1, minWidth: 0 },
});
