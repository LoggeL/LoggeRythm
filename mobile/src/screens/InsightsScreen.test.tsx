import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { UserStatsInsights } from '../api/types';
import type { HoerjahrHeroProps } from '../components/wrapped/HoerjahrHero';
import { decodeWrappedExhibition } from '../data/mappers/wrappedExhibition';
import { byTestId, byType, flatStyle, queryByTestId, textContent } from '../test/render';
import { colors } from '../theme';
import { defaultHoerjahrYear, formatInsightsDuration, InsightsScreenView } from './InsightsScreen';

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Animated: { View: 'Animated.View', Value: class {}, timing: vi.fn() },
  Image: 'Image',
  Linking: { openURL: vi.fn() },
  Modal: 'Modal',
  Pressable: 'Pressable',
  RefreshControl: 'RefreshControl',
  ScrollView: 'ScrollView',
  Share: { share: vi.fn() },
  StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: vi.fn() }));
vi.mock('../auth/AuthContext', () => ({ useAuth: vi.fn() }));
vi.mock('../config', () => ({ getCurrentApiBase: () => 'https://music.example' }));
vi.mock('../data', () => ({
  musicCacheScope: vi.fn(),
  musicQueries: { statsInsights: vi.fn(), wrappedYears: vi.fn(), wrappedExhibition: vi.fn() },
  musicRepository: { getTrack: vi.fn() },
}));
vi.mock('../hooks/useBottomInset', () => ({ useBottomInset: () => 24 }));
vi.mock('../hooks/useHaptics', () => ({
  triggerHaptic: vi.fn(),
  useHaptics: () => ({ trigger: vi.fn() }),
}));
vi.mock('../player/controller', () => ({ playTrackRow: vi.fn() }));
vi.mock('../player/errors', () => ({ reportPlayerError: vi.fn() }));
vi.mock('../tv', () => ({ TvFocusScope: 'TvFocusScope' }));
vi.mock('../components/AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../api/endpoints', () => ({ deviceTimeZone: () => 'Europe/Berlin' }));
vi.mock('../diagnostics/backgroundFailure', () => ({
  BACKGROUND_FAILURE_CODES: { wrappedRender: 'wrapped-render-failed' },
  reportBackgroundFailure: vi.fn(),
}));
vi.mock('../wrapped/nativeExhibition', () => ({ loadExhibitionNative: vi.fn(), releaseExhibitionNative: vi.fn() }));
vi.mock('../components/wrapped/ExhibitionStoryModal', () => ({ ExhibitionStoryModal: 'ExhibitionStoryModal' }));
vi.mock('../components/wrapped/PosterStudioSheet', () => ({ PosterStudioSheet: 'PosterStudioSheet' }));

const sampleInsights: UserStatsInsights = {
  range: '30d',
  listening_sec: 7500,
  play_count: 42,
  unique_tracks: 28,
  unique_artists: 12,
  top_tracks: [{ key: '101', label: 'Midnight Signal', sublabel: 'Neon', cover: '', count: 9 }],
  top_artists: [{ key: '201', label: 'Neon', sublabel: '', cover: '', count: 15 }],
  top_albums: [{ key: '301', label: 'Afterhours', sublabel: 'Neon', cover: '', count: 11 }],
  current_streak_days: 5,
  longest_streak_days: 14,
  hourly_distribution: Array.from({ length: 24 }, (_, i) => (i === 21 ? 10 : 1)),
  weekday_distribution: [3, 5, 4, 8, 9, 7, 6],
  new_artists_count: 4,
  recent_plays: [],
};

const exhibition = decodeWrappedExhibition(
  JSON.parse(readFileSync('src/test/fixtures/wrappedExhibition.json', 'utf8')),
);

function hoerjahr(overrides: Partial<HoerjahrHeroProps> = {}): HoerjahrHeroProps {
  return {
    locale: 'de',
    years: [2026, 2025],
    selectedYear: 2026,
    exhibition,
    pending: false,
    problem: null,
    onSelectYear: vi.fn(),
    onOpen: vi.fn(),
    onOpenStudio: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };
}

describe('InsightsScreenView', () => {
  it('renders the Hörjahr hero, KPI summary, charts, range chips, and routes taps', () => {
    const onSelectRange = vi.fn();
    const hero = hoerjahr();
    const onOpenArtist = vi.fn();
    const onOpenAlbum = vi.fn();
    const onPlayTrack = vi.fn();

    const tree = InsightsScreenView({
      range: '30d',
      insights: sampleInsights,
      hoerjahr: hero,
      isPending: false,
      isError: false,
      refreshing: false,
      bottomInset: 24,
      onSelectRange,
      onRefresh: vi.fn(),
      onPlayTrack,
      onOpenArtist,
      onOpenAlbum,
      onOpenHistory: vi.fn(),
    });

    expect(formatInsightsDuration(7500)).toContain('2');
    expect(textContent(byTestId(tree, 'insights-play-count')).join('')).toBe('42');
    expect(textContent(byTestId(tree, 'insights-unique-summary')).join(''))
      .toBe('Insgesamt 28 verschiedene Titel von 12 Künstler:innen');
    expect(byTestId(tree, 'insights-hourly-chart')).toBeDefined();
    expect(byTestId(tree, 'insights-weekday-chart')).toBeDefined();
    const heroText = textContent(byTestId(tree, 'hoerjahr-hero')).join(' ');
    expect(heroText).toContain('Dein Hörjahr 2026');
    expect(heroText).toContain('STAND 2. DEZEMBER');
    expect(heroText).not.toContain('VORPREMIERE');
    expect(heroText).toMatch(/\d+ BILDER/u);
    expect(heroText).toContain('Hörjahr ansehen');
    expect(heroText).not.toMatch(/wrapped/i);

    (byTestId(tree, 'hoerjahr-hero-open').props.onPress as () => void)();
    expect(hero.onOpen).toHaveBeenCalledOnce();
    (byTestId(tree, 'hoerjahr-hero-studio').props.onPress as () => void)();
    expect(hero.onOpenStudio).toHaveBeenCalledOnce();
    (byTestId(tree, 'hoerjahr-hero-year-2025').props.onPress as () => void)();
    expect(hero.onSelectYear).toHaveBeenCalledWith(2025);
    expect(byTestId(tree, 'hoerjahr-hero-year-2026').props.accessibilityState).toEqual({ selected: true });

    (byTestId(tree, 'insights-range-year').props.onPress as () => void)();
    expect(onSelectRange).toHaveBeenCalledWith('year');

    (byTestId(tree, 'insights-top-tracks-item-0').props.onPress as () => void)();
    expect(onPlayTrack).toHaveBeenCalledWith(sampleInsights.top_tracks[0]);

    (byTestId(tree, 'insights-top-artists-item-0').props.onPress as () => void)();
    expect(onOpenArtist).toHaveBeenCalledWith(sampleInsights.top_artists[0]);

    (byTestId(tree, 'insights-top-albums-item-0').props.onPress as () => void)();
    expect(onOpenAlbum).toHaveBeenCalledWith(sampleInsights.top_albums[0]);
  });

  it('highlights only the peak bar of a chart', () => {
    const tree = InsightsScreenView({
      range: '30d',
      insights: sampleInsights,
      hoerjahr: hoerjahr(),
      isPending: false,
      isError: false,
      refreshing: false,
      bottomInset: 24,
      onSelectRange: vi.fn(),
      onRefresh: vi.fn(),
      onPlayTrack: vi.fn(),
      onOpenArtist: vi.fn(),
      onOpenAlbum: vi.fn(),
      onOpenHistory: vi.fn(),
    });
    const fills = byType(byTestId(tree, 'insights-weekday-chart'), 'View')
      .map((view) => flatStyle(view.props.style).backgroundColor)
      .filter((color) => color !== undefined);
    expect(fills.filter((color) => color === colors.accent)).toHaveLength(1);
    expect(fills.filter((color) => color === colors.accentMuted)).toHaveLength(6);
    expect(colors.accentMuted).not.toBe(colors.accent);
  });

  it('shows the exact Hörjahr error with a retry, and 409 as „no plays“', () => {
    const base = {
      range: '30d' as const,
      insights: sampleInsights,
      isPending: false,
      isError: false,
      refreshing: false,
      bottomInset: 24,
      onSelectRange: vi.fn(),
      onRefresh: vi.fn(),
      onPlayTrack: vi.fn(),
      onOpenArtist: vi.fn(),
      onOpenAlbum: vi.fn(),
      onOpenHistory: vi.fn(),
    };
    const onRetry = vi.fn();
    const failed = InsightsScreenView({
      ...base,
      hoerjahr: hoerjahr({ exhibition: undefined, problem: { kind: 'error', detail: 'wrapped.root.year: is missing' }, onRetry }),
    });
    expect(textContent(byTestId(failed, 'hoerjahr-hero-error')).join(' ')).toContain('konnte nicht geladen werden');
    expect(byTestId(failed, 'hoerjahr-hero-error-detail').props.detail).toBe('wrapped.root.year: is missing');
    (byTestId(failed, 'hoerjahr-hero-retry').props.onPress as () => void)();
    expect(onRetry).toHaveBeenCalledOnce();
    expect(queryByTestId(failed, 'hoerjahr-hero-open')).toBeNull();
    // Existing KPIs and charts remain visible below the Hörjahr error.
    expect(byTestId(failed, 'insights-kpis')).toBeDefined();

    const empty = InsightsScreenView({
      ...base,
      hoerjahr: hoerjahr({ exhibition: undefined, selectedYear: 2027, problem: { kind: 'no_plays' } }),
    });
    expect(textContent(byTestId(empty, 'hoerjahr-hero-no-plays'))).toEqual(['Für 2027 gibt es noch keine Wiedergaben.']);

    const loading = InsightsScreenView({ ...base, hoerjahr: hoerjahr({ exhibition: undefined, years: null, pending: true }) });
    expect(textContent(byTestId(loading, 'hoerjahr-hero-loading'))).toEqual(['Dein Hörjahr wird geladen …']);
    expect(queryByTestId(loading, 'hoerjahr-hero-years')).toBeNull();
  });

  it('opens the full listening history from the entry row with or without insights', () => {
    const base = {
      range: '30d' as const,
      insights: undefined,
      hoerjahr: hoerjahr(),
      isPending: true,
      isError: false,
      refreshing: false,
      bottomInset: 24,
      onSelectRange: vi.fn(),
      onRefresh: vi.fn(),
      onPlayTrack: vi.fn(),
      onOpenArtist: vi.fn(),
      onOpenAlbum: vi.fn(),
    };
    // The pending skeleton animates through hooks; error and loaded cover both branches.
    for (const state of [
      { isPending: false, isError: true, insights: undefined },
      { isPending: false, isError: false, insights: sampleInsights },
    ]) {
      const onOpenHistory = vi.fn();
      const tree = InsightsScreenView({ ...base, ...state, onOpenHistory });
      const entry = byTestId(tree, 'insights-history-entry');
      expect(textContent(entry)).toEqual(['Hörverlauf', 'Alles, was du gehört hast']);
      expect(entry.props.accessibilityRole).toBe('button');
      (entry.props.onPress as () => void)();
      expect(onOpenHistory).toHaveBeenCalledOnce();
    }
  });
});

describe('defaultHoerjahrYear', () => {
  it('opens last year in early January instead of an empty current year', () => {
    expect(defaultHoerjahrYear({ years: [2026, 2025], current_year: 2027 })).toBe(2026);
    expect(defaultHoerjahrYear({ years: [2027, 2026], current_year: 2027 })).toBe(2027);
    expect(defaultHoerjahrYear({ years: [], current_year: 2027 })).toBe(2027);
  });
});
