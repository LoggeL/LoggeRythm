import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LyricsLine, Track } from '../api/types';
import { clearArtworkPaletteCache } from '../hooks/artworkPaletteModel';

const mocks = vi.hoisted(() => ({
  extractArtworkPalette: vi.fn(),
  shareLyricsCardNative: vi.fn(),
}));

vi.mock('react-native', () => ({ Share: { share: vi.fn() } }));
vi.mock('../player/nativeAudioCraft', () => mocks);
vi.mock('../components/player/NowPlayingArtwork', () => ({
  NOW_PLAYING_BACKDROP_COVER_SIZE: 480,
}));
vi.mock('../config', () => ({
  getCurrentApiBase: () => 'https://music.example.test',
}));

const {
  extendLyricsSelection,
  MAX_LYRICS_CARD_LINES,
  selectedLyricsText,
  shareLyricsCard,
  startLyricsSelection,
} = await import('./lyricsCard');

const lines: LyricsLine[] = [
  { t: 1, text: 'One' },
  { t: 2, text: 'Two' },
  { t: 3, text: '' },
  { t: 4, text: 'Four' },
  { t: 5, text: 'Five' },
  { t: 6, text: 'Six' },
  { t: 7, text: 'Seven' },
];

const track = {
  id: '3135556',
  title: 'Harder, Better',
  artist: 'Daft Punk',
  album: 'Discovery',
  album_id: '302127',
  cover: 'https://cdn.example.test/images/cover/abc/250x250-000000-80-0-0.jpg',
  duration_sec: 224,
} as unknown as Track;

describe('lyrics card selection', () => {
  it('extends from the anchor and caps at five consecutive lines', () => {
    const start = startLyricsSelection(lines, 1);
    expect(start).toEqual({ anchor: 1, start: 1, end: 1 });

    const down = extendLyricsSelection(lines, start, 6);
    expect(down.selection).toEqual({ anchor: 1, start: 1, end: 5 });
    expect(down.limited).toBe(true);
    expect(down.selection.end - down.selection.start + 1).toBe(MAX_LYRICS_CARD_LINES);

    const up = extendLyricsSelection(lines, down.selection, 0);
    expect(up).toEqual({ selection: { anchor: 1, start: 0, end: 1 }, limited: false });
  });

  it('refuses to anchor on an instrumental gap and drops gaps from the card text', () => {
    expect(() => startLyricsSelection(lines, 2)).toThrow('instrumental');
    expect(selectedLyricsText(lines, { anchor: 1, start: 1, end: 3 })).toEqual(['Two', 'Four']);
  });
});

describe('shareLyricsCard', () => {
  beforeEach(() => {
    clearArtworkPaletteCache();
    mocks.extractArtworkPalette.mockReset();
    mocks.shareLyricsCardNative.mockReset().mockResolvedValue(undefined);
  });

  it('renders the selected lines on a cover-derived background', async () => {
    mocks.extractArtworkPalette.mockResolvedValue({
      vibrant: '#ff0000',
      darkVibrant: '#440011',
      muted: null,
      darkMuted: '#222222',
      dominant: '#888888',
    });
    await shareLyricsCard(track, lines, { anchor: 0, start: 0, end: 1 });
    expect(mocks.extractArtworkPalette).toHaveBeenCalledWith(
      'https://cdn.example.test/images/cover/abc/480x480-000000-80-0-0.jpg',
    );
    expect(mocks.shareLyricsCardNative).toHaveBeenCalledWith(expect.objectContaining({
      lines: ['One', 'Two'],
      title: 'Harder, Better',
      backgroundColor: '#440011',
      shareText: expect.stringContaining('One\nTwo'),
    }));
  });

  it('fails loudly when the cover palette cannot be extracted', async () => {
    mocks.extractArtworkPalette.mockRejectedValue(new Error('artwork-http-404'));
    await expect(
      shareLyricsCard(track, lines, { anchor: 0, start: 0, end: 0 }),
    ).rejects.toThrow('artwork-http-404');
    expect(mocks.shareLyricsCardNative).not.toHaveBeenCalled();
  });
});
