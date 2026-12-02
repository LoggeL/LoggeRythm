import { createRuntimeCatalog, type AppLocale } from './index';

/**
 * Copy around the Tagesmix („Dein Freitagabend“). The mix title and subtitle come from the server
 * in German, like the other personal mixes.
 */
export interface DaypartMixStrings {
  /** Source name inside the „Für dich“ rail, shown on its own failure notice. */
  source: string;
  loading: string;
  /** Mix page when there is too little history at this time of day. */
  unavailableTitle: string;
  unavailableMessage: string;
}

const catalogs: Record<AppLocale, DaypartMixStrings> = {
  de: {
    source: 'Dein Tagesmix',
    loading: 'Dein Tagesmix wird geladen …',
    unavailableTitle: 'Noch zu wenig Hörverlauf für diese Tageszeit',
    unavailableMessage:
      'Hör zu dieser Tageszeit ein paar Songs – dann stellen wir dir hier deinen Tagesmix zusammen.',
  },
  en: {
    source: 'Your daypart mix',
    loading: 'Loading your daypart mix…',
    unavailableTitle: 'Not enough listening history for this time of day yet',
    unavailableMessage:
      'Play a few songs at this time of day and your daypart mix will show up here.',
  },
};

export const daypartMixStrings = createRuntimeCatalog(catalogs);
