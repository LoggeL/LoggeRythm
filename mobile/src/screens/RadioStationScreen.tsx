import React from 'react';
import { useIsFocused } from '@react-navigation/native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext';
import { CatalogHeroArtwork, CatalogTrackRow } from '../components/catalog/CatalogCards';
import { CatalogCollectionPage } from '../components/catalog/CatalogCollectionPage';
import { CatalogDetailHero } from '../components/catalog/CatalogDetailHero';
import { CatalogContentStatus, CatalogPageGate, CatalogRuntimeError } from '../components/catalog/CatalogStates';
import { catalogQueryFlags } from '../components/catalog/catalogQueryState';
import { useOnAirStation } from '../components/radio/useOnAirStation';
import { showTrackActions } from '../components/trackActions';
import { AppText, EmptyState, RetryButton } from '../components/ui';
import { getCurrentApiBase } from '../config';
import { musicCacheScope, musicRepository, queryKeys } from '../data';
import { fetchRadioStation } from '../data/radioStation';
import { useBottomInset } from '../hooks/useBottomInset';
import { strings } from '../localization';
import type { RadioStationParams } from '../navigationLinks';
import { togglePlay } from '../player/controller';
import { TvFocusScope, useTvEnvironment, useTvFocusReturn } from '../tv';
import { assertTrackCatalogRouteCallbacks, trackContextKey, type TrackCatalogRouteCallbacks } from './catalogModel';
import { catalogStrings } from './catalogStrings';
import { stationContextId } from './radioModel';
import { useCatalogPlayback } from './useCatalogPlayback';

type RadioStationScreenProps = TrackCatalogRouteCallbacks & { station: RadioStationParams };

function stationTitle(station: RadioStationParams, name?: string) {
  switch (station.kind) {
    case 'mood': return strings.radio.moods[station.stationId].title;
    case 'tag': return strings.radio.genreRadio(station.stationId);
    case 'liked': return strings.navigation.likedSongs;
    default: return name ?? strings.radio.title;
  }
}

export default function RadioStationScreen(props: RadioStationScreenProps) {
  assertTrackCatalogRouteCallbacks(props, 'RadioStationScreen');
  const { station } = props;
  const { user } = useAuth();
  if (user === null) throw new Error('Radio stations require an authenticated user');
  const scope = musicCacheScope(getCurrentApiBase(), user.id);
  const id = stationContextId(station);
  const client = useQueryClient();
  const preview = useQuery({
    queryKey: [...queryKeys.radio.root(), 'station', scope, id],
    queryFn: ({ signal }) => fetchRadioStation(station, musicRepository, client, scope, signal),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const onAir = useOnAirStation();
  const { play, playRow, runtimeError, setRuntimeError } = useCatalogPlayback();
  const tv = useTvEnvironment();
  const isFocused = useIsFocused();
  const bottomInset = useBottomInset();
  useTvFocusReturn({ scope: 'radio-station', active: isFocused, enabled: tv.isTv });
  const refetch = () => { void preview.refetch(); };
  const title = stationTitle(station, preview.data?.name);
  if (!preview.data) {
    return (
      <CatalogPageGate
        id="radio-station"
        hasData={false}
        {...catalogQueryFlags(preview)}
        loadingLabel={strings.home.sectionLoading(title)}
        onRetry={refetch}
      />
    );
  }

  const { tracks, cover, artist } = preview.data;
  const active = onAir?.id === id;
  const playing = active && onAir.playing;
  const refreshing = preview.isFetching && !preview.isPending;
  const label = station.kind === 'song' ? strings.queue.trackRadioContext(title)
    : station.kind === 'mood' || station.kind === 'tag' ? title : strings.radio.genreRadio(title);
  const context = { type: 'radio' as const, id, label };
  const eyebrow = station.kind === 'song' ? strings.radio.songRadio
    : station.kind === 'playlist' ? strings.radio.playlistRadio : strings.radio.title;
  return (
    <TvFocusScope scope="radio-station">
      <CatalogCollectionPage
        id="radio-station"
        tracks={tracks}
        tv={tv}
        bottomInset={bottomInset}
        tvPlayFocus={tv.isTv && isFocused && (active || tracks.length > 0)}
        refreshing={refreshing}
        refreshAccessibilityLabel={strings.home.sectionRefreshing}
        onRefresh={refetch}
        hero={
          <CatalogDetailHero
            artwork={<CatalogHeroArtwork uri={cover || tracks[0]?.cover || ''} />}
            eyebrow={eyebrow}
            title={title}
            titleTestID="radio-station-title"
            play={{
              testID: 'radio-station-play',
              accessibilityLabel: active
                ? (playing ? strings.common.pause : strings.common.play)
                : strings.radio.playStation,
              playing,
              disabled: !active && tracks.length === 0,
              onPress: () => active ? togglePlay() : play(tracks, 0, context),
            }}
          >
            {artist ? <AppText variant="callout" color="secondary">{artist}</AppText> : null}
            {tracks.length > 0 ? (
              <AppText variant="caption" color="muted">
                {strings.common.trackCount(tracks.length)} · {strings.radio.stationHint}
              </AppText>
            ) : null}
          </CatalogDetailHero>
        }
        status={
          <>
            <CatalogRuntimeError id="radio-station" message={runtimeError} />
            <CatalogContentStatus
              id="radio-station"
              hasData
              {...catalogQueryFlags(preview)}
              refreshIndicator={false}
              onRetry={refetch}
            />
          </>
        }
        empty={
          <EmptyState
            testID="radio-station-empty"
            icon="radio-tower"
            title={strings.radio.stationEmpty}
            action={
              <RetryButton
                testID="radio-station-empty-refresh"
                label={refreshing ? catalogStrings.common.refreshingNow : catalogStrings.common.refresh}
                busy={refreshing}
                onRetry={refetch}
              />
            }
          />
        }
        renderTrack={(track, index) => (
          <CatalogTrackRow
            track={track}
            index={index}
            testID={`radio-station-track-${trackContextKey(track, index)}`}
            occurrence={{ queueContext: { type: 'radio', id }, originalContextOrder: index }}
            onPress={() => (active ? playRow : play)(tracks, index, context)}
            onLongPress={() => showTrackActions(track, setRuntimeError)}
            onOpenAlbum={props.onOpenAlbum}
            onOpenArtist={props.onOpenArtist}
          />
        )}
      />
    </TvFocusScope>
  );
}
