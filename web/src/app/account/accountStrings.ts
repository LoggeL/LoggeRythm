import { defineStrings } from "@/lib/i18n";

/** Account page: tabs, header and the parts its tabs share (presentation.tsx). */
export const accountStrings = defineStrings({
  de: {
    tabs: {
      stats: "Hörprofil",
      playback: "Wiedergabe",
      downloads: "Downloads",
      profile: "Profil",
      admin: "Verwaltung",
    },
    tabsLabel: "Kontobereiche",
    loading: "Konto wird geladen",
    loadFailed: "Konto konnte nicht geladen werden",
    refreshFailed: (cause: string) => `Dein Profil konnte nicht aktualisiert werden: ${cause}`,
    signedOut: {
      title: "Du bist nicht angemeldet",
      body: "Melde dich an, um dein Profil, deinen Hörverlauf und deine Einstellungen zu öffnen.",
      signIn: "Anmelden",
    },
    adminsOnly: {
      title: "Nur für Administratoren",
      body: "Die Verwaltung ist ausschließlich für Administratoren zugänglich.",
      back: "Zum Hörprofil",
    },

    header: {
      label: "Dein Profil",
      eyebrow: "Konto",
      changePhoto: "Profilbild ändern",
      photoUploading: "Profilbild wird hochgeladen…",
      photoUpdated: "Profilbild aktualisiert.",
      photoFailed: (cause: string) => `Profilbild konnte nicht hochgeladen werden: ${cause}`,
      stats: "Die Hörzahlen",
      statsLoading: "Hörzahlen werden geladen",
      figures: "Kennzahlen",
      totalPlays: "Wiedergaben gesamt",
      recentPlays: "In den letzten 30 Tagen",
      topArtist: "Meistgehörter Künstler",
      nowPlaying: "Jetzt läuft",
      lastPlayed: "Zuletzt gehört",
    },

    admin: "Admin",
    approved: "Freigegeben",
    awaitingApproval: "Wartet auf Freigabe",
    /** `what` is the plural subject, e.g. "Die Hörzahlen". */
    sectionFailed: (what: string, cause: string) => `${what} konnten nicht geladen werden: ${cause}`,
    retry: "Erneut versuchen",
    retrying: "Wird geladen…",
    invalidBytes: "Ungültiger Speicherwert: eine nicht-negative ganze Zahl wird erwartet.",
    bytesTooLarge: "Ungültiger Speicherwert: der Wert muss kleiner als 1 PB sein.",
  },
  en: {
    tabs: {
      stats: "Listening profile",
      playback: "Playback",
      downloads: "Downloads",
      profile: "Profile",
      admin: "Administration",
    },
    tabsLabel: "Account sections",
    loading: "Loading account",
    loadFailed: "Couldn’t load your account",
    refreshFailed: (cause) => `Couldn’t refresh your profile: ${cause}`,
    signedOut: {
      title: "You’re not signed in",
      body: "Sign in to open your profile, your listening history and your settings.",
      signIn: "Sign in",
    },
    adminsOnly: {
      title: "Administrators only",
      body: "Only administrators can open the administration.",
      back: "Go to listening profile",
    },

    header: {
      label: "Your profile",
      eyebrow: "Account",
      changePhoto: "Change profile picture",
      photoUploading: "Uploading profile picture…",
      photoUpdated: "Profile picture updated.",
      photoFailed: (cause) => `Couldn’t upload the profile picture: ${cause}`,
      stats: "Your listening stats",
      statsLoading: "Loading listening stats",
      figures: "Key figures",
      totalPlays: "Total plays",
      recentPlays: "In the last 30 days",
      topArtist: "Most played artist",
      nowPlaying: "Now playing",
      lastPlayed: "Last played",
    },

    admin: "Admin",
    approved: "Approved",
    awaitingApproval: "Waiting for approval",
    sectionFailed: (what, cause) => `${what} couldn’t be loaded: ${cause}`,
    retry: "Try again",
    retrying: "Loading…",
    invalidBytes: "Invalid storage value: expected a non-negative whole number.",
    bytesTooLarge: "Invalid storage value: must be less than 1 PB.",
  },
});
