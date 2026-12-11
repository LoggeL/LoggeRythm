import React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Track } from '../../api/types';
import { musicQueries } from '../../data';
import { strings } from '../../localization';
import StandardTrackRow, { type StandardTrackRowProps } from '../track/StandardTrackRow';
import { SectionHeader } from '../ui';
import { SearchErrorNotice, SearchLoadingStatus } from './SearchRemoteStates';
import { searchTrackRadioOccurrence } from './SearchResults';

type Props = Pick<StandardTrackRowProps, 'onOpenAlbum' | 'onOpenArtist'> & {
  trackId: string;
  onPlay: (track: Track) => void;
  onActions: (track: Track) => void;
};

/** Search ranking cannot distinguish two editions of the same recording. */
export function SharedTrackResult({ trackId, onPlay, onActions, onOpenAlbum, onOpenArtist }: Props) {
  const query = useQuery(musicQueries.track(trackId));
  if (query.isError || query.fetchStatus === 'paused') {
    return (
      <SearchErrorNotice
        testID="search-shared-track-error"
        message={strings.search.sharedTrackFailed}
        actionLabel={strings.common.retry}
        onAction={() => void query.refetch()}
        actionBusy={query.isFetching}
      />
    );
  }
  if (query.isPending) {
    return <SearchLoadingStatus testID="search-shared-track-loading" label={strings.common.loading} />;
  }
  const track = query.data;
  if (track.id !== trackId) {
    throw new Error(`Shared track ${trackId} resolved to a different recording (${track.id})`);
  }
  return (
    <>
      <SectionHeader title={strings.search.sharedTrack} />
      <StandardTrackRow
        testID="search-shared-track"
        track={track}
        highlighted
        showAlbumLabel
        occurrence={searchTrackRadioOccurrence(track.id)}
        onPlay={() => onPlay(track)}
        onActions={() => onActions(track)}
        onOpenAlbum={onOpenAlbum}
        onOpenArtist={onOpenArtist}
      />
    </>
  );
}
