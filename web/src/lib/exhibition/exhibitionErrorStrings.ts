import { defineStrings } from "../i18n";

/** What can go wrong in a browser while the exhibition is drawn. Pure coding mistakes stay English literals. */
export const exhibitionErrorStrings = defineStrings({
  de: {
    textMissing: (key: string) => `Hörjahr-Text fehlt: ${key}`,
    revision: (found: number | null) =>
      `Hörjahr: Der Server liefert eine ältere Ausstellung (Revision ${found === null ? "fehlt" : found}); ` +
      "bitte später erneut laden.",
    canvas: "Hörjahr: Canvas 2D ist nicht verfügbar.",
    grainCanvas: "Hörjahr: Canvas 2D für die Körnung ist nicht verfügbar.",
    grainPattern: "Hörjahr: Körnungsmuster konnte nicht erzeugt werden.",
    fontFailed: "Eine Schrift für dein Hörjahr konnte nicht geladen werden.",
    fontMetrics: "Hörjahr: Der Browser liefert keine Schriftmetriken (fontBoundingBoxAscent).",
    pngExport: "Hörjahr: PNG-Export fehlgeschlagen (toBlob lieferte nichts).",
    notAnImage: (type: string) => `kein Bild (${type || "ohne Content-Type"})`,
    textDoesNotFit: (exhibit: string, format: string, need: number, available: number) =>
      `Hörjahr: Text von ${exhibit} passt nicht ins Format ${format} (${need}u > ${available}u).`,
    summaryDoesNotFit: (format: string, need: number, available: number) =>
      `Hörjahr: Finissage passt nicht ins Format ${format} (${need}u > ${available}u).`,
    summaryTiles: (count: number) => `Hörjahr: Finissage mit ${count} Kacheln (1–6 erwartet).`,
    summarySmallPrint: (lines: number) => `Hörjahr: Finissage mit ${lines} Zeilen Kleingedrucktem.`,
    negativeListening: (seconds: number) => `Hörjahr-Format: negative Hörzeit (${seconds}).`,
    invalidBpm: (bpm: number) => `Hörjahr-Takt: ungültige BPM ${bpm}.`,
    invalidRate: (rate: number) => `Hörjahr: ungültige Abspielrate ${rate}.`,
    noSalonPlace: (rank: number) => `Hörjahr-Geometrie: kein Salon-Platz für Rang ${rank}.`,
    noLongerShown: (exhibit: string) => `Hörjahr: ${exhibit} wird nicht mehr ausgestellt und hat keine Bildnummer.`,
    notInTour: (exhibit: string) => `Hörjahr: Exponat ${exhibit} ist nicht im Rundgang (nicht verfügbar).`,
    noCountdownStep: (step: number) => `Hörjahr: Die Fünf hat keinen Countdown-Schritt ${step}.`,
    rankNotInCountdown: (rank: number) => `Hörjahr: Die Fünf zeigt #${rank} nicht im Countdown.`,
    guessWithoutTrack: "Hörjahr: falscher Tipp ohne getippten Titel.",
  },
  en: {
    textMissing: (key) => `Year in Sound text is missing: ${key}`,
    revision: (found) =>
      `Year in Sound: the server sent an older exhibition (revision ${found === null ? "missing" : found}); please reload later.`,
    canvas: "Year in Sound: canvas 2D isn’t available.",
    grainCanvas: "Year in Sound: canvas 2D for the grain isn’t available.",
    grainPattern: "Year in Sound: couldn’t create the grain pattern.",
    fontFailed: "Couldn’t load a font for your Year in Sound.",
    fontMetrics: "Year in Sound: the browser provides no font metrics (fontBoundingBoxAscent).",
    pngExport: "Year in Sound: PNG export failed (toBlob returned nothing).",
    notAnImage: (type) => `not an image (${type || "no Content-Type"})`,
    textDoesNotFit: (exhibit, format, need, available) =>
      `Year in Sound: the text of ${exhibit} doesn’t fit the ${format} format (${need}u > ${available}u).`,
    summaryDoesNotFit: (format, need, available) =>
      `Year in Sound: the summary doesn’t fit the ${format} format (${need}u > ${available}u).`,
    summaryTiles: (count) => `Year in Sound: summary with ${count} tiles (1–6 expected).`,
    summarySmallPrint: (lines) => `Year in Sound: summary with ${lines} lines of small print.`,
    negativeListening: (seconds) => `Year in Sound: negative listening time (${seconds}).`,
    invalidBpm: (bpm) => `Year in Sound: invalid BPM ${bpm}.`,
    invalidRate: (rate) => `Year in Sound: invalid playback rate ${rate}.`,
    noSalonPlace: (rank) => `Year in Sound: no salon place for rank ${rank}.`,
    noLongerShown: (exhibit) => `Year in Sound: ${exhibit} is no longer shown and has no picture number.`,
    notInTour: (exhibit) => `Year in Sound: ${exhibit} is not part of the tour (not available).`,
    noCountdownStep: (step) => `Year in Sound: The Five has no countdown step ${step}.`,
    rankNotInCountdown: (rank) => `Year in Sound: The Five doesn’t show #${rank} in the countdown.`,
    guessWithoutTrack: "Year in Sound: wrong guess without a guessed track.",
  },
});
