import React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AlbumDetail } from '../../api/types';
import { libraryPinRef, musicQueries } from '../../data';
import { LibraryPinButton } from '../library/LibraryPins';
import { useLibraryPinToggle } from '../library/useLibraryPins';

export interface AlbumPinButtonProps {
  scope: string;
  albumId: string;
  detail: AlbumDetail | undefined;
  /** Receives the failure message of a toggle, or null once a toggle succeeds. */
  onResult: (message: string | null) => void;
}

/**
 * „Anheften“ next to the save toggle. Only a saved album is in the library,
 * so the pin appears once the album is saved; the save toggle already shows
 * a failed saved-state lookup as its own retry.
 */
export function AlbumPinButton({ scope, albumId, detail, onResult }: AlbumPinButtonProps) {
  const saved = useQuery(musicQueries.savedAlbumsContains(scope, [albumId])).data?.[albumId] === true;
  const pin = useLibraryPinToggle({
    scope,
    target: saved && detail !== undefined
      ? {
          ref: libraryPinRef('album', albumId),
          snapshot: {
            title: detail.title,
            subtitle: detail.artist,
            cover: detail.cover.length > 0 ? detail.cover : null,
            item_count: Math.max(detail.nb_tracks, detail.tracks.length),
          },
        }
      : null,
    onResult,
  });
  if (!saved) return null;
  return (
    <LibraryPinButton
      testID="album-pin"
      state={pin}
      title={detail?.title ?? albumId}
    />
  );
}
