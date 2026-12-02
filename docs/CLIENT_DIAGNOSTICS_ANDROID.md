# Client diagnostics: Android client

This is the Android part of the client diagnostics. The server side (schema, storage, retention, admin views) is described in `docs/CLIENT_DIAGNOSTICS.md` on the server branch. The transition and mixer events themselves are described in `docs/DJ_TRANSITIONS.md` under "Mixer > Failure surfacing".

## Android

**Consent.** Profile › Konto & App › "Privatsphäre" shows four toggles: Höraktivität teilen (moved here from the playback settings), Übergangs-Diagnose senden, Audio-Leistungsdaten senden and Titel in Diagnosedaten nennen. Everything is off by default. The toggles save as a partial `privacy` patch on `PATCH /api/me/settings`. If the server's settings have no `privacy` object, the server predates diagnostics: the diagnostics toggles are hidden and native consent stays all off.

**Native consent.** `syncNativePlaybackSettings` pushes the account's consent to native (`setDiagnosticsConsent`) on every settings sync. The consent, crossfade and DJ settings are applied independently: a diagnostics failure never keeps the playback settings from reaching the engine (all failures are rethrown together, each named). A privacy toggle reports success only after native has applied the new consent; if the server saved it but the device could not, the panel says so ("Auf dem Server gespeichert, aber auf diesem Gerät nicht übernommen."). Settings that arrive after the account signed out or changed are never pushed (session guard, `captureSessionGuard`).

Native stores the consent in `noBackupFilesDir/loggerythm-diagnostics/consent.json`, loads it at process start, applies it to the outbox right away (a crash between saving a narrower consent and purging leaves nothing behind) and resets it to all off at every account boundary (sign-out, account switch, cleared state; done by the RN module inside its promise, never by the media service). Turning a category off purges its events from the outbox. A withdrawal takes effect in memory before the file is written, so a failed write never leaves it in force; a widening waits for the write. An unreadable `consent.json`, an empty `Build.MODEL` or a missing `versionName` never stop the media service: they are logged, nothing is recorded, the bridge calls that need them reject, and the next consent push overwrites the unreadable file.

**Recording.** Native code writes events only with consent for their kind (`smart`/`dj` need transitions, `mixer` needs audio performance) and adds track ids only with the track consent. Each draft is checked against the server schema when it is recorded, so a malformed event throws in the code that produced it, not at upload.

**JS background failures.** Work the listener did not start records its failure through `recordBackgroundDiagnostic(code, { message })` (`mobile/src/diagnostics/backgroundFailure.ts`, the same native method the query cache reporter uses): kind `background` (audio-performance consent), a stable code and `detail.message` (one line, at most 160 characters). No toast is shown. Codes: `auto-browse-daypart-refresh-failed` (car Tagesmix at a daypart boundary), `auto-browse-mix-sync-refresh-failed` (car mixes after „Mixe offline halten“), `auto-browse-hidden-refresh-failed` (car mixes after a hide or unhide).

**Upload.** Three triggers start `mobile/src/diagnostics/diagnosticsUploader.ts`:

- a WorkManager job (`DIAGNOSTICS_UPLOAD`, network required, exponential backoff, `KEEP`) enqueued for every stored event; it runs the headless JS task `LoggeRythmDiagnosticsUpload` and retries when the task reports `retry` or fails (the runner logs why a task did not start). `KEEP` ignores requests while a run is in progress, so a run that saw one arrive appends one follow-up run when it succeeds,
- the app coming to the foreground,
- a settings sync with any category on.

A foreground or settings-sync pass that ends in `retry` or fails hands the outbox to the WorkManager job (`enqueueDiagnosticsUpload`). A headless pass without a session (`no-session`, 401) succeeds: the next sign-in syncs the settings, which starts a pass.

A pass reads up to 200 events with a token (`readDiagnosticsOutbox`), checks the consent a second time, POSTs them to `/api/diagnostics/events` and acknowledges the token after a 2xx. A pass stops when the account signs out or changes while it runs. Responses: 401 stops until the next sign-in, 403 refetches the settings and pushes them to native (unless the account changed meanwhile), 429 waits for `Retry-After`, 422 logs the server's detail, network errors keep the events for the next retry.

**Failures.** Listeners never see diagnostics problems: no toast, banner or notice. Failures are logged with `console.error` (JS) or `Log.e` (tag `LoggeRythmDiag`) and the events stay in the outbox for the next trigger. Only the profile actions (saving a toggle, "Diagnosedaten löschen") show an inline error.

**Diagnosedaten löschen.** Asks for confirmation, then holds the uploader (`runExclusive`: waits for a running pass, starts no new one), empties the local outbox (`clearDiagnosticsOutbox`) and calls `DELETE /api/diagnostics/events`. So no batch read before the clear can be POSTed after the DELETE; a late acknowledgement of such a batch fails loudly. A failed local clear stops before the server is asked. The settings stay unchanged.

**Dropped events.** When the outbox cap drops events, the next batch carries one synthetic `outbox-events-dropped` event per kind. Its `event_id` is derived from the outbox's random id (kept across clears), the kind, the count and the last dropped seq, so a resend after a lost acknowledgement is a duplicate on the server, but another device or a reinstall never collides with it.
