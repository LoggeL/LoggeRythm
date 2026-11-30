import React from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { colors, radii } from '../../theme';
import type { BlendAnimations } from './blendAnimations';
import { burstAngles } from './blendChoreography';
import { ABSOLUTE_FILL } from './blendLayout';

const FLASH_CORE = 120;
const FLASH_HALO = 180;
const SHOCKWAVE = 110;
const BURST_BASE_DISTANCE = 110;
const BURST_DISTANCE_STEP = 24;

export interface BlendCollisionBurstProps {
  anim: BlendAnimations;
  hues: readonly [string, string];
  testID?: string;
}

/**
 * The impact where the two avatars merge: a warm white core flash inside a
 * lime halo, shockwave rings in both hues and the brand lime, and a radial
 * burst of particles. Everything is driven by anim.flash / shockwaves / burst,
 * which stay at 0 (invisible) until the collision plays.
 */
export function BlendCollisionBurst({ anim, hues, testID }: BlendCollisionBurstProps) {
  const ringColors = [hues[0], colors.accent, hues[1]];
  const particleColors = [hues[0], hues[1], colors.accent];
  return (
    <View
      testID={testID}
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      style={styles.layer}
    >
      <Animated.View
        style={[
          styles.disc,
          {
            width: FLASH_HALO,
            height: FLASH_HALO,
            backgroundColor: colors.accent,
            opacity: anim.flash.interpolate({ inputRange: [0, 1], outputRange: [0, 0.55] }),
            transform: [
              { scale: anim.flash.interpolate({ inputRange: [0, 1], outputRange: [0.6, 2.4] }) },
            ],
          },
        ]}
      />
      {anim.shockwaves.map((ring, index) => (
        <Animated.View
          key={index}
          testID={testID ? `${testID}-shockwave-${index}` : undefined}
          style={[
            styles.ring,
            {
              borderColor: ringColors[index % ringColors.length],
              opacity: ring.interpolate({ inputRange: [0, 0.08, 1], outputRange: [0, 0.9, 0] }),
              transform: [
                { scale: ring.interpolate({ inputRange: [0, 1], outputRange: [0.3, 3.4] }) },
              ],
            },
          ]}
        />
      ))}
      {burstAngles().map((angle, index) => (
        <View
          key={angle}
          testID={testID ? `${testID}-particle-${index}` : undefined}
          style={[styles.layer, { transform: [{ rotate: `${angle}deg` }] }]}
        >
          <Animated.View
            style={[
              styles.disc,
              {
                width: index % 2 === 0 ? 8 : 5,
                height: index % 2 === 0 ? 8 : 5,
                backgroundColor: particleColors[index % particleColors.length],
                opacity: anim.burst.interpolate({
                  inputRange: [0, 0.05, 0.7, 1],
                  outputRange: [0, 1, 0.8, 0],
                }),
                transform: [
                  {
                    translateX: anim.burst.interpolate({
                      inputRange: [0, 1],
                      outputRange: [12, BURST_BASE_DISTANCE + (index % 3) * BURST_DISTANCE_STEP],
                    }),
                  },
                  { scale: anim.burst.interpolate({ inputRange: [0, 1], outputRange: [1.4, 0.6] }) },
                ],
              },
            ]}
          />
        </View>
      ))}
      <Animated.View
        style={[
          styles.disc,
          {
            width: FLASH_CORE,
            height: FLASH_CORE,
            backgroundColor: colors.textPrimary,
            opacity: anim.flash,
            transform: [
              { scale: anim.flash.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1.6] }) },
            ],
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  layer: {
    ...ABSOLUTE_FILL,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disc: {
    position: 'absolute',
    borderRadius: radii.pill,
  },
  ring: {
    position: 'absolute',
    width: SHOCKWAVE,
    height: SHOCKWAVE,
    borderRadius: radii.pill,
    borderWidth: 3,
  },
});
