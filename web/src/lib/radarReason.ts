import type { RadarReason } from "@/types";
import { formatNumber } from "@/lib/i18n";
import { releaseRadarStrings as s } from "./releaseRadarStrings";

/**
 * Why one track is in the Release Radar, as short text. Split so the
 * watched artist's name can be rendered as a link to that artist.
 */
export interface RadarReasonLabel {
  /** Everything before the artist name; the whole label when the name is unknown. */
  lead: string;
  /** The watched source artist's name, or null when the server has none. */
  artistName: string | null;
  /** The complete label: `lead` followed by `artistName`. */
  text: string;
}

function label(lead: string, artistName: string): RadarReasonLabel {
  return { lead, artistName, text: `${lead}${artistName}` };
}

function namelessLabel(text: string): RadarReasonLabel {
  return { lead: text, artistName: null, text };
}

/**
 * Formats a track's radar reason. The named artist is the watched source
 * artist, who may differ from the track's primary artist. A name the server
 * does not know ("") is left out, never invented.
 */
export function radarReasonLabel(reason: RadarReason): RadarReasonLabel {
  const name = reason.artist_name.trim();
  const { kind } = reason;

  if (kind === "followed") {
    return name ? label(s.followedBefore, name) : namelessLabel(s.followed);
  }
  if (kind === "played") {
    if (reason.play_count < 1) {
      throw new Error(s.contradictoryReason(reason.artist_id, reason.play_count));
    }
    const plays = formatNumber(reason.play_count);
    return name ? label(s.playedBefore(plays), name) : namelessLabel(s.played(plays));
  }
  throw new Error(s.unknownReason(String(kind satisfies never), reason.artist_id));
}
