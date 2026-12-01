import React from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import type { PlaylistBlendResult } from '../../api/types';
import { wave2Strings } from '../../localization/wave2Strings';
import { colors, layout, radii, spacing } from '../../theme';
import { AppText, BlendCover, type BlendCoverMember } from '../ui';
import { hexWithAlpha } from '../ui/BlendCover';
import type { BlendAnimations } from './blendAnimations';
import { REVEAL_CHIP_LIMIT } from './blendChoreography';
import { BlendMatchCounter } from './BlendMatchCounter';
import { ABSOLUTE_FILL } from './blendLayout';

/** The revealed cover, large. */
export const REVEAL_COVER = layout.artwork.hero;
const HALO = REVEAL_COVER * 1.8;
/** Soft radial light per member; fades to transparent well inside its square. */
const HALO_DISC = REVEAL_COVER * 1.5;

export interface BlendRevealCoverProps {
  anim: BlendAnimations;
  members: readonly BlendCoverMember[];
  hues: readonly string[];
  reducedMotion: boolean;
  testID?: string;
}

/**
 * The cover springing in with overshoot (anim.reveal), behind it a slowly
 * revolving halo in the members' hues and across it a sheen that sweeps by
 * every few seconds. Reduced motion keeps the halo still and drops the sheen.
 */
export function BlendRevealCover({ anim, members, hues, reducedMotion, testID }: BlendRevealCoverProps) {
  const appear = anim.reveal.interpolate({
    inputRange: [0, 0.4],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });
  return (
    <View testID={testID} pointerEvents="none" style={styles.layer}>
      <Animated.View
        testID={testID ? `${testID}-halo` : undefined}
        importantForAccessibility="no-hide-descendants"
        style={[
          styles.halo,
          {
            opacity: appear,
            transform: [
              { rotate: anim.halo.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) },
              { scale: anim.reveal.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] }) },
            ],
          },
        ]}
      >
        {hues.map((hue, index) => (
          <View
            key={`${hue}-${index}`}
            style={[
              styles.haloDisc,
              {
                experimental_backgroundImage:
                  `radial-gradient(circle at 50% 50%, ${hexWithAlpha(hue, 0.42)} 0%, `
                  + `${hexWithAlpha(hue, 0.16)} 40%, ${hexWithAlpha(hue, 0)} 70%)`,
                transform: [{ translateX: (index === 0 ? -1 : 1) * REVEAL_COVER * 0.22 }],
              },
            ]}
          />
        ))}
      </Animated.View>
      <Animated.View
        style={{
          opacity: appear,
          transform: [
            { scale: anim.reveal.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }) },
            {
              rotate: anim.reveal.interpolate({ inputRange: [0, 1], outputRange: ['-14deg', '0deg'] }),
            },
          ],
        }}
      >
        <BlendCover
          members={members}
          size={REVEAL_COVER}
          testID={testID ? `${testID}-art` : undefined}
          // Decorative: BlendRevealDetails right below already reads the
          // title and "You × <partner>", so a label here would repeat them.
        />
        {reducedMotion ? null : (
          <View style={styles.sheenClip}>
            <Animated.View
              testID={testID ? `${testID}-sheen` : undefined}
              style={[
                styles.sheen,
                {
                  transform: [
                    {
                      translateX: anim.sheen.interpolate({
                        inputRange: [0, 1],
                        outputRange: [-REVEAL_COVER, REVEAL_COVER],
                      }),
                    },
                    { rotate: '20deg' },
                  ],
                },
              ]}
            />
          </View>
        )}
      </Animated.View>
    </View>
  );
}

export interface BlendRevealDetailsProps {
  anim: BlendAnimations;
  result: PlaylistBlendResult;
  pairLabel: string;
  reducedMotion: boolean;
  testID?: string;
}

/** Title, counting match percent, shared favourites and the staggered artist chips. */
export function BlendRevealDetails({
  anim,
  result,
  pairLabel,
  reducedMotion,
  testID,
}: BlendRevealDetailsProps) {
  const chips = result.shared_artists.slice(0, REVEAL_CHIP_LIMIT);
  return (
    <View testID={testID} style={styles.details}>
      <AppText variant="overline" color="accent" align="center">
        {wave2Strings.blend.revealTitle}
      </AppText>
      <AppText variant="section" align="center" numberOfLines={2}>
        {pairLabel}
      </AppText>
      <BlendMatchCounter
        target={result.match_percent}
        animate={!reducedMotion}
        testID={testID ? `${testID}-match` : undefined}
      />
      <AppText variant="label" color="secondary" align="center">
        {wave2Strings.blend.matchLabel}
      </AppText>
      <AppText variant="caption" color="muted" align="center">
        {wave2Strings.blend.sharedTracks(result.shared_tracks_count)}
      </AppText>
      {chips.length > 0 ? (
        <View
          testID={testID ? `${testID}-artists` : undefined}
          accessible
          accessibilityLabel={wave2Strings.blend.sharedArtists(chips.join(', '))}
          style={styles.chips}
        >
          {chips.map((artist, index) => (
            <Animated.View
              key={`${artist}-${index}`}
              testID={testID ? `${testID}-artist-${index}` : undefined}
              style={[
                styles.chip,
                {
                  opacity: anim.chips[index],
                  transform: [
                    {
                      translateY: anim.chips[index].interpolate({
                        inputRange: [0, 1],
                        outputRange: [12, 0],
                      }),
                    },
                  ],
                },
              ]}
            >
              <AppText variant="label" numberOfLines={1}>
                {artist}
              </AppText>
            </Animated.View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  layer: {
    ...ABSOLUTE_FILL,
    alignItems: 'center',
    justifyContent: 'center',
  },
  halo: {
    position: 'absolute',
    width: HALO,
    height: HALO,
    alignItems: 'center',
    justifyContent: 'center',
  },
  haloDisc: {
    position: 'absolute',
    width: HALO_DISC,
    height: HALO_DISC,
  },
  sheenClip: {
    ...ABSOLUTE_FILL,
    borderRadius: radii.card,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheen: {
    width: REVEAL_COVER * 0.28,
    height: REVEAL_COVER * 1.6,
    backgroundColor: colors.textPrimary,
    opacity: 0.1,
  },
  details: {
    alignItems: 'center',
    gap: spacing.xxs,
    paddingHorizontal: layout.pagePadding,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
  chip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs + 2,
    borderRadius: radii.pill,
    backgroundColor: colors.fill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
  },
});
