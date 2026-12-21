import React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AlbumDetail } from '../../api/types';
import { libraryPinRef, musicQueries } from '../../data';
import { catalogStrings } from '../../screens/catalogStrings';
import { useLibraryPinToggle } from '../library/useLibraryPins';
import { CatalogMoreActions } from './CatalogMoreActions';

export interface AlbumMoreActionsProps {
  scope: string;
  albumId: string;
  /** Known before the detail has loaded, from the route or a cached list. */
  title: string;
  detail: AlbumDetail | undefined;
  onShare: () => void;
  /** Receives the failure message of a pin toggle, or null once a toggle succeeds. */
  onResult: (message: string | null) => void;
}

/**
 * ⋯ of the album page. Only a saved album is in the library and can be
 * pinned; until then the row says so. A failed saved-state lookup has its
 * retry in the save button next to it.
 */
export function AlbumMoreActions({
  scope,
  albumId,
  title,
  detail,
  onShare,
  onResult,
}: AlbumMoreActionsProps) {
  const saved = useQuery(musicQueries.savedAlbumsContains(scope, [albumId])).data?.[albumId];
  const pin = useLibraryPinToggle({
    scope,
    target: saved === true && detail !== undefined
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
  return (
    <CatalogMoreActions
      id="album"
      title={title}
      disabled={title.length === 0}
      pin={pin}
      pinBlockedHint={saved === false ? catalogStrings.album.saveToPin : null}
      onShare={onShare}
    />
  );
}
