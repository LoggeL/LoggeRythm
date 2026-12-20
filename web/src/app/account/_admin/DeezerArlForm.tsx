"use client";

import { useRef, useState, type FormEvent } from "react";
import { api, ApiError } from "@/lib/api";

function failureMessage(error: unknown): string {
  // Never render untrusted provider or proxy responses alongside a credential.
  if (error instanceof ApiError) {
    switch (error.status) {
      case 400: return "Deezer hat die Sitzung oder die Wiedergabe abgelehnt. Der bisherige ARL bleibt aktiv.";
      case 401: return "Bitte melde dich erneut bei LoggeRythm an.";
      case 403: return "Öffne diese Seite als Admin direkt in LoggeRythm.";
      case 413:
      case 422: return "Füge nur den ARL-Wert ein, ohne den Zusatz arl=.";
      case 429: return "Zu viele Anfragen bei Deezer. Versuche es später erneut.";
      case 500: return error.message.startsWith("Der Server konnte den ARL")
        ? "Der Server konnte den ARL nicht verschlüsselt speichern. Der bisherige Wert bleibt erhalten."
        : "Die Prüfung bei Deezer ist fehlgeschlagen. Versuche es später erneut.";
    }
  }
  return "Keine Bestätigung vom Server. Prüfe den Zugriff, bevor du es erneut versuchst.";
}

export function DeezerArlForm({ onSaved }: { onSaved: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !field.current) return;
    const arl = field.current.value.trim();
    field.current.value = "";
    setError(null);
    setSaved(false);
    setSaving(true);
    try {
      await api.adminSetDeezerArl(arl);
    } catch (cause) {
      setError(failureMessage(cause));
      return;
    } finally {
      setSaving(false);
    }
    setSaved(true);
    onSaved();
  }

  return (
    <form method="post" autoComplete="off" onSubmit={submit}
      className="mt-4 min-w-0 border-y border-hairline py-4">
      <label htmlFor="deezer-arl" className="block text-sm font-semibold">Neuer ARL</label>
      <p id="arl-hint" className="mt-1 text-sm leading-relaxed text-muted">
        Gilt für den ganzen Server. Der Wert wird erst nach erfolgreicher Prüfung gespeichert.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <input ref={field} id="deezer-arl" type="password" autoComplete="off"
          autoCapitalize="none" autoCorrect="off" spellCheck={false} required
          placeholder="ARL einfügen" aria-describedby="arl-hint" disabled={saving}
          onInput={() => { setError(null); setSaved(false); }}
          className="field-input min-h-11 min-w-0 flex-[1_1_12rem] text-base" />
        <button type="submit" disabled={saving} className="action-primary min-h-11 max-sm:w-full">
          {saving ? "Wird geprüft…" : "Prüfen und speichern"}
        </button>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      {saved && <p role="status" className="mt-3 text-sm text-success">ARL geprüft und gespeichert.</p>}
    </form>
  );
}
