import type { DownloadTemplate } from "@/types";
import { downloadTemplatesStrings } from "./downloadTemplatesStrings";

/** Sample song used for the live filename preview on the account page. */
export const PREVIEW_VALUES: Readonly<Record<string, string>> = {
  artist: "Daft Punk",
  artists: "Daft Punk, Romanthony",
  // i18n-ignore: name of the sample song
  title: "One More Time",
  album: "Discovery",
  id: "3135553",
  index: "01",
  playlist: "Roadtrip",
  album_artist: "Daft Punk",
  track_number: "01",
  disc_number: "1",
  year: "2001",
};

/** Artist/Album/track layout that Jellyfin (and Plex, Navidrome) expect. */
export const JELLYFIN_PRESET = {
  name: "Jellyfin",
  track_pattern: "{artist} - {title}",
  playlist_pattern: "{album_artist}/{album}/{disc_number}-{track_number} {title}",
} as const;

const TOKEN = /\{([^{}]*)\}/g;
const UNSAFE = /[<>:"/\\|?*\u0000-\u001f]/g;

/**
 * Approximate the server's rendering for a preview. The server stays the
 * authority: it validates the pattern on save and names the actual files.
 */
export function previewFilename(pattern: string): string {
  const stem = pattern
    .trim()
    .split("/")
    .map((segment) =>
      segment
        .replace(TOKEN, (token, name: string) => (name in PREVIEW_VALUES ? PREVIEW_VALUES[name].replace(UNSAFE, "_") : token))
        .replace(/\s+/g, " ")
        .trim(),
    )
    .join("/");
  return stem ? `${stem}.mp3` : "";
}

export interface DownloadChoice {
  label: string;
  /** null = let the server pick the default (or built-in) template. */
  templateId: number | null;
}

/**
 * Menu entries for a download action: the default first (served without a
 * template id), then every other named template.
 */
export function downloadChoices(base: string, templates: readonly DownloadTemplate[]): DownloadChoice[] {
  if (templates.length === 0) return [{ label: base, templateId: null }];
  const defaults = templates.filter((template) => template.is_default);
  if (defaults.length > 1) {
    throw new Error(downloadTemplatesStrings.severalDefaults(defaults.map((template) => template.name).join(", ")));
  }
  const fallback = defaults[0];
  const choices: DownloadChoice[] = [
    { label: `${base} – ${fallback ? fallback.name : downloadTemplatesStrings.builtIn}`, templateId: null },
  ];
  for (const template of templates) {
    if (template.id !== fallback?.id) choices.push({ label: `${base} – ${template.name}`, templateId: template.id });
  }
  return choices;
}
