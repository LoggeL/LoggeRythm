import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackSettings } from '../../api/types';
import { strings } from '../../localization';
import { mount, type MountedScreen } from '../../test/mount';
import { byTestId, elements, pressSwitch, queryByTestId, switchState, textContent } from '../../test/render';
import PrivacySettingsPanel, {
  diagnosticsDeletedNotice,
  PrivacySettingsPanelView,
  privacySavedNotice,
  type PrivacySettingsPanelViewProps,
} from './PrivacySettingsPanel';

const mocks = vi.hoisted(() => ({
  getPlaybackSettings: vi.fn(),
  announce: vi.fn(),
  captureSessionGuard: vi.fn(),
  updatePlaybackSettings: vi.fn(),
  deleteDiagnosticEvents: vi.fn(),
  deleteDiagnosticsEverywhere: vi.fn(),
  applyNativeDiagnosticsConsent: vi.fn(),
  syncNativePlaybackSettings: vi.fn(),
}));

vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: mocks.announce },
  Modal: 'Modal',
  Pressable: 'Pressable',
  ActivityIndicator: 'ActivityIndicator',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Switch: 'Switch',
  Text: 'Text',
  View: 'View',
}));
vi.mock('../../api/client', () => ({ captureSessionGuard: mocks.captureSessionGuard }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 7 } }) }));
vi.mock('../../config', () => ({ getCurrentApiBase: () => 'https://music.example.test' }));
vi.mock('../../data', () => ({
  musicCacheScope: (origin: string, userId: number) => `${origin}#${userId}`,
  musicQueries: { playbackSettings: (scope: string) => ({ queryKey: ['settings', scope], queryFn: mocks.getPlaybackSettings }) },
  musicRepository: {
    updatePlaybackSettings: mocks.updatePlaybackSettings,
    deleteDiagnosticEvents: mocks.deleteDiagnosticEvents,
  },
  queryKeys: { profile: { settings: (scope: string) => ['settings', scope] } },
}));
vi.mock('../../diagnostics/diagnosticsRuntime', () => ({
  deleteDiagnosticsEverywhere: mocks.deleteDiagnosticsEverywhere,
}));
vi.mock('../../player/playbackSettingsSync', () => ({
  applyNativeDiagnosticsConsent: mocks.applyNativeDiagnosticsConsent,
  syncNativePlaybackSettings: mocks.syncNativePlaybackSettings,
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('./PrivateSessionSetting', () => ({ default: 'PrivateSessionSetting' }));
vi.mock('../ui', async (original) => ({
  ...(await original<typeof import('../ui')>()),
  BottomSheet: 'BottomSheet',
  Skeleton: 'Skeleton',
}));

const withPrivacy: PlaybackSettings = {
  crossfade_enabled: false,
  crossfade_duration_sec: 0,
  share_listening_activity: true,
  listening_activity_audience: 'mutual_follows',
  privacy: {
    share_listening_activity: true,
    diagnostics_transitions: false,
    diagnostics_audio_performance: true,
    diagnostics_include_tracks: false,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
});

function render(overrides: Partial<PrivacySettingsPanelViewProps> = {}) {
  const props: PrivacySettingsPanelViewProps = {
    settings: withPrivacy,
    isPending: false,
    isError: false,
    saving: false,
    notice: null,
    saveError: null,
    onRetry: vi.fn(),
    onUpdate: vi.fn(),
    confirmingDelete: false,
    deleting: false,
    deleteError: null,
    onOpenDelete: vi.fn(),
    onCloseDelete: vi.fn(),
    onConfirmDelete: vi.fn(),
    ...overrides,
  };
  return { props, tree: PrivacySettingsPanelView(props) };
}

describe('PrivacySettingsPanelView', () => {
  it('shows the four toggles with the web wording and the account state', () => {
    const { tree } = render();
    const text = textContent(tree);
    expect(text).toContain('Privatsphäre');
    expect(text).toContain('Höraktivität teilen');
    expect(text.join(' ')).toContain('gegenseitig folgen');
    expect(byTestId(tree, 'profile-share-activity-toggle').props.accessibilityHint).toContain('Gerätenamen');
    expect(text).toContain('Übergangs-Diagnose senden');
    expect(text).toContain('Audio-Leistungsdaten senden');
    expect(text).toContain('Titel in Diagnosedaten nennen');
    expect(text).toContain(
      'Alles ist standardmäßig aus. Diagnosedaten sieht nur der Betreiber, sie werden nach 90 Tagen gelöscht.',
    );
    expect(switchState(tree, 'profile-share-activity-toggle').checked).toBe(true);
    expect(switchState(tree, 'profile-privacy-transitions-toggle').checked).toBe(false);
    expect(switchState(tree, 'profile-privacy-audio-performance-toggle').checked).toBe(true);
    expect(switchState(tree, 'profile-privacy-include-tracks-toggle').checked).toBe(false);
    expect(byTestId(tree, 'profile-privacy-transitions-toggle').props.accessibilityLabel).toBe(
      'Übergangs-Diagnose senden',
    );
  });

  it('says that the privacy settings, not the playback settings, failed to load', () => {
    const { tree, props } = render({ settings: undefined, isError: true });
    expect(textContent(byTestId(tree, 'profile-privacy-error')))
      .toContain('Privatsphäre-Einstellungen konnten nicht geladen werden.');
    (byTestId(tree, 'profile-privacy-retry').props.onPress as () => void)();
    expect(props.onRetry).toHaveBeenCalledOnce();
  });

  it('puts the private session right after its permanent counterpart "Höraktivität teilen"', () => {
    const { tree } = render();
    const order = elements(tree).flatMap((el) => {
      if (el.type === 'PrivateSessionSetting') return ['private-session'];
      if (el.props.accessibilityRole !== 'switch') return [];
      if (el.props.testID === 'profile-share-activity-toggle') return ['share-activity'];
      if (el.props.testID === 'profile-privacy-transitions-toggle') return ['transitions'];
      return [];
    });
    expect(order).toEqual(['share-activity', 'private-session', 'transitions']);
  });

  it('saves listening activity on the same field as before and diagnostics as a partial privacy patch', () => {
    const onUpdate = vi.fn();
    const { tree } = render({ onUpdate });

    pressSwitch(tree, 'profile-share-activity-toggle');
    pressSwitch(tree, 'profile-privacy-transitions-toggle');
    pressSwitch(tree, 'profile-privacy-audio-performance-toggle');
    pressSwitch(tree, 'profile-privacy-include-tracks-toggle');

    expect(onUpdate.mock.calls).toEqual([
      [{ share_listening_activity: false }],
      [{ privacy: { diagnostics_transitions: true } }],
      [{ privacy: { diagnostics_audio_performance: false } }],
      [{ privacy: { diagnostics_include_tracks: true } }],
    ]);
  });

  it('hides diagnostics on a server without privacy but keeps listening activity', () => {
    const { tree } = render({
      settings: { crossfade_enabled: false, crossfade_duration_sec: 0, share_listening_activity: true },
    });
    expect(switchState(tree, 'profile-share-activity-toggle').checked).toBe(true);
    expect(textContent(tree).join(' ')).toContain('alle freigeschalteten Konten');
    expect(textContent(tree).join(' ')).not.toContain('gegenseitig folgen');
    expect(queryByTestId(tree, 'profile-privacy-transitions-toggle')).toBeNull();
    expect(queryByTestId(tree, 'profile-privacy-delete')).toBeNull();
  });

  it('disables every toggle while saving and surfaces save errors as alerts', () => {
    const { tree } = render({ saving: true, saveError: strings.profile.privacy.saveFailed });
    for (const id of [
      'profile-share-activity-toggle',
      'profile-privacy-transitions-toggle',
      'profile-privacy-audio-performance-toggle',
      'profile-privacy-include-tracks-toggle',
    ]) {
      expect(byTestId(tree, id).props.disabled).toBe(true);
    }
    const error = byTestId(tree, 'profile-privacy-save-error');
    expect(error.props.accessibilityRole).toBe('alert');
    expect(textContent(error)).toEqual(['Einstellung konnte nicht gespeichert werden.']);
  });

  it('asks before deleting diagnostics data and locks the sheet while deleting', () => {
    const closed = render();
    // the row heading names what is stored; only the button says "löschen"
    expect(textContent(closed.tree)).toContain('Gespeicherte Diagnosedaten');
    expect(textContent(byTestId(closed.tree, 'profile-privacy-delete'))).toContain('Diagnosedaten löschen');
    (byTestId(closed.tree, 'profile-privacy-delete').props.onPress as () => void)();
    expect(closed.props.onOpenDelete).toHaveBeenCalledOnce();
    expect(byTestId(closed.tree, 'profile-privacy-delete-confirmation').props.visible).toBe(false);

    const open = render({ confirmingDelete: true });
    const sheet = byTestId(open.tree, 'profile-privacy-delete-confirmation');
    expect(sheet.props.visible).toBe(true);
    expect(sheet.props.title).toBe('Diagnosedaten löschen?');
    expect(textContent(sheet)).toContain(
      'Alle Diagnoseereignisse, die deine Android-App an den Server gesendet hat, werden endgültig gelöscht. Deine Einstellungen bleiben unverändert.',
    );
    (byTestId(open.tree, 'profile-privacy-delete-confirm').props.onPress as () => void)();
    expect(open.props.onConfirmDelete).toHaveBeenCalledOnce();
    (byTestId(open.tree, 'profile-privacy-delete-cancel').props.onPress as () => void)();
    expect(open.props.onCloseDelete).toHaveBeenCalledOnce();

    const deleting = render({ confirmingDelete: true, deleting: true, deleteError: 'kaputt' });
    expect(byTestId(deleting.tree, 'profile-privacy-delete-confirm').props.disabled).toBe(true);
    expect(byTestId(deleting.tree, 'profile-privacy-delete-cancel').props.disabled).toBe(true);
    (byTestId(deleting.tree, 'profile-privacy-delete-confirmation').props.onClose as () => void)();
    expect(deleting.props.onCloseDelete).not.toHaveBeenCalled();
    expect(byTestId(deleting.tree, 'profile-privacy-delete-error').props.accessibilityRole).toBe('alert');
  });

  it('confirms saved changes and deletions in the web wording', () => {
    expect(privacySavedNotice({ privacy: { diagnostics_transitions: false } }, withPrivacy)).toBe(
      'Übergangs-Diagnose ist aus; gesendete Daten wurden gelöscht.',
    );
    expect(privacySavedNotice({ privacy: { diagnostics_audio_performance: true } }, withPrivacy)).toBe(
      'Audio-Leistungsdaten werden gesendet.',
    );
    expect(privacySavedNotice({ privacy: { diagnostics_include_tracks: false } }, withPrivacy)).toBe(
      'Diagnosedaten nennen keine Titel mehr.',
    );
    expect(privacySavedNotice({ share_listening_activity: true }, withPrivacy)).toBe(
      'Teilen der Höraktivität ist aktiviert.',
    );
    expect(() =>
      privacySavedNotice(
        { privacy: { diagnostics_transitions: true } },
        { crossfade_enabled: false, crossfade_duration_sec: 0 },
      ),
    ).toThrow(/without the privacy settings/);
    expect(diagnosticsDeletedNotice({ deleted: 0 })).toBe('Es waren keine Diagnosedaten gespeichert.');
    expect(diagnosticsDeletedNotice({ deleted: 1 })).toBe('1 Diagnoseereignis gelöscht.');
    expect(diagnosticsDeletedNotice({ deleted: 12 })).toBe('12 Diagnoseereignisse gelöscht.');
  });
});

const savedOff: PlaybackSettings = {
  ...withPrivacy,
  privacy: { ...withPrivacy.privacy!, diagnostics_audio_performance: false },
};
const AUDIO = 'profile-privacy-audio-performance-toggle';
const DELETE_SHEET = 'profile-privacy-delete-confirmation';

describe('PrivacySettingsPanel (container)', () => {
  let client: QueryClient;
  let screen: MountedScreen;

  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.getPlaybackSettings.mockResolvedValue(withPrivacy);
    mocks.captureSessionGuard.mockResolvedValue(() => true);
    mocks.updatePlaybackSettings.mockResolvedValue(savedOff);
    mocks.applyNativeDiagnosticsConsent.mockResolvedValue(undefined);
    mocks.syncNativePlaybackSettings.mockResolvedValue(undefined);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    screen = mount(<QueryClientProvider client={client}><PrivacySettingsPanel /></QueryClientProvider>);
    await screen.settle();
  });
  afterEach(() => {
    screen.unmount();
    client.clear();
  });

  const toggle = async (testID: string) => {
    pressSwitch(screen.tree, testID);
    await screen.settle();
  };
  const press = (testID: string) => (byTestId(screen.tree, testID).props.onPress as () => void)();
  const said = (testID: string) => {
    const line = queryByTestId(screen.tree, testID);
    return line === null ? null : textContent(line).join(' ');
  };

  it('pushes the loaded account settings to native', () => {
    expect(mocks.syncNativePlaybackSettings).toHaveBeenCalledExactlyOnceWith(withPrivacy);
  });

  it('a diagnostics toggle saves and reports success only after native applied it', async () => {
    let applied!: () => void;
    mocks.applyNativeDiagnosticsConsent.mockImplementationOnce(() => new Promise<void>((done) => { applied = done; }));
    await toggle(AUDIO);
    expect(mocks.updatePlaybackSettings)
      .toHaveBeenCalledExactlyOnceWith({ privacy: { diagnostics_audio_performance: false } });
    expect(mocks.captureSessionGuard.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.updatePlaybackSettings.mock.invocationCallOrder[0]!,
    );
    expect(mocks.applyNativeDiagnosticsConsent).toHaveBeenCalledExactlyOnceWith(savedOff, expect.any(Function));
    expect(said('profile-privacy-notice')).toBeNull();

    applied();
    await screen.settle();
    const notice = 'Audio-Leistungsdaten sind aus; gesendete Daten wurden gelöscht.';
    expect(switchState(screen.tree, AUDIO).checked).toBe(false);
    expect(said('profile-privacy-notice')).toBe(notice);
    expect(mocks.announce).toHaveBeenCalledWith(notice);
  });

  it('listening activity needs no native consent push', async () => {
    mocks.updatePlaybackSettings.mockResolvedValue({ ...withPrivacy, share_listening_activity: false });
    await toggle('profile-share-activity-toggle');
    expect(mocks.updatePlaybackSettings).toHaveBeenCalledExactlyOnceWith({ share_listening_activity: false });
    expect(mocks.applyNativeDiagnosticsConsent).not.toHaveBeenCalled();
    expect(said('profile-privacy-notice')).not.toBeNull();
  });

  it('saved on the server but not applied natively: the switch follows the server, the error is shown and logged', async () => {
    const reason = new Error('consent.json cannot be written');
    mocks.applyNativeDiagnosticsConsent.mockRejectedValueOnce(reason);
    await toggle(AUDIO);
    expect(switchState(screen.tree, AUDIO).checked).toBe(false);
    expect(said('profile-privacy-save-error'))
      .toBe('Auf dem Server gespeichert, aber auf diesem Gerät nicht übernommen.');
    expect(said('profile-privacy-notice')).toBeNull();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('not applied on this device'), reason);
  });

  it('a failed save is logged and shown, and nothing is applied', async () => {
    const failure = new Error('HTTP 500');
    mocks.updatePlaybackSettings.mockRejectedValueOnce(failure);
    await toggle(AUDIO);
    expect(switchState(screen.tree, AUDIO).checked).toBe(true);
    expect(mocks.applyNativeDiagnosticsConsent).not.toHaveBeenCalled();
    expect(said('profile-privacy-save-error')).toBe('Einstellung konnte nicht gespeichert werden.');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Saving a privacy setting failed'), failure);

    // The next try takes the old error away.
    await toggle(AUDIO);
    expect(said('profile-privacy-save-error')).toBeNull();
  });

  it('never applies an answer that arrives after the account signed out or changed', async () => {
    let current = true;
    mocks.captureSessionGuard.mockResolvedValueOnce(() => current);
    mocks.updatePlaybackSettings.mockImplementationOnce(async () => {
      current = false;
      return savedOff;
    });
    await toggle(AUDIO);
    expect(switchState(screen.tree, AUDIO).checked).toBe(true);
    expect(mocks.applyNativeDiagnosticsConsent).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ message: expect.stringMatching(/signed out or changed/) }),
    );
  });

  it('"Diagnosedaten löschen" runs through the held uploader and closes the sheet only on success', async () => {
    let deleted!: (result: { deleted: number }) => void;
    mocks.deleteDiagnosticsEverywhere.mockImplementationOnce(async (deleteOnServer: () => Promise<unknown>) =>
      deleteOnServer(),
    );
    mocks.deleteDiagnosticEvents.mockImplementationOnce(() => new Promise((done) => { deleted = done; }));
    press('profile-privacy-delete');
    expect(byTestId(screen.tree, DELETE_SHEET).props.visible).toBe(true);
    expect(mocks.deleteDiagnosticsEverywhere).not.toHaveBeenCalled();
    press('profile-privacy-delete-confirm');
    await screen.settle();
    expect(mocks.deleteDiagnosticEvents).toHaveBeenCalledOnce();
    expect(byTestId(screen.tree, DELETE_SHEET).props.visible).toBe(true);

    deleted({ deleted: 4 });
    await screen.settle();
    expect(byTestId(screen.tree, DELETE_SHEET).props.visible).toBe(false);
    expect(said('profile-privacy-notice')).toBe('4 Diagnoseereignisse gelöscht.');
  });

  it('a failed deletion keeps the sheet open, shows the error and logs it', async () => {
    const failure = new Error('outbox not deletable');
    // the real deleteDiagnosticsEverywhere rejects before calling deleteOnServer (diagnosticsRuntime.test)
    mocks.deleteDiagnosticsEverywhere.mockRejectedValueOnce(failure);
    press('profile-privacy-delete');
    press('profile-privacy-delete-confirm');
    await screen.settle();
    expect(mocks.deleteDiagnosticEvents).not.toHaveBeenCalled();
    expect(byTestId(screen.tree, DELETE_SHEET).props.visible).toBe(true);
    expect(said('profile-privacy-delete-error')).toBe('Diagnosedaten konnten nicht gelöscht werden.');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Deleting diagnostics data failed'), failure);

    // Asking again starts without the old error.
    press('profile-privacy-delete-cancel');
    press('profile-privacy-delete');
    expect(said('profile-privacy-delete-error')).toBeNull();
  });
});
