import { sanitizeNextPath } from "./authRedirect";
import { signInStrings } from "./signInStrings";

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

export function googleOAuthErrorMessage(code: string | null | undefined): string | null {
  const trimmed = code?.trim();
  if (!trimmed) return null;
  return signInStrings.errors[trimmed] ?? signInStrings.signInFailed(trimmed);
}

/** Full-page navigation target that links Google to the signed-in account. */
export const GOOGLE_LINK_START_HREF = "/api/auth/google/link/start";

export function googleLinkErrorMessage(code: string): string {
  const trimmed = code.trim();
  if (!trimmed) throw new Error("googleLinkErrorMessage needs an error code.");
  // `linkErrors` rewords the codes whose sign-in message does not fit the profile link flow.
  return signInStrings.linkErrors[trimmed] ?? signInStrings.errors[trimmed] ?? signInStrings.linkFailed(trimmed);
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
      message: code ? googleLinkErrorMessage(code) : signInStrings.linkFailedWithoutCode,
    };
  }
  const linked = params.get("google_linked");
  if (linked !== "1") {
    return { ok: false, message: signInStrings.linkUnexpected(linked) };
  }
  return { ok: true, message: signInStrings.linked };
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
