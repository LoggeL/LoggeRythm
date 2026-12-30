import { defineStrings } from "@/lib/i18n";

/** The party screen for the room (`PartyScreenKiosk`). */
export const partyScreenStrings = defineStrings({
  de: {
    title: "Party-Screen",
    close: "Party-Screen schließen",
    closeHint: "Schließen (Esc)",
    jam: "Jam",
    crowd: (people: number, autoDj: boolean) =>
      `${people} ${people === 1 ? "Person" : "Personen"}${autoDj ? " · Auto-DJ" : ""}`,

    noFullscreenMode: "Dieser Browser kennt keinen Vollbildmodus.",
    fullscreenFailed: (cause: string) => `Kein Vollbild: ${cause}`,
    exitFullscreenFailed: (cause: string) => `Vollbild konnte nicht beendet werden: ${cause}`,

    unsyncedDetached: "Dieses Gerät spielt andere Musik, der Songtext läuft hier nicht mit",
    unsynced: "Dieses Gerät folgt der Jam gerade nicht, der Songtext läuft hier nicht mit",
    detached: "Wiedergabe von der Jam getrennt.",
    reattach: "Wieder verbinden",

    joinWithCode: (code: string) => `Jam beitreten mit dem Code ${code}`,
    /** Set as big poster type, one word per row. */
    startingSoon: ["Gleich", "geht’s", "los"],
    makeAWish: ["Wünsch", "dir", "was"],
    scan: "Code scannen und Songs in die Jam legen.",

    program: "Programm",
    /** Followed by a name. */
    wishedByBefore: "gewünscht von ",
    upNext: "Danach",
    play: "Abspielen",
    pause: "Pause",
    next: "Nächster Titel",
    sendReaction: "Reaktion senden",
    sendEmoji: (emoji: string) => `Reaktion ${emoji} senden`,
  },
  en: {
    title: "Party screen",
    close: "Close party screen",
    closeHint: "Close (Esc)",
    jam: "Jam",
    crowd: (people, autoDj) => `${people} ${people === 1 ? "person" : "people"}${autoDj ? " · Auto-DJ" : ""}`,

    noFullscreenMode: "This browser doesn’t have a full-screen mode.",
    fullscreenFailed: (cause) => `No full screen: ${cause}`,
    exitFullscreenFailed: (cause) => `Couldn’t exit full screen: ${cause}`,

    unsyncedDetached: "This device is playing other music, so the lyrics don’t follow along here",
    unsynced: "This device isn’t following the Jam right now, so the lyrics don’t follow along here",
    detached: "Playback disconnected from the Jam.",
    reattach: "Reconnect",

    joinWithCode: (code) => `Join the Jam with the code ${code}`,
    startingSoon: ["About", "to", "start"],
    makeAWish: ["Make", "a", "wish"],
    scan: "Scan the code and add songs to the Jam.",

    program: "Lineup",
    wishedByBefore: "requested by ",
    upNext: "Next up",
    play: "Play",
    pause: "Pause",
    next: "Next track",
    sendReaction: "Send reaction",
    sendEmoji: (emoji) => `Send reaction ${emoji}`,
  },
});
