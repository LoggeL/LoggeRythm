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
  if (status === 401 || status === 403) return "Bitte melde dich erneut an, um Musik abzuspielen.";
  if (status === 404 || status === 410) return "Dieser Titel ist derzeit nicht verfügbar.";
  if (status === 429) return "Zu viele Anfragen. Versuch es in ein paar Minuten erneut.";
  if (status === 0 || status === 408 || status === 504 || mediaCode === 2) {
    return "Verbindung unterbrochen. Prüfe deine Internetverbindung.";
  }
  if (status && status >= 500) return "Der Musikdienst ist gerade nicht erreichbar.";
  if (mediaCode === 3) return "Die Audiodatei konnte nicht gelesen werden.";
  if (mediaCode === 4) return "Diese Audioquelle lässt sich nicht abspielen.";
  return "Der Titel konnte nicht geladen werden.";
}
