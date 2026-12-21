import React, { useState } from 'react';
import { AccessibilityInfo, ScrollView, StyleSheet, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/error';
import { playlistEntryId, type Playlist, type PlaylistDuplicatesResponse } from '../../api/types';
import { musicQueries, musicRepository, queryKeys } from '../../data';
import { wave2Strings } from '../../localization/wave2Strings';
import { libraryStrings } from '../../screens/libraryStrings';
import { colors, radii, spacing } from '../../theme';
import {
  ActionButton,
  AppText,
  BottomSheet,
  EmptyState,
  ErrorState,
  IconButton,
  Skeleton,
} from '../ui';
import { type Failure, failure } from '../ui/failure';
import { InlineNotice } from './InlineNotice';

export interface PlaylistDuplicatesViewProps {
  playlist: Pick<Playlist, 'id' | 'revision' | 'tracks'>;
  data: PlaylistDuplicatesResponse | undefined;
  isPending: boolean;
  isError: boolean;
  deduplicating: boolean;
  dedupeError: Failure | null;
  removedCount: number | null;
  onRetry: () => void;
  onDeduplicate: (preview: PlaylistDuplicatesResponse) => void;
  onClose: () => void;
}

export function PlaylistDuplicatesView({
  playlist,
  data,
  isPending,
  isError,
  deduplicating,
  dedupeError,
  removedCount,
  onRetry,
  onDeduplicate,
  onClose,
}: PlaylistDuplicatesViewProps) {
  const groups = data?.groups ?? [];
  const totalDuplicates = data?.total_duplicates ?? 0;
  const stale = data !== undefined
    && (playlist.id !== data.playlist_id || playlist.revision !== data.revision);
  const entries = new Map(playlist.tracks.map((track, i) => [
    playlistEntryId(track), { track, position: i + 1 },
  ]));
  const edition = (id: number, keep: boolean) => {
    const entry = entries.get(id);
    if (!entry) throw new Error(`Playlist ${playlist.id} duplicate preview references missing entry ${id}`);
    const label = keep ? wave2Strings.playlistTools.duplicateKeep : wave2Strings.playlistTools.duplicateRemove;
    return (
      <AppText
        key={id}
        testID={`playlist-dup-${keep ? 'keep' : 'remove'}-${id}`}
        variant="caption"
        color={keep ? 'success' : 'secondary'}
      >
        {[`${label} · #${entry.position}`, entry.track.album, entry.track.title].filter(Boolean).join(' · ')}
      </AppText>
    );
  };

  return (
    <View testID="playlist-duplicates-content" style={styles.container}>
      <View style={styles.header}>
        <AppText variant="section" style={styles.title}>
          {wave2Strings.playlistTools.duplicatesTitle}
        </AppText>
        <IconButton
          testID="playlist-duplicates-close"
          icon="close"
          size="sm"
          accessibilityLabel={libraryStrings.common.dismiss}
          onPress={onClose}
        />
      </View>

      {removedCount !== null ? (
        <AppText testID="playlist-duplicates-done" variant="callout" color="success">
          {wave2Strings.playlistTools.deduplicated(removedCount)}
        </AppText>
      ) : null}

      {dedupeError !== null ? (
        <InlineNotice
          testID="playlist-duplicates-dedupe-error"
          tone="danger"
          live="assertive"
          message={dedupeError.message}
          detail={dedupeError.detail}
        />
      ) : null}

      {isPending ? (
        <View testID="playlist-duplicates-loading" style={styles.skeletons}>
          <Skeleton width="70%" height={20} />
          <Skeleton width="100%" height={52} />
          <Skeleton width="100%" height={52} />
        </View>
      ) : isError || stale || data === undefined ? (
        <ErrorState
          testID="playlist-duplicates-error"
          retryTestID="playlist-duplicates-retry"
          message={stale ? wave2Strings.playlistTools.duplicatesChanged : wave2Strings.playlistTools.duplicatesFailed}
          onRetry={onRetry}
        />
      ) : totalDuplicates === 0 || groups.length === 0 ? (
        <EmptyState
          testID="playlist-duplicates-empty"
          icon="check-circle-outline"
          title={wave2Strings.playlistTools.duplicatesEmpty}
        />
      ) : (
        <>
          <AppText testID="playlist-duplicates-summary" variant="callout" color="secondary">
            {wave2Strings.playlistTools.duplicatesFound(totalDuplicates)}
          </AppText>
          <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
            {groups.map((group) => (
              <View
                key={group.keep_entry_id}
                testID={`playlist-dup-group-${group.keep_entry_id}`}
                style={styles.groupRow}
              >
                <View style={styles.groupCopy}>
                  <AppText variant="bodyStrong" numberOfLines={1}>
                    {group.title}
                  </AppText>
                  <AppText variant="caption" color="secondary" numberOfLines={1}>
                    {group.artist}
                  </AppText>
                  {edition(group.keep_entry_id, true)}
                  {group.duplicate_entry_ids.map((id) => edition(id, false))}
                </View>
              </View>
            ))}
          </ScrollView>
          <ActionButton
            testID="playlist-duplicates-confirm"
            icon="broom"
            variant="primary"
            label={
              deduplicating
                ? wave2Strings.playlistTools.deduplicating
                : wave2Strings.playlistTools.deduplicateAction(totalDuplicates)
            }
            busy={deduplicating}
            disabled={deduplicating}
            fullWidth
            onPress={() => onDeduplicate(data)}
          />
        </>
      )}
    </View>
  );
}

export interface PlaylistDuplicatesSheetProps {
  playlist: Playlist;
  scope: string;
  onClose: () => void;
}

/** Preview & one-tap deduplication sheet backed by GET /duplicates + POST /deduplicate. */
export function PlaylistDuplicatesSheet({
  playlist,
  scope,
  onClose,
}: PlaylistDuplicatesSheetProps) {
  const playlistId = playlist.id;
  const queryClient = useQueryClient();
  const [removedCount, setRemovedCount] = useState<number | null>(null);
  const [dedupeError, setDedupeError] = useState<Failure | null>(null);

  const query = useQuery(musicQueries.playlistDuplicates(scope, playlistId));
  const reload = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.playlists.detail(scope, playlistId) }),
    queryClient.invalidateQueries({ queryKey: queryKeys.playlists.duplicates(scope, playlistId) }),
  ]);

  const mutation = useMutation({
    mutationFn: async (preview: PlaylistDuplicatesResponse) => {
      if (!musicRepository.deduplicatePlaylist) {
        throw new Error('Playlist deduplicate endpoint unavailable');
      }
      return musicRepository.deduplicatePlaylist(playlistId, preview);
    },
    onMutate: () => {
      setDedupeError(null);
      setRemovedCount(null);
    },
    onSuccess: async (result) => {
      setRemovedCount(result.removed_count);
      await Promise.all([
        reload(),
        queryClient.invalidateQueries({ queryKey: queryKeys.playlists.owned(scope) }),
      ]);
      AccessibilityInfo.announceForAccessibility(
        wave2Strings.playlistTools.deduplicated(result.removed_count),
      );
    },
    onError: async (cause: unknown) => {
      if (cause instanceof ApiError && cause.status === 409) {
        setDedupeError({ message: wave2Strings.playlistTools.duplicatesChanged });
        await reload();
        return;
      }
      setDedupeError(failure(wave2Strings.playlistTools.duplicatesFailed, cause));
    },
  });

  return (
    <BottomSheet
      visible
      onClose={onClose}
      closeLabel={libraryStrings.common.dismiss}
      testID="playlist-duplicates-sheet"
    >
      <PlaylistDuplicatesView
        playlist={playlist}
        data={query.data}
        isPending={query.isPending || query.isFetching}
        isError={query.isError}
        deduplicating={mutation.isPending}
        dedupeError={dedupeError}
        removedCount={removedCount}
        onRetry={() => void reload()}
        onDeduplicate={(preview) => mutation.mutate(preview)}
        onClose={onClose}
      />
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.sm, paddingBottom: spacing.md },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { flex: 1 },
  skeletons: { gap: spacing.sm },
  list: { maxHeight: 280 },
  listContent: { gap: spacing.xs },
  groupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
  },
  groupCopy: { flex: 1, minWidth: 0, gap: 2 },
});
