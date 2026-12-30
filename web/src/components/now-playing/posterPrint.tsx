"use client";

import type { CSSProperties, RefObject } from "react";
import { useCoverColors } from "@/hooks/useCoverColors";
import { useLocalJson } from "@/hooks/useLocalJson";
import { cssRgb, posterInks } from "@/lib/poster";
import {
  INITIAL_VISUALIZER_PREFERENCES,
  VISUALIZER_PREFERENCES_KEY,
  validateVisualizerPreferences,
  type VisualizerPreferences,
} from "@/lib/visualizerScenes";
import FullscreenVisualizer, { type VisualizerStatus } from "@/components/FullscreenVisualizer";
import SceneVisualizer from "@/components/SceneVisualizer";
import { InvertIcon } from "@/components/icons";
import { useStrings } from "@/hooks/useStrings";
import { nowPlayingStrings } from "./nowPlayingStrings";

/** How a poster is printed; the fullscreen player and the Jam's party screen share it. */

const NIGHT_KEY = "player:poster-night";

function validateNight(value: unknown): boolean {
  if (typeof value !== "boolean") {
    throw new Error(nowPlayingStrings.invalidLights(JSON.stringify(value)));
  }
  return value;
}

/** The two inks from the cover, day or night, and the scene running behind the poster. */
export function usePosterPrint(cover: string | undefined) {
  const [storedPreferences, setPreferences] = useLocalJson<VisualizerPreferences>(VISUALIZER_PREFERENCES_KEY, INITIAL_VISUALIZER_PREFERENCES);
  const preferences = validateVisualizerPreferences(storedPreferences);
  const scene = preferences.enabled && preferences.scene !== "auto" ? preferences.scene : null;
  const [storedNight, setStoredNight] = useLocalJson<boolean>(NIGHT_KEY, false);
  // The visualizer scenes are light drawn on dark, so they print at night.
  const night = validateNight(storedNight) || scene !== null;
  const palette = useCoverColors(cover);
  const inks = posterInks(palette?.rgb ?? null);
  const style = {
    "--light": cssRgb(inks.paper),
    "--dark": cssRgb(inks.ink),
    "--paper": cssRgb(night ? inks.ink : inks.paper),
    "--ink": cssRgb(night ? inks.paper : inks.ink),
  } as CSSProperties;
  return { preferences, setPreferences, scene, night, toggleNight: () => setStoredNight(!storedNight), palette, style };
}

type PosterPrint = ReturnType<typeof usePosterPrint>;

export function NightToggle({ print }: { print: PosterPrint }) {
  const s = useStrings(nowPlayingStrings);
  const { night, scene } = print;
  return (
    <button
      type="button"
      onClick={print.toggleNight}
      disabled={scene !== null}
      aria-pressed={night}
      aria-label={night ? s.lightsOnLabel : s.lightsOffLabel}
      title={scene !== null ? s.scenesAreDark : night ? s.lightsOn : s.lightsOff}
      className="action-icon h-10 w-10"
    >
      <InvertIcon width={19} height={19} />
    </button>
  );
}

/** The chosen visualizer scene behind the poster; nothing for the dot raster. */
export function PosterScene({
  print,
  anchorRef,
  isPlaying,
  trackId,
  onStatusChange,
}: {
  print: PosterPrint;
  anchorRef: RefObject<HTMLDivElement | null>;
  isPlaying: boolean;
  trackId: string | number;
  onStatusChange?: (status: VisualizerStatus) => void;
}) {
  if (!print.scene) return null;
  const props = {
    isPlaying,
    anchorRef,
    palette: print.palette,
    onStatusChange,
    className: "pointer-events-none absolute inset-0 block h-full w-full",
  };
  return print.scene === "aura" ? <FullscreenVisualizer {...props} /> : <SceneVisualizer {...props} scene={print.scene} trackId={String(trackId)} />;
}
