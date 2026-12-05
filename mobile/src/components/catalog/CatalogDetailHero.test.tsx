import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { byTestId, byType, flatStyle, queryByTestId, textContent } from '../../test/render';
import type { TvEnvironment } from '../../tv';
import { CatalogDetailHero } from './CatalogDetailHero';

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));

const tv = { isTv: true, heroArtworkSize: 148 } as unknown as TvEnvironment;

function actionHero(environment?: TvEnvironment) {
  return CatalogDetailHero({
    artwork: React.createElement('Cover', { testID: 'cover' }),
    title: 'Album',
    titleTestID: 'album-title',
    actions: React.createElement('Action', { testID: 'action' }),
    shuffle: { testID: 'album-shuffle', accessibilityLabel: 'Shuffle play', onPress: vi.fn() },
    play: { testID: 'album-play-all', accessibilityLabel: 'Play all', onPress: vi.fn() },
    tv: environment,
  });
}

describe('CatalogDetailHero', () => {
  it('sizes the cover for the TV column and lines up one wrapping row that starts with Play', () => {
    const rendered = actionHero(tv);

    expect(byTestId(rendered, 'cover').props.size).toBe(148);
    expect(byTestId(rendered, 'album-title').props.numberOfLines).toBe(2);
    const row = byTestId(rendered, 'catalog-hero-tv-action-row');
    expect(byType(row, 'Pressable').map((button) => button.props.testID))
      .toEqual(['album-play-all', 'album-shuffle']);
    expect(byTestId(row, 'action')).toBeDefined();
    expect(flatStyle(row.props.style)).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap' });
    expect(byTestId(rendered, 'album-play-all').props.hasTVPreferredFocus).toBeUndefined();
  });

  it('gives Play the initial D-pad focus when the page asks for it', () => {
    const rendered = CatalogDetailHero({
      artwork: React.createElement('Cover'),
      title: 'Mix',
      play: { testID: 'mix-play-all', accessibilityLabel: 'Play', onPress: vi.fn() },
      tv,
      tvPlayFocus: true,
    });

    expect(byTestId(rendered, 'mix-play-all').props.hasTVPreferredFocus).toBe(true);
  });

  it('leaves the phone layout alone without TV metrics', () => {
    const rendered = actionHero({ isTv: false, heroArtworkSize: 220 } as unknown as TvEnvironment);

    expect(byTestId(rendered, 'cover').props.size).toBeUndefined();
    expect(byTestId(rendered, 'album-title').props.numberOfLines).toBe(3);
    expect(queryByTestId(rendered, 'catalog-hero-tv-action-row')).toBeNull();
    expect(byType(rendered, 'Pressable').map((button) => button.props.testID))
      .toEqual(['album-shuffle', 'album-play-all']);
  });

  it('fails loudly on TV when there is no artwork element to size', () => {
    expect(() => CatalogDetailHero({ artwork: null, title: 'Album', tv }))
      .toThrow('needs an artwork element');
  });

  it('stacks cover, eyebrow, header title and copy above one play action', () => {
    const onPress = vi.fn();
    const rendered = CatalogDetailHero({
      artwork: React.createElement('Cover', { testID: 'cover' }),
      eyebrow: 'ALBUM',
      eyebrowTestID: 'album-type',
      title: 'A very long album title that must not push the play button off screen',
      titleTestID: 'album-title',
      play: { testID: 'album-play-all', accessibilityLabel: 'Play all', onPress },
      children: React.createElement('Meta', { testID: 'meta' }),
    });

    expect(byTestId(rendered, 'cover')).toBeDefined();
    expect(byTestId(rendered, 'album-type').props.children).toBe('ALBUM');
    const title = byTestId(rendered, 'album-title');
    expect(title.props.accessibilityRole).toBe('header');
    expect(title.props.numberOfLines).toBe(3);
    expect(byTestId(rendered, 'meta')).toBeDefined();

    const play = byTestId(rendered, 'album-play-all');
    expect(play.props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: 'Play all',
      accessibilityState: { disabled: false, busy: false },
    });
    (play.props.onPress as () => void)();
    expect(onPress).toHaveBeenCalledOnce();
    // Exactly one loud control.
    expect(byType(rendered, 'Pressable')).toHaveLength(1);
  });

  it('disables play for an empty collection and centres an artist identity', () => {
    const rendered = CatalogDetailHero({
      artwork: React.createElement('Cover'),
      title: 'Artist',
      titleTestID: 'artist-title',
      centered: true,
      play: { testID: 'artist-play-all', accessibilityLabel: 'Play', disabled: true, onPress: vi.fn() },
      actions: React.createElement('Follow', { testID: 'follow' }),
    });

    expect(byTestId(rendered, 'artist-play-all').props.disabled).toBe(true);
    expect(flatStyle(byTestId(rendered, 'artist-title').props.style).textAlign).toBe('center');
    expect(byTestId(rendered, 'follow')).toBeDefined();
  });

  it('keeps the legacy row layout for callers that supply their own identity block', () => {
    const rendered = CatalogDetailHero({
      artwork: React.createElement('Cover', { testID: 'cover' }),
      actions: React.createElement('Action', { testID: 'action' }),
      children: React.createElement('Identity', { testID: 'identity' }),
    });

    expect(byTestId(rendered, 'cover')).toBeDefined();
    expect(byTestId(rendered, 'identity')).toBeDefined();
    expect(byTestId(rendered, 'action')).toBeDefined();
    expect(textContent(rendered)).toEqual([]);
    expect(queryByTestId(rendered, 'album-play-all')).toBeNull();
    expect(byType(rendered, 'Pressable')).toHaveLength(0);
  });

  it('renders an optional shuffle button alongside PlayButton when provided', () => {
    const onShuffle = vi.fn();
    const onPlay = vi.fn();
    const rendered = CatalogDetailHero({
      artwork: React.createElement('Cover'),
      title: 'Album',
      titleTestID: 'album-title',
      shuffle: { testID: 'album-shuffle', accessibilityLabel: 'Shuffle play', onPress: onShuffle },
      play: { testID: 'album-play-all', accessibilityLabel: 'Play all', onPress: onPlay },
    });

    const shuffle = byTestId(rendered, 'album-shuffle');
    expect(shuffle.props.accessibilityLabel).toBe('Shuffle play');
    (shuffle.props.onPress as () => void)();
    expect(onShuffle).toHaveBeenCalledOnce();
    expect(onPlay).not.toHaveBeenCalled();
  });
});
