import { useEffect, useRef, useState } from 'react';
import { triggerHaptic } from '../../hooks/useHaptics';
import { getReducedMotionSnapshot, useReducedMotion } from '../../hooks/useReducedMotion';
import {
  blendStageAnimation,
  createBlendAnimations,
  settleBlendAnimations,
  type BlendAnimations,
} from './blendAnimations';
import {
  BLEND_TIMING,
  createBlendSequencer,
  visibleBlendStage,
  type BlendRequestStatus,
  type BlendSequencer,
  type BlendStage,
} from './blendChoreography';

export interface BlendChoreography {
  /** The stage to draw now (see visibleBlendStage). */
  stage: BlendStage;
  anim: BlendAnimations;
  /** True when the OS asks for reduced motion: everything is static. */
  reducedMotion: boolean;
}

/**
 * Drives the creation overlay from the request status: a sequencer decides
 * when each stage starts (minimum mixing time, collision length), and one
 * effect per stage starts that stage's native-driver animation and stops it
 * when the stage ends or the overlay unmounts. Sequencer timers are cleared
 * on unmount, so no state is set afterwards.
 */
export function useBlendChoreography(status: BlendRequestStatus): BlendChoreography {
  const reducedMotion = useReducedMotion();
  const [anim] = useState(createBlendAnimations);
  const [sequencerStage, setSequencerStage] = useState<BlendStage>('mixing');
  const sequencerRef = useRef<BlendSequencer | null>(null);

  useEffect(() => {
    const sequencer = createBlendSequencer({
      reducedMotion: getReducedMotionSnapshot,
      onStage: setSequencerStage,
    });
    sequencerRef.current = sequencer;
    return () => {
      sequencer.dispose();
      sequencerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const sequencer = sequencerRef.current;
    if (sequencer === null) {
      throw new Error('Blend choreography received a request status before its sequencer mounted');
    }
    sequencer.update(status);
  }, [status]);

  const stage = visibleBlendStage(sequencerStage, status);

  useEffect(() => {
    if (reducedMotion) {
      settleBlendAnimations(anim, stage);
      return undefined;
    }
    const animation = blendStageAnimation(anim, stage);
    animation.start();
    // Feel the impact: the avatars hit the centre once the merge has run.
    const impact =
      stage === 'collision'
        ? setTimeout(() => triggerHaptic('like'), BLEND_TIMING.mergeMs)
        : null;
    return () => {
      if (impact !== null) clearTimeout(impact);
      animation.stop();
    };
  }, [anim, stage, reducedMotion]);

  return { stage, anim, reducedMotion };
}
