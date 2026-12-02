import * as localization from '../localization';
import type { AppLocale } from '../localization';

/** Copy for „Nicht interessiert": hiding tracks/artists from recommendations. */
const catalogs = {
  de: {
    actions: {
      hideTrack: 'Nicht interessiert',
      /** Title of the track sheet step that holds both hide rows. */
      hideStepTitle: 'Nicht interessiert an …',
      hideArtist: (name: string) =>
        name.trim().length > 0 ? `${name} nicht empfehlen` : 'Künstler nicht empfehlen',
      hideArtistGeneric: 'Künstler nicht empfehlen',
      trackHidden: 'Ausgeblendet.',
      artistHidden: (name: string) => `${name} wird nicht mehr empfohlen.`,
      undo: 'Rückgängig',
      undoLabel: (title: string) => `Ausblenden von ${title} rückgängig machen`,
      restored: (title: string) => `${title} wird wieder empfohlen.`,
      hideFailed: 'Ausblenden fehlgeschlagen.',
      undoFailed: 'Rückgängig machen fehlgeschlagen.',
      skipFailed: 'Ausgeblendet, aber der Titel konnte nicht übersprungen werden.',
      refreshFailed: 'Gespeichert, aber Mixe und Empfehlungen konnten nicht aktualisiert werden.',
    },
    manage: {
      title: 'Ausgeblendete Inhalte',
      description: 'Titel und Künstler, die in Mixen, Radio und Empfehlungen nicht mehr auftauchen.',
      summary: (tracks: number, artists: number) => `${tracks} Titel, ${artists} Künstler`,
      summaryLoading: 'Wird geladen …',
      summaryFailed: 'Konnte nicht geladen werden.',
      open: 'Verwalten',
      openLabel: 'Ausgeblendete Inhalte verwalten',
      close: 'Ausgeblendete Inhalte schließen',
      tracksSection: 'Titel',
      artistsSection: 'Künstler',
      loading: 'Ausgeblendete Inhalte werden geladen …',
      loadFailed: 'Ausgeblendete Inhalte konnten nicht geladen werden.',
      emptyTitle: 'Nichts ausgeblendet',
      emptyBody:
        'Tippe bei einem Titel auf „Nicht interessiert“ oder „Künstler nicht empfehlen“, um ihn aus Mixen und Radio zu entfernen.',
      sectionEmptyTracks: 'Keine ausgeblendeten Titel.',
      sectionEmptyArtists: 'Keine ausgeblendeten Künstler.',
      unhide: 'Wieder anzeigen',
      unhideLabel: (title: string) => `${title} wieder anzeigen`,
      unhideFailed: 'Konnte nicht wieder angezeigt werden.',
    },
  },
  en: {
    actions: {
      hideTrack: 'Not interested',
      hideStepTitle: 'Not interested in …',
      hideArtist: (name: string) =>
        name.trim().length > 0 ? `Don't recommend ${name}` : "Don't recommend artist",
      hideArtistGeneric: "Don't recommend artist",
      trackHidden: 'Hidden.',
      artistHidden: (name: string) => `${name} will no longer be recommended.`,
      undo: 'Undo',
      undoLabel: (title: string) => `Undo hiding ${title}`,
      restored: (title: string) => `${title} will be recommended again.`,
      hideFailed: 'Could not hide.',
      undoFailed: 'Could not undo.',
      skipFailed: 'Hidden, but the track could not be skipped.',
      refreshFailed: 'Saved, but mixes and recommendations could not be refreshed.',
    },
    manage: {
      title: 'Hidden content',
      description: 'Tracks and artists that no longer show up in mixes, radio and recommendations.',
      summary: (tracks: number, artists: number) =>
        `${tracks} ${tracks === 1 ? 'track' : 'tracks'}, ${artists} ${artists === 1 ? 'artist' : 'artists'}`,
      summaryLoading: 'Loading …',
      summaryFailed: 'Could not be loaded.',
      open: 'Manage',
      openLabel: 'Manage hidden content',
      close: 'Close hidden content',
      tracksSection: 'Tracks',
      artistsSection: 'Artists',
      loading: 'Loading hidden content …',
      loadFailed: 'Hidden content could not be loaded.',
      emptyTitle: 'Nothing hidden',
      emptyBody:
        'Tap “Not interested” or “Don’t recommend artist” on a track to remove it from mixes and radio.',
      sectionEmptyTracks: 'No hidden tracks.',
      sectionEmptyArtists: 'No hidden artists.',
      unhide: 'Show again',
      unhideLabel: (title: string) => `Show ${title} again`,
      unhideFailed: 'Could not be shown again.',
    },
  },
} satisfies Record<AppLocale, object>;

type HiddenStrings = (typeof catalogs)['de'];

// Same lookup as sendToFriendStrings: resolves the active locale on every
// access and stays importable when a test mocks '../localization'.
function currentLocale(): AppLocale {
  const candidate = (localization as { activeLocale?: unknown }).activeLocale;
  return candidate === 'en' ? 'en' : 'de';
}

export const hiddenStrings: HiddenStrings = new Proxy({} as HiddenStrings, {
  get(_target, property) {
    return Reflect.get(catalogs[currentLocale()], property);
  },
});
