import React, { useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import type { Track } from '../../api/types';
import { trackArtistLabel } from '../../api/trackArtists';
import { libraryStrings } from '../../screens/libraryStrings';
import { colors, metrics, radii, spacing, typography } from '../../theme';
import { ActionButton, BottomSheet, FilterChip } from '../ui';

export type PlaylistSortKey = 'custom' | 'title' | 'artist' | 'duration';

export const PLAYLIST_SORT_OPTIONS: readonly PlaylistSortKey[] = ['custom', 'title', 'artist', 'duration'];

export interface IndexedPlaylistTrack {
  readonly track: Track;
  /** Original canonical index in the playlist's server track list. */
  readonly sourceIndex: number;
}

/**
 * Filter and sort a playlist's track list while retaining every row's exact
 * canonical source index so playback occurrences and edits stay aligned.
 */
export function filterAndSortPlaylistTracks(
  tracks: readonly Track[],
  query: string,
  sort: PlaylistSortKey,
): IndexedPlaylistTrack[] {
  const indexed: IndexedPlaylistTrack[] = tracks.map((track, sourceIndex) => ({
    track,
    sourceIndex,
  }));
  const needle = query.trim().toLocaleLowerCase('en-US');
  const filtered = needle.length === 0
    ? indexed
    : indexed.filter(({ track }) => {
        const haystack = `${track.title} ${trackArtistLabel(track)} ${track.album}`.toLocaleLowerCase('en-US');
        return haystack.includes(needle);
      });
  if (sort === 'custom') return filtered;
  return [...filtered].sort((left, right) => {
    switch (sort) {
      case 'title':
        return left.track.title.localeCompare(right.track.title);
      case 'artist':
        return trackArtistLabel(left.track).localeCompare(trackArtistLabel(right.track));
      case 'duration':
        return left.track.duration_sec - right.track.duration_sec;
    }
  });
}

export interface PlaylistFilterSortBarProps {
  query: string;
  onChangeQuery: (value: string) => void;
  sort: PlaylistSortKey;
  onChangeSort: (sort: PlaylistSortKey) => void;
  canQuickAdd: boolean;
  onOpenQuickAdd?: () => void;
}

export function playlistSortLabel(key: PlaylistSortKey): string {
  switch (key) {
    case 'custom':
      return libraryStrings.playlist.sortCustom;
    case 'title':
      return libraryStrings.playlist.sortTitle;
    case 'artist':
      return libraryStrings.playlist.sortArtist;
    case 'duration':
      return libraryStrings.playlist.sortDuration;
  }
}

export interface PlaylistFilterSortBarViewProps extends PlaylistFilterSortBarProps {
  sortSheetOpen: boolean;
  onOpenSortSheet: () => void;
  onCloseSortSheet: () => void;
}

/**
 * Filter field plus one chip naming the active sort; the sort choices live in
 * a sheet (the same pattern Search uses), so the playlist chrome keeps a single
 * control for a rarely used option.
 */
export function PlaylistFilterSortBarView({
  query,
  onChangeQuery,
  sort,
  onChangeSort,
  canQuickAdd,
  onOpenQuickAdd,
  sortSheetOpen,
  onOpenSortSheet,
  onCloseSortSheet,
}: PlaylistFilterSortBarViewProps) {
  return (
    <View testID="playlist-filter-sort-bar" style={styles.container}>
      <View style={styles.inputRow}>
        <TextInput
          testID="playlist-filter-input"
          accessibilityLabel={libraryStrings.playlist.filterLabel}
          placeholder={libraryStrings.playlist.filterPlaceholder}
          placeholderTextColor={colors.textMuted}
          selectionColor={colors.accent}
          value={query}
          onChangeText={onChangeQuery}
          returnKeyType="search"
          clearButtonMode="while-editing"
          style={styles.input}
        />
        {canQuickAdd && onOpenQuickAdd !== undefined ? (
          <ActionButton
            testID="playlist-quick-add"
            variant="secondary"
            icon="plus"
            label={libraryStrings.playlist.quickAdd}
            onPress={onOpenQuickAdd}
          />
        ) : null}
      </View>
      <View style={styles.sortRow}>
        <FilterChip
          testID="playlist-sort-open"
          icon="sort"
          label={playlistSortLabel(sort)}
          selected={sort !== 'custom'}
          accessibilityLabel={`${libraryStrings.playlist.sortLabel}: ${playlistSortLabel(sort)}`}
          onPress={onOpenSortSheet}
        />
      </View>
      <BottomSheet
        testID="playlist-sort-sheet"
        visible={sortSheetOpen}
        title={libraryStrings.playlist.sortLabel}
        closeLabel={libraryStrings.playlist.sortSheetClose}
        onClose={onCloseSortSheet}
      >
        <View accessibilityRole="radiogroup" style={styles.sortOptions}>
          {PLAYLIST_SORT_OPTIONS.map((option) => (
            <FilterChip
              key={option}
              testID={`playlist-sort-${option}`}
              accessibilityRole="radio"
              label={playlistSortLabel(option)}
              selected={sort === option}
              onPress={() => {
                onChangeSort(option);
                onCloseSortSheet();
              }}
            />
          ))}
        </View>
      </BottomSheet>
    </View>
  );
}

/** Stateful wrapper owning the sort sheet's visibility. */
export function PlaylistFilterSortBar(props: PlaylistFilterSortBarProps) {
  const [sortSheetOpen, setSortSheetOpen] = useState(false);
  return (
    <PlaylistFilterSortBarView
      {...props}
      sortSheetOpen={sortSheetOpen}
      onOpenSortSheet={() => setSortSheetOpen(true)}
      onCloseSortSheet={() => setSortSheetOpen(false)}
    />
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.xs },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  input: {
    ...typography.body,
    flex: 1,
    minWidth: 0,
    minHeight: metrics.minimumTouchTarget,
    color: colors.textPrimary,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  sortRow: { flexDirection: 'row' },
  // The sheet's content inset is spacing.xs (for full-width rows); chips line
  // up with the sheet title, which sits at spacing.lg.
  sortOptions: {
    alignItems: 'flex-start',
    gap: spacing.xs,
    paddingHorizontal: spacing.lg - spacing.xs,
  },
});
