import { describe, expect, it, vi } from 'vitest';
import { wave2Strings } from '../../localization/wave2Strings';
import { byTestId, pressSwitch, queryByTestId, switchState, textContent } from '../../test/render';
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

const SWITCH = 'profile-auto-resume-switch';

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
    const on = render({ state: { kind: 'ready', enabled: true }, onChange });
    expect(switchState(on, SWITCH)).toEqual({ checked: true, disabled: false, busy: false });
    pressSwitch(on, SWITCH);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(false);
    const off = render({ state: { kind: 'ready', enabled: false } });
    expect(switchState(off, SWITCH)).toEqual({ checked: false, disabled: false, busy: false });
    expect(queryByTestId(render(), 'profile-auto-resume-error')).toBeNull();
    expect(queryByTestId(render(), 'profile-auto-resume-unavailable')).toBeNull();
  });

  it('keeps the row visible with an explicit error when the native method is unavailable', () => {
    const tree = render({ state: { kind: 'unavailable' } });
    expect(switchState(tree, SWITCH)).toMatchObject({ checked: false, disabled: true });
    const message = byTestId(tree, 'profile-auto-resume-unavailable');
    expect(textContent(message).join('')).toContain(wave2Strings.autoResumeHeadphones.nativeUnavailable);
    expect(message.props.accessibilityRole).toBe('alert');
  });

  it('disables the switch while loading or saving and shows save errors', () => {
    expect(switchState(render({ state: { kind: 'loading' } }), SWITCH).disabled).toBe(true);
    expect(switchState(render({ busy: true }), SWITCH)).toMatchObject({ disabled: true, busy: true });
    const failed = render({ error: { message: 'Einstellung konnte nicht gespeichert werden.', detail: 'boom' } });
    expect(textContent(byTestId(failed, 'profile-auto-resume-error')).join('')).toContain(
      'Einstellung konnte nicht gespeichert werden.',
    );
    expect(byTestId(failed, 'profile-auto-resume-error-detail').props.detail).toBe('boom');
  });
});
