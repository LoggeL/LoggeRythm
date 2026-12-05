import React, { useCallback, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import type { Track } from '../api/types';
import {
  DiscoverChartsSection,
  DiscoverNewReleasesSection,
  DiscoverPlaylistsSection,
} from '../components/catalog/DiscoverCatalogSections';
import {
  GenreStationsSection,
  MoodStationsSection,
  OnAirStationStatus,
  PersonalStationsSection,
} from '../components/radio/RadioStationSections';
import { useRadioStations } from '../components/radio/useRadioStations';
import { ScreenHeader } from '../components/ui';
import { useBottomInset } from '../hooks/useBottomInset';
import { TabRootProfileAction } from '../navigation/headerChrome';
import { playTrackRow } from '../player/controller';
import { colors, layout, spacing } from '../theme';
import { TvFocusScope, useTvEnvironment, useTvFocusReturn } from '../tv';
import {
  assertDiscoverRouteCallbacks,
  playbackSelection,
  type DiscoverRouteCallbacks,
} from './catalogModel';
import { catalogFailureMessage } from './catalogFeedback';
import { catalogStrings } from './catalogStrings';
import { RADIO_MOODS } from './radioModel';
import { useDiscoverCatalog } from './useDiscoverCatalog';

export type DiscoverScreenProps = DiscoverRouteCallbacks;
export type {
  AlbumRouteParams,
  ArtistRouteParams,
  GenreRouteParams,
  PublicPlaylistRouteParams,
} from './catalogModel';

/**
 * Entdecken: the merged discovery + radio tab. It leads with listening
 * (personal and mood radios), then the catalog shelves (charts, new
 * releases, playlists) and ends with the long genre-radio rail.
 *
 * The screen itself does not subscribe to the player: the on-air line and the
 * station shelves read `useOnAirStation()` themselves, so track changes and
 * play/pause never re-render the catalog shelves. A failed chart start or
 * chart track action is shown under the Charts shelf, where the user tapped.
 */
export default function DiscoverScreen(props: DiscoverScreenProps) {
  assertDiscoverRouteCallbacks(props);
  const { onOpenAlbum, onOpenArtist, onOpenPlaylist } = props;
  const catalog = useDiscoverCatalog();
  const radio = useRadioStations();
  const isFocused = useIsFocused();
  const tv = useTvEnvironment();
  useTvFocusReturn({ scope: 'discover', active: isFocused, enabled: tv.isTv });
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const bottomInset = useBottomInset();
  // Android TV: the first station takes D-pad focus once, when the tab opens.
  const [tvFocusServed, setTvFocusServed] = useState(false);

  const { refetchAll } = catalog;
  const { refresh: refreshRadio } = radio;
  const refresh = useCallback(() => {
    setManualRefreshing(true);
    refreshRadio();
    void refetchAll().finally(() => setManualRefreshing(false));
  }, [refetchAll, refreshRadio]);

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
    ? [styles.content, { gap: tv.sectionGap, paddingBottom: bottomInset }]
    : [styles.content, { paddingBottom: bottomInset }];
  const gutterStyle = tv.isTv
    ? { marginHorizontal: tv.contentPaddingHorizontal }
    : styles.gutter;
  const catalogRailStyle = tv.isTv
    ? { gap: tv.gridGap, paddingHorizontal: tv.contentPaddingHorizontal }
    : undefined;
  const stationRailStyle = catalogRailStyle ?? styles.stationRail;
  // All mood radios side by side across the TV content column.
  const tvMoodCardWidth = tv.isTv
    ? Math.floor(
        (tv.contentWidth
          - 2 * tv.contentPaddingHorizontal
          - (RADIO_MOODS.length - 1) * tv.gridGap)
          / RADIO_MOODS.length,
      )
    : undefined;
  const entryFocus = tv.isTv
    ? {
        hasTVPreferredFocus: isFocused && !tvFocusServed ? true : undefined,
        onFocus: () => setTvFocusServed(true),
      }
    : undefined;
  // The first station on screen: personal radios, else (once known) the moods.
  const personalLeads = radio.personalState.body === 'content' && radio.personal.length > 0;
  const moodsLead = !personalLeads && radio.personalState.body !== 'loading';

  return (
    <TvFocusScope scope="discover">
      <View testID="discover-screen" style={styles.container}>
        <ScrollView
          testID="discover-scroll"
          refreshControl={
            <RefreshControl
              refreshing={manualRefreshing || radio.refreshing}
              onRefresh={refresh}
              accessibilityLabel={catalogStrings.common.refreshing}
              tintColor={colors.accent}
              colors={[colors.accent]}
              progressBackgroundColor={colors.surfaceElevated}
            />
          }
          contentContainerStyle={contentStyle}
        >
          <View style={styles.header}>
            <ScreenHeader
              titleTestID="discover-title"
              title={catalogStrings.discover.title}
              action={<TabRootProfileAction />}
              style={gutterStyle}
            />
            <OnAirStationStatus style={gutterStyle} />
          </View>

          <PersonalStationsSection
            radio={radio}
            railStyle={stationRailStyle}
            gutterStyle={gutterStyle}
            entryFocus={personalLeads ? entryFocus : undefined}
          />
          <MoodStationsSection
            radio={radio}
            railStyle={stationRailStyle}
            gutterStyle={gutterStyle}
            entryFocus={moodsLead ? entryFocus : undefined}
            compactWidth={tvMoodCardWidth}
            titleStyle={tv.isTv ? tv.typography.label : undefined}
          />
          <DiscoverChartsSection
            charts={catalog.charts}
            railStyle={catalogRailStyle}
            runtimeError={runtimeError}
            onPlay={playChartTrack}
            onError={setRuntimeError}
            onOpenAlbum={onOpenAlbum}
            onOpenArtist={onOpenArtist}
          />
          <DiscoverNewReleasesSection
            releases={catalog.releases}
            railStyle={catalogRailStyle}
            onOpenAlbum={onOpenAlbum}
          />
          <DiscoverPlaylistsSection
            catalog={catalog}
            railStyle={catalogRailStyle}
            onOpenPlaylist={onOpenPlaylist}
          />
          <GenreStationsSection
            radio={radio}
            railStyle={stationRailStyle}
            gutterStyle={gutterStyle}
          />
        </ScrollView>
      </View>
    </TvFocusScope>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { gap: layout.sectionGap, paddingTop: spacing.md },
  header: { gap: spacing.sm },
  gutter: { marginHorizontal: layout.pagePadding },
  stationRail: { gap: layout.railGap, paddingHorizontal: layout.pagePadding },
});
