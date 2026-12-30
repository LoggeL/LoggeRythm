/**
 * Geometry of the Finissage summary card (plan §3.2): one pure function from the format,
 * the inner box and the content counts to a rect per block. Android
 * (`LoggeRythmWrappedGeometry.finissageLayout`) is a line-by-line port with the same base
 * sizes, floors, gaps and shrink steps; the golden rects in `tests/wrappedExhibition.test.mjs`
 * and `LoggeRythmWrappedGeometryTest` pin the same numbers. The only input that differs is
 * `reserveActionsU` (the web story stage keeps a band for its DOM buttons).
 *
 * Story, Hochformat and A4 stack the blocks (head, hero, stats, lists, accent, small print);
 * the Quadrat splits them into two columns. When the content does not fit, every size and
 * gap shrinks in 5 % steps (× 0.95) down to its minimum; if it still does not fit the layout
 * throws. Spare height goes evenly into the gaps between blocks. Without small print (a
 * finished year with every picture loaded) the card has no small-print block and no gap for it.
 */
import type { Format, Rect } from "./geometry";
import { exhibitionErrorStrings } from "./exhibitionErrorStrings";

export interface FinissageLayoutInput {
  format: Format;
  /** Inner box of the frame. */
  B: Rect;
  u: number;
  /** Top of the pigment chips (the card ends 28u above them; the Quadrat's left column, which has no chips under it, ends 16u above the box bottom). */
  chipsY: number;
  /** Height kept free above the chips for the DOM action buttons (web story stage), in u. */
  reserveActionsU: number;
  tileCount: number;
  artistRows: number;
  trackRows: number;
  smallPrintLines: number;
  showEmblem: boolean;
  showTempo: boolean;
}

/** Font sizes in px. */
export interface FinissageSizes {
  eyebrow: number;
  title: number;
  heroEyebrow: number;
  heroName: number;
  heroSub: number;
  heroSong: number;
  statNumber: number;
  statLabel: number;
  listHeader: number;
  rank: number;
  name: number;
  sub: number;
  accentLabel: number;
  tempo: number;
  small: number;
}

export interface FinissageLayout {
  columns: 1 | 2;
  /** Shrink factor the fit loop settled on (1 = base sizes). */
  scale: number;
  sizes: FinissageSizes;
  head: Rect;
  emblem: Rect | null;
  hero: Rect;
  portrait: Rect;
  /** Text column of the hero (right of the portrait). */
  heroText: Rect;
  /** Quadrat: the hero eyebrow sits above the portrait instead of in the text column. */
  heroEyebrowAbove: boolean;
  /** Quadrat: no room for the „Song des Jahres“ line (the song leads the list). */
  heroSong: boolean;
  stats: Rect;
  tiles: Rect[];
  statCols: number;
  /** Quadrat tiles carry one label line (no minutes / „von …“ sub-label). */
  statSubLabel: boolean;
  artists: Rect;
  songs: Rect;
  listHeaderH: number;
  rowH: number;
  thumb: number;
  /** Hochformat: the sub-value sits right-aligned on the name line. */
  subInline: boolean;
  accent: Rect;
  bar: Rect;
  tempo: Rect | null;
  small: Rect;
  smallLineH: number;
  /** Bottom edge the card may use (for tests: nothing is placed below it). */
  bottom: number;
}

type Stacked = "story" | "hochformat" | "a4";

/** Base sizes in u: story / hochformat / A4 (plan §3.2). */
const STACKED: Record<Stacked, {
  head: number; title: number; gaps: [number, number, number, number, number];
  hero: number; name: number; sub: number; sub2: number;
  tile: number; rowGap: number; number: number; label: number;
  header: number; row: number; rank: number; thumb: number; nameL: number;
  accent: number; small: number;
}> = {
  story: {
    head: 150, title: 96, gaps: [32, 40, 40, 36, 20],
    hero: 260, name: 80, sub: 32, sub2: 28,
    tile: 150, rowGap: 24, number: 104, label: 26,
    header: 44, row: 64, rank: 28, thumb: 48, nameL: 30,
    accent: 64, small: 32,
  },
  hochformat: {
    head: 110, title: 72, gaps: [24, 28, 28, 24, 12],
    hero: 170, name: 56, sub: 26, sub2: 24,
    tile: 110, rowGap: 16, number: 72, label: 24,
    header: 38, row: 46, rank: 24, thumb: 36, nameL: 26,
    accent: 48, small: 28,
  },
  a4: {
    head: 120, title: 80, gaps: [28, 32, 32, 28, 16],
    hero: 200, name: 64, sub: 28, sub2: 26,
    tile: 120, rowGap: 20, number: 80, label: 24,
    header: 40, row: 64, rank: 24, thumb: 44, nameL: 28,
    accent: 56, small: 30,
  },
};

const STEP = 0.95;
const MAX_STEPS = 60;

function fitError(format: Format, need: number, avail: number, u: number): Error {
  return new Error(exhibitionErrorStrings.summaryDoesNotFit(format, Math.round(need / u), Math.round(avail / u)));
}

function checkInput(i: FinissageLayoutInput): void {
  if (!(i.u > 0)) throw new Error(`Exhibition: finissage layout with invalid u ${i.u}.`);
  if (i.tileCount < 1 || i.tileCount > 6) throw new Error(exhibitionErrorStrings.summaryTiles(i.tileCount));
  if (i.artistRows < 1 || i.artistRows > 5 || i.trackRows < 1 || i.trackRows > 5) {
    throw new Error(`Exhibition: finissage lists with ${i.artistRows}/${i.trackRows} rows (1–5 expected).`);
  }
  if (!Number.isInteger(i.smallPrintLines) || i.smallPrintLines < 0) throw new Error(exhibitionErrorStrings.summarySmallPrint(i.smallPrintLines));
}

export function finissageLayout(input: FinissageLayoutInput): FinissageLayout {
  checkInput(input);
  return input.format === "quadrat" ? twoColumns(input) : stacked(input, input.format);
}

function stacked(i: FinissageLayoutInput, format: Stacked): FinissageLayout {
  const { B, u } = i;
  const P = STACKED[format];
  const Y0 = B.y + 64 * u;
  const Y1 = i.chipsY - 28 * u - i.reserveActionsU * u;
  const avail = Y1 - Y0;
  const cols = i.tileCount <= 4 ? 2 : 3;
  const rows = Math.ceil(i.tileCount / cols);
  const listRows = Math.max(i.artistRows, i.trackRows);

  const measure = (f: number) => {
    const s = (base: number, min: number) => Math.max(base * f, min) * u;
    const head = s(P.head, 100);
    const hero = s(P.hero, 150);
    const tile = s(P.tile, 96);
    const rowGap = s(P.rowGap, 8);
    const stats = rows * tile + (rows - 1) * rowGap;
    const header = s(P.header, 34);
    const row = s(P.row, 44);
    const lists = header + listRows * row;
    const accent = s(P.accent, 40);
    const smallLine = s(P.small, 28);
    const small = i.smallPrintLines * smallLine;
    const gaps = (i.smallPrintLines > 0 ? P.gaps : P.gaps.slice(0, 4)).map((g) => s(g, 8));
    const need = head + hero + stats + lists + accent + small + gaps.reduce((a, b) => a + b, 0);
    return { f, head, hero, tile, rowGap, stats, header, row, lists, accent, smallLine, small, gaps, need };
  };

  let m = measure(1);
  for (let k = 1; m.need > avail && k <= MAX_STEPS; k++) m = measure(STEP ** k);
  if (m.need > avail) throw fitError(i.format, m.need, avail, u);
  const spare = (avail - m.need) / m.gaps.length;
  const gaps = m.gaps.map((g) => g + spare);
  const f = m.f;
  const px = (base: number, min: number) => Math.max(base * f, min) * u;

  let y = Y0;
  const head: Rect = { x: B.x, y, w: B.w, h: m.head };
  const emblem = i.showEmblem ? { x: B.x + B.w - m.head, y, w: m.head, h: m.head } : null;
  y += m.head + gaps[0];
  const hero: Rect = { x: B.x, y, w: B.w, h: m.hero };
  const portrait: Rect = { x: B.x, y, w: m.hero, h: m.hero };
  const heroText: Rect = { x: B.x + m.hero + 32 * u, y, w: B.w - m.hero - 32 * u, h: m.hero };
  y += m.hero + gaps[1];
  const colGap = 24 * u;
  const tileW = (B.w - (cols - 1) * colGap) / cols;
  const stats: Rect = { x: B.x, y, w: B.w, h: m.stats };
  const tiles = Array.from({ length: i.tileCount }, (_, k) => ({
    x: B.x + (k % cols) * (tileW + colGap),
    y: y + Math.floor(k / cols) * (m.tile + m.rowGap),
    w: tileW,
    h: m.tile,
  }));
  y += m.stats + gaps[2];
  const listW = (B.w - 32 * u) / 2;
  const artists: Rect = { x: B.x, y, w: listW, h: m.lists };
  const songs: Rect = { x: B.x + listW + 32 * u, y, w: listW, h: m.lists };
  y += m.lists + gaps[3];
  const accent: Rect = { x: B.x, y, w: B.w, h: m.accent };
  const barH = px(20, 12);
  const bar: Rect = { x: B.x, y: y + m.accent - barH, w: 0.62 * B.w, h: barH };
  const tempo = i.showTempo ? { x: B.x + 0.62 * B.w + 32 * u, y, w: 0.38 * B.w - 32 * u, h: m.accent } : null;
  y += m.accent + (gaps[4] ?? 0);
  const small: Rect = { x: B.x, y, w: B.w, h: m.small };

  return {
    columns: 1,
    scale: f,
    sizes: {
      eyebrow: px(26, 24),
      title: px(P.title, 56),
      heroEyebrow: px(26, 24),
      heroName: px(P.name, 44),
      heroSub: px(P.sub, 24),
      heroSong: px(P.sub2, 24),
      statNumber: px(P.number, 56),
      statLabel: px(P.label, 24),
      listHeader: px(26, 24),
      rank: px(P.rank, 24),
      name: px(P.nameL, 24),
      sub: 24 * u,
      accentLabel: 24 * u,
      tempo: px(48, 32),
      small: 24 * u,
    },
    head, emblem, hero, portrait, heroText, heroEyebrowAbove: false, heroSong: true,
    stats, tiles, statCols: cols, statSubLabel: true,
    artists, songs, listHeaderH: m.header, rowH: m.row, thumb: px(P.thumb, 32), subInline: format === "hochformat",
    accent, bar, tempo, small, smallLineH: m.smallLine,
    bottom: Y1,
  };
}

/** Quadrat: head, hero and stats on the left; both lists, accent and small print on the right. */
function twoColumns(i: FinissageLayoutInput): FinissageLayout {
  const { B, u } = i;
  const Y0 = B.y + 64 * u;
  const leftBottom = B.y + B.h - 16 * u;
  const rightBottom = i.chipsY - 28 * u - i.reserveActionsU * u;
  const colW = 0.5 * B.w - 16 * u;
  const xR = B.x + 0.5 * B.w + 16 * u;
  const cols = 2;
  const rows = Math.ceil(i.tileCount / cols);

  const measure = (f: number) => {
    const s = (base: number, min: number) => Math.max(base * f, min) * u;
    const head = s(100, 88);
    const heroEyebrow = s(32, 30);
    const portrait = s(180, 110);
    const hero = heroEyebrow + 8 * u + portrait;
    const tile = s(104, 88);
    const rowGap = s(16, 8);
    const stats = rows * tile + (rows - 1) * rowGap;
    const leftGaps = [s(24, 8), s(28, 8)];
    const left = head + hero + stats + leftGaps[0] + leftGaps[1];

    const header = s(36, 30);
    const row = s(44, 38);
    const listA = header + i.artistRows * row;
    const listS = header + i.trackRows * row;
    const accent = s(48, 40);
    const smallLine = s(30, 28);
    const small = i.smallPrintLines * smallLine;
    const rightGaps = i.smallPrintLines > 0 ? [s(24, 8), s(24, 8), s(16, 8)] : [s(24, 8), s(24, 8)];
    const right = listA + listS + accent + small + rightGaps.reduce((a, b) => a + b, 0);
    return { f, head, heroEyebrow, portrait, hero, tile, rowGap, stats, leftGaps, left, header, row, listA, listS, accent, smallLine, small, rightGaps, right };
  };

  const fits = (m: ReturnType<typeof measure>) => m.left <= leftBottom - Y0 && m.right <= rightBottom - Y0;
  let m = measure(1);
  for (let k = 1; !fits(m) && k <= MAX_STEPS; k++) m = measure(STEP ** k);
  if (m.left > leftBottom - Y0) throw fitError(i.format, m.left, leftBottom - Y0, u);
  if (m.right > rightBottom - Y0) throw fitError(i.format, m.right, rightBottom - Y0, u);
  const f = m.f;
  const px = (base: number, min: number) => Math.max(base * f, min) * u;
  const leftSpare = (leftBottom - Y0 - m.left) / m.leftGaps.length;
  const rightSpare = (rightBottom - Y0 - m.right) / m.rightGaps.length;
  const lg = m.leftGaps.map((g) => g + leftSpare);
  const rg = m.rightGaps.map((g) => g + rightSpare);

  let y = Y0;
  const head: Rect = { x: B.x, y, w: colW, h: m.head };
  y += m.head + lg[0];
  const hero: Rect = { x: B.x, y, w: colW, h: m.hero };
  const portrait: Rect = { x: B.x, y: y + m.heroEyebrow + 8 * u, w: m.portrait, h: m.portrait };
  const heroText: Rect = { x: B.x + m.portrait + 20 * u, y: portrait.y, w: colW - m.portrait - 20 * u, h: m.portrait };
  y += m.hero + lg[1];
  const colGap = 20 * u;
  const tileW = (colW - colGap) / cols;
  const stats: Rect = { x: B.x, y, w: colW, h: m.stats };
  const tiles = Array.from({ length: i.tileCount }, (_, k) => ({
    x: B.x + (k % cols) * (tileW + colGap),
    y: y + Math.floor(k / cols) * (m.tile + m.rowGap),
    w: tileW,
    h: m.tile,
  }));

  let yr = Y0;
  const artists: Rect = { x: xR, y: yr, w: colW, h: m.listA };
  yr += m.listA + rg[0];
  const songs: Rect = { x: xR, y: yr, w: colW, h: m.listS };
  yr += m.listS + rg[1];
  const accent: Rect = { x: xR, y: yr, w: colW, h: m.accent };
  const barH = px(20, 12);
  // The bar takes the left part of the row; the tempo sits inline to its right.
  const bar: Rect = { x: xR, y: yr + m.accent - barH, w: i.showTempo ? 0.55 * colW : colW, h: barH };
  const tempo = i.showTempo ? { x: xR + 0.55 * colW + 20 * u, y: yr, w: 0.45 * colW - 20 * u, h: m.accent } : null;
  yr += m.accent + (rg[2] ?? 0);
  const small: Rect = { x: xR, y: yr, w: colW, h: m.small };

  return {
    columns: 2,
    scale: f,
    sizes: {
      eyebrow: px(24, 24),
      title: px(64, 56),
      heroEyebrow: px(24, 24),
      heroName: px(48, 36),
      heroSub: px(24, 24),
      heroSong: px(24, 24),
      statNumber: px(64, 56),
      statLabel: px(24, 24),
      listHeader: px(24, 24),
      rank: px(24, 24),
      name: px(26, 24),
      sub: 24 * u,
      accentLabel: 24 * u,
      tempo: px(40, 32),
      small: 24 * u,
    },
    head, emblem: null, hero, portrait, heroText, heroEyebrowAbove: true, heroSong: false,
    stats, tiles, statCols: cols, statSubLabel: false,
    artists, songs, listHeaderH: m.header, rowH: m.row, thumb: px(36, 30), subInline: true,
    accent, bar, tempo, small, smallLineH: m.smallLine,
    bottom: rightBottom,
  };
}
