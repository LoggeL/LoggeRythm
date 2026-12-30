import type { QueryClient } from "@tanstack/react-query";
import { readLocalJsonSnapshot, removeLocalJsonValue, writeLocalJsonValue } from "@/hooks/useLocalJson";
import { accountStorageKey } from "@/lib/accountStorage";
import { shouldRemoveQueryForUserChange } from "@/lib/queryPersistence";
import { useAddToPlaylistStore } from "@/store/addToPlaylist";
import { useConnectStore } from "@/store/connect";
import { switchKaraokeAccount } from "@/store/karaokeAccount";
import { usePartyStore } from "@/store/party";
import { isQueueDocked, usePlayerStore } from "@/store/player";
import { playerStoreStrings } from "@/store/playerStoreStrings";
import { useSaveAsPlaylistStore } from "@/store/saveAsPlaylist";
import { useToastStore } from "@/store/toast";
import { useUiModalsStore } from "@/store/uiModals";
import {
  PLAYER_SESSION_KEY,
  capturePlayerSession,
  parsePlayerSession,
  restoredPlayerState,
} from "@/store/playerSession";

export function savePlayerSession(userId: string): void {
  const state = usePlayerStore.getState();
  if (state.accountId !== userId) return;
  const key = accountStorageKey(PLAYER_SESSION_KEY, userId);
  const snapshot = capturePlayerSession(state, userId);
  if (snapshot) writeLocalJsonValue(key, snapshot);
  else removeLocalJsonValue(key);
}

function readPlayerSession(userId: string) {
  // Unlike legacy history, the original queue snapshot already identified its owner.
  const legacy = readLocalJsonSnapshot<unknown>(PLAYER_SESSION_KEY, null);
  if (legacy !== null) {
    const snapshot = parsePlayerSession(legacy);
    const key = accountStorageKey(PLAYER_SESSION_KEY, snapshot.userId);
    if (readLocalJsonSnapshot<unknown>(key, null) === null) writeLocalJsonValue(key, snapshot);
    removeLocalJsonValue(PLAYER_SESSION_KEY);
  }
  const key = accountStorageKey(PLAYER_SESSION_KEY, userId);
  const raw = readLocalJsonSnapshot<unknown>(key, null);
  if (raw === null) return null;
  const snapshot = parsePlayerSession(raw);
  if (snapshot.userId !== userId) throw new Error(playerStoreStrings.stored(key, playerStoreStrings.session.otherAccount));
  return restoredPlayerState(snapshot);
}

/**
 * AppShell unmounts the old engines before calling this. The player owner is
 * published last so Connect can never register another account's live queue.
 */
export function switchPlaybackAccount(client: QueryClient, userId: string | null): void {
  const previous = usePlayerStore.getState();
  if (previous.accountId === userId) return;
  client.removeQueries({
    predicate: (query) => shouldRemoveQueryForUserChange(query.queryKey, userId ?? undefined),
  });
  useConnectStore.getState().resetSession();
  usePartyStore.getState().clearParty();
  switchKaraokeAccount(userId);
  useAddToPlaylistStore.getState().close();
  useSaveAsPlaylistStore.getState().close();
  useUiModalsStore.setState(useUiModalsStore.getInitialState(), true);
  useToastStore.setState({ toasts: [] });
  const { volume, lastVolume, muted, shuffle, repeat, lyricsOpen, queueDockOpen } = previous;
  usePlayerStore.setState({
    ...usePlayerStore.getInitialState(),
    // These are the persisted preferences of this browser, independent of the queue.
    volume, lastVolume, muted, shuffle, repeat, lyricsOpen, queueDockOpen,
    queueOpen: isQueueDocked() && queueDockOpen,
    ...(userId !== null ? readPlayerSession(userId) : null),
    accountId: userId,
    radioSession: previous.radioSession + 1,
  }, true);
}
