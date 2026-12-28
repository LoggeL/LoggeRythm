import { create } from "zustand";

export type ToastKind = "success" | "error" | "info";

export interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

interface ToastState {
  toasts: ToastItem[];
  push: (message: string, kind: ToastKind, replaceId?: number) => number;
  dismiss: (id: number) => void;
}

let counter = 0;

export const useToastStore = create<ToastState>((set, get) => ({
  toasts: [],
  push: (message, kind, replaceId) => {
    const id = ++counter;
    const items = get().toasts;
    const keep = replaceId === undefined ? items : items.filter((t) => t.id !== replaceId);
    set({ toasts: [...keep, { id, message, kind }] });
    if (typeof window !== "undefined") {
      window.setTimeout(() => get().dismiss(id), 3500);
    }
    return id;
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));

/** Replace just this operation's previous status. Each message owns its
 * timeout, so a late dismissal cannot remove its replacement. */
export function createToastSlot() {
  let id: number | undefined;
  return {
    show(message: string, kind: ToastKind) {
      id = useToastStore.getState().push(message, kind, id);
    },
    clear() {
      if (id !== undefined) useToastStore.getState().dismiss(id);
      id = undefined;
    },
  };
}

// Convenience API usable outside React components (hooks, event handlers).
export const toast = {
  success: (m: string) => { useToastStore.getState().push(m, "success"); },
  error: (m: string) => { useToastStore.getState().push(m, "error"); },
  info: (m: string) => { useToastStore.getState().push(m, "info"); },
};
