# DJ transitions

Opt-in per account (`dj_transitions_enabled`, default off). The toggle is in the Android app under Profile → Playback. Only the Android player implements it. The web player ignores the field.

## Flow

```
Android (track A playing, B next)
  GET /api/dj/transition?from_id=A&to_id=B&quality=…&a_gain=…&b_gain=…
    pending   → server downloads/analyses/renders; asks again after retry_after_s
    crossfade → reason code (TEMPO_GAP, A_AMBIGUOUS_DOWNBEAT, …); regular crossfade settings apply
    beatmatch → clip timeline; app downloads GET /api/dj/clips/{id} (FLAC, ~3 MB)
```

**Server** (`api/app/services/dj/`). torch and full-track PCM run only in the subprocess `python -m app.services.dj.worker`, one job at a time.

| Module | Job |
|---|---|
| `model.py` | Beat This! (CPJKU, MIT, checkpoint `final0`) → beat/downbeat activations at 50 fps |
| `analysis.py` | Sub-frame beat peaks, phase-coherent tempo grid (constant or piecewise), meter and downbeat from class means of the downbeat activation, onset phase per 4-bar window (corrects beat vs. attack offsets of up to ~40 ms), bars, section boundaries, cue points |
| `planner.py` | `beatmatch` only for 4/4, a clear downbeat, local grid ≥ 90 % within ±25 ms, jitter ≤ 8 ms rms, a common phase reference, and at most ±6 % tempo. Otherwise `crossfade` with a reason |
| `render.py` | The clip. See below |
| `stretch.py` + `native/` | Signalsmith Stretch (MIT, headers vendored) via its own C API, streaming with a time-varying rate. Position map < 0.6 ms |
| `service.py` | Analysis cache `STORAGE_DIR/dj/analysis/<id>.<quality>.json` (bound to file size and mtime), clips `STORAGE_DIR/dj/clips/` (audio and metadata are pruned together once unused for 3 days). One worker thread. The most recently requested job runs first, and jobs nobody has polled for 60 s are dropped (logged). Failed jobs are reported as HTTP 502 for 10 minutes, never as a crossfade. Clip constraints the planner cannot see (pre-roll, B enters too late) are stored as the decision `crossfade` / `RENDER_UNSUITABLE` |

**The clip** (clip time t):
- A plays at 1.0× until its cue downbeat.
- From the cue, A's tail is time-stretched with a smoothstep ramp over one bar to B's tempo.
- B starts at 1.0× so that A's beat cue+4 meets B's beat cue+4.
- Equal-power fades, a bass swap (150 Hz) in the middle of the overlap, and a look-ahead limiter.
- A and B are already scaled by the player's loudness gains (`a_gain`, `b_gain`).
- Contract with the player: `a_media = a_start_s + t` (before `cue_s`), `b_media = t + b_offset_s`.
- Format: 16-bit FLAC. MP3 would be wrong here: Media3 trims the LAME encoder delay only on the first flush, so every deck seek would shift the audio by about 25 ms against the reported position.
- Without `quality`, the server resolves the quality the same way as `/api/tracks/{id}/stream` (the account's preferred quality).

**Android** (`LoggeRythmDjTransition.kt`). The second deck is invisible to the session, Auto and persistence. It shares the primary player's audio session, so EQ, bass boost and the LoudnessEnhancer apply to the clip as well.
1. The deck starts muted at `deck_start_s` and phase-locks to the primary player (A), see "Phase lock" below. While the primary rebuffers, the deck pauses with it.
2. At `join_in_s` (between two beats) there is a 150 ms equal-gain join from primary to deck. Both play the same audio there.
3. At `primary_seek_s` the muted primary player seeks into B and locks onto the deck's B audio.
4. At `join_out_s` it joins back to the primary player and the deck stops.

The following abort the DJ transition and restore the loudness: user pause, skip or seek, a speed change, queue changes, focus loss, and the sleep fade. The controller's own seeks are matched exactly (index and position), so every other seek counts as a user action. A sleep fade aborts before it reads the base volume.

The app falls back to the regular transition (logged) in these cases:
- the deck does not lock before the cue, or the crossfade is already running;
- a "sleep after this track" timer targets A (also when it is set during the run, as long as the primary is still on A);
- A and B have different quality tiers, or need different LoudnessEnhancer boosts;
- the player plays a different codec than the server analysed (`a_mime` / `b_mime`), for example a cached MP3 after the account switched to lossless.

Declines that depend on position or transient state (past the clip start, crossfade running, deck lock timeout, decoder not known yet) are planned again after a user seek.

**Timing.** The server analyses and renders on ffmpeg's decode timeline. The player's positions differ from it by a per-track offset (`LoggeRythmDjDecoderOffset`; source: Media3 1.10.1, AOSP codec2):
- MP3: `c2.android.mp3.decoder` drops its 529-sample delay after every start and every flush.
- Media3 trims the LAME encoder delay D only after a reconfiguration (prepare, item change, cross-item seek). A seek within the same item does not trim it again.
- ffmpeg drops (D + 529) samples for tagged MP3 files and nothing for untagged ones. The clip carries that value as `a_start_skip_s` / `b_start_skip_s` (from ffprobe).
- The controller tracks whether the primary is currently "trimmed". It only mixes with verified decoders (`c2.android.mp3.decoder`, `c2.android.flac.decoder`); with any other decoder it declines and logs the decoder name.
- Seeks start at the next frame (MP3 26 ms, clip FLAC 1024 samples = 23 ms).

**Phase lock** (`LoggeRythmDjPhaseLock`, `LoggeRythmDjClockEnvelope`).
- What it measures: in Media3 1.10.1, `Player.getCurrentPosition()` is the snapshot that the player's playback thread published last. It is refreshed about every 10 ms and never extrapolated. If that thread is busy, the position freezes while the audio keeps playing. On the emulator that happened about 35 % of the time, for up to 400 ms per player. Main-thread ticks were sometimes 40–160 ms late.
- How it estimates: a read can lag the audio but is never ahead of it. So for each player the lock tracks `position − speed·now` over 600 ms of fresh reads and takes its upper envelope.
- When it acts: only on an error that stayed stable (three estimates at least 100 ms apart, within 8 ms of each other).
- How it corrects:
  - Mainly with **timed speed nudges**, up to 10 %. The follower is muted in both lock phases, so a large nudge is inaudible. A speed change reaches the audio (and the reported position) only once the AudioTrack buffer has drained. That is 250–750 ms, read from `onAudioTrackInitialized`. Because the start and the end of a nudge are delayed by the same amount, a timed nudge integrates exactly, where a continuous controller hunts.
  - If the ending tick comes late, the predicted residual is corrected by a follow-up nudge right away, at most twice.
  - It seeks only when no nudge can close the gap in time. Seeks are imprecise: the restart delay varies and playback resumes on a frame boundary. The lock learns the lead as the median of the restart lags it measured. The deck keeps a back buffer, so backward corrections stay in memory.
- Locked: within 5 ms at 1.0×. Once locked it stays locked up to 12 ms. If no time is left for a nudge, an error of up to 12 ms also counts as locked, since a held lock tolerates the same.
- Rebuffer: if the leader stops during a nudge, the nudge is cancelled and speed goes back to 1.0 on resume. The drain wait is paused, and the lock measures again from scratch.
- Failures are loud. The DJ transition is declined, or in PRIMARY_LOCK it joins back unlocked, with the measurement state in the log in each of these cases:
  - `timing-too-noisy`: no stable error within 2.5 s;
  - `leader-stalled`: more than 3 interruptions;
  - `lock-infeasible`: the error can no longer be removed before the deadline.
- Simulation (`LoggeRythmDjTransitionTest`, 6.5 s budget, randomized publish phase, lock time near 1e9 ms like `elapsedRealtime`):
  - start errors of −140 to +90 ms lock without a seek, within 6–6.3 s, and stay within the 12 ms latch;
  - −350/+420 ms lock after 1–3 seeks;
  - with 50–400 ms snapshot freezes twice a second, at least 36 of 40 seeds lock within 8 ms;
  - a rebuffer in the middle of a nudge and a follower that starts 3 s late still lock;
  - slow 600 ms stream restarts either lock or fail with `lock-infeasible`.
- Trace: `adb shell setprop log.tag.LoggeRythmDj VERBOSE` logs both positions on every tick.

Logs: `adb logcat -s LoggeRythmDj`.

## Mixer

The Android service has a single audio output. Every ExoPlayer writes 16-bit PCM into its own mixer channel (`LoggeRythmMixerAudioOutputProvider`). One `URGENT_AUDIO` thread (`LoggeRythmMixer`) mixes the channels in float and writes a single PCM_FLOAT stream into a single Media3 `AudioTrackAudioOutput` on the session's audio session id. Effects and the visualizer therefore cover every player.

There is no second output path. If the track cannot be created, or dies for good, every channel's next write throws. Nothing falls back to two AudioTracks. The mixer does not resample, so a second channel at another rate is rejected (`LoggeRythmMixerRateMismatchException`).

`LoggeRythmMixerCore` is pure Kotlin, so the JVM tests can run it frame by frame. It provides:

- **Gains.** Each channel has a base gain (the player's `volume` × its focus duck) and transition envelopes (LINEAR or EQUAL_POWER) evaluated per output frame.
- **Exact-frame operations.** `hold` (the channel waits until mixer frame N), `drop` (skip N of the channel's frames), `splice` (from → to at frame N with a short ramp, optionally only if the next frames are bit-identical) and `scheduleCallback`. Every operation reports DONE, FAILED or CANCELLED.
- **Positions.** The segment that is playing, the first mixed frame, consumed and buffered frames, and a `peekPcm` of the ring.
- **Flushing.** Releasing one channel never flushes the sink while another channel is running or still has queued audio. A paused primary keeps what it has queued.

### Smart crossfade handoff

`LoggeRythmDualPlayerCrossfadeController` + `LoggeRythmSmartHandoff`. The planner (intro skip, fade length, prepare/start points) is unchanged.

1. **Prepare.** A lazily created deck ExoPlayer prepares B at its intro offset on its own mixer channel.
2. **Arm.** 400 ms before `startAt`:
   - `scheduleEntry` puts a hold on the deck until the mixer frame where A reaches `startAt`. That frame is computed from A's media→frame mapping.
   - The deck starts. Its base gain is B's loudness scale times the mirrored duck factor.
3. **Fade.** The fade is two EQUAL_POWER envelopes in the mixer, evaluated per frame:
   - A: cos, B: sin.
   - The fade is clamped so it ends before A's last frame.
   - There are no `player.volume` ticks any more.
   - A callback at the entry frame checks that B's first mixed frame is exactly the start frame (`smart-deck-late` otherwise).
4. **Self-seek.** When the fade ends, A is inaudible. If A ends on its own first (`AUTO_TRANSITION`), it is muted within 10 ms and takes the same path.
   - The primary seeks to B's queue index at deck position − 200 ms. The MediaSession, Android Auto and persistence see one ordinary seek into B.
   - The seek is registered as expected by (index, position), so the event policy does not abort on it.
   - The coordinator applies B's loudness on the item transition, and that sets the primary channel's base gain.
5. **Align.** Steps run every 10 mixer-ms on the main thread. Measurements run on the `LoggeRythmSmartAlign` executor.
   - **Prior.** K comes from both channels' media→frame maps (from the forwarding sink). The mapping must be exact.
   - **Confirm.** `LoggeRythmPcmAligner.exactMatchLag` confirms K on the two rings. It skips the first 100 ms of the new primary segment, which is Media3's ramp-up and the warm-up.
   - **Correct.** A positive offset holds the primary; a negative one drops frames. The loop repeats until a measurement gives lag 0. There are at most 8 corrections.
6. **Splice.** At an exact mixer frame (after both envelopes have ended), deck → primary with a 10 ms ramp.
   - The splice only proceeds if the next 20 ms of both rings are bit-identical. A content mismatch re-measures, at most twice.
   - Then the deck stops.
   - Over identical content, the splice is sample-continuous: no zero run, no level dip, bit-exact outside the ramp. The JVM tests check this.

**Aborts** cancel the transition:

- what aborts it: pause, user seek, skip, queue change, playback stopped or suppressed (focus loss), sleep-timer fade, setting turned off, or a rebuffer of A during the fade
- the deck fades out over about 10 ms in the mixer
- the primary's transition gain is restored to 1, also over 10 ms
- the deck stops

**Ducking.** The deck holds no audio focus. The primary channel's duck factor (channel base gain ÷ player volume) is mirrored onto the deck's base gain. The factor is only taken from a reading seen twice in a row, because the 100 ms monitor poll would otherwise mirror the brief lag of a loudness change.

The monitor poll stays at 100 ms and only plans. The fade and the splice run on mixer frame callbacks.

### Failure surfacing

The end user sees nothing: no toast and no JS event. Every Smart failure and every DJ decline is recorded once per transition in `LoggeRythmTransitionDiagnostics`:

- Logged with `Log.e` (tag `LoggeRythmCrossfade`).
- Written to the native diagnostics outbox as kind `smart`, with a reason code, numbers (frames, lags, corrections, mixer stats) and the stage (`fading`, `handoff` or `finishing`).
- Uploaded only with the "transitions" diagnostics consent. Track ids are included only with the track consent.

Mixer health events (kind `mixer`) go the same way with the "audio performance" consent.

**Upload path.** The outbox is a process singleton (`LoggeRythmTransitionDiagnostics.process`, files under `noBackupFilesDir/loggerythm-diagnostics/`), so the module can read it without the media service.

1. `record()` checks the draft against the server schema before writing: kebab-case code ≤ 80, snake_case detail keys (≤ 32), track ids 1–64 characters. Mixer stats are flattened into the detail as `mixer_sample_rate`, `mixer_clipped_frames`, `mixer_output_starvations`, `mixer_output_failures`, `mixer_underrun_events`, `mixer_underrun_frames`, `mixer_track_underruns` and `mixer_channels`. A malformed draft throws.
2. Consent lives in `consent.json` next to the outbox. It is loaded at startup, written by `setDiagnosticsConsent` (the JS settings sync pushes the account's `privacy` object) and reset to all off at every account boundary. Turning a category off purges its events. A corrupt consent file throws.
3. Every stored event enqueues the unique WorkManager job `DIAGNOSTICS_UPLOAD` (KEEP, network required, exponential backoff). It starts the headless JS task `LoggeRythmDiagnosticsUpload`, which reports `done` or `retry` back to the worker. The app also uploads when it comes to the foreground and after each settings sync with any category on.
4. The JS uploader (`mobile/src/diagnostics/diagnosticsUploader.ts`) reads up to 200 events with a token, checks them again against the consent and the schema, POSTs them to `/api/diagnostics/events` and acknowledges the token only after a 2xx. A stale token throws.
5. Events the outbox had to drop (cap: 500 events or 512 KiB) become one synthetic `outbox-events-dropped` event per kind with `{ "dropped": n }`.

Server responses: 401 stops until the next sign-in; 403 means the server has consent off, so the app refetches the settings, pushes them to native (which purges) and continues; 429 waits for `Retry-After`; 422 logs the server's detail with `console.error` and keeps the events; a network error keeps them for the next retry. None of this reaches the listener.

| Code | Meaning |
| --- | --- |
| `smart-speed-unsupported` | Speed, pitch or skip-silence is not the default |
| `smart-deck-not-ready` | B is not READY by `startAt` + 1 s |
| `smart-deck-error` | The deck player failed |
| `smart-deck-ended` | The deck player ended |
| `smart-session-changed` | The audio session changed |
| `smart-target-moved` | B is no longer at its queue index |
| `smart-primary-not-feeding` | Entry could not be scheduled: A's channel is not feeding |
| `smart-primary-unmapped` | Entry could not be scheduled: A's media→frame mapping is missing |
| `smart-mapping-inexact` | Entry could not be scheduled: a mapping is not exact |
| `smart-rate-mismatch` | Entry could not be scheduled: the rates differ |
| `smart-start-too-late` | Entry could not be scheduled: `startAt` has already passed |
| `smart-deck-late` | B's first mixed frame is not the planned start frame |
| `smart-align-no-match` | `exactMatchLag` found no match |
| `smart-align-ambiguous` | `exactMatchLag` returned an ambiguous result |
| `smart-align-silent` | The audio stayed silent through the measurements |
| `smart-align-too-short` | Too little audio overlapped to measure |
| `smart-align-not-converged` | Lag 0 was not reached within 8 corrections |
| `smart-align-timeout` | The handoff did not finish within 4 s |
| `smart-primary-no-frames` | The primary produced no frames within 4 s |
| `smart-align-error` | The measurement threw |
| `smart-deck-unmapped` / `smart-deck-segment-changed` / `smart-channel-layout-mismatch` | The deck changed under the alignment |
| `smart-splice-failed` | The splice failed for a reason other than content mismatch |
| `smart-fallback-ramp-failed` | The cut's ramp failed and the primary was unmuted directly |

A failure during the fade aborts the transition, so A keeps playing. A failure after the self-seek performs the **old-style cut**, so B continues on the primary:

- If both channels are feeding, the mixer does a plain 10 ms splice deck → primary.
- Otherwise the primary is unmuted over 10 ms and the deck stops.
- It never splices on a guess, so the cut may jump by up to the unresolved lag.

## Known gaps

- Pairs with different LoudnessEnhancer boosts (quiet tracks with loudness normalization on) are not mixed. The enhancer is per session and would jump in the middle of the song.
- Offline downloads (local files) are not mixed. Neither are pairs with different quality tiers.
- Half/double tempo is rejected (`HALF_DOUBLE_TEMPO`), and there is no key or vocal detection.

## Prototype results (20 tracks, Nov 26 2026)

- Over 380 ordered pairs, about 8 % come out as `beatmatch`.
- Of 8 beatmatch renders, 6 align to ≤ 3 ms and one to 9.7 ms. Two kicks fuse below about 5 ms.
- Analysis takes 12–18 s per track on the Homebox (CPU, 4 threads). Rendering a clip takes about 2 s.
- The Docker image grows by about 1.6 GB (CPU torch).
