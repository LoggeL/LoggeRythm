import { useIsFocused } from '@react-navigation/native';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import type { HomeShelf, Track } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import {
  HomeQuickGrid,
  HomeQuickGridSkeleton,
  MemoHomeRecentCard,
  QUICK_GRID_COLUMNS,
} from '../components/home/HomeQuickGrid';
import { HomeRadarCardSkeleton, MemoHomeRadarCard } from '../components/home/HomeRadarCard';
import { FriendsListeningSection } from '../components/home/FriendsListeningSection';
import { ForYouHomeSection } from '../components/home/ForYouHomeSection';
import { HomeShelfRail, HomeTrackRail } from '../components/home/HomeRails';
import { HomeSection, type HomeSectionSkeletonProps } from '../components/home/HomeSection';
import { showDevicePicker } from '../components/connect/devicePicker';
import { ActionButton, AppText, FilterChip, ScreenHeader } from '../components/ui';
import { useActiveConnectSelector } from '../connect/activeConnect';
import { selectPartyFollowing, useActivePartySelector } from '../party/activeParty';
import { usePausedPosition } from '../player/player';
import { getCurrentApiBase } from '../config';
import { musicCacheScope } from '../data';
import type { RecentPlay } from '../domain/listeningStats';
import { useBottomInset } from '../hooks/useBottomInset';
import { strings } from '../localization';
import { rootNavigation } from '../navigation/rootNavigation';
import { colors, layout, spacing } from '../theme';
import { TvFocusScope, tvFocusRegistry, useTvEnvironment, useTvFocusReturn } from '../tv';
import {
  HOME_MOODS,
  HOME_QUICK_GRID_LIMIT,
  assertHomeRouteCallbacks,
  greetingKeyForHour,
  homeDisplayName,
  homeMixRoute,
  homeQueueContext,
  homeRecentShelf,
  playableHomeShelves,
  testIdSegment,
  type HomeMoodKey,
  type HomeRouteCallbacks,
} from './homeModel';
import { useHomeFeed } from './useHomeFeed';
import { useOfflineMixShelves } from '../offline/useOfflineMixShelves';
import { useHomePlayback } from './useHomePlayback';
import { useReleaseRadarUnseen } from './useReleaseRadarUnseen';
import { TabRootProfileAction } from '../navigation/headerChrome';

export type HomeScreenProps = HomeRouteCallbacks;
export type {
  HomeAlbumRouteParams,
  HomeArtistRouteParams,
  HomeMixRouteParams,
} from './homeModel';

const EMPTY_RECENT: readonly RecentPlay[] = [];
const EMPTY_TRACKS: readonly Track[] = [];
const HOME_TV_SCOPE = 'home';
/** TV initial focus: whatever plays first — the quick grid, else the first „Für dich" card. */
const HOME_TV_PRIMARY_KEY = 'home-primary';
const TV_QUICK_GRID_COLUMNS = 3;
/** Holds a two-line title plus the artist line in the TV type scale. */
const TV_QUICK_TILE_HEIGHT = layout.artwork.md + spacing.lg;

/**
 * Home is the personal page: greeting with the profile avatar, the mood
 * switcher, then either the mood rail or the personal feed — a quick grid to
 * jump back in, friends, mixes, the release radar and "because you listened".
 * Catalog-wide shelves (charts, new releases, community playlists, genres)
 * live only on Entdecken, and search only in the Suche tab.
 *
 * Android TV drops the mood switcher and „Mix beschreiben" so the first thing
 * to play is the first D-Pad stop.
 */
export default function HomeScreen(props: HomeScreenProps) {
  assertHomeRouteCallbacks(props);
  const { onOpenAlbum, onOpenArtist, onOpenMix, onOpenRadar, onOpenPromptMix } = props;
  const { user } = useAuth();
  if (user === null) throw new Error('HomeScreen requires an authenticated user');

  const isFocused = useIsFocused();
  const tv = useTvEnvironment();
  const [moodKey, setMoodKey] = useState<HomeMoodKey>('top');
  const activeMood = HOME_MOODS.find((mood) => mood.key === moodKey);
  if (activeMood === undefined) throw new Error(`Unsupported home mood ${moodKey}`);
  const apiBase = getCurrentApiBase();
  const scope = musicCacheScope(apiBase, user.id);
  const bottomInset = useBottomInset();

  const [primaryFocusRequested, setPrimaryFocusRequested] = useState(false);

  useEffect(() => {
    if (!tv.isTv) return;
    return tvFocusRegistry.register(
      HOME_TV_PRIMARY_KEY,
      { requestFocus: () => setPrimaryFocusRequested(true) },
      HOME_TV_SCOPE,
    );
  }, [tv.isTv]);

  useTvFocusReturn({
    scope: HOME_TV_SCOPE,
    active: isFocused,
    fallbackKey: HOME_TV_PRIMARY_KEY,
    enabled: tv.isTv,
  });

  const recordHomeFocus = useCallback(
    (focusKey: string) => {
      if (!tv.isTv) return;
      setPrimaryFocusRequested(false);
      tvFocusRegistry.recordFocus(focusKey, HOME_TV_SCOPE);
    },
    [tv.isTv],
  );

  const [nearDiscovery, setNearDiscovery] = useState(false);
  const viewport = useRef({ height: 0, scrollY: 0, sectionY: Number.POSITIVE_INFINITY });
  const checkDiscoveryPosition = useCallback(() => {
    const { height, scrollY, sectionY } = viewport.current;
    if (height > 0 && sectionY <= scrollY + height * 1.5) setNearDiscovery(true);
  }, []);
  const onDiscoveryLayout = useCallback((event: LayoutChangeEvent) => {
    viewport.current.sectionY = event.nativeEvent.layout.y;
    checkDiscoveryPosition();
  }, [checkDiscoveryPosition]);
  const feed = useHomeFeed(scope, activeMood.tag, nearDiscovery);
  const offlineMixes = useOfflineMixShelves(scope);
  const recent = feed.stats.data?.recent ?? EMPTY_RECENT;
  const radarTracks = feed.radar.data ?? EMPTY_TRACKS;
  const radarUnseen = useReleaseRadarUnseen(scope, radarTracks);
  const playback = useHomePlayback(recent, user.id);

  const greeting = strings.home.greeting(
    strings.home[greetingKeyForHour(new Date().getHours())],
    homeDisplayName(user.display_name),
  );
  const moodTitle = strings.home.moodResults(strings.home.moods[moodKey]);
  const becauseShelves = useMemo(
    () => playableHomeShelves(feed.because.data),
    [feed.because.data],
  );
  const moodTracks = feed.mood.data ?? EMPTY_TRACKS;

  const quickGridColumns = tv.isTv ? TV_QUICK_GRID_COLUMNS : QUICK_GRID_COLUMNS;
  const quickTileHeight = tv.isTv ? TV_QUICK_TILE_HEIGHT : layout.artwork.md;
  const tvPaddingHorizontal = tv.isTv ? tv.contentPaddingHorizontal : undefined;
  const tvRailGap = tv.isTv ? tv.gridGap : undefined;
  const tvTitleStyle = tv.isTv ? tv.typography.label : undefined;
  const tvSubtitleStyle = tv.isTv ? tv.typography.callout : undefined;
  const tvCaptionStyle = tv.isTv ? tv.typography.caption : undefined;

  const quickGridRecent = useMemo(
    () => homeRecentShelf(recent, HOME_QUICK_GRID_LIMIT),
    [recent],
  );
  const focusPrimary = tv.isTv && isFocused && primaryFocusRequested;
  // Without any listening history the first „Für dich" card is the primary action.
  const noHistory = feed.stats.data !== undefined && quickGridRecent.length === 0;
  const pausedPosition = usePausedPosition();
  const remote = useActiveConnectSelector(snapshot => snapshot.isControllingRemote);
  const following = useActivePartySelector(selectPartyFollowing);
  const recentOccurrence = useMemo(
    () => ({ queueContext: { type: 'recent' as const, id: String(user.id) } }),
    [user.id],
  );
  const moodContext = useMemo(
    () =>
      activeMood.tag === null
        ? null
        : homeQueueContext({ kind: 'mood', moodKey, label: moodTitle }),
    [activeMood.tag, moodKey, moodTitle],
  );
  const radarShelf: HomeShelf = useMemo(
    () => ({
      key: 'release-radar',
      title: strings.home.releaseRadar,
      subtitle: strings.home.radarSubtitle,
      cover: radarTracks.find((track) => track.cover)?.cover ?? '',
      tracks: [...radarTracks],
    }),
    [radarTracks],
  );

  const renderQuickGridSkeleton = useCallback(
    (skeletonProps: HomeSectionSkeletonProps) => (
      <HomeQuickGridSkeleton
        {...skeletonProps}
        columns={quickGridColumns}
        tileHeight={quickTileHeight}
        paddingHorizontal={tvPaddingHorizontal}
        gap={tvRailGap}
      />
    ),
    [quickGridColumns, quickTileHeight, tvPaddingHorizontal, tvRailGap],
  );

  const renderRadarSkeleton = useCallback(
    (skeletonProps: HomeSectionSkeletonProps) => (
      <HomeRadarCardSkeleton {...skeletonProps} paddingHorizontal={tvPaddingHorizontal} />
    ),
    [tvPaddingHorizontal],
  );

  const openMixRoute = useCallback(
    (shelf: HomeShelf) => {
      onOpenMix(homeMixRoute(shelf));
    },
    [onOpenMix],
  );

  const renderDiscovery = () => (
    <>
      <HomeSection
        id="recently-heard"
        title={strings.home.continueListening}
        {...feed.stats.state}
        empty={feed.stats.data?.recent.length === 0}
        skeleton={renderQuickGridSkeleton}
        paddingHorizontal={tvPaddingHorizontal}
        tvMode={tv.isTv}
      >
        <HomeQuickGrid
          id="recently-heard"
          data={quickGridRecent}
          columns={quickGridColumns}
          paddingHorizontal={tvPaddingHorizontal}
          gap={tvRailGap}
          keyExtractor={(play, index) => `${play.id}:${index}`}
          renderItem={(play, index) => {
            const tileTestID = `home-track-recent-${testIdSegment(play.id)}-${index}`;
            return (
              <MemoHomeRecentCard
                play={play}
                testID={tileTestID}
                occurrence={recentOccurrence}
                pausedPosition={pausedPosition}
                sharedPlayback={remote || following}
                busy={playback.recentPlaybackIndex === index}
                disabled={playback.recentPlaybackIndex !== null}
                tileHeight={quickTileHeight}
                titleStyle={tvTitleStyle}
                subtitleStyle={tvCaptionStyle}
                titleLines={tv.isTv ? 2 : undefined}
                hasTVPreferredFocus={focusPrimary && index === 0 ? true : undefined}
                onFocus={() => recordHomeFocus(tileTestID)}
                onPlay={() => playback.playRecent(index)}
              />
            );
          }}
        />
      </HomeSection>

      <FriendsListeningSection
        scope={scope}
        onOpenParty={(code) => rootNavigation.navigate('Party', { code })}
      />

      <ForYouHomeSection
        daypartMix={feed.daypartMix}
        personalMixes={feed.personalMixes}
        mixes={feed.mixes}
        offlineMixes={offlineMixes}
        paddingHorizontal={tvPaddingHorizontal}
        gap={tvRailGap}
        tvMode={tv.isTv}
        titleStyle={tvTitleStyle}
        subtitleStyle={tvCaptionStyle}
        onCardFocus={recordHomeFocus}
        preferFirstCard={focusPrimary && noHistory}
        onOpenMix={openMixRoute}
        onOpenPromptMix={onOpenPromptMix}
      />

      <HomeSection
        id="release-radar"
        title={strings.home.releaseRadar}
        {...feed.radar.state}
        empty={feed.radar.data?.length === 0}
        skeleton={renderRadarSkeleton}
        paddingHorizontal={tvPaddingHorizontal}
        tvMode={tv.isTv}
      >
        <MemoHomeRadarCard
          shelf={radarShelf}
          testID="home-shelf-card-release-radar"
          marginHorizontal={tvPaddingHorizontal}
          subtitleStyle={tvSubtitleStyle}
          countStyle={tvCaptionStyle}
          onFocus={() => recordHomeFocus('home-shelf-card-release-radar')}
          statusBadge={
            radarUnseen.unseenCount > 0
              ? strings.home.radarNewCount(radarUnseen.unseenCount)
              : undefined
          }
          onPress={onOpenRadar}
        />
        {radarUnseen.error ? (
          <AppText
            testID="home-release-radar-seen-error"
            accessibilityRole="alert"
            accessibilityLiveRegion="assertive"
            variant="callout"
            color="warning"
            style={
              tvPaddingHorizontal === undefined
                ? styles.gutter
                : { paddingHorizontal: tvPaddingHorizontal }
            }
          >
            {radarUnseen.error}
          </AppText>
        ) : null}
      </HomeSection>

      <HomeSection
        id="because-you-listened"
        onLayout={onDiscoveryLayout}
        title={strings.home.becauseYouListened}
        {...feed.because.state}
        skeletonVariant="card"
        paddingHorizontal={tvPaddingHorizontal}
        tvMode={tv.isTv}
        empty={feed.because.data !== undefined && becauseShelves.length === 0}
      >
        <HomeShelfRail
          id="because-you-listened"
          testIdPrefix="home-shelf-card-because"
          shelves={becauseShelves}
          action="play"
          paddingHorizontal={tvPaddingHorizontal}
          gap={tvRailGap}
          titleStyle={tvTitleStyle}
          subtitleStyle={tvCaptionStyle}
          subtitleLines={tv.isTv ? 2 : undefined}
          onCardFocus={recordHomeFocus}
          onPress={(shelf) =>
            playback.playContext(shelf.tracks, 0, homeQueueContext({ kind: 'because', shelf }))
          }
        />
      </HomeSection>
    </>
  );

  const renderMood = () => {
    if (moodContext === null) return null;
    return (
      <HomeSection
        id="mood"
        title={moodTitle}
        {...feed.mood.state}
        skeletonVariant="track"
        paddingHorizontal={tvPaddingHorizontal}
        tvMode={tv.isTv}
        empty={feed.mood.data?.length === 0}
      >
        <HomeTrackRail
          id={`mood-${moodKey}`}
          testIdPrefix="home-track-mood"
          tracks={moodTracks}
          context={moodContext}
          paddingHorizontal={tvPaddingHorizontal}
          gap={tvRailGap}
          onPlay={(index) => playback.playTrackContext(moodTracks, index, moodContext)}
          onActions={playback.showActions}
          onOpenAlbum={onOpenAlbum}
          onOpenArtist={onOpenArtist}
        />
      </HomeSection>
    );
  };

  const contentContainerStyle = useMemo(
    () => [
      styles.content,
      tv.isTv ? { gap: tv.sectionGap } : null,
      { paddingBottom: bottomInset },
    ],
    [bottomInset, tv.isTv, tv.sectionGap],
  );

  return (
    <TvFocusScope scope={HOME_TV_SCOPE}>
      <View testID="home-screen" style={styles.container}>
        <ScrollView
          testID="home-scroll"
          onLayout={({ nativeEvent }) => {
            viewport.current.height = nativeEvent.layout.height;
            checkDiscoveryPosition();
          }}
          onScroll={nearDiscovery ? undefined : ({ nativeEvent }) => {
            viewport.current.scrollY = nativeEvent.contentOffset.y;
            checkDiscoveryPosition();
          }}
          scrollEventThrottle={100}
          refreshControl={
            <RefreshControl
              refreshing={feed.refreshing}
              onRefresh={feed.refresh}
              accessibilityLabel={strings.home.sectionRefreshing}
              tintColor={colors.accent}
              colors={[colors.accent]}
              progressBackgroundColor={colors.surfaceElevated}
            />
          }
          contentContainerStyle={contentContainerStyle}
        >
          <View style={styles.intro}>
            <ScreenHeader
              title={greeting}
              titleTestID="home-greeting"
              style={
                tvPaddingHorizontal === undefined
                  ? styles.header
                  : [styles.header, { paddingHorizontal: tvPaddingHorizontal }]
              }
              action={<TabRootProfileAction />}
            />
            {/* No mood switcher on TV: the same moods are radios on Entdecken, and
                without the chip row the first thing to play gets the focus. */}
            {tv.isTv ? null : (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.chips}
                accessibilityRole="tablist"
              >
                {HOME_MOODS.map((mood) => (
                  <FilterChip
                    key={mood.key}
                    testID={`home-mood-${mood.key}`}
                    accessibilityRole="tab"
                    label={strings.home.moods[mood.key]}
                    selected={mood.key === moodKey}
                    onPress={() => setMoodKey(mood.key)}
                  />
                ))}
              </ScrollView>
            )}
          </View>

          {activeMood.tag === null ? renderDiscovery() : renderMood()}
          <View style={styles.gutter}>
            <ActionButton
              testID="home-karaoke"
              label={strings.home.karaokeJam}
              variant="secondary"
              onPress={() => showDevicePicker('karaoke')}
            />
          </View>
        </ScrollView>
      </View>
    </TvFocusScope>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { gap: layout.sectionGap, paddingTop: spacing.md },
  intro: { gap: layout.stackGap },
  header: { alignItems: 'flex-start', paddingHorizontal: layout.pagePadding },
  gutter: { paddingHorizontal: layout.pagePadding },
  chips: { gap: spacing.xs, paddingHorizontal: layout.pagePadding },
});
