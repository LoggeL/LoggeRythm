/** Sparks and callouts still fade for a moment after the music stops. */
const SETTLE_MS = 1_500;
/** Nothing moves: often enough for a resized window or a changed setting. */
const IDLE_REDRAW_MS = 250;

/**
 * Decides per animation frame whether the karaoke stage must be drawn. Every
 * frame counts while the song plays, the playhead is moved or the microphone
 * hears something; a paused stage is only refreshed now and then.
 */
export function createFramePacer(): (nowMs: number, timeSec: number, live: boolean) => boolean {
  let lastTimeSec = Number.NaN;
  let lastLiveMs = 0;
  let lastDrawMs = 0;
  return (nowMs, timeSec, live) => {
    if (live || timeSec !== lastTimeSec) lastLiveMs = nowMs;
    lastTimeSec = timeSec;
    if (nowMs - lastLiveMs > SETTLE_MS && nowMs - lastDrawMs < IDLE_REDRAW_MS) return false;
    lastDrawMs = nowMs;
    return true;
  };
}
