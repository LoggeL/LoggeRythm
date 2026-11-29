"use client";

import { useSyncExternalStore } from "react";
import { browserSupportsWebAuthn } from "@/lib/passkeys";

const subscribe = () => () => {};

/** Whether this browser can run WebAuthn ceremonies (false during server rendering). */
export function usePasskeySupport(): boolean {
  return useSyncExternalStore(subscribe, browserSupportsWebAuthn, () => false);
}
