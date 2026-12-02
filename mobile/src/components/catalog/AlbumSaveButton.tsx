import React from 'react';
import { AccessibilityInfo } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AlbumDetail } from '../../api/types';
import {
  createSavedAlbumToggleMutationOptions,
  musicQueries,
  savedAlbumInputFromDetail,
  type SavedAlbumInput,
} from '../../data';
import { catalogStrings } from '../../screens/catalogStrings';
import { colors } from '../../theme';
import { IconButton } from '../ui';

export interface AlbumSaveButtonProps {
  scope: string;
  albumId: string;
  /** The loaded album detail; saving stays disabled until it (and its title) is there. */
  detail: AlbumDetail | undefined;
  /** Receives the failure message of a toggle, or null once a toggle succeeds. */
  onResult: (message: string | null) => void;
}

export function albumSaveFailureMessage(nextSaved: boolean): string {
  return nextSaved ? catalogStrings.album.saveFailed : catalogStrings.album.unsaveFailed;
}

/**
 * Hero toggle "Album speichern" / "Aus Bibliothek entfernen". The saved state
 * comes from the account-scoped `/contains` query; a failed state lookup turns
 * the button into a visible retry instead of guessing "not saved".
 */
export function AlbumSaveButton({ scope, albumId, detail, onResult }: AlbumSaveButtonProps) {
  // The library entry stores a metadata snapshot, so saving needs the loaded detail.
  const album =
    detail !== undefined && detail.title.trim().length > 0
      ? savedAlbumInputFromDetail(detail)
      : null;
  const state = useQuery(musicQueries.savedAlbumsContains(scope, [albumId]));
  if (state.data === undefined && state.error !== null) {
    return (
      <IconButton
        testID="album-save"
        icon="alert-circle-outline"
        variant="tonal"
        color={colors.danger}
        accessibilityLabel={catalogStrings.album.saveStateFailed}
        accessibilityHint={catalogStrings.common.retry}
        busy={state.isFetching}
        onPress={() => void state.refetch()}
      />
    );
  }
  const saved = state.data?.[albumId] === true;
  if (album === null || state.data === undefined) {
    return (
      <IconButton
        testID="album-save"
        icon={saved ? 'heart' : 'heart-outline'}
        variant="tonal"
        selected={saved}
        disabled
        busy={state.data === undefined && state.isFetching}
        accessibilityLabel={saved ? catalogStrings.album.unsave : catalogStrings.album.save}
        onPress={() => undefined}
      />
    );
  }
  return <AlbumSaveToggle scope={scope} album={album} saved={saved} onResult={onResult} />;
}

function AlbumSaveToggle({
  scope,
  album,
  saved,
  onResult,
}: {
  scope: string;
  album: SavedAlbumInput;
  saved: boolean;
  onResult: (message: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const mutation = useMutation(
    createSavedAlbumToggleMutationOptions({
      queryClient,
      scope,
      album,
      onMutationSuccess: (nextSaved) => {
        onResult(null);
        AccessibilityInfo.announceForAccessibility(
          nextSaved ? catalogStrings.album.saved : catalogStrings.album.unsaved,
        );
      },
      onMutationError: (_error, nextSaved) => onResult(albumSaveFailureMessage(nextSaved)),
    }),
  );
  return (
    <IconButton
      testID="album-save"
      icon={saved ? 'heart' : 'heart-outline'}
      variant="tonal"
      selected={saved}
      haptic="tap"
      disabled={mutation.isPending}
      accessibilityLabel={saved ? catalogStrings.album.unsave : catalogStrings.album.save}
      onPress={() => {
        onResult(null);
        mutation.mutate(!saved);
      }}
    />
  );
}
