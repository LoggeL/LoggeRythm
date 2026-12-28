import { createRuntimeCatalog, type AppLocale } from './index';

/** Words of the TV "Plakat" player, same wording as the web fullscreen player. */
export interface PosterStrings {
  tabs: { playing: string; lyrics: string; queue: string; similar: string };
  tabList: string;
  upNext: string;
  nextUp: (title: string, artist: string) => string;
  lightsOff: string;
  lightsOn: string;
  lyricsLoading: string;
  instrumental: string;
  noLyrics: string;
  unsynced: string;
  aiHeard: string;
  lyricsFailed: string;
  updateFailed: string;
  offline: string;
  wordsFailed: string;
  retry: string;
  countIn: (beat: number) => string;
  nightPreferenceFailed: string;
}

const catalogs: Readonly<Record<AppLocale, PosterStrings>> = {
  de: {
    tabs: { playing: 'Plakat', lyrics: 'Text', queue: 'Folgt', similar: 'Ähnlich' },
    tabList: 'Ansicht des Players',
    upNext: 'Danach',
    nextUp: (title, artist) => `Danach: ${title} von ${artist}`,
    lightsOff: 'Licht aus',
    lightsOn: 'Licht an',
    lyricsLoading: 'Songtext wird geladen…',
    instrumental: 'Instrumental',
    noLyrics: 'Kein Songtext zu diesem Titel',
    unsynced: 'Songtext ohne Zeitmarken, ganz zu lesen unter „Text“',
    aiHeard: 'Text von der KI mitgehört',
    lyricsFailed: 'Songtext konnte nicht geladen werden',
    updateFailed: 'Aktualisierung fehlgeschlagen, bisheriger Text bleibt',
    offline: 'Offline, Songtext wird später geladen',
    wordsFailed: 'Wortzeiten fehlgeschlagen, Grund unter „Text“',
    retry: 'Erneut versuchen',
    countIn: (beat) => `Einsatz in ${beat}`,
    nightPreferenceFailed: 'Licht-Einstellung fehlgeschlagen',
  },
  en: {
    tabs: { playing: 'Poster', lyrics: 'Lyrics', queue: 'Up next', similar: 'Similar' },
    tabList: 'Player view',
    upNext: 'Next',
    nextUp: (title, artist) => `Next: ${title} by ${artist}`,
    lightsOff: 'Lights off',
    lightsOn: 'Lights on',
    lyricsLoading: 'Loading lyrics…',
    instrumental: 'Instrumental',
    noLyrics: 'No lyrics for this track',
    unsynced: 'Lyrics without timing, read them under “Lyrics”',
    aiHeard: 'Lyrics heard by the AI',
    lyricsFailed: 'Could not load lyrics',
    updateFailed: 'Update failed, showing the previous lyrics',
    offline: 'Offline, lyrics will load when you reconnect',
    wordsFailed: 'Word timing failed, see “Lyrics” for the reason',
    retry: 'Try again',
    countIn: (beat) => `Entry in ${beat}`,
    nightPreferenceFailed: 'Light setting failed',
  },
};

export const posterStrings: PosterStrings = createRuntimeCatalog(catalogs);
