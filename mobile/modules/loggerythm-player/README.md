# LoggeRythm first-party Android player

This local React Native library owns the AndroidX Media3 playback service. The
app-facing TypeScript `PlayerPort` is the only public product API; this document
freezes the native JSON boundary used by that adapter.

## Bridge

The React Native module is `LoggeRythmPlayer`. All mutations are asynchronous:

- `setup(optionsJson, promise)`, where v1 options are exactly
  `{ "accountScope": "user:<positive numeric id>", "origin": "https://canonical-origin" }`.
- `command(name, payloadJson, promise)`.
- `setBrowseTree(treeJson, promise)`.
- `rotateSessionCookie(sessionJson, promise)`: `{ accountScope, origin, headers: { Cookie } }`. Replaces the
  cookie of every private source of the bound session in one step without touching the timeline, and
  resolves `{ rotated }` after the encrypted state is saved. Another account or origin is refused with
  `session-cookie-binding-mismatch` and changes nothing.
- `clearPersistedState(promise)` and `clearCache(promise)`.
- Standard `addListener` and `removeListeners` methods.

`setup` and every `command` resolve `{ snapshotJson: string }`. The
`LoggeRythmPlayerSnapshot` event carries the same shape. `snapshotJson` v1 is:

```json
{
  "schemaVersion": 1,
  "playbackState": "idle|buffering|ready|ended",
  "playWhenReady": false,
  "isPlaying": false,
  "positionMs": 0,
  "durationMs": null,
  "bufferedPositionMs": 0,
  "currentIndex": null,
  "currentItemId": null,
  "repeatMode": "off|one|all",
  "queuePersistence": {
    "contextShuffleEnabled": false,
    "contextShuffleRestoreOrder": []
  },
  "shuffleEnabled": false,
  "sleepTimer": null,
  "queue": [
    {
      "id": "stable-queue-entry-id",
      "title": null,
      "artist": null,
      "album": null,
      "artworkUrl": null,
      "durationMs": null,
      "extras": {}
    }
  ],
  "errorCode": null
}
```

The supported command names and payloads are:

- `setQueue`: `{ items, startIndex?: number, startPositionMs?: number }`.
- `replaceQueue`: `{ items, startIndex, startPositionMs, resume }`. Splices surrounding items
  in place when the active item keeps the same `id`, `url`, and cookie so party queue edits do
  not interrupt playback.
- `addQueueItems`: `{ index, items }` (in-place Media3 `addMediaItems` without re-preparing an
  already populated queue).
- `moveQueueItem`: `{ fromIndex, toIndex }` (in-place Media3 `moveMediaItem`).
- `reorderUpcomingItems`: `{ activeId, expectedUpcomingIds, upcomingIds }` (one in-place Media3
  `replaceMediaItems` from native sources; rejected with `queue-reorder-stale`, queue untouched,
  when the active item or the upcoming order is not the expected one).
- `removeQueueItems`: `{ fromIndex, toIndex }` (in-place Media3 `removeMediaItems`; non-active
  removals never interrupt playback, while active removal performs an intentional transition or
  clears to idle when the queue becomes empty).
- `replaceQueueItem`: `{ index, item }` (in-place Media3 `replaceMediaItem`; only active item
  recovery prepares when idle/errored).
- `skipToIndex`: `{ index }` (Media3 `seekTo(index, 0)` without rebuilding the timeline).
- `play`, `pause`, `skipToNext`, `skipToPrevious`, `stop`, `clearQueue`, and
  `refreshSnapshot`: exactly `{}`.
- `seekTo`: `{ positionMs: number }`.
- `setRepeatMode`: `{ mode: "off" | "one" | "all" }`.
- `setQueuePersistenceState`:
  `{ contextShuffleEnabled: boolean, contextShuffleRestoreOrder: string[] }`.
- `setCommands`: `{ capabilities: ("seek" | "playPause" | "next" | "previous" |
  "stop" | "skipForward" | "skipBackward")[], handling?: "native" }`. Duplicate
  capabilities, JS/hybrid handling, per-command handling, and custom intervals fail closed.
- `setShuffleEnabled`: exactly `{ enabled: false }`. Media3 global shuffle is an invariant guard;
  product context shuffle physically reorders only eligible future queue entries and is persisted
  separately. Enabling Media3 global shuffle is rejected by both bridge layers.
- `sleepAfterTime`: `{ seconds: number, fadeOutSeconds?: number }`.
- `sleepAfterMediaItemAtIndex`: `{ index: number }`.
- `cancelSleepTimer`: exactly `{}`.

`sleepTimer` is either `null`,
`{ type: "time", remainingMs: number, fadeOutMs: number }`, or
`{ type: "mediaItem", index: number }`. These fields, `queuePersistence`, and
`shuffleEnabled` are required in every setup/command result and snapshot/progress event. They are
bounded and contain no source URL, cookie, header, account, or origin.

A queue item requires `id` and `url`; it may contain `title`, `artist`, `album`,
`artworkUrl`, `durationMs`, `headers`, and `extras`. Only an HTTPS URL or an
existing file below the app's internal files, no-backup, or cache directories is
accepted. `headers`, when present, may contain only `Cookie`. Cookies are held
in a process-only URI-keyed vault and never enter Media3 metadata, snapshots,
events, logs, or browse results.

`extras` is a same-app sidecar used for full queue reconciliation. It is never
published through Media3. It is recursively bounded (32 KiB, depth 6, 1,024
values) and rejects cookie/header/auth/token/secret/password/session-like keys.

The player event `LoggeRythmPlayerEvent` carries `{ eventJson }`. V1 emits only
sanitized `error` and `media-item-transition` events. `error` includes the Media3
`errorCode` (integer) and `errorName` (`errorCodeName`), never the native message.

The full snapshot (queue with extras) goes out through `LoggeRythmPlayerSnapshot`
only from Media3 `onEvents` batches that change more than progress, and from
command results. Every full snapshot carries a monotonically increasing
`snapshotRevision`. `getSnapshot()` returns the current one on request.

While playback is active (or waiting in `buffering` with `playWhenReady`), a
main-thread ticker emits a small `{ progressJson }` payload approximately once
per second through `LoggeRythmPlayerProgress`: `schemaVersion`,
`snapshotRevision` (latest built), `playbackState`, `isPlaying`, `positionMs`,
`durationMs`, `bufferedPositionMs`, `currentIndex`, `currentItemId`,
`queueLength`, `sleepTimer`, and `errorCode`. It never carries the queue.
`onEvents` batches made only of loading/play-state changes are answered with
the same payload. JS applies it to the held snapshot only when the current item
and queue length match, and re-reads the full snapshot with `getSnapshot()`
when they do not or when the revision is newer than the one it holds. The
ticker keeps running with the screen off and the app in the background, because
playback-error recovery, party drift correction and Connect position publishing
read the position there. It exists only
while at least one native event listener is registered and stops on pause,
listener removal, and module invalidation.

The browse-tree setter accepts exactly `{ "root": Node }`. A node requires
`id` and `title`, and may contain `subtitle`, `artist`, `album`, `artworkUrl`,
`durationMs`, `playable`, `url`, `headers`, `extras`, and `children`. The root is a
non-playable container. Playable leaves require a URL and cannot have children;
containers cannot have a URL, headers, or `extras` (`browse-container-extras-invalid`).

A playable leaf's optional `extras` is the same private same-app sidecar as a
queue item's, validated by the identical queue extras policy (size, depth, and
secret-key rejection). JavaScript sends it already sanitized. It is copied into
the queue source when a car or browser selects the leaf, so snapshots and cold
restores of a car-created queue keep full Track metadata. It is stored only in
the encrypted browse state (counted in its size budget) and never enters Media3
metadata, browse/search results, external controllers, or logs. A leaf without
`extras` (older producers and pre-1.0.14 encrypted blobs) keeps `{}`, and empty
extras are omitted on encode.

## Cache and preload boundary

The service owns one process-wide Media3 `SimpleCache` in app no-backup storage
with a 500 MiB LRU ceiling. Playback falls back to the secure upstream data
source if cache creation, open, or reads fail. Cache entries use the canonical
HTTPS URI as their key; request cookies remain only in the process vault and
are never written as cache metadata.

At most the next resolved queue item is preloaded, and each preload is capped
at 8 MiB. A queue-generation ticket cancels stale work after queue replacement,
credential/account cleanup, cache clearing, or service destruction. This is a
byte cap, not a guaranteed amount of playable time: codecs and bitrates vary.
`clearCache` stops playback, cancels and drains preloading on the cache executor,
removes resources through the open `SimpleCache`, and verifies that no cached
bytes or keys remain before resolving. The logout-facing
`clearPersistedState` path clears the process credential vault and performs the
same verified cache clear so URI-keyed audio cannot cross account boundaries.

## Encrypted process-death state

`setup` is the account admission boundary. `accountScope` must be `user:` followed by a positive
base-10 integer without leading zeroes; `origin` must be a canonical HTTPS origin with no path,
query, fragment, user info, or redundant `:443`. No queue mutation or external media command is
admitted until that exact binding has loaded. A different binding stops playback and clears live
sources, credentials, encrypted state, its AndroidKeyStore key, and the verified media cache before
the new account receives an empty baseline.

The service restores the queue, active item, position, repeat mode, product context-shuffle state,
sleep timer, source sidecars, and Cookie vault from an AES-256-GCM blob in no-backup storage. Restore
always remains paused and never auto-plays. Cookie-bearing URLs must match the bound origin exactly;
cookies exist on disk only inside ciphertext and never enter Media3 metadata or public snapshots.

Queue/transition/seek/repeat/shuffle/sleep changes are saved through a short debounce on a dedicated
FIFO executor; pause/stop and sleep changes request an immediate checkpoint, and playing position is
checkpointed every 15 seconds. Monotonic lifecycle tickets prevent delayed work from writing after
an account or logout boundary. Malformed/tampered ciphertext, missing keys, binding mismatch, source
sidecar mismatch, or save failure fails closed by deleting durable state and clearing live sources
and cache. `clearPersistedState` resolves only after key, ciphertext, live queue/vault, and cache
cleanup have all completed.

Remote command configuration is service-owned and acknowledged before JavaScript reports the player
ready. The same-app controller retains the internal command surface. Notification and trusted
external controllers start read-only and receive only configured transport commands; global
shuffle, repeat, arbitrary queue changes, speed, and volume mutation are never advertised. A
trusted library controller additionally receives `SET_MEDIA_ITEM`/prepare only so its selected ID
or voice query can pass through the validated browse-tree resolver. The notification controller
advertises the same pair only to mirror Android Auto's required platform actions; `permits` still
denies it queue replacement. Cleanup resets the external command policy before player state is
removed, and `onPlayerCommandRequest` enforces the same policy again.

Pure JVM coverage freezes cache-key policy, clear admission state, preload
generation/cancellation, progress-ticker lifecycle, strict persisted-state validation, encryption
failure behavior, lifecycle ticket invalidation, bridge admission, and public sleep-state
projection. Device instrumentation is still required to prove eviction at the 500 MiB boundary,
real AndroidKeyStore/filesystem behavior, network interruption fallback, process death, and real
concurrent clear/preload behavior on supported Android API levels.

## Closing the app

The app's own `MediaController` keeps the service bound for as long as the process lives, so
Media3's `stopSelf()` after a task removal never destroys the session. Without further handling a
paused session and its non-dismissible media notification (and OEM surfaces built on it, such as
the HyperOS island mini player) would outlive the app UI with nothing left to close them.

When the React activity is destroyed (task swiped from recents, activity finished) the module asks
the service to `closeSessionUnlessPlaying`. Playback that is playing or buffering continues in the
background unchanged. Anything else is paused and stopped: the player goes idle, the notification
is removed, and the queue, active item and position stay in the player and in the encrypted state.
An explicit `play` prepares an idle player that still has a queue, including after a temporary
stream failure. It resumes at the current position. JavaScript handles automatic recovery. Media3's default idle-notification
mode is restored as soon as the player is prepared again.

A session that is paused from the notification or a headset after the app was closed while
playing keeps its notification so playback can be resumed from there.

## Android Auto and legacy browsers

Android Auto, Automotive OS, and other hosts bind the exported service through the platform
`android.media.browse.MediaBrowserService` action. Media3 first asks `onGetSession` with an
identity-free placeholder (UID `-1`, legacy package, legacy version, untrusted) to obtain the
legacy binder, and Android caches that binder for every later legacy bind. The stable root returns
an already-completed future: legacy root lookup waits synchronously on the main thread, so it must
not wait for the encrypted restore callback on that same thread. Children await restoration. Only that exact
placeholder is classified as a framework bootstrap (`LoggeRythmSessionLookupPolicy`): it receives
the session binder, does not start a cold restore, and grants nothing. Every real browser is then
admitted in `onConnect` from `onGetRoot` with its platform-verified package, UID, and trust, and
every platform `MediaController` command is admitted through `onConnect` as well. Rejected
controllers are logged with their public package/UID and receive `onConnectionFailed`. Media3's
media-button fallback identity remains rejected.

Accepted car hosts (trusted browser profile) get, once `setCommands` has been acknowledged:

- Root, item, and paged children (`EXTRA_PAGE`/`EXTRA_PAGE_SIZE`; pages beyond the end are empty).
  Browse results never contain a source URI, cookie, or sidecar.
- Library search over public title/artist/album/subtitle, accent- and case-insensitive, ranked
  exact title, title prefix, title tokens, then any public field; at most 100 results, duplicates
  of the same public track collapsed. The root advertises `SEARCH_SUPPORTED`.
- Selection by media ID. A leaf queues its ordered playable siblings starting at the selection; a
  container queues its directly playable children from the first one.
- Voice (`PLAY_FROM_SEARCH`): an empty query continues the current queue, otherwise starts the first
  playable list; other queries resolve against the same search (playlist focus prefers lists).
- Required platform actions `PLAY`, `PAUSE`, `STOP`, `PLAY/PREPARE_FROM_MEDIA_ID`, and
  `PLAY/PREPARE_FROM_SEARCH`; `SKIP_TO_QUEUE_ITEM` follows the next/previous capability.

Caller-supplied URIs, metadata, start index, and position are never used for external or
legacy requests. Only the same-app Media3 controller may set fully resolved items directly.

Legacy browse records without private Track metadata require a phone-library refresh before
selection can create a queue; the car shows an explicit open-app resolution.

Expected library/request failures return explicit Media3 errors. `LoggeRythmCarError` maps each case to
a `SessionError` code and a localized (`values`, `values-de`) message: signed out, discarded cold
restore, empty library, unavailable list or item, no voice match, nothing to play, controls not
configured yet, session not ready, cache clearing, queue commit active, and unsupported request.
Library results carry the error, and the same message is sent to the media-notification controller
so that it appears in the platform `PlaybackState` that cars render. Signed-out, restore, empty
library, nothing to play, and unconfigured controls add an "Open LoggeRythm" resolution action with
the session activity. Media3 replicates the authentication error to legacy hosts until a later
successful result. A failed service-only cold restore can be retried by a later admitted request
while the service is alive.

Car messages are one line ending in a stable short code (`C01`–`C16`,
`LoggeRythmCarError.shortCode`). Playback errors reach the platform `PlaybackState` as origin plus
`P<Media3 errorCode>` (for example `Playback: Server (HTTP 503) · P2004`), never ExoPlayer's raw
message. Native playback errors, car errors and failed next-item preloads are also recorded in the
diagnostics outbox (kind `background`: `player-error-native`, `car-error-shown`,
`next-item-preload-failed`), each distinct failure at most once per minute and only with the
audio-performance opt-in.

## Intentional next slices

- Optional JS/hybrid remote-command delivery and custom seek intervals.
- Hardware media-button wake-up through a `MediaButtonReceiver` when no host is connected.
  Connected car Play already uses `onPlaybackResumption` to restore or start a library queue.
- Car-safe artwork through a content provider; HTTPS artwork URIs are not loaded by every host.
- Validation on a physical head unit or the Desktop Head Unit in addition to instrumentation.

Device regression coverage includes `LoggeRythmLegacyBrowserInstrumentedTest` (legacy
`MediaBrowserCompat` and platform `MediaController`: cold connect, paging, search, actual playback,
pause, seek, next/previous, stop/resume, play-from-ID sibling queue, voice, URI injection rejection,
and localized car errors) and the hostile-controller harness, which proves
that an untrusted legacy browser obtains a live binder yet is rejected in `onConnect`.

## Music alarm (Musik-Wecker)

`getMusicAlarm`, `setMusicAlarm(configJson)` and `disableMusicAlarm` resolve the alarm status as a
JSON string (`config`, `enabled`, `nextTriggerAtMs`, `snoozeUntilMs`, `notificationsEnabled`). The
config is exactly `{ hour, minute, weekdays (ISO 1..7, empty = once), sourceId, sourceTitle,
offlineFallback }`; `sourceId` is `library:liked`, `catalog:mix:(weekly|chill|discover)` or
`catalog:playlist:<id>`. The alarm is armed with `AlarmManager.setAlarmClock`, an exact alarm: on
Android 12+ it needs `SCHEDULE_EXACT_ALARM` (declared up to API 32, user-revocable under "Alarms &
reminders") or `USE_EXACT_ALARM` (API 33+, granted at install). `canScheduleExactAlarms()` is checked
before arming; a refusal rejects with `alarm-exact-permission-missing`, which the panel names. It is
re-armed after (locked) boot, app update and clock/zone changes by `LoggeRythmAlarmReceiver`
(manifest entries from `plugins/withAndroidMusicAlarm.js`).

Receiver and `LoggeRythmAlarmService` are direct-boot aware and the alarm preferences live in
device-protected storage (moved once from the old credential-protected file after an unlock). If
the alarm fires before the first unlock after a reboot, the media service is not started: the
system alarm sound rings, the notification explains that the music needs the first unlock, and
`alarm-fired-before-unlock` is queued in device storage and recorded in the diagnostics outbox on
the next unlocked sync (the outbox itself is credential-protected).

A device whose media volume is below 40 % of its maximum is raised to that floor while the alarm
rings (the 60 s fade-in still applies on top); Schlummern / Aus restore the previous volume unless
the user changed it meanwhile.

On fire, `LoggeRythmAlarmService` posts a full-screen-capable alarm notification (Schlummern 10 Min.
/ Aus) and asks the media service, through the in-process voice service bridge, to play the source
from the persisted browse tree with a 60 s mixer output fade-in. Success means audio actually plays
within 30 s. On any failure the downloaded Lieblingstitel play only when `offlineFallback` is set;
otherwise the notification names the error and the system alarm sound rings. Every failure (and a
used fallback) is recorded as diagnostics kind `alarm` (consent: audio performance). Sign-out or an
account switch removes the alarm.
