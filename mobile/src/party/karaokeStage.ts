import type { KaraokeLine } from '../api/types';

export type StageAction = 'play' | 'pause' | 'seek' | 'state';

export interface StageStatus {
  playing: boolean;
  buffering: boolean;
  ended: boolean;
  position: number;
}

export interface KaraokePort {
  open(owner: string, trackId: string, origin: string, account: string): Promise<void>;
  control(owner: string, action: StageAction, seconds: number): Promise<StageStatus>;
  close(owner: string): Promise<void>;
}

export function stageClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError('Invalid karaoke playback time');
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

/** The latest started line is active. Before the vocal entry only the upcoming line is shown. */
export function activeLine(lines: readonly KaraokeLine[], at: number): number {
  let index = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].t <= at && (index === -1 || lines[i].t >= lines[index].t)) index = i;
  }
  return index;
}

/** Preserve every character, even if word alignment leaves gaps between recognized syllables. */
export function lineParts(line: KaraokeLine, at: number): { text: string; sung: boolean }[] {
  const parts: { text: string; sung: boolean }[] = [];
  let from = 0;
  for (const word of line.words ?? []) {
    const text = word.text.trim();
    if (!text) continue;
    const start = line.text.indexOf(text, from);
    if (start < 0) continue;
    if (start > from) parts.push({ text: line.text.slice(from, start), sung: at >= word.t });
    parts.push({ text, sung: at >= word.t });
    from = start + text.length;
  }
  if (from < line.text.length) parts.push({ text: line.text.slice(from), sung: at >= line.t });
  return parts;
}
