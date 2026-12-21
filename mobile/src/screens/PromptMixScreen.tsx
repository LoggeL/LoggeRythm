import React, { useState } from 'react';
import {
  AccessibilityInfo,
  FlatList,
  Keyboard,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type ListRenderItemInfo,
} from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  PROMPT_MIX_MAX_LENGTH,
  PROMPT_MIX_MIN_LENGTH,
  promptMixMutationOptions,
  type PromptMixVariables,
} from '../api/promptMix';
import type { PromptMixResponse, Track } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import AppIcon from '../components/AppIcon';
import { InlineNotice } from '../components/library/InlineNotice';
import { PlaylistFormSheet } from '../components/library/PlaylistFormSheet';
import StandardTrackRow from '../components/track/StandardTrackRow';
import { showTrackActions } from '../components/trackActions';
import {
  ActionButton,
  AppText,
  ErrorState,
  FilterChip,
  TrackRowSkeleton,
} from '../components/ui';
import { getCurrentApiBase } from '../config';
import {
  createPlaylistWithTracks,
  invalidatePlaylistCaches,
  musicCacheScope,
  musicRepository,
  refreshLibraryAutoBrowse,
} from '../data';
import { useBottomInset } from '../hooks/useBottomInset';
import { strings } from '../localization';
import { promptMixStrings } from '../localization/promptMixStrings';
import { refreshBrowseTree } from '../player/browseTree';
import { reportPlayerNotice } from '../player/notices';
import type { QueueContext } from '../player/queueContract';
import { colors, layout, radii, spacing, typography } from '../theme';
import { useTvEnvironment } from '../tv';
import type { AlbumRouteParams, ArtistRouteParams } from './catalogModel';
import type { LibraryPlaylistRouteParams } from './libraryModel';
import {
  promptInputState,
  promptMixDisplay,
  promptMixSaveError,
  promptMixSaveVariables,
  savePromptMixAsPlaylist,
  type PromptMixFailure,
  type PromptMixSaveVariables,
  type PromptMixStatus,
} from './promptMixModel';
import { useCatalogPlayback } from './useCatalogPlayback';
import type { Failure } from '../components/ui/failure';

export interface PromptMixScreenProps {
  onOpenAlbum: (params: AlbumRouteParams) => void;
  onOpenArtist: (params: ArtistRouteParams) => void;
  onOpenPlaylist: (params: LibraryPlaylistRouteParams) => void;
}

export type { PromptMixStatus };

export interface PromptMixScreenViewProps {
  input: string;
  status: PromptMixStatus;
  /**
   * The mix on screen: always set for `'result'`, never for `'idle'`. A running or failed reroll
   * keeps the previous mix here; it is shown again (with the error) once the reroll failed.
   */
  result: PromptMixResponse | null;
  /** Set exactly when `status === 'error'`. */
  failure: PromptMixFailure | null;
  /** The pending request is a reroll (keeps the reroll button busy). */
  rerolling: boolean;
  notFoundExpanded: boolean;
  /** Last failed playback or track action. */
  runtimeError: string | null;
  saving: boolean;
  bottomInset: number;
  /** Android TV is driven by remote: the examples replace typing, and nothing is saved from here. */
  isTv?: boolean;
  onChangeInput: (value: string) => void;
  onSubmit: () => void;
  onExample: (example: string) => void;
  onRetry: () => void;
  onToggleNotFound: () => void;
  onPlay: () => void;
  onShuffle: () => void;
  onReroll: () => void;
  onSave: () => void;
  onPlayRow: (index: number) => void;
  onTrackActions: (track: Track) => void;
  onOpenAlbum: (params: AlbumRouteParams) => void;
  onOpenArtist: (params: ArtistRouteParams) => void;
}

const EMPTY_TRACKS: readonly Track[] = [];

function trackKey(track: Track, index: number): string {
  return `${track.id}:${index}`;
}

function PromptExamples({
  busy,
  isTv,
  onExample,
}: Pick<PromptMixScreenViewProps, 'onExample'> & { busy: boolean; isTv: boolean }) {
  const copy = promptMixStrings;
  return (
    <>
      <AppText variant="caption" color="secondary">{copy.examplesLabel}</AppText>
      <View style={styles.chips}>
        {copy.examples.map((example, index) => (
          <FilterChip
            key={example}
            testID={`prompt-mix-example-${index}`}
            label={example}
            accessibilityLabel={copy.exampleAccessibility(example)}
            // A disabled chip would drop D-pad focus while the mix loads: on TV it only ignores presses.
            disabled={busy && !isTv}
            hasTVPreferredFocus={isTv && index === 0 ? true : undefined}
            onPress={() => {
              if (!busy) onExample(example);
            }}
          />
        ))}
      </View>
    </>
  );
}

function PromptComposer({
  input,
  busy,
  isTv,
  onChangeInput,
  onSubmit,
  onExample,
}: Pick<PromptMixScreenViewProps, 'input' | 'onChangeInput' | 'onSubmit' | 'onExample'> & {
  busy: boolean;
  isTv: boolean;
}) {
  const copy = promptMixStrings;
  const state = promptInputState(input);
  if (isTv) {
    return (
      <View style={styles.composer}>
        <PromptExamples busy={busy} isTv onExample={onExample} />
      </View>
    );
  }
  return (
    <View style={styles.composer}>
      <View style={styles.inputBox}>
        <TextInput
          testID="prompt-mix-input"
          accessibilityLabel={copy.inputLabel}
          style={styles.input}
          value={input}
          onChangeText={onChangeInput}
          placeholder={copy.inputPlaceholder}
          placeholderTextColor={colors.textMuted}
          selectionColor={colors.accent}
          multiline
          maxLength={PROMPT_MIX_MAX_LENGTH}
          textAlignVertical="top"
          editable={!busy}
        />
        <View style={styles.inputFooter}>
          <AppText
            testID="prompt-mix-hint"
            variant="caption"
            color={state.tooShort ? 'warning' : 'muted'}
            style={styles.inputHint}
          >
            {state.tooShort ? copy.tooShort(PROMPT_MIX_MIN_LENGTH) : ''}
          </AppText>
          <AppText
            testID="prompt-mix-counter"
            variant="caption"
            color="muted"
            accessibilityLabel={copy.counterAccessibility(input.length, PROMPT_MIX_MAX_LENGTH)}
          >
            {copy.counter(input.length, PROMPT_MIX_MAX_LENGTH)}
          </AppText>
        </View>
      </View>
      <PromptExamples busy={busy} isTv={false} onExample={onExample} />
      <ActionButton
        testID="prompt-mix-create"
        variant="primary"
        icon="creation"
        label={busy ? copy.creating : copy.create}
        busy={busy}
        disabled={busy || !state.canSubmit}
        fullWidth
        onPress={onSubmit}
      />
    </View>
  );
}

function PromptMixResultHeader({
  result,
  rerolling,
  busy,
  notFoundExpanded,
  runtimeError,
  saving,
  isTv = false,
  onToggleNotFound,
  onPlay,
  onShuffle,
  onReroll,
  onSave,
}: Pick<
  PromptMixScreenViewProps,
  | 'rerolling'
  | 'notFoundExpanded'
  | 'runtimeError'
  | 'saving'
  | 'isTv'
  | 'onToggleNotFound'
  | 'onPlay'
  | 'onShuffle'
  | 'onReroll'
  | 'onSave'
> & { result: PromptMixResponse; busy: boolean }) {
  const copy = promptMixStrings;
  const unmatched = result.unmatched;
  const empty = result.tracks.length === 0;
  return (
    <View testID="prompt-mix-result" style={styles.result}>
      <AppText testID="prompt-mix-result-title" variant="section" accessibilityRole="header">
        {result.title}
      </AppText>
      <AppText testID="prompt-mix-matched" variant="callout" color="secondary">
        {copy.matched(result.matched, result.requested)}
        {' · '}
        {strings.common.trackCount(result.tracks.length)}
      </AppText>
      {!isTv && unmatched.length > 0 ? (
        <View style={styles.notFound}>
          <Pressable
            testID="prompt-mix-not-found-toggle"
            accessibilityRole="button"
            accessibilityState={{ expanded: notFoundExpanded }}
            onPress={onToggleNotFound}
            hitSlop={spacing.xs}
            style={styles.notFoundToggle}
          >
            <AppText variant="callout" color="secondary">
              {notFoundExpanded ? copy.notFoundHide : copy.notFoundToggle(unmatched.length)}
            </AppText>
            <AppIcon
              name={notFoundExpanded ? 'chevron-up' : 'chevron-down'}
              color={colors.textSecondary}
              size={18}
            />
          </Pressable>
          {notFoundExpanded ? (
            <View testID="prompt-mix-not-found-list" style={styles.notFoundList}>
              {unmatched.map((pair, index) => (
                <AppText
                  key={`${pair.artist}:${pair.title}:${index}`}
                  testID={`prompt-mix-not-found-${index}`}
                  variant="caption"
                  color="muted"
                >
                  {copy.notFoundEntry(pair.artist, pair.title)}
                </AppText>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
      <View style={styles.actions}>
        <ActionButton
          testID="prompt-mix-play"
          variant="accent"
          icon="play"
          label={copy.play}
          disabled={empty || busy}
          hasTVPreferredFocus={isTv && !empty ? true : undefined}
          onPress={onPlay}
        />
        <ActionButton
          testID="prompt-mix-shuffle"
          variant="secondary"
          icon="shuffle-variant"
          label={copy.shuffle}
          disabled={empty || busy}
          onPress={onShuffle}
        />
        <ActionButton
          testID="prompt-mix-reroll"
          variant="secondary"
          icon="dice-multiple"
          label={rerolling ? copy.rerolling : copy.reroll}
          busy={rerolling}
          disabled={busy}
          onPress={onReroll}
        />
        {isTv ? null : (
          <ActionButton
            testID="prompt-mix-save"
            variant="secondary"
            icon="playlist-plus"
            label={copy.saveAsPlaylist}
            busy={saving}
            disabled={empty || busy || saving}
            onPress={onSave}
          />
        )}
      </View>
      {runtimeError !== null ? (
        <InlineNotice
          testID="prompt-mix-runtime-error"
          tone="danger"
          live="assertive"
          message={runtimeError}
        />
      ) : null}
    </View>
  );
}

/** Pure presentation of „Mix beschreiben": composer, loading, result or inline error. */
export function PromptMixScreenView(props: PromptMixScreenViewProps) {
  const {
    input,
    status,
    result,
    failure,
    rerolling,
    bottomInset,
    isTv = false,
    onChangeInput,
    onSubmit,
    onExample,
    onRetry,
    onPlayRow,
    onTrackActions,
    onOpenAlbum,
    onOpenArtist,
  } = props;
  if ((status === 'result' && result === null) || (status === 'idle' && result !== null)) {
    throw new Error(`PromptMixScreenView: status ${status} does not match the result`);
  }
  if ((status === 'error') !== (failure !== null)) {
    throw new Error(`PromptMixScreenView: status ${status} does not match the failure`);
  }
  const busy = status === 'loading';
  // While a request runs the skeleton stands in for the mix; after a failed reroll the mix it
  // kept is still playable and savable below the error.
  const shown = busy ? null : result;

  const header = (
    <View style={styles.header}>
      <PromptComposer
        input={input}
        busy={busy}
        isTv={isTv}
        onChangeInput={onChangeInput}
        onSubmit={onSubmit}
        onExample={onExample}
      />
      {status === 'loading' ? (
        <View style={styles.loading}>
          <AppText variant="callout" color="secondary">
            {rerolling ? promptMixStrings.rerolling : promptMixStrings.loadingLabel}
          </AppText>
          <TrackRowSkeleton
            testID="prompt-mix-loading"
            accessibilityLabel={promptMixStrings.loadingLabel}
            count={8}
          />
        </View>
      ) : null}
      {status === 'error' && failure !== null ? (
        <ErrorState
          testID={`prompt-mix-error-${failure.kind}`}
          layout="inline"
          title={failure.title}
          message={failure.message}
          detail={failure.detail}
          onRetry={failure.retryable ? onRetry : undefined}
          retryLabel={failure.retryWithReroll ? promptMixStrings.reroll : promptMixStrings.retry}
          retryTestID="prompt-mix-retry"
        />
      ) : null}
      {shown !== null ? (
        <PromptMixResultHeader {...props} result={shown} busy={busy} />
      ) : null}
    </View>
  );

  const tracks = shown?.tracks ?? EMPTY_TRACKS;
  return (
    <View testID="prompt-mix-screen" style={styles.screen}>
      <FlatList
        testID="prompt-mix-list"
        data={tracks}
        keyExtractor={trackKey}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={header}
        contentContainerStyle={[styles.listContent, { paddingBottom: bottomInset }]}
        renderItem={({ item, index }: ListRenderItemInfo<Track>) => (
          <StandardTrackRow
            track={item}
            testID={`prompt-mix-track-${trackKey(item, index)}`}
            onPlay={() => onPlayRow(index)}
            onActions={() => onTrackActions(item)}
            onOpenAlbum={onOpenAlbum}
            onOpenArtist={onOpenArtist}
          />
        )}
      />
    </View>
  );
}

function autoRefreshNotice(): void {
  reportPlayerNotice(
    'bookkeeping',
    'auto-library-refresh',
    strings.player.autoLibraryFailed,
    strings.player.autoLibraryRefreshFailedMessage,
  );
}

export function promptMixQueueContext(result: PromptMixResponse): QueueContext {
  return { type: 'collection', id: `prompt-mix:${result.prompt.toLocaleLowerCase()}`, label: result.title };
}

/** „Mix beschreiben" backed by POST /api/me/prompt-mix. */
export default function PromptMixScreen({ onOpenAlbum, onOpenArtist, onOpenPlaylist }: PromptMixScreenProps) {
  const { user } = useAuth();
  if (user === null) throw new Error('PromptMixScreen requires an authenticated user');
  const scope = musicCacheScope(getCurrentApiBase(), user.id);
  const queryClient = useQueryClient();
  const bottomInset = useBottomInset();
  const tv = useTvEnvironment();
  const copy = promptMixStrings;

  const [input, setInput] = useState('');
  const [notFoundExpanded, setNotFoundExpanded] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [formError, setFormError] = useState<Failure | null>(null);
  const { runtimeError, setRuntimeError, play, playRow, shuffle } = useCatalogPlayback();

  // The last successful mix of the current prompt. A reroll keeps it until a new mix arrived, so a
  // failed reroll shows its error next to the mix instead of taking the mix away.
  const [kept, setKept] = useState<PromptMixResponse | null>(null);
  const mix = useMutation({
    ...promptMixMutationOptions(scope),
    onMutate: (variables: PromptMixVariables) => {
      setNotFoundExpanded(false);
      setRuntimeError(null);
      if (!variables.reroll) setKept(null);
    },
    onSuccess: (data: PromptMixResponse) => setKept(data),
  });

  const save = useMutation({
    mutationKey: ['music', 'mutation', scope, 'playlist', 'prompt-mix-save'],
    mutationFn: (variables: PromptMixSaveVariables) =>
      savePromptMixAsPlaylist(
        {
          createWithTracks: (request, tracks) =>
            createPlaylistWithTracks(musicRepository, request, tracks),
          refreshAfterSave: (playlistId) => {
            void refreshLibraryAutoBrowse(() => refreshBrowseTree('playlists'), autoRefreshNotice);
            return invalidatePlaylistCaches(queryClient, scope, playlistId);
          },
        },
        variables,
      ),
    onSuccess: ({ route, message }) => {
      AccessibilityInfo.announceForAccessibility(message);
      setFormOpen(false);
      onOpenPlaylist(route);
    },
    onError: (cause) => setFormError(promptMixSaveError(cause)),
  });

  const { status, result, failure } = promptMixDisplay(
    {
      pending: mix.isPending,
      data: mix.isSuccess ? mix.data : null,
      failed: mix.isError,
      error: mix.error,
    },
    kept,
  );

  const run = (variables: PromptMixVariables) => {
    Keyboard.dismiss();
    mix.mutate(variables);
  };

  const openSaveForm = () => {
    if (result === null) throw new Error('„Als Playlist speichern" pressed without a mix');
    setName(result.title);
    setDescription(copy.playlistDescription(result.prompt));
    setFormError(null);
    setFormOpen(true);
  };

  const submitForm = () => {
    if (result === null) throw new Error('Prompt mix save form submitted without a mix');
    const checked = promptMixSaveVariables(result, name, description);
    if ('error' in checked) {
      setFormError({ message: checked.error });
      return;
    }
    setFormError(null);
    save.mutate(checked.variables);
  };

  return (
    <>
      <PromptMixScreenView
        input={input}
        status={status}
        result={result}
        failure={failure}
        rerolling={mix.isPending && mix.variables?.reroll === true}
        notFoundExpanded={notFoundExpanded}
        runtimeError={runtimeError}
        saving={save.isPending}
        bottomInset={bottomInset}
        isTv={tv.isTv}
        onChangeInput={setInput}
        onSubmit={() => run({ prompt: input.trim(), reroll: false })}
        onExample={(example) => {
          setInput(example);
          run({ prompt: example, reroll: false });
        }}
        onRetry={() => {
          if (mix.variables === undefined) throw new Error('Prompt mix retry without a previous request');
          run({ prompt: mix.variables.prompt, reroll: failure?.retryWithReroll === true || mix.variables.reroll });
        }}
        onToggleNotFound={() => setNotFoundExpanded((open) => !open)}
        onPlay={() => {
          if (result !== null) play(result.tracks, 0, promptMixQueueContext(result));
        }}
        onShuffle={() => {
          if (result !== null) shuffle(result.tracks, promptMixQueueContext(result));
        }}
        onReroll={() => {
          if (result !== null) run({ prompt: result.prompt, reroll: true });
        }}
        onSave={openSaveForm}
        onPlayRow={(index) => {
          if (result !== null) playRow(result.tracks, index, promptMixQueueContext(result));
        }}
        onTrackActions={(track) => showTrackActions(track, setRuntimeError)}
        onOpenAlbum={onOpenAlbum}
        onOpenArtist={onOpenArtist}
      />
      <PlaylistFormSheet
        visible={formOpen}
        testIDPrefix="prompt-mix-form"
        title={copy.formTitle}
        name={name}
        description={description}
        error={formError?.message ?? null}
        errorDetail={formError?.detail}
        busy={save.isPending}
        submitLabel={copy.formSubmit}
        busyLabel={copy.formBusy}
        submitIcon="playlist-plus"
        onNameChange={setName}
        onDescriptionChange={setDescription}
        onClose={() => {
          if (save.isPending) return;
          setFormError(null);
          setFormOpen(false);
        }}
        onSubmit={submitForm}
      />
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  listContent: { paddingTop: spacing.md },
  header: { gap: layout.stackGap, paddingHorizontal: layout.pagePadding, paddingBottom: spacing.md },
  composer: { gap: spacing.sm },
  inputBox: {
    backgroundColor: colors.surface,
    borderRadius: radii.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs,
  },
  input: {
    ...typography.body,
    color: colors.textPrimary,
    minHeight: 88,
    padding: 0,
  },
  inputFooter: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  inputHint: { flex: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  loading: { gap: spacing.sm },
  result: { gap: spacing.sm },
  notFound: { gap: spacing.xxs },
  notFoundToggle: { flexDirection: 'row', alignItems: 'center', gap: spacing.xxs, minHeight: 32 },
  notFoundList: { gap: spacing.xxs, paddingLeft: spacing.xs },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
});
