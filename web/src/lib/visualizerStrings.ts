import { defineStrings } from "./i18n";
import type { SceneKey } from "./visualizerScenes";

/** The visualizer's scenes, why one was chosen, and what stops it. */
export const visualizerStrings = defineStrings({
  de: {
    scenes: {
      laser: "Laser-Tunnel",
      monolith: "Bass-Monolith",
      sparks: "Funkenflug",
      bubbles: "Gummiblasen",
      smoke: "Rauch & Rille",
      aurora: "Polarlicht",
      steps: "Step-Sequencer",
      aura: "Aura",
    } as Readonly<Record<SceneKey, string>>,

    genreUnconfirmed: (genre: string) => `Deezer-Genre „${genre}“. Zuhören prüft noch.`,
    genreLoading: "Genre wird geladen.",
    genreWithoutScene: (genres: string) => `Für „${genres}“ gibt es keine eigene Szene. Zuhören entscheidet.`,
    noGenre: "Kein Genre bei Deezer. Zuhören entscheidet.",
    genreFailed: (cause: string) => `Genre nicht geladen (${cause}). Zuhören entscheidet.`,
    heard: (percent: number, scene: string) => `Gehört: ${percent} % ${scene}.`,
    genreConfirmed: (genre: string, percent: number) => `Deezer-Genre „${genre}“, vom Zuhören bestätigt (${percent} %).`,
    genreOverruled: (genre: string, scene: string, percent: number) =>
      `Deezer sagt „${genre}“, klingt aber nach ${scene} (${percent} %).`,
    genreSettled: (genre: string) => `Deezer-Genre „${genre}“.`,

    savedNotObject: "Die gespeicherte Visualisierung muss ein Objekt sein.",
    savedBadSwitch: (value: string) => `Die gespeicherte Visualisierung enthält einen ungültigen Ein/Aus-Schalter: ${value}.`,
    savedUnknownScene: (value: string) => `Die gespeicherte Visualisierung enthält eine unbekannte Szene: ${value}.`,
    savedUnknownFields: (fields: string) => `Die gespeicherte Visualisierung enthält unbekannte Felder: ${fields}.`,

    needsWebgl: "Der Vollbild-Visualizer braucht WebGL2, aber der Browser stellt keinen WebGL2-Kontext bereit.",
    needsCanvas: "Der Visualizer braucht einen Canvas-2D-Kontext, aber der Browser stellt keinen bereit.",
    noSceneChangeCanvas: "Der Visualizer konnte keinen Canvas für den Szenenwechsel anlegen.",
  },
  en: {
    scenes: {
      laser: "Laser tunnel",
      monolith: "Bass monolith",
      sparks: "Flying sparks",
      bubbles: "Gum bubbles",
      smoke: "Smoke & groove",
      aurora: "Northern lights",
      steps: "Step sequencer",
      aura: "Aura",
    },

    genreUnconfirmed: (genre) => `Deezer genre “${genre}”. Still listening to check.`,
    genreLoading: "Loading the genre.",
    genreWithoutScene: (genres) => `“${genres}” has no scene of its own. Listening decides.`,
    noGenre: "No genre on Deezer. Listening decides.",
    genreFailed: (cause) => `Couldn’t load the genre (${cause}). Listening decides.`,
    heard: (percent, scene) => `Heard: ${percent}% ${scene}.`,
    genreConfirmed: (genre, percent) => `Deezer genre “${genre}”, confirmed by listening (${percent}%).`,
    genreOverruled: (genre, scene, percent) => `Deezer says “${genre}”, but it sounds like ${scene} (${percent}%).`,
    genreSettled: (genre) => `Deezer genre “${genre}”.`,

    savedNotObject: "The saved visualizer setting must be an object.",
    savedBadSwitch: (value) => `The saved visualizer setting has an invalid on/off switch: ${value}.`,
    savedUnknownScene: (value) => `The saved visualizer setting has an unknown scene: ${value}.`,
    savedUnknownFields: (fields) => `The saved visualizer setting has unknown fields: ${fields}.`,

    needsWebgl: "The fullscreen visualizer needs WebGL2, but the browser provides no WebGL2 context.",
    needsCanvas: "The visualizer needs a canvas 2D context, but the browser provides none.",
    noSceneChangeCanvas: "The visualizer couldn’t create a canvas for the scene change.",
  },
});
