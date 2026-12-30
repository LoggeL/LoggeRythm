import { defineStrings } from "./i18n";

/**
 * Connect: device names, connection status and rejected frames or commands.
 * The rejections reach the user as the cause behind a failed remote action.
 */
export const connectStrings = defineStrings({
  de: {
    webPlayer: "Webplayer",
    browserOnSystem: (browser: string, system: string) => `${browser} auf ${system}`,
    deviceNameEmpty: "Gerätename darf nicht leer sein.",
    storedFlagInvalid: (key: string, found: string) =>
      `Lokale Daten "${key}": "true" oder "false" wurde erwartet, gefunden: ${found}.`,

    // Connection
    closeCodes: {
      4401: "Connect-Verbindung abgelehnt (4401): Sitzung abgelaufen oder nicht angemeldet.",
      4403: "Connect-Verbindung abgelehnt (4403): Konto ist nicht freigeschaltet.",
      4409: "Dieses Gerät wurde durch eine neuere Verbindung ersetzt (4409).",
    } as Record<number, string>,
    closed: "Connect-Verbindung wurde geschlossen.",
    notConnected: "Connect-WebSocket ist nicht verbunden.",
    notActive: "Connect-WebSocket ist nicht aktiv.",
    openFailed: (cause: string) => `Connect-WebSocket konnte nicht geöffnet werden: ${cause}`,
    registerFailed: (cause: string) => `Connect-Registrierung fehlgeschlagen: ${cause}`,
    notText: "Connect-WS lieferte eine nicht-textuelle Nachricht.",
    disconnected: (code: number, reason: string) =>
      `Connect-Verbindung getrennt (Code ${code}${reason ? `: ${reason}` : ""}).`,
    interrupted: (code: number, reason: string) =>
      `Connect-Verbindung unterbrochen (Code ${code}${reason ? ` (${reason})` : ""}) – verbinde erneut…`,
    connectFailed: (code: number, reason: string) =>
      `Connect-Verbindung fehlgeschlagen (Code ${code}${reason ? ` (${reason})` : ""}) – erneuter Versuch…`,

    // Commands to another device
    commandLabel: (action: string) => `Connect-Befehl "${action}"`,
    commandNotConnected: (label: string) => `${label}: Connect-WebSocket ist nicht verbunden.`,
    commandNoAnswer: (label: string) => `${label}: Zeitüberschreitung – keine Antwort vom Zielgerät.`,
    commandRejected: "Befehl auf dem Zielgerät fehlgeschlagen.",
    commandAborted: "Der Connect-Befehl wurde abgebrochen, weil sich das Zielgerät geändert hat.",
    targetNotConnected: "Connect ist nicht mit dem Zielgerät verbunden.",
    shuffleNeedsAck: "Connect kann die Zufallswiedergabe ohne Befehlsbestätigung nicht starten.",
    transferNotConnected: "Gerätewechsel fehlgeschlagen: Connect-WebSocket ist nicht verbunden.",
    transferNoAnswer: "Gerätewechsel: Zeitüberschreitung – Server hat nicht geantwortet.",
    remoteFailed: "Remote-Befehl fehlgeschlagen.",
    remoteFailedBecause: (cause: string) => `Remote-Befehl fehlgeschlagen: ${cause}`,
    serverError: (code: string, detail: string) => `Connect-Fehler (${code}): ${detail}`,
    stateNotSent: (cause: string) => `Connect-Status konnte nicht gesendet werden: ${cause}`,
    volumeAfterReconnect: "Die Lautstärke kann erst nach dem Wiederverbinden geändert werden.",
    targetDevice: "dem Zielgerät",
    volumeOnDevice: (device: string) => `Lautstärke wird direkt auf „${device}“ geregelt.`,
    ignoredInJam: "Wiedergabe-Übertragung ignoriert, solange eine Jam aktiv ist.",
    movedAway: "Wiedergabe wurde auf ein anderes Gerät übertragen.",
    refusedFollowingJam: (host: string) =>
      `Dieses Gerät folgt gerade einer Jam – ${host} steuert die Wiedergabe.`,
    refusedControlling:
      "Dieses Gerät steuert aktuell ein anderes Gerät und kann den Befehl nicht lokal ausführen.",

    // Rejected frames: `field` is the path inside the frame
    protocolError: (detail: string) => `Connect-Protokollfehler: ${detail}`,
    invalidJson: (cause: string) => `Connect-WS lieferte ungültiges JSON: ${cause}`,
    message: "Nachricht",
    mustBeObject: (field: string) => `${field} muss ein Objekt sein.`,
    mustBeText: (field: string, allowEmpty: boolean) =>
      `${field} muss eine${allowEmpty ? "" : " nicht leere"} Zeichenkette sein.`,
    mustBeNumber: (field: string) => `${field} muss eine endliche Zahl sein.`,
    mustBeBoolean: (field: string) => `${field} muss ein Wahrheitswert sein.`,
    mustBeList: (field: string) => `${field} muss eine Liste sein.`,
    mustBeTextOrNumber: (field: string) => `${field} muss Zeichenkette oder Zahl sein.`,
    mustNotBeNegative: (field: string) => `${field} darf nicht negativ sein.`,
    invalid: (field: string) => `${field} ist ungültig.`,
    invalidValue: (field: string, value: string) => `${field} "${value}" ist ungültig.`,
    unsupportedValue: (field: string, value: string) => `${field} "${value}" wird nicht unterstützt.`,
    unknownValue: (field: string, value: string) => `${field} "${value}" ist unbekannt.`,
    trackWithoutId: "Track ohne gültige ID kann nicht über Connect gesendet werden.",
    trackFieldMissing: (id: string, field: string) => `Track ${id}: ${field} fehlt.`,
    trackDuration: (id: string) => `Track ${id}: duration_sec muss eine Zahl sein.`,
    originsLength: (field: string, length: number) =>
      `${field} muss dieselbe Länge wie queue (${length}) haben.`,
    originValue: (field: string) => `${field} muss "manual" oder "context" sein.`,
    outsideQueue: (field: string, index: number, length: number) =>
      `${field} ${index} liegt außerhalb von queue (${length}).`,
    unknownCommand: (action: string) => `Unbekannter Connect-Befehl "${action}".`,
    unknownMessage: (type: string) => `Unbekannter Nachrichtentyp "${type}".`,

    // Rejected commands
    invalidCommand: (detail: string) => `Ungültiger Connect-Befehl: ${detail}`,
    mustBeInteger: (field: string) => `${field} muss eine ganze Zahl sein.`,
    volumeRange: "volume muss zwischen 0 und 1 liegen.",
    repeatValue: '"repeat" muss "off", "all" oder "one" sein.',
    tracksEmpty: '"tracks" muss eine nicht leere Liste sein.',
    outsideTracks: (index: number, length: number) =>
      `start_index ${index} liegt außerhalb von tracks (${length}).`,
    contextValue: '"queue_context" muss eine Zeichenkette oder null sein.',
    indexOutsideQueue: (index: number) => `index ${index} liegt außerhalb der Warteschlange.`,
    moveOutsideQueue: "Verschiebe-Indizes liegen außerhalb der Warteschlange.",
  },
  en: {
    webPlayer: "Web player",
    browserOnSystem: (browser, system) => `${browser} on ${system}`,
    deviceNameEmpty: "Enter a device name.",
    storedFlagInvalid: (key, found) => `Local data "${key}": expected "true" or "false", found: ${found}.`,

    closeCodes: {
      4401: "Connect connection refused (4401): your session has expired or you aren’t signed in.",
      4403: "Connect connection refused (4403): your account isn’t approved.",
      4409: "This device was replaced by a newer connection (4409).",
    },
    closed: "The Connect connection was closed.",
    notConnected: "The Connect WebSocket isn’t connected.",
    notActive: "The Connect WebSocket isn’t active.",
    openFailed: (cause) => `Couldn’t open the Connect WebSocket: ${cause}`,
    registerFailed: (cause) => `Couldn’t register with Connect: ${cause}`,
    notText: "Connect sent a message that isn’t text.",
    disconnected: (code, reason) => `Connect disconnected (code ${code}${reason ? `: ${reason}` : ""}).`,
    interrupted: (code, reason) =>
      `Connect was interrupted (code ${code}${reason ? ` (${reason})` : ""}). Reconnecting…`,
    connectFailed: (code, reason) =>
      `Couldn’t connect to Connect (code ${code}${reason ? ` (${reason})` : ""}). Trying again…`,

    commandLabel: (action) => `Connect command “${action}”`,
    commandNotConnected: (label) => `${label}: the Connect WebSocket isn’t connected.`,
    commandNoAnswer: (label) => `${label}: no answer from the target device.`,
    commandRejected: "The command failed on the target device.",
    commandAborted: "The Connect command was canceled because the target device changed.",
    targetNotConnected: "Connect has no connection to the target device.",
    shuffleNeedsAck: "Connect can’t start shuffle without a command confirmation.",
    transferNotConnected: "Couldn’t switch devices: the Connect WebSocket isn’t connected.",
    transferNoAnswer: "Couldn’t switch devices: no answer from the server.",
    remoteFailed: "The remote command failed.",
    remoteFailedBecause: (cause) => `The remote command failed: ${cause}`,
    serverError: (code, detail) => `Connect error (${code}): ${detail}`,
    stateNotSent: (cause) => `Couldn’t send the Connect state: ${cause}`,
    volumeAfterReconnect: "You can change the volume again once you’re reconnected.",
    targetDevice: "the target device",
    volumeOnDevice: (device) => `Change the volume directly on “${device}”.`,
    ignoredInJam: "Playback transfer ignored while a Jam is active.",
    movedAway: "Playback moved to another device.",
    refusedFollowingJam: (host) => `This device is following a Jam. ${host} controls playback.`,
    refusedControlling: "This device is controlling another device and can’t run the command itself.",

    protocolError: (detail) => `Connect protocol error: ${detail}`,
    invalidJson: (cause) => `Connect sent invalid JSON: ${cause}`,
    message: "message",
    mustBeObject: (field) => `${field} must be an object.`,
    mustBeText: (field, allowEmpty) => `${field} must be a${allowEmpty ? "" : " non-empty"} string.`,
    mustBeNumber: (field) => `${field} must be a finite number.`,
    mustBeBoolean: (field) => `${field} must be true or false.`,
    mustBeList: (field) => `${field} must be a list.`,
    mustBeTextOrNumber: (field) => `${field} must be a string or a number.`,
    mustNotBeNegative: (field) => `${field} must not be negative.`,
    invalid: (field) => `${field} is invalid.`,
    invalidValue: (field, value) => `${field} "${value}" is invalid.`,
    unsupportedValue: (field, value) => `${field} "${value}" is not supported.`,
    unknownValue: (field, value) => `${field} "${value}" is unknown.`,
    trackWithoutId: "A track without a valid ID can’t be sent through Connect.",
    trackFieldMissing: (id, field) => `Track ${id}: ${field} is missing.`,
    trackDuration: (id) => `Track ${id}: duration_sec must be a number.`,
    originsLength: (field, length) => `${field} must be as long as queue (${length}).`,
    originValue: (field) => `${field} must be "manual" or "context".`,
    outsideQueue: (field, index, length) => `${field} ${index} is outside queue (${length}).`,
    unknownCommand: (action) => `Unknown Connect command "${action}".`,
    unknownMessage: (type) => `Unknown message type "${type}".`,

    invalidCommand: (detail) => `Invalid Connect command: ${detail}`,
    mustBeInteger: (field) => `${field} must be a whole number.`,
    volumeRange: "volume must be between 0 and 1.",
    repeatValue: '"repeat" must be "off", "all", or "one".',
    tracksEmpty: '"tracks" must be a non-empty list.',
    outsideTracks: (index, length) => `start_index ${index} is outside tracks (${length}).`,
    contextValue: '"queue_context" must be a string or null.',
    indexOutsideQueue: (index) => `index ${index} is outside the queue.`,
    moveOutsideQueue: "The positions to move are outside the queue.",
  },
});
