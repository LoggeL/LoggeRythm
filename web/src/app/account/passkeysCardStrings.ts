import { defineStrings } from "@/lib/i18n";

export const passkeysCardStrings = defineStrings({
  de: {
    title: "Passkeys",
    description: "Melde dich ohne Passwort mit Fingerabdruck, Gesicht oder Geräte-PIN an.",
    signInOptions: "Die Anmeldeoptionen",
    list: "Deine Passkeys",
    loading: "Passkeys werden geladen",
    empty: "Noch kein Passkey angelegt.",
    unsupported: "Dieser Browser unterstützt keine Passkeys. Verwalte sie in einem anderen Browser oder in der App.",
    invalidDate: (value: string) => `Ungültiges Datum vom Server: ${value}`,

    synced: "Synchronisiert",
    usage: (created: string, lastUsed: string | null) =>
      `Erstellt am ${created} · ${lastUsed ? `zuletzt benutzt am ${lastUsed}` : "noch nicht zum Anmelden benutzt"}`,

    name: "Name",
    nameHint: "Damit du den Passkey später wiedererkennst.",
    cancel: "Abbrechen",
    add: {
      title: "Passkey hinzufügen",
      description: "Danach fragt dein Browser, wo der Passkey gespeichert werden soll.",
      submit: "Weiter",
      busy: "Warte auf Passkey…",
      done: (name: string) => `Passkey „${name}“ hinzugefügt.`,
    },
    rename: {
      action: "Umbenennen",
      actionFor: (name: string) => `${name} umbenennen`,
      title: "Passkey umbenennen",
      submit: "Speichern",
      busy: "Speichert…",
    },
    remove: {
      action: "Entfernen",
      actionFor: (name: string) => `${name} entfernen`,
      title: "Passkey entfernen?",
      body: (name: string) =>
        `Mit „${name}“ kannst du dich danach nicht mehr anmelden. Lösche ihn zusätzlich in deinem Passwortmanager, damit er dort nicht mehr angeboten wird.`,
      done: (name: string) => `Passkey „${name}“ entfernt.`,
      failed: (cause: string) => `Entfernen fehlgeschlagen: ${cause}`,
    },
  },
  en: {
    title: "Passkeys",
    description: "Sign in without a password using your fingerprint, face or device PIN.",
    signInOptions: "The sign-in options",
    list: "Your passkeys",
    loading: "Loading passkeys",
    empty: "No passkey set up yet.",
    unsupported: "This browser doesn’t support passkeys. Manage them in another browser or in the app.",
    invalidDate: (value) => `Invalid date from the server: ${value}`,

    synced: "Synced",
    usage: (created, lastUsed) =>
      `Created ${created} · ${lastUsed ? `last used ${lastUsed}` : "not used to sign in yet"}`,

    name: "Name",
    nameHint: "So you can recognize the passkey later.",
    cancel: "Cancel",
    add: {
      title: "Add passkey",
      description: "Your browser then asks where to save the passkey.",
      submit: "Continue",
      busy: "Waiting for passkey…",
      done: (name) => `Passkey “${name}” added.`,
    },
    rename: {
      action: "Rename",
      actionFor: (name) => `Rename ${name}`,
      title: "Rename passkey",
      submit: "Save",
      busy: "Saving…",
    },
    remove: {
      action: "Remove",
      actionFor: (name) => `Remove ${name}`,
      title: "Remove passkey?",
      body: (name) =>
        `You won’t be able to sign in with “${name}” anymore. Delete it in your password manager as well, so it’s no longer offered there.`,
      done: (name) => `Passkey “${name}” removed.`,
      failed: (cause) => `Couldn’t remove it: ${cause}`,
    },
  },
});
