import { defineStrings } from "@/lib/i18n";

/** Album, artist, profile and mix cards. */
export const cardStrings = defineStrings({
  de: {
    artist: "Künstler",
    tracks: (count: number) => `${count} Titel`,
    play: (title: string) => `${title} abspielen`,
    playFailed: (cause: string) => `Wiedergabe konnte nicht gestartet werden: ${cause}`,
    nothingToPlay: (title: string) => `„${title}“ enthält keine abspielbaren Titel.`,
    profile: { mutual: "Ihr folgt euch", following: "Gefolgt", followsYou: "Folgt dir", none: "Profil" },
  },
  en: {
    artist: "Artist",
    tracks: (count) => `${count} ${count === 1 ? "track" : "tracks"}`,
    play: (title) => `Play ${title}`,
    playFailed: (cause) => `Couldn’t start playback: ${cause}`,
    nothingToPlay: (title) => `“${title}” has no playable tracks.`,
    profile: { mutual: "You follow each other", following: "Following", followsYou: "Follows you", none: "Profile" },
  },
});
