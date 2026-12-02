import type { LyricsLine, Track } from '../api/types';
import { trackArtistLabel } from '../api/trackArtists';
import { usableHiResCover } from '../components/player/coverUrl';
import { NOW_PLAYING_BACKDROP_COVER_SIZE } from '../components/player/NowPlayingArtwork';
import { getCachedArtworkPalette, setCachedArtworkPalette } from '../hooks/artworkPaletteModel';
import { strings } from '../localization';
import {
  extractArtworkPalette,
  shareLyricsCardNative,
  type ArtworkPaletteResult,
} from '../player/nativeAudioCraft';
import { colors } from '../theme';
import { buildTrackShareUrl } from './outboundShare';

/** A share card holds at most this many consecutive lyric lines. */
export const MAX_LYRICS_CARD_LINES = 5;

/** Consecutive, inclusive line range anchored at the long-pressed line. */
export interface LyricsSelection {
  readonly anchor: number;
  readonly start: number;
  readonly end: number;
}

export interface LyricsSelectionUpdate {
  readonly selection: LyricsSelection;
  /** True when the tapped line lay beyond the 5-line limit and the range was capped. */
  readonly limited: boolean;
}

function assertLineIndex(lines: readonly LyricsLine[], index: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= lines.length) {
    throw new RangeError(`Lyric line index ${String(index)} is out of bounds`);
  }
}

/** Long-press entry: a selection always starts on a line that has text. */
export function startLyricsSelection(
  lines: readonly LyricsLine[],
  index: number,
): LyricsSelection {
  assertLineIndex(lines, index);
  if (lines[index].text.trim().length === 0) {
    throw new Error('Cannot start a lyrics card selection on an empty instrumental line');
  }
  return { anchor: index, start: index, end: index };
}

/**
 * Tap in selection mode: the range spans from the anchor to the tapped line,
 * capped to {@link MAX_LYRICS_CARD_LINES} lines on the tapped side.
 */
export function extendLyricsSelection(
  lines: readonly LyricsLine[],
  selection: LyricsSelection,
  index: number,
): LyricsSelectionUpdate {
  assertLineIndex(lines, index);
  const reach = MAX_LYRICS_CARD_LINES - 1;
  const capped = Math.max(selection.anchor - reach, Math.min(selection.anchor + reach, index));
  return {
    selection: {
      anchor: selection.anchor,
      start: Math.min(selection.anchor, capped),
      end: Math.max(selection.anchor, capped),
    },
    limited: capped !== index,
  };
}

export function isLineSelected(selection: LyricsSelection | null, index: number): boolean {
  return selection !== null && index >= selection.start && index <= selection.end;
}

/** Selected lyric text for the card; blank instrumental gaps inside the range are dropped. */
export function selectedLyricsText(
  lines: readonly LyricsLine[],
  selection: LyricsSelection,
): string[] {
  assertLineIndex(lines, selection.start);
  assertLineIndex(lines, selection.end);
  if (selection.end - selection.start + 1 > MAX_LYRICS_CARD_LINES) {
    throw new RangeError('Lyrics card selection exceeds the line limit');
  }
  const text = lines
    .slice(selection.start, selection.end + 1)
    .map((line) => line.text.trim())
    .filter((line) => line.length > 0);
  if (text.length === 0) {
    throw new Error('Lyrics card selection contains no text');
  }
  return text;
}

/** Card background: the darker, still-coloured end of the cover palette (white text stays legible). */
export function lyricsCardBackground(palette: ArtworkPaletteResult): string {
  return palette.darkVibrant ?? palette.darkMuted ?? palette.dominant;
}

/**
 * Cover-derived background. A track without any artwork is a real, expected
 * state and gets the brand Ink card; a palette extraction failure is not and
 * propagates to the caller.
 */
export async function resolveLyricsCardBackground(cover: string | null | undefined): Promise<string> {
  // Same URL as the Now Playing backdrop, so the palette is normally cached already.
  const uri = usableHiResCover(cover, NOW_PLAYING_BACKDROP_COVER_SIZE);
  if (uri === null) return colors.background;
  const cached = getCachedArtworkPalette(uri);
  if (cached !== undefined) return lyricsCardBackground(cached);
  const palette = await extractArtworkPalette(uri);
  setCachedArtworkPalette(uri, palette);
  return lyricsCardBackground(palette);
}

export async function shareLyricsCard(
  track: Track,
  lines: readonly LyricsLine[],
  selection: LyricsSelection,
): Promise<void> {
  const selected = selectedLyricsText(lines, selection);
  const artist = trackArtistLabel(track);
  const url = buildTrackShareUrl(track);
  const backgroundColor = await resolveLyricsCardBackground(track.cover);
  await shareLyricsCardNative({
    lines: selected,
    title: track.title,
    artist,
    backgroundColor,
    shareText: strings.share.lyricQuoteMessage(selected.join('\n'), track.title, artist, url),
    chooserTitle: strings.player.lyrics.shareCard,
  });
}
