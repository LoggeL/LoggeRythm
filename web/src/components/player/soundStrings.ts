import { defineStrings } from "@/lib/i18n";

/** The sound popover (equalizer, compressor, private session, quality) and the badge that opens it. */
export const soundStrings = defineStrings({
  de: {
    triggerActive: (parts: string) => `Klang aktiv (${parts})`,
    trigger: "Equalizer & Klang",
    dialog: "Klang & Sleep-Timer",
    title: "Klang & Wiedergabe",
    reset: "Zurücksetzen",
    close: "Klang-Einstellungen schließen",

    equalizer: "Equalizer",
    presets: "EQ-Presets",
    band: (label: string) => `Equalizer ${label}`,
    decibels: (value: string) => `${value} Dezibel`,
    compressor: "Kompressor",
    nightCompressor: "Nachtmodus-Kompressor",
    nightCompressorHint: "Gleicht laute Spitzen und leise Passagen sanft an.",

    privateSession: "Private Sitzung",
    privateSessionHint:
      "Wiedergaben landen nicht im Verlauf, in Statistiken oder Mixen; Freunde sehen nicht, was du hörst. Endet nach 6 Stunden.",
    privateSessionActive: (remaining: string) => `Aktiv · ${remaining}`,
    privateSessionStarted: "Private Sitzung gestartet",
    privateSessionEnded: "Private Sitzung beendet",
    privateSessionFailed: (cause: string) => `Private Sitzung konnte nicht geändert werden: ${cause}`,

    quality: "Audioqualität",
    chooseQuality: "Audioqualität wählen",
    qualityIs: (label: string) => `Audioqualität: ${label}`,
    qualityFailed: (cause: string) => `Audioqualität konnte nicht geändert werden: ${cause}`,

    // The badge beside the track
    badgeEq: (preset: string) => `EQ: ${preset}`,
    badgeSleep: (remaining: string | null) => `Sleep-Timer ${remaining}`,
    badgeSleepAfterTrack: "Sleep-Timer (Titelende)",
    badgeQualityDetail: (detail: string) => `${detail} · Equalizer & Sleep-Timer`,
    badgeDetail: "Equalizer, Kompressor & Sleep-Timer",
  },
  en: {
    triggerActive: (parts) => `Sound on (${parts})`,
    trigger: "Equalizer & sound",
    dialog: "Sound & sleep timer",
    title: "Sound & playback",
    reset: "Reset",
    close: "Close sound settings",

    equalizer: "Equalizer",
    presets: "EQ presets",
    band: (label) => `Equalizer ${label}`,
    decibels: (value) => `${value} decibels`,
    compressor: "Compressor",
    nightCompressor: "Late-night compressor",
    nightCompressorHint: "Gently evens out loud peaks and quiet passages.",

    privateSession: "Private session",
    privateSessionHint:
      "Plays stay out of your history, stats, and mixes, and friends don’t see what you’re listening to. Ends after 6 hours.",
    privateSessionActive: (remaining) => `On · ${remaining}`,
    privateSessionStarted: "Private session started",
    privateSessionEnded: "Private session ended",
    privateSessionFailed: (cause) => `Couldn’t change the private session: ${cause}`,

    quality: "Audio quality",
    chooseQuality: "Choose audio quality",
    qualityIs: (label) => `Audio quality: ${label}`,
    qualityFailed: (cause) => `Couldn’t change the audio quality: ${cause}`,

    badgeEq: (preset) => `EQ: ${preset}`,
    badgeSleep: (remaining) => `Sleep timer ${remaining}`,
    badgeSleepAfterTrack: "Sleep timer (end of track)",
    badgeQualityDetail: (detail) => `${detail} · Equalizer & sleep timer`,
    badgeDetail: "Equalizer, compressor & sleep timer",
  },
});
