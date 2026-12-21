/* eslint-disable import/first */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeAnimation {
  kind: string;
  children: FakeAnimation[];
  config?: Record<string, unknown>;
  /** The Animated.Value a timing/spring drives. */
  target?: unknown;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

const mocks = vi.hoisted(() => ({
  reducedMotion: false,
  haptic: vi.fn(),
  announce: vi.fn(),
  started: [] as FakeAnimation[],
  configs: [] as Record<string, unknown>[],
}));

vi.mock('react', async (importOriginal) =>
  (await import('./blendTestHarness')).mockReact(await importOriginal<object>()),
);
vi.mock('react-native', () => {
  class Value {
    value: number;
    constructor(value: number) {
      this.value = value;
    }
    setValue(value: number) {
      this.value = value;
    }
    interpolate(config: unknown) {
      return { interpolate: config, source: this };
    }
  }
  const composite = (
    kind: string,
    children: FakeAnimation[],
    config?: Record<string, unknown>,
  ): FakeAnimation => {
    const animation: FakeAnimation = {
      kind,
      children,
      config,
      start: vi.fn(() => {
        mocks.started.push(animation);
      }),
      stop: vi.fn(),
    };
    return animation;
  };
  const driven = (kind: string) => (value: unknown, config: Record<string, unknown>) => {
    mocks.configs.push(config);
    const animation = composite(kind, [], config);
    animation.target = value;
    return animation;
  };
  const easing = (t: number) => t;
  return {
    AccessibilityInfo: { announceForAccessibility: mocks.announce },
    Animated: {
      Value,
      View: 'Animated.View',
      timing: driven('timing'),
      spring: driven('spring'),
      delay: () => composite('delay', []),
      loop: (animation: FakeAnimation) => composite('loop', [animation]),
      sequence: (list: FakeAnimation[]) => composite('sequence', list),
      parallel: (list: FakeAnimation[]) => composite('parallel', list),
      stagger: (_ms: number, list: FakeAnimation[]) => composite('stagger', list),
      add: (a: unknown, b: unknown) => ({ add: [a, b], interpolate: (config: unknown) => ({ config }) }),
      multiply: (a: unknown, b: unknown) => ({ multiply: [a, b] }),
    },
    Easing: {
      linear: easing,
      quad: easing,
      cubic: easing,
      sin: easing,
      in: () => easing,
      out: () => easing,
      inOut: () => easing,
    },
    Image: 'Image',
    Modal: 'Modal',
    ScrollView: 'ScrollView',
    StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
    Text: 'Text',
    View: 'View',
  };
});
vi.mock('../ui', async () => {
  const cover = await vi.importActual<typeof import('../ui/BlendCover')>('../ui/BlendCover');
  return {
    ActionButton: 'ActionButton',
    AppText: 'AppText',
    Artwork: 'Artwork',
    BlendCover: 'BlendCover',
    ErrorDetail: 'ErrorDetail',
    IconButton: 'IconButton',
    blendHues: cover.blendHues,
    blendInitials: cover.blendInitials,
  };
});
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../../hooks/useReducedMotion', () => ({
  useReducedMotion: () => mocks.reducedMotion,
  getReducedMotionSnapshot: () => mocks.reducedMotion,
}));
vi.mock('../../hooks/useHaptics', () => ({ triggerHaptic: mocks.haptic }));
vi.mock('../../hooks/useWindowInsets', () => ({
  useWindowInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
}));

import type React from 'react';
import type { PlaylistBlendResult } from '../../api/types';
import { wave2Strings } from '../../localization/wave2Strings';
import { byTestId, elements, queryByTestId, type TestElement } from '../../test/render';
import { blendHues, type BlendCoverMember } from '../ui/BlendCover';
import {
  BlendCreationOverlay,
  type BlendCreationOverlayProps,
  type BlendRequestState,
} from './BlendCreationOverlay';
import { BLEND_TIMING } from './blendChoreography';
import { BlendMatchCounter, type BlendMatchCounterProps } from './BlendMatchCounter';
import { mountWithHooks, type MountedComponent } from './blendTestHarness';

const API = 'https://music.example.test';
const me: BlendCoverMember = { id: 3, display_name: 'Logge', avatar_url: `${API}/api/users/3/avatar?v=2` };
const partner: BlendCoverMember = { id: 42, display_name: 'Jule', avatar_url: null };

const result: PlaylistBlendResult = {
  playlist: {
    id: 77,
    name: 'Blend: Logge × Jule',
    description: null,
    cover_url: null,
    is_public: false,
    is_owner: true,
    owner_id: 3,
    owner_name: 'Logge',
    owner_avatar_url: '/api/users/3/avatar?v=2',
    is_collaborative: true,
    is_collaborator: false,
    can_edit_tracks: true,
    collaborators: [],
    collaborator_count: 1,
    revision: 1,
    is_blend: true,
    blend_members: [
      { id: 3, display_name: 'Logge', avatar_url: '/api/users/3/avatar?v=2' },
      { id: 42, display_name: 'Jule', avatar_url: null },
    ],
    tracks: [],
  },
  match_percent: 87,
  shared_artists: ['Daft Punk', 'Air', 'Phoenix'],
  shared_tracks_count: 12,
  other_user: { id: 42, display_name: 'Jule', avatar_url: null },
};

function props(request: BlendRequestState, overrides: Partial<BlendCreationOverlayProps> = {}) {
  return {
    request,
    me,
    partner,
    partnerName: 'Jule',
    apiBase: API,
    onOpenPlaylist: vi.fn(),
    onRetry: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  } satisfies BlendCreationOverlayProps;
}

let mounted: MountedComponent<BlendCreationOverlayProps> | MountedComponent<BlendMatchCounterProps> | null =
  null;

function mount(initial: BlendCreationOverlayProps): MountedComponent<BlendCreationOverlayProps> {
  const overlay = mountWithHooks(BlendCreationOverlay, initial);
  mounted = overlay;
  return overlay;
}

function advance(overlay: { flush(): void }, ms: number) {
  vi.advanceTimersByTime(ms);
  overlay.flush();
}

function has(tree: React.ReactNode, testID: string): boolean {
  return queryByTestId(tree, testID) !== null;
}

function texts(tree: React.ReactNode): string[] {
  return elements(tree)
    .filter((element) => element.type === 'AppText')
    .map((element) => element.props.children)
    .filter((child): child is string => typeof child === 'string');
}

function press(tree: React.ReactNode, testID: string) {
  (byTestId(tree, testID).props.onPress as () => void)();
}

function flatten(animation: FakeAnimation): FakeAnimation[] {
  return [animation, ...animation.children.flatMap(flatten)];
}

function lastStarted(): FakeAnimation {
  const animation = mocks.started.at(-1);
  if (animation === undefined) throw new Error('No animation was started');
  return animation;
}

describe('BlendCreationOverlay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.reducedMotion = false;
    mocks.haptic.mockReset();
    mocks.announce.mockReset();
    mocks.started = [];
    mocks.configs = [];
  });
  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    vi.useRealTimers();
  });

  it('is a translucent full-screen modal that closes on back', () => {
    const p = props({ status: 'pending' });
    const overlay = mount(p);
    const modal = elements(overlay.tree()).find((element) => element.type === 'Modal') as TestElement;
    expect(modal.props).toMatchObject({ visible: true, transparent: true, statusBarTranslucent: true });
    (modal.props.onRequestClose as () => void)();
    press(overlay.tree(), 'blend-overlay-close');
    expect(p.onClose).toHaveBeenCalledTimes(2);
  });

  it('mixes with orbit, glow pulse and particle stream loops while the request is pending', () => {
    const overlay = mount(props({ status: 'pending' }));
    const tree = overlay.tree();

    expect(has(tree, 'blend-overlay-mixing')).toBe(true);
    expect(has(tree, 'blend-overlay-orbit-me')).toBe(true);
    expect(has(tree, 'blend-overlay-orbit-partner')).toBe(true);
    expect(has(tree, 'blend-overlay-open')).toBe(false);
    expect(texts(tree)).toContain(wave2Strings.blend.mixingCaption);
    expect(texts(tree)).toContain(wave2Strings.blend.mixingPair(wave2Strings.blend.you, 'Jule'));

    const mixing = lastStarted();
    expect(mocks.started).toHaveLength(1);
    expect(flatten(mixing).filter((animation) => animation.kind === 'loop').length).toBeGreaterThanOrEqual(4);
    expect(mocks.configs.every((config) => config.useNativeDriver === true)).toBe(true);

    // Glow rings use the same deterministic hues as the BlendCover.
    const [meHue] = blendHues([me, partner]);
    const meNode = elements(byTestId(tree, 'blend-overlay-orbit-me'));
    expect(meNode.some((element) => (element.props.style as unknown[])?.some?.((style) =>
      typeof style === 'object' && style !== null && (style as { borderColor?: string }).borderColor === meHue,
    ))).toBe(true);

    // still mixing long after the minimum while the server has not answered
    advance(overlay, BLEND_TIMING.minMixingMs * 3);
    expect(has(overlay.tree(), 'blend-overlay-mixing')).toBe(true);
    expect(mixing.stop).not.toHaveBeenCalled();
  });

  it('collides and then reveals the cover, match percent, artists and open button on success', () => {
    const p = props({ status: 'pending' });
    const overlay = mount(p);
    const mixing = lastStarted();

    advance(overlay, 400);
    overlay.update({ ...p, request: { status: 'success', result } });
    // the fast answer still waits for the minimum mixing time
    expect(has(overlay.tree(), 'blend-overlay-mixing')).toBe(true);

    advance(overlay, BLEND_TIMING.minMixingMs - 400);
    expect(mixing.stop).toHaveBeenCalledOnce();
    expect(has(overlay.tree(), 'blend-overlay-mixing')).toBe(false);
    expect(has(overlay.tree(), 'blend-overlay-collision')).toBe(true);
    expect(has(overlay.tree(), 'blend-overlay-burst-shockwave-2')).toBe(true);
    expect(has(overlay.tree(), 'blend-overlay-burst-particle-19')).toBe(true);
    expect(mocks.haptic).not.toHaveBeenCalled();
    advance(overlay, BLEND_TIMING.mergeMs);
    expect(mocks.haptic).toHaveBeenCalledWith('like');

    advance(overlay, BLEND_TIMING.collisionMs - BLEND_TIMING.mergeMs);
    const tree = overlay.tree();
    const cover = byTestId(tree, 'blend-overlay-cover-art');
    expect(cover.type).toBe('BlendCover');
    expect(cover.props.size).toBe(220);
    // Decorative: the details below already read the title and the pair.
    expect(cover.props.accessibilityLabel).toBeUndefined();
    expect(cover.props.members).toEqual([
      { id: 3, display_name: 'Logge', avatar_url: `${API}/api/users/3/avatar?v=2` },
      { id: 42, display_name: 'Jule', avatar_url: null },
    ]);
    const match = byTestId(tree, 'blend-overlay-reveal-match');
    expect(match.props.accessibilityLabel).toBe(wave2Strings.blend.matchValue(87));
    expect(has(tree, 'blend-overlay-reveal-artist-2')).toBe(true);
    expect(has(tree, 'blend-overlay-cover-sheen')).toBe(true);
    expect(mocks.announce).toHaveBeenCalledWith(wave2Strings.blend.revealAnnouncement('Jule', 87));

    press(tree, 'blend-overlay-open');
    expect(p.onOpenPlaylist).toHaveBeenCalledWith(77);
    press(tree, 'blend-overlay-done');
    expect(p.onClose).toHaveBeenCalledOnce();
  });

  it('stops the mixing loops and shows the failure with its detail and a retry', () => {
    const p = props({ status: 'pending' });
    const overlay = mount(p);
    const mixing = lastStarted();

    overlay.update({ ...p, request: { status: 'error', detail: 'HTTP 502: upstream down' } });
    const tree = overlay.tree();
    expect(mixing.stop).toHaveBeenCalledOnce();
    // A fast failure stops mixing mid-fade: only the entry pose is settled
    // (backdrop fully dark, avatars in place), no loop restarts.
    expect(mocks.started).toHaveLength(2);
    const settle = lastStarted();
    const settleTimings = flatten(settle).filter((animation) => animation.kind === 'timing');
    expect(flatten(settle).some((animation) => animation.kind === 'loop')).toBe(false);
    expect(settleTimings.map((animation) => animation.config)).toEqual([
      expect.objectContaining({ toValue: 1, duration: BLEND_TIMING.errorSettleMs, useNativeDriver: true }),
      expect.objectContaining({ toValue: 1, duration: BLEND_TIMING.errorSettleMs, useNativeDriver: true }),
    ]);
    const backdrop = elements(tree).find(
      (element) => element.type === 'Animated.View' && element.props.pointerEvents === 'none',
    );
    expect(backdrop).toBeDefined();
    const backdropOpacity = (backdrop!.props.style as Record<string, unknown>[])[1].opacity;
    expect(settleTimings.map((animation) => animation.target)).toEqual([
      backdropOpacity,
      expect.anything(),
    ]);
    expect(settleTimings[1].target).not.toBe(backdropOpacity);
    const error = byTestId(tree, 'blend-overlay-error');
    expect(error.props.children).toBe(wave2Strings.blend.failed);
    expect(byTestId(tree, 'blend-overlay-error-detail').props.detail).toBe('HTTP 502: upstream down');
    expect(error.props.accessibilityRole).toBe('alert');
    expect(has(tree, 'blend-overlay-mixing')).toBe(false);

    press(tree, 'blend-overlay-retry');
    expect(p.onRetry).toHaveBeenCalledOnce();
    overlay.update({ ...p, request: { status: 'pending' } });
    expect(has(overlay.tree(), 'blend-overlay-mixing')).toBe(true);
    expect(settle.stop).toHaveBeenCalledOnce();
    expect(mocks.started).toHaveLength(3);

    press(tree, 'blend-overlay-error-close');
    expect(p.onClose).toHaveBeenCalledOnce();
  });

  it('with reduced motion shows a calm static scene and reveals at once', () => {
    mocks.reducedMotion = true;
    const p = props({ status: 'pending' });
    const overlay = mount(p);

    expect(has(overlay.tree(), 'blend-overlay-mixing')).toBe(true);
    expect(has(overlay.tree(), 'blend-overlay-burst')).toBe(false);
    expect(mocks.started).toHaveLength(0);

    overlay.update({ ...p, request: { status: 'success', result } });
    const tree = overlay.tree();
    expect(has(tree, 'blend-overlay-open')).toBe(true);
    expect(has(tree, 'blend-overlay-cover-sheen')).toBe(false);
    expect(mocks.started).toHaveLength(0);
    expect(mocks.haptic).not.toHaveBeenCalled();
    const counter = elements(tree).find((element) => element.type === BlendMatchCounter) as TestElement;
    expect(counter.props).toMatchObject({ target: 87, animate: false });
    expect(texts(tree)).toContain(wave2Strings.blend.matchValue(87));
    expect(mocks.announce).toHaveBeenCalledWith(wave2Strings.blend.revealAnnouncement('Jule', 87));
  });

  it('stops every animation and timer on close, with no state set afterwards', () => {
    const p = props({ status: 'pending' });
    const overlay = mount(p);
    const mixing = lastStarted();
    overlay.update({ ...p, request: { status: 'success', result } });

    overlay.unmount();
    mounted = null;
    expect(mixing.stop).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(BLEND_TIMING.minMixingMs + BLEND_TIMING.collisionMs);
    expect(overlay.lateSetStates()).toBe(0);
    expect(mocks.started).toHaveLength(1);
    expect(mocks.haptic).not.toHaveBeenCalled();
  });

  it('throws when the created playlist is not flagged as a blend', () => {
    mocks.reducedMotion = true;
    const p = props({ status: 'pending' });
    const overlay = mount(p);
    const notBlend = { ...result, playlist: { ...result.playlist, is_blend: false, blend_members: [] } };
    overlay.update({ ...p, request: { status: 'success', result: notBlend } });
    expect(() => elements(overlay.tree())).toThrow(
      'Taste Blend result playlist 77 ("Blend: Logge × Jule") is not flagged is_blend',
    );
  });
});

describe('BlendMatchCounter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    vi.useRealTimers();
  });

  function shown(counter: MountedComponent<BlendMatchCounterProps>): string {
    const node = counter.tree() as TestElement;
    return node.props.children as string;
  }

  it('counts smoothly from 0 up to the match percent', () => {
    const counter = mountWithHooks(BlendMatchCounter, { target: 87, animate: true });
    mounted = counter;
    expect(shown(counter)).toBe(wave2Strings.blend.matchValue(0));

    advance(counter, BLEND_TIMING.countUpDelayMs + BLEND_TIMING.countUpMs / 2);
    const midway = Number.parseInt(shown(counter), 10);
    expect(midway).toBeGreaterThan(40);
    expect(midway).toBeLessThan(87);

    advance(counter, BLEND_TIMING.countUpMs);
    expect(shown(counter)).toBe(wave2Strings.blend.matchValue(87));
    expect((counter.tree() as TestElement).props.accessibilityLabel).toBe(
      wave2Strings.blend.matchValue(87),
    );
  });

  it('shows the final value at once without animation and stops on unmount', () => {
    const still = mountWithHooks(BlendMatchCounter, { target: 64, animate: false });
    expect(shown(still)).toBe(wave2Strings.blend.matchValue(64));
    still.unmount();

    const counter = mountWithHooks(BlendMatchCounter, { target: 64, animate: true });
    advance(counter, BLEND_TIMING.countUpDelayMs + 100);
    counter.unmount();
    vi.advanceTimersByTime(BLEND_TIMING.countUpMs);
    expect(counter.lateSetStates()).toBe(0);
  });

  it('lands on the real value when reduced motion turns on mid-count, and never recounts', () => {
    const counter = mountWithHooks(BlendMatchCounter, { target: 62, animate: true });
    mounted = counter;
    advance(counter, BLEND_TIMING.countUpDelayMs + BLEND_TIMING.countUpMs / 4);
    const midway = Number.parseInt(shown(counter), 10);
    expect(midway).toBeGreaterThan(0);
    expect(midway).toBeLessThan(62);

    counter.update({ target: 62, animate: false });
    expect(shown(counter)).toBe(wave2Strings.blend.matchValue(62));
    advance(counter, BLEND_TIMING.countUpMs);
    expect(shown(counter)).toBe(wave2Strings.blend.matchValue(62));

    // Turning animation back on with the final value already shown keeps it.
    counter.update({ target: 62, animate: true });
    expect(shown(counter)).toBe(wave2Strings.blend.matchValue(62));
    advance(counter, BLEND_TIMING.countUpDelayMs + 50);
    expect(shown(counter)).toBe(wave2Strings.blend.matchValue(62));
  });

  it('refuses a match percent outside 0..100', () => {
    expect(() => mountWithHooks(BlendMatchCounter, { target: 120, animate: true })).toThrow(
      /match_percent must be a number from 0 to 100/,
    );
  });
});
