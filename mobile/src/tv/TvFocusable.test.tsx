import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type MountedScreen } from '../test/mount';
import { byTestId, byType, flatStyle } from '../test/render';
import { opacity } from '../theme';
import { createTvFocusRegistry } from './TvFocusRegistry';
import { TvFocusable } from './TvFocusable';

const mocks = vi.hoisted(() => ({
  isTv: true,
  nodeHandle: 777,
}));
const focus = vi.fn();

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  View: 'View',
  findNodeHandle: () => mocks.nodeHandle,
  StyleSheet: {
    absoluteFillObject: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
    create: <T,>(styles: T): T => styles,
  },
}));

vi.mock('./tvEnvironment', () => ({
  isTvMode: () => mocks.isTv,
}));

vi.mock('./TvFocusRing', () => ({
  TV_DEFAULT_FOCUS_SCALE: 1.04,
  TvFocusRing: 'TvFocusRing',
}));

function open(props: Partial<Parameters<typeof TvFocusable>[0]> = {}) {
  return mount(
    <TvFocusable testID="tile-1" accessibilityRole="button" accessibilityLabel="Album öffnen" {...props}>
      {null}
    </TvFocusable>,
    { host: () => ({ focus }) },
  );
}
const tile = (screen: MountedScreen) => byTestId(screen.tree, 'tile-1');
const ring = (screen: MountedScreen) => byType(screen.tree, 'TvFocusRing')[0];

beforeEach(() => {
  mocks.isTv = true;
  focus.mockReset();
});

describe('TvFocusable', () => {
  it('wraps Pressable in TvFocusRing, wires preferredFocus and nextFocus* handles in TV mode', () => {
    const registry = createTvFocusRegistry();
    registry.register('tv-nav-home', { requestFocus: vi.fn(), getNodeHandle: () => 42 }, 'tv-nav-rail');

    const screen = open({
      registry,
      focusKey: 'home-card-1',
      preferredFocus: true,
      nextFocusLeftKey: 'tv-nav-home',
      nextFocusDown: 99,
      ringRadius: 'panel',
    });

    expect(ring(screen).props.radius).toBe('panel');
    expect(ring(screen).props.scale).toBe(1.04);

    const pressable = tile(screen);
    expect(pressable.props.focusable).toBe(true);
    expect(pressable.props.hasTVPreferredFocus).toBe(true);
    expect(pressable.props.nextFocusLeft).toBe(42);
    expect(pressable.props.nextFocusDown).toBe(99);
    // Unspecified directional overrides must be omitted so Fabric never receives empty keys.
    expect('nextFocusUp' in pressable.props).toBe(false);
    expect('nextFocusRight' in pressable.props).toBe(false);
    expect('nextFocusForward' in pressable.props).toBe(false);
  });

  it('omits hasTVPreferredFocus when not requested in TV mode and never enables it on touch phones', () => {
    const tvIdle = open();
    const tvIdlePressable = tile(tvIdle);
    expect('hasTVPreferredFocus' in tvIdlePressable.props).toBe(false);

    mocks.isTv = false;
    const screen = open({
      preferredFocus: true,
      hasTVPreferredFocus: true,
    });

    expect(ring(screen).props.scale).toBe(1);
    const pressable = tile(screen);
    expect('hasTVPreferredFocus' in pressable.props).toBe(false);
    expect(pressable.props.focusable).toBe(true);
  });

  it('records focus/blur in TvFocusRegistry, invokes user callbacks, and supports programmatic focus return', () => {
    const registry = createTvFocusRegistry();
    const onFocus = vi.fn();
    const onBlur = vi.fn();

    const screen = open({
      registry,
      focusKey: 'home-card-2',
      focusScope: 'home',
      onFocus,
      onBlur,
    });

    expect(registry.getNodeHandle('home-card-2')).toBe(777);

    // Programmatic focus asks the native view and Android's preferred focus until the focus arrives.
    expect(registry.requestFocus('home-card-2')).toBe(true);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(tile(screen).props.hasTVPreferredFocus).toBe(true);
    expect(ring(screen).props.focused).toBe(false);

    (tile(screen).props.onFocus as (e: unknown) => void)({ target: 777 });
    expect(ring(screen).props.focused).toBe(true);
    expect(tile(screen).props.hasTVPreferredFocus).toBeUndefined();
    expect(registry.getLastFocusedKey('home')).toBe('home-card-2');
    expect(onFocus).toHaveBeenCalledTimes(1);

    // Losing focus keeps the scope memory.
    (tile(screen).props.onBlur as (e: unknown) => void)({ target: 777 });
    expect(ring(screen).props.focused).toBe(false);
    expect(registry.getLastFocusedKey('home')).toBe('home-card-2');
    expect(onBlur).toHaveBeenCalledTimes(1);

    screen.unmount();
    expect(registry.getNodeHandle('home-card-2')).toBeNull();
  });

  it('disables focusability, preferred focus, and dims opacity when disabled', () => {
    const screen = open({
      disabled: true,
      preferredFocus: true,
    });
    const pressable = tile(screen);
    expect(pressable.props.focusable).toBe(false);
    expect(pressable.props.hasTVPreferredFocus).toBeUndefined();
    expect(flatStyle(pressable.props.style).opacity).toBe(opacity.disabled);
  });
});
