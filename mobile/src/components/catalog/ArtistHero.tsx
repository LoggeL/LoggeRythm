import React from 'react';
import { StyleSheet } from 'react-native';
import type { ArtistDetail } from '../../api/types';
import { strings } from '../../localization';
import { catalogStrings } from '../../screens/catalogStrings';
import type { TvEnvironment } from '../../tv';
import { ActionButton, AppText, IconButton } from '../ui';
import { CatalogHeroArtwork } from './CatalogCards';
import { CatalogDetailHero } from './CatalogDetailHero';
import { CatalogQueryBoundary } from './CatalogStates';
import { catalogQueryFlags, type CatalogQueryFlags } from './catalogQueryState';

export interface ArtistHeroProps {
  artist: ArtistDetail;
  /** The follow-state query: its flags plus whether a response exists. */
  followState: CatalogQueryFlags & { data: unknown; refetch: () => unknown };
  following: boolean;
  followUpdating: boolean;
  onToggleFollow: () => void;
  onPlay: () => void;
  onShuffle?: () => void;
  onShare?: () => void;
  /** The pin toggle; shown only for a followed artist (one in the library). */
  pinAction?: React.ReactNode;
  /**
   * TV metrics for the narrow hero column of the 16:9 split. TV is for playing:
   * it shows Play, Shuffle and Follow, but no pin and no share.
   */
  tv?: TvEnvironment;
  /** Give PlayButton the initial D-pad focus (pass only on TV). */
  preferredPlayFocus?: boolean;
}

/**
 * The Artist page hero: round portrait, name, fan count, and one action row
 * with Follow (left) and Shuffle + PlayButton (right). Follow is the light
 * primary pill until the artist is followed, then a quiet "Following" toggle;
 * while its state loads a pill-shaped skeleton keeps the row from jumping.
 */
export function ArtistHero({
  artist,
  followState,
  following,
  followUpdating,
  onToggleFollow,
  onPlay,
  onShuffle,
  onShare,
  pinAction = null,
  tv,
  preferredPlayFocus = false,
}: ArtistHeroProps) {
  const isTv = tv?.isTv === true;
  return (
    <CatalogDetailHero
      centered
      tv={tv}
      artwork={<CatalogHeroArtwork uri={artist.picture} round />}
      eyebrow={catalogStrings.artist.typeLabel}
      eyebrowTestID="artist-type-label"
      title={artist.name}
      titleTestID="artist-title"
      shuffle={
        onShuffle === undefined
          ? undefined
          : {
              testID: 'artist-shuffle',
              accessibilityLabel: strings.common.shuffleAll,
              disabled: artist.top.length === 0,
              onPress: onShuffle,
            }
      }
      play={{
        testID: 'artist-play-all',
        accessibilityLabel: catalogStrings.common.play,
        disabled: artist.top.length === 0,
        hasTVPreferredFocus: preferredPlayFocus || undefined,
        onPress: onPlay,
      }}
      actions={
        <>
          <CatalogQueryBoundary
            id="artist-follow-state"
            hasData={followState.data !== undefined}
            empty={false}
            {...catalogQueryFlags(followState)}
            loadingLabel={catalogStrings.artist.followLoading}
            emptyLabel={catalogStrings.artist.followStateFailed}
            errorLabel={catalogStrings.artist.followStateFailed}
            retryLabel={catalogStrings.common.retry}
            onRetry={() => void followState.refetch()}
            skeleton="pill"
            padded={false}
            refreshIndicator={false}
            // The TV column is too narrow to share a line: a flexed boundary
            // would shrink the pill until its label is gone.
            style={isTv ? styles.tvFollow : styles.follow}
          >
            <ActionButton
              testID="artist-follow-toggle"
              label={
                followUpdating
                  ? catalogStrings.artist.followUpdating
                  : following
                    ? catalogStrings.artist.following
                    : catalogStrings.artist.follow
              }
              accessibilityLabel={
                following
                  ? catalogStrings.artist.unfollowArtist(artist.name)
                  : catalogStrings.artist.followArtist(artist.name)
              }
              disabled={followUpdating}
              busy={followUpdating}
              variant={following ? 'secondary' : 'primary'}
              icon={following ? 'check' : 'plus'}
              onPress={onToggleFollow}
              style={isTv ? undefined : styles.followButton}
            />
          </CatalogQueryBoundary>
          {isTv ? null : pinAction}
          {!isTv && onShare !== undefined ? (
            <IconButton
              testID="artist-share"
              icon="share-variant"
              variant="tonal"
              accessibilityLabel={catalogStrings.common.share}
              onPress={onShare}
            />
          ) : null}
        </>
      }
    >
      {artist.fans > 0 ? (
        <AppText testID="artist-fans" variant="callout" color="secondary" align="center">
          {catalogStrings.artist.fans(artist.fans)}
        </AppText>
      ) : null}
    </CatalogDetailHero>
  );
}

const styles = StyleSheet.create({
  follow: { flex: 1, minWidth: 0 },
  followButton: { alignSelf: 'flex-start' },
  tvFollow: { width: '100%', alignItems: 'center' },
});
