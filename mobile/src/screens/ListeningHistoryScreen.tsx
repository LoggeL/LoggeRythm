import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  SectionList,
  StyleSheet,
  TextInput,
  View,
  type SectionListRenderItemInfo,
} from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext';
import AppIcon from '../components/AppIcon';
import { InlineNotice } from '../components/library/InlineNotice';
import { SheetActionRow } from '../components/library/SheetActionRow';
import StandardTrackRow from '../components/track/StandardTrackRow';
import { showTrackActions } from '../components/trackActions';
import {
  BottomSheet,
  EmptyState,
  ErrorState,
  IconButton,
  SectionHeader,
  TrackRowSkeleton,
} from '../components/ui';
import { getCurrentApiBase } from '../config';
import { musicCacheScope } from '../data/queryClient';
import type { HistoryEntry } from '../history/api';
import {
  flattenHistoryPages,
  formatHistoryTime,
  groupHistoryByDay,
  historyEntryTrack,
  type HistoryDayGroup,
} from '../history/historyModel';
import {
  createHistoryActions,
  normalizeHistorySearch,
  useHistoryPages,
  type HistoryConfirmRequest,
  type HistoryNotice,
} from '../history/queries';
import { historyStrings, type HistoryClearRange } from '../history/historyStrings';
import { useBottomInset } from '../hooks/useBottomInset';
import { getActiveLocale, type AppLocale } from '../localization';
import { playTrackRow } from '../player/controller';
import { colors, layout, metrics, radii, spacing, typography } from '../theme';
import { TvFocusScope, useTvEnvironment } from '../tv';
import type { AlbumRouteParams, ArtistRouteParams } from './catalogModel';

export const HISTORY_SEARCH_DEBOUNCE_MS = 300;
export const HISTORY_CLEAR_RANGES: readonly HistoryClearRange[] = ['hour', 'today', 'week'];

export interface ListeningHistoryScreenProps {
  onOpenAlbum: (params: AlbumRouteParams) => void;
  onOpenArtist: (params: ArtistRouteParams) => void;
}

export type HistoryListStatus = 'pending' | 'error' | 'success';

export interface ListeningHistoryScreenViewProps {
  sections: readonly HistoryDayGroup[];
  locale: AppLocale;
  search: string;
  /** The debounced, normalized query the list currently shows. */
  query: string;
  status: HistoryListStatus;
  refreshing: boolean;
  hasNextPage: boolean;
  fetchingNextPage: boolean;
  nextPageFailed: boolean;
  notice: HistoryNotice | null;
  clearMenuOpen: boolean;
  clearBusy: boolean;
  bottomInset: number;
  onChangeSearch: (value: string) => void;
  onRetry: () => void;
  onRefresh: () => void;
  onLoadMore: () => void;
  onPlay: (group: HistoryDayGroup, index: number) => void;
  onActions: (entry: HistoryEntry) => void;
  onRemove: (entry: HistoryEntry) => void;
  onOpenClearMenu: () => void;
  onCloseClearMenu: () => void;
  onSelectClearRange: (range: HistoryClearRange) => void;
  onDismissNotice: () => void;
  onOpenAlbum: (params: AlbumRouteParams) => void;
  onOpenArtist: (params: ArtistRouteParams) => void;
  /** Android TV: replay only. Searching needs typing; clearing and removing are phone work. */
  isTv?: boolean;
}

function rowTestId(entry: HistoryEntry): string {
  return `history-row-${entry.play_id}`;
}

function HistoryListFooter({
  hasNextPage,
  fetchingNextPage,
  nextPageFailed,
  onLoadMore,
}: Pick<
  ListeningHistoryScreenViewProps,
  'hasNextPage' | 'fetchingNextPage' | 'nextPageFailed' | 'onLoadMore'
>) {
  if (fetchingNextPage) {
    return (
      <View testID="history-loading-more" style={styles.footer}>
        <ActivityIndicator
          color={colors.accent}
          accessibilityLabel={historyStrings.loadingMore}
        />
      </View>
    );
  }
  if (nextPageFailed && hasNextPage) {
    return (
      <View style={styles.footer}>
        <InlineNotice
          testID="history-load-more-error"
          tone="danger"
          live="assertive"
          message={historyStrings.loadMoreFailed}
          retry={{ onRetry: onLoadMore, busy: false, testID: 'history-load-more-retry' }}
        />
      </View>
    );
  }
  return null;
}

/** Pure presentation of the full listening history, grouped by day. */
export function ListeningHistoryScreenView({
  sections,
  locale,
  search,
  query,
  status,
  refreshing,
  hasNextPage,
  fetchingNextPage,
  nextPageFailed,
  notice,
  clearMenuOpen,
  clearBusy,
  bottomInset,
  onChangeSearch,
  onRetry,
  onRefresh,
  onLoadMore,
  onPlay,
  onActions,
  onRemove,
  onOpenClearMenu,
  onCloseClearMenu,
  onSelectClearRange,
  onDismissNotice,
  onOpenAlbum,
  onOpenArtist,
  isTv = false,
}: ListeningHistoryScreenViewProps) {
  const renderItem = ({
    item,
    index,
    section,
  }: SectionListRenderItemInfo<HistoryEntry, HistoryDayGroup>) => (
    <View style={styles.row}>
      <View style={styles.rowTrack}>
        <StandardTrackRow
          track={historyEntryTrack(item)}
          testID={rowTestId(item)}
          caption={formatHistoryTime(item.played_at, locale)}
          onPlay={() => onPlay(section, index)}
          onActions={() => onActions(item)}
          onOpenAlbum={onOpenAlbum}
          onOpenArtist={onOpenArtist}
          hasTVPreferredFocus={
            isTv && index === 0 && section.key === sections[0]?.key ? true : undefined
          }
        />
      </View>
      {isTv ? null : (
        <IconButton
          testID={`${rowTestId(item)}-remove`}
          icon="close"
          size="sm"
          accessibilityLabel={historyStrings.removeEntry(item.title)}
          onPress={() => onRemove(item)}
        />
      )}
    </View>
  );

  const empty = query.length > 0 ? (
    <EmptyState
      testID="history-no-matches"
      icon="magnify"
      title={historyStrings.noMatchesTitle}
      message={historyStrings.noMatchesBody(query)}
    />
  ) : (
    <EmptyState
      testID="history-empty"
      icon="history"
      title={historyStrings.emptyTitle}
      message={historyStrings.emptyBody}
    />
  );

  return (
    <View testID="history-screen" style={styles.screen}>
      {isTv ? null : (
        <View style={styles.toolbar}>
          <View style={styles.searchBar}>
            <AppIcon name="magnify" color={colors.textSecondary} size={22} />
            <TextInput
              testID="history-search"
              accessibilityLabel={historyStrings.searchLabel}
              style={styles.searchInput}
              placeholder={historyStrings.searchPlaceholder}
              placeholderTextColor={colors.textMuted}
              selectionColor={colors.accent}
              value={search}
              onChangeText={onChangeSearch}
              returnKeyType="search"
              autoCapitalize="none"
              autoCorrect={false}
            />
            {search.length > 0 ? (
              <IconButton
                testID="history-search-clear"
                icon="close-circle"
                size="sm"
                accessibilityLabel={historyStrings.clearSearch}
                onPress={() => onChangeSearch('')}
              />
            ) : null}
          </View>
          <IconButton
            testID="history-clear-menu"
            icon="delete-sweep-outline"
            accessibilityLabel={historyStrings.clearMenu}
            busy={clearBusy}
            disabled={clearBusy}
            onPress={onOpenClearMenu}
          />
        </View>
      )}

      {notice === null ? null : (
        <View style={styles.notice}>
          <InlineNotice
            testID="history-notice"
            tone={notice.kind === 'error' ? 'danger' : 'neutral'}
            live={notice.kind === 'error' ? 'assertive' : 'polite'}
            message={notice.message}
            style={styles.noticeBody}
          />
          <IconButton
            testID="history-notice-dismiss"
            icon="close"
            size="sm"
            accessibilityLabel={historyStrings.dismissNotice}
            onPress={onDismissNotice}
          />
        </View>
      )}

      {status === 'pending' ? (
        <View style={styles.state}>
          <TrackRowSkeleton
            testID="history-loading"
            accessibilityLabel={historyStrings.loading}
            count={8}
          />
        </View>
      ) : status === 'error' ? (
        <View style={styles.state}>
          <ErrorState
            testID="history-error"
            retryTestID="history-retry"
            message={historyStrings.loadFailed}
            onRetry={onRetry}
          />
        </View>
      ) : (
        <SectionList
          testID="history-list"
          style={styles.list}
          sections={sections}
          keyExtractor={(item: HistoryEntry) => String(item.play_id)}
          renderItem={renderItem}
          renderSectionHeader={({ section }: { section: HistoryDayGroup }) => (
            <View testID={`history-day-${section.key}`} style={styles.dayHeader}>
              <SectionHeader title={section.title} padded={false} />
            </View>
          )}
          stickySectionHeadersEnabled={false}
          contentContainerStyle={[styles.listContent, { paddingBottom: bottomInset }]}
          onEndReached={() => {
            if (hasNextPage && !fetchingNextPage && !nextPageFailed) onLoadMore();
          }}
          onEndReachedThreshold={0.6}
          ListEmptyComponent={empty}
          ListFooterComponent={
            <HistoryListFooter
              hasNextPage={hasNextPage}
              fetchingNextPage={fetchingNextPage}
              nextPageFailed={nextPageFailed}
              onLoadMore={onLoadMore}
            />
          }
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={colors.accent}
              colors={[colors.accent]}
              progressBackgroundColor={colors.surfaceElevated}
            />
          }
        />
      )}

      {isTv ? null : (
        <BottomSheet
          testID="history-clear-sheet"
          visible={clearMenuOpen}
          onClose={onCloseClearMenu}
          closeLabel={historyStrings.clearMenuClose}
          title={historyStrings.clearMenu}
        >
          {HISTORY_CLEAR_RANGES.map((range) => (
            <SheetActionRow
              key={range}
              testID={`history-clear-${range}`}
              icon="delete-clock-outline"
              tone="danger"
              label={historyStrings.clearOptions[range]}
              onPress={() => onSelectClearRange(range)}
            />
          ))}
        </BottomSheet>
      )}
    </View>
  );
}

function confirmWithAlert(request: HistoryConfirmRequest): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      request.title,
      request.message,
      [
        { text: request.cancelLabel, style: 'cancel', onPress: () => resolve(false) },
        { text: request.confirmLabel, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

/** Full listening history backed by GET /api/me/history. */
export default function ListeningHistoryScreen({
  onOpenAlbum,
  onOpenArtist,
}: ListeningHistoryScreenProps) {
  const { user } = useAuth();
  if (user === null) throw new Error('ListeningHistoryScreen requires an authenticated user');
  const queryClient = useQueryClient();
  const scope = musicCacheScope(getCurrentApiBase(), user.id);
  const bottomInset = useBottomInset({ hasTabBar: false });
  const locale = getActiveLocale();
  const tv = useTvEnvironment();

  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState<HistoryNotice | null>(null);
  const [clearMenuOpen, setClearMenuOpen] = useState(false);
  const [clearBusy, setClearBusy] = useState(false);

  useEffect(() => {
    const normalized = normalizeHistorySearch(search);
    if (normalized === query) return undefined;
    const timer = setTimeout(() => setQuery(normalized), HISTORY_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search, query]);

  const history = useHistoryPages(scope, query);

  const actions = useMemo(
    () =>
      createHistoryActions({
        queryClient,
        scope,
        accountId: user.id,
        playTracks: playTrackRow,
        confirm: confirmWithAlert,
        notify: setNotice,
      }),
    [queryClient, scope, user.id],
  );

  const sections = useMemo(
    () => groupHistoryByDay(flattenHistoryPages(history.data?.pages ?? []), new Date(), locale),
    [history.data, locale],
  );

  const status: HistoryListStatus =
    history.data !== undefined ? 'success' : history.isError ? 'error' : 'pending';

  const onLoadMore = useCallback(() => {
    void history.fetchNextPage();
  }, [history]);

  const onSelectClearRange = useCallback(
    (range: HistoryClearRange) => {
      setClearMenuOpen(false);
      setClearBusy(true);
      setNotice(null);
      void actions.clearRange(range).finally(() => setClearBusy(false));
    },
    [actions],
  );

  return (
    <TvFocusScope scope="listening-history">
      <ListeningHistoryScreenView
        sections={sections}
        locale={locale}
        search={search}
        query={query}
        status={status}
        refreshing={history.isRefetching && !history.isFetchingNextPage}
        hasNextPage={history.hasNextPage}
        fetchingNextPage={history.isFetchingNextPage}
        nextPageFailed={history.isFetchNextPageError}
        notice={notice}
        clearMenuOpen={clearMenuOpen}
        clearBusy={clearBusy}
        bottomInset={bottomInset}
        onChangeSearch={setSearch}
        onRetry={() => void history.refetch()}
        onRefresh={() => void history.refetch()}
        onLoadMore={onLoadMore}
        onPlay={(group, index) => {
          setNotice(null);
          void actions.play(group, index);
        }}
        onActions={(entry) =>
          showTrackActions(historyEntryTrack(entry), (message) =>
            setNotice({ kind: 'error', message }),
          )
        }
        onRemove={(entry) => {
          setNotice(null);
          void actions.removeEntry(entry);
        }}
        onOpenClearMenu={() => setClearMenuOpen(true)}
        onCloseClearMenu={() => setClearMenuOpen(false)}
        onSelectClearRange={onSelectClearRange}
        onDismissNotice={() => setNotice(null)}
        onOpenAlbum={onOpenAlbum}
        onOpenArtist={onOpenArtist}
        isTv={tv.isTv}
      />
    </TvFocusScope>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: layout.pagePadding,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  searchBar: {
    flex: 1,
    minHeight: metrics.minimumTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingLeft: spacing.md,
    paddingRight: spacing.xxs,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.surfaceElevated,
  },
  searchInput: {
    ...typography.body,
    flex: 1,
    minHeight: metrics.minimumTouchTarget,
    paddingVertical: spacing.xs,
    color: colors.textPrimary,
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: layout.pagePadding,
    paddingBottom: spacing.sm,
  },
  noticeBody: {
    flex: 1,
  },
  state: {
    flex: 1,
    paddingHorizontal: layout.pagePadding,
    paddingTop: spacing.md,
  },
  list: {
    flex: 1,
  },
  listContent: {
    flexGrow: 1,
  },
  dayHeader: {
    paddingHorizontal: layout.pagePadding,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xs,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: spacing.xs,
  },
  rowTrack: {
    flex: 1,
    minWidth: 0,
  },
  footer: {
    paddingHorizontal: layout.pagePadding,
    paddingVertical: spacing.lg,
    alignItems: 'stretch',
  },
});
