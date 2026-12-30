import { defineStrings } from "@/lib/i18n";

/** The album page. */
export const albumStrings = defineStrings({
  de: {
    album: "Album",
    details: "Die Albumdaten",
    notFound: "Album nicht gefunden",
    playlistDescription: (artist: string) => `Album von ${artist}`,
    cover: (title: string) => `Cover von ${title}`,
    toArtist: "Zum Künstler",
    moreFrom: (artist: string) => `Mehr von ${artist}`,
    moreOptions: "Weitere Optionen für dieses Album",
    offline: {
      make: "Album offline verfügbar machen",
      remove: "Offline-Download entfernen",
      downloading: "Wird heruntergeladen…",
      removing: "Offline-Download wird entfernt…",
      checked: (done: number, total: number) => `${done}/${total} geprüft`,
    },
    filterLabel: "In diesem Album suchen",
    filterPlaceholder: "Titel oder Interpret",
    empty: "Dieses Album enthält keine Titel",
    /** Followed by the date. */
    releasedBefore: "Veröffentlicht ",
  },
  en: {
    album: "Album",
    details: "Album details",
    notFound: "Album not found",
    playlistDescription: (artist) => `Album by ${artist}`,
    cover: (title) => `Cover of ${title}`,
    toArtist: "Go to artist",
    moreFrom: (artist) => `More from ${artist}`,
    moreOptions: "More options for this album",
    offline: {
      make: "Make album available offline",
      remove: "Remove offline download",
      downloading: "Downloading…",
      removing: "Removing offline download…",
      checked: (done, total) => `${done}/${total} checked`,
    },
    filterLabel: "Search this album",
    filterPlaceholder: "Title or artist",
    empty: "This album has no tracks",
    releasedBefore: "Released ",
  },
});
