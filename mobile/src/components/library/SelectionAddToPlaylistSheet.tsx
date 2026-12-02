import React, { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PlaylistSummary, Track } from '../../api/types';
import {
  invalidatePlaylistCaches,
  mutationKeys,
  musicQueries,
  musicRepository,
} from '../../data';
import { strings } from '../../localization';
import { duplicateAddStrings } from '../../localization/duplicateAddStrings';
import { libraryStrings } from '../../screens/libraryStrings';
import { spacing } from '../../theme';
import { TrackActionsPlaylistPicker } from '../TrackActionsPlaylistPicker';
import { AppText, BottomSheet } from '../ui';
import { refreshAutoBrowse } from './autoBrowse';
import { DuplicateAddConfirm } from './DuplicateAddConfirm';
import { checkAddDuplicates, multiTrackPrompt, type DuplicateAddPrompt } from './duplicateAddModel';
import { SheetActionRow } from './SheetActionRow';

interface AddVariables {
  playlist: Pick<PlaylistSummary, 'id' | 'name'>;
  tracks: Track[];
  allowDuplicates: boolean;
}

function failureDetail(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export interface SelectionAddToPlaylistSheetProps {
  scope: string;
  /** The selected tracks in list order; captured when the sheet opened. */
  tracks: Track[];
  /** The playlist being edited; it is not offered as a target. */
  currentPlaylistId: number | null;
  onClose: () => void;
  /** All tracks went into one playlist; the screen leaves selection mode. */
  onAdded: (added: number, playlistName: string) => void;
}

/**
 * "Zu Playlist hinzufügen" for the selection: the add-to-playlist picker in its
 * multi-track variant. One POST /tracks/bulk per pick, after the same duplicate
 * warning as every other multi-track add ("N von M schon vorhanden"). Failures
 * stay in the sheet and nothing is added. Mount only while open.
 */
export function SelectionAddToPlaylistSheet({
  scope,
  tracks,
  currentPlaylistId,
  onClose,
  onAdded,
}: SelectionAddToPlaylistSheetProps) {
  if (tracks.length === 0) throw new Error('SelectionAddToPlaylistSheet opened without tracks');
  const copy = libraryStrings.selection;
  const queryClient = useQueryClient();
  const [checkingId, setCheckingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<{
    playlist: Pick<PlaylistSummary, 'id' | 'name'>;
    prompt: DuplicateAddPrompt<Track>;
  } | null>(null);

  const playlists = useQuery(musicQueries.playlists(scope));
  const targets = (playlists.data ?? []).filter(
    (playlist) => playlist.can_edit_tracks && playlist.id !== currentPlaylistId,
  );

  const add = useMutation({
    mutationKey: mutationKeys.playlist(scope, 'selection-add-bulk'),
    mutationFn: ({ playlist, tracks: batch, allowDuplicates }: AddVariables) =>
      allowDuplicates
        ? musicRepository.addTracksBulk(playlist.id, batch, { allowDuplicates: true })
        : musicRepository.addTracksBulk(playlist.id, batch),
    onSuccess: async ({ added }, { playlist }) => {
      void refreshAutoBrowse();
      await invalidatePlaylistCaches(queryClient, scope, playlist.id);
      onAdded(added, playlist.name);
    },
    onError: (cause) => {
      setDuplicate(null);
      setError(copy.addFailed(failureDetail(cause)));
    },
  });

  const busy = add.isPending || checkingId !== null;

  const pick = (playlist: PlaylistSummary) => {
    if (busy) return;
    setError(null);
    setCheckingId(playlist.id);
    checkAddDuplicates(musicRepository, playlist.id, tracks)
      .then((check) => {
        const prompt = multiTrackPrompt(tracks, playlist.name, check);
        if (prompt === null) {
          add.mutate({ playlist, tracks, allowDuplicates: false });
          return;
        }
        setDuplicate({ playlist, prompt });
      })
      .catch((cause: unknown) =>
        setError(`${duplicateAddStrings.checkFailed} (${failureDetail(cause)})`))
      .finally(() => setCheckingId(null));
  };

  const close = () => {
    if (busy) return;
    onClose();
  };

  return (
    <BottomSheet
      visible
      onClose={close}
      onBack={duplicate !== null ? () => {
        if (!add.isPending) setDuplicate(null);
      } : close}
      closeLabel={libraryStrings.common.dismiss}
      title={copy.pickTitle}
      testID="playlist-selection-add-sheet"
      contentStyle={styles.sheet}
    >
      {duplicate !== null ? (
        <DuplicateAddConfirm
          testID="playlist-selection-duplicate"
          prompt={duplicate.prompt}
          busy={add.isPending}
          onCancel={() => setDuplicate(null)}
          onAddNew={() => {
            const { prompt, playlist } = duplicate;
            if (prompt.kind !== 'multi') throw new Error('Selection add expects a multi-track warning');
            if (prompt.newTracks.length === 0) {
              throw new Error('"Nur neue hinzufügen" pressed with no new tracks');
            }
            add.mutate({ playlist, tracks: prompt.newTracks, allowDuplicates: false });
          }}
          onAddAll={() => add.mutate({ playlist: duplicate.playlist, tracks, allowDuplicates: true })}
        />
      ) : (
        <View style={styles.body}>
          <AppText testID="playlist-selection-add-summary" variant="callout" color="secondary">
            {copy.pickSummary(tracks.length)}
          </AppText>
          {error === null ? null : (
            <AppText
              testID="playlist-selection-add-error"
              accessibilityRole="alert"
              accessibilityLiveRegion="assertive"
              variant="callout"
              color="danger"
            >
              {error}
            </AppText>
          )}
          <TrackActionsPlaylistPicker
            hasData={playlists.data !== undefined}
            empty={targets.length === 0}
            isPending={playlists.isPending}
            isFetching={playlists.isFetching}
            isStale={playlists.isStale}
            fetchStatus={playlists.fetchStatus}
            error={playlists.error}
            actionsDisabled={busy}
            onRetry={() => void playlists.refetch()}
          >
            <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
              {targets.map((playlist) => (
                <SheetActionRow
                  key={playlist.id}
                  testID={`playlist-selection-add-${playlist.id}`}
                  icon="playlist-music-outline"
                  label={playlist.name}
                  description={
                    checkingId === playlist.id
                      ? copy.checking
                      : add.isPending && add.variables.playlist.id === playlist.id
                        ? copy.adding
                        : strings.common.trackCount(playlist.track_count)
                  }
                  disabled={busy}
                  onPress={() => pick(playlist)}
                />
              ))}
            </ScrollView>
          </TrackActionsPlaylistPicker>
        </View>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: spacing.lg },
  body: { gap: spacing.sm, paddingBottom: spacing.md },
  list: { maxHeight: 360 },
});
