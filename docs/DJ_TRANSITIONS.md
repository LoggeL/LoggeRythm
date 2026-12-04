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
| `service.py` | Analysis cache `STORAGE_DIR/dj/analysis/<id>.<quality>.json` (bound to file size and mtime), clips `STORAGE_DIR/dj/clips/` (audio and metadata are pruned together once unused for 3 days). One worker thread. The most recently requested job runs first, and jobs nobody has polled for 60 s are dropped (logged). Failed jobs are reported as HTTP 500 with the failure in `detail` for 10 minutes, never as a crossfade. Clip constraints the planner cannot see (pre-roll, B enters too late) are stored as the decision `crossfade` / `RENDER_UNSUITABLE` |

**The clip** (clip time t):
- A plays at 1.0× until its cue downbeat.
- From the cue, A's tail is time-stretched with a smoothstep ramp over one bar to B's tempo.
- B starts at 1.0× so that A's beat cue+4 meets B's beat cue+4.
- Equal-power fades, a bass swap (150 Hz) in the middle of the overlap, and a look-ahead limiter.
- A and B are already scaled by the player's loudness gains (`a_gain`, `b_gain`).
- Contract with the player: `a_media = a_start_s + t` (before `cue_s`), `b_media = t + b_offset_s`.
- Format: 16-bit FLAC. MP3 would be wrong here: Media3 trims the LAME encoder delay only on the first flush, so every deck seek would shift the audio by about 25 ms against the reported position.
- Without `quality`, the server resolves the quality the same way as `/api/tracks/{id}/stream` (the account's preferred quality).
- The clip JSON carries `sample_rate` (the clip FLAC's rate, 44100) and `a_sample_rate` / `b_sample_rate` (the sources' rates from ffprobe). The mixer never resamples, so the worker refuses sources at any other rate before rendering; such a pair is stored as `crossfade` / `RENDER_UNSUITABLE`. `RENDER_VERSION` is 3 and part of the clip id, so older clip metadata without these fields is never served.

**Android: DJ handoff on mixer frames** (`LoggeRythmDjTransition.kt` controller, `LoggeRythmDjHandoff` choreography, `LoggeRythmDjTimeline`, `LoggeRythmDjEventPolicy`). The second deck is invisible to the session, Auto and persistence. It writes into its own channel of the service mixer, whose single output runs on the mixer's audio session, so EQ, bass boost and the LoudnessEnhancer apply to the clip as well. Both players always play at 1.0×; every alignment is an integer number of frames at the clip rate R (`sample_rate`, which must equal A's, B's, the deck's and the mixer's rate), and the DJ never writes `player.volume`.

1. **Pre-roll and arm.** About 8 s before the clip's `deck_start_s` the deck prepares the clip FLAC (paused). About 400 ms before A reaches that position the run arms: the deck is muted by mixer transition gain and held or dropped so that it carries the same clip content as A at the same mixer frame. Then it plays.
2. **ALIGN_A** (the muted deck follows A). The content relation K comes from both media→frame mappings plus A's decoder skew (`m0()` per segment, frozen once). Every 10 mixer-ms the offset is recomputed from both segments' consumed frames and corrected with `hold`/`drop` on the deck only. Two cross-correlation Matches at lag ≤ 1 frame, at least 100 ms apart, confirm K (`LoggeRythmPcmAligner.correlate`: ±100 ms, 4× decimated coarse pass on first-differenced mono plus a ±6-frame full-rate refine, gain-invariant). While A does not feed (underrun, rebuffer) the deck is parked with re-issued holds.
3. **JOIN_IN.** A position-guarded 150 ms LINEAR (equal-gain) splice A → deck at the mixer frame where the deck plays `max(join_in, next + 20 ms)`, scheduled at most 400 ms ahead. The mixer refuses it under its lock if either channel moved since scheduling (`mixer-splice-position-mismatch`); the handoff realigns and retries (at most 4 attempts).
4. **CLIP.** The deck is audible; the primary stays muted at transition gain 0, also across its later segment change (A ending on its own under the clip is expected).
5. **Self-seek.** At deck clip frame ≥ `primary_seek` the muted primary seeks into B about 250 ms ahead of the deck frontier. The seek is matched by (index, position), so the event policy does not abort on it. The coordinator applies B's loudness at that item transition.
6. **ALIGN_B** (the muted primary follows the deck). Same loop with B's skew, hold/drop on the primary. It is confirmed only in the clip's pure-B tail (deck clip frame ≥ `mix_end`). If it is still unconfirmed shortly before the latest join-out, it joins on the prior and records `dj-align-b-unconfirmed` (the deck would run out; there is no safe exit).
7. **JOIN_OUT.** Guarded 150 ms splice deck → primary at `max(join_out, next + 20 ms)`; then the deck stops.

`sourcesAt` markers at the first and last frame of both join ramps prove that both channels mixed the same content there (`dj-join-in-glitched`/`dj-join-out-glitched` otherwise, which with the guard can only be an underrun inside the ramp).

**Aborts** (`LoggeRythmDjEventPolicy`, applied per `onEvents` batch):

| Event | Kind | Recorded |
|---|---|---|
| Queue, repeat or shuffle change that breaks A → B | JUMP | no (`queue-changed`) |
| User seek, skip or removal | JUMP | no (`position-discontinuity`) |
| AUTO (other than A → B under the clip) or INTERNAL discontinuity | JUMP | `dj-aborted-unexpected-discontinuity` |
| Media item change that is not the run's own | JUMP | no (`media-item-changed`) |
| Audio session changed | JUMP | `dj-aborted-session-changed` |
| Pause | PAUSE | no (`paused`) |
| Playback stopped (IDLE/ENDED) | JUMP | `dj-aborted-playback-stopped` |
| Playback suppressed (focus loss) | PAUSE | `dj-aborted-playback-suppressed` |
| Speed, pitch or skip silence changed | JUMP | no (`playback-parameters-changed`) |

A rebuffer never aborts a run. Before the join-in an abort just removes the muted deck. After it, JUMP unmutes the primary over 10 ms; PAUSE keeps the listener's place where it can (drops the paused primary onto the deck's content) and records `dj-pause-unaligned` where it cannot. A sleep fade, or a "sleep after this track" timer while the primary is still on A, hands the sound back to the primary (aligned while the deck still plays unstretched A) before the fade reads its base volume. The deck's base gain mirrors the primary's focus duck (`LoggeRythmDuckMirror`); `dj-gain-drift` records a loudness or duck change that would make the join-out level differ.

The app falls back to the regular transition in these cases (all recorded, see the code table below):
- the server answers `crossfade` (a verdict, logged only), or the clip timeline cannot be played frame-exactly;
- the crossfade is already running, or the deck is not ready or too late;
- a "sleep after this track" timer targets A (a verdict, logged only);
- A and B have different quality tiers, or need different LoudnessEnhancer boosts;
- the player plays a different codec than the server analysed (`a_mime` / `b_mime`), for example a cached MP3 after the account switched to lossless, or any rate differs from the clip's;
- A's alignment cannot be confirmed before the clip leaves pure A, or the join-in cannot run in time.

Declines that depend on position or transient state (`dj-no-session-for-origin`, `dj-start-too-late`, `dj-crossfade-already-running`, `dj-deck-not-ready`, `dj-deck-late`, `dj-unverified-primary-timing`, `dj-mixer-no-output`, `dj-primary-not-feeding`, `dj-primary-unmapped`, `dj-align-a-unconfirmed`, `dj-join-in-too-late`, `dj-align-a-timeout`) are planned again after a user seek.

**Timing.** The server analyses and renders on ffmpeg's decode timeline. The player's media samples differ from it by a per-track integer skew (`LoggeRythmDjDecoderOffset.skewFrames`, ffmpeg sample = player sample + skew; source: Media3 1.10.1, AOSP codec2):
- MP3: `c2.android.mp3.decoder` drops its 529-sample delay after every start and every flush.
- Media3 trims the LAME encoder delay D only after a reconfiguration (prepare, item change, cross-item seek). A seek within the same item does not trim it again.
- ffmpeg drops (D + 529) samples for tagged MP3 files and nothing for untagged ones. The clip carries that value as `a_start_skip_s` / `b_start_skip_s` (from ffprobe).
- The controller tracks whether the primary is currently "trimmed". It only mixes with verified decoders (`c2.android.mp3.decoder`, `c2.android.flac.decoder`); with any other decoder it declines (`dj-unverified-primary-timing` with the decoder name).
- The skews are **priors**: the correlation confirms and corrects them, and a residual of more than one frame is recorded as `dj-a-prior-off` / `dj-b-prior-off` (with mime, trim state and encoder delay).
- A's and B's format and decoder come from `onAudioInputFormatChanged` / `onAudioDecoderInitialized`, attributed to the queue window of the event (never `player.audioFormat`, which can still be A's after the seek into B).
- The B seek target uses an estimate of B's skew; its error (≤ about 37 ms) is removed by hold/drop.

The earlier position-based phase lock (Sonic speed nudges and AudioTrack-drain modelling) was removed: speed nudges make the mixer's media mapping inexact, and with the single mixer output there is no per-player AudioTrack drain to model any more.

Logs: `adb logcat -s LoggeRythmDj`.

## Mixer

The Android service has a single audio output. Every ExoPlayer writes 16-bit PCM into its own mixer channel (`LoggeRythmMixerAudioOutputProvider`). One `URGENT_AUDIO` thread (`LoggeRythmMixer`) mixes the channels in float and writes a single PCM_FLOAT stream into a single Media3 `AudioTrackAudioOutput` on the session's audio session id. Effects and the visualizer therefore cover every player.

There is no second output path. If the track cannot be created, or dies for good, every channel's next write throws. Nothing falls back to two AudioTracks. The mixer does not resample, so a second channel at another rate is rejected (`LoggeRythmMixerRateMismatchException`).

`LoggeRythmMixerCore` is pure Kotlin, so the JVM tests can run it frame by frame. It provides:

- **Gains.** Each channel has a base gain (the player's `volume` × its focus duck) and transition envelopes (LINEAR or EQUAL_POWER) evaluated per output frame.
- **Exact-frame operations.** `hold` (the channel waits until mixer frame N), `drop` (skip N of the channel's frames), `splice` (from → to at frame N with a short ramp, optionally only if the next frames are bit-identical) and `scheduleCallback`. Every operation reports DONE, FAILED or CANCELLED.
- **Positions.** The segment that is playing, the first mixed frame, consumed and buffered frames, and a `peekPcm` of the ring.
- **Position-guarded splices.** `splice(..., guard = SpliceGuard(fromSegment, fromFrame, toSegment, toFrame))` checks under the mixer lock, at the exact frame, that both channels still feed those segments and are at those segment frames. Otherwise it fails with `mixer-splice-position-mismatch` and changes nothing. `segmentFrameAt(segment, mixerFrame)` predicts the segment frame a continuously feeding segment plays at a future mixer frame (scheduled but not yet executed holds and drops are invisible to it, so callers also check `alignmentPending()` inside `atomically`).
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

The end user sees nothing: no toast and no JS event. Every Smart failure and every DJ failure and decline except verdicts (the server's crossfade reason, sleep-after-current-item) is recorded once per transition in `LoggeRythmTransitionDiagnostics`:

- Logged with `Log.e` (tag `LoggeRythmCrossfade` / `LoggeRythmDj`).
- Written to the native diagnostics outbox as kind `smart` or `dj`, with a reason code, numbers (frames, lags, corrections, mixer stats) and the stage (Smart: `fading`, `handoff` or `finishing`; DJ: `plan`, `align-a`, `join-in`, `clip`, `seeking`, `align-b`, `join-out` or `finishing`). Every in-run DJ record carries the 17 summary numbers (`sample_rate`, `entry_frame`, `entry_late_frames`, `a_skew_frames`, `a_prior_k_frames`, `a_k_frames`, `a_correction_frames`, `join_in_frame`, `b_skew_frames`, `b_prior_k_frames`, `b_k_frames`, `b_correction_frames`, `join_out_frame`, `measurements`, `splice_attempts`, `last_lag_frames`, `last_peak_permille`) plus at most 5 code-specific extras. There is no clip id: the server derives it from the track pair, so it would identify A → B without the track consent.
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
| `smart-deck-not-ready` | B is not READY 1 s after `startAt`, or, when B was only requested later (playback started or was sought close to the end of A), 2.5 s after that request |
| `smart-ended-before-fade` | B was requested, but A ended and Media3 advanced before the fade was armed (B was not ready in time and the `smart-deck-not-ready` deadline lay past the end of A, or the monitor did not get to arm). Detail: `requested_at_ms`, `remaining_at_request_ms`, `since_request_wall_ms`, `planned_start_ms`, `fade_ms`, `outgoing_duration_ms`, `undisturbed_from_ms`, `deck_state`. Not recorded when a seek, skip, play/pause, focus suppression, queue, repeat, shuffle, speed or crossfade setting change, sleep timer, DJ claim or gapless album left A less than 2.5 s from there |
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

**DJ codes** (kind `dj`):

| Code | Stage | Meaning |
| --- | --- | --- |
| `dj-no-session-for-origin` | plan | No session cookie for the stream origin (retryable) |
| `dj-quality-mismatch` | plan | A and B stream at different quality tiers |
| `dj-loudness-boost-differs` | plan | A and B need different LoudnessEnhancer boosts |
| `dj-plan-fetch-failed` / `dj-plan-invalid` / `dj-clip-download-failed` | plan | Plan request, plan JSON or clip download failed (retried after 60 s) |
| `dj-clip-timeline-invalid` | plan | The clip's frames leave no room for a frame-exact run (`what`) |
| `dj-start-too-late` | plan | A is already too close to the latest join-in (retryable) |
| `dj-crossfade-already-running` | plan | The crossfade started first (retryable) |
| `dj-deck-prepare-failed` / `dj-deck-not-ready` / `dj-deck-late` | plan | The clip deck failed, was not ready, or A ran past its second pre-roll |
| `dj-session-changed` | plan | The primary is not on the mixer's audio session |
| `dj-unverified-primary-timing` | plan / align-b | Decoder or format without verified delay handling (`side`) |
| `dj-source-codec-mismatch` | plan / align-b | The player plays another codec than the server analysed (`side`) |
| `dj-rate-mismatch` | plan / any | Clip, A, B, primary, deck or mixer rates differ |
| `dj-mixer-failed` / `dj-mixer-no-output` | plan / any | The mixer failed internally / has no running output. A mixer that dies during a run is recorded as `dj-mixer-failed` (`abort_reason` when an abort found it), never as the deck error, stopped primary or deadline it causes |
| `dj-primary-not-feeding` / `dj-primary-unmapped` | plan | A's channel does not feed or is not mapped yet when arming had to happen |
| `dj-mapping-inexact` | plan / align-a / align-b | A media→frame mapping is not exact (`side`) |
| `dj-primary-gain-busy` | plan | The primary's transition gain is already in use |
| `dj-primary-segment-changed` / `dj-deck-segment-changed` / `dj-deck-ended` / `dj-deck-error` | any | A channel changed or failed under the run |
| `dj-align-a-not-converged` / `dj-align-b-not-converged` | align-a / align-b | The offset did not reach 0 within 12 corrections |
| `dj-align-a-disagrees` / `dj-align-b-disagrees` | align-a / align-b | Measurements kept moving K |
| `dj-align-a-unconfirmed` | align-a | No two Matches before the clip leaves pure A (retryable) |
| `dj-align-too-short` / `dj-align-error` / `dj-step-error` | any | A measurement or a step failed (`error`) |
| `dj-join-in-too-late` / `dj-join-out-too-late` | align-a / align-b | The join can no longer start in time |
| `dj-join-in-failed` / `dj-join-out-failed` | align-a / align-b | The mixer refused the join for good |
| `dj-align-a-timeout` / `dj-align-b-timeout` / `dj-run-timeout` | any | A wall-clock safety deadline passed |
| `dj-primary-no-frames` / `dj-b-format-unknown` | seeking / align-b | The primary delivered no B audio, or B's format was never reported |
| `dj-target-moved` | clip | B is no longer at its queue index at the seek (no seek is issued; the hand-back cuts on side A) |
| `dj-aborted-<reason>` | any | An abort nobody asked for (see the abort table); not recorded when the run already recorded its failure and the abort only ends the hand-back |
| `dj-pause-unaligned` | any | A pause could not keep the listener's place |
| `dj-cut-unaligned` / `dj-fallback-ramp-failed` | finishing | The hand-back was not aligned / its ramp failed |
| `dj-a-prior-off` / `dj-b-prior-off` | align-a / align-b | Notice: the decoder skew prior was off by more than one frame |
| `dj-align-b-unconfirmed` | align-b | Notice: joined B on the unconfirmed prior |
| `dj-join-in-glitched` / `dj-join-out-glitched` | join-in / join-out | Notice: a join ramp did not mix the same content |
| `dj-deck-underrun` | join-out | Notice: the deck underran while audible |
| `dj-gain-drift` | align-b | Notice: the primary's base gain differs from the join-out's expectation by more than 1 % (plus the 0.001 step of the per-mille loudness gain) |

A DJ failure before the join-in declines the run: nothing audible changed (the deck was muted) and the regular transition takes over. After it, the sound moves back to the primary: aligned while the deck still plays unstretched A or once the primary carries B (10 ms splice), otherwise a 10 ms jump (`dj-cut-unaligned`).

## Known gaps

- Pairs with different LoudnessEnhancer boosts (quiet tracks with loudness normalization on) are not mixed. The enhancer is per session and would jump in the middle of the song.
- Offline downloads (local files) are not mixed. Neither are pairs with different quality tiers.
- Half/double tempo is rejected (`HALF_DOUBLE_TEMPO`), and there is no key or vocal detection.
- Sources that are not 44.1 kHz (for example 48 kHz) are not mixed (`RENDER_UNSUITABLE`): the mixer never resamples.
- The DJ handoff on mixer frames is verified only by the JVM tests (frame exactness). Real-device validation is pending: deck pre-roll, decoder-skew priors, VBR seek PTS error, correlation thresholds, B's format event, guard refusal rates and level match at the joins.

## Prototype results (20 tracks, Nov 26 2026)

- Over 380 ordered pairs, about 8 % come out as `beatmatch`.
- Of 8 beatmatch renders, 6 align to ≤ 3 ms and one to 9.7 ms. Two kicks fuse below about 5 ms.
- Analysis takes 12–18 s per track on the Homebox (CPU, 4 threads). Rendering a clip takes about 2 s.
- The Docker image grows by about 1.6 GB (CPU torch).
