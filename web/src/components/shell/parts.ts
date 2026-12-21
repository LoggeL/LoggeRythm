import { definePart } from "@/components/Part";

/**
 * Everything that only appears after a click or shortcut. These files stay out
 * of the first load and arrive shortly after it (`usePreloadedParts`); the
 * service worker finds them by itself and keeps them for offline use.
 */
export const nowPlayingPart = definePart("Jetzt läuft", () => import("@/components/now-playing/NowPlaying").then((m) => m.default));
export const audioEffectsPart = definePart("Equalizer & Klang", () => import("@/components/player/AudioEffectsControl").then((m) => m.AudioEffectsHost));
export const shortcutsPart = definePart("Tastenkürzel", () => import("@/components/KeyboardShortcutsModal").then((m) => m.default));
export const palettePart = definePart("Schnellsuche", () => import("@/components/CommandPalette").then((m) => m.PaletteDialog));
export const deviceSelectorPart = definePart("Geräte & Connect", () => import("@/components/player/DeviceSelectorPopover").then((m) => m.DeviceSelectorHost));
export const addToPlaylistPart = definePart("Zu Playlist hinzufügen", () => import("@/components/AddToPlaylistModal").then((m) => m.default));
export const saveAsPlaylistPart = definePart("Als Playlist speichern", () => import("@/components/SaveAsPlaylistModal").then((m) => m.default));
