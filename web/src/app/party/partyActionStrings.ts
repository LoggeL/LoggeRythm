import { defineStrings } from "@/lib/i18n";

/**
 * Outcomes of party actions. The `…Failed` texts are the `action` part of
 * `partyFailureMessage`, which appends ": <cause>".
 */
export const partyActionStrings = defineStrings({
  de: {
    joinFailed: "Beitritt zur Jam fehlgeschlagen",
    guestJoinFailed: "Beitritt fehlgeschlagen",
    loadFailed: "Jam konnte nicht geladen werden",
    noData: "Die API hat keine Jam-Daten zurückgegeben.",
    endFailed: "Jam konnte nicht beendet werden",
    guestEnded: "Diese Jam wurde vom Host beendet.",
    settingsFailed: "Jam-Einstellungen konnten nicht gespeichert werden",
    copyLinkFailed: "Link konnte nicht kopiert werden",

    kickFailed: (name: string) => `${name} konnte nicht entfernt werden`,
    kicked: (name: string) => `${name} wurde aus der Jam entfernt.`,
    transferFailed: (name: string) => `Host-Rolle konnte nicht an ${name} übergeben werden`,
    transferred: (name: string) => `${name} ist jetzt Host der Jam.`,

    autoDjAddFailed: "Auto-DJ konnte keine Titel hinzufügen",
    autoDjRefillFailed: "Auto-DJ konnte keine Titel nachladen",
    autoDjAdded: "Auto-DJ hat passende Titel eingereiht.",
    reactionFailed: "Reaktion konnte nicht gesendet werden",
    skipMajority: "Mehrheit erreicht – Titel wurde übersprungen.",
    skipCounted: (votes: number, needed: number) => `Skip-Stimme gezählt (${votes}/${needed}).`,
    skipFailed: "Skip-Abstimmung fehlgeschlagen",
    playlistSaved: (name: string) => `Playlist „${name}“ gespeichert.`,

    toggleFailed: "Wiedergabe konnte nicht umgeschaltet werden",
    playFailed: (title: string) => `"${title}" konnte nicht abgespielt werden`,
    addFailed: (title: string) => `"${title}" konnte nicht hinzugefügt werden`,
    addNextFailed: (title: string) => `"${title}" konnte nicht als Nächstes eingereiht werden`,
    removeFailed: (title: string) => `"${title}" konnte nicht entfernt werden`,
    moveFailed: (title: string, up: boolean) => `"${title}" konnte nicht nach ${up ? "oben" : "unten"} verschoben werden`,
    added: "Zur Jam hinzugefügt.",
    addedNext: "Wird als Nächstes in der Jam gespielt.",

    cachedTracksInvalid: "API /party/cached-tracks: Eine Liste gültiger Titel-IDs wurde erwartet.",
    cachedTracksFailed: "Server-Cache konnte nicht geladen werden",

    restoreFailed: "Aktive Jam konnte nicht geprüft werden",
    refreshFailed: "Jam-Status konnte nicht aktualisiert werden",
    hostControls: (host: string) => `${host} steuert die Wiedergabe dieser Jam.`,
    playbackUpdateFailed: "Wiedergabe-Update fehlgeschlagen",
    reorderFailed: "Reihenfolge konnte nicht geändert werden",
    changeTrackFailed: "Titelwechsel fehlgeschlagen",
    sendPlaybackFailed: "Wiedergabe konnte nicht an die Jam gesendet werden",
    sendTrackChangeFailed: "Titelwechsel konnte nicht an die Jam gesendet werden",
  },
  en: {
    joinFailed: "Couldn’t join the Jam",
    guestJoinFailed: "Couldn’t join",
    loadFailed: "Couldn’t load the Jam",
    noData: "The API returned no Jam data.",
    endFailed: "Couldn’t end the Jam",
    guestEnded: "The host ended this Jam.",
    settingsFailed: "Couldn’t save the Jam settings",
    copyLinkFailed: "Couldn’t copy the link",

    kickFailed: (name) => `Couldn’t remove ${name}`,
    kicked: (name) => `${name} was removed from the Jam.`,
    transferFailed: (name) => `Couldn’t make ${name} the host`,
    transferred: (name) => `${name} is now the host of the Jam.`,

    autoDjAddFailed: "Auto-DJ couldn’t add any tracks",
    autoDjRefillFailed: "Auto-DJ couldn’t load more tracks",
    autoDjAdded: "Auto-DJ queued matching tracks.",
    reactionFailed: "Couldn’t send the reaction",
    skipMajority: "Majority reached. The track was skipped.",
    skipCounted: (votes, needed) => `Skip vote counted (${votes}/${needed}).`,
    skipFailed: "Couldn’t vote to skip",
    playlistSaved: (name) => `Playlist “${name}” saved.`,

    toggleFailed: "Couldn’t change playback",
    playFailed: (title) => `Couldn’t play “${title}”`,
    addFailed: (title) => `Couldn’t add “${title}”`,
    addNextFailed: (title) => `Couldn’t queue “${title}” next`,
    removeFailed: (title) => `Couldn’t remove “${title}”`,
    moveFailed: (title, up) => `Couldn’t move “${title}” ${up ? "up" : "down"}`,
    added: "Added to the Jam.",
    addedNext: "Plays next in the Jam.",

    cachedTracksInvalid: "API /party/cached-tracks: a list of valid track IDs was expected.",
    cachedTracksFailed: "Couldn’t load the server cache",

    restoreFailed: "Couldn’t check for an active Jam",
    refreshFailed: "Couldn’t refresh the Jam",
    hostControls: (host) => `${host} controls playback in this Jam.`,
    playbackUpdateFailed: "Couldn’t update playback",
    reorderFailed: "Couldn’t change the order",
    changeTrackFailed: "Couldn’t change the track",
    sendPlaybackFailed: "Couldn’t send playback to the Jam",
    sendTrackChangeFailed: "Couldn’t send the track change to the Jam",
  },
});
