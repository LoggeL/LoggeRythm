"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { playbackSettingsWriter } from "@/lib/playbackSettings";
import { api } from "@/lib/api";
import { usePlayerStore } from "@/store/player";
import { toast } from "@/store/toast";
import type { PlaybackSettings } from "@/types";

function detailMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Persists the account's Auto-Radio preference (`PATCH /api/me/settings`) and
 * keeps the TanStack Query cache and local player store synchronized.
 */
export function useToggleAutoRadio() {
  const saveSettings = playbackSettingsWriter(useQueryClient());
  return useMutation<PlaybackSettings, unknown, boolean>({
    mutationFn: (enabled) => api.updateSettings({ auto_radio_enabled: enabled }),
    onSuccess: (next) => {
      if (!saveSettings(next)) return;
      const enabled = next.auto_radio_enabled !== false;
      usePlayerStore.getState().syncAutoRadioEnabled(enabled);
      toast.success(
        enabled
          ? "Auto-Radio aktiviert – am Ende der Warteschlange laufen ähnliche Titel weiter."
          : "Auto-Radio deaktiviert – die Wiedergabe stoppt nach dem letzten Titel.",
      );
    },
    onError: (err) => {
      toast.error(`Auto-Radio konnte nicht geändert werden: ${detailMessage(err)}`);
    },
  });
}
