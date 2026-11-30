import React, { useEffect, useRef, useState } from 'react';
import { wave2Strings } from '../../localization/wave2Strings';
import { AppText } from '../ui';
import { assertMatchPercent, BLEND_TIMING, countUpValue } from './blendChoreography';

/** One count-up step per display frame. */
export const COUNT_UP_FRAME_MS = 16;

export interface BlendMatchCounterProps {
  /** The blend's match_percent, 0..100. */
  target: number;
  /** false (reduced motion) shows the final value straight away. */
  animate: boolean;
  testID?: string;
}

/**
 * The big match percent of the reveal. Counts from 0 up to `target` with an
 * ease-out after a short delay; it owns its state so only this text
 * re-renders per frame. Screen readers get the final value as the label.
 */
export function BlendMatchCounter({ target, animate, testID }: BlendMatchCounterProps) {
  assertMatchPercent(target);
  const [shown, setShown] = useState(() => (animate ? 0 : Math.round(target)));
  // Last value handed to setShown, readable from effects without re-running them.
  const lastShown = useRef(shown);

  useEffect(() => {
    const show = (value: number) => {
      lastShown.current = value;
      setShown(value);
    };
    const final = Math.round(target);
    // Reduced motion switched on mid-count: jump to the real value instead of
    // freezing on an intermediate number.
    if (!animate) {
      if (lastShown.current !== final) show(final);
      return undefined;
    }
    // Reduced motion switched off after the value is final: never count again.
    if (lastShown.current === final) return undefined;
    let frame: ReturnType<typeof setInterval> | null = null;
    const delay = setTimeout(() => {
      const startedAt = Date.now();
      frame = setInterval(() => {
        const elapsed = Date.now() - startedAt;
        show(countUpValue(elapsed, BLEND_TIMING.countUpMs, target));
        if (elapsed >= BLEND_TIMING.countUpMs && frame !== null) {
          clearInterval(frame);
          frame = null;
        }
      }, COUNT_UP_FRAME_MS);
    }, BLEND_TIMING.countUpDelayMs);
    return () => {
      clearTimeout(delay);
      if (frame !== null) clearInterval(frame);
    };
  }, [animate, target]);

  return (
    <AppText
      testID={testID}
      variant="display"
      color="accent"
      align="center"
      accessibilityLabel={wave2Strings.blend.matchValue(target)}
    >
      {wave2Strings.blend.matchValue(shown)}
    </AppText>
  );
}
