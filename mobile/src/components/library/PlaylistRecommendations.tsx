import React, { useState } from 'react';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Track } from '../../api/types';
import {
  invalidatePlaylistCaches,
  musicQueries,
  musicRepository,
  optimisticallyAddPlaylistTrack,
  restorePlaylistCache,
} from '../../data';
import { playTrackRow } from '../../player/controller';
import type { LibraryAlbumRouteParams, LibraryArtistRouteParams } from '../../screens/libraryModel';
import { libraryStrings } from '../../screens/libraryStrings';
import { playlistFailureMessage } from '../../screens/playlistFeedback';
import { spacing } from '../../theme';
import StandardTrackRow from '../track/StandardTrackRow';
import { AppText, IconButton, SectionHeader, TrackRowSkeleton } from '../ui';
import { duplicateAddStrings } from '../../localization/duplicateAddStrings';
import { refreshAutoBrowse } from './autoBrowse';
import { DuplicateAddConfirmSheet } from './DuplicateAddConfirm';
import { checkAddDuplicates, singleTrackPrompt, type DuplicateAddPrompt } from './duplicateAddModel';
import { InlineNotice } from './InlineNotice';
import { formatQuickAddSearchError } from './PlaylistQuickAddSheet';
import {
  newRecommendationSeed,
  recommendationsQueueContext,
  visibleRecommendations,
} from './playlistRecommendationsModel';
import { type Failure, failure } from '../ui/failure';

export interface PlaylistRecommendationsProps {
  playlistId: number;
  /** Shown in the "Schon in <Playlist>" warning. */
  playlistName: string;
  scope: string;
  /** Deezer ids currently in the playlist (including optimistic adds). */
  playlistTrackIds: ReadonlySet<string>;
  onOpenActions: (track: Track) => void;
  onOpenAlbum: (params: LibraryAlbumRouteParams) => void;
  onOpenArtist: (params: LibraryArtistRouteParams) => void;
}

/**
 * "Passende Titel" below an editable playlist: Deezer songs that fit it, each
 * with a one-tap add. A song leaves the list once it is in the playlist;
 * "Neu laden" draws a new batch.
 */
export function PlaylistRecommendations({
  playlistId,
  playlistName,
  scope,
  playlistTrackIds,
  onOpenActions,
  onOpenAlbum,
  onOpenArtist,
}: PlaylistRecommendationsProps) {
  const queryClient = useQueryClient();
  const [seed, setSeed] = useState(() => newRecommendationSeed());
  const [addingId, setAddingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<Failure | null>(null);
  const [duplicate, setDuplicate] = useState<{ track: Track; prompt: DuplicateAddPrompt } | null>(
    null,
  );
  const query = useQuery(musicQueries.playlistRecommendations(scope, playlistId, seed));
  const copy = libraryStrings.playlist;
  const tracks = visibleRecommendations(query.data ?? [], playlistTrackIds);

  const refresh = () => {
    setActionError(null);
    setSeed(newRecommendationSeed());
  };

  // "+" first asks the server whether the playlist already has this recording
  // (e.g. the Single of an Album track it contains) and warns before adding.
  const checkThenAdd = async (track: Track) => {
    if (addingId !== null) return;
    setAddingId(track.id);
    setActionError(null);
    let prompt: DuplicateAddPrompt | null;
    try {
      const check = await checkAddDuplicates(musicRepository, playlistId, [track]);
      prompt = singleTrackPrompt(track, [{ playlistName, check }]);
    } catch (cause) {
      console.error('[LoggeRythm] Duplicate check before adding a recommended song failed:', cause);
      setActionError(failure(duplicateAddStrings.checkFailed, cause));
      setAddingId(null);
      return;
    }
    if (prompt !== null) {
      setDuplicate({ track, prompt });
      return;
    }
    await add(track, false);
  };

  const add = async (track: Track, allowDuplicates: boolean) => {
    setAddingId(track.id);
    setActionError(null);
    // The optimistic entry puts the id into `playlistTrackIds`: the row leaves at once.
    const snapshot = await optimisticallyAddPlaylistTrack(queryClient, scope, playlistId, track);
    try {
      await (allowDuplicates
        ? musicRepository.addToPlaylist(playlistId, track, { allowDuplicates: true })
        : musicRepository.addToPlaylist(playlistId, track));
      AccessibilityInfo.announceForAccessibility(copy.quickAddAdded(track.title));
      void refreshAutoBrowse();
      await invalidatePlaylistCaches(queryClient, scope, playlistId);
    } catch (cause) {
      console.error('[LoggeRythm] Adding a recommended song to the playlist failed:', cause);
      restorePlaylistCache(queryClient, scope, playlistId, snapshot);
      setActionError(failure(copy.quickAddFailed, cause));
    } finally {
      setAddingId(null);
    }
  };

  const play = (index: number) => {
    setActionError(null);
    playTrackRow(tracks, index, {
      context: recommendationsQueueContext(playlistId, copy.recommendationsTitle),
    }).catch((cause: unknown) =>
      setActionError(failure(playlistFailureMessage('playback', cause), cause)));
  };

  const loading = query.isPending || (query.isFetching && query.data === undefined);

  return (
    <View testID="playlist-recommendations" style={styles.section}>
      <SectionHeader
        title={copy.recommendationsTitle}
        subtitle={copy.recommendationsSubtitle}
        onShowAll={loading ? undefined : refresh}
        showAllLabel={copy.recommendationsRefresh}
        showAllAccessibilityLabel={`${copy.recommendationsRefresh}: ${copy.recommendationsTitle}`}
        showAllTestID="playlist-recommendations-refresh"
      />
      {actionError !== null ? (
        <InlineNotice
          testID="playlist-recommendations-action-error"
          tone="danger"
          live="assertive"
          message={actionError.message}
          detail={actionError.detail}
          style={styles.notice}
        />
      ) : null}
      {query.isError ? (
        <InlineNotice
          testID="playlist-recommendations-error"
          tone="danger"
          live="polite"
          message={formatQuickAddSearchError(query.error)}
          retry={{
            testID: 'playlist-recommendations-retry',
            busy: query.isFetching,
            onRetry: () => void query.refetch(),
          }}
          style={styles.notice}
        />
      ) : loading ? (
        <TrackRowSkeleton
          testID="playlist-recommendations-loading"
          count={3}
          accessibilityLabel={copy.recommendationsTitle}
        />
      ) : tracks.length === 0 ? (
        <AppText
          testID="playlist-recommendations-empty"
          variant="caption"
          color="secondary"
          style={styles.empty}
        >
          {copy.recommendationsEmpty}
        </AppText>
      ) : (
        tracks.map((track, index) => (
          <StandardTrackRow
            key={track.id}
            track={track}
            testID={`playlist-recommendation-${track.id}`}
            occurrence={{
              queueContext: { type: 'discover', id: `playlist-recommendations:${playlistId}` },
              originalContextOrder: index,
            }}
            onPlay={() => play(index)}
            onActions={() => onOpenActions(track)}
            onOpenAlbum={onOpenAlbum}
            onOpenArtist={onOpenArtist}
            trailingControls={
              <IconButton
                testID={`playlist-recommendation-add-${track.id}`}
                icon="plus"
                variant="tonal"
                accessibilityLabel={copy.recommendationsAdd(track.title)}
                busy={addingId === track.id}
                disabled={addingId !== null}
                onPress={() => void checkThenAdd(track)}
              />
            }
          />
        ))
      )}
      <DuplicateAddConfirmSheet
        prompt={duplicate?.prompt ?? null}
        onAddAll={() => {
          if (duplicate === null) return;
          const { track } = duplicate;
          setDuplicate(null);
          void add(track, true);
        }}
        onAddNew={() => {
          throw new Error('A single-track duplicate warning has no "only new" choice');
        }}
        onCancel={() => {
          setDuplicate(null);
          setAddingId(null);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  section: { paddingTop: spacing.lg, gap: spacing.xs },
  notice: { marginHorizontal: spacing.md },
  empty: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
});
