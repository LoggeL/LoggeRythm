import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PartyState } from '../../api/types';
import { mount, type MountedScreen } from '../../test/mount';
import { byTestId, queryByTestId, textContent } from '../../test/render';
import { song } from '../../test/screen';
import { activeLine, lineParts } from '../../party/karaokeStage';
import { KaraokeRoom } from './KaraokeRoom';
import { KaraokeSetup } from './KaraokeSetup';

const mock = vi.hoisted(() => ({
  enter: vi.fn(), receiveKaraoke: vi.fn(), pause: vi.fn(), open: vi.fn(), control: vi.fn(), close: vi.fn(),
  getKaraokeSongs: vi.fn(), createKaraokeJam: vi.fn(), getKaraokeData: vi.fn(), karaokeTurn: vi.fn(),
}));
vi.mock('react-native', async () => ({
  ...(await import('../../test/app')).reactNative(), NativeModules: { LoggeRythmKaraoke: mock },
}));
vi.mock('expo-keep-awake', () => ({ useKeepAwake: vi.fn() }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0, top: 0 }) }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 7 } }) }));
vi.mock('../../localization/LocaleProvider', () => ({ useLocaleRevision: () => 'de' }));
vi.mock('../../config', () => ({ getCurrentApiBase: () => 'https://test.invalid' }));
vi.mock('../../data', () => ({ musicCacheScope: () => 'https://test.invalid::user:7' }));
vi.mock('../../data/repositories', () => ({ musicRepository: mock }));
vi.mock('../../player/player', () => ({ default: mock }));
vi.mock('../../player/errors', () => ({ reportPlayerError: vi.fn() }));
vi.mock('../../party/partyRuntime', () => ({ partySession: () => mock }));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('./PartyMembers', () => ({ PartyMembers: 'PartyMembers' }));
vi.mock('../../hooks/useHaptics', () => ({ triggerHaptic: vi.fn(), useHaptics: () => ({ trigger: vi.fn() }) }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: vi.fn() } }));

const selection = { track_id: '13', title: 'Moon', artist: 'Test' };
const turn = { id: '1', singer: 'Jana', singer_key: 'u:2', song: selection };
const another = { ...turn, id: '2', singer: 'Sam', singer_key: 'u:3' };
const room = { revision: 1, songs: [selection], current: null, queue: [turn, another] };
const party = {
  code: 'ABC123', viewer_name: 'Ada', viewer_key: 'u:7', is_host: true,
  karaoke: room, members: [], tracks: [], current_index: -1,
} as unknown as PartyState;
const started = { ...party, karaoke: { ...room, current: turn, queue: [another], revision: 2 } };
const line = { t: 1, text: 'AAA ? BBB', words: [{ t: 1, end: 2, text: 'AAA' }, { t: 3, end: 4, text: 'BBB' }] };
let screen: MountedScreen | null;
let client: QueryClient;
const render = (node: React.ReactElement) => <QueryClientProvider client={client}>{node}</QueryClientProvider>;
const show = (state: PartyState) => render(
  <KaraokeRoom party={state} accountId={7} locked={false} focused tv={false} onShare={vi.fn()} onExit={vi.fn()}
    onRetry={vi.fn()} onKick={vi.fn()} issue={null} bottomInset={0} />,
);
const press = (id: string) => (byTestId(screen!.tree, id).props.onPress as () => void)();

beforeEach(() => {
  vi.clearAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  screen?.unmount();
  screen = null;
  client.clear();
});

describe('Karaoke Jam', () => {
  it('shares only selected ready tracks and opens the returned room', async () => {
    mock.getKaraokeSongs.mockResolvedValue([song('13', 'Moon'), song('45', 'Day')]);
    mock.createKaraokeJam.mockResolvedValue(party);
    const created = vi.fn();
    screen = mount(render(<KaraokeSetup onCancel={vi.fn()} onCreated={created} />));
    await screen.settle();
    press('karaoke-share-13');
    press('karaoke-create');
    await screen.settle();
    expect(mock.createKaraokeJam).toHaveBeenCalledWith(['13']);
    expect(mock.enter).toHaveBeenCalledWith('ABC123', party);
    expect(created).toHaveBeenCalledWith('ABC123');
  });

  it('does not open a stage from a live frame alone and lets members wish once', async () => {
    mock.karaokeTurn.mockResolvedValue(started);
    screen = mount(show({ ...started, is_host: false }));
    expect(queryByTestId(screen.tree, 'karaoke-stage')).toBeNull();
    expect(queryByTestId(screen.tree, 'karaoke-start')).toBeNull();
    expect(textContent(byTestId(screen.tree, 'karaoke-now'))).toEqual(['Jana']);
    expect(textContent(byTestId(screen.tree, 'karaoke-next'))).toEqual(['Sam']);
    press('karaoke-request-13');
    await screen.settle();
    expect(mock.karaokeTurn).toHaveBeenCalledWith('ABC123', 'request', '13');
    expect(mock.receiveKaraoke).toHaveBeenCalledOnce();
    expect(mock.open).not.toHaveBeenCalled();
  });

  it('opens the exact host turn, loads local lyrics and never auto-starts the next singer', async () => {
    mock.karaokeTurn.mockResolvedValue(started);
    mock.open.mockResolvedValue(undefined);
    mock.close.mockResolvedValue(undefined);
    mock.control.mockResolvedValue({ position: 2, playing: false, ended: true, buffering: false });
    mock.getKaraokeData.mockResolvedValue({ track_id: '13', duration_s: 140, lyrics: { lines: [line], synced: true } });
    screen = mount(show(party));
    expect(byTestId(screen.tree, 'karaoke-invite-code').props.accessibilityLabel).toBe('https://test.invalid/party/ABC123');
    press('karaoke-start');
    await screen.settle();
    screen.rerender(show(started));
    await screen.settle();
    expect(mock.open).toHaveBeenCalledWith(expect.any(String), '13', 'https://test.invalid', 'user:7');
    expect(textContent(byTestId(screen.tree, 'karaoke-current-line')).join('')).toEqual(line.text);
    expect(mock.karaokeTurn.mock.calls).toEqual([['ABC123', 'start', '1']]);
    screen.rerender(show(party));
    await screen.settle();
    expect(mock.close).toHaveBeenCalledOnce();
  });

  it('keeps the first personal turn in view when the queue is collapsed', async () => {
    const queue = Array.from({ length: 6 }, (_, index) => ({
      ...turn, id: String(index + 1), singer_key: index === 5 ? party.viewer_key : 'u:' + index,
    }));
    screen = mount(show({ ...party, is_host: false, karaoke: { ...room, queue } }));
    expect(queryByTestId(screen.tree, 'karaoke-turn-4')).toBeNull();
    expect(textContent(byTestId(screen.tree, 'karaoke-turn-6'))).toContain('Zurückziehen');
    press('karaoke-queue-toggle');
    await screen.settle();
    expect(byTestId(screen.tree, 'karaoke-turn-4')).toBeTruthy();
    press('karaoke-queue-toggle');
    await screen.settle();
    expect(queryByTestId(screen.tree, 'karaoke-turn-4')).toBeNull();
  });

  it('retains the words in timing gaps, and shows the upcoming line before singing', () => {
    expect(activeLine([line], 0)).toEqual(-1);
    expect(activeLine([line], 1)).toEqual(0);
    expect(lineParts(line, 2).map(p => p.text).join('')).toBe(line.text);
    expect(lineParts(line, 2).at(-1)?.sung).toBe(false);
  });
});
