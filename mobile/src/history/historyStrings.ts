import { createRuntimeCatalog, type AppLocale } from '../localization';

export type HistoryClearRange = 'hour' | 'today' | 'week';

/** Copy for the full listening history ("Hörverlauf") and its Insights entry. */
export interface HistoryStrings {
  title: string;
  /** Insights entry row. */
  entryTitle: string;
  entrySummary: string;
  /** Queue context label when playback starts from the history. */
  queueContext: string;
  searchLabel: string;
  searchPlaceholder: string;
  /** Header menu "Verlauf löschen…". */
  clearMenu: string;
  clearMenuClose: string;
  clearOptions: Record<HistoryClearRange, string>;
  clearConfirmTitle: (range: string) => string;
  clearConfirmBody: string;
  clearConfirm: string;
  cancel: string;
  cleared: (count: number) => string;
  clearFailed: string;
  /** Row of the ⋯ sheet; the sheet already names the track. */
  removeEntry: string;
  removeSucceeded: (title: string) => string;
  removeFailed: (title: string) => string;
  playFailed: string;
  dismissNotice: string;
  today: string;
  yesterday: string;
  loading: string;
  loadingMore: string;
  loadFailed: string;
  loadMoreFailed: string;
  emptyTitle: string;
  emptyBody: string;
  noMatchesTitle: string;
  noMatchesBody: (query: string) => string;
}

const catalogs: Record<AppLocale, HistoryStrings> = {
  de: {
    title: 'Hörverlauf',
    entryTitle: 'Hörverlauf',
    entrySummary: 'Alles, was du gehört hast',
    queueContext: 'Hörverlauf',
    searchLabel: 'Hörverlauf durchsuchen',
    searchPlaceholder: 'Titel, Künstler:in oder Album',
    clearMenu: 'Verlauf löschen …',
    clearMenuClose: 'Menü schließen',
    clearOptions: {
      hour: 'Letzte Stunde',
      today: 'Heute',
      week: 'Letzte 7 Tage',
    },
    clearConfirmTitle: (range) => `Verlauf löschen: ${range}?`,
    clearConfirmBody:
      'Die Einträge werden endgültig entfernt. Statistiken, Wrapped und deine Mixe passen sich daran an.',
    clearConfirm: 'Löschen',
    cancel: 'Abbrechen',
    cleared: (count) =>
      count === 0
        ? 'In diesem Zeitraum war nichts im Verlauf.'
        : count === 1
          ? '1 Eintrag gelöscht.'
          : `${count} Einträge gelöscht.`,
    clearFailed: 'Der Verlauf konnte nicht gelöscht werden. Versuche es erneut.',
    removeEntry: 'Aus dem Verlauf entfernen',
    removeSucceeded: (title) => `„${title}“ aus dem Verlauf entfernt.`,
    removeFailed: (title) => `„${title}“ konnte nicht aus dem Verlauf entfernt werden.`,
    playFailed: 'Wiedergabe fehlgeschlagen',
    dismissNotice: 'Hinweis schließen',
    today: 'Heute',
    yesterday: 'Gestern',
    loading: 'Hörverlauf wird geladen …',
    loadingMore: 'Ältere Einträge werden geladen …',
    loadFailed: 'Der Hörverlauf konnte nicht geladen werden.',
    loadMoreFailed: 'Ältere Einträge konnten nicht geladen werden.',
    emptyTitle: 'Noch nichts gehört',
    emptyBody: 'Sobald du Musik hörst, erscheint sie hier – Tag für Tag.',
    noMatchesTitle: 'Keine Treffer',
    noMatchesBody: (query) => `Nichts in deinem Verlauf passt zu „${query}“.`,
  },
  en: {
    title: 'Listening history',
    entryTitle: 'Listening history',
    entrySummary: 'Everything you have listened to',
    queueContext: 'Listening history',
    searchLabel: 'Search listening history',
    searchPlaceholder: 'Title, artist or album',
    clearMenu: 'Clear history …',
    clearMenuClose: 'Close menu',
    clearOptions: {
      hour: 'Last hour',
      today: 'Today',
      week: 'Last 7 days',
    },
    clearConfirmTitle: (range) => `Clear history: ${range}?`,
    clearConfirmBody:
      'These entries are removed for good. Your stats, Wrapped and mixes will adjust.',
    clearConfirm: 'Clear',
    cancel: 'Cancel',
    cleared: (count) =>
      count === 0
        ? 'Nothing was in your history for that period.'
        : count === 1
          ? '1 entry removed.'
          : `${count} entries removed.`,
    clearFailed: 'Could not clear your history. Try again.',
    removeEntry: 'Remove from history',
    removeSucceeded: (title) => `Removed “${title}” from your history.`,
    removeFailed: (title) => `Could not remove “${title}” from your history.`,
    playFailed: 'Playback failed',
    dismissNotice: 'Dismiss notice',
    today: 'Today',
    yesterday: 'Yesterday',
    loading: 'Loading listening history …',
    loadingMore: 'Loading older entries …',
    loadFailed: 'Could not load your listening history.',
    loadMoreFailed: 'Could not load older entries.',
    emptyTitle: 'Nothing played yet',
    emptyBody: 'Once you listen to music, it shows up here, day by day.',
    noMatchesTitle: 'No matches',
    noMatchesBody: (query) => `Nothing in your history matches “${query}”.`,
  },
};

/** Exposed for tests that need a specific locale independent of the active one. */
export const historyCatalogs: Readonly<Record<AppLocale, HistoryStrings>> = catalogs;

export const historyStrings: HistoryStrings = createRuntimeCatalog(catalogs);
