import { describe, expect, it, vi } from 'vitest';
import { byType } from '../test/render';
import { PlaylistArtwork, resolveBlendMembers, type PlaylistArtworkSource } from './PlaylistArtwork';
import { Artwork, BlendCover } from './ui';

vi.mock('react-native', () => ({
  Image: 'Image',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('./AppIcon', () => ({ default: 'AppIcon' }));

const apiBase = 'https://music.test';
const plain: PlaylistArtworkSource = {
  id: 4,
  name: 'Roadtrip',
  cover_url: '/covers/4.jpg',
  is_blend: false,
  blend_members: [],
};
const blend: PlaylistArtworkSource = {
  id: 9,
  name: 'Blend: Jana × Logge',
  cover_url: '/covers/9.jpg',
  is_blend: true,
  blend_members: [
    { id: 3, display_name: 'Jana', avatar_url: '/api/users/3/avatar?v=2' },
    { id: 12, display_name: 'Logge', avatar_url: null },
  ],
};

describe('PlaylistArtwork', () => {
  it('draws an ordinary playlist with its resolved cover Artwork', () => {
    const tree = PlaylistArtwork({ playlist: plain, apiBase, size: 56, testID: 'cover' });

    expect(tree.type).toBe(Artwork);
    expect(tree.props).toMatchObject({
      uri: 'https://music.test/covers/4.jpg',
      size: 56,
      icon: 'playlist-music',
      testID: 'cover',
    });
  });

  it('draws a blend from its members, not from the first track cover', () => {
    const tree = PlaylistArtwork({ playlist: blend, apiBase, size: 96, testID: 'cover' });

    expect(tree.type).toBe(BlendCover);
    expect(tree.props.members).toEqual([
      { id: 3, display_name: 'Jana', avatar_url: 'https://music.test/api/users/3/avatar?v=2' },
      { id: 12, display_name: 'Logge', avatar_url: null },
    ]);
    expect(byType(tree, 'Image').map((image) => image.props.source)).toEqual([
      { uri: 'https://music.test/api/users/3/avatar?v=2' },
    ]);
  });

  it('keeps a blend whose partner left as a one-member cover', () => {
    expect(resolveBlendMembers({ ...blend, blend_members: [blend.blend_members[0]] }, apiBase))
      .toHaveLength(1);
  });

  it('fails loudly when the blend contract fields are missing or contradictory', () => {
    const legacy = { ...plain } as Partial<PlaylistArtworkSource>;
    delete legacy.is_blend;
    expect(() => resolveBlendMembers(legacy as PlaylistArtworkSource, apiBase))
      .toThrow(/Playlist 4 \("Roadtrip"\) has no boolean is_blend flag/);
    expect(() => resolveBlendMembers({ ...blend, blend_members: [] }, apiBase))
      .toThrow(/needs one or two blend_members, got 0/);
    expect(() => resolveBlendMembers({ ...plain, blend_members: blend.blend_members }, apiBase))
      .toThrow(/is not a blend but carries 2 blend_members/);
    expect(() =>
      resolveBlendMembers(
        { ...blend, blend_members: [{ id: 3, display_name: 'Jana', avatar_url: 'http://x.test/a' }] },
        apiBase,
      ),
    ).toThrow(/must use https/);
  });
});
