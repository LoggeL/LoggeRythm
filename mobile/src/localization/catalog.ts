import type { QueueContextType } from '../player/queueContract';

export interface StringCatalog {
  common: {
    appName: string;
    retry: string;
    retrying: string;
    /** Opens the technical cause below a plain error message. */
    errorDetails: string;
    showAll: string;
    working: string;
    dismiss: string;
    clearInput: string;
    cancel: string;
    play: string;
    pause: string;
    shuffle: string;
    shuffleAll: string;
    nextTrack: string;
    previousTrack: string;
    loading: string;
    artworkLoadFailed: string;
    trackBy: (title: string, artist: string) => string;
    trackCount: (count: number) => string;
  };
  shell: {
    offlineTitle: string;
    offlineBody: string;
    backOnlineTitle: string;
    backOnlineBody: string;
    revalidationFailedTitle: string;
    revalidationFailedBody: string;
    revalidationRetry: string;
  };
  trackPresentation: {
    playing: string;
    paused: string;
    buffering: string;
    active: string;
    playTrack: (title: string) => string;
    pauseTrack: (title: string) => string;
    downloaded: string;
    serverCached: string;
    rollingDeviceCache: (duration: string) => string;
  };
  auth: {
    restoreFailedTitle: string;
    restoreFailedMessage: string;
    retryRestoreFailed: string;
    forgetSession: string;
    forgetSessionFailed: string;
    restoringSession: string;
    inviteLinkFailed: string;
    server: string;
    serverPlaceholder: string;
    serverCredentialNotice: string;
    serverInvalid: string;
    productionLinkServerChanged: string;
    displayName: string;
    email: string;
    password: string;
    confirmPassword: string;
    inviteOptional: string;
    signIn: string;
    createAccount: string;
    signingIn: string;
    creatingAccount: string;
    signInFailed: string;
    createAccountFailed: string;
    signedIn: string;
    accountCreated: string;
    signInInstead: string;
    createAccountInstead: string;
    existingAccountPrompt: string;
    newAccountPrompt: string;
    credentialsRequired: string;
    displayNameRequired: string;
    displayNameTooLong: string;
    emailRequired: string;
    emailInvalid: string;
    passwordRequired: string;
    passwordConfirmationRequired: string;
    passwordTooShort: string;
    passwordTooLong: string;
    passwordsDoNotMatch: string;
    approvalTitle: string;
    approvalBody: (email: string) => string;
    accountFallback: string;
    checkAgain: string;
    checkingApproval: string;
    approvalCheckFailed: string;
    approvalStillPending: string;
    approvalGranted: string;
    signOut: string;
    signingOut: string;
    logoutFailed: string;
    logoutFailedMessage: string;
    accountChangeFailed: string;
    accountCleanupFailed: string;
    continueWithGoogle: string;
    registerWithGoogle: string;
    orDivider: string;
    startingGoogleSignIn: string;
    completingGoogleSignIn: string;
    googleSignInFailed: string;
    googleSignInCancelled: string;
    googleSessionExpired: string;
    googleAccountConflict: string;
    googleEmailUnverified: string;
    googleInvalidInvite: string;
    googleNotConfigured: string;
    googleProvidersUnavailable: string;
    googleLinkRequired: string;
    googleLinkTitle: string;
    googleLinkDescription: string;
    googleLinkAction: string;
    googleLinkStarting: string;
    googleLinkWaiting: string;
    googleLinkCompleting: string;
    googleLinkSucceeded: string;
    googleLinkedState: string;
    googleLinkCancelled: string;
    googleLinkExpired: string;
    googleLinkSignedOut: string;
    googleLinkFailed: string;
    googleAccountInUse: string;
    googleAlreadyLinked: string;
    googleLinkProvidersFailed: string;
    signInWithPasskey: string;
    createAccountWithPasskey: string;
    signingInWithPasskey: string;
    creatingAccountWithPasskey: string;
    passkeySignInFailed: string;
    passkeyCreateAccountFailed: string;
    passkeyCancelled: string;
    passkeyNone: string;
    passkeyUnknown: string;
    passkeyUnsupported: string;
    passkeyRpRejected: string;
    passkeyExists: string;
    passkeyNotAllowed: string;
    passkeyBusy: string;
    passkeyNoActivity: string;
    passkeyInvalidResponse: string;
    passkeyDefaultName: (device: string) => string;
    passkeysTitle: string;
    passkeysDescription: string;
    passkeysEmpty: string;
    passkeysLoadFailed: string;
    passkeyAdd: string;
    passkeyAdding: string;
    passkeyAdded: string;
    passkeyAddFailed: string;
    passkeyName: string;
    passkeyRename: string;
    passkeySaveName: string;
    passkeyRenameFailed: string;
    passkeyRemove: string;
    passkeyRemoveConfirmTitle: string;
    passkeyRemoveConfirmBody: (name: string) => string;
    passkeyRemoveFailed: string;
    passkeyLastMethod: string;
    passkeyCancel: string;
    passkeySynced: string;
    passkeyCreated: (date: string) => string;
    passkeyLastUsed: (date: string) => string;
    passkeyNeverUsed: string;
  };
  navigation: {
    home: string;
    search: string;
    discover: string;
    library: string;
    profile: string;
    album: string;
    artist: string;
    genre: string;
    likedSongs: string;
    playlists: string;
    insights: string;
    openProfile: string;
    openProfileUpdateAvailable: string;
    /** The header dot stands for a final install failure the user has not seen yet. */
    openProfileUpdateFailed: string;
    profileUnavailable: string;
    invalidLinkTitle: string;
    invalidLinkBody: string;
    invalidLinkBack: string;
  };
  home: {
    weeklySubtitle: string;
    greetingNight: string;
    greetingMorning: string;
    greetingDay: string;
    greetingEvening: string;
    greeting: (salutation: string, name: string | null) => string;
    moods: {
      top: string;
      chill: string;
      focus: string;
      workout: string;
      party: string;
    };
    moodResults: (mood: string) => string;
    recentlyHeard: string;
    mixes: string;
    mixNotFound: string;
    offlineMixesSource: string;
    releaseRadar: string;
    radarSubtitle: string;
    radarTypeLabel: string;
    radarEmpty: string;
    radarNewCount: (count: number) => string;
    radarUpdated: (when: string) => string;
    radarUpdating: (completed: number, total: number) => string;
    radarNewTrack: string;
    /** Compact notice while some watched artists could not be loaded. */
    radarMissing: (names: string) => string;
    /** The rule that fills the radar, stated once in the Radar hero. */
    radarRule: string;
    /** Why one track is in the radar: the bounded line under its row. */
    radarReason: {
      followed: (artist: string) => string;
      played: (plays: number, artist: string) => string;
      followedUnnamed: string;
      playedUnnamed: (plays: number) => string;
    };
    /** The same reason as a full sentence for screen readers. */
    radarReasonSpoken: {
      followed: (artist: string) => string;
      played: (plays: number, artist: string) => string;
      followedUnnamed: string;
      playedUnnamed: (plays: number) => string;
    };
    radarSeenStateFailed: string;
    radarRelativeDate: {
      today: string;
      yesterday: string;
      daysAgo: (days: number) => string;
      oneWeekAgo: string;
      weeksAgo: (weeks: number) => string;
      oneMonthAgo: string;
      monthsAgo: (months: number) => string;
    };
    becauseYouListened: string;
    charts: string;
    lastUpdated: (date: string) => string;
    sectionLoading: (title: string) => string;
    sectionEmpty: (title: string) => string;
    sectionLoadFailed: string;
    sectionRefreshing: string;
    sectionStale: string;
    sectionOffline: string;
    cachedOffline: string;
    cachedRefreshFailed: string;
    retrySection: (title: string) => string;
    playTrack: (title: string, artist: string) => string;
    playShelf: (title: string, count: number) => string;
    openShelf: (title: string, count: number) => string;
    openArtist: (name: string) => string;
    playFailed: string;
    karaokeJam: string;
    continueListening: string;
    resumeAt: (time: string) => string;
    playingNow: string;
    partyActive: string;
    radarEmptyTitle: string;
  };
  radio: {
    badge: string;
    personalTitle: string;
    personalSubtitle: string;
    personalLoading: string;
    personalEmpty: string;
    personalResolutionFailed: string;
    moodsTitle: string;
    genresTitle: string;
    genresLoading: string;
    genresEmpty: string;
    title: string;
    songRadio: string;
    playlistRadio: string;
    openStation: (title: string) => string;
    openFailed: string;
    playStation: string;
    stationHint: string;
    retryStation: (title: string) => string;
    stationEmpty: string;
    moodLoading: (title: string) => string;
    loadFailed: string;
    sectionOffline: string;
    cachedOffline: string;
    refreshing: string;
    stale: string;
    cachedRefreshFailed: string;
    dismissError: string;
    genreRadio: (name: string) => string;
    moods: {
      chill: { title: string };
      focus: { title: string };
      workout: { title: string };
      party: { title: string };
    };
  };
  profile: {
    title: string;
    member: string;
    administrator: string;
    approved: string;
    pendingApproval: string;
    serverOrigin: (origin: string) => string;
    avatarDeferred: string;
    languageTitle: string;
    languageSubtitle: string;
    languageGerman: string;
    languageEnglish: string;
    languageChanging: string;
    languageChanged: (language: string) => string;
    languageChangeFailed: string;
    autoplayTitle: string;
    autoplaySubtitle: string;
    autoplayToggle: string;
    autoplayEnabled: string;
    autoplayDisabled: string;
    autoplayFailed: string;
    editTitle: string;
    editOpen: string;
    editClose: string;
    accountSection: string;
    appSection: string;
    displayName: string;
    email: string;
    newPassword: string;
    confirmPassword: string;
    passwordHint: string;
    currentPassword: string;
    currentPasswordHint: string;
    save: string;
    saving: string;
    saved: string;
    noChanges: string;
    saveFailed: string;
    passwordChangedSignInAgain: string;
    validation: {
      displayNameRequired: string;
      displayNameTooLong: string;
      emailInvalid: string;
      passwordTooShort: string;
      passwordTooLong: string;
      passwordMismatch: string;
      currentPasswordRequired: string;
      currentPasswordWrong: string;
    };
    statsTitle: string;
    allTime: string;
    lastThirtyDays: string;
    plays: string;
    playCount: (count: number) => string;
    topTracks: string;
    topArtists: string;
    statsLoading: string;
    statsRefreshing: string;
    statsEmpty: string;
    statsLoadFailed: string;
    statsOffline: string;
    statsCachedOffline: string;
    statsStale: string;
    statsRefreshFailed: string;
    refreshStats: string;
    sleepTitle: string;
    timerOff: string;
    timerRemaining: (remaining: string) => string;
    timerEndOfTrack: string;
    minutes: (minutes: number) => string;
    endOfTrack: string;
    currentTrackRemaining: string;
    cancelTimer: string;
    noActiveTrack: string;
    noRemainingTime: string;
    sleepSetFailed: string;
    playbackTitle: string;
    crossfadeTitle: string;
    /** Under the duration chips: the 0 chip turns crossfade off (there is no separate switch). */
    crossfadeHint: string;
    crossfadeDuration: (seconds: number) => string;
    crossfadeSaved: string;
    crossfadeSaveFailed: string;
    crossfadeLoadFailed: string;
    storageMetricsFailed: string;
    storageMetricsRetry: string;
    streamCacheUsage: (used: string, max: string) => string;
    djTransitionsEnabled: string;
    djTransitionsHint: string;
    gaplessAlbumsEnabled: string;
    gaplessAlbumsHint: string;
    releaseNotifications: {
      title: string;
      label: string;
      hint: string;
      permissionDenied: string;
      blockedInSystem: string;
      accessCheckFailed: string;
      saveFailed: string;
      loadFailed: string;
      channelName: string;
      channelDescription: string;
      notificationTitle: (artist: string) => string;
      summaryTitle: (count: number) => string;
    };
    privacy: {
      title: string;
      description: string;
      shareActivityLabel: string;
      shareActivityHint: string;
      shareActivityLegacyHint: string;
      shareActivityOn: string;
      shareActivityOff: string;
      transitionsLabel: string;
      transitionsHint: string;
      transitionsOn: string;
      transitionsOff: string;
      audioPerformanceLabel: string;
      audioPerformanceHint: string;
      audioPerformanceOn: string;
      audioPerformanceOff: string;
      includeTracksLabel: string;
      includeTracksHint: string;
      includeTracksOn: string;
      includeTracksOff: string;
      loadFailed: string;
      saveFailed: string;
      /** The server saved the change, but this device could not apply it (native consent). */
      saveNotApplied: string;
      /** Heading of the delete row; the button itself says deleteLabel. */
      deleteHeading: string;
      deleteLabel: string;
      deleteHint: string;
      deleteTitle: string;
      deleteWarning: string;
      deleteConfirm: string;
      deleting: string;
      deleteNothing: string;
      deleteDone: (count: number) => string;
      deleteFailed: string;
    };
    storageTitle: string;
    storageDownloadsLabel: string;
    storageDownloadsSummary: (count: number, size: string) => string;
    storageFreeSpace: (size: string) => string;
    storageStreamCacheLabel: string;
    storageStreamCacheHint: string;
    clearStreamCache: string;
    clearingStreamCache: string;
    streamCacheCleared: string;
    streamCacheClearFailed: string;
    downloadCancelFailed: string;
    wifiOnlyLabel: string;
    wifiOnlySaveFailed: string;
    wifiDownloadQueued: string;
    wifiRequiredError: string;
    autoLikedLabel: string;
    autoLikedHint: string;
    autoLikedProgress: (offline: number, total: number) => string;
    autoLikedSyncing: string;
    autoLikedWaitingForWifi: string;
    autoLikedSaveFailed: string;
    autoLikedLikesFailed: string;
    autoLikedLoadFailed: string;
    autoLikedFailedTitle: string;
    autoLikedFailed: (count: number) => string;
    autoLikedRetry: string;
    autoLikedExcluded: (count: number) => string;
    autoLikedExcludedHint: string;
    autoLikedExcludedUndo: string;
    autoLikedExcludedUndoLabel: (count: number) => string;
    autoLikedExcludedUndoFailed: string;
    autoMixLabel: string;
    autoMixHint: string;
    autoMixProgress: (offline: number, total: number) => string;
    autoMixSyncing: string;
    autoMixWaitingForWifi: string;
    autoMixSaveFailed: string;
    autoMixLoadFailed: string;
    autoMixFailedTitle: string;
    autoMixFailed: (count: number) => string;
    autoMixRetry: string;
    autoMixSyncFailed: string;
    playTopTrack: (title: string) => string;
    openTopArtist: (name: string) => string;
    statActionFailed: string;
    publicProfileTitle: string;
    publicProfileJoined: (date: string) => string;
    publicProfilePlaylists: string;
    publicProfileNoPlaylists: string;
    publicProfileLoadFailed: string;
    openUserProfile: (name: string) => string;
    update: {
      titleVersion: string;
      titleAvailable: string;
      /** Header while the offered release failed for good and cannot be installed. */
      titleUninstallable: string;
      installedVersion: (version: string) => string;
      installedBuild: (versionCode: number) => string;
      checking: string;
      upToDate: string;
      updatedTo: (version: string) => string;
      lastChecked: (when: string) => string;
      justNow: string;
      minutesAgo: (minutes: number) => string;
      todayAt: (time: string) => string;
      /** Last check on another day: date ("17. November") and time. */
      checkedOnDay: (date: string, time: string) => string;
      transition: (from: string, to: string) => string;
      availableMeta: (size: string, date: string) => string;
      /** The offered release without the install framing, after a final failure. */
      releaseVersion: (version: string) => string;
      notesLabel: string;
      releaseLink: string;
      install: (size: string) => string;
      preparing: string;
      downloading: (version: string) => string;
      /** Static TalkBack label of the download bar; the progress is its value. */
      progressLabel: string;
      confirm: (version: string) => string;
      confirmHint: string;
      /** A broken progress report while the verified APK still reached Android's installer. */
      progressWarning: string;
      restartInstall: string;
      permission: string;
      permissionContinue: string;
      installedNewerName: (latest: string) => string;
      installedNewerBuild: (build: number, latest: string, latestBuild: number) => string;
      installedNewerHint: string;
      /** The release declares the installed build's own number: not installable, not newer. */
      installedSameBuild: (latest: string, build: number) => string;
      /** Points to the release's "Android-Versioncode" line, not to a development build. */
      installedSameBuildHint: string;
      viewRelease: string;
      recheck: string;
      retryInstall: string;
      /**
       * Announced once when a check the profile watched ends; a failed check
       * is announced by its ErrorState (or its folded live-region line) instead.
       */
      checkAnnouncement: {
        upToDate: string;
        available: (version: string) => string;
        /** Found, but its install already failed for good. */
        uninstallable: (version: string) => string;
        installedNewer: string;
        /** The release declares the installed build's own number (see `installedSameBuild`). */
        installedSameBuild: (latest: string) => string;
      };
      checkFailedTitle: string;
      installFailedTitle: string;
      /**
       * Install failure that retrying the same release cannot fix, by where
       * its cause lies: the release's data or APK (explained on the release
       * page), or this device (named in the detail above the hint).
       */
      finalFailureHint: { release: string; device: string };
      /** Prefix of a startup toast, per phase that failed. */
      startupPhase: {
        check: string;
        pendingInstall: string;
        installOutcome: string;
        /** The installer outcome channel itself could not be read or subscribed to. */
        installOutcomeUnavailable: string;
        /** The app's language could not be handed to the native update notices. */
        appLocale: string;
      };
      updatedToast: (version: string) => string;
      /**
       * Startup failure toast: the phase and a pointer to the profile, whose
       * card shows the cause and the raw detail. Android 12+ cuts a text toast
       * after two lines, so the toast carries nothing else.
       */
      startupFailureToast: (phase: string) => string;
      detail: (code: string, message: string) => string;
      errors: {
        network: string;
        rateLimited: (status: number) => string;
        http: (status: number) => string;
        releaseVersionCodeMissing: (version: string) => string;
        releaseVersionCodeAmbiguous: (version: string) => string;
        releaseInvalid: string;
        installedVersionInvalid: (version: string) => string;
        markerInvalid: string;
        permissionRequired: string;
        digestMismatch: string;
        signatureMismatch: string;
        apkNotNewer: (version: string, build: number) => string;
        apkVersionMismatch: (version: string) => string;
        apkVersionCodeMismatch: (version: string) => string;
        download: string;
        installBusy: string;
        installSession: string;
        installAborted: string;
        installRejected: string;
        installIncompatible: string;
        installBlocked: string;
        installConflict: string;
        confirmationBlocked: string;
        outcomeUnsaved: string;
        permissionSettingsUnavailable: string;
        installedUnreadable: string;
        moduleInvalidated: string;
        /** `updater-locale-*`: native update notices could not take the app's language. */
        appLocale: string;
        packageMismatch: string;
        apkInvalid: string;
        /** A failure without a localized cause; the raw detail is shown below it (ErrorState). */
        unknown: string;
        /** The same for a toast or an inline note, where the detail is not below it. */
        unknownShort: string;
        linkFailed: string;
      };
      safety: string;
    };
    dangerTitle: string;
    deleteAccount: string;
    deleteTitle: string;
    deleteWarning: string;
    deleteCancel: string;
    deleteConfirm: string;
    deleting: string;
    deleteFailed: string;
  };
  player: {
    preparing: string;
    startFailedTitle: string;
    startFailedMessage: string;
    sessionRenewalFailedTitle: string;
    sessionRenewalFailedMessage: string;
    playerErrorDismiss: string;
    playerErrorShowDetails: string;
    playerErrorHideDetails: string;
    transferFailedTitle: string;
    autoLibraryFailed: string;
    autoLibraryRefreshFailedMessage: string;
    autoLibraryReadyLog: string;
    notificationChannelName: string;
    autoLikedSongs: string;
    autoBrowseRange: (first: number, last: number) => string;
    autoBrowseLimited: (shown: number, total: number) => string;
    autoPlaylists: string;
    autoDownloads: string;
    autoHome: string;
    autoRadio: string;
    autoDownloadedSongs: string;
    autoOfflineMix: string;
    autoWeekly: string;
    autoChill: string;
    autoDiscover: string;
    autoRecent: string;
    autoReleaseRadar: string;
    autoDownloadedProgress: (downloaded: number, total: number) => string;
    autoFolderPlaylists: (count: number) => string;
    bookkeepingFailedTitle: string;
    bookkeepingFailedMessage: string;
    trackCreditsFailed: string;
    commandRejectedTitle: string;
    downloadsOnlyTitle: string;
    downloadsOnlyMessage: string;
    sessionNotReady: string;
    recovery: {
      stoppedTitle: string;
      skippedTitle: string;
      failedTitle: string;
      attempts: (count: number) => string;
      explanations: {
        network: string;
        session: string;
        authorization: string;
        source: string;
        backend: string;
        renderer: string;
        unknown: string;
      };
      sessionExpired: (title: string) => string;
      rateLimited: (title: string, seconds: number | null) => string;
      skipped: (title: string, attempts: string, reason: string) => string;
      skipFailed: (title: string, attempts: string) => string;
      stopped: (title: string, attempts: string, reason: string, atQueueEnd: boolean) => string;
      noActiveTrack: string;
      unexpected: string;
      pauseFailed: string;
    };
    openNowPlaying: (title: string, artist: string) => string;
    openQueue: string;
    closeNowPlaying: string;
    nothingPlaying: string;
    playingFrom: string;
    nowPlayingHeading: string;
    nowPlayingTabs: {
      label: string;
      playing: string;
      lyrics: string;
      similar: string;
    };
    similar: {
      title: string;
      loading: string;
      empty: string;
      loadFailed: string;
      offline: string;
      retry: string;
      refreshing: string;
      cachedOffline: string;
      cachedRefreshFailed: string;
      stale: string;
      playFailed: string;
      actionFailed: string;
      context: (seedTitle: string) => string;
      started: (title: string) => string;
    };
    lyrics: {
      title: string;
      loading: string;
      empty: string;
      loadFailed: string;
      offline: string;
      retry: string;
      refreshing: string;
      cachedOffline: string;
      cachedRefreshFailed: string;
      stale: string;
      notSynchronized: string;
      followActiveLine: string;
      syncToCurrent: string;
      autoScrollPaused: string;
      aiGenerated: string;
      source: (provider: string) => string;
      sources: {
        lrclib: string;
        loggerythmAi: string;
        external: string;
      };
      instrumentalLine: string;
      lineLabel: (text: string, timestamp: string) => string;
      lineSeekHint: string;
      aiVariant: string;
      aiPending: string;
      aiFailed: string;
      aiUnavailable: string;
      showAiVariant: string;
      selectLines: string;
      selectLinesHint: string;
      extendSelectionHint: string;
      selectionCount: (count: number, max: number) => string;
      selectionLimit: (max: number) => string;
      cancelSelection: string;
      share: string;
      shareCard: string;
      shareCardFailed: string;
      translate: string;
      showTranslation: string;
      translating: string;
      translationFailed: string;
      translationUnavailable: string;
      translationAlreadyInLanguage: string;
      translationMismatch: string;
    };
    sleepTimer: string;
    sleepTimerActive: (label: string) => string;
    sleepTimerSheetClose: string;
    sleepTimerAlarmSet: (time: string) => string;
    shareTrack: string;
    shareFailed: string;
    moreTrackActions: string;
    playbackPosition: string;
    buffering: string;
    likeTrack: string;
    unlikeTrack: string;
    likeFailed: string;
    favoriteSyncFailed: string;
    radioInterrupted: string;
    radioResume: string;
    radioReopen: string;
    likedTrack: (title: string) => string;
    unlikedTrack: (title: string) => string;
    likeStateUnavailable: (title: string) => string;
    likeStateLoading: (title: string) => string;
    retryLikeState: (title: string) => string;
    likeStateOffline: string;
    likeStateLoadFailed: string;
    likeStateRefreshing: string;
    likeStateStale: string;
    enableShuffle: string;
    disableShuffle: string;
    changeRepeatMode: string;
    repeatOff: string;
    repeatAll: string;
    repeatOne: string;
    playPauseFailed: string;
    nextFailed: string;
    previousFailed: string;
    seekFailed: string;
    shuffleFailed: string;
    repeatFailed: string;
  };
  search: {
    inputLabel: string;
    placeholder: string;
    clear: string;
    preparing: string;
    searching: string;
    minimumQueryHint: string;
    lyricShort: string;
    lyricLong: string;
    lyricUntimed: string;
    lyricNear: string;
    lyricTimes: (count: number, expanded: boolean) => string;
    lyricLocal: string;
    lyricJump: (title: string, time: string) => string;
    noResults: string;
    noResultsFor: (query: string) => string;
    partialError: string;
    libraryLikesOffline: string;
    libraryLikesLoadFailed: string;
    remoteOffline: (section: string) => string;
    remoteLoadFailed: (section: string) => string;
    remoteRateLimited: (section: string) => string;
    remoteRateLimitedWait: (section: string, seconds: number) => string;
    remoteCachedOffline: (section: string) => string;
    remoteCachedRefreshFailed: (section: string) => string;
    remoteCachedRateLimited: (section: string) => string;
    remoteCachedRateLimitedWait: (section: string, seconds: number) => string;
    rateLimited: string;
    rateLimitedWait: (seconds: number) => string;
    remoteLoading: (section: string) => string;
    remoteRefreshing: (section: string) => string;
    remoteStale: (section: string) => string;
    retrySection: (section: string) => string;
    metadataTitle: string;
    tabs: {
      all: string;
      lyrics: string;
      track: string;
      album: string;
      artist: string;
      playlist: string;
      profile: string;
    };
    sortLabel: string;
    sortSheetClose: string;
    sorts: {
      relevance: string;
      title: string;
      durationAscending: string;
      durationDescending: string;
    };
    browseTitle: string;
    browsePrompt: string;
    browseLoading: string;
    recentTitle: string;
    recentClear: string;
    recentClearLabel: string;
    recentEmpty: string;
    recentOpen: (query: string) => string;
    recentRemove: (query: string) => string;
    recentLoadFailed: string;
    recentSaveFailed: string;
    trackDuration: (duration: string) => string;
    trackPlayCount: (plays: number, listeners: number) => string;
    trackPopularity: (percent: number) => string;
    trackDeviceCache: (duration: string) => string;
    trackServerCached: string;
    playlistLoading: string;
    playlistLoadFailed: string;
    playFailed: string;
    /** The tapped search result plays, but its track radio could not be attached. */
    radioFailed: string;
    importTitle: string;
    importOpen: string;
    importClose: string;
    importIntro: string;
    importInputLabel: string;
    importPlaceholder: string;
    importResolve: string;
    importResolving: string;
    importInvalid: string;
    importAmbiguous: string;
    importTooLong: string;
    importResolveFailed: string;
    importType: { track: string; album: string; playlist: string };
    importMatched: (matched: number, total: number) => string;
    importUnmatched: (count: number) => string;
    importTruncated: (sourceTotal: number, processed: number) => string;
    importPlayAll: string;
    importSaveTitle: string;
    importNewPlaylistName: string;
    importCreateAndSave: string;
    importExistingPlaylists: string;
    importNoPlaylists: string;
    importSaveToPlaylist: (name: string) => string;
    importSaving: string;
    importSaved: (added: number, name: string) => string;
    importSaveFailed: string;
    importUnmatchedTitle: string;
    importStarting: string;
    importStartFailed: (detail: string) => string;
    importServerUnreachable: string;
    importServerNoDetail: string;
    importBackgroundHint: string;
    importReadingLink: string;
    importProgressLabel: string;
    importJobsTitle: string;
    importJobsLoading: string;
    importJobsLoadFailed: (detail: string) => string;
    importJobQueued: string;
    importJobReading: string;
    importJobProgress: (processed: number, total: number, matched: number) => string;
    importJobDone: (matched: number, total: number) => string;
    importJobFailed: (error: string) => string;
    importJobNoServerError: string;
    importJobOpen: string;
    importJobOpenLabel: (title: string) => string;
    importJobCancel: (title: string) => string;
    importJobRemove: (title: string) => string;
    importJobCancelConfirmTitle: string;
    importJobCancelConfirmMessage: (title: string) => string;
    importJobCancelConfirm: string;
    importJobKeepRunning: string;
    importJobRemoveFailed: (detail: string) => string;
    importJobResultLoading: string;
    importJobResultFailed: string;
    importFinishedNotice: (title: string, matched: number, total: number) => string;
    importFailedNotice: (title: string) => string;
    sections: {
      library: string;
      tracks: string;
      albums: string;
      artists: string;
      playlists: string;
      profiles: string;
    };
    openAlbum: (title: string, artist: string) => string;
    openArtist: (name: string) => string;
    openPlaylist: (title: string, count: number) => string;
    openGenre: (name: string) => string;
    openProfile: (name: string) => string;
    /** Follow state under a profile result. */
    profileFollow: {
      mutual: string;
      following: string;
      followsYou: string;
    };
    topResult: string;
    sharedTrack: string;
    sharedTrackFailed: string;
    noResultsHint: string;
  };
  library: {
    openLikedSongs: string;
    noPlaylists: string;
    playlistLabel: (name: string, count: number) => string;
    loadingPlaylists: string;
  };
  playlist: {
    noTracks: string;
    loadingTracks: string;
  };
  trackActions: {
    moreActionsHint: string;
    moreActionsLabel: string;
    playNext: string;
    addToQueue: string;
    openRadio: string;
    addToPlaylist: string;
    download: string;
    removeDownload: string;
    downloadFailed: string;
    removeDownloadFailed: string;
    downloadSucceeded: (title: string) => string;
    removeDownloadSucceeded: (title: string) => string;
    openAlbum: (title: string) => string;
    openArtist: (name: string) => string;
    share: string;
    shareFailed: string;
    shareSucceeded: (title: string) => string;
    searchPlaylistsPlaceholder: string;
    alreadyInPlaylist: string;
    addToSelectedPlaylists: (count: number) => string;
    addedToMultiplePlaylists: (title: string, count: number) => string;
    remove: string;
    removeFailed: string;
    removeSucceeded: (title: string) => string;
    navigationUnavailable: string;
    addToPlaylistTitle: string;
    addToPlaylistFailed: string;
    addToPlaylistSucceeded: (title: string) => string;
    addToNamedPlaylist: (title: string, playlist: string) => string;
    addToNamedPlaylistSucceeded: (title: string, playlist: string) => string;
    newPlaylist: string;
    newPlaylistName: string;
    createAndAdd: string;
    createPlaylistFailed: string;
    loadingPlaylists: string;
    noPlaylists: string;
    playlistTrackCount: (count: number) => string;
    playlistCollaborativeCount: (count: number) => string;
    playlistSharedTrackCount: (owner: string, count: number) => string;
    close: string;
    back: string;
    backToPlaylists: string;
    playNextFailed: string;
    addToQueueFailed: string;
    actionFailed: string;
    playNextSucceeded: (title: string) => string;
    addToQueueSucceeded: (title: string) => string;
    /** Secondary header line: the listener's own plays of this track. */
    playStats: (count: number, lastPlayed: string) => string;
    neverPlayed: string;
    playStatsLoading: string;
    playStatsUnavailable: string;
  };
  queue: {
    title: string;
    upcomingCount: (count: number) => string;
    close: string;
    done: string;
    loading: string;
    emptyTitle: string;
    emptyDetail: string;
    clearUpcoming: string;
    clearUpcomingHint: string;
    clearUpcomingFailed: string;
    /** Short error headline; the specific action is in the detail. */
    changeFailed: string;
    shuffleEnabled: string;
    orderRestored: string;
    clearedUpcoming: (count: number) => string;
    historySection: string;
    currentSection: string;
    manualSection: string;
    contextSection: (label: string) => string;
    unknownContext: string;
    legacyContextLabel: (type: QueueContextType) => string;
    recentContext: string;
    trackRadioContext: (title: string) => string;
    manualPriority: string;
    currentlyPlaying: string;
    currentTrackSuffix: string;
    skipHint: string;
    /** TalkBack custom action (and long-press) on a queue row: opens the track actions sheet. */
    trackOptions: string;
    loadFailed: string;
    skipLabel: (title: string, artist: string, active: boolean) => string;
    skipFailed: (title: string) => string;
    skippedTo: (title: string) => string;
    moveUp: (title: string) => string;
    moveDown: (title: string) => string;
    moveUpFailed: (title: string) => string;
    moveDownFailed: (title: string) => string;
    movedUp: (title: string) => string;
    movedDown: (title: string) => string;
    /** Track actions sheet opened on a queue row: moves that entry right after the current track. */
    moveNext: string;
    moveNextFailed: (title: string) => string;
    movedNext: (title: string) => string;
    reorder: (title: string) => string;
    reorderHint: string;
    remove: (title: string) => string;
    cannotRemoveCurrent: (title: string) => string;
    removeFailed: (title: string) => string;
    removed: (title: string) => string;
    nowPlayingSection: string;
    upNextSection: string;
    autoplayNextTitle: string;
    autoplayNextDetail: string;
    autoplayOffTitle: string;
    autoplayOffDetail: string;
    radioContinuesTitle: string;
    radioContinuesDetail: string;
  };
  party: {
    eyebrow: string;
    defaultName: string;
    live: string;
    stale: string;
    youAreHost: string;
    hostedBy: (name: string) => string;
    memberCount: (count: number) => string;
    codeLabel: string;
    share: string;
    shareMessage: (name: string, url: string) => string;
    shareFailed: (detail: string) => string;
    leave: string;
    leaving: string;
    leaveConfirmTitle: string;
    leaveConfirmHost: string;
    leaveConfirmMember: string;
    leaveConfirm: string;
    leaveStay: string;
    leaveFailed: (detail: string) => string;
    followHint: string;
    detachedTitle: string;
    detachedBody: string;
    rejoinPlayback: string;
    syncFailed: (detail: string) => string;
    broadcastFailed: (detail: string) => string;
    joining: string;
    joinFailedTitle: string;
    joinFailed: (detail: string) => string;
    retryJoin: string;
    loadFailed: (detail: string) => string;
    reload: string;
    invalidCodeTitle: string;
    invalidCodeBody: string;
    back: string;
    serverUnreachable: string;
    serverNoDetail: (status: number) => string;
    streamEnded: string;
    streamNetwork: string;
    streamTimeout: string;
    streamRejected: (status: number, detail: string) => string;
    searchLabel: string;
    searchPlaceholder: string;
    searching: string;
    searchFailed: (detail: string) => string;
    searchEmpty: (query: string) => string;
    add: (title: string) => string;
    added: (title: string) => string;
    addFailed: (title: string, detail: string) => string;
    queueTitle: string;
    queueEmpty: string;
    nowPlaying: string;
    addedBy: (name: string) => string;
    addedByYou: string;
    playAt: (title: string) => string;
    trackActions: (title: string) => string;
    trackPosition: (position: number, total: number) => string;
    moveUpAction: string;
    moveDownAction: string;
    removeAction: string;
    remove: (title: string) => string;
    playFailed: (title: string, detail: string) => string;
    moveFailed: (title: string, detail: string) => string;
    removeFailed: (title: string, detail: string) => string;
    loadReady: string;
    loadLoading: string;
    loadQueued: string;
    loadFailedState: (reason: string) => string;
    loadIdle: string;
    buffering: string;
    membersTitle: string;
    hostBadge: string;
    guestBadge: string;
    startParty: string;
    startingParty: string;
    startPartyFailed: (detail: string) => string;
    /** `null` for a party without its own name. */
    activeTitle: (name: string | null) => string;
    openParty: string;
    queueLocked: string;
    addedToParty: (title: string) => string;
    endJam: string;
    endingJam: string;
    endConfirmTitle: string;
    endConfirmBody: string;
    endConfirm: string;
    endFailed: (detail: string) => string;
    endedNotice: string;
    kickedNotice: string;
    unavailableNotice: string;
    accessLostNotice: string;
    accountExpiredNotice: string;
    guestExpiredNotice: string;
    disconnectHere: string;
    disconnectHint: string;
    disconnectedNotice: string;
    renameLabel: string;
    renamePlaceholder: string;
    renameSave: string;
    renameFailed: (detail: string) => string;
    guestsCanControlLabel: string;
    guestsCanControlHint: string;
    settingsFailed: (detail: string) => string;
    sharedControlHint: string;
    listenOnDevice: string;
    controlOnly: string;
    controlOnlyHint: string;
    kickMember: (name: string) => string;
    kickConfirmTitle: string;
    kickConfirmBody: (name: string) => string;
    kickConfirm: string;
    kickFailed: (name: string, detail: string) => string;
    playNext: (title: string) => string;
    playNextAdded: (title: string) => string;
    playNextFailed: (title: string, detail: string) => string;
    upNextTitle: string;
    playedEarlierTitle: string;
    joinByCodeTitle: string;
    joinCodeLabel: string;
    joinCodePlaceholder: string;
    joinSubmit: string;
    joinInvalidCode: string;
    inJamStrip: (name: string, count: number) => string;
    controlledByHost: (host: string) => string;
    playbackControlFailed: (detail: string) => string;
    restoreActiveFailed: (detail: string) => string;
    guestJoinButton: string;
    guestJoinTitle: string;
    guestJoinSubtitle: string;
    guestNicknameLabel: string;
    guestNicknamePlaceholder: string;
    guestNicknameRequired: string;
    guestJoining: string;
    guestLeave: string;
  };
  share: {
    trackMessage: (title: string, artist: string, url: string) => string;
    albumMessage: (title: string, artist: string, url: string) => string;
    artistMessage: (name: string, url: string) => string;
    playlistMessage: (name: string, url: string) => string;
    lyricQuoteMessage: (quote: string, title: string, artist: string, url: string) => string;
    shareAction: string;
    shareFailed: string;
  };
  connect: {
    title: string;
    connectToDevice: string;
    thisDevice: string;
    activeDevice: string;
    otherDevices: string;
    listeningOn: (deviceName: string) => string;
    playHere: string;
    transferring: string;
    transferFailed: (detail: string) => string;
    noOtherDevices: string;
    deviceNameLabel: string;
    deviceNamePlaceholder: string;
    deviceNameSave: string;
    deviceNameSaved: string;
    deviceNameEmpty: string;
    deviceNameFailed: (detail: string) => string;
    syncEnabledLabel: string;
    syncEnabledHint: string;
    syncDisabledNotice: string;
    enableSync: string;
    connecting: string;
    connected: (count: number) => string;
    reconnecting: string;
    disconnected: string;
    connectionFailed: (detail: string) => string;
    retry: string;
    volumeLabel: string;
    mute: string;
    unmute: string;
    volumeUnsupported: string;
    commandFailed: (detail: string) => string;
    remoteQueueSubtitle: (deviceName: string) => string;
    leaveJamToSwitchTitle: string;
    leaveJamToSwitchBody: (deviceName: string) => string;
    leaveJamAndSwitch: string;
    jamSectionTitle: string;
    startJam: string;
    joinJam: string;
    openJam: string;
    devicesButton: (deviceName: string | null) => string;
    closeSheet: string;
    settingsTitle: string;
    deviceTypes: {
      web: string;
      mobile: string;
      tablet: string;
      desktop: string;
      tv: string;
      speaker: string;
      other: string;
    };
  };
  voice: {
    playFromSearchFailed: string;
    noMatchesFor: (query: string) => string;
    noMatchesGeneric: string;
    offlineUnavailable: string;
    emptyLibrary: string;
    invalidIntentPayload: string;
    resumedPlayback: string;
    startedPlayback: (title: string) => string;
    searchContextLabel: (query: string) => string;
  };
  alarm: {
    title: string;
    statusOff: string;
    statusNext: (day: string, time: string, source: string) => string;
    statusSnoozed: (time: string) => string;
    summaryOff: string;
    summaryOn: (time: string, when: string) => string;
    summarySnoozed: (time: string) => string;
    summaryHint: string;
    everyDay: string;
    sheetClose: string;
    today: string;
    tomorrow: string;
    weekdaysLong: readonly [string, string, string, string, string, string, string];
    weekdaysShort: readonly [string, string, string, string, string, string, string];
    time: string;
    earlier: string;
    later: string;
    stepHint: string;
    repeat: string;
    repeatOnce: string;
    source: string;
    playlistsLoading: string;
    playlistsFailed: string;
    offlineFallback: string;
    offlineFallbackHint: string;
    save: string;
    update: string;
    disable: string;
    notificationsBlocked: string;
    exactAlarmPermissionMissing: string;
    loadFailed: string;
    saveFailed: string;
  };
  admin: {
    title: string;
    subtitle: string;
    adminsOnly: string;
    tabsLabel: string;
    tabs: {
      usage: string;
      users: string;
      storage: string;
      status: string;
    };
    refresh: string;
    loading: string;
    offline: string;
    loadFailed: (detail: string) => string;
    cachedOffline: string;
    cachedRefreshFailed: string;
    refreshing: string;
    stale: string;
    forbidden: string;
    usage: {
      rangeLabel: string;
      ranges: {
        '7d': string;
        '30d': string;
        all: string;
      };
      sortLabel: string;
      sorts: {
        plays: string;
        exclusive_bytes: string;
        tracks_requested: string;
        last_active_at: string;
      };
      trackingSince: (date: string) => string;
      noTrackingYet: string;
      kpiUsers: string;
      kpiUsersSub: (active: number, pending: number) => string;
      kpiPlays: string;
      kpiUniqueTracks: (count: number) => string;
      kpiRequested: string;
      kpiMaterialized: (count: number, bytes: string) => string;
      kpiCache: string;
      kpiDiskFree: (free: string, tracks: number) => string;
      kpiLive: string;
      kpiLiveSub: (users: number, parties: number) => string;
      storageExclusive: string;
      storageShared: string;
      storageUnattributed: string;
      usersTitle: (count: number) => string;
      usersEmpty: string;
      livePlaying: (device: string | null) => string;
      liveOnline: (count: number) => string;
      roleAdmin: string;
      statusPending: string;
      statusApproved: string;
      playsShort: (plays: number, duration: string) => string;
      requestsShort: (requested: number, materialized: number) => string;
      storageShort: (exclusive: string, shared: string) => string;
      lastActive: (relative: string) => string;
      openUserDetail: (name: string) => string;
    };
    detail: {
      closeLabel: string;
      memberSince: (date: string) => string;
      activeDevicesTitle: string;
      activeDevicesEmpty: string;
      deviceActive: string;
      deviceParty: (code: string) => string;
      storageTitle: string;
      storageExclusiveRow: (bytes: string, tracks: number) => string;
      storageSharedRow: (bytes: string, tracks: number) => string;
      storagePinnedRow: (bytes: string, tracks: number) => string;
      storageMaterializedRow: (bytes: string, tracks: number) => string;
      storageUploadsRow: string;
      storageTotalCache: (bytes: string) => string;
      libraryTitle: string;
      libLikes: string;
      libPlaylists: string;
      libFollows: string;
      libParty: string;
      libImports: string;
      sourcesTitle: string;
      sourcesEmpty: string;
      sources: {
        stream: string;
        preload: string;
        playlist_export: string;
        party_preload: string;
        radar_preload: string;
        lyrics_ai: string;
      };
      sourceRow: (requests: number, materialized: number, bytes: string) => string;
      topTracksTitle: string;
      topArtistsTitle: string;
      recentPlaysTitle: string;
      recentRequestsTitle: string;
      emptySection: string;
      requestCached: string;
      requestHit: string;
      requestStored: string;
      requestEvicted: string;
    };
    usersSection: {
      usersTitle: string;
      pendingBadge: (count: number) => string;
      usersEmpty: string;
      approve: string;
      approving: string;
      remove: string;
      approvedFeedback: (name: string) => string;
      removedFeedback: (name: string) => string;
      approveFailed: (detail: string) => string;
      removeFailed: (detail: string) => string;
      deleteTitle: string;
      deleteWarning: (name: string, email: string) => string;
      deleteConfirm: string;
      deleting: string;
      invitesTitle: string;
      invitesEmpty: string;
      createInvite: string;
      creatingInvite: string;
      inviteCreated: string;
      inviteCreateFailed: (detail: string) => string;
      inviteFree: string;
      inviteUsedBy: (name: string) => string;
      shareInvite: string;
      shareInviteFailed: (detail: string) => string;
      shareInviteMessage: (url: string) => string;
    };
    storageSection: {
      tracksLabel: string;
      audioBytesLabel: string;
      diskFreeLabel: string;
      diskTotalLabel: string;
      diskUsageSummary: (used: string, total: string, free: string) => string;
      retentionAuto: (days: number) => string;
      retentionManual: string;
      cleanupAction: string;
      cleanupTitle: string;
      cleanupWarning: string;
      cleanupConfirm: string;
      cleaning: string;
      cleanupDone: (removed: number, freed: string) => string;
      cleanupNothing: string;
      cleanupFailed: (detail: string) => string;
    };
    statusSection: {
      deezerTitle: string;
      deezerArl: string;
      deezerQuality: string;
      ok: string;
      missing: string;
      error: string;
      storageTitle: string;
      usersTitle: string;
      usersSummary: (approved: number, pending: number, admins: number) => string;
      contentTitle: string;
      contentPlaylists: string;
      contentLikes: string;
      contentFollows: string;
      contentPlays: string;
      contentLyrics: string;
      contentParties: string;
      contentInvites: string;
      integrationsTitle: string;
      spotify: string;
      lastfm: string;
      configured: string;
      systemTitle: string;
      environment: string;
      database: string;
      jwtSecure: string;
      cookieSecure: string;
      secure: string;
      insecure: string;
    };
    time: {
      never: string;
      justNow: string;
      minutesAgo: (count: number) => string;
      hoursAgo: (count: number) => string;
      yesterday: string;
      daysAgo: (count: number) => string;
      weeksAgo: (count: number) => string;
      durationZero: string;
      durationLessMinute: string;
      durationMinutes: (minutes: number) => string;
      durationHours: (hours: number) => string;
      durationHoursMinutes: (hours: number, minutes: number) => string;
      durationDays: (days: number) => string;
      durationDaysHours: (days: number, hours: number) => string;
    };
  };
}

export const de: StringCatalog = {
  common: {
    appName: 'LoggeRythm',
    retry: 'Erneut versuchen',
    errorDetails: 'Technische Details',
    retrying: 'Wird erneut versucht…',
    showAll: 'Alle anzeigen',
    working: 'Wird ausgeführt…',
    dismiss: 'Schließen',
    clearInput: 'Eingabe löschen',
    cancel: 'Abbrechen',
    play: 'Wiedergabe starten',
    pause: 'Wiedergabe pausieren',
    shuffle: 'Zufallswiedergabe',
    shuffleAll: 'Zufällig abspielen',
    nextTrack: 'Nächster Titel',
    previousTrack: 'Vorheriger Titel',
    loading: 'Wird geladen…',
    artworkLoadFailed: 'Cover konnte nicht geladen werden',
    trackBy: (title, artist) => `${title} von ${artist}`,
    trackCount: (count) => `${count} ${count === 1 ? 'Titel' : 'Titel'}`,
  },
  shell: {
    offlineTitle: 'Offline',
    offlineBody: 'Nur heruntergeladene Musik ist verfügbar.',
    backOnlineTitle: 'Wieder online',
    backOnlineBody: 'Online-Inhalte sind wieder verfügbar.',
    revalidationFailedTitle: 'Sitzung konnte nicht geprüft werden',
    revalidationFailedBody: 'Die Online-Sitzung konnte nicht überprüft werden. Versuche es erneut.',
    revalidationRetry: 'Erneut prüfen',
  },
  trackPresentation: {
    playing: 'Wird wiedergegeben',
    paused: 'Wiedergabe pausiert',
    buffering: 'Titel wird gepuffert…',
    active: 'Aktueller Titel',
    playTrack: (title) => `„${title}“ abspielen`,
    pauseTrack: (title) => `„${title}“ pausieren`,
    downloaded: 'Heruntergeladen',
    serverCached: 'Auf dem Server gespeichert',
    rollingDeviceCache: (duration) => `Automatischer Gerätecache ${duration}`,
  },
  auth: {
    restoreFailedTitle: 'Sitzung konnte nicht wiederhergestellt werden',
    restoreFailedMessage:
      'Deine Sitzung konnte nicht wiederhergestellt werden. Prüfe die Verbindung und versuche es erneut.',
    retryRestoreFailed: 'Die Sitzung konnte nicht erneut geprüft werden. Versuche es noch einmal.',
    forgetSession: 'Sitzung verwerfen und anmelden',
    forgetSessionFailed:
      'Die gespeicherte Sitzung konnte auf diesem Gerät nicht sicher verworfen werden. Versuche es erneut.',
    restoringSession: 'Sitzung wird wiederhergestellt…',
    inviteLinkFailed:
      'Der Einladungslink konnte nicht geöffnet werden. Gib den Einladungscode bei Bedarf manuell ein.',
    server: 'Server-URL',
    serverPlaceholder: 'https://dein-server.example',
    serverCredentialNotice:
      'Nutze nur einen vertrauenswürdigen Server. Dessen Betreiber erhält E-Mail, Passwort und ggf. Einladungscode.',
    serverInvalid: 'Gib eine gültige HTTPS-Server-URL ohne Pfad ein.',
    productionLinkServerChanged:
      'Der Link gehört zum LoggeRythm-Produktionsserver. Zum Schutz deiner Anmeldedaten wurde das Formular vor dem Serverwechsel geleert.',
    displayName: 'Anzeigename',
    email: 'E-Mail-Adresse',
    password: 'Passwort',
    confirmPassword: 'Passwort bestätigen',
    inviteOptional: 'Einladungscode (optional)',
    signIn: 'Anmelden',
    createAccount: 'Konto erstellen',
    signingIn: 'Anmeldung läuft…',
    creatingAccount: 'Konto wird erstellt…',
    signInFailed: 'Die Anmeldung ist fehlgeschlagen. Prüfe deine Angaben und versuche es erneut.',
    createAccountFailed:
      'Das Konto konnte nicht erstellt werden. Prüfe deine Angaben und versuche es erneut.',
    signedIn: 'Anmeldung erfolgreich.',
    accountCreated: 'Konto wurde erstellt.',
    signInInstead: 'Stattdessen anmelden',
    createAccountInstead: 'Konto erstellen',
    existingAccountPrompt: 'Du hast bereits ein Konto? Anmelden',
    newAccountPrompt: 'Neu hier? Konto erstellen',
    credentialsRequired: 'E-Mail-Adresse und Passwort sind erforderlich.',
    displayNameRequired: 'Ein Anzeigename ist erforderlich.',
    displayNameTooLong: 'Der Anzeigename darf höchstens 120 Zeichen lang sein.',
    emailRequired: 'Eine E-Mail-Adresse ist erforderlich.',
    emailInvalid: 'Bitte gib eine gültige E-Mail-Adresse ein.',
    passwordRequired: 'Ein Passwort ist erforderlich.',
    passwordConfirmationRequired: 'Bitte bestätige das Passwort.',
    passwordTooShort: 'Das Passwort muss mindestens 8 Zeichen lang sein.',
    passwordTooLong: 'Das Passwort darf höchstens 128 Zeichen lang sein.',
    passwordsDoNotMatch: 'Die Passwörter stimmen nicht überein.',
    approvalTitle: 'Freigabe ausstehend',
    approvalBody: (email) =>
      `${email} ist angemeldet. Ein Administrator muss das Konto noch freigeben.`,
    accountFallback: 'Dieses Konto',
    checkAgain: 'Erneut prüfen',
    checkingApproval: 'Freigabe wird geprüft…',
    approvalCheckFailed: 'Die Freigabe konnte nicht geprüft werden. Versuche es erneut.',
    approvalStillPending: 'Die Freigabe steht weiterhin aus.',
    approvalGranted: 'Das Konto wurde freigegeben.',
    signOut: 'Abmelden',
    signingOut: 'Wird abgemeldet…',
    logoutFailed: 'Abmelden fehlgeschlagen',
    logoutFailedMessage:
      'Die Abmeldung konnte auf diesem Gerät nicht sicher abgeschlossen werden. Versuche es erneut.',
    accountChangeFailed:
      'Dieses Gerät konnte nicht sicher für ein anderes Konto vorbereitet werden. Versuche es erneut.',
    accountCleanupFailed:
      'Die vorherige Sitzung konnte auf diesem Gerät nicht vollständig bereinigt werden. Versuche es erneut.',
    continueWithGoogle: 'Mit Google fortfahren',
    registerWithGoogle: 'Mit Google registrieren',
    orDivider: 'oder',
    startingGoogleSignIn: 'Google-Anmeldung wird gestartet…',
    completingGoogleSignIn: 'Google-Anmeldung wird abgeschlossen…',
    googleSignInFailed: 'Die Google-Anmeldung ist fehlgeschlagen. Bitte versuche es erneut.',
    googleSignInCancelled: 'Die Google-Anmeldung wurde abgebrochen.',
    googleSessionExpired:
      'Die Google-Anmeldesitzung ist abgelaufen oder ungültig. Bitte versuche es erneut.',
    googleAccountConflict:
      'Diese E-Mail-Adresse ist bereits mit einem anderen Google-Konto verknüpft.',
    googleEmailUnverified:
      'Die E-Mail-Adresse deines Google-Kontos ist nicht verifiziert.',
    googleInvalidInvite:
      'Der Einladungscode ist ungültig oder wurde bereits verwendet.',
    googleNotConfigured:
      'Die Google-Anmeldung ist auf diesem Server nicht eingerichtet.',
    googleProvidersUnavailable: 'Anmeldeoptionen konnten nicht geladen werden.',
    googleLinkRequired:
      'Für diese E-Mail-Adresse gibt es bereits ein Konto. Melde dich mit Passwort oder Passkey an und verknüpfe Google danach in deinem Profil.',
    googleLinkTitle: 'Google',
    googleLinkDescription:
      'Verknüpfe dein Google-Konto, dann kannst du dich auch mit Google anmelden.',
    googleLinkAction: 'Mit Google verknüpfen',
    googleLinkStarting: 'Google wird geöffnet…',
    googleLinkWaiting:
      'Bestätige die Verknüpfung im Browser. Danach geht es hier automatisch weiter.',
    googleLinkCompleting: 'Google wird verknüpft…',
    googleLinkSucceeded: 'Google-Konto verknüpft. Du kannst dich jetzt auch mit Google anmelden.',
    googleLinkedState: 'Dein Konto ist mit Google verknüpft. Du kannst dich damit anmelden.',
    googleLinkCancelled: 'Die Verknüpfung mit Google wurde abgebrochen.',
    googleLinkExpired:
      'Die Google-Verknüpfung ist abgelaufen oder ungültig. Bitte versuche es erneut.',
    googleLinkSignedOut:
      'Du wurdest abgemeldet, bevor Google verknüpft werden konnte. Melde dich an und verknüpfe Google erneut in deinem Profil.',
    googleLinkFailed: 'Google konnte nicht verknüpft werden. Bitte versuche es erneut.',
    googleAccountInUse: 'Dieses Google-Konto ist schon mit einem anderen Konto verknüpft.',
    googleAlreadyLinked: 'Dein Konto ist schon mit einem anderen Google-Konto verknüpft.',
    googleLinkProvidersFailed: 'Ob dieser Server Google anbietet, konnte nicht geprüft werden.',
    signInWithPasskey: 'Mit Passkey anmelden',
    createAccountWithPasskey: 'Ohne Passwort mit Passkey registrieren',
    signingInWithPasskey: 'Anmeldung mit Passkey …',
    creatingAccountWithPasskey: 'Konto mit Passkey wird erstellt …',
    passkeySignInFailed: 'Die Anmeldung mit Passkey ist fehlgeschlagen.',
    passkeyCreateAccountFailed: 'Das Konto konnte nicht mit Passkey erstellt werden.',
    passkeyCancelled: 'Der Passkey-Dialog wurde abgebrochen.',
    passkeyNone: 'Auf diesem Gerät ist kein Passkey für diesen Server gespeichert.',
    passkeyUnknown: 'Dieser Passkey gehört zu keinem Konto auf diesem Server. Entferne ihn in deinem Passwortmanager oder melde dich anders an.',
    passkeyUnsupported: 'Dieses Gerät unterstützt keine Passkeys oder es ist kein Passwortmanager dafür eingerichtet.',
    passkeyRpRejected: 'Android hat den Passkey abgelehnt: Der Server erlaubt dieser App keine Passkeys (Digital Asset Links fehlen oder passen nicht).',
    passkeyExists: 'Für dieses Konto ist auf diesem Gerät schon ein Passkey gespeichert.',
    passkeyNotAllowed: 'Der Passkey wurde nicht freigegeben (abgebrochen oder Zeit abgelaufen).',
    passkeyBusy: 'Es läuft bereits eine Passkey-Anfrage.',
    passkeyNoActivity: 'Passkeys funktionieren nur, solange die App im Vordergrund ist.',
    passkeyInvalidResponse: 'Android hat eine ungültige Passkey-Antwort geliefert.',
    passkeyDefaultName: (device) => `LoggeRythm-App auf ${device}`,
    passkeysTitle: 'Passkeys',
    passkeysDescription: 'Melde dich ohne Passwort mit Fingerabdruck, Gesicht oder Displaysperre an.',
    passkeysEmpty: 'Noch kein Passkey eingerichtet.',
    passkeysLoadFailed: 'Passkeys konnten nicht geladen werden.',
    passkeyAdd: 'Passkey hinzufügen',
    passkeyAdding: 'Passkey wird erstellt …',
    passkeyAdded: 'Passkey hinzugefügt.',
    passkeyAddFailed: 'Der Passkey konnte nicht hinzugefügt werden.',
    passkeyName: 'Name',
    passkeyRename: 'Umbenennen',
    passkeySaveName: 'Name speichern',
    passkeyRenameFailed: 'Der Passkey konnte nicht umbenannt werden.',
    passkeyRemove: 'Entfernen',
    passkeyRemoveConfirmTitle: 'Passkey entfernen?',
    passkeyRemoveConfirmBody: (name) => `„${name}“ kann danach nicht mehr zur Anmeldung genutzt werden. Den Passkey selbst löschst du zusätzlich in deinem Passwortmanager.`,
    passkeyRemoveFailed: 'Der Passkey konnte nicht entfernt werden.',
    passkeyLastMethod: 'Das ist deine letzte Anmeldemethode. Lege zuerst ein Passwort oder einen weiteren Passkey an.',
    passkeyCancel: 'Abbrechen',
    passkeySynced: 'Synchronisiert',
    passkeyCreated: (date) => `Erstellt am ${date}`,
    passkeyLastUsed: (date) => `Zuletzt benutzt am ${date}`,
    passkeyNeverUsed: 'Noch nie benutzt',
  },
  navigation: {
    home: 'Start',
    search: 'Suche',
    discover: 'Entdecken',
    library: 'Mediathek',
    profile: 'Profil',
    album: 'Album',
    artist: 'Künstler:in',
    genre: 'Genre',
    likedSongs: 'Lieblingstitel',
    playlists: 'Playlists',
    insights: 'Hör-Insights',
    openProfile: 'Profil öffnen',
    openProfileUpdateAvailable: 'Profil öffnen, App-Update verfügbar',
    openProfileUpdateFailed: 'Profil öffnen, Update fehlgeschlagen',
    profileUnavailable: 'Das Profil kann gerade nicht geöffnet werden.',
    invalidLinkTitle: 'Dieser Link ist ungültig',
    invalidLinkBody: 'Der angeforderte Inhalt konnte nicht sicher geöffnet werden.',
    invalidLinkBack: 'Zurück zur App',
  },
  home: {
    weeklySubtitle: 'Dauerfavoriten und die letzten zwei Wochen',
    greetingNight: 'Gute Nacht',
    greetingMorning: 'Guten Morgen',
    greetingDay: 'Guten Tag',
    greetingEvening: 'Guten Abend',
    greeting: (salutation, name) => `${salutation}${name ? `, ${name}` : ''} 👋`,
    moods: { top: 'Top-Auswahl', chill: 'Chill', focus: 'Fokus', workout: 'Workout', party: 'Party' },
    moodResults: (mood) => `${mood} für dich`,
    recentlyHeard: 'Zuletzt gehört',
    mixes: 'Für dich',
    mixNotFound: 'Diese persönliche Playlist wurde nicht gefunden.',
    offlineMixesSource: 'Offline gespeicherte Mixe',
    releaseRadar: 'Dein Release Radar',
    radarSubtitle: 'Neues von Künstler:innen, die du hörst und folgst',
    radarTypeLabel: 'Playlist',
    radarEmpty: 'Folge Artists oder höre mehr, dann füllt sich dein Radar.',
    radarNewCount: (count) => `${count} neu`,
    radarUpdated: (when) => `Stand ${when}`,
    radarUpdating: (completed, total) => `wird aktualisiert, ${completed} von ${total}`,
    radarNewTrack: 'Neu',
    radarMissing: (names) => `Von Deezer nicht geladen: ${names}`,
    radarRule:
      'Wir prüfen deine Abos im Wechsel mit den meistgehörten Künstler:innen, die du in den letzten 90 Tagen mindestens zweimal gehört hast.',
    radarReason: {
      followed: (artist) => `Du folgst ${artist}`,
      played: (plays, artist) => `${plays}× gehört: ${artist}`,
      followedUnnamed: 'Gefolgt',
      playedUnnamed: (plays) => `Artist ${plays}× gehört`,
    },
    radarReasonSpoken: {
      followed: (artist) => `Im Radar, weil du ${artist} folgst`,
      played: (plays, artist) => `Im Radar, weil du ${artist} ${plays}-mal gehört hast`,
      followedUnnamed: 'Im Radar, weil du einem Artist dieses Titels folgst',
      playedUnnamed: (plays) =>
        `Im Radar, weil du einen Artist dieses Titels ${plays}-mal gehört hast`,
    },
    radarSeenStateFailed: 'Der Gesehen-Status des Release Radars konnte nicht geladen werden.',
    radarRelativeDate: {
      today: 'heute',
      yesterday: 'gestern',
      daysAgo: (days) => `vor ${days} Tagen`,
      oneWeekAgo: 'vor 1 Woche',
      weeksAgo: (weeks) => `vor ${weeks} Wochen`,
      oneMonthAgo: 'vor 1 Monat',
      monthsAgo: (months) => `vor ${months} Monaten`,
    },
    becauseYouListened: 'Weil du das gehört hast',
    charts: 'Charts',
    lastUpdated: (date) => `Stand ${date}`,
    sectionLoading: (title) => `${title} wird geladen…`,
    sectionEmpty: (title) => `Für „${title}“ sind gerade keine Inhalte verfügbar.`,
    sectionLoadFailed: 'Inhalte konnten nicht geladen werden. Versuche es erneut.',
    sectionRefreshing: 'Inhalte werden aktualisiert…',
    sectionStale: 'Gespeicherte Inhalte werden angezeigt.',
    sectionOffline: 'Keine Verbindung. Stelle die Verbindung wieder her und versuche es erneut.',
    cachedOffline: 'Du bist offline. Gespeicherte Inhalte bleiben sichtbar.',
    cachedRefreshFailed: 'Die Aktualisierung ist fehlgeschlagen. Gespeicherte Inhalte bleiben sichtbar.',
    retrySection: (title) => `${title} erneut laden`,
    playTrack: (title, artist) => `${title} von ${artist} abspielen`,
    playShelf: (title, count) => `${title} abspielen, ${count} Titel`,
    openShelf: (title, count) => `${title} öffnen, ${count} Titel`,
    openArtist: (name) => `${name} öffnen`,
    playFailed: 'Wiedergabe der Startseite fehlgeschlagen',
    karaokeJam: 'Karaoke-Runde',
    continueListening: 'Weiterhören',
    resumeAt: (time) => 'Weiter ab ' + time,
    playingNow: 'Läuft gerade',
    partyActive: 'Öffne die Jam, um die gemeinsame Wiedergabe zu steuern.',
    radarEmptyTitle: 'Dein Radar ist noch leer',
  },
  radio: {
    badge: 'RADIO',
    personalTitle: 'Für dich gemacht',
    personalSubtitle: 'Radios auf Basis deiner zuletzt gehörten Titel.',
    personalLoading: 'Deine persönlichen Radios werden vorbereitet…',
    personalEmpty: 'Höre ein paar Titel, dann bauen wir hier Radios für dich.',
    personalResolutionFailed: 'Einige zuletzt gehörte Titel konnten nicht geladen werden.',
    moodsTitle: 'Stimmungs-Radios',
    genresTitle: 'Genre-Radios',
    genresLoading: 'Genres werden geladen…',
    genresEmpty: 'Keine Genres verfügbar.',
    title: 'Radio',
    songRadio: 'Song-Radio',
    playlistRadio: 'Playlist-Radio',
    openStation: (title) => `${title} öffnen`,
    openFailed: 'Das Radio kann gerade nicht geöffnet werden.',
    playStation: 'Radio starten',
    stationHint: 'Danach geht es mit ähnlichen Titeln weiter.',
    retryStation: (title) => `${title} erneut laden`,
    stationEmpty: 'Keine Titel verfügbar',
    moodLoading: (title) => `${title} wird geladen…`,
    loadFailed: 'Die Radios konnten nicht geladen werden.',
    sectionOffline: 'Du bist offline. Stelle eine Verbindung her und versuche es erneut.',
    cachedOffline: 'Du bist offline. Gespeicherte Radios bleiben verfügbar.',
    refreshing: 'Radios werden aktualisiert…',
    stale: 'Gespeicherte Radios werden angezeigt.',
    cachedRefreshFailed: 'Die Aktualisierung ist fehlgeschlagen. Gespeicherte Radios bleiben verfügbar.',
    dismissError: 'Radio-Fehler schließen',
    genreRadio: (name) => `${name}-Radio`,
    moods: {
      chill: { title: 'Chill-Radio' },
      focus: { title: 'Fokus-Radio' },
      workout: { title: 'Workout-Radio' },
      party: { title: 'Party-Radio' },
    },
  },
  profile: {
    title: 'Profil',
    member: 'Mitglied',
    administrator: 'Administrator',
    approved: 'Freigegeben',
    pendingApproval: 'Freigabe ausstehend',
    serverOrigin: (origin) => `Server: ${origin}`,
    avatarDeferred: 'Das Profilbild kann derzeit nur im Web geändert werden.',
    languageTitle: 'Sprache',
    languageSubtitle: 'Nur auf diesem Gerät.',
    languageGerman: 'Deutsch',
    languageEnglish: 'Englisch',
    languageChanging: 'Sprache wird gespeichert…',
    languageChanged: (language) => `Sprache auf ${language} geändert.`,
    languageChangeFailed: 'Die Sprache konnte nicht gespeichert werden.',
    autoplayTitle: 'Autoplay',
    autoplaySubtitle:
      'Wenn die Warteschlange zu Ende ist, geht es mit dem Titelradio des letzten Titels weiter.',
    autoplayToggle: 'Autoplay mit Titelradio',
    autoplayEnabled: 'Autoplay ist an. Nach der Warteschlange läuft das Titelradio weiter.',
    autoplayDisabled: 'Autoplay ist aus. Die Wiedergabe stoppt nach dem letzten Titel.',
    autoplayFailed: 'Autoplay konnte nicht umgestellt werden.',
    editTitle: 'Kontodaten bearbeiten',
    editOpen: 'Profil bearbeiten',
    editClose: 'Bearbeiten schließen',
    accountSection: 'Konto',
    appSection: 'App',
    displayName: 'Anzeigename',
    email: 'E-Mail-Adresse',
    newPassword: 'Neues Passwort',
    confirmPassword: 'Neues Passwort bestätigen',
    passwordHint: 'Leer lassen, um das aktuelle Passwort zu behalten.',
    currentPassword: 'Aktuelles Passwort',
    currentPasswordHint: 'Nötig, um E-Mail oder Passwort zu ändern.',
    save: 'Änderungen speichern',
    saving: 'Wird gespeichert…',
    saved: 'Änderungen wurden gespeichert.',
    noChanges: 'Keine Änderungen zum Speichern.',
    saveFailed: 'Änderungen konnten nicht gespeichert werden',
    passwordChangedSignInAgain:
      'Das Passwort ist geändert, aber die neue Anmeldung fehlt auf diesem Gerät. Melde dich mit dem neuen Passwort neu an.',
    validation: {
      displayNameRequired: 'Der Anzeigename darf nicht leer sein.',
      displayNameTooLong: 'Der Anzeigename darf höchstens 120 Zeichen lang sein.',
      emailInvalid: 'Gib eine gültige E-Mail-Adresse ein.',
      passwordTooShort: 'Das Passwort muss mindestens 8 Zeichen lang sein.',
      passwordTooLong: 'Das Passwort darf höchstens 128 Zeichen lang sein.',
      passwordMismatch: 'Die Passwörter stimmen nicht überein.',
      currentPasswordRequired: 'Bitte gib dein aktuelles Passwort ein.',
      currentPasswordWrong: 'Das aktuelle Passwort stimmt nicht.',
    },
    statsTitle: 'Hörstatistik',
    allTime: 'Gesamt',
    lastThirtyDays: 'Letzte 30 Tage',
    plays: 'Wiedergaben',
    playCount: (count) => `${count} ${count === 1 ? 'Wiedergabe' : 'Wiedergaben'}`,
    topTracks: 'Top-Titel',
    topArtists: 'Top-Künstler',
    statsLoading: 'Hörstatistik wird geladen…',
    statsRefreshing: 'Hörstatistik wird aktualisiert…',
    statsEmpty: 'Noch keine Höraktivität vorhanden.',
    statsLoadFailed: 'Die Hörstatistik konnte nicht geladen werden.',
    statsOffline: 'Du bist offline. Stelle eine Verbindung her und versuche es erneut.',
    statsCachedOffline: 'Du bist offline. Gespeicherte Hörstatistik bleibt sichtbar.',
    statsStale: 'Gespeicherte Hörstatistik wird angezeigt.',
    statsRefreshFailed: 'Aktualisierung fehlgeschlagen. Gespeicherte Statistik bleibt sichtbar.',
    refreshStats: 'Hörstatistik erneut laden',
    sleepTitle: 'Sleep-Timer',
    timerOff: 'Kein Sleep-Timer aktiv',
    timerRemaining: (remaining) => `Verbleibende Zeit: ${remaining}`,
    timerEndOfTrack: 'Wiedergabe endet nach dem aktuellen Titel.',
    minutes: (minutes) => `${minutes} Min.`,
    endOfTrack: 'Am Titelende',
    currentTrackRemaining: 'Aktuelle Restzeit',
    cancelTimer: 'Sleep-Timer abbrechen',
    noActiveTrack: 'Für diese Aktion muss ein Titel aktiv sein.',
    noRemainingTime: 'Für den aktuellen Titel ist keine Restzeit verfügbar.',
    sleepSetFailed: 'Sleep-Timer konnte nicht geändert werden',
    playbackTitle: 'Wiedergabe',
    crossfadeTitle: 'Crossfade',
    crossfadeHint: 'Blendet Titel ineinander über. 0 Sek. schaltet Crossfade aus.',
    crossfadeDuration: (seconds) => `${seconds} Sek.`,
    crossfadeSaved: 'Wiedergabe-Einstellungen gespeichert.',
    crossfadeSaveFailed: 'Wiedergabe-Einstellungen konnten nicht gespeichert werden.',
    crossfadeLoadFailed: 'Wiedergabe-Einstellungen konnten nicht geladen werden.',
    djTransitionsEnabled: 'DJ-Übergänge',
    djTransitionsHint:
      'Passende Titel werden im Takt ineinander gemischt, mit angeglichenem Tempo. Alle anderen Übergänge folgen der Crossfade-Einstellung.',
    gaplessAlbumsEnabled: 'Alben lückenlos abspielen',
    gaplessAlbumsHint:
      'Aufeinanderfolgende Titel desselben Albums gehen ohne Crossfade oder DJ-Übergang ineinander über, etwa bei Live-Alben und DJ-Mixen.',
    releaseNotifications: {
      title: 'Benachrichtigungen',
      label: 'Benachrichtigungen bei Neuerscheinungen',
      hint: 'Zweimal täglich prüft die App, ob Künstler, denen du folgst, etwas Neues veröffentlicht haben, und meldet jede neue Veröffentlichung.',
      permissionDenied: 'Android erlaubt LoggeRythm keine Benachrichtigungen. Erlaube sie in den Systemeinstellungen und versuche es erneut.',
      blockedInSystem: 'Benachrichtigungen sind in den Systemeinstellungen blockiert',
      accessCheckFailed: 'Ob Android Benachrichtigungen erlaubt, konnte nicht geprüft werden.',
      saveFailed: 'Einstellung konnte auf diesem Gerät nicht gespeichert werden.',
      loadFailed: 'Einstellung konnte nicht gelesen werden.',
      channelName: 'Neuerscheinungen',
      channelDescription: 'Neue Alben und Singles von Künstlern, denen du folgst.',
      notificationTitle: (artist) => `Neu von ${artist}`,
      summaryTitle: (count) => `${count} Neuerscheinungen von Künstlern, denen du folgst`,
    },
    privacy: {
      title: 'Privatsphäre',
      description:
        'Alles ist standardmäßig aus. Diagnosedaten sieht nur der Betreiber, sie werden nach 90 Tagen gelöscht.',
      shareActivityLabel: 'Höraktivität teilen',
      shareActivityHint:
        'Freunde sehen deinen aktuellen Titel und Gerätenamen und können deiner Jam beitreten. Dafür müsst ihr euch gegenseitig folgen.',
      shareActivityLegacyHint:
        'Auf diesem Server können alle freigeschalteten Konten deinen aktuellen Titel und Gerätenamen sehen und deiner Jam beitreten.',
      shareActivityOn: 'Teilen der Höraktivität ist aktiviert.',
      shareActivityOff: 'Höraktivität ist jetzt privat.',
      transitionsLabel: 'Übergangs-Diagnose senden',
      transitionsHint:
        'Meldet, wenn ein Übergang zwischen zwei Titeln nicht wie geplant geklappt hat. Ausschalten löscht bereits gesendete Übergangsdaten.',
      transitionsOn: 'Übergangs-Diagnose wird gesendet.',
      transitionsOff: 'Übergangs-Diagnose ist aus; gesendete Daten wurden gelöscht.',
      audioPerformanceLabel: 'Audio-Leistungsdaten senden',
      audioPerformanceHint:
        'Meldet Aussetzer und Verzerrungen bei der Wiedergabe sowie Fehler im Hintergrund, etwa bei Downloads. Ausschalten löscht bereits gesendete Leistungsdaten.',
      audioPerformanceOn: 'Audio-Leistungsdaten werden gesendet.',
      audioPerformanceOff: 'Audio-Leistungsdaten sind aus; gesendete Daten wurden gelöscht.',
      includeTracksLabel: 'Titel in Diagnosedaten nennen',
      includeTracksHint:
        'Diagnosedaten dürfen die IDs der beteiligten Titel enthalten. Ausschalten entfernt sie aus bereits gesendeten Daten.',
      includeTracksOn: 'Diagnosedaten dürfen Titel nennen.',
      includeTracksOff: 'Diagnosedaten nennen keine Titel mehr.',
      loadFailed: 'Privatsphäre-Einstellungen konnten nicht geladen werden.',
      saveFailed: 'Einstellung konnte nicht gespeichert werden.',
      saveNotApplied: 'Auf dem Server gespeichert, aber auf diesem Gerät nicht übernommen.',
      deleteHeading: 'Gespeicherte Diagnosedaten',
      deleteLabel: 'Diagnosedaten löschen',
      deleteHint: 'Entfernt alle bisher gesendeten Diagnoseereignisse dieses Kontos sofort.',
      deleteTitle: 'Diagnosedaten löschen?',
      deleteWarning:
        'Alle Diagnoseereignisse, die deine Android-App an den Server gesendet hat, werden endgültig gelöscht. Deine Einstellungen bleiben unverändert.',
      deleteConfirm: 'Löschen',
      deleting: 'Wird gelöscht …',
      deleteNothing: 'Es waren keine Diagnosedaten gespeichert.',
      deleteDone: (count) => `${count} ${count === 1 ? 'Diagnoseereignis' : 'Diagnoseereignisse'} gelöscht.`,
      deleteFailed: 'Diagnosedaten konnten nicht gelöscht werden.',
    },
    storageTitle: 'Speicher & Downloads',
    storageDownloadsLabel: 'Offline-Downloads',
    storageDownloadsSummary: (count, size) =>
      `${count} Titel · ${size}`,
    storageFreeSpace: (size) => `${size} freier Gerätespeicher`,
    storageStreamCacheLabel: 'Zwischenspeicher',
    storageStreamCacheHint: 'Zuletzt gehörte Titel starten schneller und brauchen kein neues Datenvolumen.',
    storageMetricsFailed: 'Der belegte Speicher konnte nicht gelesen werden.',
    storageMetricsRetry: 'Speicherbelegung erneut lesen',
    streamCacheUsage: (used, max) => `${used} von ${max} belegt`,
    clearStreamCache: 'Zwischenspeicher leeren',
    clearingStreamCache: 'Wird geleert …',
    streamCacheCleared: 'Zwischenspeicher wurde geleert.',
    streamCacheClearFailed: 'Zwischenspeicher konnte nicht geleert werden.',
    downloadCancelFailed: 'Download konnte nicht abgebrochen werden.',
    wifiOnlyLabel: 'Nur über WLAN herunterladen',
    wifiOnlySaveFailed: 'WLAN-Einstellung konnte nicht gespeichert werden.',
    wifiDownloadQueued: 'Download vorgemerkt. Startet automatisch im WLAN.',
    wifiRequiredError:
      'Downloads sind auf WLAN beschränkt. Verbinde dich mit einem WLAN oder ändere die Einstellung im Profil.',
    autoLikedLabel: 'Lieblingstitel automatisch offline',
    autoLikedHint:
      'Neue Lieblingstitel werden automatisch geladen. Deine eigenen Downloads bleiben beim Entfernen erhalten.',
    autoLikedProgress: (offline, total) => `${offline} von ${total} Lieblingstiteln offline`,
    autoLikedSyncing: 'Lieblingstitel werden heruntergeladen …',
    autoLikedWaitingForWifi: 'Wartet auf WLAN',
    autoLikedSaveFailed: 'Einstellung für Lieblingstitel konnte nicht gespeichert werden.',
    autoLikedLikesFailed: 'Lieblingstitel konnten nicht geladen werden.',
    autoLikedLoadFailed: 'Einstellung für Lieblingstitel konnte nicht gelesen werden.',
    autoLikedFailedTitle: 'Nicht alle Lieblingstitel offline',
    autoLikedFailed: (count) => (count === 1
      ? '1 Lieblingstitel konnte nicht heruntergeladen werden.'
      : `${count} Lieblingstitel konnten nicht heruntergeladen werden.`),
    autoLikedRetry: 'Fehlgeschlagene Lieblingstitel erneut laden',
    autoLikedExcluded: (count) => `${count} ausgeschlossen`,
    autoLikedExcludedHint: 'Diese Lieblingstitel hast du per „Song-Download entfernen“ vom automatischen Offline-Speichern ausgenommen.',
    autoLikedExcludedUndo: 'Rückgängig',
    autoLikedExcludedUndoLabel: (count) => (count === 1
      ? 'Ausgeschlossenen Lieblingstitel wieder automatisch offline speichern'
      : `${count} ausgeschlossene Lieblingstitel wieder automatisch offline speichern`),
    autoLikedExcludedUndoFailed: 'Ausschlüsse konnten nicht zurückgesetzt werden.',
    autoMixLabel: 'Mixe offline halten',
    autoMixHint:
      'Deine „Für dich“-Mixe wie Auf Dauerschleife oder Dein Mix der Woche werden automatisch geladen und bei jeder Änderung aktualisiert. Titel, die du anders gespeichert hast, bleiben erhalten.',
    autoMixProgress: (offline, total) => `${offline} von ${total} Mix-Titeln offline`,
    autoMixSyncing: 'Mixe werden heruntergeladen …',
    autoMixWaitingForWifi: 'Wartet auf WLAN',
    autoMixSaveFailed: 'Einstellung für Mixe konnte nicht gespeichert werden.',
    autoMixLoadFailed: 'Einstellung für Mixe konnte nicht gelesen werden.',
    autoMixFailedTitle: 'Nicht alle Mix-Titel offline',
    autoMixFailed: (count) => (count === 1
      ? '1 Mix-Titel konnte nicht heruntergeladen werden.'
      : `${count} Mix-Titel konnten nicht heruntergeladen werden.`),
    autoMixRetry: 'Fehlgeschlagene Mix-Titel erneut laden',
    autoMixSyncFailed: 'Mixe konnten nicht offline aktualisiert werden.',
    playTopTrack: (title) => `Top-Titel „${title}“ abspielen`,
    openTopArtist: (name) => `Top-Künstler:in ${name} öffnen`,
    statActionFailed: 'Konnte aus der Statistik nicht geöffnet werden.',
    publicProfileTitle: 'Profil',
    publicProfileJoined: (date) => `Dabei seit ${date}`,
    publicProfilePlaylists: 'Öffentliche Playlists',
    publicProfileNoPlaylists: 'Keine öffentlichen Playlists vorhanden.',
    publicProfileLoadFailed: 'Profil konnte nicht geladen werden.',
    openUserProfile: (name) => `Profil von ${name} öffnen`,
    update: {
      titleVersion: 'App-Version',
      titleAvailable: 'Update verfügbar',
      titleUninstallable: 'Update nicht installierbar',
      installedVersion: (version) => `LoggeRythm ${version}`,
      installedBuild: (versionCode) => `Build ${versionCode}`,
      checking: 'Suche nach Updates…',
      upToDate: 'Du hast die neueste Version.',
      updatedTo: (version) => `Auf Version ${version} aktualisiert.`,
      lastChecked: (when) => `Zuletzt geprüft: ${when}`,
      justNow: 'gerade eben',
      minutesAgo: (minutes) => `vor ${minutes} Min.`,
      todayAt: (time) => `heute, ${time}`,
      checkedOnDay: (date, time) => `${date}, ${time}`,
      transition: (from, to) => `${from} → ${to}`,
      availableMeta: (size, date) => `${size} · veröffentlicht am ${date}`,
      releaseVersion: (version) => `Release ${version}`,
      notesLabel: 'Was ist neu',
      releaseLink: 'Alle Änderungen auf GitHub',
      install: (size) => `Installieren (${size})`,
      preparing: 'Installation wird vorbereitet…',
      downloading: (version) => `Version ${version} wird geladen und geprüft…`,
      progressLabel: 'Update-Download',
      confirm: (version) =>
        `Version ${version} ist geprüft. Bestätige die Installation im Android-Dialog.`,
      confirmHint:
        'Nach der Installation öffnest du die neue Version über die Benachrichtigung oder das App-Symbol. Kein Dialog zu sehen? Starte die Installation erneut.',
      progressWarning:
        'Die Fortschrittsanzeige des Downloads war fehlerhaft. Das geprüfte Update wurde trotzdem an Android übergeben.',
      restartInstall: 'Erneut starten',
      permission:
        'Android muss LoggeRythm erlauben, Apps zu installieren. Aktiviere „Dieser Quelle vertrauen“ und kehre dann zurück.',
      permissionContinue: 'Erlaubt – fortfahren',
      installedNewerName: (latest) =>
        `Diese Version ist neuer als das letzte Release (${latest}).`,
      installedNewerBuild: (build, latest, latestBuild) =>
        `Diese Installation (Build ${build}) ist neuer als Release ${latest} (Build ${latestBuild}). Android würde das Update ablehnen, deshalb wird es nicht angeboten.`,
      installedNewerHint:
        'Das passiert bei Test- und Entwicklungs-Builds. Sobald ein Release mit höherer Versionsnummer erscheint, wird es hier angeboten.',
      installedSameBuild: (latest, build) =>
        `Release ${latest} hat dieselbe Build-Nummer (${build}) wie diese Installation und kann deshalb nicht installiert werden.`,
      installedSameBuildHint:
        'Vermutlich ist die Zeile „Android-Versioncode“ im Release falsch. Sobald sie korrigiert ist, wird das Update hier angeboten.',
      viewRelease: 'Release auf GitHub ansehen',
      recheck: 'Erneut prüfen',
      retryInstall: 'Erneut versuchen',
      checkAnnouncement: {
        upToDate: 'Keine neue Version.',
        available: (version) => `Update ${version} verfügbar.`,
        uninstallable: (version) => `Update ${version} kann nicht installiert werden.`,
        installedNewer: 'Diese Installation ist neuer als das letzte Release.',
        installedSameBuild: (latest) =>
          `Release ${latest} hat dieselbe Build-Nummer und kann nicht installiert werden.`,
      },
      checkFailedTitle: 'Update-Prüfung fehlgeschlagen',
      installFailedTitle: 'Update fehlgeschlagen',
      finalFailureHint: {
        release:
          'Ein erneuter Versuch kann dieses Release nicht installieren. Alle Details stehen auf der Release-Seite.',
        device:
          'Ein erneuter Versuch kann dieses Release auf diesem Gerät nicht installieren. Die genaue Ursache steht in den Details oben.',
      },
      startupPhase: {
        check: 'Update-Prüfung fehlgeschlagen',
        pendingInstall: 'Ergebnis des letzten Updates unklar',
        installOutcome: 'Letztes Update nicht installiert',
        installOutcomeUnavailable: 'Status des letzten Updates nicht lesbar',
        appLocale: 'Sprache der Update-Hinweise nicht gesetzt',
      },
      updatedToast: (version) => `LoggeRythm wurde auf Version ${version} aktualisiert.`,
      startupFailureToast: (phase) => `${phase} – Details im Profil`,
      detail: (code, message) => `Details: ${code} – ${message}`,
      errors: {
        network: 'GitHub ist nicht erreichbar. Prüfe deine Internetverbindung.',
        rateLimited: (status) =>
          `GitHub-Limit für Update-Prüfungen erreicht (HTTP ${status}). Versuche es später erneut.`,
        http: (status) => `GitHub antwortete mit HTTP ${status}.`,
        releaseVersionCodeMissing: (version) =>
          `Release ${version} nennt keine Build-Nummer („Android-Versioncode“). Ohne sie lässt sich nicht prüfen, ob das Update installierbar ist.`,
        releaseVersionCodeAmbiguous: (version) =>
          `Release ${version} nennt mehrere Build-Nummern. Das Release muss korrigiert werden.`,
        releaseInvalid: 'Das GitHub-Release ist unvollständig oder ungültig.',
        installedVersionInvalid: (version) =>
          `Die installierte Version „${version}“ ist keine stabile Versionsnummer und lässt sich nicht vergleichen.`,
        markerInvalid: 'Der gespeicherte Stand des letzten Updates ist beschädigt und wurde verworfen.',
        permissionRequired:
          'LoggeRythm darf noch keine Apps installieren. Erlaube es in den Android-Einstellungen.',
        digestMismatch:
          'Die Prüfsumme des Downloads stimmt nicht mit GitHub überein. Es wurde nichts installiert.',
        signatureMismatch:
          'Das Update ist anders signiert als die installierte App. Android kann es nicht darüber installieren.',
        apkNotNewer: (version, build) =>
          `Das APK von Release ${version} ist nicht neuer als diese Installation (Build ${build}). Es wurde nichts installiert.`,
        apkVersionMismatch: (version) =>
          `Das heruntergeladene APK passt nicht zu Release ${version}. Es wurde nichts installiert.`,
        apkVersionCodeMismatch: (version) =>
          `Die Build-Nummer des APK passt nicht zur Angabe in Release ${version}. Es wurde nichts installiert.`,
        download: 'Der Download wurde abgebrochen.',
        installBusy: 'Es läuft bereits ein Update.',
        installSession: 'Android konnte die Installation nicht starten.',
        installAborted: 'Installation abgebrochen. Du kannst sie erneut starten.',
        installRejected: 'Android hat die Installation abgelehnt.',
        installIncompatible: 'Dieses Gerät erfüllt die Anforderungen des Updates nicht.',
        installBlocked: 'Eine Geräterichtlinie blockiert die Installation.',
        installConflict: 'Android meldet einen Konflikt mit der installierten App.',
        confirmationBlocked:
          'Android konnte die Installation nicht zur Bestätigung anzeigen, weil LoggeRythm im Hintergrund war und Benachrichtigungen blockiert sind. Starte sie erneut, während die App geöffnet ist.',
        outcomeUnsaved:
          'Android konnte den Stand des Updates nicht speichern. Starte die Installation erneut.',
        permissionSettingsUnavailable:
          'Android bietet keine Einstellung an, mit der LoggeRythm Apps installieren darf.',
        installedUnreadable: 'Android konnte die installierte Version von LoggeRythm nicht lesen.',
        moduleInvalidated: 'Der Updater wurde beendet, bevor er fertig war. Versuche es erneut.',
        appLocale:
          'Android konnte die App-Sprache nicht für die Update-Hinweise übernehmen. Sie erscheinen womöglich in einer anderen Sprache.',
        packageMismatch:
          'Das heruntergeladene APK gehört nicht zu LoggeRythm. Es wurde nichts installiert.',
        apkInvalid:
          'Das heruntergeladene APK ist ungültig oder unvollständig. Es wurde nichts installiert.',
        unknown: 'Unbekannter Fehler – Details stehen darunter.',
        unknownShort: 'Unbekannter Fehler.',
        linkFailed: 'Die Release-Seite konnte nicht geöffnet werden.',
      },
      safety: 'Nur signierte Releases aus LoggeL/LoggeRythm, vor der Installation geprüft.',
    },
    dangerTitle: 'Gefahrenbereich',
    deleteAccount: 'Konto löschen',
    deleteTitle: 'Konto dauerhaft löschen?',
    deleteWarning: 'Dieser Vorgang kann nicht rückgängig gemacht werden. Playlists, Likes und Hörverlauf werden gelöscht.',
    deleteCancel: 'Konto behalten',
    deleteConfirm: 'Endgültig löschen',
    deleting: 'Konto wird gelöscht…',
    deleteFailed: 'Konto konnte nicht gelöscht werden',
  },
  player: {
    preparing: 'Audiowiedergabe wird vorbereitet…',
    startFailedTitle: 'Audiowiedergabe konnte nicht gestartet werden',
    startFailedMessage: 'Die Audiowiedergabe konnte nicht vorbereitet werden. Versuche es erneut.',
    sessionRenewalFailedTitle: 'Player nicht neu angemeldet',
    sessionRenewalFailedMessage:
      'Der Player hat die aktuelle Anmeldung nicht übernommen. Titel aus dem Netz können stoppen. Starte die App neu.',
    playerErrorDismiss: 'Player-Fehler schließen',
    playerErrorShowDetails: 'Details anzeigen',
    playerErrorHideDetails: 'Details ausblenden',
    transferFailedTitle: 'Übertragung fehlgeschlagen',
    autoLibraryFailed: 'Android-Auto-Mediathek konnte nicht geladen werden',
    autoLibraryRefreshFailedMessage:
      'Die Wiedergabe bleibt verfügbar. Ziehe die Mediathek zum erneuten Laden nach unten.',
    autoLibraryReadyLog: '[LoggeRythm] Android-Auto-Mediathek ist bereit',
    notificationChannelName: 'Wiedergabe',
    autoLikedSongs: 'Lieblingstitel',
    autoBrowseRange: (first, last) => first === last ? `Eintrag ${first}` : `${first} bis ${last}`,
    autoBrowseLimited: (shown, total) => `Im Auto ${shown} von ${total}. Alle auf dem Handy.`,
    autoPlaylists: 'Playlists',
    autoDownloads: 'Downloads',
    autoHome: 'Start',
    autoRadio: 'Radio',
    autoDownloadedSongs: 'Heruntergeladene Titel',
    autoOfflineMix: 'Offline gespeicherter Mix',
    autoWeekly: 'Dein Mix der Woche',
    autoChill: 'Entspannt am Abend',
    autoDiscover: 'Entdecke Neues',
    autoRecent: 'Zuletzt gehört',
    autoReleaseRadar: 'Release Radar',
    autoDownloadedProgress: (downloaded, total) =>
      `${downloaded} von ${total} Titeln heruntergeladen`,
    autoFolderPlaylists: (count) => (count === 1 ? '1 Playlist' : `${count} Playlists`),
    bookkeepingFailedTitle: 'Wiedergabedaten konnten nicht aktualisiert werden',
    bookkeepingFailedMessage:
      'Wiedergabe und Warteschlange bleiben verfügbar. Hörverlauf oder Radio konnten nicht aktualisiert werden.',
    trackCreditsFailed: 'Mitwirkende des Titels konnten nicht geladen werden.',
    commandRejectedTitle: 'Player-Befehl fehlgeschlagen',
    downloadsOnlyTitle: 'Nur Downloads in der Warteschlange',
    downloadsOnlyMessage: 'Die Verbindung ist zu langsam. Es werden nur heruntergeladene Titel abgespielt.',
    sessionNotReady: 'Der Player konnte die Verbindung zum Wiedergabedienst nicht wiederherstellen. Tippe erneut auf den Titel.',
    recovery: {
      stoppedTitle: 'Wiedergabe angehalten',
      skippedTitle: 'Titel übersprungen',
      failedTitle: 'Wiederherstellung fehlgeschlagen',
      attempts: (count) => (count === 1 ? '1 Versuch' : `${count} Versuchen`),
      explanations: {
        network: 'Netzwerk weg oder Zeitüberschreitung',
        session: 'Anmeldung abgelaufen',
        authorization: 'Server verweigert den Zugriff',
        source: 'Titelquelle fehlt',
        backend: 'Server kann den Titel nicht liefern',
        renderer: 'Gerät kann den Titel nicht abspielen',
        unknown: 'Ursache unbekannt',
      },
      sessionExpired: (title) => `„${title}“: Sitzung abgelaufen. Neu anmelden. Warteschlange beibehalten.`,
      rateLimited: (title, seconds) =>
        `„${title}“: Deezer drosselt Anfragen. ${seconds === null ? 'Gleich noch einmal versuchen.' : `In ${seconds} s noch einmal versuchen.`} Downloads laufen weiter.`,
      skipped: (title, attempts, reason) => `„${title}“ nach ${attempts} übersprungen: ${reason}.`,
      skipFailed: (title, attempts) =>
        `„${title}“ nach ${attempts} nicht überspringbar. Angehalten, Warteschlange beibehalten.`,
      stopped: (title, attempts, reason, atQueueEnd) =>
        `„${title}“ nach ${attempts} nicht abspielbar: ${reason}.${
          atQueueEnd ? ' Ende der Warteschlange.' : ''
        } Angehalten, Warteschlange beibehalten.`,
      noActiveTrack: 'Player-Fehler ohne aktiven Titel. Angehalten.',
      unexpected: 'Unerwarteter Fehler bei der Wiederherstellung. Angehalten, Warteschlange beibehalten.',
      pauseFailed: 'Anhalten schlug auch fehl.',
    },
    openNowPlaying: (title, artist) => `Aktuelle Wiedergabe öffnen: ${title} von ${artist}`,
    openQueue: 'Warteschlange öffnen',
    closeNowPlaying: 'Aktuelle Wiedergabe schließen',
    nothingPlaying: 'Aktuell wird nichts wiedergegeben.',
    playingFrom: 'Wiedergabe aus',
    nowPlayingHeading: 'Jetzt läuft',
    nowPlayingTabs: {
      label: 'Ansicht der aktuellen Wiedergabe',
      playing: 'Jetzt läuft',
      lyrics: 'Songtext',
      similar: 'Ähnliche Titel',
    },
    similar: {
      title: 'Ähnliche Titel',
      loading: 'Ähnliche Titel werden geladen…',
      empty: 'Für diesen Titel wurden keine ähnlichen Songs gefunden.',
      loadFailed: 'Ähnliche Titel konnten nicht geladen werden.',
      offline: 'Du bist offline. Stelle eine Verbindung her und versuche es erneut.',
      retry: 'Ähnliche Titel erneut laden',
      refreshing: 'Ähnliche Titel werden aktualisiert…',
      cachedOffline: 'Du bist offline. Gespeicherte ähnliche Titel bleiben sichtbar.',
      cachedRefreshFailed:
        'Die Aktualisierung ist fehlgeschlagen. Gespeicherte ähnliche Titel bleiben sichtbar.',
      stale: 'Gespeicherte ähnliche Titel werden angezeigt.',
      playFailed: 'Ähnliche Titel konnten nicht wiedergegeben werden.',
      actionFailed: 'Die Titelaktion konnte nicht ausgeführt werden.',
      context: (seedTitle) => `Ähnliche Titel zu „${seedTitle}“`,
      started: (title) => `„${title}“ aus den ähnlichen Titeln wird wiedergegeben.`,
    },
    lyrics: {
      title: 'Songtext',
      loading: 'Songtext wird geladen…',
      empty: 'Für diesen Titel ist kein Songtext verfügbar.',
      loadFailed: 'Songtext konnte nicht geladen werden.',
      offline: 'Du bist offline. Stelle eine Verbindung her und versuche es erneut.',
      retry: 'Songtext erneut laden',
      refreshing: 'Songtext wird aktualisiert…',
      cachedOffline: 'Offline · Gespeicherter Songtext',
      cachedRefreshFailed: 'Songtext nicht aktualisiert.',
      stale: 'Gespeicherter Songtext wird angezeigt.',
      notSynchronized: 'Nicht synchronisiert',
      followActiveLine: 'Aktiver Zeile folgen',
      syncToCurrent: 'Zur aktuellen Zeile',
      autoScrollPaused: 'Automatisches Scrollen pausiert',
      aiGenerated: 'KI-transkribiert',
      source: (provider) => `Quelle: ${provider}`,
      sources: {
        lrclib: 'LRCLIB',
        loggerythmAi: 'LoggeRythm AI',
        external: 'Externe Quelle',
      },
      instrumentalLine: '♪',
      lineLabel: (text, timestamp) => `${text}, bei ${timestamp}`,
      lineSeekHint: 'Springt zu dieser Stelle im Titel',
      aiVariant: 'KI-Text',
      aiPending: 'KI-Text wird geladen…',
      aiFailed: 'KI-Text konnte nicht geladen werden.',
      aiUnavailable: 'Kein KI-Text verfügbar.',
      showAiVariant: 'KI-transkribierten Songtext anzeigen',
      selectLines: 'Zeilen für Songtext-Karte auswählen',
      selectLinesHint: 'Lange drücken, um Zeilen für eine Songtext-Karte auszuwählen',
      extendSelectionHint: 'Erweitert die Auswahl bis zu dieser Zeile',
      selectionCount: (count, max) => `${count} von ${max} Zeilen`,
      selectionLimit: (max) => `Höchstens ${max} Zeilen pro Karte`,
      cancelSelection: 'Auswahl beenden',
      share: 'Teilen',
      shareCard: 'Songtext-Karte teilen',
      shareCardFailed: 'Songtext-Karte konnte nicht geteilt werden.',
      translate: 'Übersetzung',
      showTranslation: 'Übersetzung unter jeder Zeile anzeigen',
      translating: 'Songtext wird übersetzt…',
      translationFailed: 'Übersetzung fehlgeschlagen.',
      translationUnavailable: 'Übersetzung ist auf dem Server nicht eingerichtet.',
      translationAlreadyInLanguage: 'Der Songtext ist bereits auf Deutsch.',
      translationMismatch: 'Die Übersetzung passt nicht zum angezeigten Songtext.',
    },
    sleepTimer: 'Timer & Wecker',
    sleepTimerActive: (label) => `Sleep-Timer aktiv: ${label}`,
    sleepTimerSheetClose: 'Timer & Wecker schließen',
    sleepTimerAlarmSet: (time) => `Timer & Wecker, Wecker um ${time}`,
    shareTrack: 'Titel teilen',
    shareFailed: 'Teilen fehlgeschlagen',
    moreTrackActions: 'Weitere Titelaktionen',
    playbackPosition: 'Wiedergabeposition',
    buffering: 'Titel wird gepuffert…',
    likeTrack: 'Titel mit „Gefällt mir“ markieren',
    unlikeTrack: '„Gefällt mir“ entfernen',
    likeFailed: '„Gefällt mir“ konnte nicht geändert werden',
    favoriteSyncFailed: 'Favoritenstatus konnte nicht aktualisiert werden',
    radioInterrupted: 'Wiedergabe unterbrochen',
    radioResume: 'Deine Warteschlange ist wieder da. Drücke Play zum Fortsetzen.',
    radioReopen: 'Öffne die App erneut, um die gespeicherte Warteschlange zu laden.',
    likedTrack: (title) => `„${title}“ wurde mit „Gefällt mir“ markiert.`,
    unlikedTrack: (title) => `„Gefällt mir“ wurde für „${title}“ entfernt.`,
    likeStateUnavailable: (title) => `„Gefällt mir“-Status für „${title}“ nicht verfügbar`,
    likeStateLoading: (title) => `„Gefällt mir“-Status für „${title}“ wird geladen`,
    retryLikeState: (title) => `„Gefällt mir“-Status für „${title}“ erneut laden`,
    likeStateOffline: 'Du bist offline. Erneut versuchen, sobald eine Verbindung besteht.',
    likeStateLoadFailed: 'Der Status konnte nicht geladen werden. Erneut versuchen.',
    likeStateRefreshing: 'Der gespeicherte Status wird im Hintergrund aktualisiert.',
    likeStateStale: 'Gespeicherter „Gefällt mir“-Status wird angezeigt.',
    enableShuffle: 'Zufällige Wiedergabe aktivieren',
    disableShuffle: 'Zufällige Wiedergabe deaktivieren',
    changeRepeatMode: 'Wiederholungsmodus ändern',
    repeatOff: 'Wiederholung aus',
    repeatAll: 'Alle Titel wiederholen',
    repeatOne: 'Aktuellen Titel wiederholen',
    playPauseFailed: 'Wiedergabe/Pause fehlgeschlagen',
    nextFailed: 'Nächster Titel konnte nicht gestartet werden',
    previousFailed: 'Vorheriger Titel konnte nicht gestartet werden',
    seekFailed: 'Springen im Titel fehlgeschlagen',
    shuffleFailed: 'Zufällige Wiedergabe konnte nicht geändert werden',
    repeatFailed: 'Wiederholungsmodus konnte nicht geändert werden',
  },
  search: {
    inputLabel: 'Titel, Songtexte, Alben, Künstler und Playlists durchsuchen',
    placeholder: 'Titel, Künstler, Songtexte…',
    clear: 'Suche leeren',
    preparing: 'Suche wird vorbereitet…',
    searching: 'Suche läuft…',
    minimumQueryHint: 'Gib mindestens zwei Zeichen ein.',
    lyricShort: 'Gib zwei Wörter oder ein Wort mit mindestens vier Zeichen ein.',
    lyricLong: 'Suche nach höchstens 24 Wörtern und 160 Zeichen.',
    lyricUntimed: 'Ohne Zeitmarke',
    lyricNear: 'Ähnliche Zeile',
    lyricTimes: (count, expanded) => expanded ? 'Weniger Stellen' : 'Alle ' + count + ' Stellen',
    lyricLocal: 'Zeitmarken sind bei lokaler Wiedergabe verfügbar.',
    lyricJump: (title, time) => title + ' ab ' + time + ' abspielen',
    noResults: 'Keine Ergebnisse gefunden.',
    noResultsFor: (query) => `Keine Ergebnisse für „${query}“ gefunden.`,
    partialError: 'Einige Suchergebnisse konnten nicht geladen werden.',
    libraryLikesOffline:
      'Lieblingstitel sind offline nicht verfügbar. Stelle eine Verbindung her und versuche es erneut.',
    libraryLikesLoadFailed:
      'Lieblingstitel konnten nicht geladen werden und fehlen in diesen Treffern.',
    remoteOffline: (section) => `${section} ist offline nicht verfügbar. Stelle eine Verbindung her und versuche es erneut.`,
    remoteLoadFailed: (section) => `${section} konnte nicht geladen werden.`,
    remoteRateLimited: (section) =>
      `${section}: Zu viele Anfragen. Bitte warte kurz und versuche es erneut.`,
    remoteRateLimitedWait: (section, seconds) =>
      `${section}: Zu viele Anfragen. Versuche es in ${seconds} Sek. erneut.`,
    remoteCachedOffline: (section) => `${section}: Du bist offline. Gespeicherte Daten bleiben sichtbar.`,
    remoteCachedRefreshFailed: (section) => `${section}: Aktualisierung fehlgeschlagen. Gespeicherte Daten bleiben sichtbar.`,
    remoteCachedRateLimited: (section) =>
      `${section}: Zu viele Anfragen. Gespeicherte Daten bleiben sichtbar.`,
    remoteCachedRateLimitedWait: (section, seconds) =>
      `${section}: Zu viele Anfragen. Versuche es in ${seconds} Sek. erneut. Gespeicherte Daten bleiben sichtbar.`,
    rateLimited: 'Zu viele Suchanfragen. Bitte warte kurz und versuche es erneut.',
    rateLimitedWait: (seconds) => `Zu viele Suchanfragen. Versuche es in ${seconds} Sek. erneut.`,
    remoteLoading: (section) => `${section} wird geladen…`,
    remoteRefreshing: (section) => `${section} wird aktualisiert…`,
    remoteStale: (section) => `${section}: Gespeicherte Daten werden angezeigt.`,
    retrySection: (section) => `${section} erneut laden`,
    metadataTitle: 'Zusätzliche Titeldetails',
    tabs: { all: 'Alle', lyrics: 'Songtexte', track: 'Titel', album: 'Alben', artist: 'Künstler:innen', playlist: 'Playlists', profile: 'Leute' },
    sortLabel: 'Sortierung',
    sortSheetClose: 'Sortierung schließen',
    sorts: {
      relevance: 'Relevanz',
      title: 'Titel A–Z',
      durationAscending: 'Dauer aufsteigend',
      durationDescending: 'Dauer absteigend',
    },
    browseTitle: 'Zum Stöbern',
    browsePrompt: 'Wonach suchst du?',
    browseLoading: 'Genres werden geladen…',
    recentTitle: 'Zuletzt gesucht',
    recentClear: 'Verlauf löschen',
    recentClearLabel: 'Suchverlauf löschen',
    recentEmpty: 'Noch keine letzten Suchanfragen.',
    recentOpen: (query) => `Erneut suchen: ${query}`,
    recentRemove: (query) => `Aus Suchverlauf entfernen: ${query}`,
    recentLoadFailed: 'Suchverlauf konnte nicht geladen werden.',
    recentSaveFailed: 'Suchverlauf konnte nicht gespeichert werden.',
    trackDuration: (duration) => `Dauer ${duration}`,
    trackPlayCount: (plays, listeners) =>
      `${plays.toLocaleString('de-DE')} Wiedergaben · ${listeners.toLocaleString('de-DE')} Hörer:innen (Last.fm)`,
    trackPopularity: (percent) => `Popularität ${percent} %`,
    trackDeviceCache: (duration) => `Gerätecache ${duration}`,
    trackServerCached: 'Auf dem Server gespeichert',
    playlistLoading: 'Playlist wird geladen…',
    playlistLoadFailed: 'Playlist konnte nicht geladen werden',
    playFailed: 'Suchergebnis konnte nicht wiedergegeben werden',
    radioFailed: 'Titel läuft, aber das Titelradio konnte nicht geladen werden',
    importTitle: 'Von Spotify importieren',
    importOpen: 'Spotify-Link importieren',
    importClose: 'Spotify-Import schließen',
    importIntro: 'Spotify-Link zu einem Titel, Album oder einer Playlist einfügen. Abgespielt wird über Deezer.',
    importInputLabel: 'Spotify-Link',
    importPlaceholder: 'https://open.spotify.com/playlist/…',
    importResolve: 'Importieren',
    importResolving: 'Spotify-Link wird mit Deezer abgeglichen…',
    importInvalid: 'Teile oder füge einen gültigen Spotify-Link für Titel, Album oder Playlist ein.',
    importAmbiguous: 'Der geteilte Text enthält mehrere verschiedene Spotify-Links.',
    importTooLong: 'Der geteilte Text ist zu lang.',
    importResolveFailed: 'Spotify-Link konnte nicht aufgelöst werden',
    importType: { track: 'Titel', album: 'Album', playlist: 'Playlist' },
    importMatched: (matched, total) => `${matched} von ${total} Titeln über Deezer gefunden`,
    importUnmatched: (count) => `${count} nicht verfügbar`,
    importTruncated: (sourceTotal, processed) =>
      `${sourceTotal} Titel insgesamt; die ersten ${processed} wurden verarbeitet.`,
    importPlayAll: 'Alle abspielen',
    importSaveTitle: 'In deiner Bibliothek speichern',
    importNewPlaylistName: 'Name der neuen Playlist',
    importCreateAndSave: 'Neue Playlist erstellen',
    importExistingPlaylists: 'Oder zu einer vorhandenen Playlist hinzufügen',
    importNoPlaylists: 'Noch keine vorhandene Playlist.',
    importSaveToPlaylist: (name) => `Alle zu „${name}“ hinzufügen`,
    importSaving: 'Speichert…',
    importSaved: (added, name) =>
      `${added} ${added === 1 ? 'Titel wurde' : 'Titel wurden'} in „${name}“ gespeichert.`,
    importSaveFailed: 'Import konnte nicht gespeichert werden',
    importUnmatchedTitle: 'Nicht auf Deezer gefunden',
    importStarting: 'Startet…',
    importStartFailed: (detail) => `Import konnte nicht gestartet werden: ${detail}`,
    importServerUnreachable: 'Der Server ist nicht erreichbar.',
    importServerNoDetail: 'Der Server hat keinen Grund genannt.',
    importBackgroundHint: 'Läuft im Hintergrund weiter – das Ergebnis findest du unter „Deine Importe“.',
    importReadingLink: 'Spotify-Link wird gelesen…',
    importProgressLabel: 'Import-Fortschritt',
    importJobsTitle: 'Deine Importe',
    importJobsLoading: 'Deine Importe werden geladen…',
    importJobsLoadFailed: (detail) => `Deine Importe konnten nicht geladen werden: ${detail}`,
    importJobQueued: 'Wartet auf Start…',
    importJobReading: 'Liest die Titel von Spotify…',
    importJobProgress: (processed, total, matched) =>
      `${processed}/${total} abgeglichen · ${matched} gefunden`,
    importJobDone: (matched, total) => `Fertig · ${matched}/${total} Titel gefunden`,
    importJobFailed: (error) => `Fehlgeschlagen: ${error}`,
    importJobNoServerError: 'ohne Fehlermeldung vom Server',
    importJobOpen: 'Öffnen',
    importJobOpenLabel: (title) => `Import öffnen: ${title}`,
    importJobCancel: (title) => `Import abbrechen: ${title}`,
    importJobRemove: (title) => `Import entfernen: ${title}`,
    importJobCancelConfirmTitle: 'Import abbrechen?',
    importJobCancelConfirmMessage: (title) =>
      `„${title}“ wird abgebrochen. Der bisherige Fortschritt geht verloren.`,
    importJobCancelConfirm: 'Import abbrechen',
    importJobKeepRunning: 'Weiterlaufen lassen',
    importJobRemoveFailed: (detail) => `Import konnte nicht entfernt werden: ${detail}`,
    importJobResultLoading: 'Importierte Titel werden geladen…',
    importJobResultFailed: 'Die importierten Titel konnten nicht geladen werden',
    importFinishedNotice: (title, matched, total) =>
      `Spotify-Import fertig: ${title} (${matched}/${total} Titel). Abholen unter Suche → Spotify-Import.`,
    importFailedNotice: (title) => `Spotify-Import fehlgeschlagen: ${title}`,
    sections: {
      library: 'In deiner Bibliothek',
      tracks: 'Titel', albums: 'Alben', artists: 'Künstler:innen', playlists: 'Playlists', profiles: 'Leute',
    },
    openAlbum: (title, artist) => `Album „${title}“ von ${artist} öffnen`,
    openArtist: (name) => `Künstlerprofil von ${name} öffnen`,
    openPlaylist: (title, count) => `Playlist „${title}“ öffnen, ${count} Titel`,
    openGenre: (name) => `Genre ${name} öffnen`,
    openProfile: (name) => `Profil von ${name} öffnen`,
    profileFollow: { mutual: 'Ihr folgt euch', following: 'Gefolgt', followsYou: 'Folgt dir' },
    topResult: 'Top-Ergebnis',
    sharedTrack: 'Geteilter Titel',
    sharedTrackFailed: 'Der geteilte Titel konnte nicht geladen werden.',
    noResultsHint: 'Prüfe die Schreibweise oder versuche es mit einem anderen Begriff.',
  },
  library: {
    openLikedSongs: 'Lieblingstitel öffnen',
    noPlaylists: 'Noch keine Playlists vorhanden.',
    playlistLabel: (name, count) => `${name}, ${count} ${count === 1 ? 'Titel' : 'Titel'}`,
    loadingPlaylists: 'Playlists werden geladen…',
  },
  playlist: {
    noTracks: 'Hier sind noch keine Titel.',
    loadingTracks: 'Titel werden geladen…',
  },
  trackActions: {
    moreActionsHint: 'Lange drücken für weitere Titelaktionen',
    moreActionsLabel: 'Weitere Titelaktionen öffnen',
    playNext: 'Als Nächstes spielen',
    addToQueue: 'Zur Warteschlange hinzufügen',
    openRadio: 'Zum Song-Radio',
    addToPlaylist: 'Zu Playlist hinzufügen…',
    download: 'Song herunterladen',
    removeDownload: 'Song-Download entfernen',
    downloadFailed: 'Song konnte nicht heruntergeladen werden',
    removeDownloadFailed: 'Song-Download konnte nicht entfernt werden',
    downloadSucceeded: (title) => `„${title}“ wurde heruntergeladen.`,
    removeDownloadSucceeded: (title) => `Der Download von „${title}“ wurde entfernt.`,
    openAlbum: (title) => `Album „${title}“ öffnen`,
    openArtist: (name) => `Künstlerprofil von ${name} öffnen`,
    share: 'Teilen',
    shareFailed: 'Titel konnte nicht geteilt werden',
    shareSucceeded: (title) => `„${title}“ wurde geteilt.`,
    searchPlaylistsPlaceholder: 'Playlists filtern…',
    alreadyInPlaylist: 'Bereits enthalten',
    addToSelectedPlaylists: (count) => `Zu ${count} Playlists hinzufügen`,
    addedToMultiplePlaylists: (title, count) => `„${title}“ wurde zu ${count} Playlists hinzugefügt.`,
    remove: 'Aus dieser Playlist entfernen',
    removeFailed: 'Entfernen aus der Playlist fehlgeschlagen',
    removeSucceeded: (title) => `„${title}“ wurde aus der Playlist entfernt.`,
    navigationUnavailable: 'Dieses Titeldetail kann gerade nicht geöffnet werden.',
    addToPlaylistTitle: 'Zu Playlist hinzufügen',
    addToPlaylistFailed: 'Hinzufügen zur Playlist fehlgeschlagen',
    addToPlaylistSucceeded: (title) => `„${title}“ wurde zur Playlist hinzugefügt.`,
    addToNamedPlaylist: (title, playlist) => `„${title}“ zu „${playlist}“ hinzufügen`,
    addToNamedPlaylistSucceeded: (title, playlist) =>
      `„${title}“ wurde zu „${playlist}“ hinzugefügt.`,
    newPlaylist: 'Neue Playlist',
    newPlaylistName: 'Name der neuen Playlist',
    createAndAdd: 'Erstellen und hinzufügen',
    createPlaylistFailed: 'Playlist konnte nicht erstellt werden',
    loadingPlaylists: 'Playlists werden geladen…',
    noPlaylists: 'Noch keine Playlists. Erstelle oben eine neue.',
    playlistTrackCount: (count) => `${count} Titel`,
    playlistCollaborativeCount: (count) => `Gemeinsam · ${count} Titel`,
    playlistSharedTrackCount: (owner, count) => `Von ${owner} · ${count} Titel`,
    close: 'Titelaktionen schließen',
    back: 'Zurück',
    backToPlaylists: 'Zur Playlist-Auswahl zurückkehren',
    playNextFailed: '„Als Nächstes spielen“ fehlgeschlagen',
    addToQueueFailed: 'Hinzufügen zur Warteschlange fehlgeschlagen',
    actionFailed: 'Die Titelaktion konnte nicht abgeschlossen werden.',
    playNextSucceeded: (title) => `„${title}“ wird als Nächstes wiedergegeben.`,
    addToQueueSucceeded: (title) => `„${title}“ wurde zur Warteschlange hinzugefügt.`,
    playStats: (count, lastPlayed) =>
      `${count.toLocaleString('de-DE')}× gehört · zuletzt ${lastPlayed}`,
    neverPlayed: 'Noch nie gehört',
    playStatsLoading: 'Hörstatistik wird geladen…',
    playStatsUnavailable: 'Statistik nicht verfügbar',
  },
  queue: {
    title: 'Warteschlange',
    upcomingCount: (count) => `${count} ${count === 1 ? 'Titel' : 'Titel'} als Nächstes`,
    close: 'Warteschlange schließen',
    done: 'Fertig',
    loading: 'Warteschlange wird geladen…',
    emptyTitle: 'Deine Warteschlange ist leer.',
    emptyDetail: 'Füge einen Titel aus der Suche oder Mediathek hinzu.',
    clearUpcoming: 'Nächste löschen',
    clearUpcomingHint: 'Entfernt alle Titel nach dem aktuell wiedergegebenen Titel',
    clearUpcomingFailed: 'Die nächsten Titel konnten nicht gelöscht werden',
    changeFailed: 'Warteschlange nicht geändert',
    shuffleEnabled: 'Die Kontexttitel wurden gemischt. Manuell eingereihte Titel bleiben vorne.',
    orderRestored: 'Die ursprüngliche Reihenfolge der Kontexttitel wurde wiederhergestellt.',
    clearedUpcoming: (count) =>
      `${count} ${count === 1 ? 'kommender Titel wurde' : 'kommende Titel wurden'} gelöscht.`,
    historySection: 'Bereits gespielt',
    currentSection: 'Aktueller Titel',
    manualSection: 'Manuell als Nächstes',
    contextSection: (label) => `Weiter aus „${label}“`,
    unknownContext: 'Wiedergabekontext',
    legacyContextLabel: (type) => ({
      album: 'Album',
      artist: 'Künstler:in',
      chart: 'Charts',
      collection: 'Sammlung',
      discover: 'Entdecken',
      genre: 'Genre',
      home: 'Start',
      liked: 'Lieblingstitel',
      party: 'Jam',
      playlist: 'Playlist',
      radio: 'Radio',
      recent: 'Zuletzt gehört',
      search: 'Suche',
    })[type],
    recentContext: 'Zuletzt gehört',
    trackRadioContext: (title) => `Titelradio: „${title}“`,
    manualPriority: 'MANUELL EINGEREIHT',
    currentlyPlaying: 'WIRD WIEDERGEGEBEN',
    currentTrackSuffix: ', wird gerade wiedergegeben',
    skipHint: 'Zu diesem Titel springen',
    trackOptions: 'Titeloptionen',
    loadFailed: 'Warteschlange konnte nicht geladen werden',
    skipLabel: (title, artist, active) =>
      `${title} von ${artist}${active ? ', wird gerade wiedergegeben' : ''}`,
    skipFailed: (title) => `Springen zu „${title}“ fehlgeschlagen`,
    skippedTo: (title) => `Zu „${title}“ gesprungen.`,
    moveUp: (title) => `„${title}“ nach oben verschieben`,
    moveDown: (title) => `„${title}“ nach unten verschieben`,
    moveUpFailed: (title) => `„${title}“ konnte nicht nach oben verschoben werden`,
    moveDownFailed: (title) => `„${title}“ konnte nicht nach unten verschoben werden`,
    movedUp: (title) => `„${title}“ wurde nach oben verschoben.`,
    movedDown: (title) => `„${title}“ wurde nach unten verschoben.`,
    moveNext: 'Als Nächstes',
    moveNextFailed: (title) => `„${title}“ konnte nicht als Nächstes eingereiht werden`,
    movedNext: (title) => `„${title}“ kommt als Nächstes.`,
    reorder: (title) => `„${title}“ verschieben`,
    reorderHint: 'Ziehen, um den Titel umzusortieren. Tippen blendet die Schaltflächen zum Verschieben ein.',
    remove: (title) => `„${title}“ aus der Warteschlange entfernen`,
    cannotRemoveCurrent: (title) =>
      `Der aktuell wiedergegebene Titel „${title}“ kann nicht entfernt werden`,
    removeFailed: (title) => `„${title}“ konnte nicht entfernt werden`,
    removed: (title) => `„${title}“ wurde aus der Warteschlange entfernt.`,
    nowPlayingSection: 'Jetzt läuft',
    upNextSection: 'Als Nächstes',
    autoplayNextTitle: 'Danach: Titelradio',
    autoplayNextDetail: 'Wenn die Warteschlange endet, laufen automatisch ähnliche Titel weiter.',
    autoplayOffTitle: 'Autoplay ist aus',
    autoplayOffDetail: 'Die Wiedergabe stoppt nach dem letzten Titel.',
    radioContinuesTitle: 'Titelradio läuft weiter',
    radioContinuesDetail: 'Ähnliche Titel werden automatisch nachgeladen.',
  },
  party: {
    eyebrow: 'Gemeinsam hören',
    defaultName: 'Jam',
    live: 'Live',
    stale: 'Nicht aktuell',
    youAreHost: 'Du bist Host',
    hostedBy: (name) => `Host: ${name}`,
    memberCount: (count) => (count === 1 ? '1 Person' : `${count} Personen`),
    codeLabel: 'Jam-Code',
    share: 'Einladungslink teilen',
    shareMessage: (name, url) => `Hör mit in der Jam „${name}“: ${url}`,
    shareFailed: (detail) => `Der Einladungslink konnte nicht geteilt werden: ${detail}`,
    leave: 'Jam verlassen',
    leaving: 'Jam wird verlassen…',
    leaveConfirmTitle: 'Jam verlassen?',
    leaveConfirmHost: 'Du steuerst als Host die Wiedergabe für alle in dieser Jam.',
    leaveConfirmMember:
      'Deine Wiedergabe folgt danach nicht mehr dem Host. Über den Einladungslink kannst du wieder beitreten.',
    leaveConfirm: 'Verlassen',
    leaveStay: 'Bleiben',
    leaveFailed: (detail) => `Die Jam konnte nicht verlassen werden: ${detail}`,
    followHint: 'Deine Wiedergabe folgt dem Host automatisch.',
    detachedTitle: 'Deine Wiedergabe folgt der Jam nicht mehr',
    detachedBody: 'Du hast andere Musik gestartet. Die Jam läuft ohne dich weiter.',
    rejoinPlayback: 'Wieder mithören',
    syncFailed: (detail) => `Die Wiedergabe konnte nicht mit der Jam abgeglichen werden: ${detail}`,
    broadcastFailed: (detail) => `Die Wiedergabe konnte nicht an die Jam gesendet werden: ${detail}`,
    joining: 'Jam wird geöffnet…',
    joinFailedTitle: 'Beitritt nicht möglich',
    joinFailed: (detail) => `Beitritt zur Jam fehlgeschlagen: ${detail}`,
    retryJoin: 'Erneut versuchen',
    loadFailed: (detail) => `Die Jam ist nicht aktuell: ${detail}`,
    reload: 'Erneut laden',
    invalidCodeTitle: 'Ungültiger Jam-Link',
    invalidCodeBody: 'Dieser Link enthält keinen gültigen Jam-Code.',
    back: 'Zurück',
    serverUnreachable: 'Der Server ist nicht erreichbar. Prüfe deine Verbindung.',
    serverNoDetail: (status) => `Der Server hat mit HTTP ${status} geantwortet, ohne Begründung.`,
    streamEnded: 'Der Server hat die Live-Verbindung beendet.',
    streamNetwork: 'Die Live-Verbindung ist abgebrochen (Netzwerkfehler).',
    streamTimeout: 'Die Live-Verbindung hat das Zeitlimit überschritten.',
    streamRejected: (status, detail) =>
      detail === ''
        ? `Der Server hat die Live-Verbindung abgelehnt (HTTP ${status}).`
        : `Der Server hat die Live-Verbindung abgelehnt (HTTP ${status}): ${detail}`,
    searchLabel: 'Songs für die Jam suchen',
    searchPlaceholder: 'Titel oder Künstler:in',
    searching: 'Suche läuft…',
    searchFailed: (detail) => `Die Suche ist fehlgeschlagen: ${detail}`,
    searchEmpty: (query) => `Keine Songs für „${query}“ gefunden.`,
    add: (title) => `„${title}“ zur Jam hinzufügen`,
    added: (title) => `„${title}“ ist jetzt in der Jam.`,
    addFailed: (title, detail) => `„${title}“ konnte nicht hinzugefügt werden: ${detail}`,
    queueTitle: 'Jam-Warteschlange',
    queueEmpty: 'Noch keine Songs. Such oben nach Titeln und füg sie hinzu.',
    nowPlaying: 'Läuft gerade',
    addedBy: (name) => `von ${name}`,
    addedByYou: 'von dir',
    playAt: (title) => `„${title}“ für alle abspielen`,
    trackActions: (title) => `Aktionen für „${title}“`,
    trackPosition: (position, total) => `Platz ${position} von ${total}`,
    moveUpAction: 'Nach oben verschieben',
    moveDownAction: 'Nach unten verschieben',
    removeAction: 'Aus der Jam entfernen',
    remove: (title) => `„${title}“ aus der Jam entfernen`,
    playFailed: (title, detail) => `„${title}“ konnte nicht abgespielt werden: ${detail}`,
    moveFailed: (title, detail) => `„${title}“ konnte nicht verschoben werden: ${detail}`,
    removeFailed: (title, detail) => `„${title}“ konnte nicht entfernt werden: ${detail}`,
    loadReady: 'Geladen',
    loadLoading: 'Lädt…',
    loadQueued: 'Wartet aufs Laden',
    loadFailedState: (reason) => `Laden fehlgeschlagen: ${reason}`,
    loadIdle: 'Nicht geladen',
    buffering: 'Puffert…',
    membersTitle: 'Dabei',
    hostBadge: 'Host',
    guestBadge: 'Gast',
    startParty: 'Jam starten',
    startingParty: 'Jam wird gestartet…',
    startPartyFailed: (detail) => `Die Jam konnte nicht gestartet werden: ${detail}`,
    activeTitle: (name) => (name === null ? 'Jam läuft' : `Jam „${name}“ läuft`),
    openParty: 'Zur Jam',
    queueLocked: 'Diese Warteschlange gehört zur Jam. Bearbeite sie in der Jam.',
    addedToParty: (title) => `„${title}“ wurde zur Jam hinzugefügt.`,
    endJam: 'Jam beenden',
    endingJam: 'Jam wird beendet…',
    endConfirmTitle: 'Jam für alle beenden?',
    endConfirmBody: 'Die Jam wird sofort beendet und alle Teilnehmenden werden getrennt.',
    endConfirm: 'Beenden',
    endFailed: (detail) => `Die Jam konnte nicht beendet werden: ${detail}`,
    endedNotice: 'Der Host hat diese Jam beendet.',
    kickedNotice: 'Du wurdest aus dieser Jam entfernt.',
    unavailableNotice: 'Diese Jam gibt es nicht mehr.',
    accessLostNotice: 'Du hast keinen Zugriff mehr auf diese Jam.',
    accountExpiredNotice: 'Deine Anmeldung ist abgelaufen. Melde dich erneut an, um an der Jam teilzunehmen.',
    guestExpiredNotice: 'Dein Gastzugang ist nicht mehr gültig. Du kannst einer Jam mit einem Code beitreten.',
    disconnectHere: 'Nur hier trennen',
    disconnectHint: 'Du kannst dieses Gerät trennen. Die Jam läuft für die anderen weiter und du kannst dort noch als Mitglied erscheinen.',
    disconnectedNotice: 'Dieses Gerät ist getrennt. Auf dem Server kannst du noch als Mitglied erscheinen.',
    renameLabel: 'Jam-Name',
    renamePlaceholder: 'Name der Jam',
    renameSave: 'Speichern',
    renameFailed: (detail) => `Der Jam-Name konnte nicht geändert werden: ${detail}`,
    guestsCanControlLabel: 'Andere dürfen Wiedergabe steuern',
    guestsCanControlHint: 'Teilnehmende können pausieren, überspringen und die Warteschlange sortieren.',
    settingsFailed: (detail) => `Jam-Einstellungen konnten nicht gespeichert werden: ${detail}`,
    sharedControlHint: 'Alle Teilnehmenden können Wiedergabe und Warteschlange steuern.',
    listenOnDevice: 'Auf diesem Gerät mithören',
    controlOnly: 'Nur steuern (ohne Audio)',
    controlOnlyHint: 'Audio bleibt hier stumm – ideal, wenn du im selben Raum die Anlage steuerst.',
    kickMember: (name) => `${name} aus der Jam entfernen`,
    kickConfirmTitle: 'Teilnehmende entfernen?',
    kickConfirmBody: (name) => `${name} wird aus dieser Jam getrennt.`,
    kickConfirm: 'Entfernen',
    kickFailed: (name, detail) => `${name} konnte nicht entfernt werden: ${detail}`,
    playNext: (title) => `„${title}“ als Nächstes in der Jam spielen`,
    playNextAdded: (title) => `„${title}“ läuft als Nächstes in der Jam.`,
    playNextFailed: (title, detail) => `„${title}“ konnte nicht als Nächstes eingereiht werden: ${detail}`,
    upNextTitle: 'Als Nächstes in der Jam',
    playedEarlierTitle: 'Bereits gespielt',
    joinByCodeTitle: 'Einer Jam beitreten',
    joinCodeLabel: '6-stelliger Jam-Code',
    joinCodePlaceholder: 'z. B. ABC123',
    joinSubmit: 'Beitreten',
    joinInvalidCode: 'Bitte gib einen gültigen 6-stelligen Code ein.',
    inJamStrip: (name, count) =>
      `${name} · ${count === 1 ? '1 Person' : `${count} Personen`}`,
    controlledByHost: (host) => `Wiedergabe wird von ${host} gesteuert`,
    playbackControlFailed: (detail) => `Wiedergabe-Befehl fehlgeschlagen: ${detail}`,
    restoreActiveFailed: (detail) => `Aktive Jam konnte nicht wiederhergestellt werden: ${detail}`,
    guestJoinButton: 'Als Gast einer Jam beitreten',
    guestJoinTitle: 'Als Gast beitreten',
    guestJoinSubtitle: 'Ohne Konto, per Jam-Code.',
    guestNicknameLabel: 'Dein Name',
    guestNicknamePlaceholder: 'z. B. Alex',
    guestNicknameRequired: 'Bitte gib einen Namen ein.',
    guestJoining: 'Beitritt läuft…',
    guestLeave: 'Jam verlassen',
  },
  share: {
    trackMessage: (title, artist, url) => `${title} – ${artist}\n${url}`,
    albumMessage: (title, artist, url) => `Album „${title}“ von ${artist}\n${url}`,
    artistMessage: (name, url) => `${name} auf LoggeRythm\n${url}`,
    playlistMessage: (name, url) => `Playlist „${name}“ auf LoggeRythm\n${url}`,
    lyricQuoteMessage: (quote, title, artist, url) => `„${quote}“\n— ${title} · ${artist}\n${url}`,
    shareAction: 'Teilen',
    shareFailed: 'Teilen fehlgeschlagen.',
  },
  connect: {
    title: 'Geräte',
    connectToDevice: 'Mit einem Gerät verbinden',
    thisDevice: 'Dieses Gerät',
    activeDevice: 'Aktives Gerät',
    otherDevices: 'Gerät auswählen',
    listeningOn: (deviceName) => `Wiedergabe auf ${deviceName}`,
    playHere: 'Hier abspielen',
    transferring: 'Wird übertragen…',
    transferFailed: (detail) => `Wiedergabe konnte nicht übertragen werden: ${detail}`,
    noOtherDevices: 'Keine weiteren Geräte verbunden. Öffne LoggeRythm auf einem anderen Gerät mit demselben Konto.',
    deviceNameLabel: 'Gerätename',
    deviceNamePlaceholder: 'Name dieses Geräts',
    deviceNameSave: 'Speichern',
    deviceNameSaved: 'Gerätename gespeichert.',
    deviceNameEmpty: 'Bitte gib einen Gerätenamen ein.',
    deviceNameFailed: (detail) => `Gerätename konnte nicht aktualisiert werden: ${detail}`,
    syncEnabledLabel: 'Steuerung von anderen Geräten',
    syncEnabledHint: 'Verbindet dieses Gerät mit deinen anderen Geräten, damit du die Wiedergabe geräteübergreifend steuern kannst.',
    syncDisabledNotice: 'Die Steuerung von anderen Geräten ist ausgeschaltet.',
    enableSync: 'Aktivieren',
    connecting: 'Verbinde…',
    connected: (count) => (count === 1 ? '1 Gerät verbunden' : `${count} Geräte verbunden`),
    reconnecting: 'Verbindung wird wiederhergestellt…',
    disconnected: 'Nicht verbunden',
    connectionFailed: (detail) => `Geräte-Verbindung fehlgeschlagen: ${detail}`,
    retry: 'Erneut versuchen',
    volumeLabel: 'Lautstärke',
    mute: 'Stummschalten',
    unmute: 'Stummschaltung aufheben',
    volumeUnsupported: 'Die Lautstärke dieses Geräts kann nicht aus der Ferne geändert werden.',
    commandFailed: (detail) => `Geräte-Befehl fehlgeschlagen: ${detail}`,
    remoteQueueSubtitle: (deviceName) => `Warteschlange auf ${deviceName}`,
    leaveJamToSwitchTitle: 'Jam verlassen?',
    leaveJamToSwitchBody: (deviceName) =>
      `Möchtest du die aktive Jam verlassen und die Wiedergabe auf „${deviceName}“ übertragen?`,
    leaveJamAndSwitch: 'Jam verlassen & wechseln',
    jamSectionTitle: 'Gemeinsam hören (Jam)',
    startJam: 'Jam starten',
    joinJam: 'Mit Code beitreten',
    openJam: 'Aktive Jam öffnen',
    devicesButton: (deviceName) =>
      deviceName === null ? 'Geräte auswählen' : `Geräte · Aktiv: ${deviceName}`,
    closeSheet: 'Geräte-Auswahl schließen',
    settingsTitle: 'Geräte',
    deviceTypes: {
      web: 'Webplayer',
      mobile: 'Smartphone',
      tablet: 'Tablet',
      desktop: 'Computer',
      tv: 'TV',
      speaker: 'Lautsprecher',
      other: 'Gerät',
    },
  },
  voice: {
    playFromSearchFailed: 'Sprachsuche konnte nicht abgespielt werden',
    noMatchesFor: (query) => `Keine Treffer für „${query}“ gefunden.`,
    noMatchesGeneric: 'Keine passenden Titel für deine Sprachsuche gefunden.',
    offlineUnavailable:
      'Für die Sprachsuche besteht keine Serververbindung. Prüfe deine Verbindung.',
    emptyLibrary: 'Keine gespeicherten oder zuletzt gehörten Titel zum Abspielen gefunden.',
    invalidIntentPayload: 'Die empfangene Sprachanfrage war ungültig.',
    resumedPlayback: 'Wiedergabe wird fortgesetzt.',
    startedPlayback: (title) => `Wiedergabe von „${title}“ gestartet.`,
    searchContextLabel: (query) => `Sprachsuche: „${query}“`,
  },
  alarm: {
    title: 'Wecker',
    statusOff: 'Kein Wecker gestellt',
    statusNext: (day, time, source) => `Klingelt ${day} um ${time} · ${source}`,
    statusSnoozed: (time) => `Schlummert bis ${time}`,
    summaryOff: 'Wecker aus',
    summaryOn: (time, when) => `Wecker · ${time} ${when}`,
    summarySnoozed: (time) => `Wecker · schlummert bis ${time}`,
    summaryHint: 'Weckzeit, Tage und Musik einstellen',
    everyDay: 'täglich',
    sheetClose: 'Wecker schließen',
    today: 'heute',
    tomorrow: 'morgen',
    weekdaysLong: ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'],
    weekdaysShort: ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'],
    time: 'Weckzeit',
    earlier: '5 Minuten früher',
    later: '5 Minuten später',
    stepHint: 'Lange drücken für eine Stunde',
    repeat: 'Wiederholen',
    repeatOnce: 'Ohne Auswahl klingelt der Wecker einmal.',
    source: 'Musik zum Aufwachen',
    playlistsLoading: 'Playlists werden geladen …',
    playlistsFailed: 'Playlists konnten nicht geladen werden.',
    offlineFallback: 'Offline-Ersatz',
    offlineFallbackHint:
      'Lädt die Musik beim Wecken nicht, laufen deine heruntergeladenen Lieblingstitel. Ohne Ersatz klingelt der System-Wecker.',
    save: 'Wecker stellen',
    update: 'Wecker aktualisieren',
    disable: 'Wecker ausschalten',
    notificationsBlocked:
      'Benachrichtigungen sind aus: Schlummern und Aus erscheinen beim Wecken nicht. Erlaube sie in den Android-Einstellungen.',
    exactAlarmPermissionMissing:
      'Android erlaubt LoggeRythm keine genauen Wecker. Erlaube „Wecker und Erinnerungen“ unter Einstellungen > Apps > LoggeRythm.',
    loadFailed: 'Wecker konnte nicht gelesen werden.',
    saveFailed: 'Wecker konnte nicht gespeichert werden.',
  },
  admin: {
    title: 'Verwaltung',
    subtitle: 'Nutzung, Benutzer, Speicher & Systemstatus',
    adminsOnly: 'Die Verwaltung ist nur für Administratoren sichtbar.',
    tabsLabel: 'Verwaltungsbereiche',
    tabs: {
      usage: 'Nutzung',
      users: 'Benutzer',
      storage: 'Speicher',
      status: 'Status',
    },
    refresh: 'Verwaltungsdaten aktualisieren',
    loading: 'Verwaltungsdaten werden geladen…',
    offline: 'Offline – Verwaltungsdaten können nicht geladen werden.',
    loadFailed: (detail) => `Verwaltungsdaten konnten nicht geladen werden: ${detail}`,
    cachedOffline: 'Offline – es werden zwischengespeicherte Verwaltungsdaten angezeigt.',
    cachedRefreshFailed: 'Aktualisierung fehlgeschlagen – zwischengespeicherte Daten bleiben sichtbar.',
    refreshing: 'Verwaltungsdaten werden aktualisiert…',
    stale: 'Verwaltungsdaten könnten veraltet sein.',
    forbidden: 'Zugriff verweigert: Nur für Administratoren.',
    usage: {
      rangeLabel: 'Zeitraum der Nutzungsdaten',
      ranges: {
        '7d': '7 Tage',
        '30d': '30 Tage',
        all: 'Gesamt',
      },
      sortLabel: 'Benutzer sortieren nach',
      sorts: {
        plays: 'Wiedergaben',
        exclusive_bytes: 'Speicher',
        tracks_requested: 'Angefordert',
        last_active_at: 'Aktivität',
      },
      trackingSince: (date) => `Anfragen aufgezeichnet seit ${date}.`,
      noTrackingYet: 'Noch keine Track-Anfragen aufgezeichnet.',
      kpiUsers: 'Benutzer',
      kpiUsersSub: (active, pending) =>
        pending > 0 ? `${active} aktiv · ${pending} wartend` : `${active} aktiv`,
      kpiPlays: 'Wiedergaben',
      kpiUniqueTracks: (count) => `${count} verschiedene Titel`,
      kpiRequested: 'Angefordert',
      kpiMaterialized: (count, bytes) => `${count} neu geladen (${bytes})`,
      kpiCache: 'Audio-Cache',
      kpiDiskFree: (free, tracks) => `${tracks} Titel · ${free} frei`,
      kpiLive: 'Live-Connect',
      kpiLiveSub: (users, parties) =>
        parties > 0 ? `${users} Nutzer · ${parties} ${parties === 1 ? 'Jam' : 'Jams'}` : `${users} Nutzer`,
      storageExclusive: 'Exklusiv',
      storageShared: 'Geteilt',
      storageUnattributed: 'Unzugeordnet',
      usersTitle: (count) => `Benutzer (${count})`,
      usersEmpty: 'Keine Benutzer gefunden.',
      livePlaying: (device) => (device ? `Spielt · ${device}` : 'Spielt gerade'),
      liveOnline: (count) => (count === 1 ? '1 Gerät online' : `${count} Geräte online`),
      roleAdmin: 'Admin',
      statusPending: 'Wartend',
      statusApproved: 'Freigegeben',
      playsShort: (plays, duration) => `${plays} Wiedergaben · ${duration}`,
      requestsShort: (requested, materialized) =>
        `${requested} angefordert · ${materialized} neu geladen`,
      storageShort: (exclusive, shared) => `Exklusiv ${exclusive} · Geteilt ${shared}`,
      lastActive: (relative) => `Aktiv: ${relative}`,
      openUserDetail: (name) => `Nutzungsdetails für ${name} öffnen`,
    },
    detail: {
      closeLabel: 'Nutzerdetails schließen',
      memberSince: (date) => `Mitglied seit ${date}`,
      activeDevicesTitle: 'Aktive Connect-Geräte',
      activeDevicesEmpty: 'Derzeit keine Geräte online.',
      deviceActive: 'Aktiv',
      deviceParty: (code) => `Jam ${code}`,
      storageTitle: 'Speicherzuordnung',
      storageExclusiveRow: (bytes, tracks) => `${bytes} (${tracks} exklusive Titel)`,
      storageSharedRow: (bytes, tracks) => `${bytes} (${tracks} geteilte Titel)`,
      storagePinnedRow: (bytes, tracks) => `${bytes} (${tracks} geschützt durch Likes/Playlists)`,
      storageMaterializedRow: (bytes, tracks) => `${bytes} (${tracks} direkt angefordert)`,
      storageUploadsRow: 'Uploads (Avatar/Cover)',
      storageTotalCache: (bytes) => `Gesamter Audio-Cache: ${bytes}`,
      libraryTitle: 'Bibliothek & Aktivität',
      libLikes: 'Likes',
      libPlaylists: 'Playlists',
      libFollows: 'Folgt',
      libParty: 'Jam-Titel',
      libImports: 'Importe',
      sourcesTitle: 'Anfragen nach Quelle',
      sourcesEmpty: 'Keine Track-Anfragen in diesem Zeitraum.',
      sources: {
        stream: 'Stream',
        preload: 'Vorladen',
        playlist_export: 'Playlist-Export',
        party_preload: 'Jam-Preload',
        radar_preload: 'Release-Radar',
        lyrics_ai: 'KI-Songtext',
      },
      sourceRow: (requests, materialized, bytes) =>
        `${requests} Anfragen · ${materialized} neu (${bytes})`,
      topTracksTitle: 'Top-Titel',
      topArtistsTitle: 'Top-Künstler',
      recentPlaysTitle: 'Zuletzt gespielt',
      recentRequestsTitle: 'Letzte Anfragen',
      emptySection: 'Keine Einträge in diesem Zeitraum.',
      requestCached: 'Neu geladen',
      requestHit: 'Cache-Treffer',
      requestStored: 'Im Cache',
      requestEvicted: 'Nicht im Cache',
    },
    usersSection: {
      usersTitle: 'Benutzerkonten',
      pendingBadge: (count) => `${count} wartend`,
      usersEmpty: 'Noch keine Benutzer vorhanden.',
      approve: 'Freigeben',
      approving: 'Wird freigegeben…',
      remove: 'Entfernen',
      approvedFeedback: (name) => `${name} wurde freigegeben.`,
      removedFeedback: (name) => `${name} wurde entfernt.`,
      approveFailed: (detail) => `Freigabe fehlgeschlagen: ${detail}`,
      removeFailed: (detail) => `Entfernen fehlgeschlagen: ${detail}`,
      deleteTitle: 'Benutzer entfernen?',
      deleteWarning: (name, email) =>
        `${name} (${email}) wird samt Playlists, Likes und Verlauf endgültig gelöscht. Das kann nicht rückgängig gemacht werden.`,
      deleteConfirm: 'Endgültig entfernen',
      deleting: 'Wird entfernt…',
      invitesTitle: 'Einladungslinks',
      invitesEmpty: 'Noch keine Einladungslinks erstellt.',
      createInvite: 'Link erstellen',
      creatingInvite: 'Wird erstellt…',
      inviteCreated: 'Einladungslink erstellt.',
      inviteCreateFailed: (detail) => `Einladungslink konnte nicht erstellt werden: ${detail}`,
      inviteFree: 'Frei',
      inviteUsedBy: (name) => `Genutzt von ${name}`,
      shareInvite: 'Teilen',
      shareInviteFailed: (detail) => `Teilen fehlgeschlagen: ${detail}`,
      shareInviteMessage: (url) => `Einladung zu LoggeRythm: ${url}`,
    },
    storageSection: {
      tracksLabel: 'Titel',
      audioBytesLabel: 'Audio-Cache',
      diskFreeLabel: 'Frei',
      diskTotalLabel: 'Gesamt',
      diskUsageSummary: (used, total, free) => `${used} von ${total} belegt · ${free} frei`,
      retentionAuto: (days) =>
        `Titel, die ${days} Tage nicht gespielt wurden, werden automatisch gelöscht. Likes und Playlists bleiben geschützt.`,
      retentionManual: 'Es ist keine automatische Löschung eingerichtet.',
      cleanupAction: 'Jetzt aufräumen',
      cleanupTitle: 'Speicher jetzt aufräumen?',
      cleanupWarning:
        'Lange nicht gespielte Titel werden vom Server gelöscht und beim nächsten Abspielen erneut geladen.',
      cleanupConfirm: 'Aufräumen',
      cleaning: 'Wird aufgeräumt…',
      cleanupDone: (removed, freed) => `${removed} Titel entfernt (${freed} freigegeben).`,
      cleanupNothing: 'Keine abgelaufenen Titel zum Entfernen.',
      cleanupFailed: (detail) => `Aufräumen fehlgeschlagen: ${detail}`,
    },
    statusSection: {
      deezerTitle: 'Deezer',
      deezerArl: 'ARL-Token',
      deezerQuality: 'Qualität',
      ok: 'OK',
      missing: 'Fehlt',
      error: 'Fehler',
      storageTitle: 'Speicher',
      usersTitle: 'Benutzer',
      usersSummary: (approved, pending, admins) =>
        `${approved} freigegeben · ${pending} wartend · ${admins} ${admins === 1 ? 'Admin' : 'Admins'}`,
      contentTitle: 'Inhalte',
      contentPlaylists: 'Playlists',
      contentLikes: 'Likes',
      contentFollows: 'Folgt',
      contentPlays: 'Wiedergaben',
      contentLyrics: 'Songtexte',
      contentParties: 'Jams',
      contentInvites: 'Einladungen',
      integrationsTitle: 'Integrationen',
      spotify: 'Spotify',
      lastfm: 'Last.fm',
      configured: 'Aktiv',
      systemTitle: 'System',
      environment: 'Umgebung',
      database: 'Datenbank',
      jwtSecure: 'JWT-Schlüssel',
      cookieSecure: 'Sichere Cookies',
      secure: 'Sicher',
      insecure: 'Unsicher',
    },
    time: {
      never: 'Nie',
      justNow: 'gerade eben',
      minutesAgo: (count) => `vor ${count} Min.`,
      hoursAgo: (count) => `vor ${count} Std.`,
      yesterday: 'gestern',
      daysAgo: (count) => `vor ${count} Tagen`,
      weeksAgo: (count) => (count === 1 ? 'vor 1 Woche' : `vor ${count} Wochen`),
      durationZero: '0 Min.',
      durationLessMinute: '< 1 Min.',
      durationMinutes: (minutes) => `${minutes} Min.`,
      durationHours: (hours) => `${hours} Std.`,
      durationHoursMinutes: (hours, minutes) => `${hours} Std. ${minutes} Min.`,
      durationDays: (days) => `${days} T.`,
      durationDaysHours: (days, hours) => `${days} T. ${hours} Std.`,
    },
  },
};

export const en: StringCatalog = {
  common: {
    errorDetails: 'Technical details',
    clearInput: 'Clear input',
    appName: 'LoggeRythm', retry: 'Retry', retrying: 'Retrying…', showAll: 'Show all', working: 'Working…', dismiss: 'Dismiss', cancel: 'Cancel',
    play: 'Play', pause: 'Pause', shuffle: 'Shuffle', shuffleAll: 'Shuffle play', nextTrack: 'Next track', previousTrack: 'Previous track',
    loading: 'Loading…', artworkLoadFailed: 'Cover could not be loaded', trackBy: (title, artist) => `${title} by ${artist}`,
    trackCount: (count) => `${count} ${count === 1 ? 'track' : 'tracks'}`,
  },
  shell: {
    offlineTitle: 'Offline',
    offlineBody: 'Only downloaded music is available.',
    backOnlineTitle: 'Back online',
    backOnlineBody: 'Online content is available again.',
    revalidationFailedTitle: 'Could not verify session',
    revalidationFailedBody: 'Your online session could not be verified. Please try again.',
    revalidationRetry: 'Check again',
  },
  trackPresentation: {
    playing: 'Playing',
    paused: 'Playback paused',
    buffering: 'Buffering track…',
    active: 'Current track',
    playTrack: (title) => `Play ${title}`,
    pauseTrack: (title) => `Pause ${title}`,
    downloaded: 'Downloaded',
    serverCached: 'Stored on the server',
    rollingDeviceCache: (duration) => `Automatic device cache ${duration}`,
  },
  auth: {
    restoreFailedTitle: 'Couldn’t restore your session', forgetSession: 'Forget session and sign in',
    restoreFailedMessage: 'Your session could not be restored. Check the connection and try again.',
    retryRestoreFailed: 'Your session could not be checked again. Please retry.',
    forgetSessionFailed: 'The saved session could not be safely removed from this device. Please retry.',
    restoringSession: 'Restoring session…',
    inviteLinkFailed: 'The invite link could not be opened. Enter the invite code manually if needed.',
    server: 'Server URL',
    serverPlaceholder: 'https://your-server.example',
    serverCredentialNotice:
      'Use only a server you trust. Its operator receives your email, password, and any invite code.',
    serverInvalid: 'Enter a valid HTTPS server URL without a path.',
    productionLinkServerChanged:
      'This link belongs to the LoggeRythm production server. To protect your sign-in details, the form was cleared before switching servers.',
    displayName: 'Display name',
    email: 'Email address', password: 'Password', confirmPassword: 'Confirm password',
    inviteOptional: 'Invite code (optional)', signIn: 'Sign in', createAccount: 'Create account',
    signingIn: 'Signing in…', creatingAccount: 'Creating account…',
    signInFailed: 'Sign-in failed. Check your details and try again.',
    createAccountFailed: 'Your account could not be created. Check your details and try again.',
    signedIn: 'Signed in successfully.', accountCreated: 'Account created.',
    signInInstead: 'Sign in instead', createAccountInstead: 'Create an account',
    existingAccountPrompt: 'Already have an account? Sign in', newAccountPrompt: 'New here? Create account',
    credentialsRequired: 'Email and password are required.',
    displayNameRequired: 'A display name is required.',
    displayNameTooLong: 'Display name must be at most 120 characters.',
    emailRequired: 'Email address is required.', emailInvalid: 'Enter a valid email address.',
    passwordRequired: 'Password is required.',
    passwordConfirmationRequired: 'Confirm your password.',
    passwordTooShort: 'Password must be at least 8 characters.',
    passwordTooLong: 'Password must be at most 128 characters.',
    passwordsDoNotMatch: 'Passwords do not match.', approvalTitle: 'Waiting for approval',
    approvalBody: (email) => `${email} is signed in, but an administrator still needs to approve it.`,
    accountFallback: 'This account', checkAgain: 'Check again', checkingApproval: 'Checking approval…',
    approvalCheckFailed: 'Approval could not be checked. Please retry.',
    approvalStillPending: 'Approval is still pending.', approvalGranted: 'Your account was approved.',
    signOut: 'Sign out', signingOut: 'Signing out…', logoutFailed: 'Logout failed',
    logoutFailedMessage: 'Sign-out could not be safely completed on this device. Please retry.',
    accountChangeFailed: 'This device could not be safely prepared for another account. Please retry.',
    accountCleanupFailed: 'The previous session could not be fully cleared from this device. Please retry.',
    continueWithGoogle: 'Continue with Google',
    registerWithGoogle: 'Register with Google',
    orDivider: 'or',
    startingGoogleSignIn: 'Starting Google sign-in…',
    completingGoogleSignIn: 'Completing Google sign-in…',
    googleSignInFailed: 'Google sign-in failed. Please try again.',
    googleSignInCancelled: 'Google sign-in was cancelled.',
    googleSessionExpired: 'The Google sign-in session expired or is invalid. Please try again.',
    googleAccountConflict: 'This email address is already linked to a different Google account.',
    googleEmailUnverified: 'Your Google account email address is not verified.',
    googleInvalidInvite: 'The invite code is invalid or has already been used.',
    googleNotConfigured: 'Google sign-in is not configured on this server.',
    googleProvidersUnavailable: 'Could not check sign-in options.',
    googleLinkRequired:
      'An account with this email address already exists. Sign in with your password or a passkey, then link Google in your profile.',
    googleLinkTitle: 'Google',
    googleLinkDescription: 'Link your Google account to sign in with Google as well.',
    googleLinkAction: 'Link with Google',
    googleLinkStarting: 'Opening Google…',
    googleLinkWaiting: 'Confirm the link in your browser. You will come back here automatically.',
    googleLinkCompleting: 'Linking Google…',
    googleLinkSucceeded: 'Google account linked. You can now sign in with Google as well.',
    googleLinkedState: 'Your account is linked with Google. You can use it to sign in.',
    googleLinkCancelled: 'Linking with Google was cancelled.',
    googleLinkExpired: 'The Google link expired or is invalid. Please try again.',
    googleLinkSignedOut: 'You were signed out before Google could be linked. Sign in and link Google again in your profile.',
    googleLinkFailed: 'Google could not be linked. Please try again.',
    googleAccountInUse: 'This Google account is already linked to another account.',
    googleAlreadyLinked: 'Your account is already linked to a different Google account.',
    googleLinkProvidersFailed: 'Could not check whether this server offers Google.',
    signInWithPasskey: 'Sign in with a passkey',
    createAccountWithPasskey: 'Register with a passkey, no password',
    signingInWithPasskey: 'Signing in with passkey…',
    creatingAccountWithPasskey: 'Creating account with passkey…',
    passkeySignInFailed: 'Signing in with a passkey failed.',
    passkeyCreateAccountFailed: 'Could not create the account with a passkey.',
    passkeyCancelled: 'The passkey dialog was cancelled.',
    passkeyNone: 'This device has no passkey saved for this server.',
    passkeyUnknown: 'This passkey does not belong to an account on this server. Remove it from your password manager or sign in another way.',
    passkeyUnsupported: 'This device does not support passkeys, or no password manager is set up for them.',
    passkeyRpRejected: 'Android rejected the passkey: the server does not allow this app to use passkeys (Digital Asset Links are missing or do not match).',
    passkeyExists: 'This device already holds a passkey for this account.',
    passkeyNotAllowed: 'The passkey was not approved (cancelled or timed out).',
    passkeyBusy: 'Another passkey request is already running.',
    passkeyNoActivity: 'Passkeys only work while the app is in the foreground.',
    passkeyInvalidResponse: 'Android returned an invalid passkey response.',
    passkeyDefaultName: (device) => `LoggeRythm app on ${device}`,
    passkeysTitle: 'Passkeys',
    passkeysDescription: 'Sign in without a password using your fingerprint, face or screen lock.',
    passkeysEmpty: 'No passkey set up yet.',
    passkeysLoadFailed: 'Could not load passkeys.',
    passkeyAdd: 'Add passkey',
    passkeyAdding: 'Creating passkey…',
    passkeyAdded: 'Passkey added.',
    passkeyAddFailed: 'Could not add the passkey.',
    passkeyName: 'Name',
    passkeyRename: 'Rename',
    passkeySaveName: 'Save name',
    passkeyRenameFailed: 'Could not rename the passkey.',
    passkeyRemove: 'Remove',
    passkeyRemoveConfirmTitle: 'Remove passkey?',
    passkeyRemoveConfirmBody: (name) => `"${name}" can no longer be used to sign in. Delete the passkey itself in your password manager as well.`,
    passkeyRemoveFailed: 'Could not remove the passkey.',
    passkeyLastMethod: 'This is your last way to sign in. Set a password or add another passkey first.',
    passkeyCancel: 'Cancel',
    passkeySynced: 'Synced',
    passkeyCreated: (date) => `Created ${date}`,
    passkeyLastUsed: (date) => `Last used ${date}`,
    passkeyNeverUsed: 'Never used',
  },
  navigation: {
    home: 'Home', search: 'Search', discover: 'Discover', library: 'Library',
    profile: 'Profile', album: 'Album', artist: 'Artist', genre: 'Genre',
    likedSongs: 'Liked Songs', playlists: 'Playlists', insights: 'Listening insights', openProfile: 'Open profile',
    openProfileUpdateAvailable: 'Open profile, app update available',
    openProfileUpdateFailed: 'Open profile, update failed',
    profileUnavailable: 'Profile is not available right now.',
    invalidLinkTitle: 'This link is invalid',
    invalidLinkBody: 'The requested content could not be opened safely.',
    invalidLinkBack: 'Back to the app',
  },
  home: {
    weeklySubtitle: 'All-time favourites and the past two weeks',
    greetingNight: 'Good night', greetingMorning: 'Good morning', greetingDay: 'Good afternoon',
    greetingEvening: 'Good evening',
    greeting: (salutation, name) => `${salutation}${name ? `, ${name}` : ''} 👋`,
    moods: { top: 'Top picks', chill: 'Chill', focus: 'Focus', workout: 'Workout', party: 'Party' },
    moodResults: (mood) => `${mood} for you`, recentlyHeard: 'Recently Heard',
    mixes: 'For you', mixNotFound: 'This personal playlist was not found', offlineMixesSource: 'Mixes saved offline', releaseRadar: 'Your Release Radar',
    radarSubtitle: 'New from artists you listen to and follow', radarTypeLabel: 'Playlist',
    radarEmpty: 'Follow artists or listen more to fill your radar.',
    radarNewCount: (count) => `${count} new`,
    radarUpdated: (when) => `updated ${when}`,
    radarUpdating: (completed, total) => `updating, ${completed} of ${total}`,
    radarNewTrack: 'New',
    radarMissing: (names) => `Not loaded from Deezer: ${names}`,
    radarRule:
      'We rotate through the artists you follow and your most played artists with at least two plays in the last 90 days.',
    radarReason: {
      followed: (artist) => `You follow ${artist}`,
      played: (plays, artist) => `Played ${plays}×: ${artist}`,
      followedUnnamed: 'Following',
      playedUnnamed: (plays) => `Artist played ${plays}×`,
    },
    radarReasonSpoken: {
      followed: (artist) => `In your radar because you follow ${artist}`,
      played: (plays, artist) => `In your radar because you played ${artist} ${plays} times`,
      followedUnnamed: 'In your radar because you follow an artist on this track',
      playedUnnamed: (plays) =>
        `In your radar because you played an artist on this track ${plays} times`,
    },
    radarSeenStateFailed: 'The Release Radar seen state could not be loaded.',
    radarRelativeDate: {
      today: 'today', yesterday: 'yesterday', daysAgo: (days) => `${days} days ago`,
      oneWeekAgo: '1 week ago', weeksAgo: (weeks) => `${weeks} weeks ago`,
      oneMonthAgo: '1 month ago', monthsAgo: (months) => `${months} months ago`,
    },
    becauseYouListened: 'Because you listened', charts: 'Charts',
    lastUpdated: (date) => `Updated ${date}`,
    sectionLoading: (title) => `Loading ${title}…`,
    sectionEmpty: (title) => `There is nothing available for “${title}” right now.`,
    sectionLoadFailed: 'Content could not be loaded. Try again.',
    sectionRefreshing: 'Refreshing content…', sectionStale: 'Showing saved content.',
    sectionOffline: 'No connection. Reconnect and try again.',
    cachedOffline: 'You are offline. Saved content remains visible.',
    cachedRefreshFailed: 'Refresh failed. Saved content remains visible.',
    retrySection: (title) => `Reload ${title}`,
    playTrack: (title, artist) => `Play ${title} by ${artist}`,
    playShelf: (title, count) => `Play ${title}, ${count} tracks`,
    openShelf: (title, count) => `Open ${title}, ${count} tracks`,
    openArtist: (name) => `Open artist ${name}`,
    playFailed: 'Home playback failed',
    karaokeJam: 'Karaoke Jam',
    continueListening: 'Jump back in',
    resumeAt: (time) => 'Resume at ' + time,
    playingNow: 'Playing now',
    partyActive: 'Open the Jam to control shared playback.',
    radarEmptyTitle: 'Your radar is still empty',
  },
  radio: {
    badge: 'RADIO',
    personalTitle: 'Made for you', personalSubtitle: 'Stations based on your recent listening.',
    personalLoading: 'Preparing your personal stations…',
    personalEmpty: 'Listen to a few tracks and your personal stations will appear here.',
    personalResolutionFailed: 'Some recently played tracks could not be loaded.',
    moodsTitle: 'Mood radio', genresTitle: 'Genre radio', genresLoading: 'Loading genres…',
    genresEmpty: 'No genres available.',
    title: 'Radio',
    songRadio: 'Song radio',
    playlistRadio: 'Playlist radio',
    openStation: (title) => `Open ${title}`,
    openFailed: 'This station cannot be opened right now.',
    playStation: 'Start radio',
    stationHint: 'Similar tracks follow automatically.',
    retryStation: (title) => `Reload ${title}`,
    stationEmpty: 'No tracks available', moodLoading: (title) => `Loading ${title}…`,
    loadFailed: 'Stations could not be loaded.',
    sectionOffline: 'You are offline. Connect and try again.',
    cachedOffline: 'You are offline. Saved stations remain available.',
    refreshing: 'Refreshing stations…',
    stale: 'Showing saved stations.',
    cachedRefreshFailed: 'Refresh failed. Saved stations remain available.',
    dismissError: 'Dismiss radio error',
    genreRadio: (name) => `${name} radio`,
    moods: {
      chill: { title: 'Chill radio' },
      focus: { title: 'Focus radio' },
      workout: { title: 'Workout radio' },
      party: { title: 'Party radio' },
    },
  },
  profile: {
    title: 'Profile',
    member: 'Member', administrator: 'Administrator',
    approved: 'Approved', pendingApproval: 'Approval pending',
    serverOrigin: (origin) => `Server: ${origin}`,
    avatarDeferred: 'Your profile picture can currently be changed on the web only.',
    languageTitle: 'Language',
    languageSubtitle: 'Only on this device.',
    languageGerman: 'German',
    languageEnglish: 'English',
    languageChanging: 'Saving language…',
    languageChanged: (language) => `Language changed to ${language}.`,
    languageChangeFailed: 'The language could not be saved.',
    autoplayTitle: 'Autoplay',
    autoplaySubtitle: 'When your queue ends, the track radio of the last track keeps playing.',
    autoplayToggle: 'Autoplay with track radio',
    autoplayEnabled: 'Autoplay is on. Track radio continues after the queue.',
    autoplayDisabled: 'Autoplay is off. Playback stops after the last track.',
    autoplayFailed: 'Autoplay could not be changed.',
    editTitle: 'Edit account details', editOpen: 'Edit profile', editClose: 'Close editing',
    accountSection: 'Account', appSection: 'App',
    displayName: 'Display name', email: 'Email address',
    newPassword: 'New password', confirmPassword: 'Confirm new password',
    passwordHint: 'Leave blank to keep your current password.',
    currentPassword: 'Current password', currentPasswordHint: 'Needed to change your email or password.',
    save: 'Save changes',
    saving: 'Saving…', saved: 'Your changes were saved.', noChanges: 'There are no changes to save.',
    saveFailed: 'Your changes could not be saved',
    passwordChangedSignInAgain:
      'Your password was changed, but this device has no new sign-in. Sign in again with the new password.',
    validation: {
      displayNameRequired: 'Display name cannot be blank.',
      displayNameTooLong: 'Display name must be 120 characters or fewer.',
      emailInvalid: 'Enter a valid email address.',
      passwordTooShort: 'Password must be at least 8 characters.',
      passwordTooLong: 'Password must be 128 characters or fewer.',
      passwordMismatch: 'The passwords do not match.',
      currentPasswordRequired: 'Enter your current password.',
      currentPasswordWrong: 'The current password is wrong.',
    },
    statsTitle: 'Listening stats', allTime: 'All time', lastThirtyDays: 'Last 30 days', plays: 'Plays',
    playCount: (count) => `${count} ${count === 1 ? 'play' : 'plays'}`, topTracks: 'Top tracks',
    topArtists: 'Top artists', statsLoading: 'Loading listening stats…',
    statsRefreshing: 'Refreshing listening stats…',
    statsEmpty: 'No listening activity yet.',
    statsLoadFailed: 'Listening stats could not be loaded.',
    statsOffline: 'You are offline. Connect and try again.',
    statsCachedOffline: 'You are offline. Saved listening stats remain visible.',
    statsStale: 'Showing saved listening stats.',
    statsRefreshFailed: 'Refresh failed. Saved listening stats remain visible.',
    refreshStats: 'Reload listening stats', sleepTitle: 'Sleep timer',
    timerOff: 'No sleep timer is active', timerRemaining: (remaining) => `Time remaining: ${remaining}`,
    timerEndOfTrack: 'Playback will stop after the current track.', minutes: (minutes) => `${minutes} min`,
    endOfTrack: 'End of track', currentTrackRemaining: 'Current time remaining',
    cancelTimer: 'Cancel sleep timer', noActiveTrack: 'A track must be active for this action.',
    noRemainingTime: 'The current track has no available time remaining.',
    sleepSetFailed: 'The sleep timer could not be changed',
    playbackTitle: 'Playback',
    crossfadeTitle: 'Crossfade',
    crossfadeHint: 'Blends one track into the next. 0s turns crossfade off.',
    crossfadeDuration: (seconds) => `${seconds}s`,
    crossfadeSaved: 'Playback settings saved.',
    crossfadeSaveFailed: 'Could not save playback settings.',
    crossfadeLoadFailed: 'Could not load playback settings.',
    djTransitionsEnabled: 'DJ transitions',
    djTransitionsHint:
      'Matching tracks are mixed on the beat with their tempo aligned. All other transitions follow the crossfade setting.',
    gaplessAlbumsEnabled: 'Play albums gapless',
    gaplessAlbumsHint:
      'Consecutive tracks of the same album flow into each other without crossfade or DJ transition, as on live albums and DJ mixes.',
    releaseNotifications: {
      title: 'Notifications',
      label: 'Notify me about new releases',
      hint: 'Twice a day the app checks whether artists you follow released something new and notifies you about each new release.',
      permissionDenied: 'Android does not allow LoggeRythm to post notifications. Allow them in the system settings and try again.',
      blockedInSystem: 'Notifications are blocked in the system settings',
      accessCheckFailed: 'Could not check whether Android allows notifications.',
      saveFailed: 'The setting could not be saved on this device.',
      loadFailed: 'The setting could not be read.',
      channelName: 'New releases',
      channelDescription: 'New albums and singles from artists you follow.',
      notificationTitle: (artist) => `New from ${artist}`,
      summaryTitle: (count) => `${count} new releases from artists you follow`,
    },
    privacy: {
      title: 'Privacy',
      description:
        'Everything is off by default. Only the operator sees diagnostics data; it is deleted after 90 days.',
      shareActivityLabel: 'Share listening activity',
      shareActivityHint:
        'Only people you follow who also follow you can see your current track and device name and join your Jam.',
      shareActivityLegacyHint:
        'On this server, every approved account can see your current track and device name and join your Jam.',
      shareActivityOn: 'Listening activity sharing is on.',
      shareActivityOff: 'Your listening activity is now private.',
      transitionsLabel: 'Send transition diagnostics',
      transitionsHint:
        'Reports when a transition between two tracks did not work as planned. Turning this off deletes transition data already sent.',
      transitionsOn: 'Transition diagnostics are sent.',
      transitionsOff: 'Transition diagnostics are off; sent data was deleted.',
      audioPerformanceLabel: 'Send audio performance data',
      audioPerformanceHint:
        'Reports dropouts and distortion during playback and failures in the background, such as downloads. Turning this off deletes performance data already sent.',
      audioPerformanceOn: 'Audio performance data is sent.',
      audioPerformanceOff: 'Audio performance data is off; sent data was deleted.',
      includeTracksLabel: 'Name tracks in diagnostics',
      includeTracksHint:
        'Diagnostics may contain the IDs of the tracks involved. Turning this off removes them from data already sent.',
      includeTracksOn: 'Diagnostics may name tracks.',
      includeTracksOff: 'Diagnostics no longer name tracks.',
      loadFailed: 'Could not load privacy settings.',
      saveFailed: 'The setting could not be saved.',
      saveNotApplied: 'Saved on the server, but not applied on this device.',
      deleteHeading: 'Stored diagnostics data',
      deleteLabel: 'Delete diagnostics data',
      deleteHint: 'Removes every diagnostics event this account has sent so far, right away.',
      deleteTitle: 'Delete diagnostics data?',
      deleteWarning:
        'Every diagnostics event your Android app sent to the server is deleted permanently. Your settings stay as they are.',
      deleteConfirm: 'Delete',
      deleting: 'Deleting…',
      deleteNothing: 'No diagnostics data was stored.',
      deleteDone: (count) => `${count} diagnostics ${count === 1 ? 'event' : 'events'} deleted.`,
      deleteFailed: 'Diagnostics data could not be deleted.',
    },
    storageTitle: 'Storage & Downloads',
    storageDownloadsLabel: 'Offline downloads',
    storageDownloadsSummary: (count, size) =>
      `${count} ${count === 1 ? 'track' : 'tracks'} · ${size}`,
    storageFreeSpace: (size) => `${size} free device storage`,
    storageStreamCacheLabel: 'Temporary storage',
    storageStreamCacheHint: 'Recently played tracks start faster and use no new data.',
    storageMetricsFailed: 'Could not read how much storage is used.',
    storageMetricsRetry: 'Read storage usage again',
    streamCacheUsage: (used, max) => `${used} of ${max} used`,
    clearStreamCache: 'Clear temporary storage',
    clearingStreamCache: 'Clearing…',
    streamCacheCleared: 'Temporary storage cleared.',
    streamCacheClearFailed: 'Could not clear temporary storage.',
    downloadCancelFailed: 'Could not cancel the download.',
    wifiOnlyLabel: 'Download on Wi-Fi only',
    wifiOnlySaveFailed: 'Could not save Wi-Fi preference.',
    wifiDownloadQueued: 'Download queued. Starts automatically on Wi-Fi.',
    wifiRequiredError:
      'Downloads are restricted to Wi-Fi. Connect to Wi-Fi or change this setting in Profile.',
    autoLikedLabel: 'Keep liked songs offline',
    autoLikedHint:
      'New liked songs download automatically. Songs you downloaded yourself stay when you unlike them.',
    autoLikedProgress: (offline, total) => `${offline} of ${total} liked songs offline`,
    autoLikedSyncing: 'Downloading liked songs…',
    autoLikedWaitingForWifi: 'Waiting for Wi-Fi',
    autoLikedSaveFailed: 'Could not save the liked songs setting.',
    autoLikedLikesFailed: 'Could not load your liked songs.',
    autoLikedLoadFailed: 'Could not read the liked songs setting.',
    autoLikedFailedTitle: 'Not all liked songs are offline',
    autoLikedFailed: (count) => (count === 1
      ? '1 liked song could not be downloaded.'
      : `${count} liked songs could not be downloaded.`),
    autoLikedRetry: 'Retry failed liked song downloads',
    autoLikedExcluded: (count) => `${count} excluded`,
    autoLikedExcludedHint: 'You removed these liked songs via “Remove track download”, so they are not kept offline automatically.',
    autoLikedExcludedUndo: 'Undo',
    autoLikedExcludedUndoLabel: (count) => (count === 1
      ? 'Keep the excluded liked song offline again'
      : `Keep ${count} excluded liked songs offline again`),
    autoLikedExcludedUndoFailed: 'Could not undo the exclusions.',
    autoMixLabel: 'Keep mixes offline',
    autoMixHint:
      'Your “Made for you” mixes such as On Repeat or Your Weekly Mix download automatically and update whenever they change. Songs you saved another way stay.',
    autoMixProgress: (offline, total) => `${offline} of ${total} mix songs offline`,
    autoMixSyncing: 'Downloading mixes…',
    autoMixWaitingForWifi: 'Waiting for Wi-Fi',
    autoMixSaveFailed: 'Could not save the mixes setting.',
    autoMixLoadFailed: 'Could not read the mixes setting.',
    autoMixFailedTitle: 'Not all mix songs are offline',
    autoMixFailed: (count) => (count === 1
      ? '1 mix song could not be downloaded.'
      : `${count} mix songs could not be downloaded.`),
    autoMixRetry: 'Retry failed mix song downloads',
    autoMixSyncFailed: 'Could not update the offline mixes.',
    playTopTrack: (title) => `Play top track ${title}`,
    openTopArtist: (name) => `Open top artist ${name}`,
    statActionFailed: 'Could not open item from listening stats.',
    publicProfileTitle: 'Profile',
    publicProfileJoined: (date) => `Joined ${date}`,
    publicProfilePlaylists: 'Public playlists',
    publicProfileNoPlaylists: 'No public playlists yet.',
    publicProfileLoadFailed: 'Could not load profile.',
    openUserProfile: (name) => `Open ${name}’s profile`,
    update: {
      titleVersion: 'App version',
      titleAvailable: 'Update available',
      titleUninstallable: 'Update can’t be installed',
      installedVersion: (version) => `LoggeRythm ${version}`,
      installedBuild: (versionCode) => `Build ${versionCode}`,
      checking: 'Checking for updates…',
      upToDate: 'You have the latest version.',
      updatedTo: (version) => `Updated to version ${version}.`,
      lastChecked: (when) => `Last checked: ${when}`,
      justNow: 'just now',
      minutesAgo: (minutes) => `${minutes} min ago`,
      todayAt: (time) => `today, ${time}`,
      checkedOnDay: (date, time) => `${date}, ${time}`,
      transition: (from, to) => `${from} → ${to}`,
      availableMeta: (size, date) => `${size} · released ${date}`,
      releaseVersion: (version) => `Release ${version}`,
      notesLabel: 'What’s new (in German)',
      releaseLink: 'Full changelog on GitHub',
      install: (size) => `Install update (${size})`,
      preparing: 'Preparing the installation…',
      downloading: (version) => `Downloading and verifying version ${version}…`,
      progressLabel: 'Update download',
      confirm: (version) =>
        `Version ${version} is verified. Confirm the installation in the Android dialog.`,
      confirmHint:
        'After installing, open the new version from the notification or the app icon. No dialog? Start the installation again.',
      progressWarning:
        'The download’s progress report was faulty. The verified update was still handed to Android.',
      restartInstall: 'Start again',
      permission:
        'Android must allow LoggeRythm to install apps. Turn on “Allow from this source”, then come back.',
      permissionContinue: 'Allowed – continue',
      installedNewerName: (latest) =>
        `This version is newer than the latest release (${latest}).`,
      installedNewerBuild: (build, latest, latestBuild) =>
        `This installation (build ${build}) is newer than release ${latest} (build ${latestBuild}). Android would reject the update, so it is not offered.`,
      installedNewerHint:
        'This happens with test and development builds. A release with a higher version number will be offered here once it is out.',
      installedSameBuild: (latest, build) =>
        `Release ${latest} has the same build number (${build}) as this installation, so it can’t be installed.`,
      installedSameBuildHint:
        'The release’s “Android-Versioncode” line is probably wrong. Once it is corrected, the update will be offered here.',
      viewRelease: 'View release on GitHub',
      recheck: 'Check again',
      retryInstall: 'Try again',
      checkAnnouncement: {
        upToDate: 'No new version.',
        available: (version) => `Update ${version} available.`,
        uninstallable: (version) => `Update ${version} can’t be installed.`,
        installedNewer: 'This installation is newer than the latest release.',
        installedSameBuild: (latest) =>
          `Release ${latest} has the same build number and can’t be installed.`,
      },
      checkFailedTitle: 'Update check failed',
      installFailedTitle: 'Update failed',
      finalFailureHint: {
        release: 'Trying again can’t install this release. The release page has all the details.',
        device:
          'Trying again can’t install this release on this device. The exact cause is in the details above.',
      },
      startupPhase: {
        check: 'Update check failed',
        pendingInstall: 'Outcome of the last update unclear',
        installOutcome: 'Last update not installed',
        installOutcomeUnavailable: 'Status of the last update unreadable',
        appLocale: 'Language of update notices not set',
      },
      updatedToast: (version) => `LoggeRythm was updated to version ${version}.`,
      startupFailureToast: (phase) => `${phase} – details in your profile`,
      detail: (code, message) => `Details: ${code} – ${message}`,
      errors: {
        network: 'GitHub can’t be reached. Check your internet connection.',
        rateLimited: (status) =>
          `GitHub’s limit for update checks was reached (HTTP ${status}). Try again later.`,
        http: (status) => `GitHub responded with HTTP ${status}.`,
        releaseVersionCodeMissing: (version) =>
          `Release ${version} has no build number (“Android-Versioncode”), so it can’t be checked whether the update installs.`,
        releaseVersionCodeAmbiguous: (version) =>
          `Release ${version} names more than one build number. The release needs fixing.`,
        releaseInvalid: 'The GitHub release is incomplete or invalid.',
        installedVersionInvalid: (version) =>
          `The installed version “${version}” is not a stable version number and can’t be compared.`,
        markerInvalid: 'The saved state of the last update was corrupt and has been discarded.',
        permissionRequired:
          'LoggeRythm may not install apps yet. Allow it in Android settings.',
        digestMismatch:
          'The download’s checksum doesn’t match GitHub. Nothing was installed.',
        signatureMismatch:
          'The update is signed differently from the installed app. Android can’t install it over this one.',
        apkNotNewer: (version, build) =>
          `Release ${version}’s APK is not newer than this installation (build ${build}). Nothing was installed.`,
        apkVersionMismatch: (version) =>
          `The downloaded APK doesn’t match release ${version}. Nothing was installed.`,
        apkVersionCodeMismatch: (version) =>
          `The APK’s build number doesn’t match the one declared in release ${version}. Nothing was installed.`,
        download: 'The download was interrupted.',
        installBusy: 'An update is already running.',
        installSession: 'Android couldn’t start the installation.',
        installAborted: 'Installation cancelled. You can start it again.',
        installRejected: 'Android rejected the installation.',
        installIncompatible: 'This device doesn’t meet the update’s requirements.',
        installBlocked: 'A device policy blocks the installation.',
        installConflict: 'Android reports a conflict with the installed app.',
        confirmationBlocked:
          'Android couldn’t show the installation for confirmation because LoggeRythm was in the background and notifications are blocked. Start it again while the app is open.',
        outcomeUnsaved:
          'Android couldn’t save the update’s status. Start the installation again.',
        permissionSettingsUnavailable:
          'Android offers no setting that lets LoggeRythm install apps.',
        installedUnreadable: 'Android couldn’t read the installed version of LoggeRythm.',
        moduleInvalidated: 'The updater was stopped before it finished. Try again.',
        appLocale:
          'Android couldn’t apply the app language to update notices. They may appear in another language.',
        packageMismatch:
          'The downloaded APK doesn’t belong to LoggeRythm. Nothing was installed.',
        apkInvalid:
          'The downloaded APK is invalid or incomplete. Nothing was installed.',
        unknown: 'Unknown error – details below.',
        unknownShort: 'Unknown error.',
        linkFailed: 'The release page couldn’t be opened.',
      },
      safety: 'Only signed releases from LoggeL/LoggeRythm, verified before install.',
    },
    dangerTitle: 'Danger zone',
    deleteAccount: 'Delete account', deleteTitle: 'Permanently delete account?',
    deleteWarning: 'This cannot be undone. Your playlists, likes, and listening history will be deleted.',
    deleteCancel: 'Keep account', deleteConfirm: 'Delete permanently', deleting: 'Deleting account…',
    deleteFailed: 'Your account could not be deleted',
  },
  player: {
    preparing: 'Preparing native audio…', startFailedTitle: 'Audio player couldn’t start',
    startFailedMessage: 'The audio player could not be prepared. Please retry.',
    sessionRenewalFailedTitle: 'Player not signed in again',
    sessionRenewalFailedMessage:
      'The player did not take over the current sign-in. Streamed songs may stop. Restart the app.',
    playerErrorDismiss: 'Dismiss player error',
    playerErrorShowDetails: 'Show details',
    playerErrorHideDetails: 'Hide details',
    transferFailedTitle: 'Transfer failed', autoLibraryFailed: 'Android Auto library failed to load',
    autoLibraryRefreshFailedMessage:
      'Playback remains available. Pull down in Library to retry loading the Android Auto library.',
    autoLibraryReadyLog: '[LoggeRythm] Android Auto library ready',
    notificationChannelName: 'Playback', autoLikedSongs: 'Liked Songs', autoPlaylists: 'Playlists',
    autoBrowseRange: (first, last) => first === last ? `Item ${first}` : `${first} to ${last}`,
    autoBrowseLimited: (shown, total) => `Car shows ${shown} of ${total}. All on phone.`,
    autoDownloads: 'Downloads',
    autoHome: 'Home',
    autoRadio: 'Radio',
    autoDownloadedSongs: 'Downloaded Songs',
    autoOfflineMix: 'Mix saved offline',
    autoWeekly: 'Your weekly mix',
    autoChill: 'Evening chill',
    autoDiscover: 'Discover music',
    autoRecent: 'Recently Played',
    autoReleaseRadar: 'Release Radar',
    autoDownloadedProgress: (downloaded, total) => `${downloaded} of ${total} tracks downloaded`,
    autoFolderPlaylists: (count) => (count === 1 ? '1 playlist' : `${count} playlists`),
    bookkeepingFailedTitle: 'Playback data could not be updated',
    bookkeepingFailedMessage:
      'Playback and the queue remain available. Listening history or radio could not be updated.',
    trackCreditsFailed: 'Could not load the track credits.',
    commandRejectedTitle: 'Player command failed',
    downloadsOnlyTitle: 'Downloads only',
    downloadsOnlyMessage: 'The connection is too slow. Only downloaded songs are in the queue.',
    sessionNotReady: 'The player could not reconnect to the playback service. Tap the track again.',
    recovery: {
      stoppedTitle: 'Playback stopped',
      skippedTitle: 'Track skipped',
      failedTitle: 'Recovery failed',
      attempts: (count) => `${count} ${count === 1 ? 'attempt' : 'attempts'}`,
      explanations: {
        network: 'network down or timed out',
        session: 'session expired',
        authorization: 'server refused access',
        source: 'track source missing',
        backend: 'server could not provide the track',
        renderer: 'device cannot play this track',
        unknown: 'cause unknown',
      },
      sessionExpired: (title) => `“${title}”: session expired. Sign in again. Queue preserved.`,
      rateLimited: (title, seconds) =>
        `“${title}”: Deezer is limiting requests. ${seconds === null ? 'Try again shortly.' : `Try again in ${seconds} s.`} Downloads still play.`,
      skipped: (title, attempts, reason) => `Skipped “${title}” after ${attempts}: ${reason}.`,
      skipFailed: (title, attempts) =>
        `Could not skip “${title}” after ${attempts}. Stopped, queue preserved.`,
      stopped: (title, attempts, reason, atQueueEnd) =>
        `“${title}” failed after ${attempts}: ${reason}.${
          atQueueEnd ? ' End of queue.' : ''
        } Stopped, queue preserved.`,
      noActiveTrack: 'Player failed with no active track. Stopped.',
      unexpected: 'Unexpected error during recovery. Stopped, queue preserved.',
      pauseFailed: 'Pausing failed as well.',
    },
    openNowPlaying: (title, artist) => `Open Now Playing for ${title} by ${artist}`,
    openQueue: 'Open queue', closeNowPlaying: 'Close Now Playing', nothingPlaying: 'Nothing playing.',
    playingFrom: 'Playing from',
    nowPlayingHeading: 'Now playing',
    nowPlayingTabs: {
      label: 'Now Playing view',
      playing: 'Playing',
      lyrics: 'Lyrics',
      similar: 'Similar',
    },
    similar: {
      title: 'Similar tracks',
      loading: 'Loading similar tracks…',
      empty: 'No similar tracks were found for this track.',
      loadFailed: 'Similar tracks could not be loaded.',
      offline: 'You are offline. Connect and try again.',
      retry: 'Reload similar tracks',
      refreshing: 'Refreshing similar tracks…',
      cachedOffline: 'You are offline. Saved similar tracks remain visible.',
      cachedRefreshFailed: 'Refresh failed. Saved similar tracks remain visible.',
      stale: 'Showing saved similar tracks.',
      playFailed: 'Similar tracks could not be played.',
      actionFailed: 'The track action could not be completed.',
      context: (seedTitle) => `Similar tracks to “${seedTitle}”`,
      started: (title) => `Playing ${title} from similar tracks.`,
    },
    lyrics: {
      title: 'Lyrics',
      loading: 'Loading lyrics…',
      empty: 'No lyrics are available for this track.',
      loadFailed: 'Lyrics could not be loaded.',
      offline: 'You are offline. Connect and try again.',
      retry: 'Reload lyrics',
      refreshing: 'Refreshing lyrics…',
      cachedOffline: 'Offline · Saved lyrics',
      cachedRefreshFailed: 'Couldn’t update lyrics.',
      stale: 'Showing saved lyrics.',
      notSynchronized: 'Not synchronized',
      followActiveLine: 'Follow active line',
      syncToCurrent: 'Sync to current line',
      autoScrollPaused: 'Auto-scroll paused',
      aiGenerated: 'AI transcription',
      source: (provider) => `Source: ${provider}`,
      sources: {
        lrclib: 'LRCLIB',
        loggerythmAi: 'LoggeRythm AI',
        external: 'External source',
      },
      instrumentalLine: '♪',
      lineLabel: (text, timestamp) => `${text}, at ${timestamp}`,
      lineSeekHint: 'Seeks to this point in the track',
      aiVariant: 'AI Lyrics',
      aiPending: 'Loading AI lyrics…',
      aiFailed: 'Couldn’t load AI lyrics.',
      aiUnavailable: 'AI lyrics unavailable.',
      showAiVariant: 'Show the AI-transcribed lyrics',
      selectLines: 'Select lines for a lyrics card',
      selectLinesHint: 'Long press to select lines for a lyrics card',
      extendSelectionHint: 'Extends the selection to this line',
      selectionCount: (count, max) => `${count} of ${max} lines`,
      selectionLimit: (max) => `At most ${max} lines per card`,
      cancelSelection: 'Exit selection',
      share: 'Share',
      shareCard: 'Share lyrics card',
      shareCardFailed: 'The lyrics card could not be shared.',
      translate: 'Translation',
      showTranslation: 'Show a translation under each line',
      translating: 'Translating lyrics…',
      translationFailed: 'Translation failed.',
      translationUnavailable: 'Translation is not set up on the server.',
      translationAlreadyInLanguage: 'The lyrics are already in English.',
      translationMismatch: "The translation doesn't match the lyrics shown.",
    },
    sleepTimer: 'Timer & alarm',
    sleepTimerActive: (label) => `Sleep timer active: ${label}`,
    sleepTimerSheetClose: 'Close timer & alarm',
    sleepTimerAlarmSet: (time) => `Timer & alarm, alarm at ${time}`,
    shareTrack: 'Share track',
    shareFailed: 'Sharing failed',
    moreTrackActions: 'More track actions',
    playbackPosition: 'Playback position', buffering: 'Buffering track…', likeTrack: 'Like track',
    unlikeTrack: 'Unlike track', likeFailed: 'Like failed',
    favoriteSyncFailed: 'Could not refresh favorite status',
    radioInterrupted: 'Playback interrupted',
    radioResume: 'Your queue has been restored. Press play to resume.',
    radioReopen: 'Reopen the app to load the saved queue.',
    likedTrack: (title) => `${title} was liked.`,
    unlikedTrack: (title) => `${title} was unliked.`,
    likeStateUnavailable: (title) => `Like status unavailable for ${title}`,
    likeStateLoading: (title) => `Loading like status for ${title}`,
    retryLikeState: (title) => `Retry loading like status for ${title}`,
    likeStateOffline: 'You are offline. Retry when connected.',
    likeStateLoadFailed: 'Like status could not be loaded. Retry.',
    likeStateRefreshing: 'Refreshing the saved like status in the background.',
    likeStateStale: 'Showing saved like status.',
    enableShuffle: 'Enable shuffle',
    disableShuffle: 'Disable shuffle', changeRepeatMode: 'Change repeat mode', repeatOff: 'Repeat off',
    repeatAll: 'Repeat all tracks', repeatOne: 'Repeat current track', playPauseFailed: 'Play/pause failed',
    nextFailed: 'Skipping to the next track failed', previousFailed: 'Previous track failed',
    seekFailed: 'Seeking failed', shuffleFailed: 'Changing shuffle failed', repeatFailed: 'Changing repeat failed',
  },
  search: {
    inputLabel: 'Search tracks, lyrics, albums, artists, and playlists',
    placeholder: 'Tracks, artists, lyrics…', clear: 'Clear search',
    preparing: 'Preparing search…', searching: 'Searching…',
    lyricShort: 'Type two words or one word with at least four characters.',
    lyricLong: 'Search for up to 24 words and 160 characters.',
    lyricUntimed: 'No timestamps',
    lyricNear: 'Similar line',
    lyricTimes: (count, expanded) => expanded ? 'Fewer timestamps' : 'All ' + count + ' timestamps',
    lyricLocal: 'Timestamps are available during local playback.',
    lyricJump: (title, time) => 'Play ' + title + ' at ' + time,
    minimumQueryHint: 'Type at least two characters to search.', noResults: 'No results found.',
    noResultsFor: (query) => `No results found for “${query}”.`,
    partialError: 'Some search results could not be loaded.',
    libraryLikesOffline: 'Liked Songs are unavailable offline. Connect and try again.',
    libraryLikesLoadFailed: 'Liked Songs could not be loaded and are missing from these matches.',
    remoteOffline: (section) => `${section} is unavailable offline. Connect and try again.`,
    remoteLoadFailed: (section) => `${section} could not be loaded.`,
    remoteRateLimited: (section) =>
      `${section}: Too many requests. Wait a moment and try again.`,
    remoteRateLimitedWait: (section, seconds) =>
      `${section}: Too many requests. Try again in ${seconds} s.`,
    remoteCachedOffline: (section) => `${section}: You are offline. Saved data remains visible.`,
    remoteCachedRefreshFailed: (section) => `${section}: Refresh failed. Saved data remains visible.`,
    remoteCachedRateLimited: (section) =>
      `${section}: Too many requests. Saved data remains visible.`,
    remoteCachedRateLimitedWait: (section, seconds) =>
      `${section}: Too many requests. Try again in ${seconds} s. Saved data remains visible.`,
    rateLimited: 'Too many search requests. Wait a moment and try again.',
    rateLimitedWait: (seconds) => `Too many search requests. Try again in ${seconds} s.`,
    remoteLoading: (section) => `Loading ${section}…`,
    remoteRefreshing: (section) => `Refreshing ${section}…`,
    remoteStale: (section) => `${section}: Showing saved data.`,
    retrySection: (section) => `Reload ${section}`,
    metadataTitle: 'Additional track details',
    tabs: { all: 'All', lyrics: 'Lyrics', track: 'Tracks', album: 'Albums', artist: 'Artists', playlist: 'Playlists', profile: 'People' },
    sortLabel: 'Sort',
    sortSheetClose: 'Close sort',
    sorts: {
      relevance: 'Relevance', title: 'Title A–Z',
      durationAscending: 'Duration ascending', durationDescending: 'Duration descending',
    },
    browseTitle: 'Browse', browsePrompt: 'What are you looking for?',
    browseLoading: 'Loading genres…',
    recentTitle: 'Recent searches',
    recentClear: 'Clear history',
    recentClearLabel: 'Clear recent searches',
    recentEmpty: 'No recent searches yet.',
    recentOpen: (query) => `Search again: ${query}`,
    recentRemove: (query) => `Remove from recent searches: ${query}`,
    recentLoadFailed: 'Recent searches could not be loaded.',
    recentSaveFailed: 'Recent searches could not be saved.',
    trackDuration: (duration) => `Duration ${duration}`,
    trackPlayCount: (plays, listeners) =>
      `${plays.toLocaleString('en-US')} plays · ${listeners.toLocaleString('en-US')} listeners (Last.fm)`,
    trackPopularity: (percent) => `Popularity ${percent}%`,
    trackDeviceCache: (duration) => `Device cache ${duration}`,
    trackServerCached: 'Stored on the server',
    playlistLoading: 'Loading playlist…', playlistLoadFailed: 'Playlist could not be loaded',
    playFailed: 'Search result could not be played',
    radioFailed: 'Track is playing, but its radio could not be loaded',
    importTitle: 'Import from Spotify', importOpen: 'Import a Spotify link',
    importClose: 'Close Spotify import',
    importIntro: 'Paste a Spotify track, album, or playlist link. Playback runs through Deezer.',
    importInputLabel: 'Spotify link',
    importPlaceholder: 'https://open.spotify.com/playlist/…', importResolve: 'Import',
    importResolving: 'Matching the Spotify link with Deezer…',
    importInvalid: 'Share or paste a valid Spotify track, album, or playlist link.',
    importAmbiguous: 'The shared text contains multiple different Spotify links.',
    importTooLong: 'The shared text is too long.',
    importResolveFailed: 'Spotify link could not be resolved',
    importType: { track: 'Track', album: 'Album', playlist: 'Playlist' },
    importMatched: (matched, total) => `${matched} of ${total} tracks matched on Deezer`,
    importUnmatched: (count) => `${count} unavailable`,
    importTruncated: (sourceTotal, processed) =>
      `${sourceTotal} tracks in total; the first ${processed} were processed.`,
    importPlayAll: 'Play all', importSaveTitle: 'Save to your library',
    importNewPlaylistName: 'New playlist name', importCreateAndSave: 'Create new playlist',
    importExistingPlaylists: 'Or add to an existing playlist',
    importNoPlaylists: 'No existing playlists yet.',
    importSaveToPlaylist: (name) => `Add all to ${name}`, importSaving: 'Saving…',
    importSaved: (added, name) =>
      `${added} ${added === 1 ? 'track was' : 'tracks were'} saved to ${name}.`,
    importSaveFailed: 'Import could not be saved',
    importUnmatchedTitle: 'Not found on Deezer',
    importStarting: 'Starting…',
    importStartFailed: (detail) => `Import could not be started: ${detail}`,
    importServerUnreachable: 'The server cannot be reached.',
    importServerNoDetail: 'The server gave no reason.',
    importBackgroundHint: 'Keeps running in the background – find the result under “Your imports”.',
    importReadingLink: 'Reading the Spotify link…',
    importProgressLabel: 'Import progress',
    importJobsTitle: 'Your imports',
    importJobsLoading: 'Loading your imports…',
    importJobsLoadFailed: (detail) => `Your imports could not be loaded: ${detail}`,
    importJobQueued: 'Waiting to start…',
    importJobReading: 'Reading the tracks from Spotify…',
    importJobProgress: (processed, total, matched) =>
      `${processed}/${total} checked · ${matched} found`,
    importJobDone: (matched, total) => `Done · ${matched}/${total} tracks found`,
    importJobFailed: (error) => `Failed: ${error}`,
    importJobNoServerError: 'without an error message from the server',
    importJobOpen: 'Open',
    importJobOpenLabel: (title) => `Open import: ${title}`,
    importJobCancel: (title) => `Cancel import: ${title}`,
    importJobRemove: (title) => `Remove import: ${title}`,
    importJobCancelConfirmTitle: 'Cancel import?',
    importJobCancelConfirmMessage: (title) =>
      `${title} will be cancelled. Its progress so far is lost.`,
    importJobCancelConfirm: 'Cancel import',
    importJobKeepRunning: 'Keep running',
    importJobRemoveFailed: (detail) => `Import could not be removed: ${detail}`,
    importJobResultLoading: 'Loading the imported tracks…',
    importJobResultFailed: 'The imported tracks could not be loaded',
    importFinishedNotice: (title, matched, total) =>
      `Spotify import finished: ${title} (${matched}/${total} tracks). Pick it up under Search → Spotify import.`,
    importFailedNotice: (title) => `Spotify import failed: ${title}`,
    sections: {
      library: 'In your library',
      tracks: 'Tracks', albums: 'Albums', artists: 'Artists', playlists: 'Playlists', profiles: 'People',
    },
    openAlbum: (title, artist) => `Open album ${title} by ${artist}`,
    openArtist: (name) => `Open artist ${name}`,
    openPlaylist: (title, count) => `Open playlist ${title}, ${count} tracks`,
    openGenre: (name) => `Open ${name} genre`,
    openProfile: (name) => `Open ${name}'s profile`,
    profileFollow: { mutual: 'You follow each other', following: 'Following', followsYou: 'Follows you' },
    topResult: 'Top result',
    sharedTrack: 'Shared track',
    sharedTrackFailed: 'Could not load the shared track.',
    noResultsHint: 'Check the spelling or try a different term.',
  },
  library: {
    openLikedSongs: 'Open Liked Songs', noPlaylists: 'No playlists yet.',
    playlistLabel: (name, count) => `${name}, ${count} ${count === 1 ? 'track' : 'tracks'}`,
    loadingPlaylists: 'Loading playlists…',
  },
  playlist: { noTracks: 'No tracks here yet.', loadingTracks: 'Loading tracks…' },
  trackActions: {
    moreActionsHint: 'Long press for more track actions', moreActionsLabel: 'Open more track actions',
    playNext: 'Play next', addToQueue: 'Add to queue', openRadio: 'Open song radio',
    addToPlaylist: 'Add to playlist…',
    download: 'Download track',
    removeDownload: 'Remove track download',
    downloadFailed: 'Track could not be downloaded',
    removeDownloadFailed: 'Track download could not be removed',
    downloadSucceeded: (title) => `${title} was downloaded.`,
    removeDownloadSucceeded: (title) => `${title}'s download was removed.`,
    openAlbum: (title) => `Open album ${title}`,
    openArtist: (name) => `Open artist ${name}`,
    share: 'Share',
    shareFailed: 'Track could not be shared',
    shareSucceeded: (title) => `Shared ${title}.`,
    searchPlaylistsPlaceholder: 'Filter playlists…',
    alreadyInPlaylist: 'Already added',
    addToSelectedPlaylists: (count) => `Add to ${count} playlists`,
    addedToMultiplePlaylists: (title, count) => `${title} was added to ${count} playlists.`,
    remove: 'Remove from this playlist',
    removeFailed: 'Removing from the playlist failed',
    removeSucceeded: (title) => `${title} was removed from the playlist.`,
    navigationUnavailable: 'This track detail cannot be opened right now.',
    addToPlaylistTitle: 'Add to playlist',
    addToPlaylistFailed: 'Adding to playlist failed',
    addToPlaylistSucceeded: (title) => `${title} was added to the playlist.`,
    addToNamedPlaylist: (title, playlist) => `Add ${title} to ${playlist}`,
    addToNamedPlaylistSucceeded: (title, playlist) => `${title} was added to ${playlist}.`,
    newPlaylist: 'New playlist', newPlaylistName: 'New playlist name',
    createAndAdd: 'Create and add', createPlaylistFailed: 'Playlist could not be created',
    loadingPlaylists: 'Loading playlists…',
    noPlaylists: 'No playlists yet. Create one above.',
    playlistTrackCount: (count) => `${count} ${count === 1 ? 'track' : 'tracks'}`,
    playlistCollaborativeCount: (count) =>
      `Collaborative · ${count} ${count === 1 ? 'track' : 'tracks'}`,
    playlistSharedTrackCount: (owner, count) =>
      `By ${owner} · ${count} ${count === 1 ? 'track' : 'tracks'}`,
    close: 'Close track actions', back: 'Back', backToPlaylists: 'Back to playlist selection',
    playNextFailed: 'Play next failed', addToQueueFailed: 'Add to queue failed',
    actionFailed: 'The track action could not be completed.',
    playNextSucceeded: (title) => `${title} will play next.`,
    addToQueueSucceeded: (title) => `${title} was added to the queue.`,
    playStats: (count, lastPlayed) =>
      `${count.toLocaleString('en-US')}× played · last played ${lastPlayed}`,
    neverPlayed: 'Never played',
    playStatsLoading: 'Loading listening stats…',
    playStatsUnavailable: 'Stats unavailable',
  },
  queue: {
    title: 'Queue', upcomingCount: (count) => `${count} upcoming ${count === 1 ? 'track' : 'tracks'}`,
    close: 'Close queue', done: 'Done', loading: 'Loading the native queue…',
    emptyTitle: 'Your queue is empty.', emptyDetail: 'Add a track from Search or Library.',
    clearUpcoming: 'Clear upcoming',
    clearUpcomingHint: 'Removes every track after the currently playing track',
    clearUpcomingFailed: 'Clearing upcoming tracks failed', manualPriority: 'MANUALLY QUEUED',
    changeFailed: 'Queue not changed',
    shuffleEnabled: 'Context tracks shuffled. Manually queued tracks remain first.',
    orderRestored: 'Original context order restored.',
    clearedUpcoming: (count) => `${count} upcoming ${count === 1 ? 'track was' : 'tracks were'} cleared.`,
    historySection: 'Previously played', currentSection: 'Current track',
    manualSection: 'Manually queued next', contextSection: (label) => `More from “${label}”`,
    unknownContext: 'Playback context',
    legacyContextLabel: (type) => ({
      album: 'Album', artist: 'Artist', chart: 'Charts', collection: 'Collection',
      discover: 'Discover', genre: 'Genre', home: 'Home', liked: 'Liked Songs', party: 'Jam',
      playlist: 'Playlist', radio: 'Radio', recent: 'Recently played', search: 'Search',
    })[type],
    recentContext: 'Recently played',
    trackRadioContext: (title) => `Track radio: “${title}”`,
    currentlyPlaying: 'PLAYING', currentTrackSuffix: ', currently playing', skipHint: 'Skip to this track',
    trackOptions: 'Track options',
    loadFailed: 'Loading queue failed',
    skipLabel: (title, artist, active) => `${title} by ${artist}${active ? ', currently playing' : ''}`,
    skipFailed: (title) => `Skipping to ${title} failed`, moveUp: (title) => `Move ${title} up`,
    skippedTo: (title) => `Skipped to ${title}.`,
    moveDown: (title) => `Move ${title} down`, moveUpFailed: (title) => `Moving ${title} up failed`,
    moveDownFailed: (title) => `Moving ${title} down failed`,
    movedUp: (title) => `${title} moved up.`, movedDown: (title) => `${title} moved down.`,
    moveNext: 'Play next',
    moveNextFailed: (title) => `Moving ${title} up next failed`,
    movedNext: (title) => `${title} plays next.`,
    reorder: (title) => `Reorder ${title}`,
    reorderHint: 'Drag to reorder the track. Tap to show the move buttons.',
    remove: (title) => `Remove ${title} from queue`,
    cannotRemoveCurrent: (title) => `Cannot remove currently playing track ${title}`,
    removeFailed: (title) => `Removing ${title} failed`,
    removed: (title) => `${title} was removed from the queue.`,
    nowPlayingSection: 'Now playing',
    upNextSection: 'Up next',
    autoplayNextTitle: 'Then: track radio',
    autoplayNextDetail: 'When the queue ends, similar tracks keep playing automatically.',
    autoplayOffTitle: 'Autoplay is off',
    autoplayOffDetail: 'Playback stops after the last track.',
    radioContinuesTitle: 'Track radio keeps going',
    radioContinuesDetail: 'Similar tracks are added automatically.',
  },
  party: {
    eyebrow: 'Listening together',
    defaultName: 'Jam',
    live: 'Live',
    stale: 'Out of date',
    youAreHost: "You're the host",
    hostedBy: (name) => `Host: ${name}`,
    memberCount: (count) => (count === 1 ? '1 person' : `${count} people`),
    codeLabel: 'Jam code',
    share: 'Share invite link',
    shareMessage: (name, url) => `Listen along in the Jam “${name}”: ${url}`,
    shareFailed: (detail) => `Sharing the invite link failed: ${detail}`,
    leave: 'Leave Jam',
    leaving: 'Leaving Jam…',
    leaveConfirmTitle: 'Leave the Jam?',
    leaveConfirmHost: 'As the host you control playback for everyone in this Jam.',
    leaveConfirmMember:
      'Your playback will no longer follow the host. You can rejoin with the invite link.',
    leaveConfirm: 'Leave',
    leaveStay: 'Stay',
    leaveFailed: (detail) => `Leaving the Jam failed: ${detail}`,
    followHint: 'Your playback follows the host automatically.',
    detachedTitle: 'Your playback no longer follows the Jam',
    detachedBody: 'You started other music. The party continues without you.',
    rejoinPlayback: 'Listen along again',
    syncFailed: (detail) => `Syncing playback with the Jam failed: ${detail}`,
    broadcastFailed: (detail) => `Sending playback to the Jam failed: ${detail}`,
    joining: 'Joining Jam…',
    joinFailedTitle: "Can't join",
    joinFailed: (detail) => `Joining the Jam failed: ${detail}`,
    retryJoin: 'Try again',
    loadFailed: (detail) => `The party is out of date: ${detail}`,
    reload: 'Reload',
    invalidCodeTitle: 'Invalid Jam link',
    invalidCodeBody: "This link doesn't contain a valid Jam code.",
    back: 'Back',
    serverUnreachable: "The server can't be reached. Check your connection.",
    serverNoDetail: (status) => `The server answered HTTP ${status} without a reason.`,
    streamEnded: 'The server ended the live connection.',
    streamNetwork: 'The live connection dropped (network error).',
    streamTimeout: 'The live connection timed out.',
    streamRejected: (status, detail) =>
      detail === ''
        ? `The server rejected the live connection (HTTP ${status}).`
        : `The server rejected the live connection (HTTP ${status}): ${detail}`,
    searchLabel: 'Search songs for the Jam',
    searchPlaceholder: 'Title or artist',
    searching: 'Searching…',
    searchFailed: (detail) => `Search failed: ${detail}`,
    searchEmpty: (query) => `No songs found for “${query}”.`,
    add: (title) => `Add “${title}” to the Jam`,
    added: (title) => `“${title}” is now in the Jam.`,
    addFailed: (title, detail) => `Adding “${title}” failed: ${detail}`,
    queueTitle: 'Jam queue',
    queueEmpty: 'No songs yet. Search above and add some.',
    nowPlaying: 'Now playing',
    addedBy: (name) => `by ${name}`,
    addedByYou: 'by you',
    playAt: (title) => `Play “${title}” for everyone`,
    trackActions: (title) => `Actions for “${title}”`,
    trackPosition: (position, total) => `Position ${position} of ${total}`,
    moveUpAction: 'Move up',
    moveDownAction: 'Move down',
    removeAction: 'Remove from the Jam',
    remove: (title) => `Remove “${title}” from the Jam`,
    playFailed: (title, detail) => `Playing “${title}” failed: ${detail}`,
    moveFailed: (title, detail) => `Moving “${title}” failed: ${detail}`,
    removeFailed: (title, detail) => `Removing “${title}” failed: ${detail}`,
    loadReady: 'Loaded',
    loadLoading: 'Loading…',
    loadQueued: 'Waiting to load',
    loadFailedState: (reason) => `Loading failed: ${reason}`,
    loadIdle: 'Not loaded',
    buffering: 'Buffering…',
    membersTitle: 'Listening',
    hostBadge: 'Host',
    guestBadge: 'Guest',
    startParty: 'Start Jam',
    startingParty: 'Starting Jam…',
    startPartyFailed: (detail) => `Starting the Jam failed: ${detail}`,
    activeTitle: (name) => (name === null ? 'Jam is on' : `Jam “${name}” is on`),
    openParty: 'Open Jam',
    queueLocked: 'This queue belongs to the Jam. Edit it inside the Jam.',
    addedToParty: (title) => `“${title}” was added to the Jam.`,
    endJam: 'End Jam',
    endingJam: 'Ending Jam…',
    endConfirmTitle: 'End Jam for everyone?',
    endConfirmBody: 'This will end the Jam immediately and disconnect all participants.',
    endConfirm: 'End Jam',
    endFailed: (detail) => `Ending the Jam failed: ${detail}`,
    endedNotice: 'The host ended this Jam.',
    kickedNotice: 'You were removed from this Jam.',
    unavailableNotice: 'This Jam no longer exists.',
    accessLostNotice: 'You no longer have access to this Jam.',
    accountExpiredNotice: 'Your sign-in expired. Sign in again to join the Jam.',
    guestExpiredNotice: 'Your guest access is no longer valid. You can join a Jam using a code.',
    disconnectHere: 'Disconnect this device',
    disconnectHint: 'You can disconnect this device. The Jam continues for others and you may still appear as a member.',
    disconnectedNotice: 'This device is disconnected. The server may still list you as a member.',
    renameLabel: 'Jam name',
    renamePlaceholder: 'Name this Jam',
    renameSave: 'Save',
    renameFailed: (detail) => `Renaming the Jam failed: ${detail}`,
    guestsCanControlLabel: 'Let others control playback',
    guestsCanControlHint: 'Participants can play, pause, skip, and reorder the queue.',
    settingsFailed: (detail) => `Saving Jam settings failed: ${detail}`,
    sharedControlHint: 'Everyone in this Jam can control playback and the queue.',
    listenOnDevice: 'Listen on this device',
    controlOnly: 'Control only (muted here)',
    controlOnlyHint: 'Audio stays paused here so you can control playback in the same room without echo.',
    kickMember: (name) => `Remove ${name} from the Jam`,
    kickConfirmTitle: 'Remove participant?',
    kickConfirmBody: (name) => `${name} will be disconnected from this Jam.`,
    kickConfirm: 'Remove',
    kickFailed: (name, detail) => `Removing ${name} failed: ${detail}`,
    playNext: (title) => `Play “${title}” next in the Jam`,
    playNextAdded: (title) => `“${title}” will play next in the Jam.`,
    playNextFailed: (title, detail) => `Queueing “${title}” next failed: ${detail}`,
    upNextTitle: 'Next in Jam',
    playedEarlierTitle: 'Played earlier',
    joinByCodeTitle: 'Join a Jam',
    joinCodeLabel: '6-character Jam code',
    joinCodePlaceholder: 'e.g. ABC123',
    joinSubmit: 'Join',
    joinInvalidCode: 'Enter a valid 6-character code.',
    inJamStrip: (name, count) =>
      `${name} · ${count === 1 ? '1 listening' : `${count} listening`}`,
    controlledByHost: (host) => `Playback controlled by ${host}`,
    playbackControlFailed: (detail) => `Playback control failed: ${detail}`,
    restoreActiveFailed: (detail) => `Restoring active Jam failed: ${detail}`,
    guestJoinButton: 'Join a Jam as Guest',
    guestJoinTitle: 'Join Jam as Guest',
    guestJoinSubtitle: 'No account needed, just a Jam code.',
    guestNicknameLabel: 'Your nickname',
    guestNicknamePlaceholder: 'e.g. Alex',
    guestNicknameRequired: 'Please enter a nickname.',
    guestJoining: 'Joining…',
    guestLeave: 'Leave Jam',
  },
  share: {
    trackMessage: (title, artist, url) => `${title} – ${artist}\n${url}`,
    albumMessage: (title, artist, url) => `Album “${title}” by ${artist}\n${url}`,
    artistMessage: (name, url) => `${name} on LoggeRythm\n${url}`,
    playlistMessage: (name, url) => `Playlist “${name}” on LoggeRythm\n${url}`,
    lyricQuoteMessage: (quote, title, artist, url) => `“${quote}”\n— ${title} · ${artist}\n${url}`,
    shareAction: 'Share',
    shareFailed: 'Sharing failed.',
  },
  connect: {
    title: 'Devices',
    connectToDevice: 'Connect to a device',
    thisDevice: 'This device',
    activeDevice: 'Current device',
    otherDevices: 'Select a device',
    listeningOn: (deviceName) => `Listening on ${deviceName}`,
    playHere: 'Play here',
    transferring: 'Transferring…',
    transferFailed: (detail) => `Transferring playback failed: ${detail}`,
    noOtherDevices: 'No other devices connected. Open LoggeRythm on another device signed into the same account.',
    deviceNameLabel: 'Device name',
    deviceNamePlaceholder: 'Name this device',
    deviceNameSave: 'Save',
    deviceNameSaved: 'Device name saved.',
    deviceNameEmpty: 'Enter a device name.',
    deviceNameFailed: (detail) => `Updating device name failed: ${detail}`,
    syncEnabledLabel: 'Control from other devices',
    syncEnabledHint: 'Connects this device with your other devices so you can control playback across them.',
    syncDisabledNotice: 'Control from other devices is turned off.',
    enableSync: 'Turn on',
    connecting: 'Connecting…',
    connected: (count) => (count === 1 ? '1 device connected' : `${count} devices connected`),
    reconnecting: 'Reconnecting…',
    disconnected: 'Disconnected',
    connectionFailed: (detail) => `Device connection failed: ${detail}`,
    retry: 'Retry',
    volumeLabel: 'Volume',
    mute: 'Mute',
    unmute: 'Unmute',
    volumeUnsupported: 'Remote volume control is not supported on this device.',
    commandFailed: (detail) => `Device command failed: ${detail}`,
    remoteQueueSubtitle: (deviceName) => `Queue on ${deviceName}`,
    leaveJamToSwitchTitle: 'Leave Jam?',
    leaveJamToSwitchBody: (deviceName) =>
      `Leave the active Jam and transfer playback to “${deviceName}”?`,
    leaveJamAndSwitch: 'Leave Jam & switch',
    jamSectionTitle: 'Listening together (Jam)',
    startJam: 'Start a Jam',
    joinJam: 'Join with code',
    openJam: 'Open active Jam',
    devicesButton: (deviceName) =>
      deviceName === null ? 'Select device' : `Devices · Active: ${deviceName}`,
    closeSheet: 'Close device selector',
    settingsTitle: 'Devices',
    deviceTypes: {
      web: 'Web player',
      mobile: 'Phone',
      tablet: 'Tablet',
      desktop: 'Computer',
      tv: 'TV',
      speaker: 'Speaker',
      other: 'Device',
    },
  },
  voice: {
    playFromSearchFailed: 'Voice search playback failed',
    noMatchesFor: (query) => `No matches found for “${query}”.`,
    noMatchesGeneric: 'No matching music was found for your voice search.',
    offlineUnavailable:
      'Voice search could not reach the server. Check your connection.',
    emptyLibrary: 'No saved or recently played music is available to play.',
    invalidIntentPayload: 'The incoming voice search request was malformed.',
    resumedPlayback: 'Resuming playback.',
    startedPlayback: (title) => `Playing “${title}”.`,
    searchContextLabel: (query) => `Voice search: “${query}”`,
  },
  alarm: {
    title: 'Alarm',
    statusOff: 'No alarm set',
    statusNext: (day, time, source) => `Rings ${day} at ${time} · ${source}`,
    statusSnoozed: (time) => `Snoozing until ${time}`,
    summaryOff: 'Alarm off',
    summaryOn: (time, when) => `Alarm · ${time} ${when}`,
    summarySnoozed: (time) => `Alarm · snoozing until ${time}`,
    summaryHint: 'Set wake time, days and music',
    everyDay: 'daily',
    sheetClose: 'Close alarm',
    today: 'today',
    tomorrow: 'tomorrow',
    weekdaysLong: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
    weekdaysShort: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    time: 'Wake-up time',
    earlier: '5 minutes earlier',
    later: '5 minutes later',
    stepHint: 'Long press for one hour',
    repeat: 'Repeat',
    repeatOnce: 'With no day selected the alarm rings once.',
    source: 'Music to wake up to',
    playlistsLoading: 'Loading playlists …',
    playlistsFailed: 'Playlists could not be loaded.',
    offlineFallback: 'Offline backup',
    offlineFallbackHint:
      'If the music does not load at wake time, your downloaded liked songs play. Without a backup the system alarm rings.',
    save: 'Set alarm',
    update: 'Update alarm',
    disable: 'Turn alarm off',
    notificationsBlocked:
      'Notifications are off: Snooze and Off will not appear when the alarm rings. Allow them in Android settings.',
    exactAlarmPermissionMissing:
      'Android does not allow LoggeRythm to set exact alarms. Allow “Alarms & reminders” under Settings > Apps > LoggeRythm.',
    loadFailed: 'Alarm could not be read.',
    saveFailed: 'Alarm could not be saved.',
  },
  admin: {
    title: 'Administration',
    subtitle: 'Usage, users, storage & system status',
    adminsOnly: 'Only administrators can see the administration.',
    tabsLabel: 'Administration sections',
    tabs: {
      usage: 'Usage',
      users: 'Users',
      storage: 'Storage',
      status: 'Status',
    },
    refresh: 'Refresh administration data',
    loading: 'Loading administration data…',
    offline: 'Offline — administration data cannot be loaded.',
    loadFailed: (detail) => `Could not load administration data: ${detail}`,
    cachedOffline: 'Offline — showing cached administration data.',
    cachedRefreshFailed: 'Refresh failed — showing cached data.',
    refreshing: 'Refreshing administration data…',
    stale: 'Administration data may be outdated.',
    forbidden: 'Access denied: administrators only.',
    usage: {
      rangeLabel: 'Usage timeframe',
      ranges: {
        '7d': '7 days',
        '30d': '30 days',
        all: 'All time',
      },
      sortLabel: 'Sort users by',
      sorts: {
        plays: 'Plays',
        exclusive_bytes: 'Storage',
        tracks_requested: 'Requested',
        last_active_at: 'Active',
      },
      trackingSince: (date) => `Track requests recorded since ${date}.`,
      noTrackingYet: 'No track requests recorded yet.',
      kpiUsers: 'Users',
      kpiUsersSub: (active, pending) =>
        pending > 0 ? `${active} active · ${pending} pending` : `${active} active`,
      kpiPlays: 'Plays',
      kpiUniqueTracks: (count) => `${count} unique tracks`,
      kpiRequested: 'Requested',
      kpiMaterialized: (count, bytes) => `${count} fetched (${bytes})`,
      kpiCache: 'Audio cache',
      kpiDiskFree: (free, tracks) => `${tracks} tracks · ${free} free`,
      kpiLive: 'Live Connect',
      kpiLiveSub: (users, parties) =>
        `${users} ${users === 1 ? 'user' : 'users'}${parties > 0 ? ` · ${parties} ${parties === 1 ? 'Jam' : 'Jams'}` : ''}`,
      storageExclusive: 'Exclusive',
      storageShared: 'Shared',
      storageUnattributed: 'Unattributed',
      usersTitle: (count) => `Users (${count})`,
      usersEmpty: 'No users found.',
      livePlaying: (device) => (device ? `Playing · ${device}` : 'Playing now'),
      liveOnline: (count) => (count === 1 ? '1 device online' : `${count} devices online`),
      roleAdmin: 'Admin',
      statusPending: 'Pending',
      statusApproved: 'Approved',
      playsShort: (plays, duration) => `${plays} plays · ${duration}`,
      requestsShort: (requested, materialized) =>
        `${requested} requested · ${materialized} fetched`,
      storageShort: (exclusive, shared) => `Exclusive ${exclusive} · Shared ${shared}`,
      lastActive: (relative) => `Active: ${relative}`,
      openUserDetail: (name) => `Open usage details for ${name}`,
    },
    detail: {
      closeLabel: 'Close user details',
      memberSince: (date) => `Member since ${date}`,
      activeDevicesTitle: 'Active Connect devices',
      activeDevicesEmpty: 'No devices online right now.',
      deviceActive: 'Active',
      deviceParty: (code) => `Jam ${code}`,
      storageTitle: 'Storage attribution',
      storageExclusiveRow: (bytes, tracks) => `${bytes} (${tracks} exclusive tracks)`,
      storageSharedRow: (bytes, tracks) => `${bytes} (${tracks} shared tracks)`,
      storagePinnedRow: (bytes, tracks) => `${bytes} (${tracks} protected by likes/playlists)`,
      storageMaterializedRow: (bytes, tracks) => `${bytes} (${tracks} directly requested)`,
      storageUploadsRow: 'Uploads (avatar/covers)',
      storageTotalCache: (bytes) => `Total audio cache: ${bytes}`,
      libraryTitle: 'Library & activity',
      libLikes: 'Likes',
      libPlaylists: 'Playlists',
      libFollows: 'Following',
      libParty: 'Jam tracks',
      libImports: 'Imports',
      sourcesTitle: 'Requests by source',
      sourcesEmpty: 'No track requests in this timeframe.',
      sources: {
        stream: 'Stream',
        preload: 'Preload',
        playlist_export: 'Playlist export',
        party_preload: 'Jam preload',
        radar_preload: 'Release Radar',
        lyrics_ai: 'AI lyrics',
      },
      sourceRow: (requests, materialized, bytes) =>
        `${requests} requests · ${materialized} fetched (${bytes})`,
      topTracksTitle: 'Top tracks',
      topArtistsTitle: 'Top artists',
      recentPlaysTitle: 'Recent plays',
      recentRequestsTitle: 'Recent requests',
      emptySection: 'No entries in this timeframe.',
      requestCached: 'Fetched',
      requestHit: 'Cache hit',
      requestStored: 'Cached',
      requestEvicted: 'Not cached',
    },
    usersSection: {
      usersTitle: 'User accounts',
      pendingBadge: (count) => `${count} pending`,
      usersEmpty: 'No users yet.',
      approve: 'Approve',
      approving: 'Approving…',
      remove: 'Remove',
      approvedFeedback: (name) => `${name} was approved.`,
      removedFeedback: (name) => `${name} was removed.`,
      approveFailed: (detail) => `Approval failed: ${detail}`,
      removeFailed: (detail) => `Removal failed: ${detail}`,
      deleteTitle: 'Remove user?',
      deleteWarning: (name, email) =>
        `${name} (${email}) will be permanently deleted along with playlists, likes, and history. This cannot be undone.`,
      deleteConfirm: 'Remove permanently',
      deleting: 'Removing…',
      invitesTitle: 'Invite links',
      invitesEmpty: 'No invite links created yet.',
      createInvite: 'Create link',
      creatingInvite: 'Creating…',
      inviteCreated: 'Invite link created.',
      inviteCreateFailed: (detail) => `Could not create invite link: ${detail}`,
      inviteFree: 'Unused',
      inviteUsedBy: (name) => `Used by ${name}`,
      shareInvite: 'Share',
      shareInviteFailed: (detail) => `Could not share link: ${detail}`,
      shareInviteMessage: (url) => `Invitation to LoggeRythm: ${url}`,
    },
    storageSection: {
      tracksLabel: 'Tracks',
      audioBytesLabel: 'Audio cache',
      diskFreeLabel: 'Free',
      diskTotalLabel: 'Total',
      diskUsageSummary: (used, total, free) => `${used} of ${total} used · ${free} free`,
      retentionAuto: (days) =>
        `Tracks not played for ${days} days are deleted automatically. Likes and playlists stay protected.`,
      retentionManual: 'No automatic expiration is configured.',
      cleanupAction: 'Clean up now',
      cleanupTitle: 'Clean up storage now?',
      cleanupWarning:
        'Tracks not played recently will be removed from the server and re-fetched when played again.',
      cleanupConfirm: 'Clean up',
      cleaning: 'Cleaning up…',
      cleanupDone: (removed, freed) => `${removed} tracks removed (${freed} freed).`,
      cleanupNothing: 'No expired tracks to remove.',
      cleanupFailed: (detail) => `Cleanup failed: ${detail}`,
    },
    statusSection: {
      deezerTitle: 'Deezer',
      deezerArl: 'ARL token',
      deezerQuality: 'Quality',
      ok: 'OK',
      missing: 'Missing',
      error: 'Error',
      storageTitle: 'Storage',
      usersTitle: 'Users',
      usersSummary: (approved, pending, admins) =>
        `${approved} approved · ${pending} pending · ${admins} ${admins === 1 ? 'admin' : 'admins'}`,
      contentTitle: 'Content',
      contentPlaylists: 'Playlists',
      contentLikes: 'Likes',
      contentFollows: 'Following',
      contentPlays: 'Plays',
      contentLyrics: 'Lyrics',
      contentParties: 'Jams',
      contentInvites: 'Invites',
      integrationsTitle: 'Integrations',
      spotify: 'Spotify',
      lastfm: 'Last.fm',
      configured: 'Active',
      systemTitle: 'System',
      environment: 'Environment',
      database: 'Database',
      jwtSecure: 'JWT secret',
      cookieSecure: 'Secure cookies',
      secure: 'Secure',
      insecure: 'Insecure',
    },
    time: {
      never: 'Never',
      justNow: 'just now',
      minutesAgo: (count) => `${count}m ago`,
      hoursAgo: (count) => `${count}h ago`,
      yesterday: 'yesterday',
      daysAgo: (count) => `${count}d ago`,
      weeksAgo: (count) => (count === 1 ? '1w ago' : `${count}w ago`),
      durationZero: '0m',
      durationLessMinute: '< 1m',
      durationMinutes: (minutes) => `${minutes}m`,
      durationHours: (hours) => `${hours}h`,
      durationHoursMinutes: (hours, minutes) => `${hours}h ${minutes}m`,
      durationDays: (days) => `${days}d`,
      durationDaysHours: (days, hours) => `${days}d ${hours}h`,
    },
  },
};
