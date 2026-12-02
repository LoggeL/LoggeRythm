import { createRuntimeCatalog, type AppLocale } from './index';

/** Copy for „Mix beschreiben": a playable mix from a free-text description. */
export interface PromptMixStrings {
  /** Screen title, entry card title and Home rail link. */
  title: string;
  /** Entry card subtitle on Search's browse mode. */
  entryHint: string;
  /** Spoken label of the entry card / Home link. */
  entryAccessibility: string;
  inputLabel: string;
  inputPlaceholder: string;
  /** "42/200" */
  counter: (length: number, max: number) => string;
  counterAccessibility: (length: number, max: number) => string;
  examplesLabel: string;
  examples: readonly string[];
  exampleAccessibility: (example: string) => string;
  create: string;
  creating: string;
  /** Hint under the input while the prompt is too short. */
  tooShort: (min: number) => string;
  loadingLabel: string;
  /** "27 von 35 gefunden" */
  matched: (matched: number, requested: number) => string;
  notFoundToggle: (count: number) => string;
  notFoundHide: string;
  notFoundEntry: (artist: string, title: string) => string;
  play: string;
  shuffle: string;
  reroll: string;
  rerolling: string;
  saveAsPlaylist: string;
  /** Playlist description of a saved mix. */
  playlistDescription: (prompt: string) => string;
  formTitle: string;
  formSubmit: string;
  formBusy: string;
  /** Result announced after a save, including how many repeats the server skipped. */
  saved: (added: number, playlistName: string, skipped: number) => string;
  saveFailed: string;
  retry: string;
  /** Inline error headings by server status. */
  errorTitle: string;
  notConfiguredTitle: string;
  tooFewTitle: string;
  tooFewHint: string;
  rateLimitedTitle: string;
  rateLimitedRetryIn: (minutes: number) => string;
  offline: string;
  invalidPrompt: (min: number, max: number) => string;
}

const catalogs: Record<AppLocale, PromptMixStrings> = {
  de: {
    title: 'Mix beschreiben',
    entryHint: 'Stimmung oder Szene eingeben – die KI stellt den Mix zusammen.',
    entryAccessibility: 'Mix beschreiben: Playlist aus einer Beschreibung erstellen',
    inputLabel: 'Beschreibung des Mixes',
    inputPlaceholder: 'z. B. Regenabend mit Indie-Folk',
    counter: (length, max) => `${length}/${max}`,
    counterAccessibility: (length, max) => `${length} von ${max} Zeichen`,
    examplesLabel: 'Beispiele',
    examples: [
      'Regenabend mit Indie-Folk',
      '90er Eurodance fürs Putzen',
      'Sonntagmorgen mit Kaffee und Jazz',
      'Deutschrap für die Autobahn',
    ],
    exampleAccessibility: (example) => `Beispiel übernehmen: ${example}`,
    create: 'Mix erstellen',
    creating: 'Mix wird erstellt …',
    tooShort: (min) => `Mindestens ${min} Zeichen eingeben.`,
    loadingLabel: 'Mix wird zusammengestellt …',
    matched: (matched, requested) => `${matched} von ${requested} gefunden`,
    notFoundToggle: (count) => (count === 1 ? '1 Titel nicht gefunden' : `${count} Titel nicht gefunden`),
    notFoundHide: 'Nicht gefunden ausblenden',
    notFoundEntry: (artist, title) => `${artist} – ${title}`,
    play: 'Abspielen',
    shuffle: 'Zufallswiedergabe',
    reroll: 'Neu würfeln',
    rerolling: 'Wird neu gewürfelt …',
    saveAsPlaylist: 'Als Playlist speichern',
    playlistDescription: (prompt) => `KI-Mix: ${prompt}`,
    formTitle: 'Mix als Playlist',
    formSubmit: 'Playlist speichern',
    formBusy: 'Wird gespeichert …',
    saved: (added, name, skipped) => {
      const base = added === 1 ? `1 Titel in „${name}“ gespeichert.` : `${added} Titel in „${name}“ gespeichert.`;
      if (skipped === 0) return base;
      return skipped === 1
        ? `${base} 1 Titel war doppelt und wurde übersprungen.`
        : `${base} ${skipped} Titel waren doppelt und wurden übersprungen.`;
    },
    saveFailed: 'Die Playlist konnte nicht gespeichert werden.',
    retry: 'Erneut versuchen',
    errorTitle: 'Mix konnte nicht erstellt werden',
    notConfiguredTitle: 'KI-Mix nicht verfügbar',
    tooFewTitle: 'Zu wenige Titel gefunden',
    tooFewHint: 'Beschreibe den Mix etwas allgemeiner oder würfle neu.',
    rateLimitedTitle: 'Stundenlimit erreicht',
    rateLimitedRetryIn: (minutes) =>
      minutes === 1 ? 'Wieder möglich in 1 Minute.' : `Wieder möglich in ${minutes} Minuten.`,
    offline: 'Keine Verbindung zum Server. Prüfe deine Internetverbindung.',
    invalidPrompt: (min, max) => `Die Beschreibung muss ${min} bis ${max} Zeichen lang sein.`,
  },
  en: {
    title: 'Describe a mix',
    entryHint: 'Type a mood or scene – AI puts the mix together.',
    entryAccessibility: 'Describe a mix: create a playlist from a description',
    inputLabel: 'Mix description',
    inputPlaceholder: 'e.g. rainy evening with indie folk',
    counter: (length, max) => `${length}/${max}`,
    counterAccessibility: (length, max) => `${length} of ${max} characters`,
    examplesLabel: 'Examples',
    examples: [
      'Rainy evening with indie folk',
      '90s Eurodance for cleaning',
      'Sunday morning coffee and jazz',
      'German rap for the Autobahn',
    ],
    exampleAccessibility: (example) => `Use example: ${example}`,
    create: 'Create mix',
    creating: 'Creating mix…',
    tooShort: (min) => `Enter at least ${min} characters.`,
    loadingLabel: 'Putting the mix together…',
    matched: (matched, requested) => `${matched} of ${requested} found`,
    notFoundToggle: (count) => (count === 1 ? '1 track not found' : `${count} tracks not found`),
    notFoundHide: 'Hide not found',
    notFoundEntry: (artist, title) => `${artist} – ${title}`,
    play: 'Play',
    shuffle: 'Shuffle',
    reroll: 'Reroll',
    rerolling: 'Rerolling…',
    saveAsPlaylist: 'Save as playlist',
    playlistDescription: (prompt) => `AI mix: ${prompt}`,
    formTitle: 'Mix as playlist',
    formSubmit: 'Save playlist',
    formBusy: 'Saving…',
    saved: (added, name, skipped) => {
      const base = added === 1 ? `Saved 1 track to “${name}”.` : `Saved ${added} tracks to “${name}”.`;
      if (skipped === 0) return base;
      return skipped === 1
        ? `${base} 1 repeated track was skipped.`
        : `${base} ${skipped} repeated tracks were skipped.`;
    },
    saveFailed: 'The playlist could not be saved.',
    retry: 'Try again',
    errorTitle: 'The mix could not be created',
    notConfiguredTitle: 'AI mix unavailable',
    tooFewTitle: 'Too few tracks found',
    tooFewHint: 'Describe the mix a little more broadly or reroll.',
    rateLimitedTitle: 'Hourly limit reached',
    rateLimitedRetryIn: (minutes) =>
      minutes === 1 ? 'Available again in 1 minute.' : `Available again in ${minutes} minutes.`,
    offline: 'No connection to the server. Check your internet connection.',
    invalidPrompt: (min, max) => `The description must be ${min} to ${max} characters long.`,
  },
};

export const promptMixStrings = createRuntimeCatalog(catalogs);
