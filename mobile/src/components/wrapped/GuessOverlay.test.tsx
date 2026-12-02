import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import { decodeWrappedExhibition } from '../../data/mappers/wrappedExhibition';
import { byTestId, flatStyle, textContent } from '../../test/render';
import { frameGrid, guessCandidateRects, guessCandidates } from '../../wrapped/exhibitionModel';
import { storyStage } from './ExhibitionStoryModal';
import { GuessOverlay } from './GuessOverlay';
import { hoerjahrChipYears } from './HoerjahrHero';
import { formatPixelSize, posterRequestFor, studioRenderOptions } from './PosterStudioSheet';

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Animated: { View: 'Animated.View', Image: 'Animated.Image', Value: class {}, timing: vi.fn() },
  Image: 'Image',
  Modal: 'Modal',
  PanResponder: { create: vi.fn() },
  PixelRatio: { get: () => 3 },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1, absoluteFill: { position: 'absolute' } },
  Text: 'Text',
  View: 'View',
  useWindowDimensions: () => ({ width: 360, height: 780 }),
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 24, bottom: 16 }) }));
vi.mock('../../hooks/useHaptics', () => ({ triggerHapticStyle: vi.fn() }));
vi.mock('../../hooks/useReducedMotion', () => ({ useReducedMotion: () => false }));
vi.mock('../../wrapped/nativeExhibition', () => ({ renderExhibitFrames: vi.fn(), sharePosters: vi.fn() }));
vi.mock('../../diagnostics/backgroundFailure', () => ({
  BACKGROUND_FAILURE_CODES: { wrappedRender: 'wrapped-render-failed' },
  reportBackgroundFailure: vi.fn(),
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));

const exhibition = decodeWrappedExhibition(
  JSON.parse(readFileSync('src/test/fixtures/wrappedExhibition.json', 'utf8')),
);

describe('GuessOverlay', () => {
  const grid = frameGrid('story', 360, 640);
  const rects = guessCandidateRects(grid.art, grid.u);
  const candidates = guessCandidates(exhibition);
  const titles = candidates.map((candidate) => exhibition.tracks[candidate.track].title);

  function overlay(abstrakt = false) {
    const onGuess = vi.fn();
    const onSkip = vi.fn();
    const tree = GuessOverlay({ locale: 'de', rects, candidates, titles, abstrakt, ink: '#fff', muted: '#888', skipTop: 500, onGuess, onSkip });
    return { tree, onGuess, onSkip };
  }

  it('places a labelled touch target exactly over each painted candidate', () => {
    const { tree, onGuess } = overlay();
    for (const [i, label] of (['A', 'B', 'C'] as const).entries()) {
      const target = byTestId(tree, `guess-option-${label}`);
      const style = flatStyle((target.props.style as (s: { pressed: boolean }) => unknown)({ pressed: false }));
      expect(style).toMatchObject({ left: rects[i].x, top: rects[i].y, width: rects[i].w, height: rects[i].h });
      expect(target.props.accessibilityLabel).toContain(label);
      expect(target.props.accessibilityLabel).toContain(titles[i]);
    }
    (byTestId(tree, 'guess-option-B').props.onPress as () => void)();
    expect(onGuess).toHaveBeenCalledWith(candidates[1]);
  });

  it('hides titles in abstract mode and offers a skip', () => {
    const { tree, onSkip } = overlay(true);
    expect(byTestId(tree, 'guess-option-A').props.accessibilityLabel).not.toContain(titles[0]);
    expect(textContent(byTestId(tree, 'guess-skip')).join('')).toBe('ÜBERSPRINGEN');
    (byTestId(tree, 'guess-skip').props.onPress as () => void)();
    expect(onSkip).toHaveBeenCalledOnce();
  });

  it('refuses mismatched geometry', () => {
    expect(() => GuessOverlay({ locale: 'de', rects: rects.slice(0, 2), candidates, titles, abstrakt: false, ink: '#fff', muted: '#888', skipTop: 0, onGuess: vi.fn(), onSkip: vi.fn() })).toThrow(/2\/3\/3/);
  });
});

describe('poster studio helpers', () => {
  it('prints Die Fünf at its last countdown step and sizes thumbnails by format', () => {
    // The guess board opens the chapter, so #2 is step 4 of 5; posters never print the board.
    expect(posterRequestFor(exhibition, 'die_fuenf')).toEqual({ id: 'die_fuenf', step: 4 });
    expect(posterRequestFor(exhibition, 'fries')).toEqual({ id: 'fries' });
    expect(formatPixelSize('story', 270)).toEqual({ w: 270, h: 480 });
    expect(formatPixelSize('hochformat', 270)).toEqual({ w: 270, h: 338 });
    expect(
      studioRenderOptions({ exhibit: 'fries', format: 'quadrat', wall: 'tag', werkschild: false, zahlen: true, name: false, abstrakt: true }, 'en'),
    ).toEqual({ wall: 'tag', werkschild: false, zahlen: true, name: false, abstrakt: true, locale: 'en', mode: 'poster', format: 'quadrat' });
  });
});

describe('story stage', () => {
  const none = { top: 0, bottom: 0, left: 0, right: 0 };

  it('stacks the chrome above and below the stage in portrait', () => {
    const stage = storyStage({ width: 412, height: 915 }, { ...none, top: 24, bottom: 24 }, 2.625);
    expect(stage).toMatchObject({ layout: 'stacked', width: 406, height: 721 });
  });

  it('moves the chrome beside the stage in landscape instead of failing', () => {
    for (const window of [{ width: 800, height: 360 }, { width: 915, height: 412 }]) {
      const stage = storyStage(window, none, 2.625);
      expect(stage.layout).toBe('side');
      expect(stage.width).toBeGreaterThanOrEqual(160);
      if (stage.layout !== 'too_small') expect(stage.height).toBeLessThanOrEqual(window.height);
    }
  });

  it('reports a window too small for any legible stage instead of throwing', () => {
    expect(storyStage({ width: 300, height: 240 }, none, 2)).toMatchObject({ layout: 'too_small' });
  });
});

describe('Hörjahr year chips', () => {
  it('always offers the selected year, newest first', () => {
    expect(hoerjahrChipYears([2026], 2027)).toEqual([2027, 2026]);
    expect(hoerjahrChipYears([2026, 2025], 2025)).toEqual([2026, 2025]);
    expect(hoerjahrChipYears([], 2027)).toEqual([2027]);
  });
});
