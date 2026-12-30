/** Shared painter context: payload, images, fonts, options and wall colours. */
import type { ExhibitId, WallId, WrappedExhibition, ExWallColors } from "./contract";
import { exhibitionErrorStrings } from "./exhibitionErrorStrings";
import type { Frame } from "./grid";
import type { Rect } from "./geometry";
import { rgba } from "./color";

export interface ImageBank {
  /** Decoded image for a URL, or `null` when its load failed (see {@link failure}). */
  get(url: string): CanvasImageSource | null;
  /** Load error for a URL that failed, else `null`. Throws for URLs never requested. */
  failure(url: string): string | null;
  readonly failures: readonly { url: string; error: string }[];
  /** Free the decoded images (scene replaced); later reads throw. */
  close(): void;
}

export interface FontFamilies {
  display: string;
  sans: string;
  mono: string;
}

export interface Focus {
  key: string;
  x: number;
  y: number;
}

export interface PaintOptions {
  wall: WallId;
  /** Museumsschild (exhibit number, material, dimensions, unikat); off by default, never in the story. */
  werkschild: boolean;
  zahlen: boolean;
  name: boolean;
  abstrakt: boolean;
  mode: "story" | "poster";
  /** Die Fünf step (0 guess board, 1..n−1 countdown #n…#2; without the Ohrwurm 0..n−1 = #n…#1). */
  step: number;
  guessResult: "correct" | "wrong" | "none";
  guessedTrack: number | null;
  /** Web interaction highlight (story only). */
  focus: Focus | null;
  /** Milliseconds since the draw completed (ambient motion), 0 on posters. */
  ambientMs: number;
  /** The WebGL particle field draws the Signatur dots (story stage only). */
  particleDots: boolean;
  /**
   * Smallest text size in frame pixels (story: 10 CSS px at the current stage scale, so labels
   * stay legible on a phone); 0 on posters, which print at their designed sizes.
   */
  minTextPx: number;
}

export function defaultOptions(data: WrappedExhibition, overrides: Partial<PaintOptions> = {}): PaintOptions {
  return {
    wall: data.palette.default_wall,
    werkschild: false,
    zahlen: true,
    name: true,
    abstrakt: false,
    mode: "story",
    step: 0,
    guessResult: "none",
    guessedTrack: null,
    focus: null,
    ambientMs: 0,
    particleDots: false,
    minTextPx: 0,
    ...overrides,
  };
}

export interface Scene {
  data: WrappedExhibition;
  images: ImageBank;
  fonts: FontFamilies;
}

export interface WallPalette extends ExWallColors {
  /** Stroke/fill colour of pigment i on this wall (5 = grisaille at 35 %). */
  pig: (i: number) => string;
  /** Opaque pigment colour (grisaille opaque) — for fills that need solid colour. */
  pigSolid: (i: number) => string;
  /** Text drawn in pigment colour. */
  pigText: (i: number) => string;
  gold: [string, string, string];
}

export function wallPalette(data: WrappedExhibition, wall: WallId): WallPalette {
  const walls = data.palette.walls[wall];
  const pigments = data.palette.pigments;
  const check = (i: number) => {
    if (!Number.isInteger(i) || i < 0 || i > 5) throw new Error(`Exhibition: invalid pigment index ${i}.`);
  };
  return {
    ...walls,
    pig: (i) => {
      check(i);
      return i === 5 ? rgba(walls.grisaille, 0.35) : pigments[i].on_wall[wall];
    },
    pigSolid: (i) => {
      check(i);
      return i === 5 ? walls.grisaille : pigments[i].on_wall[wall];
    },
    pigText: (i) => {
      check(i);
      return i === 5 ? walls.muted : pigments[i].text[wall];
    },
    gold: [data.palette.gold[0], data.palette.gold[1], data.palette.gold[2]],
  };
}

export interface PaintEnv {
  scene: Scene;
  data: WrappedExhibition;
  frame: Frame;
  opts: PaintOptions;
  colors: WallPalette;
  u: number;
  A: Rect;
}

/** `art` narrows the art box (the frame's A minus the art legend below it). */
export function makeEnv(scene: Scene, frame: Frame, opts: PaintOptions, art: Rect = frame.A): PaintEnv {
  return {
    scene,
    data: scene.data,
    frame,
    opts,
    colors: wallPalette(scene.data, opts.wall),
    u: frame.u,
    A: art,
  };
}

/** Clamp a font size (px) to the story minimum. */
export function minText(opts: PaintOptions, sizePx: number): number {
  return Math.max(sizePx, opts.minTextPx);
}

export type StageKey = ExhibitId;

/** Read the canvas font families from the next/font CSS variables (§4.2). */
export function readFontFamilies(root: Element = document.documentElement): FontFamilies {
  const style = getComputedStyle(root);
  const read = (name: string) => {
    const value = style.getPropertyValue(name).trim();
    if (!value) throw new Error(`Exhibition: font variable ${name} is not set (layout.tsx).`);
    return value;
  };
  return {
    display: read("--font-display-face"),
    sans: read("--font-geist-sans"),
    mono: read("--font-geist-mono"),
  };
}

/** Canvas needs the three bundled faces. next/font also lists a local
 * Arial fallback. Firefox can reject the entire stack if Arial is absent
 * even when all of the required web fonts have already loaded. */
export async function loadExhibitionFonts(
  families: FontFamilies,
  fonts: Pick<FontFaceSet, "load" | "ready"> = document.fonts,
): Promise<void> {
  const primary = (stack: string) => stack.split(",", 1)[0].trim();
  const display = primary(families.display);
  const sans = primary(families.sans);
  const mono = primary(families.mono);
  const specs = [
    `300 100px ${display}`,
    `condensed 300 100px ${display}`,
    `700 100px ${display}`,
    `400 40px ${sans}`,
    `500 40px ${sans}`,
    `400 30px ${mono}`,
    `500 30px ${mono}`,
  ];
  await Promise.all(specs.map(async (spec) => {
    try {
      // i18n-ignore: sample text that makes the browser load the letters, never shown
      const faces = await fonts.load(spec, "Hörjahr 0123456789");
      if (!faces.length) throw new Error(`No matching face for ${spec}`);
    } catch (cause) {
      throw new Error(exhibitionErrorStrings.fontFailed, { cause });
    }
  }));
  await fonts.ready;
}
