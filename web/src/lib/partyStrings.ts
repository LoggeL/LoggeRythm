import { defineStrings } from "./i18n";

/** What happened to a Jam, wherever it is noticed: live stream, party store, session manager, player chrome. */
export const partyStrings = defineStrings({
  de: {
    endedByHost: "Die Jam wurde vom Host beendet.",
    removedByHost: "Du wurdest vom Host aus der Jam entfernt.",
    left: "Du hast die Jam verlassen.",
    ended: "Diese Jam wurde beendet.",
    notMember: "Du bist nicht mehr Teil dieser Jam.",
    noActiveCode: "Kein aktiver Jam-Code.",
    startFailed: (detail: string) => `Jam konnte nicht gestartet werden: ${detail}`,
    leaveFailed: "Jam konnte nicht verlassen werden",

    updateInvalid: "Die Jam hat eine ungültige Aktualisierung gesendet.",
    updateIncomplete: "In der Jam-Aktualisierung fehlen der Code, die Titel oder die Teilnehmer.",
    updateForeign: "Die Aktualisierung gehört zu einer anderen Jam.",
    streamRestored: "Live-Verbindung zur Jam wiederhergestellt.",
    streamClosed: "Live-Verbindung zur Jam wurde beendet.",
    streamInterrupted: "Live-Verbindung zur Jam unterbrochen. Neuer Versuch läuft…",
  },
  en: {
    endedByHost: "The host ended the Jam.",
    removedByHost: "The host removed you from the Jam.",
    left: "You left the Jam.",
    ended: "This Jam has ended.",
    notMember: "You’re no longer part of this Jam.",
    noActiveCode: "There is no active Jam code.",
    startFailed: (detail) => `Couldn’t start the Jam: ${detail}`,
    leaveFailed: "Couldn’t leave the Jam",

    updateInvalid: "The Jam sent an invalid update.",
    updateIncomplete: "The Jam update is missing the code, the tracks, or the participants.",
    updateForeign: "The update belongs to a different Jam.",
    streamRestored: "Live connection to the Jam restored.",
    streamClosed: "The live connection to the Jam was closed.",
    streamInterrupted: "The live connection to the Jam was interrupted. Trying again…",
  },
});
