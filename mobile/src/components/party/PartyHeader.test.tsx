import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PartyState } from '../../api/types';
import { strings } from '../../localization';
import { wave2Strings } from '../../localization/wave2Strings';
import { byTestId, byType, queryByTestId, textContent, type TestElement } from '../../test/render';
import { ActionButton } from '../ui';
import { PartyHeader, PartyNoticeStack } from './PartyParts';

const mocks = vi.hoisted(() => ({
  useState: vi.fn(),
  setState: vi.fn(),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, default: actual, useState: mocks.useState };
});
vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Animated: {
    Value: class MockAnimatedValue {
      constructor(public value: number) {}
      interpolate = () => 0;
    },
    View: 'Animated.View',
    loop: () => ({ start: vi.fn(), stop: vi.fn() }),
    sequence: () => ({}),
    timing: () => ({}),
  },
  Easing: { inOut: () => () => 0, sin: () => 0 },
  Image: 'Image',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
  Switch: 'Switch',
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));
vi.mock('../ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('../ui')>(),
  Artwork: 'Artwork',
  BottomSheet: 'BottomSheet',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../../hooks/useReducedMotion', () => ({
  useReducedMotion: () => true,
  getReducedMotionSnapshot: () => true,
}));
vi.mock('../../tv', () => ({ isTvMode: () => false }));

const party = (overrides: Partial<PartyState> = {}): PartyState => ({
  code: 'ABC123',
  name: 'Friday',
  host_name: 'Host',
  is_host: true,
  current_index: 0,
  is_playing: true,
  position_sec: 0,
  playback_updated_at: null,
  server_time: '2026-11-24T00:00:00Z',
  guests_can_control: false,
  auto_dj: false,
  playback_changed_by: 'u:1',
  playback_revision: 1,
  ended: false,
  members: [{ key: 'u:1', name: 'Host', avatar_url: null, is_guest: false, is_host: true }],
  tracks: [{
    id: 1,
    deezer_id: '10',
    title: 'Song',
    artist: 'Artist',
    artist_id: '1',
    artists: [],
    album: '',
    album_id: '',
    cover: '',
    duration_sec: 100,
    added_by: 'Host',
    added_by_member: 'u:1',
    added_by_avatar_url: null,
    is_stored: true,
    load_state: 'ready',
    load_error: null,
  }],
  viewer_key: 'u:1',
  viewer_name: 'Host',
  viewer_is_guest: false,
  ...overrides,
});

const allHandlers = () => ({
  onShare: vi.fn(),
  onLeave: vi.fn(),
  onEnd: vi.fn(),
  onRename: vi.fn(),
  onToggleGuestsCanControl: vi.fn(),
  onToggleAutoDj: vi.fn(),
  onFillAutoDj: vi.fn(),
  onSaveAsPlaylist: vi.fn(),
  onOpenKiosk: vi.fn(),
  onToggleControlOnly: vi.fn(),
});

const sheetOf = (tree: unknown): TestElement => {
  const sheets = byType(tree as never, 'BottomSheet');
  expect(sheets).toHaveLength(1);
  return sheets[0];
};

/** Elements outside the ⋯ menu sheet, i.e. what the header shows directly. */
const visibleOutsideSheet = (node: React.ReactNode): TestElement[] => {
  if (Array.isArray(node)) return node.flatMap(visibleOutsideSheet);
  if (node === null || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as TestElement;
  if (element.type === 'BottomSheet') return [];
  if (typeof element.type === 'function') {
    const rendered = (element.type as (props: typeof element.props) => React.ReactNode)(element.props);
    return [element, ...visibleOutsideSheet(rendered)];
  }
  return [element, ...visibleOutsideSheet(element.props.children)];
};

const visibleTestIds = (tree: React.ReactNode) =>
  visibleOutsideSheet(tree)
    .filter((element) => typeof element.type !== 'function')
    .map((element) => element.props.testID)
    .filter((id): id is string => typeof id === 'string');

beforeEach(() => {
  mocks.setState.mockReset();
  mocks.useState.mockReset();
  mocks.useState.mockImplementation((initial: unknown) => [
    typeof initial === 'function' ? (initial as () => unknown)() : initial,
    mocks.setState,
  ]);
});

describe('PartyHeader', () => {
  it('has no share button or selectable code on TV and starts on the menu when asked to', () => {
    const { onShare, onRename, onSaveAsPlaylist, ...handlers } = allHandlers();
    const tree = PartyHeader({
      party: party(), phase: 'live', leaving: false, locked: false,
      ...handlers, onShare, tv: true, preferredFocus: true,
    });

    const visible = visibleTestIds(tree);
    expect(visible).toEqual(expect.arrayContaining(['party-code', 'party-menu-open', 'party-end']));
    expect(visible).not.toContain('party-share');
    expect(visible).not.toContain('party-avatar-stack');
    expect(byTestId(tree, 'party-code').props.selectable).toBe(false);
    expect(byTestId(tree, 'party-menu-open').props.hasTVPreferredFocus).toBe(true);
    expect(queryByTestId(tree, 'party-rename-open')).toBeNull();
    expect(queryByTestId(tree, 'party-save-playlist')).toBeNull();
  });

  it('shows the host only code, share, the ⋯ menu and "Jam beenden"; the rest lives in the menu', () => {
    const tree = PartyHeader({ party: party(), phase: 'live', leaving: false, locked: false, ...allHandlers() });

    const visible = visibleTestIds(tree);
    expect(visible).toEqual(expect.arrayContaining(['party-code', 'party-share', 'party-menu-open', 'party-end']));
    for (const moved of [
      'party-leave',
      'party-open-kiosk',
      'party-save-playlist',
      'party-fill-auto-dj',
      'party-guests-control-toggle',
      'party-auto-dj-toggle',
      'party-rename-open',
    ]) {
      expect(visible).not.toContain(moved);
      expect(queryByTestId(sheetOf(tree), moved)).not.toBeNull();
    }
    expect(visibleOutsideSheet(tree).filter((element) => element.type === ActionButton)).toHaveLength(1);
    expect(textContent(byTestId(tree, 'party-end'))).toContain(strings.party.endJam);
  });

  it('gives a guest "Jam verlassen" as the one action and listen mode in the menu', () => {
    const handlers = allHandlers();
    const tree = PartyHeader({
      party: party({ is_host: false, viewer_key: 'u:2' }),
      phase: 'live',
      leaving: false,
      locked: false,
      ...handlers,
      onEnd: undefined,
    });

    const visible = visibleTestIds(tree);
    expect(visible).toEqual(expect.arrayContaining(['party-code', 'party-share', 'party-menu-open', 'party-leave']));
    expect(visible).not.toContain('party-end');
    expect(textContent(byTestId(tree, 'party-leave'))).toContain(strings.party.leave);
    expect(strings.party.leave).toMatch(/^(Jam verlassen|Leave Jam)$/);

    const sheet = sheetOf(tree);
    expect(queryByTestId(sheet, 'party-leave')).toBeNull();
    expect(queryByTestId(sheet, 'party-fill-auto-dj')).toBeNull();
    expect(queryByTestId(sheet, 'party-guests-control-toggle')).toBeNull();
    expect(queryByTestId(sheet, 'party-rename-open')).toBeNull();
    expect(queryByTestId(sheet, 'party-open-kiosk')).not.toBeNull();

    const listen = byTestId(sheet, 'party-listen-mode-toggle');
    expect(listen.props.value).toBe(true);
    (listen.props.onValueChange as (value: boolean) => void)(false);
    expect(handlers.onToggleControlOnly).toHaveBeenCalledWith(true);
  });

  it('closes the menu before opening the Jam-Screen and keeps settings toggles in place', () => {
    const handlers = allHandlers();
    const tree = PartyHeader({ party: party(), phase: 'live', leaving: false, locked: false, ...handlers });
    const sheet = sheetOf(tree);

    (byTestId(sheet, 'party-open-kiosk').props.onPress as () => void)();
    expect(mocks.setState).toHaveBeenCalledWith(false);
    expect(handlers.onOpenKiosk).toHaveBeenCalledTimes(1);
    expect(textContent(byTestId(sheet, 'party-open-kiosk'))).toContain(wave2Strings.party2.kioskButton);

    mocks.setState.mockClear();
    (byTestId(sheet, 'party-auto-dj-toggle').props.onValueChange as (value: boolean) => void)(true);
    expect(handlers.onToggleAutoDj).toHaveBeenCalledWith(true);
    expect(mocks.setState).not.toHaveBeenCalled();

    const fillNow = byTestId(sheet, 'party-fill-auto-dj');
    expect(textContent(fillNow)).toContain(wave2Strings.party2.fillAutoDjNow);
    expect(fillNow.props.accessibilityLabel).toBe(wave2Strings.party2.fillAutoDj);
    (fillNow.props.onPress as () => void)();
    expect(handlers.onFillAutoDj).toHaveBeenCalledTimes(1);
    expect(mocks.setState).not.toHaveBeenCalled();
  });

  it('hides "Als Playlist speichern" for an empty queue', () => {
    const tree = PartyHeader({ party: party({ tracks: [] }), phase: 'live', leaving: false, locked: false, ...allHandlers() });
    expect(queryByTestId(sheetOf(tree), 'party-save-playlist')).toBeNull();
  });
});

describe('PartyNoticeStack', () => {
  const notices = [
    { testID: 'party-stale', tone: 'danger' as const, message: 'stale' },
    { testID: 'party-feedback', tone: 'info' as const, message: 'feedback' },
    { testID: 'party-follow-hint', tone: 'info' as const, message: 'hint' },
  ];

  it('shows only the most important notice with a +N expander', () => {
    const tree = PartyNoticeStack({ notices });
    expect(queryByTestId(tree, 'party-stale')).not.toBeNull();
    expect(queryByTestId(tree, 'party-feedback')).toBeNull();
    expect(queryByTestId(tree, 'party-follow-hint')).toBeNull();
    const toggle = byTestId(tree, 'party-notices-toggle');
    expect(textContent(toggle)).toContain('+2');
    expect(toggle.props.accessibilityLabel).toBe(wave2Strings.party2.noticesMoreLabel(2));
    (toggle.props.onPress as () => void)();
    expect(mocks.setState).toHaveBeenCalledWith(true);
  });

  it('shows every notice once expanded', () => {
    mocks.useState.mockImplementation(() => [true, mocks.setState]);
    const tree = PartyNoticeStack({ notices });
    for (const notice of notices) expect(queryByTestId(tree, notice.testID)).not.toBeNull();
    expect(textContent(byTestId(tree, 'party-notices-toggle'))).toContain(wave2Strings.party2.noticesLess);
  });

  it('renders a single notice without an expander and nothing for none', () => {
    const single = PartyNoticeStack({ notices: notices.slice(0, 1) });
    expect(queryByTestId(single, 'party-notices-toggle')).toBeNull();
    expect(PartyNoticeStack({ notices: [] })).toBeNull();
  });

  it('rejects duplicate notice ids loudly', () => {
    expect(() => PartyNoticeStack({ notices: [notices[0], notices[0]] })).toThrow(/unique testIDs/);
  });
});
