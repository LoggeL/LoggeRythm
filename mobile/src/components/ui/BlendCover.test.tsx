import { beforeEach, describe, expect, it, vi } from 'vitest';
import { byTestId, byType, flatStyle, queryByTestId, textContent } from '../../test/render';
import { colors, radii, typography } from '../../theme';
import { resetArtworkCacheForTests } from './Artwork';
import {
  BLEND_HUES,
  BlendCover,
  blendHueIndex,
  blendHues,
  blendInitials,
  blendInitialsStyle,
  blendGlowGradient,
  hexWithAlpha,
  type BlendCoverMember,
} from './BlendCover';

vi.mock('react-native', () => ({
  Image: 'Image',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));

const owner: BlendCoverMember = {
  id: 3,
  display_name: 'Jana Doe',
  avatar_url: 'https://music.test/api/users/3/avatar?v=1',
};
const partner: BlendCoverMember = {
  id: 12,
  display_name: 'Logge',
  avatar_url: 'https://music.test/api/users/12/avatar?v=4',
};

beforeEach(() => {
  resetArtworkCacheForTests();
});

describe('BlendCover', () => {
  it('overlaps two profile pictures on the diagonal with hue rings and a merge badge', () => {
    const tree = BlendCover({ members: [owner, partner], size: 220, testID: 'blend' });

    expect(flatStyle(tree.props.style)).toMatchObject({
      width: 220,
      height: 220,
      borderRadius: radii.card,
      overflow: 'hidden',
      backgroundColor: colors.backgroundElevated,
    });
    expect(tree.props.importantForAccessibility).toBe('no-hide-descendants');

    const images = byType(tree, 'Image');
    expect(images.map((image) => image.props.source)).toEqual([
      { uri: owner.avatar_url },
      { uri: partner.avatar_url },
    ]);

    const first = flatStyle(byTestId(tree, 'blend-member-0').props.style);
    const second = flatStyle(byTestId(tree, 'blend-member-1').props.style);
    // Owner sits upper-left, partner lower-right, and the two circles overlap.
    expect(first.left as number).toBeLessThan(second.left as number);
    expect(first.top as number).toBeLessThan(second.top as number);
    expect((first.left as number) + (first.width as number)).toBeGreaterThan(second.left as number);
    // The outer ring is the tile colour so the overlap reads as a clean cut.
    expect(second.backgroundColor).toBe(colors.backgroundElevated);

    const hues = blendHues([owner, partner]);
    expect(hues[0]).not.toBe(hues[1]);
    const rings = byType(tree, 'View').filter(
      (view) => hues.includes(flatStyle(view.props.style).backgroundColor as string)
        && flatStyle(view.props.style).flex === 1,
    );
    expect(rings.map((ring) => flatStyle(ring.props.style).backgroundColor)).toEqual(hues);

    const badge = byTestId(tree, 'blend-badge');
    expect(byType(badge, 'AppIcon')[0].props).toMatchObject({
      name: 'creation',
      color: colors.onAccent,
    });
    expect(queryByTestId(tree, 'blend-sheen')).not.toBeNull();
  });

  it('shows initials on the member hue when there is no profile picture', () => {
    const tree = BlendCover({
      members: [owner, { ...partner, avatar_url: null }],
      size: 96,
      testID: 'blend',
    });

    expect(byType(tree, 'Image')).toHaveLength(1);
    const initials = byTestId(tree, 'blend-member-1-initials');
    expect(flatStyle(initials.props.style).backgroundColor).toBe(blendHues([owner, partner])[1]);
    expect(textContent(tree)).toEqual(['L']);
    expect(flatStyle(byType(initials, 'Text')[0].props.style).color).toBe(colors.onAccent);
  });

  it('falls back to the account glyph for a member without name or picture', () => {
    const tree = BlendCover({
      members: [{ id: 5, display_name: '  ', avatar_url: null }, partner],
      size: 96,
      testID: 'blend',
    });

    const initials = byTestId(tree, 'blend-member-0-initials');
    expect(byType(initials, 'AppIcon')[0].props.name).toBe('account');
  });

  it('centres a single avatar once the partner has left', () => {
    const tree = BlendCover({ members: [owner], size: 220, testID: 'blend' });

    expect(byType(tree, 'Image')).toHaveLength(1);
    expect(queryByTestId(tree, 'blend-member-1')).toBeNull();
    const only = flatStyle(byTestId(tree, 'blend-member-0').props.style);
    expect((only.left as number) + (only.width as number) / 2).toBeCloseTo(110);
    expect((only.top as number) + (only.height as number) / 2).toBeCloseTo(110);
    expect(queryByTestId(tree, 'blend-badge')).not.toBeNull();
  });

  it('drops the badge and sheen in 40dp list rows but keeps both avatars', () => {
    const tree = BlendCover({ members: [owner, partner], size: 40, testID: 'blend' });

    expect(flatStyle(tree.props.style).borderRadius).toBe(radii.sm);
    expect(byType(tree, 'Image')).toHaveLength(2);
    expect(queryByTestId(tree, 'blend-badge')).toBeNull();
    expect(queryByTestId(tree, 'blend-sheen')).toBeNull();
    for (const index of [0, 1]) {
      const style = flatStyle(byTestId(tree, `blend-member-${index}`).props.style);
      expect(style.left as number).toBeGreaterThanOrEqual(0);
      expect((style.left as number) + (style.width as number)).toBeLessThanOrEqual(40);
    }
  });

  it('keeps compact avatars clear of the tile edge and initials at a readable size', () => {
    const noPhoto = [
      { ...owner, avatar_url: null },
      { ...partner, display_name: 'Jule Brandt', avatar_url: null },
    ];
    for (const size of [40, 48, 56]) {
      const tree = BlendCover({ members: noPhoto, size, testID: 'blend' });
      for (const index of [0, 1]) {
        const style = flatStyle(byTestId(tree, `blend-member-${index}`).props.style);
        const left = style.left as number;
        const top = style.top as number;
        const width = style.width as number;
        expect(left).toBeGreaterThanOrEqual(2);
        expect(top).toBeGreaterThanOrEqual(2);
        expect(size - (left + width)).toBeGreaterThanOrEqual(2);
        const text = byType(byTestId(tree, `blend-member-${index}-initials`), 'Text')[0];
        expect(flatStyle(text.props.style).fontSize as number)
          .toBeGreaterThanOrEqual(typography.micro.fontSize);
        // Too small for two letters: a single readable initial instead.
        expect(textContent(text)).toEqual(['J']);
      }
    }
  });

  it('keeps two-letter initials only where they reach the smallest type size', () => {
    expect(blendInitialsStyle('JD', 29)).toMatchObject({ text: 'J', fontSize: 13 });
    expect(blendInitialsStyle('JD', 21)).toMatchObject({ text: 'J', fontSize: 11 });
    expect(blendInitialsStyle('JD', 101)).toMatchObject({ text: 'JD', fontSize: 36 });
    expect(blendInitialsStyle('L', 101)).toMatchObject({ text: 'L', fontSize: 44 });
    const style = blendInitialsStyle('JD', 101);
    expect(style.lineHeight).toBeGreaterThan(style.fontSize);
    expect(style.letterSpacing).toBeLessThan(0);
  });

  it('labels itself only when asked to', () => {
    const tree = BlendCover({
      members: [owner, partner],
      size: 96,
      accessibilityLabel: 'Blend von Jana und Logge',
    });
    expect(tree.props).toMatchObject({
      accessible: true,
      accessibilityRole: 'image',
      accessibilityLabel: 'Blend von Jana und Logge',
    });
  });

  it('throws on an impossible member list instead of drawing an empty tile', () => {
    expect(() => BlendCover({ members: [], size: 96 })).toThrow(/one or two members, got 0/);
    expect(() => BlendCover({ members: [owner, partner, { ...owner, id: 99 }], size: 96 }))
      .toThrow(/one or two members, got 3/);
    expect(() => BlendCover({ members: [owner], size: 0 })).toThrow(/positive number/);
  });
});

describe('blend hues and initials', () => {
  it('derives a stable hue per member and separates colliding pairs', () => {
    expect(blendHueIndex(12)).toBe(blendHueIndex(12));
    expect(BLEND_HUES[blendHueIndex(12)]).toBe(blendHues([partner])[0]);

    const twin = Array.from({ length: 200 }, (_, id) => id + 1)
      .find((id) => id !== 12 && blendHueIndex(id) === blendHueIndex(12));
    expect(twin).toBeDefined();
    const [a, b] = blendHues([partner, { ...owner, id: twin! }]);
    expect(a).not.toBe(b);
    expect(() => blendHueIndex(1.5)).toThrow(/integer/);
  });

  it('builds one or two uppercase initials', () => {
    expect(blendInitials('jana doe')).toBe('JD');
    expect(blendInitials('Anna Lena Berg')).toBe('AB');
    expect(blendInitials('logge')).toBe('L');
    expect(blendInitials('   ')).toBeNull();
    expect(blendInitials(null)).toBeNull();
  });
});

describe('blend glow gradient', () => {
  it('lights the tile from opposite corners with fading radial gradients', () => {
    const css = blendGlowGradient('#6ea8ff', '#d6ff4b', 1);
    expect(css).toBe(
      'radial-gradient(circle at 8% 8%, #6ea8ff8c 0%, #6ea8ff38 38%, #6ea8ff00 72%), '
      + 'radial-gradient(circle at 92% 92%, #d6ff4b8c 0%, #d6ff4b38 38%, #d6ff4b00 72%)',
    );
  });

  it('dims the second corner for a single-member cover', () => {
    expect(blendGlowGradient('#6ea8ff', '#6ea8ff', 0.6)).toContain('at 92% 92%, #6ea8ff54 0%');
  });

  it('rejects colours and alphas it cannot encode', () => {
    expect(() => hexWithAlpha('red', 0.5)).toThrow('#rrggbb');
    expect(() => hexWithAlpha('#6ea8ff', 1.2)).toThrow('0..1');
    expect(() => hexWithAlpha('#6ea8ff', Number.NaN)).toThrow('0..1');
  });
});
