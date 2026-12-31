import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/error';
import type { PartyState } from '../../api/types';
import { strings } from '../../localization';
import { byTestId, queryByTestId } from '../../test/render';
import { GuestJamEntry } from './GuestJamEntry';

const mocks = vi.hoisted(() => ({
  joinPartyAsGuest: vi.fn(),
  getGuestPartyState: vi.fn(),
  guestSearchTracks: vi.fn(),
  guestAddPartyTrack: vi.fn(),
  guestKaraokeTurn: vi.fn(),
  guestLeaveParty: vi.fn(),
  stateSlots: [] as unknown[],
  stateCursor: 0,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    default: actual,
    useEffect: vi.fn(),
    useRef: <T,>(initial: T) => {
      const index = mocks.stateCursor++;
      if (!(index in mocks.stateSlots)) mocks.stateSlots[index] = { current: initial };
      return mocks.stateSlots[index] as { current: T };
    },
    useState: <T,>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] => {
      const index = mocks.stateCursor++;
      if (!(index in mocks.stateSlots)) {
        mocks.stateSlots[index] = typeof initial === 'function'
          ? (initial as () => T)()
          : initial;
      }
      const setter = (next: T | ((prev: T) => T)) => {
        mocks.stateSlots[index] = typeof next === 'function'
          ? (next as (prev: T) => T)(mocks.stateSlots[index] as T)
          : next;
      };
      return [mocks.stateSlots[index] as T, setter];
    },
  };
});

vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  ActivityIndicator: 'ActivityIndicator',
  Modal: 'Modal',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  TextInput: 'TextInput',
  View: 'View',
}));

vi.mock('../../api/guestParty', () => ({
  joinPartyAsGuest: mocks.joinPartyAsGuest,
  getGuestPartyState: mocks.getGuestPartyState,
  guestSearchTracks: mocks.guestSearchTracks,
  guestAddPartyTrack: mocks.guestAddPartyTrack,
  guestKaraokeTurn: mocks.guestKaraokeTurn,
  guestLeaveParty: mocks.guestLeaveParty,
}));

vi.mock('./GuestKaraoke', () => ({ GuestKaraoke: 'GuestKaraoke' }));

vi.mock('../ui', () => ({
  ActionButton: 'ActionButton',
  AppText: 'AppText',
  Artwork: 'Artwork',
  IconButton: 'IconButton',
  SearchField: 'SearchField',
  TextField: 'TextField',
}));

function renderEntry(serverUrl = 'https://loggerythm.logge.top') {
  mocks.stateCursor = 0;
  return GuestJamEntry({ serverUrl });
}

const sampleParty: PartyState = {
  code: 'ABC123',
  name: 'Friday Jam',
  host_name: 'Logge',
  is_host: false,
  guests_can_control: false,
  current_index: 0,
  is_playing: true,
  position_sec: 12,
  playback_updated_at: '2026-11-25T18:00:00Z',
  playback_changed_by: 'u:1',
  playback_revision: 1,
  ended: false,
  server_time: '2026-11-25T18:00:01Z',
  members: [{ key: 'g:1', name: 'Alex', avatar_url: null, is_host: false, is_guest: true }],
  tracks: [],
  viewer_key: 'g:1',
  viewer_name: 'Alex',
  viewer_is_guest: true,
};

function press(tree: ReturnType<typeof renderEntry>, testID: string) {
  return (byTestId(tree, testID).props.onPress as () => void | Promise<void>)();
}

async function joinGuest(code = 'ABC123', party = sampleParty) {
  mocks.joinPartyAsGuest.mockResolvedValueOnce({
    session: { origin: 'https://loggerythm.logge.top', code, cookieHeader: 'sf_party_guest=sample' },
    state: { ...party, code },
  });
  await press(renderEntry(), 'login-guest-jam');
  const form = renderEntry();
  (byTestId(form, 'guest-jam-code-input').props.onChangeText as (value: string) => void)(code);
  (byTestId(form, 'guest-jam-nickname-input').props.onChangeText as (value: string) => void)('Alex');
  await press(renderEntry(), 'guest-jam-submit');
  return renderEntry();
}

describe('GuestJamEntry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.stateSlots = [];
  });

  it('uses the guest cookie and only the setlist, keeping newer live turns over a late refresh', async () => {
    const karaoke = { revision: 1, queue: [], current: null, songs: [{ track_id: '13', title: 'Moon', artist: 'Test' }] };
    const state = { ...sampleParty, karaoke };
    const guest = await joinGuest('ABC123', state);
    expect(queryByTestId(guest, 'guest-jam-search-input')).toBeNull();
    expect(queryByTestId(guest, 'guest-jam-queue')).toBeNull();
    const props = byTestId(guest, 'guest-jam-karaoke').props;
    mocks.guestKaraokeTurn.mockResolvedValueOnce({ ...state, karaoke: { ...karaoke, revision: 2 } });
    await (props.onAction as (action: string, target: string) => Promise<void>)('request', '13');
    expect(mocks.guestKaraokeTurn).toHaveBeenCalledWith(props.session, 'request', '13');
    expect(mocks.guestAddPartyTrack).not.toHaveBeenCalled();
    mocks.getGuestPartyState.mockResolvedValueOnce(state);
    await press(renderEntry(), 'guest-jam-refresh');
    expect((byTestId(renderEntry(), 'guest-jam-karaoke').props.party as PartyState).karaoke?.revision).toBe(2);
    (props.onLost as (issue: string) => void)('closed');
    expect(queryByTestId(renderEntry(), 'guest-jam-karaoke')).toBeNull();
  });

  it('does not report a kick when its own karaoke leave races the membership stream', async () => {
    const karaoke = { revision: 1, queue: [], current: null, songs: [{ track_id: '13', title: 'Moon', artist: 'Test' }] };
    const state = { ...sampleParty, karaoke };
    const guest = await joinGuest('ABC123', state);
    const props = byTestId(guest, 'guest-jam-karaoke').props;
    mocks.guestLeaveParty.mockImplementationOnce(async () => {
      (props.onState as (latest: PartyState) => void)({ ...state, members: [] });
      (props.onLost as (message: string) => void)('Kicked');
    });
    await press(guest, 'guest-jam-leave');
    (props.onState as (latest: PartyState) => void)(state);
    expect(queryByTestId(renderEntry(), 'guest-jam-error')).toBeNull();
    expect(byTestId(renderEntry(), 'guest-jam-modal').props.visible).toBe(false);
    expect(queryByTestId(renderEntry(), 'guest-jam-karaoke')).toBeNull();
  });

  it.each([401, 403, 404])('clears the queue and allows a new code on an HTTP %i guest refresh', async (status) => {
    const tree = await joinGuest();
    mocks.getGuestPartyState.mockRejectedValueOnce(new ApiError(status, '{}', 'guest unavailable'));
    await press(tree, 'guest-jam-refresh');
    const form = renderEntry();
    expect(queryByTestId(form, 'guest-jam-queue')).toBeNull();
    expect(byTestId(form, 'guest-jam-code-input').props.value).toBe('');
    expect(byTestId(form, 'guest-jam-error').props.children).toBe(
      status === 401 ? strings.party.guestExpiredNotice
        : status === 403 ? strings.party.accessLostNotice : strings.party.unavailableNotice,
    );
    const next = await joinGuest('XYZ456');
    expect(byTestId(next, 'guest-jam-queue')).toBeTruthy();
  });

  it('lets a removed guest leave the stale session when the server rejects the old cookie', async () => {
    const tree = await joinGuest();
    mocks.guestLeaveParty.mockRejectedValueOnce(new ApiError(401, '{}', 'cookie invalid'));
    await press(tree, 'guest-jam-leave');
    const form = renderEntry();
    expect(byTestId(form, 'guest-jam-error').props.children).toBe(strings.party.guestExpiredNotice);
    expect(byTestId(form, 'guest-jam-submit')).toBeTruthy();
  });

  it('keeps a transient failure retryable with an explicit local exit', async () => {
    const tree = await joinGuest();
    mocks.getGuestPartyState.mockRejectedValueOnce(new ApiError(503, '{}', 'busy'));
    await press(tree, 'guest-jam-refresh');
    const stale = renderEntry();
    expect(byTestId(stale, 'guest-jam-queue')).toBeTruthy();
    expect(byTestId(stale, 'guest-jam-error').props.children).toContain('503');
    mocks.getGuestPartyState.mockResolvedValueOnce(sampleParty);
    await press(stale, 'guest-jam-refresh');
    const live = renderEntry();
    expect(queryByTestId(live, 'guest-jam-disconnect')).toBeNull();
    mocks.guestLeaveParty.mockRejectedValueOnce(new ApiError(0, '', 'offline'));
    await press(live, 'guest-jam-leave');
    await press(renderEntry(), 'guest-jam-disconnect');
    const form = renderEntry();
    expect(byTestId(form, 'guest-jam-error').props.children).toBe(strings.party.disconnectedNotice);
    expect(byTestId(form, 'guest-jam-submit')).toBeTruthy();
    expect(mocks.guestLeaveParty).toHaveBeenCalledOnce();
  });

  it('ignores a late refresh when a guest has already left the room', async () => {
    const tree = await joinGuest();
    let resolveRefresh!: (party: PartyState) => void;
    mocks.getGuestPartyState.mockReturnValueOnce(new Promise<PartyState>((resolve) => {
      resolveRefresh = resolve;
    }));
    mocks.guestLeaveParty.mockResolvedValueOnce(undefined);
    // Both events can arrive before React commits the pending state.
    const refresh = press(tree, 'guest-jam-refresh');
    await press(tree, 'guest-jam-leave');
    resolveRefresh(sampleParty);
    await refresh;
    const form = renderEntry();
    expect(queryByTestId(form, 'guest-jam-queue')).toBeNull();
    expect(byTestId(form, 'guest-jam-submit')).toBeTruthy();
  });

  it('validates party code and nickname before hitting the network', async () => {
    let tree = renderEntry();
    (byTestId(tree, 'login-guest-jam').props.onPress as () => void)();
    tree = renderEntry();

    await (byTestId(tree, 'guest-jam-submit').props.onPress as () => Promise<void>)();
    tree = renderEntry();
    expect(byTestId(tree, 'guest-jam-error').props.children).toBe(strings.party.joinInvalidCode);
    expect(mocks.joinPartyAsGuest).not.toHaveBeenCalled();

    (byTestId(tree, 'guest-jam-code-input').props.onChangeText as (v: string) => void)('abc123');
    tree = renderEntry();
    await (byTestId(tree, 'guest-jam-submit').props.onPress as () => Promise<void>)();
    tree = renderEntry();
    expect(byTestId(tree, 'guest-jam-error').props.children).toBe(strings.party.guestNicknameRequired);
    expect(mocks.joinPartyAsGuest).not.toHaveBeenCalled();
  });

  it('joins a Jam as a guest and displays the active queue + leave control', async () => {
    mocks.joinPartyAsGuest.mockResolvedValueOnce({
      session: {
        origin: 'https://loggerythm.logge.top',
        code: 'ABC123',
        cookieHeader: 'sf_party_guest=tok123',
      },
      state: sampleParty,
    });
    let tree = renderEntry();
    (byTestId(tree, 'login-guest-jam').props.onPress as () => void)();
    tree = renderEntry();
    (byTestId(tree, 'guest-jam-code-input').props.onChangeText as (v: string) => void)('abc123');
    (byTestId(tree, 'guest-jam-nickname-input').props.onChangeText as (v: string) => void)('Alex');
    tree = renderEntry();

    await (byTestId(tree, 'guest-jam-submit').props.onPress as () => Promise<void>)();
    tree = renderEntry();

    expect(mocks.joinPartyAsGuest).toHaveBeenCalledWith(
      'ABC123',
      'Alex',
      'https://loggerythm.logge.top',
    );
    expect(byTestId(tree, 'guest-jam-queue')).toBeTruthy();
    expect(byTestId(tree, 'guest-jam-leave')).toBeTruthy();

    // Refreshing an ended Jam clears session/party and surfaces endedNotice.
    mocks.getGuestPartyState.mockResolvedValueOnce({ ...sampleParty, ended: true });
    await (byTestId(tree, 'guest-jam-refresh').props.onPress as () => Promise<void>)();
    tree = renderEntry();
    expect(byTestId(tree, 'guest-jam-error').props.children).toBe(strings.party.endedNotice);
    expect(byTestId(tree, 'guest-jam-submit')).toBeTruthy();
  });

  it('clears an active guest session when serverUrl changes', async () => {
    mocks.joinPartyAsGuest.mockResolvedValueOnce({
      session: {
        origin: 'https://loggerythm.logge.top',
        code: 'ABC123',
        cookieHeader: 'sf_party_guest=tok123',
      },
      state: sampleParty,
    });
    let tree = renderEntry('https://loggerythm.logge.top');
    (byTestId(tree, 'login-guest-jam').props.onPress as () => void)();
    tree = renderEntry('https://loggerythm.logge.top');
    (byTestId(tree, 'guest-jam-code-input').props.onChangeText as (v: string) => void)('abc123');
    (byTestId(tree, 'guest-jam-nickname-input').props.onChangeText as (v: string) => void)('Alex');
    tree = renderEntry('https://loggerythm.logge.top');
    await (byTestId(tree, 'guest-jam-submit').props.onPress as () => Promise<void>)();
    tree = renderEntry('https://loggerythm.logge.top');
    expect(byTestId(tree, 'guest-jam-queue')).toBeTruthy();

    // Switching server URL clears the session bound to the previous server.
    renderEntry('https://other.example.test');
    tree = renderEntry('https://other.example.test');
    expect(byTestId(tree, 'guest-jam-submit')).toBeTruthy();
  });
});
