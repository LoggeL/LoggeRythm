"use client";

import { SCENE_KEYS, SCENE_LABELS, type ScenePreference, type VisualizerPreferences } from "@/lib/visualizerScenes";
import type { VisualizerStatus } from "@/components/FullscreenVisualizer";
import { VisualizerIcon } from "@/components/icons";
import styles from "./fullscreen.module.css";

/**
 * Switch for the motion on the poster plus what moves: the cover raster (stored
 * as "auto") or one of the visualizer scenes behind a poster in night colours.
 */
export default function VisualizerControls({
  preferences,
  signalStatus,
  onChange,
}: {
  preferences: VisualizerPreferences;
  signalStatus: VisualizerStatus;
  onChange: (next: VisualizerPreferences) => void;
}) {
  const label = preferences.enabled ? "Visualizer ausschalten" : "Visualizer einschalten";
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <button
        type="button"
        onClick={() => onChange({ ...preferences, enabled: !preferences.enabled })}
        aria-pressed={preferences.enabled}
        aria-label={label}
        title={label}
        data-audio-signal={signalStatus}
        className="action-icon h-9 w-9 flex-shrink-0"
      >
        <VisualizerIcon width={18} height={18} />
      </button>
      {preferences.enabled && (
        <select
          id="visualizer-scene"
          aria-label="Visualizer-Szene"
          value={preferences.scene}
          onChange={(event) => onChange({ ...preferences, scene: event.target.value as ScenePreference })}
          className={styles.sceneSelect}
        >
          <option value="auto">Punktraster</option>
          {SCENE_KEYS.map((key) => (
            <option key={key} value={key}>
              {SCENE_LABELS[key]}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
