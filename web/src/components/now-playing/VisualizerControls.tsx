"use client";

import { SCENE_KEYS, type ScenePreference, type VisualizerPreferences } from "@/lib/visualizerScenes";
import type { VisualizerStatus } from "@/components/FullscreenVisualizer";
import { VisualizerIcon } from "@/components/icons";
import { useStrings } from "@/hooks/useStrings";
import { visualizerStrings } from "@/lib/visualizerStrings";
import { nowPlayingStrings } from "./nowPlayingStrings";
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
  const s = useStrings(nowPlayingStrings);
  const { scenes } = useStrings(visualizerStrings);
  const label = preferences.enabled ? s.visualizerOff : s.visualizerOn;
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
          aria-label={s.visualizerScene}
          value={preferences.scene}
          onChange={(event) => onChange({ ...preferences, scene: event.target.value as ScenePreference })}
          className={styles.sceneSelect}
        >
          <option value="auto">{s.dotRaster}</option>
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
