"use client";

import { useId, useState } from "react";
import { languageStrings } from "@/components/languageStrings";
import { useLocale, useStrings } from "@/hooks/useStrings";
import { setLocale, type AppLocale } from "@/lib/i18n";
import { userMessage } from "@/lib/userMessage";

/** Each language in its own words, so it can be found from the other one. */
const LANGUAGES: { locale: AppLocale; name: string; short: string }[] = [
  { locale: "de", name: "Deutsch", short: "DE" },
  { locale: "en", name: "English", short: "EN" },
];

/** App language of this device. `compact` shows the codes only, for the sign-in pages. */
export default function LanguageSwitch({ compact = false }: { compact?: boolean }) {
  const s = useStrings(languageStrings);
  const locale = useLocale();
  const group = useId();
  const [error, setError] = useState<string | null>(null);

  function choose(next: AppLocale) {
    try {
      setLocale(next);
      setError(null);
    } catch (cause) {
      console.error("[i18n] the app language could not be stored", cause);
      setError(languageStrings.changeFailed(userMessage(cause)));
    }
  }

  return (
    <div className="flex flex-col items-end gap-2">
      <div role="radiogroup" aria-label={s.title} className="inline-flex gap-1 rounded-full bg-white/[0.06] p-1">
        {LANGUAGES.map((language) => (
          <label
            key={language.locale}
            lang={language.locale}
            className={`flex cursor-pointer items-center justify-center rounded-full font-semibold transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent-soft ${
              compact ? "min-h-9 min-w-11 text-xs" : "min-h-10 px-4 text-sm"
            } ${locale === language.locale ? "bg-foreground text-background" : "text-muted hover:text-foreground"}`}
          >
            <input
              type="radio"
              name={group}
              value={language.locale}
              checked={locale === language.locale}
              onChange={() => choose(language.locale)}
              aria-label={language.name}
              className="sr-only"
            />
            <span aria-hidden="true">{compact ? language.short : language.name}</span>
          </label>
        ))}
      </div>
      {error && (
        <p role="alert" className="max-w-xs text-right text-[13px] leading-snug text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
