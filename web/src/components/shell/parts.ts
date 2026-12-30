import { definePart } from "@/components/Part";
import { shellStrings } from "@/components/shell/shellStrings";

/**
 * Everything that only appears after a click or shortcut. These files stay out
 * of the first load and arrive shortly after it (`usePreloadedParts`); the
 * service worker finds them by itself and keeps them for offline use.
 */
export const nowPlayingPart = definePart(() => shellStrings.parts.nowPlaying, () => import("@/components/now-playing/NowPlaying").then((m) => m.default));
export const audioEffectsPart = definePart(() => shellStrings.parts.audioEffects, () => import("@/components/player/AudioEffectsControl").then((m) => m.AudioEffectsHost));
export const shortcutsPart = definePart(() => shellStrings.parts.shortcuts, () => import("@/components/KeyboardShortcutsModal").then((m) => m.default));
export const palettePart = definePart(() => shellStrings.parts.palette, () => import("@/components/CommandPalette").then((m) => m.PaletteDialog));
export const deviceSelectorPart = definePart(() => shellStrings.parts.devices, () => import("@/components/player/DeviceSelectorPopover").then((m) => m.DeviceSelectorHost));
export const addToPlaylistPart = definePart(() => shellStrings.parts.addToPlaylist, () => import("@/components/AddToPlaylistModal").then((m) => m.default));
export const saveAsPlaylistPart = definePart(() => shellStrings.parts.saveAsPlaylist, () => import("@/components/SaveAsPlaylistModal").then((m) => m.default));
