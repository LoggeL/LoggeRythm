import type { Track } from "@/types";
import { api } from "@/lib/api";
import { usePlayerStore } from "@/store/player";
import { toastUnlessInline } from "@/lib/toastUnlessInline";
import { toast } from "@/store/toast";
import { userMessage } from "@/lib/userMessage";

/**
 * Start an endless song-radio seeded by a single track: the seed plays first,
 * then a similar-tracks mix, and PlayerBar keeps topping the queue up while
 * `radioActive` is set. A failure rejects and gets a toast, unless the caller
 * shows the message in the player.
 */
export async function startTrackRadio(track: Track): Promise<void> {
  const store = usePlayerStore.getState();
  const remote = Boolean(store.remoteBridge || store.partyBridge);
  if (remote) store.setRadioActive(false);
  else store.playQueue([track], 0, `Radio – ${track.title}`);
  const session = usePlayerStore.getState().radioSession;
  try {
    const tracks = await api.radio(String(track.id));
    const current = usePlayerStore.getState();
    if (current.radioSession !== session) return;
    const seen = new Set((remote ? [track] : current.queue).map((item) => String(item.id)));
    const fresh = tracks.filter((item) => {
      const id = String(item.id);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (remote) current.playQueue([track, ...fresh], 0, `Radio – ${track.title}`);
    else current.appendToQueue(fresh);
    current.setRadioActive(true);
    toast.info("Radio gestartet…");
  } catch (cause) {
    if (usePlayerStore.getState().radioSession !== session) return;
    const error = new Error(`Ähnliche Titel konnten nicht geladen werden: ${userMessage(cause)}`, { cause });
    // The song menu puts this into the player as well.
    toastUnlessInline(error.message);
    throw error;
  }
}

/**
 * Play an already-fetched track list as an endless radio station (mood/genre
 * stations). The list seeds the queue and `radioActive` keeps it flowing.
 */
export function startTrackListRadio(tracks: Track[], context: string): void {
  if (!tracks.length) {
    toast.error("Für dieses Radio wurden keine Titel gefunden.");
    return;
  }
  const store = usePlayerStore.getState();
  store.playQueue(tracks, 0, context);
  store.setRadioActive(true);
  toast.info(`${context} gestartet…`);
}

/**
 * Start a multi-seed endless radio station (`POST /api/radio/seed`) derived
 * from up to 10 tracks of a playlist or the user's liked songs. Fails loudly
 * with the upstream cause if seeding fails or returns no tracks.
 */
export async function startSeededRadio(
  seedTracks: readonly Track[],
  context: string,
  limit = 30,
): Promise<void> {
  const seedIds = Array.from(
    new Set(seedTracks.map((t) => String(t.id)).filter((id) => id.trim() !== "")),
  ).slice(0, 10);
  if (seedIds.length === 0) {
    const error = new Error("Für das Radio werden mindestens ein Titel benötigt.");
    toast.error(error.message);
    throw error;
  }
  usePlayerStore.getState().setRadioActive(false);
  const requestSession = usePlayerStore.getState().radioSession;
  try {
    const tracks = await api.radioSeed({ track_ids: seedIds, limit });
    const store = usePlayerStore.getState();
    if (store.radioSession !== requestSession) return;
    if (!tracks.length) {
      throw new Error("Die API hat keine ähnlichen Titel zurückgegeben.");
    }
    store.playQueue(tracks, 0, context);
    store.setRadioActive(true);
    toast.info(`${context} gestartet…`);
  } catch (cause) {
    const detail = userMessage(cause);
    const error = new Error(`${context} konnte nicht gestartet werden: ${detail}`, { cause });
    toast.error(error.message);
    throw error;
  }
}
