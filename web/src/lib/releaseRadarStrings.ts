import { defineStrings } from "./i18n";

/** Release Radar: title, rule, the reason beside each track, and what can be wrong with its data. */
export const releaseRadarStrings = defineStrings({
  de: {
    title: "Dein Release Radar",
    /** The rule that puts a track into the Release Radar, as one sentence. */
    rule: "Wir prüfen deine Abos im Wechsel mit den meistgehörten Künstler:innen, die du in den letzten 90 Tagen mindestens zweimal gehört hast.",
    /** `…Before` texts are followed by the artist's name. */
    followedBefore: "Du folgst ",
    followed: "Von dir gefolgt",
    playedBefore: (plays: string) => `${plays}× gehört: `,
    played: (plays: string) => `${plays}× gehört`,

    contradictoryReason: (artistId: string, plays: number) =>
      `Widersprüchlicher Release-Radar-Grund für Künstler-ID ${artistId}: "played" mit ${plays} Wiedergaben.`,
    unknownReason: (kind: string, artistId: string) =>
      `Unbekannter Release-Radar-Grund "${kind}" für Künstler-ID ${artistId}.`,
    invalid: (path: string, expected: string) => `Ungültige Release-Radar-Antwort: ${path} muss ${expected} sein.`,
    expected: {
      list: "eine Liste",
      object: "ein Objekt",
      trackId: "eine nichtleere Track-ID",
      kind: '"followed" oder "played"',
      artistId: "eine numerische Künstler-ID als Text",
      text: "Text",
      count: "eine nichtnegative ganze Zahl",
    },
    reasonMissing: (path: string) =>
      `Ungültige Release-Radar-Antwort: ${path}.radar_reason fehlt – der Server nennt nicht, warum dieser Song im Release Radar ist.`,
    trackIdMissing: "Release Radar enthielt einen Song ohne Track-ID.",
    storageFailed: (action: "read" | "parse" | "save", key: string, cause: string) =>
      `Release-Radar-Status konnte in localStorage["${key}"] nicht ${{ read: "gelesen", parse: "geparst", save: "gespeichert" }[action]} werden: ${cause}`,
    storageInvalid: (key: string) =>
      `Ungültiger Release-Radar-Status in localStorage["${key}"]: erwartet wurde eine Liste von Track-IDs.`,
  },
  en: {
    title: "Your Release Radar",
    rule: "We rotate through the artists you follow and your most played artists with at least two plays in the last 90 days.",
    followedBefore: "You follow ",
    followed: "Followed by you",
    playedBefore: (plays) => `Played ${plays}×: `,
    played: (plays) => `Played ${plays}×`,

    contradictoryReason: (artistId, plays) =>
      `Contradictory Release Radar reason for artist ID ${artistId}: "played" with ${plays} plays.`,
    unknownReason: (kind, artistId) => `Unknown Release Radar reason "${kind}" for artist ID ${artistId}.`,
    invalid: (path, expected) => `Invalid Release Radar response: ${path} must be ${expected}.`,
    expected: {
      list: "a list",
      object: "an object",
      trackId: "a non-empty track ID",
      kind: '"followed" or "played"',
      artistId: "a numeric artist ID as text",
      text: "text",
      count: "a non-negative integer",
    },
    reasonMissing: (path) =>
      `Invalid Release Radar response: ${path}.radar_reason is missing – the server doesn’t say why this song is in the Release Radar.`,
    trackIdMissing: "The Release Radar contained a song without a track ID.",
    storageFailed: (action, key, cause) => `Couldn’t ${action} the Release Radar state in localStorage["${key}"]: ${cause}`,
    storageInvalid: (key) =>
      `Invalid Release Radar state in localStorage["${key}"]: a list of track IDs was expected.`,
  },
});
