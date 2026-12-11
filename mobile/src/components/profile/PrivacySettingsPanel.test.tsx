import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackSettingsUpdate } from '../../api/endpoints';
import type { DiagnosticEventsDeleted, PlaybackSettings } from '../../api/types';
import { strings } from '../../localization';
import { byTestId, elements, queryByTestId, textContent } from '../../test/render';
import PrivacySettingsPanel, {
  diagnosticsDeletedNotice,
  PrivacyNotAppliedError,
  PrivacySettingsPanelView,
  privacySavedNotice,
  type PrivacySettingsPanelViewProps,
} from './PrivacySettingsPanel';

const mocks = vi.hoisted(() => ({
  useState: vi.fn(),
  useEffect: vi.fn(),
  useMutation: vi.fn(),
  useQuery: vi.fn(),
  setQueryData: vi.fn(),
  announce: vi.fn(),
  captureSessionGuard: vi.fn(),
  updatePlaybackSettings: vi.fn(),
  deleteDiagnosticEvents: vi.fn(),
  deleteDiagnosticsEverywhere: vi.fn(),
  applyNativeDiagnosticsConsent: vi.fn(),
  syncNativePlaybackSettings: vi.fn(),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, default: actual, useState: mocks.useState, useEffect: mocks.useEffect };
});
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
vi.mock('@tanstack/react-query', () => ({
  useMutation: mocks.useMutation,
  useQuery: mocks.useQuery,
  useQueryClient: () => ({ setQueryData: mocks.setQueryData }),
}));
vi.mock('../../api/client', () => ({ captureSessionGuard: mocks.captureSessionGuard }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 7 } }) }));
vi.mock('../../config', () => ({ getCurrentApiBase: () => 'https://music.example.test' }));
vi.mock('../../data', () => ({
  musicCacheScope: (origin: string, userId: number) => `${origin}#${userId}`,
  musicQueries: { playbackSettings: (scope: string) => ({ queryKey: ['settings', scope] }) },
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
  mocks.useState.mockImplementation((initial: unknown) => [initial, vi.fn()]);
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
    expect(byTestId(tree, 'profile-share-activity-toggle').props.value).toBe(true);
    expect(byTestId(tree, 'profile-privacy-transitions-toggle').props.value).toBe(false);
    expect(byTestId(tree, 'profile-privacy-audio-performance-toggle').props.value).toBe(true);
    expect(byTestId(tree, 'profile-privacy-include-tracks-toggle').props.value).toBe(false);
    expect(byTestId(tree, 'profile-privacy-transitions-toggle').props.accessibilityLabel).toBe(
      'Übergangs-Diagnose senden',
    );
  });

  it('puts the private session right after its permanent counterpart "Höraktivität teilen"', () => {
    const { tree } = render();
    const order = elements(tree).flatMap((el) => {
      if (el.type === 'PrivateSessionSetting') return ['private-session'];
      if (el.type !== 'Switch') return [];
      if (el.props.testID === 'profile-share-activity-toggle') return ['share-activity'];
      if (el.props.testID === 'profile-privacy-transitions-toggle') return ['transitions'];
      return [];
    });
    expect(order).toEqual(['share-activity', 'private-session', 'transitions']);
  });

  it('saves listening activity on the same field as before and diagnostics as a partial privacy patch', () => {
    const onUpdate = vi.fn();
    const { tree } = render({ onUpdate });
    const toggle = (testID: string, next: boolean) =>
      (byTestId(tree, testID).props.onValueChange as (value: boolean) => void)(next);

    toggle('profile-share-activity-toggle', false);
    toggle('profile-privacy-transitions-toggle', true);
    toggle('profile-privacy-audio-performance-toggle', false);
    toggle('profile-privacy-include-tracks-toggle', true);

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
    expect(byTestId(tree, 'profile-share-activity-toggle').props.value).toBe(true);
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

interface MutationOptions<TVariables, TData> {
  mutationFn: (variables: TVariables) => Promise<TData>;
  onMutate: (variables: TVariables) => void;
  onSuccess: (data: TData, variables: TVariables) => void;
  onError: (error: unknown) => void;
}

/** Calls the container as a function with its hooks mocked and captures the hook arguments. */
function renderContainer(data: PlaybackSettings | undefined = withPrivacy) {
  const setters: ReturnType<typeof vi.fn>[] = [];
  mocks.useState.mockImplementation((initial: unknown) => {
    const setter = vi.fn();
    setters.push(setter);
    return [initial, setter];
  });
  const effects: (() => void)[] = [];
  mocks.useEffect.mockImplementation((effect: () => void) => {
    effects.push(effect);
  });
  const mutations: unknown[] = [];
  mocks.useMutation.mockImplementation((options: unknown) => {
    mutations.push(options);
    return { isPending: false, mutate: vi.fn() };
  });
  mocks.useQuery.mockReturnValue({ data, isPending: false, isError: false, refetch: vi.fn() });
  const tree = PrivacySettingsPanel();
  // useState order in the container: notice, saveError, confirmingDelete, deleteError
  const [setNotice, setSaveError, setConfirmingDelete, setDeleteError] = setters;
  return {
    tree,
    effects,
    save: mutations[0] as MutationOptions<PlaybackSettingsUpdate, PlaybackSettings>,
    deletion: mutations[1] as MutationOptions<void, DiagnosticEventsDeleted>,
    setNotice: setNotice!,
    setSaveError: setSaveError!,
    setConfirmingDelete: setConfirmingDelete!,
    setDeleteError: setDeleteError!,
  };
}

const savedOff: PlaybackSettings = {
  ...withPrivacy,
  privacy: { ...withPrivacy.privacy!, diagnostics_audio_performance: false },
};

describe('PrivacySettingsPanel (container)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.captureSessionGuard.mockResolvedValue(() => true);
    mocks.updatePlaybackSettings.mockResolvedValue(savedOff);
    mocks.applyNativeDiagnosticsConsent.mockResolvedValue(undefined);
    mocks.syncNativePlaybackSettings.mockResolvedValue(undefined);
  });

  it('pushes the loaded account settings to native', () => {
    const { effects } = renderContainer();
    effects.forEach((effect) => effect());
    expect(mocks.syncNativePlaybackSettings).toHaveBeenCalledExactlyOnceWith(withPrivacy);
  });

  it('a diagnostics toggle saves, writes the cache and reports success only after native applied it', async () => {
    const { save, setNotice } = renderContainer();
    const patch = { privacy: { diagnostics_audio_performance: false } };
    await expect(save.mutationFn(patch)).resolves.toBe(savedOff);
    expect(mocks.captureSessionGuard.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.updatePlaybackSettings.mock.invocationCallOrder[0]!,
    );
    expect(mocks.updatePlaybackSettings).toHaveBeenCalledExactlyOnceWith(patch);
    expect(mocks.setQueryData).toHaveBeenCalledExactlyOnceWith(['settings', 'https://music.example.test#7'], savedOff);
    expect(mocks.applyNativeDiagnosticsConsent).toHaveBeenCalledExactlyOnceWith(savedOff, expect.any(Function));
    save.onSuccess(savedOff, patch);
    expect(setNotice).toHaveBeenLastCalledWith('Audio-Leistungsdaten sind aus; gesendete Daten wurden gelöscht.');
    expect(mocks.announce).toHaveBeenCalledWith('Audio-Leistungsdaten sind aus; gesendete Daten wurden gelöscht.');
  });

  it('listening activity needs no native consent push', async () => {
    const { save } = renderContainer();
    await save.mutationFn({ share_listening_activity: false });
    expect(mocks.applyNativeDiagnosticsConsent).not.toHaveBeenCalled();
    expect(mocks.setQueryData).toHaveBeenCalledOnce();
  });

  it('saved on the server but not applied natively: the cache follows the server, the error is shown and logged', async () => {
    const { save, setSaveError, setNotice } = renderContainer();
    const reason = new Error('consent.json cannot be written');
    mocks.applyNativeDiagnosticsConsent.mockRejectedValueOnce(reason);
    const failure = await save.mutationFn({ privacy: { diagnostics_audio_performance: false } }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(PrivacyNotAppliedError);
    expect((failure as Error).message).toContain('consent.json cannot be written');
    expect(mocks.setQueryData).toHaveBeenCalledOnce();
    save.onError(failure);
    expect(setSaveError).toHaveBeenLastCalledWith('Auf dem Server gespeichert, aber auf diesem Gerät nicht übernommen.');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('not applied on this device'), reason);
    expect(setNotice).not.toHaveBeenCalledWith(expect.stringContaining('gelöscht'));
  });

  it('a failed save is logged and shown, and nothing is applied', async () => {
    const { save, setSaveError } = renderContainer();
    const failure = new Error('HTTP 500');
    mocks.updatePlaybackSettings.mockRejectedValueOnce(failure);
    await expect(save.mutationFn({ privacy: { diagnostics_transitions: true } })).rejects.toBe(failure);
    expect(mocks.setQueryData).not.toHaveBeenCalled();
    expect(mocks.applyNativeDiagnosticsConsent).not.toHaveBeenCalled();
    save.onError(failure);
    expect(setSaveError).toHaveBeenLastCalledWith('Einstellung konnte nicht gespeichert werden.');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Saving a privacy setting failed'), failure);
  });

  it('never applies an answer that arrives after the account signed out or changed', async () => {
    const { save } = renderContainer();
    let current = true;
    mocks.captureSessionGuard.mockResolvedValueOnce(() => current);
    mocks.updatePlaybackSettings.mockImplementationOnce(async () => {
      current = false;
      return savedOff;
    });
    await expect(save.mutationFn({ privacy: { diagnostics_transitions: true } })).rejects.toThrow(/signed out or changed/);
    expect(mocks.setQueryData).not.toHaveBeenCalled();
    expect(mocks.applyNativeDiagnosticsConsent).not.toHaveBeenCalled();
  });

  it('"Diagnosedaten löschen" runs through the held uploader and closes the sheet only on success', async () => {
    const { deletion, setConfirmingDelete, setNotice } = renderContainer();
    mocks.deleteDiagnosticsEverywhere.mockImplementationOnce(async (deleteOnServer: () => Promise<unknown>) =>
      deleteOnServer(),
    );
    mocks.deleteDiagnosticEvents.mockResolvedValueOnce({ deleted: 4 });
    await expect(deletion.mutationFn()).resolves.toEqual({ deleted: 4 });
    expect(mocks.deleteDiagnosticsEverywhere).toHaveBeenCalledOnce();
    expect(mocks.deleteDiagnosticEvents).toHaveBeenCalledOnce();
    deletion.onSuccess({ deleted: 4 });
    expect(setConfirmingDelete).toHaveBeenCalledWith(false);
    expect(setNotice).toHaveBeenLastCalledWith('4 Diagnoseereignisse gelöscht.');
  });

  it('a failed deletion keeps the sheet open, shows the error and logs it; the server is not asked after a failed local clear', async () => {
    const { deletion, setConfirmingDelete, setDeleteError } = renderContainer();
    const failure = new Error('outbox not deletable');
    // the real deleteDiagnosticsEverywhere rejects before calling deleteOnServer (diagnosticsRuntime.test)
    mocks.deleteDiagnosticsEverywhere.mockRejectedValueOnce(failure);
    await expect(deletion.mutationFn()).rejects.toBe(failure);
    expect(mocks.deleteDiagnosticEvents).not.toHaveBeenCalled();
    deletion.onError(failure);
    expect(setConfirmingDelete).not.toHaveBeenCalled();
    expect(setDeleteError).toHaveBeenLastCalledWith('Diagnosedaten konnten nicht gelöscht werden.');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Deleting diagnostics data failed'), failure);
  });
});
