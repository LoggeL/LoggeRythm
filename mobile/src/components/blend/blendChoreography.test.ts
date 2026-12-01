import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BLEND_TIMING,
  BURST_PARTICLE_COUNT,
  burstAngles,
  countUpValue,
  createBlendSequencer,
  easeOutCubic,
  visibleBlendStage,
  type BlendStage,
} from './blendChoreography';

function sequencer(reducedMotion = false) {
  const stages: BlendStage[] = [];
  const instance = createBlendSequencer({
    reducedMotion: () => reducedMotion,
    onStage: (stage) => stages.push(stage),
  });
  return { instance, stages };
}

describe('blend sequencer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps mixing for the minimum time even when the server answers at once', () => {
    const { instance, stages } = sequencer();
    instance.update('pending');
    vi.advanceTimersByTime(200);
    instance.update('success');

    vi.advanceTimersByTime(BLEND_TIMING.minMixingMs - 200 - 1);
    expect(instance.stage).toBe('mixing');

    vi.advanceTimersByTime(1);
    expect(instance.stage).toBe('collision');

    vi.advanceTimersByTime(BLEND_TIMING.collisionMs - 1);
    expect(instance.stage).toBe('collision');
    vi.advanceTimersByTime(1);
    expect(instance.stage).toBe('reveal');
    expect(stages).toEqual(['mixing', 'collision', 'reveal']);
  });

  it('collides right away when the request took longer than the minimum', () => {
    const { instance } = sequencer();
    instance.update('pending');
    vi.advanceTimersByTime(BLEND_TIMING.minMixingMs + 2500);
    expect(instance.stage).toBe('mixing');

    instance.update('success');
    vi.advanceTimersByTime(0);
    expect(instance.stage).toBe('collision');
  });

  it('shows a failure immediately and restarts mixing on retry', () => {
    const { instance, stages } = sequencer();
    instance.update('pending');
    vi.advanceTimersByTime(300);
    instance.update('error');
    expect(instance.stage).toBe('error');

    instance.update('pending');
    expect(instance.stage).toBe('mixing');
    instance.update('success');
    // the retry gets its own full minimum mixing time
    vi.advanceTimersByTime(BLEND_TIMING.minMixingMs - 1);
    expect(instance.stage).toBe('mixing');
    vi.advanceTimersByTime(1 + BLEND_TIMING.collisionMs);
    expect(instance.stage).toBe('reveal');
    expect(stages).toEqual(['mixing', 'error', 'mixing', 'collision', 'reveal']);
  });

  it('a failure cancels a pending collision', () => {
    const { instance } = sequencer();
    instance.update('pending');
    instance.update('success');
    instance.update('error');
    vi.advanceTimersByTime(BLEND_TIMING.minMixingMs + BLEND_TIMING.collisionMs);
    expect(instance.stage).toBe('error');
  });

  it('jumps straight to the reveal with reduced motion', () => {
    const { instance, stages } = sequencer(true);
    instance.update('pending');
    instance.update('success');
    expect(instance.stage).toBe('reveal');
    expect(stages).toEqual(['mixing', 'reveal']);
  });

  it('never reports a stage after dispose and refuses updates', () => {
    const { instance, stages } = sequencer();
    instance.update('pending');
    instance.update('success');
    instance.dispose();
    vi.advanceTimersByTime(BLEND_TIMING.minMixingMs + BLEND_TIMING.collisionMs);
    expect(stages).toEqual(['mixing']);
    expect(() => instance.update('error')).toThrow(/after it was disposed/);
  });

  it('ignores a repeated status', () => {
    const { instance, stages } = sequencer();
    instance.update('pending');
    instance.update('pending');
    expect(stages).toEqual(['mixing']);
  });
});

describe('visibleBlendStage', () => {
  it('shows a failure the moment it arrives and mixing right after a retry', () => {
    expect(visibleBlendStage('mixing', 'error')).toBe('error');
    expect(visibleBlendStage('error', 'pending')).toBe('mixing');
    expect(visibleBlendStage('mixing', 'success')).toBe('mixing');
    expect(visibleBlendStage('reveal', 'success')).toBe('reveal');
  });

  it('throws when a reveal has no successful request behind it', () => {
    expect(() => visibleBlendStage('reveal', 'pending')).toThrow(
      'Blend overlay reached the reveal stage while the request is pending',
    );
  });
});

describe('count-up and burst helpers', () => {
  it('eases the match percent from 0 to the target', () => {
    expect(countUpValue(0, 1200, 87)).toBe(0);
    const half = countUpValue(600, 1200, 87);
    expect(half).toBeGreaterThan(87 / 2);
    expect(half).toBeLessThan(87);
    expect(countUpValue(1200, 1200, 87)).toBe(87);
    expect(countUpValue(5000, 1200, 87)).toBe(87);
    expect(easeOutCubic(-1)).toBe(0);
  });

  it('rejects impossible match percents loudly', () => {
    expect(() => countUpValue(0, 1200, 140)).toThrow(/match_percent must be a number from 0 to 100/);
    expect(() => countUpValue(0, 1200, Number.NaN)).toThrow(/match_percent/);
    expect(() => countUpValue(0, 0, 50)).toThrow(/duration must be positive/);
  });

  it('spreads the burst evenly around the circle', () => {
    const angles = burstAngles();
    expect(angles).toHaveLength(BURST_PARTICLE_COUNT);
    expect(angles[0]).toBe(0);
    expect(angles[1]).toBe(360 / BURST_PARTICLE_COUNT);
    expect(() => burstAngles(0)).toThrow(/positive particle count/);
  });
});
