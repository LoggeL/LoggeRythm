import { defineStrings } from "./i18n";

/** Sound output: equalizer, waveform data, playback errors and preloading of the next track. */
export const audioStrings = defineStrings({
  de: {
    eqPresets: {
      flat: "Linear",
      bass: "Bass Boost",
      vocal: "Gesang",
      late_night: "Nachtmodus",
      custom: "Eigene",
    },
    effectsStored: (key: string, detail: string) => `Lokale Daten "${key}": ${detail}`,
    effectsObject: "Ein Audio-Einstellungsobjekt wurde erwartet.",
    effectsFlag: (field: string) => `"${field}" muss ein Wahrheitswert sein.`,
    effectsPreset: (found: string) => `Unbekanntes EQ-Preset ${found}.`,
    effectsBandCount: (count: number) => `"bands" muss genau ${count} Werte enthalten.`,
    effectsBandRange: (band: number, min: number, max: number) =>
      `EQ-Band ${band} muss zwischen ${min} und ${max} dB liegen.`,

    noEffects: (cause: string) => `Equalizer und Visualizer sind nicht verfügbar: ${cause}`,
    noWebAudio: "Der Browser unterstützt keine Web-Audio-Ausgabe.",
    outputFailed: (cause: string) => `Tonausgabe konnte nicht gestartet werden: ${cause}`,

    meta: (detail: string) => `Audio-Metadaten: ${detail}`,
    metaNumber: (field: string) => `Feld "${field}" muss eine endliche Zahl oder null sein.`,
    metaObject: "Ein JSON-Objekt wurde erwartet.",
    metaId: '"deezer_id" fehlt oder ist ungültig.',
    metaPeaks: '"peaks" muss ein nicht-leeres Zahlenarray sein.',
    metaPeakRange: (index: number, found: string) => `Peak #${index} liegt außerhalb von [0, 1] (${found}).`,
    metaAnalyzedAt: '"analyzed_at" muss ein Zeitstempel oder null sein.',

    playback: {
      signIn: "Bitte melde dich erneut an, um Musik abzuspielen.",
      unavailable: "Dieser Titel ist derzeit nicht verfügbar.",
      tooManyRequests: "Zu viele Anfragen. Versuch es in ein paar Minuten erneut.",
      connectionLost: "Verbindung unterbrochen. Prüfe deine Internetverbindung.",
      serviceDown: "Der Musikdienst ist gerade nicht erreichbar.",
      unreadable: "Die Audiodatei konnte nicht gelesen werden.",
      unsupported: "Diese Audioquelle lässt sich nicht abspielen.",
      failed: "Der Titel konnte nicht geladen werden.",
    },

    preload: {
      noTrack: "Zum Vorladen fehlt der nächste Titel.",
      noConnection: "Keine Verbindung zum Server",
      limitReached: "Anfragelimit erreicht",
      unavailable: "Titel nicht verfügbar",
      serverError: (status: number) => `Serverfehler (HTTP ${status})`,
    },
  },
  en: {
    eqPresets: {
      flat: "Flat",
      bass: "Bass boost",
      vocal: "Vocal",
      late_night: "Late night",
      custom: "Custom",
    },
    effectsStored: (key, detail) => `Local data "${key}": ${detail}`,
    effectsObject: "An audio settings object was expected.",
    effectsFlag: (field) => `"${field}" must be true or false.`,
    effectsPreset: (found) => `Unknown EQ preset ${found}.`,
    effectsBandCount: (count) => `"bands" must contain exactly ${count} values.`,
    effectsBandRange: (band, min, max) => `EQ band ${band} must be between ${min} and ${max} dB.`,

    noEffects: (cause) => `The equalizer and visualizer aren’t available: ${cause}`,
    noWebAudio: "This browser doesn’t support Web Audio output.",
    outputFailed: (cause) => `Couldn’t start audio output: ${cause}`,

    meta: (detail) => `Audio metadata: ${detail}`,
    metaNumber: (field) => `Field "${field}" must be a finite number or null.`,
    metaObject: "A JSON object was expected.",
    metaId: '"deezer_id" is missing or invalid.',
    metaPeaks: '"peaks" must be a non-empty list of numbers.',
    metaPeakRange: (index, found) => `Peak #${index} is outside [0, 1] (${found}).`,
    metaAnalyzedAt: '"analyzed_at" must be a timestamp or null.',

    playback: {
      signIn: "Please sign in again to play music.",
      unavailable: "This track isn’t available right now.",
      tooManyRequests: "Too many requests. Try again in a few minutes.",
      connectionLost: "Connection lost. Check your internet connection.",
      serviceDown: "The music service can’t be reached right now.",
      unreadable: "Couldn’t read the audio file.",
      unsupported: "This audio source can’t be played.",
      failed: "Couldn’t load the track.",
    },

    preload: {
      noTrack: "There is no next track to preload.",
      noConnection: "No connection to the server",
      limitReached: "Request limit reached",
      unavailable: "Track not available",
      serverError: (status) => `Server error (HTTP ${status})`,
    },
  },
});
