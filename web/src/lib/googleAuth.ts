import { sanitizeNextPath } from "./authRedirect";

export type GoogleAuthOrigin = "/login" | "/register";

export function buildGoogleAuthStartHref({
  origin,
  nextPath,
  invite,
}: {
  origin: GoogleAuthOrigin;
  nextPath?: string | null;
  invite?: string | null;
}): string {
  const params = new URLSearchParams();
  params.set("origin", origin);
  const safeNext = sanitizeNextPath(nextPath);
  if (safeNext && safeNext !== "/") {
    params.set("next", safeNext);
  }
  const trimmedInvite = invite?.trim();
  if (trimmedInvite) {
    params.set("invite", trimmedInvite);
  }
  return `/api/auth/google/start?${params.toString()}`;
}

const GOOGLE_ERROR_MESSAGES: Record<string, string> = {
  access_denied: "Die Google-Anmeldung wurde abgebrochen.",
  invalid_state: "Die Google-Anmeldesitzung ist abgelaufen oder ungültig. Bitte versuche es erneut.",
  invalid_invite: "Der Einladungscode ist ungültig oder wurde bereits verwendet.",
  google_email_unverified: "Die E-Mail-Adresse deines Google-Kontos ist nicht verifiziert.",
  google_account_conflict: "Diese E-Mail-Adresse ist bereits mit einem anderen Google-Konto verknüpft.",
  google_exchange_failed: "Der Anmeldecode konnte bei Google nicht eingelöst werden. Bitte versuche es erneut.",
  google_invalid_token: "Die Antwort von Google konnte nicht verifiziert werden. Bitte versuche es erneut.",
  google_auth_failed: "Google konnte die Anmeldung nicht abschließen.",
  not_configured: "Die Google-Anmeldung ist auf diesem Server nicht eingerichtet.",
  google_link_required:
    "Für diese E-Mail-Adresse gibt es bereits ein Konto. Melde dich mit Passwort oder Passkey an und verknüpfe Google danach in deinem Profil.",
  google_account_in_use: "Dieses Google-Konto ist schon mit einem anderen Konto verknüpft.",
  google_already_linked: "Dein Konto ist schon mit einem anderen Google-Konto verknüpft.",
};

export function googleOAuthErrorMessage(code: string | null | undefined): string | null {
  const trimmed = code?.trim();
  if (!trimmed) return null;
  return GOOGLE_ERROR_MESSAGES[trimmed] ?? `Google-Anmeldung fehlgeschlagen (${trimmed}).`;
}

/** Full-page navigation target that links Google to the signed-in account. */
export const GOOGLE_LINK_START_HREF = "/api/auth/google/link/start";

/** Wording for codes whose sign-in message does not fit the profile link flow. */
const GOOGLE_LINK_ERROR_MESSAGES: Record<string, string> = {
  access_denied: "Die Verknüpfung mit Google wurde abgebrochen.",
  invalid_state:
    "Die Google-Verknüpfung ist abgelaufen oder gehört zu einer anderen Sitzung. Bitte versuche es erneut.",
  google_exchange_failed: "Die Antwort von Google konnte nicht eingelöst werden. Bitte versuche es erneut.",
  google_auth_failed: "Google konnte die Verknüpfung nicht abschließen.",
  not_configured: "Google ist auf diesem Server nicht eingerichtet.",
};

export function googleLinkErrorMessage(code: string): string {
  const trimmed = code.trim();
  if (!trimmed) throw new Error("googleLinkErrorMessage braucht einen Fehlercode.");
  return (
    GOOGLE_LINK_ERROR_MESSAGES[trimmed] ??
    GOOGLE_ERROR_MESSAGES[trimmed] ??
    `Google-Verknüpfung fehlgeschlagen (${trimmed}).`
  );
}

export type GoogleLinkReturn = { ok: true; message: string } | { ok: false; message: string };

/** Query parameters the API puts on /account after the Google link flow. */
export const GOOGLE_LINK_RETURN_PARAMS = ["google_linked", "oauth_error"] as const;

/**
 * Read the outcome of the Google link flow from /account's query string
 * (`?google_linked=1` or `?oauth_error=<code>`). Returns null when the page was
 * not opened by that flow; anything unexpected becomes an error, never a success.
 */
export function readGoogleLinkReturn(params: Pick<URLSearchParams, "get" | "has">): GoogleLinkReturn | null {
  const hasLinked = params.has("google_linked");
  const hasError = params.has("oauth_error");
  if (!hasLinked && !hasError) return null;
  if (hasError) {
    const code = params.get("oauth_error")?.trim();
    return {
      ok: false,
      message: code
        ? googleLinkErrorMessage(code)
        : "Google-Verknüpfung fehlgeschlagen: Der Server hat keinen Fehlercode genannt.",
    };
  }
  const linked = params.get("google_linked");
  if (linked !== "1") {
    return { ok: false, message: `Unerwartete Antwort nach der Google-Verknüpfung (google_linked=${linked}).` };
  }
  return { ok: true, message: "Google-Konto verknüpft. Du kannst dich jetzt auch mit Google anmelden." };
}

/**
 * Act on a Google link return to /account once: on success show the toast and
 * refresh the signed-in user, then drop the result parameters from the URL
 * (and open the profile tab) so a reload does not repeat it. Returns false
 * when the query carries no link result.
 */
export function handleGoogleLinkReturn(
  query: string,
  effects: {
    success: (message: string) => void;
    invalidateMe: () => void;
    replace: (href: string) => void;
  },
): boolean {
  const params = new URLSearchParams(query);
  const result = readGoogleLinkReturn(params);
  if (!result) return false;
  if (result.ok) {
    effects.success(result.message);
    effects.invalidateMe();
  }
  for (const name of GOOGLE_LINK_RETURN_PARAMS) params.delete(name);
  params.set("tab", "profile");
  effects.replace(`/account?${params.toString()}`);
  return true;
}
