"use client";

import { SCENE_KEYS, activeScene, toggledVisualizerPreferences, type SceneKey, type VisualizerPreferences } from "@/lib/visualizerScenes";
import type { VisualizerStatus } from "@/components/FullscreenVisualizer";
import { VisualizerIcon } from "@/components/icons";
import { useStrings } from "@/hooks/useStrings";
import { visualizerStrings } from "@/lib/visualizerStrings";
import { nowPlayingStrings } from "./nowPlayingStrings";
import styles from "./fullscreen.module.css";

/** Switch for the visualizer behind the poster (then in night colours) plus which scene it shows. */
export default function VisualizerControls({
  preferences,
  signalStatus,
  onChange,
}: {
  preferences: VisualizerPreferences;
  signalStatus: VisualizerStatus;
  onChange: (next: VisualizerPreferences) => void;
}) {
  const s = useStrings(nowPlayingStrings);
  const { scenes } = useStrings(visualizerStrings);
  const scene = activeScene(preferences);
  const label = scene ? s.visualizerOff : s.visualizerOn;
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <button
        type="button"
        onClick={() => onChange(toggledVisualizerPreferences(preferences))}
        aria-pressed={scene !== null}
        aria-label={label}
        title={label}
        data-audio-signal={signalStatus}
        className="action-icon h-9 w-9 flex-shrink-0"
      >
        <VisualizerIcon width={18} height={18} />
      </button>
      {scene && (
        <select
          id="visualizer-scene"
          aria-label={s.visualizerScene}
          value={scene}
          onChange={(event) => onChange({ ...preferences, scene: event.target.value as SceneKey })}
          className={styles.sceneSelect}
        >
          {SCENE_KEYS.map((key) => (
            <option key={key} value={key}>
              {scenes[key]}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
