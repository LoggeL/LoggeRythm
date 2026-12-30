"use client";

import { useEffect, useReducer, useState, type ComponentType, type ReactNode } from "react";
import Modal from "@/components/Modal";
import { frameStrings } from "@/components/frameStrings";
import { SpinnerIcon } from "@/components/icons";
import { useStrings } from "@/hooks/useStrings";

/** A piece of the interface that lives in its own script file. */
export interface Part<P> {
  /** Names it in the error dialog, in the current app language. */
  readonly label: string;
  component: ComponentType<P> | null;
  /** Resolves once the part can be shown. After a failure the next call tries again. */
  load: () => Promise<void>;
}

export function definePart<P>(label: () => string, importComponent: () => Promise<ComponentType<P>>): Part<P> {
  let loading: Promise<void> | null = null;
  const part: Part<P> = {
    get label() { return label(); },
    component: null,
    load: () => (loading ??= importComponent().then(
      (component) => { part.component = component; },
      (cause: unknown) => {
        loading = null;
        const reason = cause instanceof Error && cause.name !== "ChunkLoadError" ? cause.message : frameStrings.fileUnreachable;
        throw new Error(reason, { cause });
      },
    )),
  };
  return part;
}

/**
 * Shows a part, immediately if it is already here. A failed load opens a
 * dialog: trying again helps after a lost connection, reloading after an
 * update has replaced the files on the server.
 */
export default function PartView<P>({ part, onDismiss, children }: {
  part: Part<P>;
  /** Closes what the listener wanted to open. */
  onDismiss: () => void;
  children: (component: ComponentType<P>) => ReactNode;
}) {
  const s = useStrings(frameStrings);
  const [attempt, retry] = useReducer((count: number) => count + 1, 0);
  const [, arrived] = useReducer((count: number) => count + 1, 0);
  const [error, setError] = useState<Error | null>(null);
  useEffect(() => {
    if (part.component) return;
    let shown = true;
    part.load().then(
      () => { if (shown) arrived(); },
      (cause: Error) => {
        console.error(`[part] ${part.label} failed to load`, cause);
        if (shown) setError(cause);
      },
    );
    return () => { shown = false; };
  }, [part, attempt]);

  if (part.component) return children(part.component);
  if (!error) {
    return (
      <div role="status" aria-label={s.partLoading(part.label)} className="pointer-events-none fixed inset-0 z-[120] grid place-items-center">
        <SpinnerIcon width={28} height={28} aria-hidden="true" className="animate-spin text-muted motion-reduce:animate-none" />
      </div>
    );
  }
  return (
    <Modal
      open
      size="sm"
      onClose={onDismiss}
      title={s.partFailed(part.label)}
      description={s.partFailedHint(error.message)}
      footer={
        <>
          <button type="button" onClick={() => window.location.reload()} className="action-secondary">{s.reloadPage}</button>
          <button type="button" data-dialog-autofocus onClick={() => { setError(null); retry(); }} className="action-primary">{s.retry}</button>
        </>
      }
    />
  );
}
