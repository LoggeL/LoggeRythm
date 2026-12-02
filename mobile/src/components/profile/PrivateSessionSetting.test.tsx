import { describe, expect, it, vi } from 'vitest';
import { byTestId, queryByTestId, textContent } from '../../test/render';
import { PrivateSessionSettingView } from './PrivateSessionSetting';

vi.mock('react-native', () => ({
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Switch: 'Switch',
  Text: 'Text',
  View: 'View',
}));
vi.mock('../player/usePrivateSessionControl', () => ({ usePrivateSessionControl: vi.fn() }));

describe('PrivateSessionSettingView', () => {
  it('shows the remaining time while on and toggles off', () => {
    const onToggle = vi.fn();
    const tree = PrivateSessionSettingView({
      control: {
        supported: true,
        remainingMs: 5 * 3_600_000 + 12 * 60_000,
        busy: false,
        error: null,
        onToggle,
      },
    });
    expect(textContent(tree)).toContain('Private Sitzung');
    expect(textContent(byTestId(tree, 'profile-private-session-status')).join('')).toContain('5 Std. 12 Min.');
    const toggle = byTestId(tree, 'profile-private-session-toggle');
    expect(toggle.props.value).toBe(true);
    expect(toggle.props.accessibilityLabel).toBe('Private Sitzung');
    (toggle.props.onValueChange as (next: boolean) => void)(false);
    expect(onToggle).toHaveBeenCalledWith(false);
  });

  it('explains the effect while off and locks the switch while saving', () => {
    const tree = PrivateSessionSettingView({
      control: { supported: true, remainingMs: null, busy: true, error: null, onToggle: vi.fn() },
    });
    expect(textContent(byTestId(tree, 'profile-private-session-status')).join('')).toContain(
      'Endet automatisch nach 6 Stunden.',
    );
    const toggle = byTestId(tree, 'profile-private-session-toggle');
    expect(toggle.props.value).toBe(false);
    expect(toggle.props.disabled).toBe(true);
  });

  it('is hidden on servers without private sessions but still shows a load failure', () => {
    const off = { supported: false, remainingMs: null, busy: false, onToggle: vi.fn() };
    expect(PrivateSessionSettingView({ control: { ...off, error: null } })).toBeNull();
    const failed = PrivateSessionSettingView({ control: { ...off, error: 'Status failed (500)' } });
    const error = byTestId(failed, 'profile-private-session-error');
    expect(error.props.accessibilityRole).toBe('alert');
    expect(textContent(error).join('')).toContain('500');
    expect(queryByTestId(failed, 'profile-private-session-toggle')).toBeNull();
  });
});
