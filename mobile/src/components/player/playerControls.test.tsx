import { beforeEach, describe, expect, it, vi } from 'vitest';
import { strings } from '../../localization';
import { byTestId, flatStyle, queryByTestId, textContent } from '../../test/render';
import { colors, metrics, opacity } from '../../theme';
import { PlayerErrorBanner } from './PlayerErrorBanner';
import { PlayerToggleButton } from './PlayerToggleButton';

const hooks = vi.hoisted(() => ({ values: [] as unknown[], index: 0 }));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    default: actual,
    useState: <T,>(initial: T | (() => T)) => {
      const index = hooks.index++;
      if (!(index in hooks.values)) {
        hooks.values[index] = typeof initial === 'function' ? (initial as () => T)() : initial;
      }
      return [hooks.values[index], (next: T) => { hooks.values[index] = next; }];
    },
  };
});
vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));

describe('PlayerToggleButton', () => {
  it('reports the mode as checked on a 48dp target and forwards presses', () => {
    const onPress = vi.fn();
    const rendered = PlayerToggleButton({
      testID: 'toggle',
      icon: 'repeat',
      checked: true,
      accessibilityLabel: 'Repeat all',
      accessibilityHint: 'Changes repeat',
      onPress,
    });
    const button = byTestId(rendered, 'toggle');

    expect(button.props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: 'Repeat all',
      accessibilityHint: 'Changes repeat',
      accessibilityState: { checked: true },
      disabled: false,
    });
    expect(flatStyle(button.props.style)).toMatchObject({
      minWidth: metrics.minimumTouchTarget,
      minHeight: metrics.minimumTouchTarget,
    });
    expect(flatStyle(button.props.style, { pressed: true }).opacity).toBe(opacity.pressed);
    (button.props.onPress as () => void)();
    expect(onPress).toHaveBeenCalledOnce();
  });

  it('blocks presses and reports busy while its own command runs', () => {
    const rendered = PlayerToggleButton({
      testID: 'toggle',
      icon: 'shuffle-variant',
      checked: false,
      busy: true,
      accessibilityLabel: 'Shuffle',
      onPress: vi.fn(),
    });
    const button = byTestId(rendered, 'toggle');

    expect(button.props.disabled).toBe(true);
    expect(button.props.accessibilityState).toEqual({ checked: false, busy: true, disabled: true });
  });
});

describe('PlayerErrorBanner', () => {
  const error = {
    id: 1,
    headline: 'Playback stopped',
    code: 'P2004',
    detail: 'The long recovery sentence.',
    technical: 'ERROR_CODE_IO_BAD_HTTP_STATUS · HTTP 502',
  };
  const render = (current = error, onDismiss = vi.fn()) => {
    hooks.index = 0;
    return PlayerErrorBanner({ testID: 'error', error: current, onDismiss });
  };
  const press = (id: string, current = error) =>
    (byTestId(render(current), id).props.onPress as () => void)();

  beforeEach(() => {
    hooks.values = [];
  });

  it('shows one line of headline and code, announced assertively, with a labelled dismiss', () => {
    const onDismiss = vi.fn();
    const rendered = render(error, onDismiss);
    const banner = byTestId(rendered, 'error');
    const toggle = byTestId(rendered, 'error-toggle');
    const dismiss = byTestId(rendered, 'error-dismiss');

    expect(banner.props).toMatchObject({
      accessibilityRole: 'alert',
      accessibilityLiveRegion: 'assertive',
    });
    expect(flatStyle(banner.props.style).borderColor).toBe(colors.danger);
    expect(textContent(rendered)).toEqual(['Playback stopped', ' · P2004']);
    expect(toggle.props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: `Playback stopped, P2004. ${strings.player.playerErrorShowDetails}`,
      accessibilityState: { expanded: false },
      focusable: true,
    });
    expect(queryByTestId(rendered, 'error-detail')).toBeNull();
    expect(dismiss.props.accessibilityLabel).toBe(strings.player.playerErrorDismiss);
    (dismiss.props.onPress as () => void)();
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it('expands to the full detail on press and collapses again', () => {
    press('error-toggle');
    let rendered = render();
    expect(textContent(rendered)).toEqual([
      'Playback stopped', ' · P2004', error.detail, error.technical,
    ]);
    expect(byTestId(rendered, 'error-toggle').props).toMatchObject({
      accessibilityState: { expanded: true },
      accessibilityLabel: `Playback stopped, P2004. ${strings.player.playerErrorHideDetails}`,
    });

    press('error-toggle');
    rendered = render();
    expect(queryByTestId(rendered, 'error-detail')).toBeNull();
  });

  it('starts the next error collapsed', () => {
    press('error-toggle');
    expect(queryByTestId(render({ ...error, id: 2 }), 'error-detail')).toBeNull();
  });
});
