import * as localization from './index';
import type { AppLocale } from './index';
import type {
  AudioQualityTier,
  StatsInsightsRange,
} from '../api/types';
import type {
  EqualizerPresetName,
  LoudnessPresetName,
  SoundRouteKind,
} from '../../modules/loggerythm-player/src';

export interface Wave2Strings {
  audioEffects: {
    openButton: string;
    closeButton: string;
    title: string;
    eqTitle: string;
    eqEnabled: string;
    eqUnsupported: string;
    presetsLabel: string;
    presets: Record<EqualizerPresetName, string>;
    bassBoostTitle: string;
    bassBoostEnabled: string;
    bassBoostStrength: (percent: number) => string;
    loudnessTitle: string;
    loudnessEnabled: string;
    loudnessPresets: Record<LoudnessPresetName, string>;
    qualityTitle: string;
    qualitySubtitle: string;
    qualityOptions: Record<AudioQualityTier, { label: string; hint: string }>;
    qualityBadges: Record<AudioQualityTier, string>;
    loadFailed: string;
    updateFailed: string;
    nativeUnavailable: string;
    sameForAllDevices: string;
    routeAppliesTo: (device: string) => string;
    routeSharedAppliesTo: (device: string) => string;
    routeKinds: Record<SoundRouteKind, string>;
    routeFailed: string;
  };
  audioOutput: {
    title: string;
    openSwitcher: string;
    activeOutput: (name: string) => string;
    noDevices: string;
    switcherFailed: string;
    loadFailed: string;
  };
  waveform: {
    seekLabel: string;
    bpmBadge: (bpm: number) => string;
    lufsBadge: (lufs: number) => string;
    metaUnavailable: string;
    metaFailed: string;
  };
  lyrics: {
    instrumentalTitle: string;
    instrumentalBody: string;
    unsyncedHint: string;
    karaokeBadge: string;
    wordLines: (aligned: number, total: number) => string;
    lineByLine: string;
    wordsPending: string;
    wordsFailed: (reason: string) => string;
  };
  visualizer: {
    openButton: string;
    closeButton: string;
    title: string;
    permissionTitle: string;
    permissionBody: string;
    permissionButton: string;
    permissionDenied: string;
    sessionUnavailable: string;
    genericError: string;
    activeLabel: string;
  };
  party2: {
    savePlaylistButton: string;
    savePlaylistTitle: string;
    savePlaylistClose: string;
    savePlaylistNameLabel: string;
    savePlaylistCollaborative: string;
    savePlaylistConfirm: string;
    savingPlaylist: string;
    savedPlaylist: (name: string) => string;
    savePlaylistFailed: (detail: string) => string;
    transferHost: (name: string) => string;
    transferHostTitle: string;
    transferHostBody: (name: string) => string;
    transferHostConfirm: string;
    transferHostFailed: (detail: string) => string;
    autoDjLabel: string;
    autoDjLoading: string;
    autoDjHint: string;
    fillAutoDj: string;
    /** Short trailing action on the Auto-DJ row; `fillAutoDj` is its accessibility label. */
    fillAutoDjNow: string;
    fillingAutoDj: string;
    fillAutoDjFailed: (detail: string) => string;
    voteSkip: string;
    voteSkipProgress: (votes: number, needed: number) => string;
    voteSkipVoted: (votes: number, needed: number) => string;
    voteSkipTriggered: string;
    voteSkipFailed: (detail: string) => string;
    reactionsLabel: string;
    reactFailed: (detail: string) => string;
    kioskButton: string;
    kioskClose: string;
    kioskTitle: string;
    kioskCodeLabel: string;
    kioskJoinHint: string;
    kioskAddedBy: (name: string) => string;
    kioskUpNext: string;
    kioskEmptyUpNext: string;
    kioskHint: string;
    menuOpen: string;
    menuTitle: string;
    menuClose: string;
    renameAction: string;
    noticesMore: (count: number) => string;
    noticesMoreLabel: (count: number) => string;
    noticesLess: string;
  };
  insights: {
    title: string;
    ranges: Record<StatsInsightsRange, string>;
    listeningTime: string;
    formatDuration: (hours: number, minutes: number) => string;
    plays: string;
    uniqueTracks: string;
    uniqueArtists: string;
    currentStreak: string;
    longestStreak: string;
    streakDays: (days: number) => string;
    newArtists: string;
    topTracks: string;
    topArtists: string;
    topAlbums: string;
    hourlyTitle: string;
    weekdayTitle: string;
    weekdays: readonly [string, string, string, string, string, string, string];
    recentPlays: string;
    shareMessage: (rangeLabel: string, duration: string, plays: number, topArtist: string) => string;
    shareFailed: string;
    emptyTitle: string;
    emptyBody: string;
    loadFailed: string;
  };
  friends: {
    title: string;
    empty: string;
    shareActivityLabel: string;
    shareActivityHint: string;
    liveBadge: string;
    playingNow: string;
    recentTrack: string;
    joinJam: string;
    streamError: string;
  };
  blend: {
    createButton: string;
    creating: string;
    matchBadge: (percent: number) => string;
    sharedArtists: (artists: string) => string;
    sharedTracks: (count: number) => string;
    openPlaylist: string;
    failed: string;
    /** Full-screen creation overlay (components/blend/BlendCreationOverlay). */
    overlayLabel: string;
    mixingCaption: string;
    mixingPair: (me: string, partner: string) => string;
    revealTitle: string;
    matchLabel: string;
    matchValue: (percent: number) => string;
    sharedArtistsTitle: string;
    revealAnnouncement: (partner: string, percent: number) => string;
    openBlend: string;
    close: string;
    retry: string;
    /** How the signed-in listener is named next to the partner ("Du × Jule"). */
    you: string;
  };
  collab: {
    liveBadge: string;
    updatedNotice: string;
    revokedNotice: string;
    deletedNotice: string;
    streamError: string;
  };
  homeMixes: {
    /** Source names inside the single "Für dich" rail, shown on a source's own failure notice. */
    personalSource: string;
    mixesSource: string;
  };
  playlistTools: {
    startRadio: string;
    startingRadio: string;
    radioStarted: (name: string) => string;
    radioFailed: string;
    findDuplicates: string;
    duplicatesTitle: string;
    duplicatesLoading: string;
    duplicatesEmpty: string;
    duplicatesFound: (count: number) => string;
    duplicateKeep: string;
    duplicateRemove: string;
    duplicatesChanged: string;
    deduplicateAction: (count: number) => string;
    deduplicating: string;
    deduplicated: (count: number) => string;
    duplicatesFailed: string;
    syncManifestSize: (tracks: number, size: string) => string;
  };
  importTarget: {
    label: string;
    modeNone: string;
    modeNew: string;
    modeExisting: string;
    newPlaylistPlaceholder: string;
    openCreatedPlaylist: string;
  };
  connectContinuity: {
    resumeTitle: string;
    resumeTrack: (title: string, artist: string) => string;
    resumeAction: string;
    resuming: string;
    resumeFailed: (detail: string) => string;
  };
  autoResumeHeadphones: {
    title: string;
    subtitle: string;
    scopeHint: string;
    toggle: string;
    enabled: string;
    disabled: string;
    nativeUnavailable: string;
    loadFailed: (detail: string) => string;
    saveFailed: (detail: string) => string;
  };
}

const catalogs: Readonly<Record<AppLocale, Wave2Strings>> = {
  de: {
    audioEffects: {
      openButton: 'Klang',
      closeButton: 'Klang-Einstellungen schließen',
      title: 'Klang & Effekte',
      eqTitle: '5-Band-Equalizer',
      eqEnabled: 'Equalizer aktivieren',
      eqUnsupported: 'Equalizer wird auf diesem Gerät nicht unterstützt.',
      presetsLabel: 'Voreinstellungen',
      presets: {
        flat: 'Linear',
        bass_boost: 'Bass',
        vocal: 'Stimmen',
        electronic: 'Electronic',
        rock: 'Rock',
        jazz: 'Jazz',
        classical: 'Klassik',
        acoustic: 'Akustik',
        late_night: 'Nacht',
      },
      bassBoostTitle: 'Bass-Boost',
      bassBoostEnabled: 'Bass-Boost aktivieren',
      bassBoostStrength: (percent) => `Stärke: ${percent} %`,
      loudnessTitle: 'Lautstärke-Normalisierung',
      loudnessEnabled: 'ReplayGain / Loudness aktivieren',
      loudnessPresets: {
        quiet: 'Leise',
        normal: 'Normal',
        loud: 'Laut',
      },
      qualityTitle: 'Audio-Qualität',
      qualitySubtitle: 'Gilt für neue Streams und Offline-Downloads.',
      qualityOptions: {
        lossless: { label: 'Lossless (FLAC)', hint: 'Höchster Datenverbrauch' },
        high: { label: 'Hoch (320 kbit/s)', hint: 'MP3' },
        saver: { label: 'Datensparmodus (128 kbit/s)', hint: 'Geringster Datenverbrauch' },
      },
      qualityBadges: {
        lossless: 'FLAC',
        high: '320',
        saver: '128',
      },
      loadFailed: 'Klangeinstellungen konnten nicht geladen werden.',
      updateFailed: 'Klangeinstellung konnte nicht übernommen werden.',
      nativeUnavailable: 'Native Audio-Effekte sind auf dieser Plattform nicht verfügbar.',
      sameForAllDevices: 'Für alle Geräte gleich',
      routeAppliesTo: (device) => `Gilt für: ${device}`,
      routeSharedAppliesTo: (device) => `Gilt für: alle Geräte (gerade ${device})`,
      routeKinds: {
        speaker: 'Handy-Lautsprecher',
        wired: 'Kabelkopfhörer',
        bluetooth: 'Bluetooth-Gerät',
        usb: 'USB-Audio',
        hdmi: 'HDMI',
        car: 'Auto (Android Auto)',
        other: 'Anderes Ausgabegerät',
      },
      routeFailed: 'Gerätebezogener Klang konnte nicht angewendet werden.',
    },
    audioOutput: {
      title: 'Audio-Ausgabe',
      openSwitcher: 'Ausgabegerät wechseln',
      activeOutput: (name) => `Aktiv: ${name}`,
      noDevices: 'Standard-Audioausgang des Geräts',
      switcherFailed: 'Audio-Auswahl konnte nicht geöffnet werden.',
      loadFailed: 'Audio-Ausgabegeräte konnten nicht geladen werden.',
    },
    waveform: {
      seekLabel: 'Wellenform-Fortschritt',
      bpmBadge: (bpm) => `${Math.round(bpm)} BPM`,
      lufsBadge: (lufs) => `${lufs.toFixed(1)} LUFS`,
      metaUnavailable: 'Wellenform wird analysiert …',
      metaFailed: 'Wellenform konnte nicht geladen werden',
    },
    lyrics: {
      instrumentalTitle: 'Instrumental',
      instrumentalBody: 'Dieser Titel enthält keinen Gesangstext.',
      unsyncedHint: 'Text ohne Zeitstempel',
      karaokeBadge: 'Karaoke',
      wordLines: (aligned, total) => `Wort für Wort · ${aligned} von ${total} Zeilen`,
      lineByLine: 'Zeile für Zeile',
      wordsPending: 'Wortzeiten werden berechnet…',
      wordsFailed: (reason) => `Wortzeiten fehlgeschlagen: ${reason}`,
    },
    visualizer: {
      openButton: 'Visualizer',
      closeButton: 'Visualizer schließen',
      title: 'Live-Visualizer',
      permissionTitle: 'Audio-Zugriff für Visualizer',
      permissionBody:
        'Android benötigt die Mikrofon-Berechtigung (RECORD_AUDIO), um das laufende Audiosignal als Echtzeit-Spektrum darzustellen. Es wird nichts aufgenommen.',
      permissionButton: 'Freigeben & starten',
      permissionDenied:
        'Die Berechtigung für den Live-Visualizer wurde verweigert. Aktiviere sie in den App-Einstellungen.',
      sessionUnavailable:
        'Keine aktive Audio-Session verfügbar. Starte zuerst die Wiedergabe auf diesem Gerät.',
      genericError: 'Der Live-Visualizer konnte nicht gestartet werden.',
      activeLabel: 'Echtzeit-Audiospektrum aktiv',
    },
    party2: {
      savePlaylistButton: 'Als Playlist speichern',
      savePlaylistTitle: 'Jam als Playlist speichern',
      savePlaylistClose: 'Speichern abbrechen',
      savePlaylistNameLabel: 'Playlist-Name',
      savePlaylistCollaborative: 'Als gemeinsame Playlist anlegen',
      savePlaylistConfirm: 'Speichern',
      savingPlaylist: 'Wird gespeichert …',
      savedPlaylist: (name) => `Playlist „${name}“ wurde gespeichert.`,
      savePlaylistFailed: (detail) => `Jam konnte nicht gespeichert werden: ${detail}`,
      transferHost: (name) => `Host an ${name} übergeben`,
      transferHostTitle: 'Host-Rolle übergeben?',
      transferHostBody: (name) =>
        `${name} übernimmt die Steuerung dieses Jams. Du bleibst als Mitglied dabei.`,
      transferHostConfirm: 'Übergeben',
      transferHostFailed: (detail) => `Host-Übergabe fehlgeschlagen: ${detail}`,
      autoDjLabel: 'Auto-DJ',
      autoDjLoading: 'Auto-DJ sucht passende Titel …',
      autoDjHint: 'Füllt die Jam-Warteschlange automatisch mit passenden Titeln auf.',
      fillAutoDj: 'Queue auffüllen',
      fillAutoDjNow: 'Jetzt',
      fillingAutoDj: 'Wird aufgefüllt …',
      fillAutoDjFailed: (detail) => `Auto-DJ konnte keine Titel laden: ${detail}`,
      voteSkip: 'Skip abstimmen',
      voteSkipProgress: (votes, needed) => `Skip (${votes}/${needed})`,
      voteSkipVoted: (votes, needed) => `Abgestimmt (${votes}/${needed})`,
      voteSkipTriggered: 'Titel wurde per Abstimmung übersprungen.',
      voteSkipFailed: (detail) => `Skip-Abstimmung fehlgeschlagen: ${detail}`,
      reactionsLabel: 'Reaktion senden',
      reactFailed: (detail) => `Reaktion fehlgeschlagen: ${detail}`,
      kioskButton: 'Jam-Screen',
      kioskClose: 'Jam-Screen schließen',
      kioskTitle: 'Jam-Screen',
      kioskCodeLabel: 'Beitrittscode',
      kioskJoinHint: 'Code auf loggerythm eingeben oder QR-Muster scannen',
      kioskAddedBy: (name) => `Hinzugefügt von ${name}`,
      kioskUpNext: 'Als Nächstes',
      kioskEmptyUpNext: 'Füge Titel hinzu, damit die Jam weiterläuft.',
      kioskHint: 'Vollbild-Ansicht für TV oder Tablet',
      menuOpen: 'Weitere Jam-Optionen',
      menuTitle: 'Jam-Optionen',
      menuClose: 'Jam-Optionen schließen',
      renameAction: 'Jam umbenennen',
      noticesMore: (count) => `+${count}`,
      noticesMoreLabel: (count) =>
        count === 1 ? '1 weiteren Hinweis anzeigen' : `${count} weitere Hinweise anzeigen`,
      noticesLess: 'Weniger',
    },
    insights: {
      title: 'Deine Hör-Insights',
      ranges: {
        '7d': '7 Tage',
        '30d': '30 Tage',
        '90d': '90 Tage',
        year: 'Jahr',
        all: 'Gesamt',
      },
      listeningTime: 'Hörzeit',
      formatDuration: (hours, minutes) =>
        hours > 0 ? `${hours} Std. ${minutes} Min.` : `${minutes} Min.`,
      plays: 'Wiedergaben',
      uniqueTracks: 'Verschiedene Titel',
      uniqueArtists: 'Künstler:innen',
      currentStreak: 'Aktuelle Serie',
      longestStreak: 'Längste Serie',
      streakDays: (days) => (days === 1 ? '1 Tag' : `${days} Tage`),
      newArtists: 'Neu entdeckt',
      topTracks: 'Top-Titel',
      topArtists: 'Top-Künstler:innen',
      topAlbums: 'Top-Alben',
      hourlyTitle: 'Wann du am meisten hörst (24 Std.)',
      weekdayTitle: 'Nach Wochentag',
      weekdays: ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'],
      recentPlays: 'Verlauf',
      shareMessage: (rangeLabel, duration, plays, topArtist) =>
        `Mein LoggeRythm-Rückblick (${rangeLabel}): ${duration} gehört, ${plays} Wiedergaben${topArtist ? `, Top-Artist: ${topArtist}` : ''}.`,
      shareFailed: 'Rückblick konnte nicht geteilt werden.',
      emptyTitle: 'Noch keine Hördaten in diesem Zeitraum',
      emptyBody: 'Spiele ein paar Titel ab, um deinen persönlichen Rückblick zu füllen.',
      loadFailed: 'Hör-Insights konnten nicht geladen werden.',
    },
    friends: {
      title: 'Freunde hören gerade',
      empty: 'Gerade teilt niemand seine Wiedergabe.',
      shareActivityLabel: 'Höraktivität teilen',
      shareActivityHint: 'Zeigt anderen, welchen Titel du gerade hörst.',
      liveBadge: 'LIVE',
      playingNow: 'Hört gerade',
      recentTrack: 'Zuletzt gehört',
      joinJam: 'Jam beitreten',
      streamError: 'Live-Feed der Freunde unterbrochen.',
    },
    blend: {
      createButton: 'Taste Blend erstellen',
      creating: 'Blend wird erstellt …',
      matchBadge: (percent) => `${Math.round(percent)} % Match`,
      sharedArtists: (artists) => `Gemeinsame Artists: ${artists}`,
      sharedTracks: (count) => `${count} gemeinsame Favoriten`,
      openPlaylist: 'Blend-Playlist öffnen',
      failed: 'Taste Blend konnte nicht erstellt werden.',
      overlayLabel: 'Taste Blend wird erstellt',
      mixingCaption: 'Wir mischen euren Geschmack …',
      mixingPair: (me, partner) => `${me} × ${partner}`,
      revealTitle: 'Euer Blend ist da',
      matchLabel: 'Geschmacks-Match',
      matchValue: (percent) => `${Math.round(percent)} %`,
      sharedArtistsTitle: 'Gemeinsame Artists',
      revealAnnouncement: (partner, percent) =>
        `Blend mit ${partner} erstellt: ${Math.round(percent)} % Match.`,
      openBlend: 'Blend öffnen',
      close: 'Schließen',
      retry: 'Erneut versuchen',
      you: 'Du',
    },
    collab: {
      liveBadge: 'Live-Sync',
      updatedNotice: 'Playlist wurde live aktualisiert.',
      revokedNotice: 'Dein Zugriff auf diese Playlist wurde widerrufen.',
      deletedNotice: 'Diese Playlist wurde gelöscht.',
      streamError: 'Live-Sync der Playlist wurde unterbrochen.',
    },
    homeMixes: {
      personalSource: 'Deine persönlichen Mixe',
      mixesSource: 'Weitere Mixe',
    },
    playlistTools: {
      startRadio: 'Playlist-Radio starten',
      startingRadio: 'Radio wird gestartet …',
      radioStarted: (name) => `Radio basierend auf „${name}“ gestartet.`,
      radioFailed: 'Radio konnte nicht gestartet werden.',
      findDuplicates: 'Duplikate suchen',
      duplicatesTitle: 'Duplikate in Playlist',
      duplicatesLoading: 'Suche nach doppelten Titeln …',
      duplicatesEmpty: 'Keine Duplikate gefunden – deine Playlist ist sauber.',
      duplicatesFound: (count) =>
        count === 1 ? '1 doppelter Eintrag gefunden.' : `${count} doppelte Einträge gefunden.`,
      duplicateKeep: 'Bleibt',
      duplicateRemove: 'Wird entfernt',
      duplicatesChanged: 'Die Playlist hat sich geändert. Prüfe die aktualisierte Vorschau.',
      deduplicateAction: (count) =>
        count === 1 ? '1 Duplikat entfernen' : `${count} Duplikate entfernen`,
      deduplicating: 'Wird bereinigt …',
      deduplicated: (count) =>
        count === 1 ? '1 Duplikat wurde entfernt.' : `${count} Duplikate wurden entfernt.`,
      duplicatesFailed: 'Duplikat-Prüfung fehlgeschlagen.',
      syncManifestSize: (tracks, size) => `${tracks} Titel · ca. ${size}`,
    },
    importTarget: {
      label: 'Direkt speichern in',
      modeNone: 'Nur auflösen',
      modeNew: 'Neue Playlist',
      modeExisting: 'Vorhandene Playlist',
      newPlaylistPlaceholder: 'Name der neuen Playlist',
      openCreatedPlaylist: 'Erstellte Playlist öffnen',
    },
    connectContinuity: {
      resumeTitle: 'Letzte Sitzung fortsetzen',
      resumeTrack: (title, artist) => `${title} · ${artist}`,
      resumeAction: 'Hier fortsetzen',
      resuming: 'Wird fortgesetzt …',
      resumeFailed: (detail) => `Sitzung konnte nicht fortgesetzt werden: ${detail}`,
    },
    autoResumeHeadphones: {
      title: 'Weiterspielen, wenn Kopfhörer verbunden werden',
      subtitle:
        'Setzt die Wiedergabe fort, wenn sie durch Trennen der Kopfhörer pausiert wurde (bis zu 30 Minuten danach)',
      scopeHint:
        'Nur solange die Wiedergabe von LoggeRythm noch aktiv ist (Benachrichtigung sichtbar). Gilt für dieses Gerät.',
      toggle: 'Weiterspielen, wenn Kopfhörer verbunden werden',
      enabled: 'Weiterspielen beim Verbinden von Kopfhörern ist an',
      disabled: 'Weiterspielen beim Verbinden von Kopfhörern ist aus',
      nativeUnavailable:
        'Diese App-Version kann die Wiedergabe beim Verbinden von Kopfhörern nicht fortsetzen. Bitte aktualisiere die App.',
      loadFailed: (detail) => `Einstellung konnte nicht geladen werden: ${detail}`,
      saveFailed: (detail) => `Einstellung konnte nicht gespeichert werden: ${detail}`,
    },
  },
  en: {
    audioEffects: {
      openButton: 'Audio',
      closeButton: 'Close audio effects',
      title: 'Audio Craft',
      eqTitle: '5-Band Equalizer',
      eqEnabled: 'Enable equalizer',
      eqUnsupported: 'Equalizer is not supported on this device.',
      presetsLabel: 'Presets',
      presets: {
        flat: 'Flat',
        bass_boost: 'Bass Boost',
        vocal: 'Vocal',
        electronic: 'Electronic',
        rock: 'Rock',
        jazz: 'Jazz',
        classical: 'Classical',
        acoustic: 'Acoustic',
        late_night: 'Late Night',
      },
      bassBoostTitle: 'Bass Boost',
      bassBoostEnabled: 'Enable bass boost',
      bassBoostStrength: (percent) => `Strength: ${percent}%`,
      loudnessTitle: 'Loudness Normalization',
      loudnessEnabled: 'Enable ReplayGain / Loudness',
      loudnessPresets: {
        quiet: 'Quiet',
        normal: 'Normal',
        loud: 'Loud',
      },
      qualityTitle: 'Audio Quality',
      qualitySubtitle: 'Applies to new streams and offline downloads.',
      qualityOptions: {
        lossless: { label: 'Lossless (FLAC)', hint: 'Highest data usage' },
        high: { label: 'High (320 kbps)', hint: 'MP3' },
        saver: { label: 'Data Saver (128 kbps)', hint: 'Lowest data usage' },
      },
      qualityBadges: {
        lossless: 'FLAC',
        high: '320',
        saver: '128',
      },
      loadFailed: 'Could not load audio settings.',
      updateFailed: 'Could not apply audio setting.',
      nativeUnavailable: 'Native audio effects are unavailable on this platform.',
      sameForAllDevices: 'Same on all devices',
      routeAppliesTo: (device) => `Applies to: ${device}`,
      routeSharedAppliesTo: (device) => `Applies to: all devices (now ${device})`,
      routeKinds: {
        speaker: 'Phone speaker',
        wired: 'Wired headphones',
        bluetooth: 'Bluetooth device',
        usb: 'USB audio',
        hdmi: 'HDMI',
        car: 'Car (Android Auto)',
        other: 'Other output',
      },
      routeFailed: 'Per-device sound could not be applied.',
    },
    audioOutput: {
      title: 'Audio Output',
      openSwitcher: 'Switch audio output',
      activeOutput: (name) => `Active: ${name}`,
      noDevices: 'Default device audio output',
      switcherFailed: 'Could not open audio output switcher.',
      loadFailed: 'Could not load audio output devices.',
    },
    waveform: {
      seekLabel: 'Waveform playback progress',
      bpmBadge: (bpm) => `${Math.round(bpm)} BPM`,
      lufsBadge: (lufs) => `${lufs.toFixed(1)} LUFS`,
      metaUnavailable: 'Analyzing waveform…',
      metaFailed: 'The waveform could not be loaded',
    },
    lyrics: {
      instrumentalTitle: 'Instrumental',
      instrumentalBody: 'This track has no vocal lyrics.',
      unsyncedHint: 'Unsynced lyrics',
      karaokeBadge: 'Karaoke',
      wordLines: (aligned, total) => `Word by word · ${aligned} of ${total} lines`,
      lineByLine: 'Line by line',
      wordsPending: 'Timing the words…',
      wordsFailed: (reason) => `Word timing failed: ${reason}`,
    },
    visualizer: {
      openButton: 'Visualizer',
      closeButton: 'Close visualizer',
      title: 'Live Visualizer',
      permissionTitle: 'Audio Permission for Visualizer',
      permissionBody:
        'Android requires RECORD_AUDIO permission to render the active audio session as a real-time spectrum. Nothing is recorded.',
      permissionButton: 'Allow & start',
      permissionDenied:
        'Permission for the live visualizer was denied. Enable it in system app settings.',
      sessionUnavailable:
        'No active audio session available. Start playback on this device first.',
      genericError: 'Could not start the live visualizer.',
      activeLabel: 'Real-time audio spectrum active',
    },
    party2: {
      savePlaylistButton: 'Save as Playlist',
      savePlaylistTitle: 'Save Jam as Playlist',
      savePlaylistClose: 'Cancel saving',
      savePlaylistNameLabel: 'Playlist name',
      savePlaylistCollaborative: 'Create as collaborative playlist',
      savePlaylistConfirm: 'Save',
      savingPlaylist: 'Saving…',
      savedPlaylist: (name) => `Saved playlist “${name}”.`,
      savePlaylistFailed: (detail) => `Could not save Jam: ${detail}`,
      transferHost: (name) => `Make ${name} host`,
      transferHostTitle: 'Transfer host role?',
      transferHostBody: (name) =>
        `${name} will take over hosting this Jam. You will stay in the room as a member.`,
      transferHostConfirm: 'Transfer',
      transferHostFailed: (detail) => `Host transfer failed: ${detail}`,
      autoDjLabel: 'Auto-DJ',
      autoDjLoading: 'Auto-DJ is finding matching tracks…',
      autoDjHint: 'Automatically keeps the Jam queue topped up with matching tracks.',
      fillAutoDj: 'Fill queue',
      fillAutoDjNow: 'Now',
      fillingAutoDj: 'Filling…',
      fillAutoDjFailed: (detail) => `Auto-DJ failed: ${detail}`,
      voteSkip: 'Vote to skip',
      voteSkipProgress: (votes, needed) => `Skip (${votes}/${needed})`,
      voteSkipVoted: (votes, needed) => `Voted (${votes}/${needed})`,
      voteSkipTriggered: 'Track skipped by group vote.',
      voteSkipFailed: (detail) => `Vote skip failed: ${detail}`,
      reactionsLabel: 'Send reaction',
      reactFailed: (detail) => `Reaction failed: ${detail}`,
      kioskButton: 'Jam Screen',
      kioskClose: 'Close Jam Screen',
      kioskTitle: 'Jam Screen',
      kioskCodeLabel: 'Join Code',
      kioskJoinHint: 'Enter code in LoggeRythm or scan the code pattern',
      kioskAddedBy: (name) => `Added by ${name}`,
      kioskUpNext: 'Up Next',
      kioskEmptyUpNext: 'Add tracks to keep the Jam going.',
      kioskHint: 'Full-screen view for a TV or tablet',
      menuOpen: 'More Jam options',
      menuTitle: 'Jam options',
      menuClose: 'Close Jam options',
      renameAction: 'Rename Jam',
      noticesMore: (count) => `+${count}`,
      noticesMoreLabel: (count) => (count === 1 ? 'Show 1 more notice' : `Show ${count} more notices`),
      noticesLess: 'Show less',
    },
    insights: {
      title: 'Listening Insights',
      ranges: {
        '7d': '7 Days',
        '30d': '30 Days',
        '90d': '90 Days',
        year: 'Year',
        all: 'All Time',
      },
      listeningTime: 'Listening Time',
      formatDuration: (hours, minutes) =>
        hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`,
      plays: 'Plays',
      uniqueTracks: 'Unique Tracks',
      uniqueArtists: 'Artists',
      currentStreak: 'Current Streak',
      longestStreak: 'Longest Streak',
      streakDays: (days) => (days === 1 ? '1 day' : `${days} days`),
      newArtists: 'New Artists',
      topTracks: 'Top Tracks',
      topArtists: 'Top Artists',
      topAlbums: 'Top Albums',
      hourlyTitle: 'Listening Clock (24h)',
      weekdayTitle: 'By Day of Week',
      weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      recentPlays: 'Recent Plays',
      shareMessage: (rangeLabel, duration, plays, topArtist) =>
        `My LoggeRythm recap (${rangeLabel}): ${duration} listened, ${plays} plays${topArtist ? `, top artist: ${topArtist}` : ''}.`,
      shareFailed: 'Could not share recap.',
      emptyTitle: 'No listening activity in this range',
      emptyBody: 'Play a few tracks to build your personal recap.',
      loadFailed: 'Could not load listening insights.',
    },
    friends: {
      title: 'Friends Listening Now',
      empty: 'Nobody is sharing their listening activity right now.',
      shareActivityLabel: 'Share listening activity',
      shareActivityHint: 'Let friends see what track you are listening to.',
      liveBadge: 'LIVE',
      playingNow: 'Listening now',
      recentTrack: 'Recently played',
      joinJam: 'Join Jam',
      streamError: 'Friends live feed disconnected.',
    },
    blend: {
      createButton: 'Create Blend',
      creating: 'Creating Blend…',
      matchBadge: (percent) => `${Math.round(percent)}% match`,
      sharedArtists: (artists) => `Shared artists: ${artists}`,
      sharedTracks: (count) => `${count} shared favorites`,
      openPlaylist: 'Open Blend playlist',
      failed: 'Could not create Taste Blend.',
      overlayLabel: 'Creating Taste Blend',
      mixingCaption: 'Mixing your tastes…',
      mixingPair: (me, partner) => `${me} × ${partner}`,
      revealTitle: 'Your Blend is ready',
      matchLabel: 'Taste match',
      matchValue: (percent) => `${Math.round(percent)}%`,
      sharedArtistsTitle: 'Shared artists',
      revealAnnouncement: (partner, percent) =>
        `Blend with ${partner} created: ${Math.round(percent)}% match.`,
      openBlend: 'Open Blend',
      close: 'Close',
      retry: 'Try again',
      you: 'You',
    },
    collab: {
      liveBadge: 'Live Sync',
      updatedNotice: 'Playlist updated live.',
      revokedNotice: 'Your access to this playlist was revoked.',
      deletedNotice: 'This playlist was deleted.',
      streamError: 'Live playlist sync disconnected.',
    },
    homeMixes: {
      personalSource: 'Your personal mixes',
      mixesSource: 'More mixes',
    },
    playlistTools: {
      startRadio: 'Start Playlist Radio',
      startingRadio: 'Starting radio…',
      radioStarted: (name) => `Started radio from “${name}”.`,
      radioFailed: 'Could not start radio.',
      findDuplicates: 'Find Duplicates',
      duplicatesTitle: 'Playlist Duplicates',
      duplicatesLoading: 'Scanning for duplicate tracks…',
      duplicatesEmpty: 'No duplicates found — this playlist is clean.',
      duplicatesFound: (count) =>
        count === 1 ? '1 duplicate entry found.' : `${count} duplicate entries found.`,
      duplicateKeep: 'Keep',
      duplicateRemove: 'Remove',
      duplicatesChanged: 'The playlist changed. Review the updated preview.',
      deduplicateAction: (count) =>
        count === 1 ? 'Remove 1 duplicate' : `Remove ${count} duplicates`,
      deduplicating: 'Removing duplicates…',
      deduplicated: (count) =>
        count === 1 ? 'Removed 1 duplicate.' : `Removed ${count} duplicates.`,
      duplicatesFailed: 'Could not inspect playlist duplicates.',
      syncManifestSize: (tracks, size) => `${tracks} tracks · ~${size}`,
    },
    importTarget: {
      label: 'Save directly to',
      modeNone: 'Resolve only',
      modeNew: 'New playlist',
      modeExisting: 'Existing playlist',
      newPlaylistPlaceholder: 'New playlist name',
      openCreatedPlaylist: 'Open created playlist',
    },
    connectContinuity: {
      resumeTitle: 'Resume last session',
      resumeTrack: (title, artist) => `${title} · ${artist}`,
      resumeAction: 'Resume here',
      resuming: 'Resuming…',
      resumeFailed: (detail) => `Could not resume session: ${detail}`,
    },
    autoResumeHeadphones: {
      title: 'Resume when headphones connect',
      subtitle: 'Resumes playback that was paused by disconnecting headphones (up to 30 minutes later)',
      scopeHint: 'Only while LoggeRythm playback is still active (notification visible). Applies to this device.',
      toggle: 'Resume when headphones connect',
      enabled: 'Resume when headphones connect is on',
      disabled: 'Resume when headphones connect is off',
      nativeUnavailable: 'This app version cannot resume playback when headphones connect. Please update the app.',
      loadFailed: (detail) => `Could not load the setting: ${detail}`,
      saveFailed: (detail) => `Could not save the setting: ${detail}`,
    },
  },
};

function currentWave2Locale(): AppLocale {
  const candidate = (localization as { activeLocale?: unknown }).activeLocale;
  return candidate === 'en' ? 'en' : 'de';
}

export const wave2Strings: Wave2Strings = new Proxy({} as Wave2Strings, {
  get(_target, property) {
    return Reflect.get(catalogs[currentWave2Locale()], property);
  },
});
