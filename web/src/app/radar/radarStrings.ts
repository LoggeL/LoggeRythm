import { defineStrings } from "@/lib/i18n";

/** The Release Radar page; its title, rule and reasons are in lib/releaseRadarStrings. */
export const radarStrings = defineStrings({
  de: {
    eyebrow: "Für dich",
    offline: "Offline",
    moreOptions: "Weitere Optionen für den Release Radar",
    refresh: "Release Radar aktualisieren",
    refreshing: (completed: number, total: number | "…") => `Release Radar wird aktualisiert (${completed}/${total})`,
    updated: (date: string) => `Stand ${date}`,
    tracks: "Die Titel im Release Radar",
    missing: (names: string) => `Von Deezer nicht geladen: ${names}`,
    note: "Warum im Radar",
    offlineBody: "Der Release Radar wird geladen, sobald du wieder online bist.",
    signIn: "Melde dich an, um deinen Release Radar zu hören",
    empty: "Noch keine frischen Releases",
    emptyBody: "Folge Künstler:innen oder höre mehr Musik, dann füllt sich dein Radar.",
    findArtists: "Künstler finden",
  },
  en: {
    eyebrow: "For you",
    offline: "Offline",
    moreOptions: "More options for Release Radar",
    refresh: "Refresh Release Radar",
    refreshing: (completed, total) => `Refreshing Release Radar (${completed}/${total})`,
    updated: (date) => `Updated ${date}`,
    tracks: "Release Radar tracks",
    missing: (names) => `Not loaded from Deezer: ${names}`,
    note: "Why it’s here",
    offlineBody: "Your Release Radar will load as soon as you’re back online.",
    signIn: "Sign in to listen to your Release Radar",
    empty: "No fresh releases yet",
    emptyBody: "Follow artists or listen to more music to fill your radar.",
    findArtists: "Find artists",
  },
});
