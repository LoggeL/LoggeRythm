"use client";

import { trackArtistLabel } from "@/lib/trackArtists";
import { currentTrack, usePlayerStore } from "@/store/player";

// React hoists this single title into the head. Route metadata can otherwise
// replace document.title long after a client-side navigation has committed.
export default function PlayerTitle() {
  const track = usePlayerStore(currentTrack);
  return <title>{track ? `${track.title} • ${trackArtistLabel(track)}` : "LoggeRythm"}</title>;
}
