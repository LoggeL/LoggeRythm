import { defineStrings } from "../i18n";

/** Findings and recommendations from the analysis of a karaoke recording. Keys: MicHealthStatus. */
export const recordingStrings = defineStrings({
  de: {
    summary: {
      gut: "Sauberer Mikrofon-Pegel mit gutem Rauschabstand.",
      leise: "Eingangssignal ist sehr leise.",
      verrauscht: "Starke Hintergrundgeräusche oder Lautsprecher-Übersprechen erkannt.",
      uebersteuert: "Mikrofon übersteuert (Clipping erkannt).",
    },
    advice: {
      leise: "Erhöhe den Mikrofon-Pegel im Betriebssystem oder gehe näher ans Mikrofon.",
      verrauscht: "Nutze Kopfhörer und aktiviere den Kopfhörer-Modus in der Kalibrierung für deutlich sauberere Tonhöhen.",
      uebersteuert: "Senke den Mikrofon-Eingangspegel im System oder singe etwas weiter vom Mikrofon entfernt.",
    },
    gateCliffs: (count: number) =>
      `${count} plötzliche Stummschaltungen (Audio-Gate / AEC) erkannt: Aktiviere den Kopfhörer-Modus und stelle unter macOS in der Menüleiste das Mikrofon auf „Standard“ statt „Stimmisolation“.`,
    pitchJumps: (count: number) =>
      `Es gab ${count} größere Tonhöhensprünge (>7 Halbtöne) – mit Kopfhörern & aktiviertem Kopfhörer-Modus stabilisiert sich die Erkennung spürbar.`,
    latency: (estimated: string, current: string) =>
      `Geschätzter Latenz-Offset liegt bei ${estimated} ms (aktuell ${current} ms) – direkt per Klick übernehmbar.`,
    tooHigh: (semitones: string) => `Deine Stimme lag im Schnitt ${semitones} Halbtöne über der Referenz.`,
    tooLow: (semitones: string) => `Deine Stimme lag im Schnitt ${semitones} Halbtöne unter der Referenz.`,
  },
  en: {
    summary: {
      gut: "Clean microphone level with little noise.",
      leise: "The input signal is very quiet.",
      verrauscht: "Loud background noise or sound from the speakers detected.",
      uebersteuert: "The microphone is overloaded (clipping detected).",
    },
    advice: {
      leise: "Raise the microphone level in your system settings or move closer to the microphone.",
      verrauscht: "Use headphones and turn on headphone mode in the settings for much cleaner pitch detection.",
      uebersteuert: "Lower the microphone input level in your system settings or sing a little farther from the microphone.",
    },
    gateCliffs: (count) =>
      `Detected ${count} sudden ${count === 1 ? "dropout" : "dropouts"} (audio gate / AEC): turn on headphone mode and, on macOS, set the microphone in the menu bar to “Standard” instead of “Voice Isolation”.`,
    pitchJumps: (count) =>
      `Detected ${count} large pitch ${count === 1 ? "jump" : "jumps"} (>7 semitones) – headphones with headphone mode turned on make detection noticeably steadier.`,
    latency: (estimated, current) =>
      `The estimated latency offset is ${estimated} ms (currently ${current} ms) – you can apply it with one click.`,
    tooHigh: (semitones) => `On average, your voice was ${semitones} semitones above the reference.`,
    tooLow: (semitones) => `On average, your voice was ${semitones} semitones below the reference.`,
  },
});
