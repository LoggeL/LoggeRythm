import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/error';
import type { PlaylistSummary, PromptMixResponse, Track } from '../api/types';
import { activateLocale } from '../localization';
import { promptMixStrings } from '../localization/promptMixStrings';
import { byTestId, elements, queryByTestId, type TestElement } from '../test/render';
import {
  promptMixQueueContext,
  PromptMixScreenView,
  type PromptMixScreenViewProps,
} from './PromptMixScreen';
import {
  promptInputState,
  promptMixDisplay,
  promptMixFailure,
  promptMixSaveError,
  promptMixSaveVariables,
  savePromptMixAsPlaylist,
} from './promptMixModel';

vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  FlatList: 'FlatList',
  Keyboard: { dismiss: vi.fn() },
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));
vi.mock('../tv', () => ({ useTvEnvironment: () => ({ isTv: false }) }));
vi.mock('../components/ui', () => ({
  ActionButton: 'ActionButton',
  AppText: 'AppText',
  ErrorState: 'ErrorState',
  FilterChip: 'FilterChip',
  TrackRowSkeleton: 'TrackRowSkeleton',
}));
vi.mock('../components/AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../components/library/InlineNotice', () => ({ InlineNotice: 'InlineNotice' }));
vi.mock('../components/library/PlaylistFormSheet', () => ({ PlaylistFormSheet: 'PlaylistFormSheet' }));
vi.mock('../components/track/StandardTrackRow', () => ({ default: 'StandardTrackRow' }));
vi.mock('../components/trackActions', () => ({ showTrackActions: vi.fn() }));
vi.mock('../auth/AuthContext', () => ({ useAuth: vi.fn() }));
vi.mock('../config', () => ({ getCurrentApiBase: () => 'https://music.example' }));
vi.mock('../data', () => ({
  createPlaylistWithTracks: vi.fn(),
  invalidatePlaylistCaches: vi.fn(),
  musicCacheScope: vi.fn(),
  musicRepository: {},
  refreshLibraryAutoBrowse: vi.fn(),
}));
vi.mock('../hooks/useBottomInset', () => ({ useBottomInset: () => 24 }));
vi.mock('../player/browseTree', () => ({ refreshBrowseTree: vi.fn() }));
vi.mock('../player/notices', () => ({ reportPlayerNotice: vi.fn() }));
vi.mock('./useCatalogPlayback', () => ({ useCatalogPlayback: vi.fn() }));
vi.mock('../api/client', () => ({ apiRequest: vi.fn() }));
vi.mock('@tanstack/react-query', () => ({ useMutation: vi.fn(), useQueryClient: vi.fn() }));

function track(id: string): Track {
  return {
    id,
    title: `Song ${id}`,
    artist: 'Artist',
    artist_id: '9',
    artists: [{ id: '9', name: 'Artist' }],
    album: 'Album',
    album_id: '7',
    cover: '',
    duration_sec: 200,
    preview_url: null,
    rank: 0,
    release_date: '',
  };
}

const RESULT: PromptMixResponse = {
  title: 'Regen & Folk',
  prompt: 'Regenabend mit Indie-Folk',
  tracks: [track('1'), track('2'), track('3')],
  requested: 35,
  matched: 33,
  unmatched: [
    { artist: 'Nobody', title: 'Lost Song' },
    { artist: 'Ghost', title: 'Unreleased' },
  ],
};

function viewProps(overrides: Partial<PromptMixScreenViewProps> = {}): PromptMixScreenViewProps {
  return {
    input: '',
    status: 'idle',
    result: null,
    failure: null,
    rerolling: false,
    notFoundExpanded: false,
    runtimeError: null,
    saving: false,
    bottomInset: 24,
    onChangeInput: vi.fn(),
    onSubmit: vi.fn(),
    onExample: vi.fn(),
    onRetry: vi.fn(),
    onToggleNotFound: vi.fn(),
    onPlay: vi.fn(),
    onShuffle: vi.fn(),
    onReroll: vi.fn(),
    onSave: vi.fn(),
    onPlayRow: vi.fn(),
    onTrackActions: vi.fn(),
    onOpenAlbum: vi.fn(),
    onOpenArtist: vi.fn(),
    ...overrides,
  };
}

/** The FlatList header is a prop, not a child: walk it explicitly. */
function header(props: PromptMixScreenViewProps): React.ReactNode {
  const tree = PromptMixScreenView(props);
  return byTestId(tree, 'prompt-mix-list').props.ListHeaderComponent as React.ReactNode;
}

function texts(node: React.ReactNode): string[] {
  return elements(node)
    .filter((element) => element.type === 'AppText')
    .map((element) => {
      const children = element.props.children;
      return (Array.isArray(children) ? children : [children]).filter((c) => typeof c === 'string').join('');
    });
}

function press(element: TestElement): void {
  (element.props.onPress as () => void)();
}

beforeEach(() => {
  activateLocale('de');
});

describe('PromptMixScreenView states', () => {
  it('idle: composer with counter, four example chips and a disabled create button', () => {
    const props = viewProps();
    const tree = header(props);
    expect(byTestId(tree, 'prompt-mix-input').props.maxLength).toBe(200);
    expect(texts(byTestId(tree, 'prompt-mix-counter'))).toEqual(['0/200']);
    const chips = elements(tree).filter((element) => element.type === 'FilterChip');
    expect(chips.map((chip) => chip.props.label)).toEqual([
      'Regenabend mit Indie-Folk',
      '90er Eurodance fürs Putzen',
      'Sonntagmorgen mit Kaffee und Jazz',
      'Deutschrap für die Autobahn',
    ]);
    press(byTestId(tree, 'prompt-mix-example-1'));
    expect(props.onExample).toHaveBeenCalledWith('90er Eurodance fürs Putzen');
    expect(byTestId(tree, 'prompt-mix-create').props.disabled).toBe(true);
    expect(queryByTestId(tree, 'prompt-mix-loading')).toBeNull();
    expect(queryByTestId(tree, 'prompt-mix-result')).toBeNull();
    const list = byTestId(PromptMixScreenView(props), 'prompt-mix-list');
    expect(list.props.data).toEqual([]);
  });

  it('enables „Mix erstellen“ only for 3–200 trimmed characters and hints when too short', () => {
    const short = header(viewProps({ input: ' ab ' }));
    expect(byTestId(short, 'prompt-mix-create').props.disabled).toBe(true);
    expect(texts(byTestId(short, 'prompt-mix-hint'))).toEqual(['Mindestens 3 Zeichen eingeben.']);
    const props = viewProps({ input: 'Regenabend' });
    const ready = header(props);
    expect(byTestId(ready, 'prompt-mix-create').props.disabled).toBe(false);
    expect(texts(byTestId(ready, 'prompt-mix-counter'))).toEqual(['10/200']);
    press(byTestId(ready, 'prompt-mix-create'));
    expect(props.onSubmit).toHaveBeenCalledTimes(1);
    expect(promptInputState('x'.repeat(200)).canSubmit).toBe(true);
    expect(promptInputState('x'.repeat(201)).canSubmit).toBe(false);
  });

  it('loading: skeleton, busy create button, locked input', () => {
    const tree = header(viewProps({ input: 'Regenabend', status: 'loading' }));
    expect(byTestId(tree, 'prompt-mix-loading').props.accessibilityLabel).toBe('Mix wird zusammengestellt …');
    expect(byTestId(tree, 'prompt-mix-create').props.busy).toBe(true);
    expect(byTestId(tree, 'prompt-mix-create').props.label).toBe('Mix wird erstellt …');
    expect(byTestId(tree, 'prompt-mix-input').props.editable).toBe(false);
    expect(queryByTestId(tree, 'prompt-mix-result')).toBeNull();
  });

  it('result: title, „x von y gefunden“, expandable not-found list, actions and track rows', () => {
    const props = viewProps({ input: RESULT.prompt, status: 'result', result: RESULT });
    const tree = header(props);
    expect(texts(byTestId(tree, 'prompt-mix-result-title'))).toEqual(['Regen & Folk']);
    expect(texts(byTestId(tree, 'prompt-mix-matched'))[0]).toContain('33 von 35 gefunden');
    expect(queryByTestId(tree, 'prompt-mix-not-found-list')).toBeNull();
    expect(texts(byTestId(tree, 'prompt-mix-not-found-toggle'))).toEqual(['2 Titel nicht gefunden']);
    press(byTestId(tree, 'prompt-mix-not-found-toggle'));
    expect(props.onToggleNotFound).toHaveBeenCalledTimes(1);

    const expanded = header({ ...props, notFoundExpanded: true });
    expect(texts(byTestId(expanded, 'prompt-mix-not-found-list'))).toEqual([
      'Nobody – Lost Song',
      'Ghost – Unreleased',
    ]);

    for (const [id, handler] of [
      ['prompt-mix-play', props.onPlay],
      ['prompt-mix-shuffle', props.onShuffle],
      ['prompt-mix-reroll', props.onReroll],
      ['prompt-mix-save', props.onSave],
    ] as const) {
      const button = byTestId(tree, id);
      expect(button.props.disabled).toBe(false);
      press(button);
      expect(handler).toHaveBeenCalledTimes(1);
    }
    expect(byTestId(tree, 'prompt-mix-play').props.label).toBe('Abspielen');
    expect(byTestId(tree, 'prompt-mix-shuffle').props.label).toBe('Zufallswiedergabe');
    expect(byTestId(tree, 'prompt-mix-reroll').props.label).toBe('Neu würfeln');
    expect(byTestId(tree, 'prompt-mix-save').props.label).toBe('Als Playlist speichern');

    const list = byTestId(PromptMixScreenView(props), 'prompt-mix-list');
    expect(list.props.data).toBe(RESULT.tracks);
    const renderItem = list.props.renderItem as (info: { item: Track; index: number }) => React.ReactElement<{
      testID: string;
      onPlay: () => void;
      onActions: () => void;
    }>;
    const row = renderItem({ item: RESULT.tracks[1]!, index: 1 });
    expect(row.type).toBe('StandardTrackRow');
    expect(row.props.testID).toBe('prompt-mix-track-2:1');
    row.props.onPlay();
    expect(props.onPlayRow).toHaveBeenCalledWith(1);
    row.props.onActions();
    expect(props.onTrackActions).toHaveBeenCalledWith(RESULT.tracks[1]);
  });

  it('shows a failed playback inline and a busy reroll while rerolling', () => {
    const failed = header(viewProps({ status: 'result', result: RESULT, runtimeError: 'Wiedergabe fehlgeschlagen' }));
    expect(byTestId(failed, 'prompt-mix-runtime-error').props.message).toBe('Wiedergabe fehlgeschlagen');
    const rerolling = header(viewProps({ status: 'loading', rerolling: true }));
    expect(texts(rerolling)).toContain('Wird neu gewürfelt …');
  });

  it('422: shows the server message and retries by rerolling', () => {
    const failure = promptMixFailure(
      new ApiError(422, '{"detail":"Zu wenige passende Titel gefunden (8 von 35)"}', 'POST … returned 422'),
    );
    expect(failure.kind).toBe('too-few');
    const props = viewProps({ status: 'error', failure });
    const tree = header(props);
    const error = byTestId(tree, 'prompt-mix-error-too-few');
    expect(error.props.title).toBe('Zu wenige Titel gefunden');
    expect(error.props.message).toContain('Zu wenige passende Titel gefunden (8 von 35)');
    expect(error.props.retryLabel).toBe('Neu würfeln');
    (error.props.onRetry as () => void)();
    expect(props.onRetry).toHaveBeenCalledTimes(1);
    expect(failure.retryWithReroll).toBe(true);
  });

  it('503: names the missing key and offers no pointless retry', () => {
    const failure = promptMixFailure(
      new ApiError(
        503,
        '{"detail":"KI-Mix ist auf diesem Server nicht eingerichtet (GROQ_API_KEY fehlt)"}',
        'POST … returned 503',
      ),
    );
    const error = byTestId(header(viewProps({ status: 'error', failure })), 'prompt-mix-error-not-configured');
    expect(error.props.title).toBe('KI-Mix nicht verfügbar');
    expect(error.props.message).toBe('KI-Mix ist auf diesem Server nicht eingerichtet (GROQ_API_KEY fehlt)');
    expect(error.props.onRetry).toBeUndefined();
  });

  it('429: shows the server message plus when it works again, with a retry', () => {
    const failure = promptMixFailure(
      new ApiError(429, '{"detail":"Stundenlimit von 20 KI-Mixen erreicht."}', 'POST … returned 429', {
        retryAfterSeconds: 570,
      }),
    );
    const error = byTestId(header(viewProps({ status: 'error', failure })), 'prompt-mix-error-rate-limited');
    expect(error.props.title).toBe('Stundenlimit erreicht');
    expect(error.props.message).toBe('Stundenlimit von 20 KI-Mixen erreicht. Wieder möglich in 10 Minuten.');
    expect(error.props.retryLabel).toBe('Erneut versuchen');
    expect(error.props.onRetry).toBeTypeOf('function');
  });

  it('server and transport failures keep their cause visible', () => {
    const server = promptMixFailure(new ApiError(500, '{"detail":"KI-Mix fehlgeschlagen: Groq mix returned HTTP 401"}', 'x'));
    expect(server).toMatchObject({ kind: 'error', message: 'KI-Mix fehlgeschlagen: Groq mix returned HTTP 401' });
    const proxy = promptMixFailure(new ApiError(500, '<html/>', 'POST /api/me/prompt-mix returned 500: <html/>'));
    expect(proxy).toMatchObject({
      message: promptMixStrings.unexpected,
      detail: 'POST /api/me/prompt-mix returned 500: <html/>',
    });
    const offline = promptMixFailure(new ApiError(0, '', 'Network request failed'));
    expect(offline.kind).toBe('offline');
    expect(offline.message).toBe(promptMixStrings.offline);
    expect(offline.detail).toBe('Network request failed');
    const decode = promptMixFailure(new Error('PromptMixResponse.title must not be empty'));
    expect(decode.message).toBe(promptMixStrings.unexpected);
    expect(decode.detail).toBe('PromptMixResponse.title must not be empty');
  });

  it('a failed reroll shows its error next to the mix it kept, still playable and savable', () => {
    const tooFew = new ApiError(422, '{"detail":"Zu wenige passende Titel gefunden (6 von 35)"}', 'POST … returned 422');
    // Rerolling: the skeleton stands in for the mix, which is kept, not dropped.
    const rerolling = promptMixDisplay({ pending: true, data: null, failed: false, error: null }, RESULT);
    expect(rerolling).toMatchObject({ status: 'loading', result: RESULT });
    const loadingTree = header(viewProps({ ...rerolling, rerolling: true }));
    expect(queryByTestId(loadingTree, 'prompt-mix-result')).toBeNull();

    const failed = promptMixDisplay({ pending: false, data: null, failed: true, error: tooFew }, RESULT);
    expect(failed.status).toBe('error');
    expect(failed.result).toBe(RESULT);
    const props = viewProps({ ...failed, input: RESULT.prompt });
    const tree = header(props);
    expect(byTestId(tree, 'prompt-mix-error-too-few').props.retryLabel).toBe('Neu würfeln');
    expect(texts(byTestId(tree, 'prompt-mix-result-title'))).toEqual(['Regen & Folk']);
    expect(byTestId(tree, 'prompt-mix-play').props.disabled).toBe(false);
    expect(byTestId(tree, 'prompt-mix-save').props.disabled).toBe(false);
    expect(byTestId(PromptMixScreenView(props), 'prompt-mix-list').props.data).toBe(RESULT.tracks);
  });

  it('a new mix replaces the kept one; without one a failure shows only the error', () => {
    const next = { ...RESULT, title: 'Neu gewürfelt' };
    expect(promptMixDisplay({ pending: false, data: next, failed: false, error: null }, RESULT))
      .toEqual({ status: 'result', result: next, failure: null });
    const failed = promptMixDisplay({ pending: false, data: null, failed: true, error: new Error('offline') }, null);
    expect(failed).toMatchObject({ status: 'error', result: null });
    expect(promptMixDisplay({ pending: false, data: null, failed: false, error: null }, null).status).toBe('idle');
  });

  it('fails loudly when status and data disagree', () => {
    expect(() => PromptMixScreenView(viewProps({ status: 'result' }))).toThrow(/does not match the result/);
    expect(() => PromptMixScreenView(viewProps({ status: 'idle', result: RESULT }))).toThrow(/does not match the result/);
    expect(() => PromptMixScreenView(viewProps({ status: 'error' }))).toThrow(/does not match the failure/);
  });

  it('Android TV: examples instead of typing, first one focused and kept focusable while loading', () => {
    const props = viewProps({ isTv: true });
    const tree = header(props);
    for (const id of ['prompt-mix-input', 'prompt-mix-counter', 'prompt-mix-create']) {
      expect(queryByTestId(tree, id)).toBeNull();
    }
    expect(byTestId(tree, 'prompt-mix-example-0').props.hasTVPreferredFocus).toBe(true);
    expect(byTestId(tree, 'prompt-mix-example-1').props.hasTVPreferredFocus).toBeUndefined();
    press(byTestId(tree, 'prompt-mix-example-1'));
    expect(props.onExample).toHaveBeenCalledWith('90er Eurodance fürs Putzen');

    const busy = viewProps({ isTv: true, status: 'loading' });
    const chip = byTestId(header(busy), 'prompt-mix-example-1');
    expect(chip.props.disabled).toBe(false);
    press(chip);
    expect(busy.onExample).not.toHaveBeenCalled();
  });

  it('Android TV: a mix offers play, shuffle and reroll only', () => {
    const tree = header(viewProps({ isTv: true, status: 'result', result: RESULT }));
    expect(byTestId(tree, 'prompt-mix-play').props.hasTVPreferredFocus).toBe(true);
    expect(byTestId(tree, 'prompt-mix-shuffle')).toBeDefined();
    expect(byTestId(tree, 'prompt-mix-reroll')).toBeDefined();
    expect(queryByTestId(tree, 'prompt-mix-save')).toBeNull();
    expect(queryByTestId(tree, 'prompt-mix-not-found-toggle')).toBeNull();
  });

  it('plays the mix as a labelled collection context', () => {
    expect(promptMixQueueContext(RESULT)).toEqual({
      type: 'collection',
      id: 'prompt-mix:regenabend mit indie-folk',
      label: 'Regen & Folk',
    });
  });
});

describe('„Als Playlist speichern“', () => {
  const playlist: PlaylistSummary = {
    id: 41,
    name: 'Regen & Folk',
  } as PlaylistSummary;

  it('keeps the form open with the name validation message', () => {
    expect(promptMixSaveVariables(RESULT, '   ', 'x')).toEqual({ error: 'Gib einen Playlist-Namen ein.' });
  });

  it('creates the playlist with all tracks, refreshes caches, then routes to it', async () => {
    const checked = promptMixSaveVariables(RESULT, '  Regen & Folk ', 'KI-Mix: Regenabend mit Indie-Folk');
    if ('error' in checked) throw new Error(checked.error);
    expect(checked.variables.request).toEqual({
      name: 'Regen & Folk',
      description: 'KI-Mix: Regenabend mit Indie-Folk',
    });
    const order: string[] = [];
    const createWithTracks = vi.fn(async () => {
      order.push('create');
      return { playlist, added: 3 };
    });
    const refreshAfterSave = vi.fn(async () => {
      order.push('refresh');
    });
    const saved = await savePromptMixAsPlaylist({ createWithTracks, refreshAfterSave }, checked.variables);
    expect(createWithTracks).toHaveBeenCalledWith(checked.variables.request, RESULT.tracks);
    expect(refreshAfterSave).toHaveBeenCalledWith(41);
    expect(order).toEqual(['create', 'refresh']);
    expect(saved).toEqual({
      route: { kind: 'playlist', playlistId: 41, name: 'Regen & Folk' },
      message: '3 Titel in „Regen & Folk“ gespeichert.',
    });
  });

  it('reports repeats the server skipped', async () => {
    const checked = promptMixSaveVariables(RESULT, 'Mix', '');
    if ('error' in checked) throw new Error(checked.error);
    const saved = await savePromptMixAsPlaylist(
      { createWithTracks: async () => ({ playlist, added: 2 }), refreshAfterSave: async () => undefined },
      checked.variables,
    );
    expect(saved.message).toBe('2 Titel in „Regen & Folk“ gespeichert. 1 Titel war doppelt und wurde übersprungen.');
  });

  it('surfaces a failed create with its cause and never navigates', async () => {
    const checked = promptMixSaveVariables(RESULT, 'Mix', '');
    if ('error' in checked) throw new Error(checked.error);
    const refreshAfterSave = vi.fn();
    const failure = new Error('POST /api/playlists returned 500: database is locked');
    await expect(
      savePromptMixAsPlaylist({ createWithTracks: () => Promise.reject(failure), refreshAfterSave }, checked.variables),
    ).rejects.toBe(failure);
    expect(refreshAfterSave).not.toHaveBeenCalled();
    expect(promptMixSaveError(failure)).toEqual({
      message: 'Die Playlist konnte nicht gespeichert werden.',
      detail: 'POST /api/playlists returned 500: database is locked',
    });
  });
});

describe('promptMixStrings', () => {
  it('keeps the English catalog in sync', () => {
    activateLocale('en');
    const tree = header(viewProps({ status: 'result', result: RESULT }));
    expect(texts(byTestId(tree, 'prompt-mix-matched'))[0]).toContain('33 of 35 found');
    expect(byTestId(tree, 'prompt-mix-reroll').props.label).toBe('Reroll');
    expect(byTestId(tree, 'prompt-mix-save').props.label).toBe('Save as playlist');
    activateLocale('de');
  });
});
