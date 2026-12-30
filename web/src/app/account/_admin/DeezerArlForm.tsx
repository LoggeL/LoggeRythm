"use client";

import { useRef, useState, type FormEvent } from "react";
import { useStrings } from "@/hooks/useStrings";
import { api, ApiError } from "@/lib/api";
import { adminStatusStrings } from "./adminStatusStrings";

function failureMessage(error: unknown): string {
  const text = adminStatusStrings.arl;
  // Never render untrusted provider or proxy responses alongside a credential.
  if (error instanceof ApiError) {
    switch (error.status) {
      case 400: return text.rejected;
      case 401: return text.signedOut;
      case 403: return text.forbidden;
      case 413:
      case 422: return text.malformed;
      case 429: return text.rateLimited;
      // i18n-ignore: start of the server's own sentence, matched and never shown
      case 500: return error.message.startsWith("Der Server konnte den ARL") ? text.notEncrypted : text.checkFailed;
    }
  }
  return text.unconfirmed;
}

export function DeezerArlForm({ onSaved }: { onSaved: () => void }) {
  const strings = useStrings(adminStatusStrings);
  const s = strings.arl;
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
      <label htmlFor="deezer-arl" className="block text-sm font-semibold">{s.label}</label>
      <p id="arl-hint" className="mt-1 text-sm leading-relaxed text-muted">
        {s.hint}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <input ref={field} id="deezer-arl" type="password" autoComplete="off"
          autoCapitalize="none" autoCorrect="off" spellCheck={false} required
          placeholder={s.placeholder} aria-describedby="arl-hint" disabled={saving}
          onInput={() => { setError(null); setSaved(false); }}
          className="field-input min-h-11 min-w-0 flex-[1_1_12rem] text-base" />
        <button type="submit" disabled={saving} className="action-primary min-h-11 max-sm:w-full">
          {saving ? strings.checking : s.submit}
        </button>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      {saved && <p role="status" className="mt-3 text-sm text-success">{s.saved}</p>}
    </form>
  );
}
