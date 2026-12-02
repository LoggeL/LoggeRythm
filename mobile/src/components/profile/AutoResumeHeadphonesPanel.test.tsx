import { describe, expect, it, vi } from 'vitest';
import { wave2Strings } from '../../localization/wave2Strings';
import { byTestId, queryByTestId, textContent } from '../../test/render';
import {
  AutoResumeHeadphonesPanelView,
  type AutoResumeHeadphonesPanelViewProps,
} from './AutoResumeHeadphonesPanel';

vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  NativeModules: {},
  NativeEventEmitter: class {},
  Platform: { OS: 'android', Version: 35 },
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Switch: 'Switch',
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));

function render(overrides: Partial<AutoResumeHeadphonesPanelViewProps> = {}) {
  const props: AutoResumeHeadphonesPanelViewProps = {
    state: { kind: 'ready', enabled: false },
    busy: false,
    error: null,
    onChange: vi.fn(),
    ...overrides,
  };
  return AutoResumeHeadphonesPanelView(props);
}

function switchProps(tree: ReturnType<typeof render>) {
  return byTestId(tree, 'profile-auto-resume-switch').props as {
    value: boolean;
    disabled: boolean;
    onValueChange: unknown;
    accessibilityLabel: string;
  };
}

describe('AutoResumeHeadphonesPanelView', () => {
  it('shows the German title, subtitle and the service-alive scope', () => {
    const tree = render();
    const text = textContent(tree).join('\n');
    expect(text).toContain('Weiterspielen, wenn Kopfhörer verbunden werden');
    expect(text).toContain(
      'Setzt die Wiedergabe fort, wenn sie durch Trennen der Kopfhörer pausiert wurde (bis zu 30 Minuten danach)',
    );
    expect(textContent(byTestId(tree, 'profile-auto-resume-scope')).join('')).toBe(
      wave2Strings.autoResumeHeadphones.scopeHint,
    );
  });

  it('renders the stored value when on and off', () => {
    const onChange = vi.fn();
    const on = switchProps(render({ state: { kind: 'ready', enabled: true }, onChange }));
    expect(on.value).toBe(true);
    expect(on.disabled).toBe(false);
    expect(on.onValueChange).toBe(onChange);
    const off = switchProps(render({ state: { kind: 'ready', enabled: false } }));
    expect(off.value).toBe(false);
    expect(off.disabled).toBe(false);
    expect(queryByTestId(render(), 'profile-auto-resume-error')).toBeNull();
    expect(queryByTestId(render(), 'profile-auto-resume-unavailable')).toBeNull();
  });

  it('keeps the row visible with an explicit error when the native method is unavailable', () => {
    const tree = render({ state: { kind: 'unavailable' } });
    const toggle = switchProps(tree);
    expect(toggle.disabled).toBe(true);
    expect(toggle.value).toBe(false);
    const message = byTestId(tree, 'profile-auto-resume-unavailable');
    expect(textContent(message).join('')).toBe(wave2Strings.autoResumeHeadphones.nativeUnavailable);
    expect(message.props.accessibilityRole).toBe('alert');
  });

  it('disables the switch while loading or saving and shows save errors', () => {
    expect(switchProps(render({ state: { kind: 'loading' } })).disabled).toBe(true);
    expect(switchProps(render({ busy: true })).disabled).toBe(true);
    const failed = render({ error: 'Einstellung konnte nicht gespeichert werden: boom' });
    expect(textContent(byTestId(failed, 'profile-auto-resume-error')).join('')).toBe(
      'Einstellung konnte nicht gespeichert werden: boom',
    );
  });
});
