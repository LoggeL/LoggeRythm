import { describe, expect, it, vi } from 'vitest';
import { strings } from '../../localization';
import { decodeReleaseNotificationsAccess } from '../../player/nativeAudioCraft';
import { queryByTestId, textContent } from '../../test/render';
import { ReleaseNotificationsPanelView, type ReleaseNotificationsPanelViewProps } from './ReleaseNotificationsPanel';

vi.mock('react-native', () => ({
  AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
  NativeModules: {},
  NativeEventEmitter: class {},
  PermissionsAndroid: {},
  Platform: { OS: 'android', Version: 35 },
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Switch: 'Switch',
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('./PrivacySettingsPanel', () => ({ ToggleRow: 'ToggleRow' }));

function render(overrides: Partial<ReleaseNotificationsPanelViewProps> = {}) {
  const props: ReleaseNotificationsPanelViewProps = {
    enabled: true,
    blocked: false,
    saving: false,
    error: null,
    onChange: vi.fn(),
    ...overrides,
  };
  return ReleaseNotificationsPanelView(props);
}

describe('ReleaseNotificationsPanelView', () => {
  it('shows the system-settings hint only when the switch is on and Android blocks notifications', () => {
    const hint = queryByTestId(render({ enabled: true, blocked: true }), 'profile-release-notifications-blocked');
    expect(hint).not.toBeNull();
    expect(textContent(hint!).join('')).toBe(strings.profile.releaseNotifications.blockedInSystem);
    expect(queryByTestId(render({ enabled: true, blocked: false }), 'profile-release-notifications-blocked')).toBeNull();
    expect(queryByTestId(render({ enabled: false, blocked: true }), 'profile-release-notifications-blocked')).toBeNull();
    expect(queryByTestId(render({ enabled: true, blocked: null }), 'profile-release-notifications-blocked')).toBeNull();
  });
});

describe('decodeReleaseNotificationsAccess', () => {
  it('accepts the native shapes and throws on anything else', () => {
    expect(decodeReleaseNotificationsAccess({ blocked: false, reason: null })).toEqual({ blocked: false, reason: null });
    expect(decodeReleaseNotificationsAccess({ blocked: true, reason: 'notifications-disabled' })).toEqual({
      blocked: true,
      reason: 'notifications-disabled',
    });
    expect(() => decodeReleaseNotificationsAccess({ blocked: true, reason: null })).toThrow(/unexpected shape/);
    expect(() => decodeReleaseNotificationsAccess({ blocked: false, reason: 'notifications-disabled' })).toThrow(
      /unexpected shape/,
    );
    expect(() => decodeReleaseNotificationsAccess(null)).toThrow(/not an object/);
  });
});
