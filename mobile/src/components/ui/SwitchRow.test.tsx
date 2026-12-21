import { describe, expect, it, vi } from 'vitest';
import { byType, elements, flatStyle, pressSwitch, textContent } from '../../test/render';
import { colors, metrics, opacity } from '../../theme';
import { SwitchRow } from './SwitchRow';

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Switch: 'Switch',
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));

const base = { testID: 'row', label: 'Nur über WLAN', hint: 'Spart Datenvolumen' };

describe('SwitchRow', () => {
  it('is one switch for assistive tech: label, hint and state on a full-size row', () => {
    const row = SwitchRow({ ...base, value: true, onValueChange: vi.fn() });
    expect(row.props).toMatchObject({
      accessibilityRole: 'switch',
      accessibilityLabel: 'Nur über WLAN',
      accessibilityHint: 'Spart Datenvolumen',
      accessibilityState: { checked: true, disabled: false, busy: false },
    });
    expect(flatStyle(row.props.style).minHeight).toBe(metrics.minimumTouchTarget);
    expect(textContent(row)).toEqual(['Nur über WLAN', 'Spart Datenvolumen']);
    const nodes = elements(row).filter((el) => typeof el.type === 'string' && el.props.accessibilityRole === 'switch');
    expect(nodes).toHaveLength(1);
  });

  it('toggles once per tap: the native switch takes neither touches nor changes', () => {
    const onValueChange = vi.fn();
    const row = SwitchRow({ ...base, value: false, onValueChange });
    pressSwitch(row, 'row');
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith(true);

    const [native] = byType(row, 'Switch');
    expect(native.props.onValueChange).toBeUndefined();
    expect(native.props).toMatchObject({ accessible: false, focusable: false });
    const shield = byType(row, 'View').find((el) => el.props.pointerEvents === 'none');
    expect(shield?.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(byType(shield, 'Switch')).toHaveLength(1);
  });

  it('shows a light thumb on the lime track when on, so the knob stays visible', () => {
    const on = byType(SwitchRow({ ...base, value: true, onValueChange: vi.fn() }), 'Switch')[0];
    expect(on.props.trackColor).toMatchObject({ true: colors.accentSolid });
    // Android's thumb is larger than the track: it has to stand out from the dark card.
    expect(on.props.thumbColor).toBe(colors.textPrimary);
    const off = byType(SwitchRow({ ...base, value: false, onValueChange: vi.fn() }), 'Switch')[0];
    expect(off.props.thumbColor).toBe(colors.textSecondary);
  });

  it('blocks presses while disabled or saving, and dims only when disabled', () => {
    const disabled = SwitchRow({ ...base, value: false, disabled: true, onValueChange: vi.fn() });
    expect(disabled.props).toMatchObject({ disabled: true, focusable: false });
    expect(flatStyle(disabled.props.style).opacity).toBe(opacity.disabled);

    const busy = SwitchRow({ ...base, value: false, busy: true, onValueChange: vi.fn() });
    expect(busy.props.disabled).toBe(true);
    expect(busy.props.accessibilityState).toEqual({ checked: false, disabled: true, busy: true });
    expect(flatStyle(busy.props.style).opacity).toBeUndefined();
  });
});
