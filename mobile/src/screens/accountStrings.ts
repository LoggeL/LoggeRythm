import { createRuntimeCatalog, type AppLocale } from '../localization';

/**
 * Copy added by the redesigned radio, profile and sign-in surfaces. It lives
 * in its own runtime catalog (same contract as `strings`: resolved per access,
 * so read it inside render) to keep the shared catalog untouched.
 */
const catalogs = {
  de: {
    auth: {
      showPassword: 'Passwort anzeigen',
      hidePassword: 'Passwort verbergen',
    },
    radio: {
      onAir: 'LÄUFT GERADE',
      onAirStation: (label: string) => `Läuft gerade: ${label}`,
      onAirUnnamed: 'Ein Radio läuft gerade.',
      stationOnAir: (title: string) => `${title} läuft gerade`,
    },
    profile: {
      statsEmptyHint: 'Spiele ein paar Titel – deine Top-Titel und Künstler erscheinen dann hier.',
      statsPeriod: 'Zeitraum der Hörstatistik',
      statsNoEntries: 'Noch keine Einträge in diesem Zeitraum.',
      statRank: (rank: number) => `Platz ${rank}`,
      insightsTitle: 'Hör-Insights',
      insightsSummary: 'Top-Titel, Künstler:innen, Hörzeiten & Verlauf',
      settingsSectionTitle: 'Einstellungen',
      settingsPlaybackTitle: 'Wiedergabe',
      settingsPlaybackSummary: 'Crossfade, DJ-Übergänge & Autoplay',
      settingsDevicesStorageTitle: 'Geräte & Speicher',
      settingsDevicesStorageSummary: 'Geräte, Downloads, WLAN & Stream-Cache',
      settingsAccountAppTitle: 'Konto & App',
      settingsAccountAppSummary: 'Kontodaten, Privatsphäre, Sprache & App-Version',
      settingsAccountAppTvSummary: 'App-Version, Sprache & private Sitzung',
      settingsAccountAppUpdateAvailable: 'Update verfügbar',
      settingsAccountAppUpdateNotice: 'Update-Hinweis',
      openSettings: (title: string) => `${title} öffnen`,
    },
  },
  en: {
    auth: {
      showPassword: 'Show password',
      hidePassword: 'Hide password',
    },
    radio: {
      onAir: 'ON AIR',
      onAirStation: (label: string) => `On air: ${label}`,
      onAirUnnamed: 'A station is on air.',
      stationOnAir: (title: string) => `${title} is on air`,
    },
    profile: {
      statsEmptyHint: 'Play a few tracks and your top tracks and artists will show up here.',
      statsPeriod: 'Listening stats period',
      statsNoEntries: 'Nothing in this period yet.',
      statRank: (rank: number) => `Rank ${rank}`,
      insightsTitle: 'Insights',
      insightsSummary: 'Top tracks, artists, listening times & history',
      settingsSectionTitle: 'Settings',
      settingsPlaybackTitle: 'Playback',
      settingsPlaybackSummary: 'Crossfade, DJ transitions & autoplay',
      settingsDevicesStorageTitle: 'Devices & Storage',
      settingsDevicesStorageSummary: 'Devices, downloads, Wi-Fi & stream cache',
      settingsAccountAppTitle: 'Account & App',
      settingsAccountAppSummary: 'Account details, privacy, language & app version',
      settingsAccountAppTvSummary: 'App version, language & private session',
      settingsAccountAppUpdateAvailable: 'Update available',
      settingsAccountAppUpdateNotice: 'Update notice',
      openSettings: (title: string) => `Open ${title}`,
    },
  },
} satisfies Record<AppLocale, unknown>;

export const accountStrings = createRuntimeCatalog<(typeof catalogs)['de']>(catalogs);
