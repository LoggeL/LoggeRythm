import React from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { colors, radii, typography } from '../../theme';
import AppIcon from '../AppIcon';
import { Artwork, blendInitials, type BlendCoverMember } from '../ui';
import type { BlendAnimations } from './blendAnimations';
import { ABSOLUTE_FILL } from './blendLayout';

/** Edge of the square scene the orbit, the collision and the reveal cover share. */
export const BLEND_CANVAS = 300;
/** Photo diameter of an orbiting avatar. */
export const ORBIT_AVATAR = 88;
const RING = 3;
const RADIUS_WIDE = 92;
const RADIUS_TIGHT = 52;
/** How far outside the centre an avatar starts its fly-in. */
const ENTRY_OFFSET = 280;
/** Sideways offset of each stream particle, so the stream reads as a ribbon. */
const STREAM_JITTER = [-14, 9, -5, 13, -10] as const;

type Side = -1 | 1;

export interface BlendOrbitProps {
  anim: BlendAnimations;
  /** [me, partner]: me enters from the left, the partner from the right. */
  members: readonly [BlendCoverMember, BlendCoverMember];
  hues: readonly [string, string];
  /** Stream particles flow only while mixing (frozen ones would hang in the air). */
  showStream: boolean;
  testID?: string;
}

function Avatar({ member, hue }: { member: BlendCoverMember; hue: string }) {
  const initials = member.avatar_url === null ? blendInitials(member.display_name) : null;
  return (
    <View style={[styles.avatarRing, { backgroundColor: hue }]}>
      {member.avatar_url !== null ? (
        <Artwork uri={member.avatar_url} size={ORBIT_AVATAR} shape="round" icon="account" />
      ) : (
        <View style={[styles.initials, { backgroundColor: hue }]}>
          {initials !== null ? (
            <Text allowFontScaling={false} numberOfLines={1} style={styles.initialsText}>
              {initials}
            </Text>
          ) : (
            <AppIcon name="account" color={colors.onAccent} size={ORBIT_AVATAR / 2} />
          )}
        </View>
      )}
    </View>
  );
}

function StreamParticle({
  progress,
  side,
  index,
  hue,
}: {
  progress: Animated.Value;
  side: Side;
  index: number;
  hue: string;
}) {
  const note = index % 2 === 1;
  return (
    <Animated.View
      style={[
        styles.layer,
        {
          opacity: progress.interpolate({
            inputRange: [0, 0.15, 0.75, 1],
            outputRange: [0, 1, 0.9, 0],
          }),
          transform: [
            {
              translateX: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [side * RADIUS_WIDE * 0.8, 0],
              }),
            },
            {
              translateY: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [side * STREAM_JITTER[index % STREAM_JITTER.length], 0],
              }),
            },
            { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0.3] }) },
          ],
        },
      ]}
    >
      {note ? (
        <AppIcon name="music-note" color={hue} size={14} />
      ) : (
        <View style={[styles.dot, { backgroundColor: hue }]} />
      )}
    </Animated.View>
  );
}

function OrbitingMember({
  anim,
  member,
  hue,
  side,
  showStream,
  testID,
}: {
  anim: BlendAnimations;
  member: BlendCoverMember;
  hue: string;
  side: Side;
  showStream: boolean;
  testID?: string;
}) {
  const revolutions = Animated.add(anim.orbit, anim.spin);
  const rotate = revolutions.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const upright = revolutions.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '-360deg'] });
  const radius = Animated.multiply(
    anim.spiral.interpolate({ inputRange: [0, 1], outputRange: [RADIUS_WIDE, RADIUS_TIGHT] }),
    anim.merge.interpolate({ inputRange: [0, 1], outputRange: [side, 0] }),
  );
  return (
    // Fly-in happens in screen space; the orbit spins the frame around its centre.
    <Animated.View
      pointerEvents="none"
      style={[
        styles.layer,
        {
          opacity: anim.entry.interpolate({
            inputRange: [0, 0.35],
            outputRange: [0, 1],
            extrapolate: 'clamp',
          }),
          transform: [
            {
              translateX: anim.entry.interpolate({
                inputRange: [0, 1],
                outputRange: [side * ENTRY_OFFSET, 0],
              }),
            },
            { rotate },
          ],
        },
      ]}
    >
      {showStream
        ? anim.stream.map((progress, index) => (
            <StreamParticle key={index} progress={progress} side={side} index={index} hue={hue} />
          ))
        : null}
      <Animated.View
        testID={testID}
        style={[
          styles.layer,
          {
            opacity: anim.merge.interpolate({ inputRange: [0, 0.8, 1], outputRange: [1, 1, 0] }),
            transform: [
              { translateX: radius },
              { rotate: upright },
              { scale: anim.merge.interpolate({ inputRange: [0, 1], outputRange: [1, 0.5] }) },
            ],
          },
        ]}
      >
        <Animated.View
          style={[
            styles.glow,
            {
              backgroundColor: hue,
              opacity: anim.pulse.interpolate({ inputRange: [0, 1], outputRange: [0.16, 0.34] }),
              transform: [
                { scale: anim.pulse.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1.12] }) },
              ],
            },
          ]}
        />
        <Animated.View
          style={[
            styles.pulseRing,
            {
              borderColor: hue,
              opacity: anim.pulse.interpolate({ inputRange: [0, 1], outputRange: [0.75, 0] }),
              transform: [
                { scale: anim.pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.32] }) },
              ],
            },
          ]}
        />
        <Avatar member={member} hue={hue} />
      </Animated.View>
    </Animated.View>
  );
}

/**
 * Mixing scene: the two avatars fly in from the sides and orbit each other on
 * a tightening spiral, each with a pulsing glow ring in its hue and a stream
 * of dots and notes flowing toward the centre. During the collision the same
 * pieces spin up and fall into the centre (merge).
 */
export function BlendOrbit({ anim, members, hues, showStream, testID }: BlendOrbitProps) {
  return (
    <View
      testID={testID}
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      style={styles.canvas}
    >
      <OrbitingMember
        anim={anim}
        member={members[0]}
        hue={hues[0]}
        side={-1}
        showStream={showStream}
        testID={testID ? `${testID}-me` : undefined}
      />
      <OrbitingMember
        anim={anim}
        member={members[1]}
        hue={hues[1]}
        side={1}
        showStream={showStream}
        testID={testID ? `${testID}-partner` : undefined}
      />
    </View>
  );
}

const OUTER = ORBIT_AVATAR + 2 * RING;

const styles = StyleSheet.create({
  canvas: {
    ...ABSOLUTE_FILL,
  },
  layer: {
    ...ABSOLUTE_FILL,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarRing: {
    width: OUTER,
    height: OUTER,
    padding: RING,
    borderRadius: radii.pill,
    overflow: 'hidden',
  },
  initials: {
    width: ORBIT_AVATAR,
    height: ORBIT_AVATAR,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initialsText: {
    ...typography.display,
    color: colors.onAccent,
    textAlign: 'center',
  },
  glow: {
    position: 'absolute',
    width: ORBIT_AVATAR * 1.5,
    height: ORBIT_AVATAR * 1.5,
    borderRadius: radii.pill,
  },
  pulseRing: {
    position: 'absolute',
    width: OUTER + 16,
    height: OUTER + 16,
    borderRadius: radii.pill,
    borderWidth: 2,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: radii.pill,
  },
});
