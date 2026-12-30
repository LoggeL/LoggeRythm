import { defineStrings } from "@/lib/i18n";

/** Practicing a section of a song and the feedback per line. */
export const practiceStrings = defineStrings({
  de: {
    title: "Abschnitt üben",
    description:
      "Wähle die erste und letzte Zeile. Nach dem Einzählen wiederholt sich der Abschnitt. Deine Aufnahme und dein Songergebnis bleiben erhalten.",
    lineCount: (count: number) => (count === 1 ? "1 Zeile" : `${count} Zeilen`),
    range: (start: string, end: string) => `${start} bis ${end}`,
    start: "Übung starten",
    rangeLegend: "Übungsbereich",
    first: "Anfang",
    last: "Ende",
    demonstrate: "Erst mit Original anhören",
    markSolo: "Solo",
    markFirst: "Start",
    markLast: "Ende",

    notScored: "Ohne Wertung",
    percent: (value: number) => `${value} %`,
    changeLines: "Andere Zeilen auswählen",
    listening: "Zuhören",
    round: (number: number) => `Runde ${number}`,
    paused: " · Pause",
    best: "Bestwert",
    exit: "Übung beenden",
    listenFirst: "Erst zuhören",
    yourTurn: "Dein Einsatz",

    feedback: {
      label: "Treffergenauigkeit nach Songzeile",
      toPractice: "Zum Üben",
      bestLine: "Beste Zeile",
      practice: "Üben",
      practiceLine: (time: string, text: string) => `Zeile bei ${time} üben: ${text}`,
    },
  },
  en: {
    title: "Practice a section",
    description:
      "Choose the first and last line. After the count-in, the section repeats. Your recording and your score for the song are kept.",
    lineCount: (count) => `${count} ${count === 1 ? "line" : "lines"}`,
    range: (start, end) => `${start} to ${end}`,
    start: "Start practice",
    rangeLegend: "Practice section",
    first: "First line",
    last: "Last line",
    demonstrate: "Listen to the original first",
    markSolo: "Solo",
    markFirst: "Start",
    markLast: "End",

    notScored: "Not scored",
    percent: (value) => `${value}%`,
    changeLines: "Choose other lines",
    listening: "Listening",
    round: (number) => `Round ${number}`,
    paused: " · Paused",
    best: "Best",
    exit: "End practice",
    listenFirst: "Listen first",
    yourTurn: "Your turn",

    feedback: {
      label: "Accuracy by line",
      toPractice: "To practice",
      bestLine: "Best line",
      practice: "Practice",
      practiceLine: (time, text) => `Practice the line at ${time}: ${text}`,
    },
  },
});
