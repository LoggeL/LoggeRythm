import { create } from "zustand";
import type { ShareTarget } from "@/lib/sendToFriend";

interface SendToFriendState {
  /** What is being sent, or null while the dialog is closed. */
  target: ShareTarget | null;
  /** Distinguish reopened dialogs even when they send the same item. */
  session: number;
  open: (target: ShareTarget) => void;
  close: () => void;
}

export const useSendToFriendStore = create<SendToFriendState>((set) => ({
  target: null,
  session: 0,
  open: (target) => set((state) => ({ target, session: state.session + 1 })),
  close: () => set((state) => ({ target: null, session: state.session + 1 })),
}));

/** Open "An Freund:in senden" for a track, album or playlist (usable outside React). */
export function openSendToFriend(target: ShareTarget): void {
  useSendToFriendStore.getState().open(target);
}
