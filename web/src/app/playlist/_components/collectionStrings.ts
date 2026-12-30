import { defineStrings } from "@/lib/i18n";

/** Parts every collection page shares: page states, play and shuffle, queue, overflow menu, offline copy. */
export const collectionStrings = defineStrings({
  de: {
    loading: "Wird geladen",
    noConnection: "Keine Verbindung",
    retry: "Erneut versuchen",
    loadsWhenOnline: (label: string) => `${label} werden geladen, sobald du wieder online bist.`,
    home: "Zur Startseite",
    missing: "Der Link ist möglicherweise veraltet oder der Inhalt wurde entfernt.",

    tracks: "Titel",
    showMore: (count: number) => `Weitere ${count} Titel anzeigen`,
    duration: (hours: number, minutes: number) =>
      hours === 0 ? `${minutes} Min.` : minutes === 0 ? `${hours} Std.` : `${hours} Std. ${minutes} Min.`,

    play: "Abspielen",
    pause: "Pausieren",
    playName: (name: string) => `${name} abspielen`,
    pauseName: (name: string) => `${name} pausieren`,
    shuffle: "Zufällig abspielen",
    smartShuffle: {
      starting: "Smart Shuffle startet…",
      shuffleWhileActive: "Zufällig abspielen (Smart Shuffle läuft)",
      withHint: (label: string) => `${label} · Smart Shuffle mit Rechtsklick, langem Drücken oder Pfeil nach unten`,
      start: "Smart Shuffle mit passenden Titeln starten",
      restart: "Smart Shuffle neu starten",
      queueChanged: "Konto oder Warteschlange hat sich inzwischen geändert. Starte Smart Shuffle erneut.",
      failed: (cause: string) => `Smart Shuffle konnte nicht starten. ${cause}`,
    },
    queueAll: "Zur Warteschlange",
    queued: (count: number) => `${count} Titel zur Warteschlange hinzugefügt.`,
    saveAsPlaylist: "Als Playlist speichern",
    morePlaylistOptions: "Weitere Optionen für diese Playlist",

    offline: {
      makeAvailable: "Offline verfügbar machen",
      makeAvailableWithSize: (size: string) => `Offline verfügbar machen (${size})`,
      remove: "Offline-Download entfernen",
      removing: "Offline-Download wird entfernt…",
      downloading: "Wird heruntergeladen…",
      progress: (done: number, total: number) => `${done} von ${total} Titeln geprüft`,
      removed: "Offline-Download entfernt.",
      removeFailed: (cause: string) => `Offline-Download konnte nicht entfernt werden: ${cause}`,
      saveFailed: (cause: string) => `Offline-Download konnte nicht gespeichert werden: ${cause}`,
      incomplete: "Download unvollständig",
      retry: "Download erneut versuchen",
      dismiss: "Hinweis schließen",
    },
  },
  en: {
    loading: "Loading",
    noConnection: "No connection",
    retry: "Try again",
    loadsWhenOnline: (label) => `${label} will load as soon as you’re back online.`,
    home: "Go to home page",
    missing: "The link may be out of date, or the content was removed.",

    tracks: "Tracks",
    showMore: (count) => `Show ${count} more ${count === 1 ? "track" : "tracks"}`,
    duration: (hours, minutes) =>
      hours === 0 ? `${minutes} min` : minutes === 0 ? `${hours} hr` : `${hours} hr ${minutes} min`,

    play: "Play",
    pause: "Pause",
    playName: (name) => `Play ${name}`,
    pauseName: (name) => `Pause ${name}`,
    shuffle: "Shuffle",
    smartShuffle: {
      starting: "Starting Smart Shuffle…",
      shuffleWhileActive: "Shuffle (Smart Shuffle is on)",
      withHint: (label) => `${label} · Right-click, long-press or press the down arrow for Smart Shuffle`,
      start: "Start Smart Shuffle with matching songs",
      restart: "Restart Smart Shuffle",
      queueChanged: "The account or queue has changed in the meantime. Start Smart Shuffle again.",
      failed: (cause) => `Couldn’t start Smart Shuffle. ${cause}`,
    },
    queueAll: "Add to queue",
    queued: (count) => `Added ${count} ${count === 1 ? "track" : "tracks"} to the queue.`,
    saveAsPlaylist: "Save as playlist",
    morePlaylistOptions: "More options for this playlist",

    offline: {
      makeAvailable: "Make available offline",
      makeAvailableWithSize: (size) => `Make available offline (${size})`,
      remove: "Remove offline download",
      removing: "Removing offline download…",
      downloading: "Downloading…",
      progress: (done, total) => `Checked ${done} of ${total} ${total === 1 ? "track" : "tracks"}`,
      removed: "Offline download removed.",
      removeFailed: (cause) => `Couldn’t remove the offline download: ${cause}`,
      saveFailed: (cause) => `Couldn’t save the offline download: ${cause}`,
      incomplete: "Download incomplete",
      retry: "Retry download",
      dismiss: "Dismiss message",
    },
  },
});
