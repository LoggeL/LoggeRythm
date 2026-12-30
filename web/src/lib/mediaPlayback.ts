import { audioStrings } from "./audioStrings";

type PlaybackElement = Pick<HTMLMediaElement, "error" | "load" | "play">;

/** A failed physical source needs a fresh request before an explicit play. */
export async function playWithMediaRecovery(
  element: PlaybackElement,
  beforeReload: () => void,
): Promise<void> {
  if (element.error) {
    beforeReload();
    element.load();
  }
  await element.play();
}

/** A restored, paused deck may prefetch metadata. Its failure must not start
 * playback, consume retry attempts or advance the active queue. */
export function wantsLocalPlayback(state: {
  isPlaying: boolean;
  suppressLocalAudio: boolean;
  karaokeAudioOwned: boolean;
  awaitingAutoRadio: boolean;
}): boolean {
  return state.isPlaying && !state.suppressLocalAudio && !state.karaokeAudioOwned && !state.awaitingAutoRadio;
}

export function playbackFailureMessage(status: number | null, mediaCode?: number): string {
  if (status === 401 || status === 403) return audioStrings.playback.signIn;
  if (status === 404 || status === 410) return audioStrings.playback.unavailable;
  if (status === 429) return audioStrings.playback.tooManyRequests;
  if (status === 0 || status === 408 || status === 504 || mediaCode === 2) {
    return audioStrings.playback.connectionLost;
  }
  if (status && status >= 500) return audioStrings.playback.serviceDown;
  if (mediaCode === 3) return audioStrings.playback.unreadable;
  if (mediaCode === 4) return audioStrings.playback.unsupported;
  return audioStrings.playback.failed;
}
