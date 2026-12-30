"use client";

import { useState } from "react";
import { useLocalJson } from "@/hooks/useLocalJson";
import { useMe } from "@/hooks/useAuth";
import { KARAOKE_QUEUE_STORAGE_KEY } from "@/store/karaokeQueue";
import { importDeviceQueue, storedKaraokeItems } from "@/store/karaokeAccount";
import { toast } from "@/store/toast";
import { useStrings } from "@/hooks/useStrings";
import { userMessage } from "@/lib/userMessage";
import { queueManagerStrings } from "./queueManagerStrings";

/** Older versions saved a device queue without identifying its owner. */
export default function KaraokeQueueImport() {
  const s = useStrings(queueManagerStrings).import;
  const { data: me } = useMe();
  const [stored] = useLocalJson<unknown>(KARAOKE_QUEUE_STORAGE_KEY, null);
  const [dismissed, setDismissed] = useState(false);
  if (!me?.is_approved || dismissed || storedKaraokeItems(stored, KARAOKE_QUEUE_STORAGE_KEY).length === 0) return null;

  function claim(userId: string) {
    try {
      const added = importDeviceQueue(userId);
      setDismissed(true);
      toast.success(added === 0 ? s.nothingNew : s.claimed);
    } catch (error) {
      toast.error(s.failed(userMessage(error)));
    }
  }

  return (
    <aside className="mb-5 flex flex-wrap items-center gap-3 rounded-xl border border-hairline bg-panel p-4 text-sm">
      <p className="min-w-0 flex-1 basis-64 text-muted">
        {s.question}
      </p>
      <button type="button" className="action-secondary" onClick={() => setDismissed(true)}>{s.later}</button>
      <button type="button" className="action-primary" onClick={() => claim(String(me.id))}>{s.claim}</button>
    </aside>
  );
}
