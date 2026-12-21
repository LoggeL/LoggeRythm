import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProfileSettingsTvFocusEffect } from '../components/profile/ProfileChrome';
import { mount } from '../test/mount';
import { byTestId, byType, elements, queryByTestId, textContent } from '../test/render';
import AccountAppSettingsScreen from './AccountAppSettingsScreen';
import AdministrationScreen from './AdministrationScreen';
import DevicesStorageSettingsScreen from './DevicesStorageSettingsScreen';
import PlaybackSettingsScreen from './PlaybackSettingsScreen';

const mocks = vi.hoisted(() => ({
  isFocused: true,
  useAuth: vi.fn(),
  useQueryClient: vi.fn(),
  deleteAccount: vi.fn(),
  refreshUser: vi.fn(),
  persistProfileUpdate: vi.fn(),
  invalidateQueries: vi.fn(),
  safeInsets: { top: 0, right: 0, bottom: 24, left: 0 },
  tvEnv: {
    isTv: false,
    overscan: { top: 0, right: 0, bottom: 0, left: 0 },
    contentPaddingHorizontal: 20,
    gridGap: 14,
  },
  useTvFocusReturn: vi.fn(),
}));

vi.mock('@react-navigation/native', () => ({
  useIsFocused: () => mocks.isFocused,
}));

vi.mock('../components/KeyboardSpacer', () => ({ KeyboardSpacer: 'KeyboardSpacer' }));
vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Modal: 'Modal',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: mocks.useQueryClient,
}));

vi.mock('../auth/AuthContext', () => ({ useAuth: mocks.useAuth }));
vi.mock('../components/ui', async (original) => ({
  ...(await original<typeof import('../components/ui')>()),
  BottomSheet: 'BottomSheet',
}));
vi.mock('../hooks/useBottomInset', () => ({ useBottomInset: () => 96 }));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => mocks.safeInsets,
}));
vi.mock('../tv', () => ({
  TvFocusScope: 'TvFocusScope',
  useTvEnvironment: () => mocks.tvEnv,
  useTvFocusReturn: mocks.useTvFocusReturn,
}));
vi.mock('../components/profile/ProfileSections', () => ({
  ProfileAccountDetailsCard: 'ProfileAccountDetailsCard',
  ProfileEditForm: 'ProfileEditForm',
}));
vi.mock('../components/profile/AdminHubPanel', () => ({ default: 'AdminHubPanel' }));
vi.mock('../components/profile/AutoplayPanel', () => ({ default: 'AutoplayPanel' }));
vi.mock('../components/profile/AutoResumeHeadphonesPanel', () => ({ default: 'AutoResumeHeadphonesPanel' }));
vi.mock('../components/hidden/HiddenItemsPanel', () => ({ default: 'HiddenItemsPanel' }));
vi.mock('../components/profile/ReleaseNotificationsPanel', () => ({ default: 'ReleaseNotificationsPanel' }));
vi.mock('../components/profile/PlaybackSettingsPanel', () => ({ default: 'PlaybackSettingsPanel' }));
vi.mock('../components/profile/ConnectSettingsPanel', () => ({ default: 'ConnectSettingsPanel' }));
vi.mock('../components/profile/StorageCachePanel', () => ({ default: 'StorageCachePanel' }));
vi.mock('../components/profile/LanguageSelector', () => ({ default: 'LanguageSelector' }));
vi.mock('../components/profile/PasskeysPanel', () => ({ PasskeysSection: 'PasskeysSection' }));
vi.mock('../components/profile/PrivacySettingsPanel', () => ({ default: 'PrivacySettingsPanel' }));
vi.mock('../components/profile/PrivateSessionSetting', () => ({
  PrivateSessionTvSetting: 'PrivateSessionTvSetting',
}));
vi.mock('../components/profile/GoogleLinkPanel', () => ({ GoogleLinkSection: 'GoogleLinkSection' }));
vi.mock('../components/profile/AndroidUpdateCard', () => ({ default: 'AndroidUpdateCard' }));
vi.mock('../components/AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../config', () => ({
  getCurrentApiBase: () => 'https://music.example.test',
}));
vi.mock('../data', () => ({
  musicCacheScope: (origin: string, userId: number) => `${origin}#${userId}`,
  musicRepository: { updateMe: vi.fn() },
  queryKeys: { profile: { public: (id: number) => ['profile', id] } },
}));
vi.mock('../localization', () => ({
  strings: {
    admin: { adminsOnly: 'Admins only' },
    common: { showAll: 'Show all' },
    profile: {
      accountSection: 'Account',
      appSection: 'App',
      dangerTitle: 'Danger zone',
      deleteAccount: 'Delete account',
      deleteTitle: 'Permanently delete account?',
      deleteWarning: 'This cannot be undone.',
      deleteFailed: 'Delete failed',
      deleting: 'Deleting…',
      deleteConfirm: 'Delete permanently',
      deleteCancel: 'Cancel',
    },
  },
}));
vi.mock('./profileUpdate', () => ({ persistProfileUpdate: mocks.persistProfileUpdate }));

type ElementProps = Record<string, unknown> & { children?: React.ReactNode };

function expandTree(node: React.ReactNode): React.ReactElement<ElementProps>[] {
  if (Array.isArray(node)) return node.flatMap(expandTree);
  if (node === null || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as React.ReactElement<ElementProps>;
  if (typeof element.type === 'function' && element.type !== ProfileSettingsTvFocusEffect) {
    const rendered = (element.type as (props: ElementProps) => React.ReactNode)(element.props);
    return [element, ...expandTree(rendered)];
  }
  return [element, ...expandTree(element.props.children)];
}

function openAccountApp() {
  const screen = mount(<AccountAppSettingsScreen />);
  return {
    screen,
    press: (testID: string) => (byTestId(screen.tree, testID).props.onPress as () => void)(),
    sheet: () => byType(screen.tree, 'BottomSheet')[0].props,
    card: () => byType(screen.tree, 'ProfileAccountDetailsCard')[0].props,
    editForm: () => byType(screen.tree, 'ProfileEditForm')[0],
  };
}

describe('thematic profile settings screens', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isFocused = true;
    mocks.safeInsets = { top: 0, right: 0, bottom: 24, left: 0 };
    mocks.tvEnv = {
      isTv: false,
      overscan: { top: 0, right: 0, bottom: 0, left: 0 },
      contentPaddingHorizontal: 20,
      gridGap: 14,
    };
    mocks.useAuth.mockReturnValue({
      user: {
        id: 7,
        email: 'person@example.test',
        display_name: 'Person',
        avatar_url: null,
        is_admin: false,
        is_approved: true,
      },
      refreshUser: mocks.refreshUser,
      deleteAccount: mocks.deleteAccount,
    });
    mocks.useQueryClient.mockReturnValue({ invalidateQueries: mocks.invalidateQueries });
  });

  it('mounts PlaybackSettingsPanel (without duplicate heading) and Autoplay, but no player tools, on PlaybackSettingsScreen', () => {
    const nodes = expandTree(PlaybackSettingsScreen());
    expect(nodes.some((el) => el.props.testID === 'profile-playback-screen')).toBe(true);
    const playbackPanel = nodes.find((el) => el.type === 'PlaybackSettingsPanel');
    expect(playbackPanel?.props.hideHeader).toBe(true);
    expect(nodes.some((el) => el.type === 'AutoplayPanel')).toBe(true);
    expect(nodes.some((el) => el.type === 'AutoResumeHeadphonesPanel')).toBe(true);
    // „Ausgeblendete Inhalte" (Nicht interessiert) is managed here as well.
    expect(nodes.some((el) => el.type === 'HiddenItemsPanel')).toBe(true);
    // Sleep timer and Equalizer & Effects live in the Now Playing player only.
    expect(nodes.some((el) => el.type === 'SleepTimerPanel')).toBe(false);
    expect(nodes.some((el) => el.type === 'AudioEffectsSheet')).toBe(false);
    expect(nodes.some((el) => el.props.testID === 'profile-bottom-safe-spacer')).toBe(true);
  });

  it('mounts ConnectSettingsPanel and StorageCachePanel on DevicesStorageSettingsScreen', () => {
    const nodes = expandTree(DevicesStorageSettingsScreen());
    expect(nodes.some((el) => el.props.testID === 'profile-devices-storage-screen')).toBe(true);
    expect(nodes.some((el) => el.type === 'ConnectSettingsPanel')).toBe(true);
    expect(nodes.some((el) => el.type === 'StorageCachePanel')).toBe(true);
    expect(nodes.some((el) => el.props.testID === 'profile-bottom-safe-spacer')).toBe(true);
  });

  it('groups AccountAppSettingsScreen into account and app, with the danger zone last', () => {
    const { tree } = openAccountApp().screen;
    const nodes = elements(tree);
    expect(nodes.some((el) => el.props.testID === 'profile-account-app-screen')).toBe(true);
    const accountDetails = nodes.find((el) => el.type === 'ProfileAccountDetailsCard');
    expect(accountDetails?.props.serverOrigin).toBe('https://music.example.test');
    const sectionTypes = (testID: string) => elements(byTestId(tree, testID))
      .map((el) => el.type)
      .filter((type) => typeof type === 'string' && /Card|Section$|Panel|Selector/.test(type));
    expect(sectionTypes('profile-section-account')).toEqual([
      'ProfileAccountDetailsCard', 'PasskeysSection', 'GoogleLinkSection',
    ]);
    expect(sectionTypes('profile-section-app')).toEqual([
      'PrivacySettingsPanel', 'ReleaseNotificationsPanel', 'LanguageSelector', 'AndroidUpdateCard',
    ]);
    const googleLink = nodes.find((el) => el.type === 'GoogleLinkSection');
    expect(googleLink?.props.apiBase).toBe('https://music.example.test');
    expect(byTestId(tree, 'profile-danger')).toBeDefined();
    expect(nodes.some((el) => el.props.testID === 'profile-bottom-safe-spacer')).toBe(true);
    // The edit form's last field has to stay above the keyboard.
    expect(nodes.some((el) => el.type === 'KeyboardSpacer')).toBe(true);
  });

  it('folds the edit form away behind the account card and keeps it mounted across a save', async () => {
    const { screen, card, editForm } = openAccountApp();
    expect(editForm()).toBeUndefined();
    (card().onEdit as () => void)();
    expect(card().onEdit).toBeUndefined();
    const form = editForm();
    // a key on the account data would remount the form and lose its confirmation
    expect(form.key).toBeNull();
    await (form.props.onSave as (patch: { display_name: string }) => Promise<void>)({
      display_name: 'Updated Name',
    });
    expect(mocks.persistProfileUpdate).toHaveBeenCalledOnce();
    await screen.settle();
    expect(editForm()).toBeDefined();
    (editForm().props.onClose as () => void)();
    expect(editForm()).toBeUndefined();
  });

  it('shows the administration hub to administrators and says why it is empty for everyone else', () => {
    const denied = expandTree(AdministrationScreen());
    expect(denied.some((el) => el.type === 'AdminHubPanel')).toBe(false);
    expect(denied.some((el) => el.props.testID === 'profile-admin-denied')).toBe(true);

    const auth = mocks.useAuth();
    mocks.useAuth.mockReturnValue({ ...auth, user: { ...auth.user, is_admin: true } });
    const nodes = expandTree(AdministrationScreen());
    expect(nodes.some((el) => el.props.testID === 'profile-admin-screen')).toBe(true);
    expect(nodes.find((el) => el.type === 'AdminHubPanel')?.props).toEqual({
      scope: 'https://music.example.test#7',
      apiBase: 'https://music.example.test',
      currentUserId: 7,
    });
  });

  it('asks before deleting the account, and Cancel deletes nothing', () => {
    const { press, sheet } = openAccountApp();
    expect(sheet().visible).toBe(false);
    press('profile-delete');
    expect(sheet().visible).toBe(true);
    press('profile-delete-cancel');
    expect(sheet().visible).toBe(false);
    expect(mocks.deleteAccount).not.toHaveBeenCalled();
  });

  it('keeps the confirmation open while deleting and shows a failure there', async () => {
    let fail!: (error: Error) => void;
    mocks.deleteAccount.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    const { screen, press, sheet } = openAccountApp();
    press('profile-delete');
    press('profile-delete-confirm');
    expect(byTestId(screen.tree, 'profile-delete-confirm').props.disabled).toBe(true);
    expect(byTestId(screen.tree, 'profile-delete-cancel').props.disabled).toBe(true);
    (sheet().onClose as () => void)();
    expect(sheet().visible).toBe(true);

    fail(new Error('last admin policy'));
    await screen.settle();
    const error = byTestId(screen.tree, 'profile-delete-error');
    expect(error.props.accessibilityRole).toBe('alert');
    expect(error.props.accessibilityLiveRegion).toBe('assertive');
    expect(textContent(error)).toEqual(['Delete failed']);
    expect(byTestId(screen.tree, 'profile-delete-confirm').props.disabled).toBe(false);

    // The old failure is gone when the question is asked again.
    press('profile-delete-cancel');
    press('profile-delete');
    expect(queryByTestId(screen.tree, 'profile-delete-error')).toBeNull();
  });

  it('renders one TV column with dedicated TvFocusScopes and focus return across all three settings screens', () => {
    mocks.tvEnv = {
      isTv: true,
      overscan: { top: 27, right: 48, bottom: 27, left: 48 },
      contentPaddingHorizontal: 28,
      gridGap: 16,
    };

    const playbackNodes = expandTree(PlaybackSettingsScreen());
    expect(playbackNodes.some((el) => el.type === 'TvFocusScope' && el.props.scope === 'profile-playback')).toBe(true);
    expect(playbackNodes.some((el) => el.props.testID === 'profile-playback-screen-tv-list')).toBe(true);
    expect(playbackNodes.some((el) => el.type === 'AutoplayPanel')).toBe(true);
    expect(playbackNodes.some((el) => el.type === 'AutoResumeHeadphonesPanel')).toBe(false);
    expect(playbackNodes.some((el) => el.type === 'HiddenItemsPanel')).toBe(false);
    expect(playbackNodes.some((el) => el.type === ProfileSettingsTvFocusEffect)).toBe(true);

    const devicesNodes = expandTree(DevicesStorageSettingsScreen());
    expect(devicesNodes.some((el) => el.type === 'TvFocusScope' && el.props.scope === 'profile-devices-storage')).toBe(true);
    expect(devicesNodes.some((el) => el.props.testID === 'profile-devices-storage-screen-tv-list')).toBe(true);
    expect(devicesNodes.some((el) => el.type === 'ConnectSettingsPanel')).toBe(true);
    expect(devicesNodes.some((el) => el.type === 'StorageCachePanel')).toBe(false);

    const accountNodes = elements(openAccountApp().screen.tree);
    expect(accountNodes.some((el) => el.type === 'TvFocusScope' && el.props.scope === 'profile-account-app')).toBe(true);
    expect(accountNodes.some((el) => el.props.testID === 'profile-account-app-screen-tv-list')).toBe(true);
    expect(accountNodes.find((el) => el.type === 'LanguageSelector')?.props.tvPreferredFocus).toBe(true);
    expect(accountNodes.find((el) => el.type === 'AndroidUpdateCard')?.props.tv).toBe(true);
    expect(accountNodes.some((el) => el.type === 'PrivateSessionTvSetting')).toBe(true);
    for (const hidden of [
      'ProfileAccountDetailsCard', 'ProfileEditForm', 'PasskeysSection', 'GoogleLinkSection',
      'PrivacySettingsPanel', 'ReleaseNotificationsPanel',
    ]) {
      expect(accountNodes.some((el) => el.type === hidden)).toBe(false);
    }
    expect(accountNodes.some((el) => el.props.testID === 'profile-delete')).toBe(false);

    mocks.isFocused = false;
    expect(ProfileSettingsTvFocusEffect({ scope: 'profile-playback' })).toBeNull();
    expect(mocks.useTvFocusReturn).toHaveBeenCalledWith({
      scope: 'profile-playback',
      active: false,
      enabled: true,
    });
  });
});
