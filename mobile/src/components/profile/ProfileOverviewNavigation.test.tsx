import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateLocale } from '../../localization';
import { accountStrings } from '../../screens/accountStrings';
import { byTestId, elements, queryByTestId, textContent } from '../../test/render';
import type { AndroidUpdateSnapshot } from '../../update/androidUpdateStore';
import {
  profileAccountAppAttention,
  ProfileSettingsMenuView,
} from './ProfileOverviewNavigation';

const mocks = vi.hoisted(() => ({
  tvEnv: {
    isTv: false,
    minFocusTargetHeight: 48,
  },
  triggerHaptic: vi.fn(),
}));

vi.mock('react-native', () => ({
  AppState: {},
  NativeEventEmitter: class {},
  NativeModules: {},
  PermissionsAndroid: {},
  Platform: { OS: 'android', Version: 34 },
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));

vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }));

vi.mock('../../hooks/useHaptics', () => ({
  triggerHaptic: mocks.triggerHaptic,
}));

vi.mock('../../tv', () => ({
  TvFocusable: 'TvFocusable',
  useTvEnvironment: () => mocks.tvEnv,
}));

vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../social/InboxSheet', () => ({ default: 'InboxSheet' }));
vi.mock('../../social/sendToFriend/queries', () => ({
  useSocialScope: () => 'scope',
  useInboxUnreadCount: () => ({ data: 0 }),
}));

const installed = { versionName: '1.0.32', versionCode: 10032 };
const release = {
  versionName: '1.0.33',
  versionCode: 10033,
  tagName: 'v1.0.33',
  releaseName: 'LoggeRythm 1.0.33',
  releaseUrl: 'https://github.com/LoggeL/LoggeRythm/releases/tag/v1.0.33',
  publishedAt: '2026-11-26T12:00:00Z',
  apkName: 'LoggeRythm-v1.0.33.apk',
  apkUrl: 'https://github.com/LoggeL/LoggeRythm/releases/download/v1.0.33/LoggeRythm-v1.0.33.apk',
  apkDigest: `sha256:${'a'.repeat(64)}`,
  apkSize: 28_000_000,
  summary: null,
};

function snapshot(overrides: Partial<AndroidUpdateSnapshot> = {}): AndroidUpdateSnapshot {
  return {
    supported: true,
    installed,
    check: { kind: 'idle' },
    install: { kind: 'idle' },
    updatedTo: null,
    orphanedInstallFailure: null,
    startupNotes: [],
    ...overrides,
  };
}

describe('ProfileOverviewNavigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    activateLocale('de');
    mocks.tvEnv = { isTv: false, minFocusTargetHeight: 48 };
  });

  afterEach(() => {
    activateLocale('de');
  });

  it('renders the Insights entry and the three thematic settings rows with localized DE/EN copy', () => {
    const callbacks = {
      onOpenInsights: vi.fn(),
      onOpenPlaybackSettings: vi.fn(),
      onOpenDevicesStorageSettings: vi.fn(),
      onOpenAccountAppSettings: vi.fn(),
    };

    for (const locale of ['de', 'en'] as const) {
      activateLocale(locale);
      const tree = ProfileSettingsMenuView({ ...callbacks, accountAppAttention: 'none' });
      const copy = accountStrings.profile;

      expect(textContent(tree)).toEqual([
        copy.insightsTitle,
        copy.insightsSummary,
        copy.settingsSectionTitle,
        copy.settingsPlaybackTitle,
        copy.settingsPlaybackSummary,
        copy.settingsDevicesStorageTitle,
        copy.settingsDevicesStorageSummary,
        copy.settingsAccountAppTitle,
        copy.settingsAccountAppSummary,
      ]);
      expect(queryByTestId(tree, 'profile-account-app-update-dot')).toBeNull();
    }

    activateLocale('de');
    mocks.tvEnv = { isTv: true, minFocusTargetHeight: 54 };
    const onOpenHistory = vi.fn();
    const tvTree = ProfileSettingsMenuView({
      ...callbacks,
      onOpenHistory,
      preferredFocus: true,
      inbox: { unreadCount: 3, onOpen: vi.fn() },
      accountAppAttention: 'update-available',
    });
    expect(byTestId(tvTree, 'profile-account-app-update-dot')).toBeDefined();
    expect(byTestId(tvTree, 'profile-nav-account-app').props.accessibilityLabel).toContain(
      accountStrings.profile.settingsAccountAppUpdateAvailable,
    );
    expect(byTestId(tvTree, 'profile-nav-playback').props.style).toEqual([
      expect.any(Object),
      { minHeight: 54 },
    ]);

    const focusKeys = elements(tvTree)
      .filter((el) => el.type === 'TvFocusable')
      .map((el) => el.props.focusKey);
    // TV: no Insights, no inbox; the history takes their place.
    expect(focusKeys).toEqual([
      'profile-open-history',
      'profile-nav-playback',
      'profile-nav-devices-storage',
      'profile-nav-account-app',
    ]);

    expect(byTestId(tvTree, 'profile-open-history').props.preferredFocus).toBe(true);
    expect(byTestId(tvTree, 'profile-nav-playback').props.preferredFocus).toBe(false);
    expect(textContent(tvTree)).toContain(accountStrings.profile.settingsAccountAppTvSummary);
    expect(textContent(tvTree)).not.toContain(accountStrings.profile.settingsDevicesStorageTitle);

    (byTestId(tvTree, 'profile-open-history').props.onPress as () => void)();
    (byTestId(tvTree, 'profile-nav-playback').props.onPress as () => void)();
    (byTestId(tvTree, 'profile-nav-devices-storage').props.onPress as () => void)();
    (byTestId(tvTree, 'profile-nav-account-app').props.onPress as () => void)();
    expect(onOpenHistory).toHaveBeenCalledOnce();
    expect(callbacks.onOpenInsights).not.toHaveBeenCalled();
    expect(callbacks.onOpenPlaybackSettings).toHaveBeenCalledOnce();
    expect(callbacks.onOpenDevicesStorageSettings).toHaveBeenCalledOnce();
    expect(callbacks.onOpenAccountAppSettings).toHaveBeenCalledOnce();

    expect(() => ProfileSettingsMenuView({ ...callbacks, accountAppAttention: 'none' }))
      .toThrow(/needs onOpenHistory on Android TV/);
  });

  it('adds the Verwaltung row last, only when the administration can be opened, and never on TV', () => {
    const callbacks = {
      onOpenInsights: vi.fn(),
      onOpenPlaybackSettings: vi.fn(),
      onOpenDevicesStorageSettings: vi.fn(),
      onOpenAccountAppSettings: vi.fn(),
      accountAppAttention: 'none' as const,
    };
    const rowIds = (tree: React.ReactNode) => elements(byTestId(tree, 'profile-settings-menu'))
      .filter((el) => el.type === 'TvFocusable')
      .map((el) => el.props.testID);
    const settings = ['profile-nav-playback', 'profile-nav-devices-storage', 'profile-nav-account-app'];
    expect(rowIds(ProfileSettingsMenuView(callbacks))).toEqual(settings);

    const onOpenAdministration = vi.fn();
    const admin = ProfileSettingsMenuView({ ...callbacks, onOpenAdministration });
    expect(rowIds(admin)).toEqual([...settings, 'profile-nav-admin']);
    expect(byTestId(admin, 'profile-nav-admin').props.accessibilityLabel)
      .toBe('Verwaltung. Nutzung, Benutzer, Speicher & Systemstatus');
    (byTestId(admin, 'profile-nav-admin').props.onPress as () => void)();
    expect(onOpenAdministration).toHaveBeenCalledOnce();

    mocks.tvEnv = { isTv: true, minFocusTargetHeight: 54 };
    const tv = ProfileSettingsMenuView({ ...callbacks, onOpenAdministration, onOpenHistory: vi.fn() });
    expect(queryByTestId(tv, 'profile-nav-admin')).toBeNull();
  });

  it('adds the Gesendet an dich entry under Insights with an unread dot and count', () => {
    const callbacks = {
      onOpenInsights: vi.fn(),
      onOpenPlaybackSettings: vi.fn(),
      onOpenDevicesStorageSettings: vi.fn(),
      onOpenAccountAppSettings: vi.fn(),
    };
    const onOpen = vi.fn();
    const read = ProfileSettingsMenuView({
      ...callbacks,
      accountAppAttention: 'none',
      inbox: { unreadCount: 0, onOpen },
    });
    expect(textContent(read).slice(0, 4)).toEqual([
      accountStrings.profile.insightsTitle,
      accountStrings.profile.insightsSummary,
      'Gesendet an dich',
      'Titel und Alben von Freund:innen',
    ]);
    expect(queryByTestId(read, 'profile-open-inbox-unread-dot')).toBeNull();

    const unread = ProfileSettingsMenuView({
      ...callbacks,
      accountAppAttention: 'none',
      inbox: { unreadCount: 3, onOpen },
    });
    expect(byTestId(unread, 'profile-open-inbox-unread-dot')).toBeDefined();
    expect(byTestId(unread, 'profile-open-inbox').props.accessibilityLabel).toBe(
      'Gesendet an dich. 3 neu',
    );
    (byTestId(unread, 'profile-open-inbox').props.onPress as () => void)();
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it('derives Account & App attention for updates, check errors, and startup notes', () => {
    const failure = { code: 'network', message: 'offline', httpStatus: null };
    expect(profileAccountAppAttention(snapshot({ supported: false }))).toBe('none');
    expect(profileAccountAppAttention(snapshot())).toBe('none');
    expect(profileAccountAppAttention(snapshot({
      check: { kind: 'done', result: { kind: 'available', installed, release }, checkedAt: 1 },
    }))).toBe('update-available');
    expect(profileAccountAppAttention(snapshot({
      check: { kind: 'failed', failure, checkedAt: 1, previous: null, previousCheckedAt: null },
    }))).toBe('notice');
    expect(profileAccountAppAttention(snapshot({
      startupNotes: [{ phase: 'pending-install', failure }],
    }))).toBe('notice');
    expect(profileAccountAppAttention(snapshot({
      orphanedInstallFailure: { phase: 'install-outcome', failure },
    }))).toBe('notice');
  });
});
