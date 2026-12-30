/**
 * Scene choice for the fullscreen visualizer.
 *
 * Every song gets a scene in three steps:
 *  1. Metadata: the album's Deezer genre picks a scene at once.
 *  2. Listening: features measured from the live spectrum (see genreListener)
 *     confirm that choice, decide it when there is no usable genre, or
 *     overrule a genre that clearly does not match the sound.
 *  3. The per-song fingerprint (see sceneFingerprint) varies the chosen scene.
 */

import { visualizerStrings } from "./visualizerStrings";

export const SCENE_KEYS = ["laser", "monolith", "sparks", "bubbles", "smoke", "aurora", "steps", "aura"] as const;
export type SceneKey = (typeof SCENE_KEYS)[number];

/** Scenes a genre (or the listener) can lead to. */
export const GENRE_SCENES = ["laser", "monolith", "sparks", "bubbles", "smoke", "aurora"] as const;
export type GenreScene = (typeof GENRE_SCENES)[number];

/** Shown while no genre fits yet: the brand step grid. */
export const UNDECIDED_SCENE: SceneKey = "steps";

/**
 * Deezer genre id → scene (ids from api.deezer.com/genre). Genres not listed
 * (Folk, Country, Reggae, Latin, Deutsche Musik, Kids, Hörbücher …) have no
 * fitting scene; for them listening decides.
 */
export const DEEZER_GENRE_SCENES: Readonly<Record<string, GenreScene>> = {
  "106": "laser", // Electro
  "113": "laser", // Dance
  "116": "monolith", // Rap/Hip Hop
  "152": "sparks", // Rock
  "464": "sparks", // Heavy Metal
  "85": "sparks", // Alternative
  "132": "bubbles", // Pop
  "165": "bubbles", // R&B
  "129": "smoke", // Jazz
  "169": "smoke", // Soul & Funk
  "153": "smoke", // Blues
  "98": "aurora", // Klassik
  "173": "aurora", // Filme/Videospiele
};

export interface GenreRef { readonly id: string; readonly name: string }

/** "auto" is what saves from before the first chosen scene hold: only the cover is shown. */
export type ScenePreference = "auto" | SceneKey;

export function isSceneKey(value: unknown): value is SceneKey {
  return typeof value === "string" && (SCENE_KEYS as readonly string[]).includes(value);
}

/* ---------------------------------------------------------- preferences */

export interface VisualizerPreferences {
  enabled: boolean;
  scene: ScenePreference;
}
export const VISUALIZER_PREFERENCES_KEY = "player:visualizer";
export const INITIAL_VISUALIZER_PREFERENCES: VisualizerPreferences = { enabled: false, scene: "auto" };

/** The scene that runs behind the poster, or null when only the cover is shown. */
export function activeScene({ enabled, scene }: VisualizerPreferences): SceneKey | null {
  return enabled && scene !== "auto" ? scene : null;
}

/** Off keeps the scene for the next time; on without one starts with the first. */
export function toggledVisualizerPreferences(current: VisualizerPreferences): VisualizerPreferences {
  if (activeScene(current)) return { ...current, enabled: false };
  return { enabled: true, scene: current.scene === "auto" ? SCENE_KEYS[0] : current.scene };
}

/** Advance the persisted visualizer preference: off -> laser -> ... -> aura -> off. */
export function nextCycledVisualizerPreferences(current: VisualizerPreferences): VisualizerPreferences {
  const scene = activeScene(current);
  const next = scene ? SCENE_KEYS.indexOf(scene) + 1 : 0;
  return next < SCENE_KEYS.length ? { enabled: true, scene: SCENE_KEYS[next] } : { enabled: false, scene: "auto" };
}

/** `mode` is the scene choice of the retired three-scene visualizer; it is dropped. */
const LEGACY_PREFERENCE_KEYS = new Set(["mode"]);

export function validateVisualizerPreferences(value: unknown): VisualizerPreferences {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(visualizerStrings.savedNotObject);
  }
  const { enabled, scene, ...rest } = value as Record<string, unknown>;
  if (typeof enabled !== "boolean") {
    throw new Error(visualizerStrings.savedBadSwitch(JSON.stringify(enabled)));
  }
  // Saved before the scene choice existed (no `scene` key): automatic.
  if (scene !== undefined && scene !== "auto" && !isSceneKey(scene)) {
    throw new Error(visualizerStrings.savedUnknownScene(JSON.stringify(scene)));
  }
  const unknown = Object.keys(rest).filter((key) => !LEGACY_PREFERENCE_KEYS.has(key));
  if (unknown.length) {
    throw new Error(visualizerStrings.savedUnknownFields(unknown.join(", ")));
  }
  return { enabled, scene: scene === undefined ? "auto" : scene };
}

/** The first of an album's genres that has a scene, or null when none does. */
export function metadataScene(genres: readonly GenreRef[]): { scene: GenreScene; genre: string } | null {
  for (const genre of genres) {
    const scene = DEEZER_GENRE_SCENES[genre.id];
    if (scene) return { scene, genre: genre.name };
  }
  return null;
}

/* ------------------------------------------------------------- decision */

/** What metadata says about the current track. */
export type MetadataState =
  | { kind: "loading" }
  | { kind: "genre"; scene: GenreScene; genre: string }
  /** No album, no genres, or only genres without a scene. `names` lists the latter. */
  | { kind: "none"; names: readonly string[] }
  | { kind: "error"; message: string };

export interface SceneGuess { readonly scene: GenreScene; readonly p: number }

export type DecisionSource = "pending" | "metadata" | "listening";

export interface SceneDecision {
  scene: SceneKey;
  source: DecisionSource;
  /** Final for this track: later listening no longer changes it. */
  locked: boolean;
  /** One sentence on why this scene runs, in the app language of that moment. */
  detail: string;
  /** Consecutive evaluations in which listening disagreed with metadata. */
  dissent: number;
}

/** Listening needs this much music before its guess counts. */
export const LISTEN_SECONDS = 6;
/** After this long without a confident override, metadata stands. */
export const SETTLE_SECONDS = 10;
/** Confidence the listener needs to decide a track without usable metadata. */
export const DECIDE_CONFIDENCE = 0.45;
/** Confidence the listener needs to overrule a Deezer genre; high while its references are uncalibrated … */
export const OVERRIDE_CONFIDENCE = 0.75;
/** … held for this many consecutive evaluations (~0.5 s apart). */
export const OVERRIDE_STREAK = 4;

const percent = (p: number) => Math.round(p * 100);

export function initialDecision(metadata: MetadataState): SceneDecision {
  switch (metadata.kind) {
    case "genre":
      return { scene: metadata.scene, source: "metadata", locked: false, dissent: 0, detail: visualizerStrings.genreUnconfirmed(metadata.genre) };
    case "loading":
      return { scene: UNDECIDED_SCENE, source: "pending", locked: false, dissent: 0, detail: visualizerStrings.genreLoading };
    case "none":
      return {
        scene: UNDECIDED_SCENE, source: "pending", locked: false, dissent: 0,
        detail: metadata.names.length
          ? visualizerStrings.genreWithoutScene(metadata.names.join(", "))
          : visualizerStrings.noGenre,
      };
    case "error":
      return { scene: UNDECIDED_SCENE, source: "pending", locked: false, dissent: 0, detail: visualizerStrings.genreFailed(metadata.message) };
  }
}

/**
 * One evaluation step. `guesses` is the listener's ranking (best first) or
 * null while it has too little signal; `seconds` is how much music it heard.
 */
export function advanceDecision(
  current: SceneDecision,
  metadata: MetadataState,
  guesses: readonly SceneGuess[] | null,
  seconds: number,
): SceneDecision {
  if (current.locked || !guesses?.length || seconds < LISTEN_SECONDS) return current;
  const top = guesses[0];
  if (metadata.kind !== "genre") {
    if (metadata.kind === "loading" || top.p < DECIDE_CONFIDENCE) return current;
    return { scene: top.scene, source: "listening", locked: true, dissent: 0, detail: visualizerStrings.heard(percent(top.p), visualizerStrings.scenes[top.scene]) };
  }
  if (top.scene === metadata.scene) {
    return { ...current, scene: metadata.scene, source: "metadata", locked: true, dissent: 0, detail: visualizerStrings.genreConfirmed(metadata.genre, percent(top.p)) };
  }
  const dissent = top.p >= OVERRIDE_CONFIDENCE ? current.dissent + 1 : 0;
  if (dissent >= OVERRIDE_STREAK) {
    return { scene: top.scene, source: "listening", locked: true, dissent, detail: visualizerStrings.genreOverruled(metadata.genre, visualizerStrings.scenes[top.scene], percent(top.p)) };
  }
  if (seconds >= SETTLE_SECONDS && dissent === 0) {
    return { ...current, locked: true, dissent, detail: visualizerStrings.genreSettled(metadata.genre) };
  }
  return dissent === current.dissent ? current : { ...current, dissent };
}

/* ---------------------------------------------------------- fingerprint */

/** Per-song variation of a scene: stable for a track id, different across tracks. */
export interface SceneFingerprint {
  /** Polygon sides / symmetry, 3..8. */
  sym: number;
  /** Motion speed factor, 0.8..1.25. */
  speed: number;
  /** Particle / dot density factor, 0.7..1.3. */
  density: number;
  /** Rotation direction and amount, -1..1. */
  twist: number;
}

function hashString(value: string): number {
  let h = 2166136261;
  for (const ch of value) { h ^= ch.codePointAt(0)!; h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export function seededRandom(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function sceneFingerprint(trackId: string): SceneFingerprint {
  if (!trackId) throw new Error("Visualizer fingerprint needs a track id.");
  const random = seededRandom(hashString(trackId));
  return {
    sym: 3 + Math.floor(random() * 6),
    speed: 0.8 + random() * 0.45,
    density: 0.7 + random() * 0.6,
    twist: random() * 2 - 1,
  };
}
