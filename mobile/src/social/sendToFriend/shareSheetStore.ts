import type { ShareTarget } from './shareTarget';

export interface ShareSheetRequest {
  requestId: number;
  target: ShareTarget;
}

let current: ShareSheetRequest | null = null;
let nextRequestId = 1;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Open the global Teilen sheet (link or "An Freund:in senden") for one item. */
export function openShareSheet(target: ShareTarget): void {
  current = { requestId: nextRequestId, target };
  nextRequestId += 1;
  emit();
}

/** Close the sheet; with `requestId`, only if that request is still the open one. */
export function dismissShareSheet(requestId?: number): void {
  if (current === null) return;
  if (requestId !== undefined && current.requestId !== requestId) return;
  current = null;
  emit();
}

export function getShareSheetRequest(): ShareSheetRequest | null {
  return current;
}

export function subscribeShareSheet(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
