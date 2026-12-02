import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import { decodeWrappedExhibition } from '../../data/mappers/wrappedExhibition';
import { byTestId, flatStyle, textContent } from '../../test/render';
import { frameGrid, guessCandidateRects, guessCandidates } from '../../wrapped/exhibitionModel';
import { GuessOverlay } from './GuessOverlay';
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
    expect(posterRequestFor(exhibition, 'die_fuenf')).toEqual({ id: 'die_fuenf', step: 3 });
    expect(posterRequestFor(exhibition, 'fries')).toEqual({ id: 'fries' });
    expect(formatPixelSize('story', 270)).toEqual({ w: 270, h: 480 });
    expect(formatPixelSize('hochformat', 270)).toEqual({ w: 270, h: 338 });
    expect(
      studioRenderOptions({ exhibit: 'fries', format: 'quadrat', wall: 'tag', werkschild: false, zahlen: true, name: false, abstrakt: true }, 'en'),
    ).toEqual({ wall: 'tag', werkschild: false, zahlen: true, name: false, abstrakt: true, locale: 'en', mode: 'poster', format: 'quadrat' });
  });
});
