import React, { useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PlaylistSummary, Track } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentApiBase } from '../../config';
import {
  createPlaylistWithTracks,
  invalidatePlaylistCaches,
  musicCacheScope,
  musicQueries,
  musicRepository,
  refreshLibraryAutoBrowse,
} from '../../data';
import { strings } from '../../localization';
import { duplicateAddStrings } from '../../localization/duplicateAddStrings';
import { queueSaveStrings } from '../../localization/queueSaveStrings';
import { refreshBrowseTree } from '../../player/browseTree';
import { reportPlayerNotice } from '../../player/notices';
import { playlistCreateRequest } from '../../screens/libraryModel';
import { playlistNameValidation } from '../../screens/playlistFeedback';
import { colors, spacing } from '../../theme';
import { ActionButton, AppText, BottomSheet } from '../ui';
import { DuplicateAddConfirm } from '../library/DuplicateAddConfirm';
import {
  checkAddDuplicates,
  multiTrackPrompt,
  type DuplicateAddPrompt,
} from '../library/duplicateAddModel';
import { PlaylistFormSheet } from '../library/PlaylistFormSheet';
import { SheetActionRow } from '../library/SheetActionRow';
import { skippedCount } from './queueSaveModel';

type Step = 'menu' | 'form' | 'pick' | 'duplicate' | 'done';

interface AddVariables {
  playlist: Pick<PlaylistSummary, 'id' | 'name'>;
  tracks: Track[];
  allowDuplicates: boolean;
}

function autoRefreshNotice(): void {
  reportPlayerNotice(
    'bookkeeping',
    'auto-library-refresh',
    strings.player.autoLibraryFailed,
    strings.player.autoLibraryRefreshFailedMessage,
  );
}

function failureDetail(message: string, cause: unknown): string {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return `${message} (${detail})`;
}

function queueSaveScope(user: { id: number } | null, tracks: readonly Track[]): string {
  if (tracks.length === 0) throw new Error('QueueSaveSheets opened without tracks to save');
  if (user === null) throw new Error('Saving the queue as a playlist requires a signed-in account');
  return musicCacheScope(getCurrentApiBase(), user.id);
}

export interface QueueSaveSheetsProps {
  /** The current + upcoming tracks captured when the user opened the flow. */
  tracks: Track[];
  onClose: () => void;
}

/**
 * "Als Playlist speichern" from the queue tools: a new playlist (name editable
 * in the shared playlist form) or "Zu Playlist hinzufügen …" with the same
 * duplicate warning as every other multi-track add. Mount it only while open;
 * the parent remounts it for each new snapshot of the queue.
 */
export function QueueSaveSheets({ tracks, onClose }: QueueSaveSheetsProps) {
  const { user } = useAuth();
  const scope = queueSaveScope(user, tracks);
  const queryClient = useQueryClient();
  const copy = queueSaveStrings;

  const [step, setStep] = useState<Step>('menu');
  const [name, setName] = useState(() => copy.defaultName(new Date()));
  const [description, setDescription] = useState(copy.defaultDescription);
  const [formError, setFormError] = useState<string | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [checkingId, setCheckingId] = useState<number | null>(null);
  const [duplicate, setDuplicate] = useState<{
    playlist: Pick<PlaylistSummary, 'id' | 'name'>;
    prompt: DuplicateAddPrompt<Track>;
  } | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const finish = (added: number, playlistName: string) => {
    const message = copy.saved(added, playlistName, skippedCount(tracks.length, added));
    setResult(message);
    setStep('done');
    AccessibilityInfo.announceForAccessibility(message);
  };
  const refreshAfterSave = (playlistId: number) =>
    Promise.all([
      invalidatePlaylistCaches(queryClient, scope, playlistId),
      refreshLibraryAutoBrowse(refreshBrowseTree, autoRefreshNotice),
    ]);

  const create = useMutation({
    mutationKey: ['music', 'mutation', scope, 'playlist', 'queue-save-new'],
    mutationFn: (request: ReturnType<typeof playlistCreateRequest>) =>
      createPlaylistWithTracks(musicRepository, request, tracks),
    onSuccess: async ({ playlist, added }) => {
      await refreshAfterSave(playlist.id);
      finish(added, playlist.name);
    },
    onError: (cause) => setFormError(failureDetail(copy.createFailed, cause)),
  });

  const add = useMutation({
    mutationKey: ['music', 'mutation', scope, 'playlist', 'queue-save-existing'],
    mutationFn: ({ playlist, tracks: batch, allowDuplicates }: AddVariables) =>
      allowDuplicates
        ? musicRepository.addTracksBulk(playlist.id, batch, { allowDuplicates: true })
        : musicRepository.addTracksBulk(playlist.id, batch),
    onSuccess: async ({ added }, { playlist }) => {
      await refreshAfterSave(playlist.id);
      finish(added, playlist.name);
    },
    onError: (cause) => {
      setStep('pick');
      setRuntimeError(failureDetail(copy.addFailed, cause));
    },
  });

  const playlistsQuery = useQuery({
    ...musicQueries.playlists(scope),
    enabled: step === 'pick',
  });
  const editable = playlistsQuery.data?.filter((playlist) => playlist.can_edit_tracks);

  const busy = create.isPending || add.isPending || checkingId !== null;

  const pickPlaylist = (playlist: PlaylistSummary) => {
    if (busy) return;
    setRuntimeError(null);
    setCheckingId(playlist.id);
    checkAddDuplicates(musicRepository, playlist.id, tracks)
      .then((check) => {
        const prompt = multiTrackPrompt(tracks, playlist.name, check);
        if (prompt === null) {
          add.mutate({ playlist, tracks, allowDuplicates: false });
          return;
        }
        setDuplicate({ playlist, prompt });
        setStep('duplicate');
      })
      .catch((cause: unknown) => setRuntimeError(failureDetail(duplicateAddStrings.checkFailed, cause)))
      .finally(() => setCheckingId(null));
  };

  const closeSheet = () => {
    if (busy) return;
    onClose();
  };

  const submitForm = () => {
    const invalid = playlistNameValidation(name);
    setFormError(invalid);
    if (invalid !== null) return;
    create.mutate(playlistCreateRequest(name, description));
  };

  const back = () => {
    if (busy) return;
    if (step === 'pick') {
      setRuntimeError(null);
      setStep('menu');
    } else if (step === 'duplicate') {
      setDuplicate(null);
      setStep('pick');
    } else {
      onClose();
    }
  };

  return (
    <>
      <BottomSheet
        visible={step !== 'form'}
        onClose={closeSheet}
        onBack={back}
        closeLabel={copy.close}
        title={step === 'pick' || step === 'duplicate' ? copy.pickTitle : copy.sheetTitle}
        testID="queue-save-sheet"
        contentStyle={styles.sheet}
      >
        {step === 'menu' ? (
          <View style={styles.body}>
            <AppText variant="callout" color="secondary" testID="queue-save-summary">
              {copy.summary(tracks.length)}
            </AppText>
            <SheetActionRow
              testID="queue-save-new"
              icon="playlist-plus"
              label={copy.newPlaylist}
              description={copy.newPlaylistHint}
              onPress={() => {
                setFormError(null);
                setStep('form');
              }}
            />
            <SheetActionRow
              testID="queue-save-existing"
              icon="playlist-music-outline"
              label={copy.addToExisting}
              description={copy.addToExistingHint}
              onPress={() => {
                setRuntimeError(null);
                setStep('pick');
              }}
            />
          </View>
        ) : null}

        {step === 'pick' ? (
          <View style={styles.body}>
            {runtimeError !== null ? (
              <AppText
                testID="queue-save-error"
                accessibilityRole="alert"
                accessibilityLiveRegion="assertive"
                variant="callout"
                color="danger"
              >
                {runtimeError}
              </AppText>
            ) : null}
            {playlistsQuery.error !== null && editable === undefined ? (
              <View style={styles.body}>
                <AppText accessibilityRole="alert" variant="callout" color="danger">
                  {failureDetail(copy.playlistsFailed, playlistsQuery.error)}
                </AppText>
                <ActionButton
                  testID="queue-save-playlists-retry"
                  variant="secondary"
                  label={copy.retry}
                  busy={playlistsQuery.fetchStatus === 'fetching'}
                  onPress={() => void playlistsQuery.refetch()}
                />
              </View>
            ) : editable === undefined ? (
              <View style={styles.loading} accessibilityLabel={copy.loadingPlaylists}>
                <ActivityIndicator color={colors.textSecondary} />
                <AppText variant="callout" color="secondary">{copy.loadingPlaylists}</AppText>
              </View>
            ) : editable.length === 0 ? (
              <AppText variant="callout" color="secondary" testID="queue-save-no-playlists">
                {copy.noEditablePlaylists}
              </AppText>
            ) : (
              <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
                {editable.map((playlist) => (
                  <SheetActionRow
                    key={playlist.id}
                    testID={`queue-save-playlist-${playlist.id}`}
                    icon="playlist-music-outline"
                    label={playlist.name}
                    description={
                      checkingId === playlist.id || (add.isPending && add.variables.playlist.id === playlist.id)
                        ? copy.saving
                        : strings.common.trackCount(playlist.track_count)
                    }
                    disabled={busy}
                    onPress={() => pickPlaylist(playlist)}
                  />
                ))}
              </ScrollView>
            )}
            <ActionButton
              testID="queue-save-back"
              variant="ghost"
              label={copy.back}
              disabled={busy}
              onPress={back}
            />
          </View>
        ) : null}

        {step === 'duplicate' && duplicate !== null ? (
          <DuplicateAddConfirm
            testID="queue-save-duplicate"
            prompt={duplicate.prompt}
            busy={add.isPending}
            onCancel={back}
            onAddNew={() => {
              const { prompt, playlist } = duplicate;
              if (prompt.kind !== 'multi') throw new Error('Queue save expects a multi-track warning');
              if (prompt.newTracks.length === 0) {
                throw new Error('"Nur neue hinzufügen" pressed with no new tracks');
              }
              add.mutate({ playlist, tracks: prompt.newTracks, allowDuplicates: false });
            }}
            onAddAll={() =>
              add.mutate({ playlist: duplicate.playlist, tracks, allowDuplicates: true })
            }
          />
        ) : null}

        {step === 'done' && result !== null ? (
          <View style={styles.body}>
            <AppText
              testID="queue-save-result"
              accessibilityLiveRegion="polite"
              variant="body"
            >
              {result}
            </AppText>
            <ActionButton
              testID="queue-save-done"
              variant="primary"
              label={copy.done}
              fullWidth
              onPress={onClose}
            />
          </View>
        ) : null}
      </BottomSheet>

      <PlaylistFormSheet
        visible={step === 'form'}
        testIDPrefix="queue-save-form"
        title={copy.formTitle}
        name={name}
        description={description}
        error={formError}
        busy={create.isPending}
        submitLabel={copy.formSubmit}
        busyLabel={copy.formBusy}
        submitIcon="playlist-plus"
        onNameChange={setName}
        onDescriptionChange={setDescription}
        onClose={() => {
          if (create.isPending) return;
          setFormError(null);
          setStep('menu');
        }}
        onSubmit={submitForm}
      />
    </>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: spacing.lg },
  body: { gap: spacing.sm, paddingBottom: spacing.md },
  loading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.md },
  list: { maxHeight: 360 },
});
