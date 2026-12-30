import { defineStrings } from "./i18n";

/** Outcomes of Google and passkey sign-in. `errors` is keyed by the code the API puts in the URL. */
export const signInStrings = defineStrings({
  de: {
    errors: {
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
    } as Record<string, string>,
    signInFailed: (code: string) => `Google-Anmeldung fehlgeschlagen (${code}).`,
    linkErrors: {
      access_denied: "Die Verknüpfung mit Google wurde abgebrochen.",
      invalid_state:
        "Die Google-Verknüpfung ist abgelaufen oder gehört zu einer anderen Sitzung. Bitte versuche es erneut.",
      google_exchange_failed: "Die Antwort von Google konnte nicht eingelöst werden. Bitte versuche es erneut.",
      google_auth_failed: "Google konnte die Verknüpfung nicht abschließen.",
      not_configured: "Google ist auf diesem Server nicht eingerichtet.",
    } as Record<string, string>,
    linkFailed: (code: string) => `Google-Verknüpfung fehlgeschlagen (${code}).`,
    linkFailedWithoutCode: "Google-Verknüpfung fehlgeschlagen: Der Server hat keinen Fehlercode genannt.",
    linkUnexpected: (value: string | null) =>
      `Unerwartete Antwort nach der Google-Verknüpfung (google_linked=${value}).`,
    linked: "Google-Konto verknüpft. Du kannst dich jetzt auch mit Google anmelden.",

    passkeyCancelled: "Passkey-Vorgang abgebrochen oder vom Gerät abgelehnt. Versuch es noch einmal.",
    passkeyExists: "Auf diesem Gerät ist schon ein Passkey für dein Konto gespeichert.",
    passkeyWrongDomain: (cause: string) =>
      `Diese Adresse passt nicht zur Passkey-Konfiguration des Servers (${cause}).`,
    passkeyName: (browser: string, platform: string) => `${browser} auf ${platform}`,
  },
  en: {
    errors: {
      access_denied: "Google sign-in was canceled.",
      invalid_state: "The Google sign-in session has expired or is invalid. Please try again.",
      invalid_invite: "The invite code is invalid or has already been used.",
      google_email_unverified: "The email address of your Google account isn’t verified.",
      google_account_conflict: "This email address is already linked to another Google account.",
      google_exchange_failed: "Google didn’t accept the sign-in code. Please try again.",
      google_invalid_token: "Google’s response couldn’t be verified. Please try again.",
      google_auth_failed: "Google couldn’t complete the sign-in.",
      not_configured: "Google sign-in isn’t set up on this server.",
      google_link_required:
        "There is already an account for this email address. Sign in with your password or passkey, then link Google in your profile.",
      google_account_in_use: "This Google account is already linked to another account.",
      google_already_linked: "Your account is already linked to another Google account.",
    } as Record<string, string>,
    signInFailed: (code) => `Google sign-in failed (${code}).`,
    linkErrors: {
      access_denied: "Linking with Google was canceled.",
      invalid_state: "The Google link request has expired or belongs to another session. Please try again.",
      google_exchange_failed: "Google’s response couldn’t be used. Please try again.",
      google_auth_failed: "Google couldn’t complete the link.",
      not_configured: "Google isn’t set up on this server.",
    } as Record<string, string>,
    linkFailed: (code) => `Linking with Google failed (${code}).`,
    linkFailedWithoutCode: "Linking with Google failed: the server didn’t give an error code.",
    linkUnexpected: (value) => `Unexpected response after linking with Google (google_linked=${value}).`,
    linked: "Google account linked. You can now sign in with Google too.",

    passkeyCancelled: "The passkey request was canceled or refused by the device. Please try again.",
    passkeyExists: "This device already has a passkey for your account.",
    passkeyWrongDomain: (cause) => `This address doesn’t match the server’s passkey configuration (${cause}).`,
    passkeyName: (browser, platform) => `${browser} on ${platform}`,
  },
});
