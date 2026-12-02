import React, { useEffect, useMemo, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useQuery } from '@tanstack/react-query';
import type {
  InsightsStatEntry,
  StatsInsightsRange,
  Track,
  UserStatsInsights,
} from '../api/types';
import type { WrappedExhibition } from '../api/wrappedExhibitionTypes';
import { deviceTimeZone } from '../api/endpoints';
import { ApiError } from '../api/error';
import { useAuth } from '../auth/AuthContext';
import AppIcon from '../components/AppIcon';
import { ExhibitionStoryModal } from '../components/wrapped/ExhibitionStoryModal';
import { HoerjahrHero, type HoerjahrHeroProps } from '../components/wrapped/HoerjahrHero';
import { PosterStudioSheet } from '../components/wrapped/PosterStudioSheet';
import { BACKGROUND_FAILURE_CODES, reportBackgroundFailure } from '../diagnostics/backgroundFailure';
import { getActiveLocale } from '../localization';
import { loadExhibitionNative, releaseExhibitionNative } from '../wrapped/nativeExhibition';
import {
  AppText,
  Artwork,
  EmptyState,
  ErrorState,
  FilterChip,
  ScreenHeader,
  SectionHeader,
  Skeleton,
  Surface,
} from '../components/ui';
import { getCurrentApiBase } from '../config';
import { historyStrings } from '../history/historyStrings';
import { musicCacheScope, musicQueries, musicRepository } from '../data';
import { useBottomInset } from '../hooks/useBottomInset';
import { triggerHaptic, useHaptics } from '../hooks/useHaptics';
import { wave2Strings } from '../localization/wave2Strings';
import { reportPlayerError } from '../player/errors';
import { playTrackRow } from '../player/controller';
import { colors, layout, metrics, opacity, radii, spacing } from '../theme';
import { TvFocusScope } from '../tv';
import type { AlbumRouteParams, ArtistRouteParams } from './catalogModel';

export const INSIGHTS_RANGES: readonly StatsInsightsRange[] = [
  '7d',
  '30d',
  '90d',
  'year',
  'all',
] as const;

export function formatInsightsDuration(seconds: number): string {
  const totalMinutes = Math.max(0, Math.round(seconds / 60));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return wave2Strings.insights.formatDuration(hours, minutes);
}

export interface InsightsScreenProps {
  onOpenArtist: (params: ArtistRouteParams) => void;
  onOpenAlbum: (params: AlbumRouteParams) => void;
  onOpenHistory: () => void;
}

export interface InsightsScreenViewProps {
  range: StatsInsightsRange;
  insights: UserStatsInsights | undefined;
  /** The Hörjahr entry (independent of the selected range). */
  hoerjahr: HoerjahrHeroProps;
  isPending: boolean;
  isError: boolean;
  refreshing: boolean;
  bottomInset: number;
  onSelectRange: (range: StatsInsightsRange) => void;
  onRefresh: () => void;
  onPlayTrack: (entry: InsightsStatEntry) => void;
  onOpenArtist: (entry: InsightsStatEntry) => void;
  onOpenAlbum: (entry: InsightsStatEntry) => void;
  onOpenHistory: () => void;
}

/** Entry to the full listening history; independent of the selected range. */
function HistoryEntryRow({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      testID="insights-history-entry"
      accessibilityRole="button"
      accessibilityLabel={historyStrings.entryTitle}
      accessibilityHint={historyStrings.entrySummary}
      focusable
      onPress={onPress}
      style={({ pressed }) => [styles.historyEntry, pressed ? styles.pressed : null]}
    >
      <View style={styles.historyGlyph}>
        <AppIcon name="history" size={22} color={colors.accent} />
      </View>
      <View style={styles.rankCopy}>
        <AppText variant="bodyStrong" numberOfLines={1}>
          {historyStrings.entryTitle}
        </AppText>
        <AppText variant="caption" color="secondary" numberOfLines={1}>
          {historyStrings.entrySummary}
        </AppText>
      </View>
      <AppIcon name="chevron-right" size={22} color={colors.textSecondary} />
    </Pressable>
  );
}

function BarDistribution({
  testID,
  values,
  labels,
}: {
  testID: string;
  values: readonly number[];
  labels?: readonly string[];
}) {
  const maxVal = Math.max(1, ...values);
  return (
    <View testID={testID} style={styles.chartWrap}>
      <View style={styles.chartBars}>
        {values.map((count, index) => {
          const ratio = Math.max(0.06, count / maxVal);
          const peak = count > 0 && count === maxVal;
          return (
            <View key={index} style={styles.chartCol}>
              <View
                style={[
                  styles.chartBar,
                  {
                    height: Math.round(ratio * 72),
                    backgroundColor: count === 0 ? colors.fillStrong : peak ? colors.accent : colors.accentSoft,
                  },
                ]}
              />
              {labels !== undefined && labels[index] !== undefined ? (
                <AppText variant="micro" color="muted" numberOfLines={1}>
                  {labels[index]}
                </AppText>
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
}

function StatRankList({
  testID,
  title,
  entries,
  onPress,
}: {
  testID: string;
  title: string;
  entries: readonly InsightsStatEntry[];
  onPress: (entry: InsightsStatEntry) => void;
}) {
  if (entries.length === 0) return null;
  return (
    <View testID={testID} style={styles.section}>
      <SectionHeader title={title} padded={false} />
      <Surface style={styles.rankCard}>
        {entries.slice(0, 8).map((entry, idx) => (
          <Pressable
            key={`${entry.key}-${idx}`}
            testID={`${testID}-item-${idx}`}
            accessibilityRole="button"
            focusable
            onPress={() => onPress(entry)}
            style={({ pressed }) => [styles.rankRow, pressed ? styles.pressed : null]}
          >
            <AppText variant="label" color="accent" style={styles.rankIndex}>
              {idx + 1}
            </AppText>
            <Artwork uri={entry.cover} size={44} icon="music-note" />
            <View style={styles.rankCopy}>
              <AppText variant="bodyStrong" numberOfLines={1}>
                {entry.label}
              </AppText>
              {entry.sublabel.trim().length > 0 ? (
                <AppText variant="caption" color="secondary" numberOfLines={1}>
                  {entry.sublabel}
                </AppText>
              ) : null}
            </View>
            <AppText variant="caption" color="secondary">
              {entry.count}
            </AppText>
          </Pressable>
        ))}
      </Surface>
    </View>
  );
}

/** Pure presentation for the Listening Insights view with the Hörjahr entry. */
export function InsightsScreenView({
  range,
  insights,
  hoerjahr,
  isPending,
  isError,
  refreshing,
  bottomInset,
  onSelectRange,
  onRefresh,
  onPlayTrack,
  onOpenArtist,
  onOpenAlbum,
  onOpenHistory,
}: InsightsScreenViewProps) {
  const hourLabels = Array.from({ length: 24 }, (_, h) => (h % 6 === 0 ? `${h}h` : ''));

  return (
    <ScrollView
      testID="insights-screen"
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingBottom: bottomInset }]}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={colors.accent}
          colors={[colors.accent]}
          progressBackgroundColor={colors.surfaceElevated}
        />
      }
    >
      <ScreenHeader
        testID="insights-header"
        title={wave2Strings.insights.title}
      />

      <HoerjahrHero {...hoerjahr} />

      <HistoryEntryRow onPress={onOpenHistory} />

      <View testID="insights-ranges" style={styles.chipRow}>
        {INSIGHTS_RANGES.map((item) => (
          <FilterChip
            key={item}
            testID={`insights-range-${item}`}
            label={wave2Strings.insights.ranges[item]}
            selected={range === item}
            onPress={() => onSelectRange(item)}
          />
        ))}
      </View>

      {isPending && insights === undefined ? (
        <View testID="insights-loading" style={styles.skeletons}>
          <Skeleton width="100%" height={120} />
          <Skeleton width="100%" height={140} />
          <Skeleton width="100%" height={180} />
        </View>
      ) : isError && insights === undefined ? (
        <ErrorState
          testID="insights-error"
          retryTestID="insights-retry"
          message={wave2Strings.insights.loadFailed}
          onRetry={onRefresh}
        />
      ) : insights === undefined || insights.play_count === 0 ? (
        <EmptyState
          testID="insights-empty"
          icon="chart-bar"
          title={wave2Strings.insights.emptyTitle}
          message={wave2Strings.insights.emptyBody}
        />
      ) : (
        <>
          <View testID="insights-kpis" style={styles.kpiGrid}>
            <Surface padded style={styles.kpiCard}>
              <AppText variant="overline" color="muted">
                {wave2Strings.insights.listeningTime}
              </AppText>
              <AppText testID="insights-listening-time" variant="title" color="accent">
                {formatInsightsDuration(insights.listening_sec)}
              </AppText>
            </Surface>
            <Surface padded style={styles.kpiCard}>
              <AppText variant="overline" color="muted">
                {wave2Strings.insights.plays}
              </AppText>
              <AppText testID="insights-play-count" variant="title">
                {String(insights.play_count)}
              </AppText>
            </Surface>
            <Surface padded style={styles.kpiCard}>
              <AppText variant="overline" color="muted">
                {wave2Strings.insights.currentStreak}
              </AppText>
              <AppText testID="insights-streak" variant="title" color="accent">
                {wave2Strings.insights.streakDays(insights.current_streak_days)}
              </AppText>
              <AppText variant="micro" color="secondary">
                {wave2Strings.insights.longestStreak}:{' '}
                {wave2Strings.insights.streakDays(insights.longest_streak_days)}
              </AppText>
            </Surface>
            <Surface padded style={styles.kpiCard}>
              <AppText variant="overline" color="muted">
                {wave2Strings.insights.newArtists}
              </AppText>
              <AppText variant="title">{insights.new_artists_count}</AppText>
              <AppText variant="micro" color="secondary">
                {insights.unique_tracks} · {insights.unique_artists}
              </AppText>
            </Surface>
          </View>

          <View style={styles.section}>
            <SectionHeader title={wave2Strings.insights.hourlyTitle} padded={false} />
            <Surface padded>
              <BarDistribution
                testID="insights-hourly-chart"
                values={insights.hourly_distribution}
                labels={hourLabels}
              />
            </Surface>
          </View>

          <View style={styles.section}>
            <SectionHeader title={wave2Strings.insights.weekdayTitle} padded={false} />
            <Surface padded>
              <BarDistribution
                testID="insights-weekday-chart"
                values={insights.weekday_distribution}
                labels={wave2Strings.insights.weekdays}
              />
            </Surface>
          </View>

          <StatRankList
            testID="insights-top-tracks"
            title={wave2Strings.insights.topTracks}
            entries={insights.top_tracks}
            onPress={onPlayTrack}
          />

          <StatRankList
            testID="insights-top-artists"
            title={wave2Strings.insights.topArtists}
            entries={insights.top_artists}
            onPress={onOpenArtist}
          />

          <StatRankList
            testID="insights-top-albums"
            title={wave2Strings.insights.topAlbums}
            entries={insights.top_albums}
            onPress={onOpenAlbum}
          />

          {insights.recent_plays.length > 0 ? (
            <View testID="insights-recent-plays" style={styles.section}>
              <SectionHeader title={wave2Strings.insights.recentPlays} padded={false} />
              <Surface style={styles.rankCard}>
                {insights.recent_plays.slice(0, 12).map((play, idx) => (
                  <View key={`${play.id}-${play.played_at}-${idx}`} style={styles.rankRow}>
                    <Artwork uri={play.cover} size={40} icon="music-note" />
                    <View style={styles.rankCopy}>
                      <AppText variant="bodyStrong" numberOfLines={1}>
                        {play.title}
                      </AppText>
                      <AppText variant="caption" color="secondary" numberOfLines={1}>
                        {play.artist}
                      </AppText>
                    </View>
                  </View>
                ))}
              </Surface>
            </View>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}

/** Problem shown in the Hörjahr hero for the selected year. */
function hoerjahrProblem(error: unknown): HoerjahrHeroProps['problem'] {
  if (error === null || error === undefined) return null;
  if (error instanceof ApiError && error.status === 409) return { kind: 'no_plays' };
  return { kind: 'error', message: error instanceof Error ? error.message : String(error) };
}

/**
 * The year the Hörjahr opens on: the current year once it has plays, otherwise the newest year
 * that has some — in early January that is last year's finished Jahresausgabe, not an empty year.
 */
export function defaultHoerjahrYear(data: { years: readonly number[]; current_year: number }): number {
  if (data.years.includes(data.current_year) || data.years.length === 0) return data.current_year;
  return Math.max(...data.years);
}

/**
 * Hörjahr state for the Insights screen: years, the selected year's exhibition, its native
 * snapshot and which surface (story, studio) is open.
 */
function useHoerjahr(scope: string) {
  const locale = getActiveLocale();
  const zone = useMemo(() => {
    try {
      return { tz: deviceTimeZone(), error: null };
    } catch (error) {
      return { tz: null, error };
    }
  }, []);
  const [chosenYear, setChosenYear] = useState<number | null>(null);
  const yearsQuery = useQuery({
    ...musicQueries.wrappedYears(scope, zone.tz ?? 'unknown'),
    enabled: zone.tz !== null,
  });
  // The exhibition waits for the year list so it never asks for an empty current year first.
  const resolvedYear = chosenYear ?? (yearsQuery.data === undefined ? null : defaultHoerjahrYear(yearsQuery.data));
  const year = resolvedYear ?? new Date().getFullYear();
  const exhibitionQuery = useQuery({
    ...musicQueries.wrappedExhibition(scope, year, zone.tz ?? 'unknown'),
    enabled: zone.tz !== null && resolvedYear !== null,
  });
  const [loaded, setLoaded] = useState<{ json: string; snapshotId: string; exhibition: WrappedExhibition } | null>(null);
  const [loadError, setLoadError] = useState<{ json: string; error: unknown } | null>(null);
  const [storyOpen, setStoryOpen] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);

  const response = exhibitionQuery.data;
  useEffect(() => {
    if (response === undefined) return undefined;
    let cancelled = false;
    void loadExhibitionNative(response.json).then(
      (snapshotId) => {
        if (!cancelled) setLoaded({ json: response.json, snapshotId, exhibition: response.data });
      },
      (error: unknown) => {
        reportBackgroundFailure(BACKGROUND_FAILURE_CODES.wrappedRender, 'Hörjahr snapshot load', error);
        if (!cancelled) setLoadError({ json: response.json, error });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [response]);

  // The renderer keeps decoded covers (up to 48 MB); free them when Insights goes away.
  useEffect(
    () => () => {
      void releaseExhibitionNative().catch((error: unknown) => {
        reportBackgroundFailure(BACKGROUND_FAILURE_CODES.wrappedRender, 'Hörjahr release', error);
      });
    },
    [],
  );

  const current = loaded !== null && response !== undefined && loaded.json === response.json ? loaded : null;
  const currentLoadError = loadError !== null && response !== undefined && loadError.json === response.json ? loadError.error : null;
  const yearsError = yearsQuery.data === undefined ? yearsQuery.error : null;
  const problem = hoerjahrProblem(zone.error ?? yearsError ?? exhibitionQuery.error ?? currentLoadError);
  const hero: HoerjahrHeroProps = {
    locale,
    years: yearsQuery.data?.years ?? null,
    selectedYear: year,
    exhibition: current?.exhibition,
    pending:
      (resolvedYear === null && yearsQuery.isFetching) ||
      exhibitionQuery.isFetching ||
      (response !== undefined && current === null && currentLoadError === null),
    problem,
    onSelectYear: (next) => {
      triggerHaptic('tap');
      setChosenYear(next);
    },
    onOpen: () => {
      triggerHaptic('commit');
      setStoryOpen(true);
    },
    onOpenStudio: () => {
      triggerHaptic('tap');
      setStudioOpen(true);
    },
    onRetry: () => {
      setLoadError(null);
      void yearsQuery.refetch();
      void exhibitionQuery.refetch();
    },
  };
  return {
    hero,
    locale,
    loaded: current,
    storyOpen: storyOpen && current !== null,
    studioOpen: studioOpen && current !== null,
    closeStory: () => setStoryOpen(false),
    closeStudio: () => setStudioOpen(false),
    openStudioFromStory: () => {
      setStoryOpen(false);
      setStudioOpen(true);
    },
    refetch: () => {
      if (zone.tz === null) return;
      void yearsQuery.refetch();
      void exhibitionQuery.refetch();
    },
  };
}

/** Listening Insights screen (GET /api/me/stats/insights) with the Hörjahr entry. */
export default function InsightsScreen({
  onOpenArtist,
  onOpenAlbum,
  onOpenHistory,
}: InsightsScreenProps) {
  const { user } = useAuth();
  if (user === null) throw new Error('InsightsScreen requires an authenticated user');
  const haptics = useHaptics();
  const bottomInset = useBottomInset({ hasTabBar: false });
  const scope = musicCacheScope(getCurrentApiBase(), user.id);
  const [range, setRange] = useState<StatsInsightsRange>('30d');

  const query = useQuery(musicQueries.statsInsights(scope, range));
  const hoerjahr = useHoerjahr(scope);
  const handlePlayTrack = (entry: InsightsStatEntry) => {
    const id = String(entry.key);
    void musicRepository
      .getTrack(id)
      .then((track: Track) =>
        playTrackRow([track], 0, {
          context: { type: 'collection', id: `insights:${range}`, label: wave2Strings.insights.title },
        }),
      )
      .catch((cause: unknown) => {
        reportPlayerError(wave2Strings.insights.loadFailed, cause);
      });
  };

  return (
    <TvFocusScope scope="insights">
      <InsightsScreenView
        range={range}
        insights={query.data}
        hoerjahr={hoerjahr.hero}
        isPending={query.isPending}
        isError={query.isError}
        refreshing={query.isFetching && !query.isPending}
        bottomInset={bottomInset}
        onSelectRange={(next) => {
          haptics.trigger('tap');
          setRange(next);
        }}
        onRefresh={() => {
          void query.refetch();
          hoerjahr.refetch();
        }}
        onPlayTrack={handlePlayTrack}
        onOpenArtist={(entry) =>
          onOpenArtist({ artistId: String(entry.key), name: entry.label })
        }
        onOpenAlbum={(entry) =>
          onOpenAlbum({ albumId: String(entry.key), title: entry.label })
        }
        onOpenHistory={onOpenHistory}
      />
      {hoerjahr.loaded !== null ? (
        <>
          <ExhibitionStoryModal
            visible={hoerjahr.storyOpen}
            exhibition={hoerjahr.loaded.exhibition}
            snapshotId={hoerjahr.loaded.snapshotId}
            locale={hoerjahr.locale}
            onClose={hoerjahr.closeStory}
            onOpenStudio={hoerjahr.openStudioFromStory}
          />
          <PosterStudioSheet
            visible={hoerjahr.studioOpen}
            exhibition={hoerjahr.loaded.exhibition}
            snapshotId={hoerjahr.loaded.snapshotId}
            locale={hoerjahr.locale}
            onClose={hoerjahr.closeStudio}
          />
        </>
      ) : null}
    </TvFocusScope>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    paddingHorizontal: layout.pagePadding,
    paddingTop: spacing.md,
    gap: layout.sectionGap,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  skeletons: {
    gap: spacing.md,
  },
  kpiGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  kpiCard: {
    flexBasis: '47%',
    flexGrow: 1,
    gap: spacing.xxs,
  },
  section: {
    gap: spacing.sm,
  },
  chartWrap: {
    width: '100%',
    paddingTop: spacing.xs,
  },
  chartBars: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 3,
    minHeight: 92,
  },
  chartCol: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 4,
  },
  chartBar: {
    width: '100%',
    minWidth: 4,
    borderRadius: radii.xs,
  },
  rankCard: {
    paddingVertical: spacing.xs,
    overflow: 'hidden',
  },
  rankRow: {
    minHeight: metrics.minimumTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  rankIndex: {
    width: 22,
    textAlign: 'center',
  },
  rankCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  pressed: {
    opacity: opacity.pressed,
  },
  historyEntry: {
    minHeight: metrics.minimumTouchTarget + spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
  },
  historyGlyph: {
    width: 40,
    height: 40,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.fill,
  },
});
