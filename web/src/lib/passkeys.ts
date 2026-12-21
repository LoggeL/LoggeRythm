import {
  WebAuthnAbortService,
  WebAuthnError,
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import { api } from "@/lib/api";
import type { Passkey, User } from "@/types";
import { userMessage } from "@/lib/userMessage";

export { browserSupportsWebAuthn, browserSupportsWebAuthnAutofill };

/**
 * The ceremony was stopped on purpose: either the browser dialog was dismissed
 * (NotAllowedError, which browsers also use for timeouts and "no passkey for
 * this site") or a newer ceremony replaced a pending autofill request.
 */
export function isPasskeyCancel(error: unknown): boolean {
  if (error instanceof WebAuthnError && error.code === "ERROR_CEREMONY_ABORTED") return true;
  return error instanceof Error && error.name === "NotAllowedError";
}

/** Only a replaced or unmounted autofill request — never shown to the user. */
export function isPasskeyAborted(error: unknown): boolean {
  return error instanceof WebAuthnError && error.code === "ERROR_CEREMONY_ABORTED";
}

export const PASSKEY_CANCELLED_MESSAGE =
  "Passkey-Vorgang abgebrochen oder vom Gerät abgelehnt. Versuch es noch einmal.";

/** German explanation for a failed ceremony, keeping the browser's own cause. */
export function passkeyErrorMessage(error: unknown): string {
  if (isPasskeyCancel(error)) return PASSKEY_CANCELLED_MESSAGE;
  if (error instanceof WebAuthnError) {
    switch (error.code) {
      case "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED":
        return "Auf diesem Gerät ist schon ein Passkey für dein Konto gespeichert.";
      case "ERROR_INVALID_DOMAIN":
      case "ERROR_INVALID_RP_ID":
        return `Diese Adresse passt nicht zur Passkey-Konfiguration des Servers (${error.message}).`;
      default:
        return error.message;
    }
  }
  return userMessage(error);
}

/** Sign in with a discoverable passkey; `autofill` waits for the email field's suggestion. */
export async function signInWithPasskey({ autofill = false }: { autofill?: boolean } = {}): Promise<User> {
  const ceremony = await api.passkeyLoginOptions();
  const credential = await startAuthentication({ optionsJSON: ceremony.options, useBrowserAutofill: autofill });
  return api.passkeyLoginVerify(ceremony.challenge_id, credential);
}

/** Stop a pending autofill request (on unmount or before it expires). */
export function cancelPasskeyCeremony(): void {
  WebAuthnAbortService.cancelCeremony();
}

export async function signUpWithPasskey(input: {
  email: string;
  displayName: string;
  invite?: string;
}): Promise<User> {
  const ceremony = await api.passkeySignupOptions(input.email, input.displayName, input.invite);
  const credential = await startRegistration({ optionsJSON: ceremony.options });
  return api.passkeySignupVerify(ceremony.challenge_id, credential, suggestPasskeyName());
}

export async function addPasskey(name: string): Promise<Passkey> {
  const ceremony = await api.passkeyRegisterOptions();
  const credential = await startRegistration({ optionsJSON: ceremony.options });
  return api.passkeyRegisterVerify(ceremony.challenge_id, credential, name);
}

const PLATFORMS: [RegExp, string][] = [
  [/Android/i, "Android"],
  [/iPhone/i, "iPhone"],
  [/iPad/i, "iPad"],
  [/CrOS/i, "ChromeOS"],
  [/Mac OS X|Macintosh/i, "macOS"],
  [/Windows/i, "Windows"],
  [/Linux/i, "Linux"],
];

const BROWSERS: [RegExp, string][] = [
  [/Edg\//, "Edge"],
  [/OPR\//, "Opera"],
  [/Firefox\//, "Firefox"],
  [/Chrome\//, "Chrome"],
  [/Safari\//, "Safari"],
];

/** A readable default label such as "Chrome auf macOS"; the user can change it. */
export function suggestPasskeyName(userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent): string {
  const platform = PLATFORMS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1];
  if (browser && platform) return `${browser} auf ${platform}`;
  return browser ?? platform ?? "Passkey";
}
