import { beforeEach, describe, expect, it, vi } from 'vitest';
import { byTestId, queryByTestId, textContent } from '../../test/render';
import PrivateSessionMarker, { EndPrivateSessionSheet } from './PrivateSessionMarker';
import type { PrivateSessionControl } from './usePrivateSessionControl';

const mocks = vi.hoisted(() => ({
  useState: vi.fn(),
  usePrivateSession: vi.fn(),
  usePrivateSessionControl: vi.fn(),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, default: actual, useState: mocks.useState };
});
vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../ui', async (original) => ({
  ...(await original<typeof import('../ui')>()),
  BottomSheet: 'BottomSheet',
}));
vi.mock('../../player/privateSession', async (original) => ({
  ...(await original<typeof import('../../player/privateSession')>()),
  usePrivateSession: mocks.usePrivateSession,
}));
vi.mock('./usePrivateSessionControl', () => ({
  usePrivateSessionControl: mocks.usePrivateSessionControl,
}));

const FIVE_TWELVE = 5 * 3_600_000 + 12 * 60_000;

function control(overrides: Partial<PrivateSessionControl> = {}): PrivateSessionControl {
  return { supported: true, remainingMs: FIVE_TWELVE, busy: false, error: null, onToggle: vi.fn(), ...overrides };
}

let setConfirming: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  setConfirming = vi.fn();
  mocks.useState.mockImplementation((initial: unknown) => [initial, setConfirming]);
  mocks.usePrivateSessionControl.mockReturnValue(control());
});

describe('PrivateSessionMarker', () => {
  it('Now Playing: the "Privat" pill is a button that opens the end confirm', () => {
    mocks.usePrivateSession.mockReturnValue({ supported: true, remainingMs: FIVE_TWELVE });
    const tree = PrivateSessionMarker({ testID: 'now-playing-private-session' });
    const pill = byTestId(tree, 'now-playing-private-session');
    expect(pill.type).toBe('Pressable');
    expect(pill.props.accessibilityRole).toBe('button');
    expect(pill.props.accessibilityLabel).toBe('Private Sitzung aktiv, endet in 5 Std. 12 Min.');
    expect(textContent(pill)).toContain('Privat');
    // the confirm starts closed and the account state is only refreshed once it opens
    expect(byTestId(tree, 'now-playing-private-session-end').props.visible).toBe(false);
    expect(mocks.usePrivateSessionControl).toHaveBeenCalledWith(false);
    (pill.props.onPress as () => void)();
    expect(setConfirming).toHaveBeenCalledWith(true);
  });

  it('Now Playing: nothing is shown without a private session, and an open confirm closes', () => {
    mocks.usePrivateSession.mockReturnValue({ supported: true, remainingMs: null });
    mocks.useState.mockImplementation(() => [true, setConfirming]);
    const tree = PrivateSessionMarker({ testID: 'now-playing-private-session' });
    expect(queryByTestId(tree, 'now-playing-private-session')).toBeNull();
    expect(setConfirming).toHaveBeenCalledWith(false);
  });

  it('mini player: keeps the plain lock icon, not tappable', () => {
    mocks.usePrivateSession.mockReturnValue({ supported: true, remainingMs: FIVE_TWELVE });
    const tree = PrivateSessionMarker({ testID: 'mini-player-private-session', compact: true });
    const marker = byTestId(tree, 'mini-player-private-session');
    expect(marker.type).toBe('View');
    expect(marker.props.onPress).toBeUndefined();
    expect(textContent(marker)).toEqual([]);
    expect(queryByTestId(tree, 'mini-player-private-session-end')).toBeNull();
    expect(mocks.usePrivateSessionControl).not.toHaveBeenCalled();
  });
});

describe('EndPrivateSessionSheet', () => {
  it('ends the session on confirm and cancels without saving', () => {
    const onToggle = vi.fn();
    const onClose = vi.fn();
    const tree = EndPrivateSessionSheet({
      testID: 'end',
      visible: true,
      remainingMs: FIVE_TWELVE,
      control: control({ onToggle }),
      onClose,
    });
    expect(byTestId(tree, 'end').props.title).toBe('Private Sitzung beenden?');
    expect(textContent(tree).join(' ')).toContain('5 Std. 12 Min.');
    (byTestId(tree, 'end-confirm').props.onPress as () => void)();
    expect(onToggle).toHaveBeenCalledExactlyOnceWith(false);
    (byTestId(tree, 'end-cancel').props.onPress as () => void)();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('locks while ending and shows a failure as an alert', () => {
    const onClose = vi.fn();
    const tree = EndPrivateSessionSheet({
      testID: 'end',
      visible: true,
      remainingMs: FIVE_TWELVE,
      control: control({ busy: true, error: { message: 'Private Sitzung konnte nicht geändert werden.', detail: 'HTTP 500' } }),
      onClose,
    });
    expect(byTestId(tree, 'end-confirm').props.disabled).toBe(true);
    expect(byTestId(tree, 'end-cancel').props.disabled).toBe(true);
    (byTestId(tree, 'end').props.onClose as () => void)();
    expect(onClose).not.toHaveBeenCalled();
    const error = byTestId(tree, 'end-error');
    expect(error.props.accessibilityRole).toBe('alert');
    expect(textContent(error).join('')).toContain('Private Sitzung konnte nicht geändert werden.');
    expect(byTestId(error, 'end-error-detail').props.detail).toBe('HTTP 500');
  });
});
