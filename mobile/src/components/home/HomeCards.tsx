import React from 'react';
import { StyleSheet, View, type TextStyle } from 'react-native';
import type { HomeShelf, Track } from '../../api/types';
import { strings } from '../../localization';
import type { AlbumRouteParams, ArtistRouteParams } from '../../screens/catalogModel';
import { colors, layout, radii, spacing } from '../../theme';
import AppIcon from '../AppIcon';
import type { TrackOccurrenceTarget } from '../track/StandardTrackRow';
import TrackShelfCard from '../track/TrackShelfCard';
import { AppText, Artwork, PressableScale, type TvFocusProps } from '../ui';

const CARD_SIZE = layout.artwork.card;
const PLAY_DISC = spacing.xxxl;

interface TrackCardProps {
  track: Track;
  testID: string;
  occurrence: TrackOccurrenceTarget;
  onPress: () => void;
  onLongPress?: () => void;
  onOpenAlbum: (params: AlbumRouteParams) => void;
  onOpenArtist: (params: ArtistRouteParams) => void;
}

export function HomeTrackCard({
  track,
  testID,
  occurrence,
  onPress,
  onLongPress,
  onOpenAlbum,
  onOpenArtist,
}: TrackCardProps) {
  return (
    <TrackShelfCard
      track={track}
      testID={testID}
      occurrence={occurrence}
      onPlay={onPress}
      onActions={onLongPress}
      onOpenAlbum={onOpenAlbum}
      onOpenArtist={onOpenArtist}
    />
  );
}

interface ShelfCardProps extends TvFocusProps {
  shelf: HomeShelf;
  testID: string;
  /** play starts the shelf directly (button); open navigates to its detail (link). */
  action?: 'play' | 'open';
  onPress: () => void;
  titleStyle?: TextStyle;
  subtitleStyle?: TextStyle;
  /** Lines of the subtitle before it truncates (2 on TV). */
  subtitleLines?: number;
}

/**
 * A mix / collection card. Only directly playable shelves carry the play
 * disc on the cover, so "tap plays" and "tap opens" look different.
 */
export function HomeShelfCard({
  shelf,
  testID,
  action = 'play',
  onPress,
  titleStyle,
  subtitleStyle,
  subtitleLines = 1,
  focusable,
  hasTVPreferredFocus,
  onFocus,
  onBlur,
  focused,
  focusedStyle,
}: ShelfCardProps) {
  const weekly = shelf.key === 'weekly';
  const title = weekly ? strings.player.autoWeekly : shelf.title;
  const subtitle = weekly ? strings.home.weeklySubtitle : shelf.subtitle;
  const cover = shelf.cover || shelf.tracks.find((track) => track.cover)?.cover;
  return (
    <PressableScale
      testID={testID}
      accessibilityRole={action === 'open' ? 'link' : 'button'}
      accessibilityLabel={
        action === 'open'
          ? strings.home.openShelf(title, shelf.tracks.length)
          : strings.home.playShelf(title, shelf.tracks.length)
      }
      focusable={focusable}
      hasTVPreferredFocus={hasTVPreferredFocus}
      onFocus={onFocus}
      onBlur={onBlur}
      focused={focused}
      focusedStyle={focusedStyle}
      onPress={onPress}
      style={styles.card}
    >
      <View>
        <Artwork uri={cover} size={CARD_SIZE} icon="playlist-music" />
        {action === 'play' ? (
          <View testID={`${testID}-play`} accessible={false} style={styles.playDisc}>
            <AppIcon name="play" color={colors.textPrimary} size={22} />
          </View>
        ) : null}
      </View>
      <View style={styles.copy}>
        <AppText variant="bodyStrong" numberOfLines={2} style={titleStyle}>{title}</AppText>
        <AppText
          variant="callout"
          color="secondary"
          numberOfLines={weekly ? Math.max(2, subtitleLines) : subtitleLines}
          style={subtitleStyle}
        >
          {subtitle || strings.common.trackCount(shelf.tracks.length)}
        </AppText>
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  card: { width: CARD_SIZE, gap: spacing.xs },
  copy: { minWidth: 0 },
  playDisc: {
    position: 'absolute',
    right: spacing.xs,
    bottom: spacing.xs,
    width: PLAY_DISC,
    height: PLAY_DISC,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.scrim,
  },
});
