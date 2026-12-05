import { describe, expect, it, vi } from 'vitest';
import { byTestId, queryByTestId } from '../../test/render';
import ConnectSettingsPanel from './ConnectSettingsPanel';

const mocks = vi.hoisted(() => ({
  useState: vi.fn(),
  connect: {
    enabled: true,
    selfDeviceName: 'Pixel',
    phase: 'connected',
    error: null as string | null,
    state: { devices: [{ id: 'a' }, { id: 'b' }] },
  },
  isTv: false,
}));
vi.mock('../../tv', () => ({
  TvFocusable: 'TvFocusable',
  useTvEnvironment: () => ({ isTv: mocks.isTv }),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, default: actual, useState: mocks.useState };
});
vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));
vi.mock('../../connect/connectRuntime', () => ({
  connectSession: vi.fn(),
  useConnectSession: () => mocks.connect,
}));
vi.mock('../../party/partyErrors', () => ({ partyErrorDetail: (cause: unknown) => String(cause) }));
vi.mock('../search/SpotifyImportForm', () => ({ spotifyImportInputStyle: {} }));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('./ProfileGroup', () => ({ ProfileGroup: 'ProfileGroup' }));

describe('ConnectSettingsPanel', () => {
  it('keeps sync toggle and device rename but no device-picker shortcut (the picker lives in the player)', () => {
    mocks.useState.mockImplementation((initial: unknown) => [initial, vi.fn()]);
    const tree = ConnectSettingsPanel();

    expect(byTestId(tree, 'profile-connect-toggle').props.accessibilityState).toEqual({
      checked: true,
      disabled: false,
    });
    expect(byTestId(tree, 'profile-connect-name-input').props.value).toBe('Pixel');
    expect(byTestId(tree, 'profile-connect-name-save')).toBeDefined();
    expect(queryByTestId(tree, 'profile-connect-open-devices')).toBeNull();
  });

  it('names the group "Geräte" and the switch "Steuerung von anderen Geräten" without developer jargon', () => {
    mocks.useState.mockImplementation((initial: unknown) => [initial, vi.fn()]);
    const tree = ConnectSettingsPanel();

    expect(tree.props.title).toBe('Geräte');
    const toggle = byTestId(tree, 'profile-connect-toggle');
    expect(toggle.props.accessibilityLabel).toBe('Steuerung von anderen Geräten');
    expect(toggle.props.accessibilityHint).not.toMatch(/WebSocket/);
  });

  it('keeps the WebSocket error visible', () => {
    mocks.useState.mockImplementation((initial: unknown) => [initial, vi.fn()]);
    mocks.connect.error = 'Verbindung fehlgeschlagen';
    const tree = ConnectSettingsPanel();

    expect(byTestId(tree, 'profile-connect-ws-error').props.children).toBe('Verbindung fehlgeschlagen');
    mocks.connect.error = null;
  });

  it('offers only the switch row on TV: renaming needs typing', () => {
    mocks.useState.mockImplementation((initial: unknown) => [initial, vi.fn()]);
    mocks.isTv = true;
    const tree = ConnectSettingsPanel();

    const toggle = byTestId(tree, 'profile-connect-toggle');
    expect(toggle.props.accessibilityState).toEqual({ checked: true, busy: false });
    expect(toggle.props.preferredFocus).toBe(true);
    expect(queryByTestId(tree, 'profile-connect-name-input')).toBeNull();
    expect(queryByTestId(tree, 'profile-connect-name-save')).toBeNull();
    mocks.isTv = false;
  });
});
