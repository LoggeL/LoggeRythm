import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';

/** §4.5 breathing: the art layer scales 1 → 1.015 → 1 once per beat, never the text. */
export const BREATH_SCALE = 1.015;

export interface ExhibitFramesViewProps {
  width: number;
  height: number;
  /** Frame shown underneath (the previous one) while `current` fades in. */
  under: string | null;
  current: string;
  currentOpacity: Animated.Value | number;
  /** After the last frame: separate art and type layers so only the art breathes. */
  final: { art: string; text: string; scale: Animated.Value | number } | null;
  alt: string;
  testID?: string;
}

/** Pure stack of native-rendered frames (§6.2 ExhibitFrames). */
export function ExhibitFramesView({
  width,
  height,
  under,
  current,
  currentOpacity,
  final,
  alt,
  testID = 'exhibit-frames',
}: ExhibitFramesViewProps) {
  const size = { width, height };
  return (
    <View
      testID={testID}
      style={[styles.stage, size]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={alt}
    >
      {final !== null ? (
        <>
          <Animated.Image
            testID={`${testID}-art`}
            source={{ uri: final.art }}
            style={[StyleSheet.absoluteFill, size, { transform: [{ scale: final.scale }] }]}
            fadeDuration={0}
            accessible={false}
          />
          <Animated.Image
            testID={`${testID}-text`}
            source={{ uri: final.text }}
            style={[StyleSheet.absoluteFill, size]}
            fadeDuration={0}
            accessible={false}
          />
        </>
      ) : (
        <>
          {under !== null ? (
            <Animated.Image
              testID={`${testID}-under`}
              source={{ uri: under }}
              style={[StyleSheet.absoluteFill, size]}
              fadeDuration={0}
              accessible={false}
            />
          ) : null}
          <Animated.Image
            testID={`${testID}-current`}
            source={{ uri: current }}
            style={[StyleSheet.absoluteFill, size, { opacity: currentOpacity }]}
            fadeDuration={0}
            accessible={false}
          />
        </>
      )}
    </View>
  );
}

export interface ExhibitFramesProps {
  width: number;
  height: number;
  frames: readonly string[];
  frameIndex: number;
  /** Crossfade between consecutive frames (the exhibit's cadence). */
  cadenceMs: number;
  finalArt: string | null;
  finalText: string | null;
  /** Breathe the art once the last frame is reached (off under reduced motion). */
  breathe: boolean;
  beatMs: number;
  alt: string;
}

/**
 * Crossfades frame i → i+1 with the native driver (duration = cadence) and, after the last
 * frame, swaps to the art/type layers and lets the art breathe on the beat (§4.5).
 */
export function ExhibitFrames({
  width,
  height,
  frames,
  frameIndex,
  cadenceMs,
  finalArt,
  finalText,
  breathe,
  beatMs,
  alt,
}: ExhibitFramesProps) {
  const [opacity] = useState(() => new Animated.Value(1));
  const [scale] = useState(() => new Animated.Value(1));
  const [under, setUnder] = useState<string | null>(null);
  const previous = useRef<{ frames: readonly string[]; index: number } | null>(null);

  useEffect(() => {
    const prev = previous.current;
    previous.current = { frames, index: frameIndex };
    if (prev === null || (prev.frames === frames && prev.index === frameIndex)) {
      opacity.setValue(1);
      setUnder(null);
      return undefined;
    }
    // The previous frame stays underneath while the new one fades in.
    setUnder(prev.frames[prev.index] ?? null);
    opacity.setValue(0);
    const animation = Animated.timing(opacity, {
      toValue: 1,
      duration: cadenceMs,
      easing: Easing.linear,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [frames, frameIndex, cadenceMs, opacity]);

  const atEnd = frameIndex === frames.length - 1;
  const layered = atEnd && breathe && finalArt !== null && finalText !== null;

  useEffect(() => {
    if (!layered) {
      scale.setValue(1);
      return undefined;
    }
    const half = beatMs / 2;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(scale, { toValue: BREATH_SCALE, duration: half, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(scale, { toValue: 1, duration: half, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ]),
    );
    // Breathing starts after the last crossfade has settled.
    const timer = setTimeout(() => loop.start(), cadenceMs);
    return () => {
      clearTimeout(timer);
      loop.stop();
      scale.setValue(1);
    };
  }, [layered, beatMs, cadenceMs, scale]);

  if (frames.length === 0) throw new Error('ExhibitFrames needs at least one frame');
  if (frameIndex < 0 || frameIndex >= frames.length) {
    throw new RangeError(`Frame ${frameIndex} outside 0..${frames.length - 1}`);
  }

  return (
    <ExhibitFramesView
      width={width}
      height={height}
      under={under}
      current={frames[frameIndex]}
      currentOpacity={opacity}
      final={layered && finalArt !== null && finalText !== null ? { art: finalArt, text: finalText, scale } : null}
      alt={alt}
    />
  );
}

const styles = StyleSheet.create({
  stage: {
    overflow: 'hidden',
  },
});
