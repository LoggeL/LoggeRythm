import type { Mutation, MutationCache } from "@tanstack/react-query";

/** Root of every like mutation's key: `[LIKE_MUTATION_ROOT, <recording identity>]`. */
export const LIKE_MUTATION_ROOT = "toggle-like";

export interface PendingLikes {
  subscribe(listener: () => void): () => void;
  /** Is a like or unlike of this recording being saved right now? */
  has(identity: string): boolean;
}

/** The recording a like mutation is about; null for every other mutation. */
function likeIdentity({ options: { mutationKey } }: Pick<Mutation, "options">): string | null {
  if (mutationKey?.[0] !== LIKE_MUTATION_ROOT) return null;
  const identity = mutationKey[1];
  if (typeof identity !== "string") {
    throw new Error(`Like mutation without a track identity: ${JSON.stringify(mutationKey)}`);
  }
  return identity;
}

function createPendingLikes(cache: MutationCache): PendingLikes {
  const listeners = new Set<() => void>();
  /** Like mutations being saved, by identity of the recording. */
  const saving = new Map<object, string>();
  let disconnect: (() => void) | null = null;

  /** Returns whether the set of saving mutations changed. */
  function track(mutation: Pick<Mutation, "options" | "state">, removed: boolean): boolean {
    const identity = likeIdentity(mutation);
    if (identity === null) return false;
    if (removed || mutation.state.status !== "pending") return saving.delete(mutation);
    if (saving.has(mutation)) return false;
    saving.set(mutation, identity);
    return true;
  }

  function read() {
    saving.clear();
    for (const mutation of cache.getAll()) track(mutation, false);
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      if (!disconnect) {
        read();
        disconnect = cache.subscribe((event) => {
          // Observers come and go with every rendered row and never change
          // which likes are being saved. A cleared cache announces each
          // removal before it is empty, so follow the events, not its content.
          if (event.type !== "added" && event.type !== "removed" && event.type !== "updated") return;
          if (track(event.mutation, event.type === "removed")) listeners.forEach((notify) => notify());
        });
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        disconnect?.();
        disconnect = null;
      };
    },
    has(identity) {
      if (!disconnect) read();
      if (saving.size === 0) return false;
      return [...saving.values()].includes(identity);
    },
  };
}

const stores = new WeakMap<MutationCache, PendingLikes>();

/**
 * The likes being saved, followed once for the whole page. One `useIsMutating`
 * per heart would make every heart search all mutations whenever any other one
 * renders: quadratic in the length of a track list.
 */
export function pendingLikes(cache: MutationCache): PendingLikes {
  const existing = stores.get(cache);
  if (existing) return existing;
  const created = createPendingLikes(cache);
  stores.set(cache, created);
  return created;
}
