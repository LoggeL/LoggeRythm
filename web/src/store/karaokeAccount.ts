import { readLocalJsonSnapshot, removeLocalJsonValue } from "@/hooks/useLocalJson";
import { accountStorageKey } from "@/lib/accountStorage";
import { KARAOKE_QUEUE_MAX_ITEMS, KARAOKE_QUEUE_STORAGE_KEY, useKaraokeQueueStore } from "@/store/karaokeQueue";
import { assertStoredTracks, usePlayerStore } from "@/store/player";
import type { Track } from "@/types";

/** The device queue and the new account queues use Zustand's persisted shape. */
export function storedKaraokeItems(raw: unknown, key: string): Track[] {
  if (raw === null) return [];
  if (!raw || typeof raw !== "object" || !("version" in raw) || raw.version !== 0 ||
      !("state" in raw) || !raw.state || typeof raw.state !== "object" || !("items" in raw.state)) {
    throw new Error(`Lokale Daten "${key}": Ungültige Karaoke-Warteschlange.`);
  }
  const { items } = raw.state;
  assertStoredTracks(key, items, "Eine Karaoke-Warteschlange");
  if (items.length > KARAOKE_QUEUE_MAX_ITEMS || new Set(items.map((item) => item.id)).size !== items.length) {
    throw new Error(`Lokale Daten "${key}": Zu viele oder doppelte Titel in der Karaoke-Warteschlange.`);
  }
  return items;
}

export function switchKaraokeAccount(userId: string | null): void {
  // A sign-out must clear the stage without overwriting the old account's queue.
  const key = userId === null
    ? `${KARAOKE_QUEUE_STORAGE_KEY}:signed-out`
    : accountStorageKey(`${KARAOKE_QUEUE_STORAGE_KEY}:user`, userId);
  const items = userId === null ? [] : storedKaraokeItems(readLocalJsonSnapshot<unknown>(key, null), key);
  useKaraokeQueueStore.persist.setOptions({ name: key });
  useKaraokeQueueStore.setState({
    ...useKaraokeQueueStore.getInitialState(),
    items,
    accountEpoch: useKaraokeQueueStore.getState().accountEpoch + 1,
  }, true);
}

export function importDeviceQueue(userId: string): number {
  if (usePlayerStore.getState().accountId !== userId) {
    throw new Error("Das aktive Konto hat sich geändert. Bitte öffne Karaoke erneut.");
  }
  const key = KARAOKE_QUEUE_STORAGE_KEY;
  const legacy = storedKaraokeItems(readLocalJsonSnapshot<unknown>(key, null), key);
  if (!legacy.length) throw new Error("Auf diesem Gerät ist keine ältere Warteschlange mehr vorhanden.");
  const { items } = useKaraokeQueueStore.getState();
  const existing = new Set(items.map((track) => track.id));
  const additions = legacy.filter((track) => !existing.has(track.id));
  const excess = items.length + additions.length - KARAOKE_QUEUE_MAX_ITEMS;
  if (excess > 0) {
    throw new Error(`In deiner Warteschlange fehlen ${excess} freie Plätze. Deine frühere Liste bleibt gespeichert.`);
  }
  useKaraokeQueueStore.setState({ items: [...items, ...additions] });
  removeLocalJsonValue(key);
  return additions.length;
}
