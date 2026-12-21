package top.logge.loggerythm.player

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.roundToLong
import org.json.JSONObject

internal data class LoggeRythmCrossfadeConfig(
  val enabled: Boolean = false,
  val durationSec: Double = 0.0,
) {
  val durationMs: Long
    get() = (durationSec * 1_000.0).roundToLong().coerceAtLeast(0L)

  companion object {
    const val MIN_DURATION_SEC = 0.0
    const val MAX_DURATION_SEC = 12.0

    fun validated(enabled: Boolean, durationSec: Double): LoggeRythmCrossfadeConfig {
      if (!durationSec.isFinite() || durationSec < MIN_DURATION_SEC || durationSec > MAX_DURATION_SEC) {
        throw PlayerProtocolException("crossfade-duration-invalid")
      }
      return LoggeRythmCrossfadeConfig(
        enabled = enabled && durationSec > 0.0,
        durationSec = durationSec,
      )
    }
  }
}

internal data class LoggeRythmTrackCuePoints(
  val introEndMs: Long? = null,
  val outroStartMs: Long? = null,
) {
  companion object {
    fun fromExtras(extrasJson: String): LoggeRythmTrackCuePoints {
      if (extrasJson.isBlank() || extrasJson == "{}") return LoggeRythmTrackCuePoints()
      val root = try {
        JSONObject(extrasJson)
      } catch (_: Exception) {
        return LoggeRythmTrackCuePoints()
      }
      val crossfade = root.optJSONObject("crossfade")
      val track = root.optJSONObject("track")
      val introEndSec = positiveFinite(crossfade, "introEndSec")
        ?: positiveFinite(root, "introEndSec")
        ?: positiveFinite(track, "intro_end_sec")
      val outroStartSec = positiveFinite(crossfade, "outroStartSec")
        ?: positiveFinite(root, "outroStartSec")
        ?: positiveFinite(track, "outro_start_sec")
      return LoggeRythmTrackCuePoints(
        introEndMs = introEndSec?.let { (it * 1_000.0).roundToLong() },
        outroStartMs = outroStartSec?.let { (it * 1_000.0).roundToLong() },
      )
    }

    private fun positiveFinite(obj: JSONObject?, key: String): Double? {
      if (obj == null || !obj.has(key) || obj.isNull(key)) return null
      val raw = obj.opt(key) as? Number ?: return null
      val value = raw.toDouble()
      return if (value.isFinite() && value >= 0.0) value else null
    }
  }
}

internal data class LoggeRythmCrossfadePlan(
  val prepareAtMs: Long,
  val startAtMs: Long,
  val fadeDurationMs: Long,
  val incomingStartPositionMs: Long,
)

/** Pure, JVM-testable crossfade trigger planner supporting optional intro/outro cue points. */
internal object LoggeRythmCrossfadePlanner {
  const val PREPARE_LEAD_MS = 1_500L
  const val MIN_TRACK_DURATION_MS = 4_000L

  fun plan(
    config: LoggeRythmCrossfadeConfig,
    outgoingDurationMs: Long,
    outgoingCuePoints: LoggeRythmTrackCuePoints,
    incomingDurationMs: Long?,
    incomingCuePoints: LoggeRythmTrackCuePoints,
    repeatMode: Int,
    hasNextItem: Boolean,
    isSleepFading: Boolean,
    playbackSpeed: Float = 1.0f,
  ): LoggeRythmCrossfadePlan? {
    if (!config.enabled || !hasNextItem || isSleepFading) return null
    if (repeatMode == Player.REPEAT_MODE_ONE) return null
    val speed = playbackSpeed.takeIf { it.isFinite() && it > 0f } ?: 1.0f
    if (config.durationMs <= 0L) return null
    if (outgoingDurationMs < MIN_TRACK_DURATION_MS) return null

    val incomingStartPositionMs = when (val intro = incomingCuePoints.introEndMs) {
      null -> 0L
      else -> {
        val maxIntro = if (incomingDurationMs != null && incomingDurationMs > 0L) {
          (incomingDurationMs / 3L).coerceAtMost(MAX_INTRO_SKIP_MS)
        } else {
          MAX_INTRO_SKIP_MS
        }
        intro.coerceIn(0L, maxIntro)
      }
    }
    // B (on the deck, at speed 1) must outlast the fade plus the handoff that follows it
    val requestedWallFadeMs = if (incomingDurationMs != null && incomingDurationMs > 0L) {
      config.durationMs.coerceAtMost(incomingDurationMs - incomingStartPositionMs - INCOMING_TAIL_MS)
    } else {
      config.durationMs
    }
    if (requestedWallFadeMs < 250L) return null

    // Convert the wall-clock fade and handoff lead to media time at the current speed.
    val requestedMediaFadeMs = (requestedWallFadeMs * speed.toDouble()).roundToLong()
    val maxMediaFadeMs = (outgoingDurationMs * 45L) / 100L
    val mediaFadeMs = requestedMediaFadeMs.coerceAtMost(maxMediaFadeMs)
    val clampedWallFadeMs = (mediaFadeMs / speed.toDouble()).roundToLong()
    if (clampedWallFadeMs < 250L) return null

    // Leave time for the monitor to start and complete the fade before Media3 advances the queue.
    val handoffLeadMs = (HANDOFF_LEAD_MS * speed.toDouble()).roundToLong()
    val defaultStartMs = (outgoingDurationMs - mediaFadeMs - handoffLeadMs).coerceAtLeast(0L)
    val startAtMs = when (val outro = outgoingCuePoints.outroStartMs) {
      null -> defaultStartMs
      else -> if (outro in 1_000L until outgoingDurationMs) {
        outro.coerceAtMost(defaultStartMs)
      } else {
        defaultStartMs
      }
    }
    val remainingMediaFromStart = (outgoingDurationMs - startAtMs).coerceAtLeast(1L)
    val effectiveMediaFadeMs = mediaFadeMs.coerceAtMost(remainingMediaFromStart)
    val effectiveWallFadeMs = (effectiveMediaFadeMs / speed.toDouble()).roundToLong().coerceAtLeast(250L)
    val mediaLeadMs = (PREPARE_LEAD_MS * speed.toDouble()).roundToLong()
    val prepareAtMs = (startAtMs - mediaLeadMs).coerceAtLeast(0L)

    return LoggeRythmCrossfadePlan(
      prepareAtMs = prepareAtMs,
      startAtMs = startAtMs,
      fadeDurationMs = effectiveWallFadeMs,
      incomingStartPositionMs = incomingStartPositionMs,
    )
  }

  /** How long the deck may still be preparing after the planned start before the run is declined. */
  const val DECK_READY_GRACE_MS = 1_000L

  /**
   * A's position at which a deck that is still not READY declines the transition. B normally
   * prepares [PREPARE_LEAD_MS] before [startAtMs]. When B was only requested later (playback
   * started or was sought close to A's end), the deck gets the same preparation time counted from
   * that request instead of failing at once; `scheduleEntry` then shortens the fade to what is left
   * of A, or declines `smart-start-too-late`.
   */
  fun deckReadyDeadlineMs(startAtMs: Long, preparedAtPositionMs: Long): Long =
    max(startAtMs, preparedAtPositionMs + PREPARE_LEAD_MS) + DECK_READY_GRACE_MS

  private const val MAX_INTRO_SKIP_MS = 30_000L
  private const val HANDOFF_LEAD_MS = 200L
  /** What B must still have after the fade: the self-seek, alignment and splice (or the cut). */
  const val INCOMING_TAIL_MS = 6_000L
}


/** The Smart handoff's own seeks of the primary, matched by (index, position) so they never abort it. */
internal class LoggeRythmSelfSeekTracker {
  private var expected: Pair<Int, Long>? = null
  private var adjustingIndex: Int? = null

  fun expect(index: Int, positionMs: Long) {
    expected = index to positionMs
    adjustingIndex = null
  }

  /** True when this discontinuity is our seek (or Media3's adjustment of it); consumes the seek. */
  fun consume(reason: Int, newIndex: Int, newPositionMs: Long): Boolean = when (reason) {
    Player.DISCONTINUITY_REASON_SEEK -> {
      val seek = expected
      if (seek != null && seek.first == newIndex && seek.second == newPositionMs) {
        expected = null
        adjustingIndex = newIndex
        true
      } else {
        false
      }
    }
    Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT -> adjustingIndex != null && adjustingIndex == newIndex
    else -> false
  }

  fun clear() {
    expected = null
    adjustingIndex = null
  }
}

/**
 * Remembers the deck request until the fade is armed or declined. When A ends first, Media3 advances
 * on its own and the crossfade is lost; [onAutoTransition] turns that into the failure to record.
 * A deck that is only ready after A's end never reaches `smart-deck-not-ready` when that deadline
 * lies past A's end (a late request, a short fade, a stalled monitor).
 *
 * User actions (and anything else that rules the crossfade out) call [interrupted], which drops the
 * request. A later loss counts only if A still had [MIN_UNDISTURBED_MS] left from there: a seek or
 * queue change right at A's end leaves no time to prepare and is no failure.
 */
internal class LoggeRythmPendingFade {
  data class Request(
    val sourceMediaId: String,
    val targetMediaId: String,
    val positionMs: Long,
    val outgoingDurationMs: Long,
    val startAtMs: Long,
    val fadeMs: Long,
    val realtimeMs: Long,
  )

  data class Missed(val request: Request, val failure: LoggeRythmSmartHandoff.Failure)

  private var request: Request? = null
  /** A's position from which playback went on undisturbed: the last seek, resume, queue change... */
  private var undisturbedFromMs = 0L

  fun requested(next: Request) {
    request = next
  }

  /** The fade is armed, or the transition was declined with a record of its own. */
  fun settled() {
    request = null
  }

  fun interrupted(positionMs: Long) {
    request = null
    undisturbedFromMs = positionMs.coerceAtLeast(0L)
  }

  /** The current item ended on its own and [toMediaId] began. Null: nothing was lost. */
  fun onAutoTransition(fromMediaId: String?, toMediaId: String?, deckState: Int?, realtimeMs: Long): Missed? {
    val pending = request
    val from = undisturbedFromMs
    interrupted(0L) // the next item starts here
    if (pending == null || pending.sourceMediaId != fromMediaId || pending.targetMediaId != toMediaId) return null
    if (pending.outgoingDurationMs - from < MIN_UNDISTURBED_MS) return null
    val remainingMs = pending.outgoingDurationMs - pending.positionMs
    return Missed(
      pending,
      LoggeRythmSmartHandoff.Failure(
        "smart-ended-before-fade",
        "A ended before the fade was armed: the deck was requested at ${pending.positionMs} ms with " +
          "$remainingMs ms of A left (planned start ${pending.startAtMs} ms, deck state $deckState)",
        mapOf(
          "requested_at_ms" to pending.positionMs,
          "remaining_at_request_ms" to remainingMs,
          "since_request_wall_ms" to realtimeMs - pending.realtimeMs,
          "planned_start_ms" to pending.startAtMs,
          "fade_ms" to pending.fadeMs,
          "outgoing_duration_ms" to pending.outgoingDurationMs,
          "undisturbed_from_ms" to from,
          "deck_state" to deckState,
        ),
      ),
    )
  }

  companion object {
    /** As long as a late-requested deck gets before it counts as not ready. */
    const val MIN_UNDISTURBED_MS =
      LoggeRythmCrossfadePlanner.PREPARE_LEAD_MS + LoggeRythmCrossfadePlanner.DECK_READY_GRACE_MS
  }
}

/**
 * Focus ducking reaches only the primary's channel (Media3 multiplies its AudioOutput volume; the
 * deck has no focus). The duck factor is the primary channel's base gain over the player volume;
 * it is taken only from a reading seen twice in a row, so the short lag between a player.volume
 * change and its arrival at the channel (loudness at the item change) is never mirrored.
 */
internal class LoggeRythmDuckMirror {
  private var last: Pair<Float, Float>? = null

  var factor = 1f
    private set

  fun reset(playerVolume: Float, channelGain: Float) {
    last = playerVolume to channelGain
    factor = ratio(playerVolume, channelGain) ?: 1f
  }

  /** The new factor when a stable reading changed it, else null. */
  fun observe(playerVolume: Float, channelGain: Float): Float? {
    val reading = playerVolume to channelGain
    val stable = reading == last
    last = reading
    if (!stable) return null
    val next = ratio(playerVolume, channelGain) ?: return null
    if (next == factor) return null
    factor = next
    return next
  }

  private fun ratio(playerVolume: Float, channelGain: Float): Float? =
    if (playerVolume > 0f) (channelGain / playerVolume).coerceIn(0f, 1f) else null
}

/** Which primary-player events end a running Smart transition, and how. */
internal object LoggeRythmSmartEventPolicy {
  data class Batch(
    /** The queue, repeat or shuffle mode changed so that A -> B is no longer the transition. */
    val queueMoved: Boolean,
    val mediaItemTransition: Boolean,
    val discontinuity: Boolean,
    /** Every discontinuity of the batch was the transition's own (self-seek, or A ending on its own). */
    val discontinuitiesExpected: Boolean,
    /** A discontinuity nobody asked for (an auto transition that is not A -> B, an internal one). */
    val unexpectedDiscontinuityIsFailure: Boolean,
    /** Speed or pitch changed (or silence skipping toggled): the fade's media mapping no longer holds. */
    val playbackParametersChanged: Boolean,
    val playWhenReady: Boolean,
    val playbackState: Int,
    val isPlaying: Boolean,
    val suppressed: Boolean,
  )

  /** [isFailure]: not a user action; recorded in the diagnostics like every Smart failure. */
  data class Abort(val reason: String, val kind: LoggeRythmSmartHandoff.AbortKind, val isFailure: Boolean)

  /** [fading]: before the self-seek, when a rebuffer of A and a speed change also end it. */
  fun abortFor(fading: Boolean, batch: Batch): Abort? = when {
    batch.queueMoved -> Abort("queue-changed", JUMP, isFailure = false)
    batch.discontinuity && !batch.discontinuitiesExpected ->
      if (batch.unexpectedDiscontinuityIsFailure) {
        Abort("unexpected-discontinuity", JUMP, isFailure = true)
      } else {
        Abort("position-discontinuity", JUMP, isFailure = false)
      }
    batch.mediaItemTransition && !(batch.discontinuity && batch.discontinuitiesExpected) ->
      Abort("media-item-changed", JUMP, isFailure = false)
    !batch.playWhenReady -> Abort("paused", PAUSE, isFailure = false)
    batch.playbackState == Player.STATE_IDLE || batch.playbackState == Player.STATE_ENDED ->
      Abort("playback-stopped", JUMP, isFailure = true)
    batch.suppressed -> Abort("playback-suppressed", PAUSE, isFailure = true)
    fading && batch.playbackParametersChanged -> Abort("playback-parameters-changed", JUMP, isFailure = false)
    // after the self-seek the primary buffers B by design while the deck keeps playing it
    fading && !batch.isPlaying -> Abort("not-playing", JUMP, isFailure = true)
    else -> null
  }

  fun abortReason(fading: Boolean, batch: Batch): String? = abortFor(fading, batch)?.reason

  /** User seeks, skips and removals are user actions; anything else nobody asked for is a failure. */
  fun isFailureDiscontinuity(reason: Int): Boolean =
    reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION || reason == Player.DISCONTINUITY_REASON_INTERNAL

  private val JUMP = LoggeRythmSmartHandoff.AbortKind.JUMP
  private val PAUSE = LoggeRythmSmartHandoff.AbortKind.PAUSE
}

/**
 * Smart crossfade through the service mixer.
 *
 * A lazily-created deck [ExoPlayer] plays the next queue item on its own mixer channel. The mixer
 * holds it until the primary reaches the planned start frame, runs a per-frame equal-power fade
 * (no player.volume writes), and after the fade the primary self-seeks into B ~200 ms behind the
 * deck. [LoggeRythmSmartHandoff] aligns the two channels on their PCM and splices deck -> primary
 * sample-continuously; then the deck stops. The primary stays the session player throughout, so
 * the MediaSession timeline, Android Auto and persistence see one ordinary seek into B. Every
 * failure (including aborts that no user caused) is recorded in [LoggeRythmTransitionDiagnostics]
 * (kind smart) once per transition and ends in a cut, so playback always continues; nothing is
 * shown to the user.
 *
 * Not handled yet: the session's per-track LoudnessEnhancer boost still switches from A's to B's
 * at the self-seek (a level step in B when the two boosts differ), as before the mixer.
 */
@UnstableApi
internal class LoggeRythmDualPlayerCrossfadeController(
  private val context: Context,
  private val primaryPlayer: ExoPlayer,
  /** What the deck reads B through (the service: the playback cache). */
  private val deckDataSourceFactory: () -> DataSource.Factory,
  private val audioAttributes: AudioAttributes,
  /** The primary's mixer channel; [primaryPlayer] was built with its renderers factory. */
  private val primaryAudio: LoggeRythmMixerPlayerAudio,
  private val mixerCore: LoggeRythmMixerCore,
  /** A fresh mixer channel (and renderers factory) for each deck ExoPlayer. */
  private val newDeckAudio: () -> LoggeRythmMixerPlayerAudio,
  /** The mixer's session (= the primary's), so the session effects cover the deck too. */
  private val audioSessionId: Int,
  private val diagnostics: LoggeRythmTransitionDiagnostics,
  private val mixerStats: () -> Map<String, Long>,
  private val trackIdForMediaId: (String) -> String?,
  private val isSleepFading: () -> Boolean,
  /** True while a "sleep after this track" timer targets the current item: no crossfade into B. */
  private val sleepsAfterCurrentItem: () -> Boolean,
  private val loudnessScaleForMediaId: (String?) -> Float,
  /** True while a DJ transition owns the current A -> B transition. */
  private val isTransitionClaimed: () -> Boolean = { false },
  /** True when A -> B (media ids) are adjacent album tracks that play gapless ([LoggeRythmAlbumGaplessPolicy]). */
  private val playsAlbumGapless: (String, String) -> Boolean = { _, _ -> false },
) {
  private val mainHandler = Handler(Looper.getMainLooper())
  private val alignExecutor: ExecutorService =
    Executors.newSingleThreadExecutor { task -> Thread(task, "LoggeRythmSmartAlign") }
  private var config = LoggeRythmCrossfadeConfig()
  private var secondaryPlayer: ExoPlayer? = null
  private var deckAudio: LoggeRythmMixerPlayerAudio? = null
  /** (source, target) media ids whose transition failed; it stays a regular one while A plays. */
  private var failedTransition: Pair<String, String>? = null
  private var preparedTargetIndex: Int = C.INDEX_UNSET
  private var preparedTargetMediaId: String? = null
  /** A's position when the deck was asked to prepare the current target. */
  private var preparedAtPositionMs: Long = 0L
  private var transition: Transition? = null
  private var generation = 0
  private var monitorScheduled = false
  private var released = false
  private val selfSeeks = LoggeRythmSelfSeekTracker()
  private val pendingFade = LoggeRythmPendingFade()
  private val duckMirror = LoggeRythmDuckMirror()
  private val cuePoints = LoggeRythmRecentParses(parse = LoggeRythmTrackCuePoints::fromExtras)
  private var unexpectedDiscontinuity = false
  private var unexpectedDiscontinuityIsFailure = false

  private enum class Stage { FADING, HANDOFF, FINISHING }

  private class Transition(
    val generation: Int,
    val sourceIndex: Int,
    val sourceMediaId: String,
    val targetIndex: Int,
    val targetMediaId: String,
    val incomingBase: Float,
    val handoff: LoggeRythmSmartHandoff,
  ) {
    var stage = Stage.FADING
    var deadline: Runnable? = null
  }

  private val primaryLane = primaryAudio.lane()

  private val monitorRunnable = object : Runnable {
    override fun run() {
      monitorScheduled = false
      if (released) return
      tick()
      scheduleMonitorIfNeeded()
    }
  }

  private val primaryListener = object : Player.Listener {
    override fun onPositionDiscontinuity(
      oldPosition: Player.PositionInfo,
      newPosition: Player.PositionInfo,
      reason: Int,
    ) {
      if (reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION) {
        // before this batch's onEvents releases the deck
        recordIfEndedBeforeFade(oldPosition.mediaItem?.mediaId, newPosition.mediaItem?.mediaId)
      } else if (!LoggeRythmSmartEventPolicy.isFailureDiscontinuity(reason)) {
        pendingFade.interrupted(newPosition.positionMs)
      }
      val t = transition ?: return
      val ours = when {
        selfSeeks.consume(reason, newPosition.mediaItemIndex, newPosition.positionMs) -> true
        reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION &&
          t.stage == Stage.FADING &&
          oldPosition.mediaItemIndex == t.sourceIndex &&
          oldPosition.mediaItem?.mediaId == t.sourceMediaId &&
          newPosition.mediaItemIndex == t.targetIndex &&
          newPosition.mediaItem?.mediaId == t.targetMediaId &&
          !isSleepFading() -> {
          // A ended before the fade did (the mixer already muted B-from-0 at A's stream boundary)
          guarded(t) { beginHandoff(t, outgoingEnded = true) }
          true
        }
        else -> false
      }
      if (!ours) {
        unexpectedDiscontinuity = true
        if (LoggeRythmSmartEventPolicy.isFailureDiscontinuity(reason)) unexpectedDiscontinuityIsFailure = true
      }
    }

    // Queue, mode, speed and play/pause changes; a rebuffer is not among them.
    override fun onTimelineChanged(timeline: Timeline, reason: Int) {
      // a source update (a duration becoming known) is not a queue change
      if (reason == Player.TIMELINE_CHANGE_REASON_PLAYLIST_CHANGED) interruptPendingFade()
    }

    override fun onRepeatModeChanged(repeatMode: Int) = interruptPendingFade()

    override fun onShuffleModeEnabledChanged(shuffleModeEnabled: Boolean) = interruptPendingFade()

    override fun onPlaybackParametersChanged(playbackParameters: PlaybackParameters) = interruptPendingFade()

    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) = interruptPendingFade()

    override fun onPlaybackSuppressionReasonChanged(playbackSuppressionReason: Int) = interruptPendingFade()

    override fun onEvents(player: Player, events: Player.Events) {
      if (released) return
      val unexpected = unexpectedDiscontinuity
      val unexpectedFailure = unexpectedDiscontinuityIsFailure
      unexpectedDiscontinuity = false
      unexpectedDiscontinuityIsFailure = false
      val t = transition
      if (t != null) {
        val queueEvent = events.containsAny(
          Player.EVENT_TIMELINE_CHANGED,
          Player.EVENT_REPEAT_MODE_CHANGED,
          Player.EVENT_SHUFFLE_MODE_ENABLED_CHANGED,
        )
        val abort = LoggeRythmSmartEventPolicy.abortFor(
          fading = t.stage == Stage.FADING,
          batch = LoggeRythmSmartEventPolicy.Batch(
            // a source update or an append after B leaves the transition alone
            queueMoved = queueEvent && !pairIntact(t),
            mediaItemTransition = events.contains(Player.EVENT_MEDIA_ITEM_TRANSITION),
            discontinuity = events.contains(Player.EVENT_POSITION_DISCONTINUITY),
            discontinuitiesExpected = !unexpected,
            unexpectedDiscontinuityIsFailure = unexpectedFailure,
            playbackParametersChanged = events.contains(Player.EVENT_PLAYBACK_PARAMETERS_CHANGED),
            playWhenReady = player.playWhenReady,
            playbackState = player.playbackState,
            isPlaying = player.isPlaying,
            suppressed = player.playbackSuppressionReason != Player.PLAYBACK_SUPPRESSION_REASON_NONE,
          ),
        )
        if (abort != null) abortTransition(abort.reason, abort.kind, abort.isFailure)
      } else if (
        events.contains(Player.EVENT_TIMELINE_CHANGED) ||
        events.contains(Player.EVENT_MEDIA_ITEM_TRANSITION) ||
        events.contains(Player.EVENT_POSITION_DISCONTINUITY) ||
        (
          (
            events.contains(Player.EVENT_IS_PLAYING_CHANGED) ||
              events.contains(Player.EVENT_PLAY_WHEN_READY_CHANGED) ||
              events.contains(Player.EVENT_PLAYBACK_STATE_CHANGED)
            ) && !player.isPlaying
          )
      ) {
        releasePreparedDeck()
      }
      scheduleMonitorIfNeeded()
    }
  }

  private val deckListener = object : Player.Listener {
    override fun onPlayerError(error: PlaybackException) {
      onDeckError(error)
    }

    override fun onPlaybackStateChanged(playbackState: Int) {
      if (playbackState != Player.STATE_ENDED) return
      val t = transition ?: return
      if (t.stage == Stage.FINISHING) return // the cut is moving away from the deck already
      failTransition(t, t.handoff.failExternally("smart-deck-ended", "the deck reached the end of B during the transition"))
    }
  }

  init {
    primaryPlayer.addListener(primaryListener)
  }

  fun currentConfig(): LoggeRythmCrossfadeConfig = config

  fun setConfig(next: LoggeRythmCrossfadeConfig) {
    // the settings sync pushes the same config again; only a change is the user's
    if (next != config) interruptPendingFade()
    config = next
    if (!next.enabled) {
      abortTransition("disabled")
      releaseSecondaryPlayer()
      stopMonitor()
    } else {
      scheduleMonitorIfNeeded()
    }
  }

  fun isCrossfadeActive(): Boolean = transition != null

  fun release() {
    if (released) return
    stopMonitor()
    primaryPlayer.removeListener(primaryListener)
    abortTransition("released")
    released = true
    releaseSecondaryPlayer()
    alignExecutor.shutdown()
  }

  // ---- planning (100 ms monitor) --------------------------------------------------------------

  private fun tick() {
    val t = transition
    if (t != null) {
      // a dead mixer fires no entry, fade-end or step callback again: end under the real cause
      if (t.stage != Stage.FINISHING) t.handoff.mixerFailure()?.let { return failTransition(t, it) }
      when {
        t.stage == Stage.FINISHING -> Unit // the cut runs on its own deadline
        isSleepFading() -> abortTransition("sleep-fade")
        t.stage == Stage.FADING && sleepsAfterCurrentItem() -> abortTransition("sleep-after-track")
        t.stage == Stage.FADING && !primaryPlayer.isPlaying -> abortTransition("not-playing", isFailure = true)
        t.stage == Stage.FADING &&
          (primaryPlayer.playbackParameters != PlaybackParameters.DEFAULT || primaryPlayer.skipSilenceEnabled) ->
          // skip silence has no player event; the fade's speed-1 mapping no longer holds
          abortTransition("playback-parameters-changed")
        else -> guarded(t) { mirrorDucking(t) }
      }
      return
    }
    if (!primaryPlayer.isPlaying) {
      // a pause interrupts through the listener; a rebuffer keeps the pending fade
      releasePreparedDeck()
      return
    }
    if (!config.enabled || isSleepFading() || sleepsAfterCurrentItem() || isTransitionClaimed()) {
      releasePreparedDeck()
      interruptPendingFade()
      return
    }

    val currentItem = primaryPlayer.currentMediaItem ?: return
    failedTransition?.let { if (it.first != currentItem.mediaId) failedTransition = null }
    val nextIndex = primaryPlayer.nextMediaItemIndex
    val hasNext = nextIndex != C.INDEX_UNSET && nextIndex in 0 until primaryPlayer.mediaItemCount
    if (!hasNext) return
    val nextItem = primaryPlayer.getMediaItemAt(nextIndex)
    val pair = currentItem.mediaId to nextItem.mediaId
    if (failedTransition == pair) return
    if (playsAlbumGapless(currentItem.mediaId, nextItem.mediaId)) {
      // adjacent tracks of one album: Media3 plays them gapless, no crossfade
      releasePreparedDeck()
      interruptPendingFade()
      return
    }
    val durationMs = primaryPlayer.duration
    if (durationMs == C.TIME_UNSET || durationMs <= 0L) return

    val outgoingCues = cuePoints[LoggeRythmPlayerRuntime.extrasFor(currentItem.mediaId)]
    val incomingCues = cuePoints[LoggeRythmPlayerRuntime.extrasFor(nextItem.mediaId)]
    val plan = LoggeRythmCrossfadePlanner.plan(
      config = config,
      outgoingDurationMs = durationMs,
      outgoingCuePoints = outgoingCues,
      incomingDurationMs = nextItem.mediaMetadata.durationMs,
      incomingCuePoints = incomingCues,
      repeatMode = primaryPlayer.repeatMode,
      hasNextItem = true,
      isSleepFading = isSleepFading(),
      playbackSpeed = primaryPlayer.playbackParameters.speed,
    ) ?: return

    val positionMs = primaryPlayer.currentPosition.coerceAtLeast(0L)
    if (positionMs < plan.prepareAtMs) return
    val params = primaryPlayer.playbackParameters
    if (params != PlaybackParameters.DEFAULT || primaryPlayer.skipSilenceEnabled) {
      // the deck -> primary handoff is only bit-exact at speed 1 without silence skipping
      declineTransition(
        pair,
        LoggeRythmSmartHandoff.Failure(
          "smart-speed-unsupported",
          "Smart crossfade needs speed 1, pitch 1 and no silence skipping ($params, skipSilence ${primaryPlayer.skipSilenceEnabled})",
          mapOf(
            "speed_milli" to (params.speed * 1000).roundToLong(),
            "pitch_milli" to (params.pitch * 1000).roundToLong(),
            "skip_silence" to primaryPlayer.skipSilenceEnabled,
          ),
        ),
      )
      return
    }
    if (preparedTargetIndex != nextIndex || preparedTargetMediaId != nextItem.mediaId) {
      prepareSecondary(nextIndex, nextItem, plan.incomingStartPositionMs)
      preparedAtPositionMs = positionMs
      pendingFade.requested(
        LoggeRythmPendingFade.Request(
          sourceMediaId = currentItem.mediaId,
          targetMediaId = nextItem.mediaId,
          positionMs = positionMs,
          outgoingDurationMs = durationMs,
          startAtMs = plan.startAtMs,
          fadeMs = plan.fadeDurationMs,
          realtimeMs = SystemClock.elapsedRealtime(),
        ),
      )
    }
    if (positionMs >= plan.startAtMs - ARM_LEAD_MS) {
      arm(primaryPlayer.currentMediaItemIndex, currentItem, nextIndex, nextItem, plan, durationMs, positionMs)
    }
  }

  private fun prepareSecondary(nextIndex: Int, nextItem: MediaItem, startPositionMs: Long) {
    val deck = ensureSecondaryPlayer()
    deck.stop()
    deck.clearMediaItems()
    deck.playbackParameters = PlaybackParameters.DEFAULT
    deck.setMediaItem(nextItem, startPositionMs)
    deck.prepare()
    preparedTargetIndex = nextIndex
    preparedTargetMediaId = nextItem.mediaId
  }

  /** Schedules B's exact entry and the fade in the mixer, then starts the (held) deck. */
  private fun arm(
    sourceIndex: Int,
    currentItem: MediaItem,
    nextIndex: Int,
    nextItem: MediaItem,
    plan: LoggeRythmCrossfadePlan,
    durationMs: Long,
    positionMs: Long,
  ) {
    val pair = currentItem.mediaId to nextItem.mediaId
    val deck = ensureSecondaryPlayer()
    if (deck.playbackState != Player.STATE_READY) {
      val deadlineMs = LoggeRythmCrossfadePlanner.deckReadyDeadlineMs(plan.startAtMs, preparedAtPositionMs)
      if (positionMs >= deadlineMs) {
        declineTransition(
          pair,
          LoggeRythmSmartHandoff.Failure(
            "smart-deck-not-ready",
            "the deck was not ready at A's position $positionMs ms (planned start ${plan.startAtMs} ms, " +
              "requested at $preparedAtPositionMs ms, deadline $deadlineMs ms)",
            mapOf(
              "deck_state" to deck.playbackState,
              "late_ms" to positionMs - plan.startAtMs,
              "since_request_ms" to positionMs - preparedAtPositionMs,
            ),
          ),
        )
      }
      return
    }
    val deckDurationMs = deck.duration
    if (deckDurationMs != C.TIME_UNSET &&
      deckDurationMs - deck.currentPosition < plan.fadeDurationMs + LoggeRythmCrossfadePlanner.INCOMING_TAIL_MS
    ) {
      // B's metadata had no (or a wrong) duration: B would end during the fade or the handoff
      declineTransition(
        pair,
        LoggeRythmSmartHandoff.Failure(
          "smart-incoming-too-short",
          "B has ${deckDurationMs - deck.currentPosition} ms left, the fade needs ${plan.fadeDurationMs} ms plus the handoff",
          mapOf(
            "incoming_remaining_ms" to deckDurationMs - deck.currentPosition,
            "fade_ms" to plan.fadeDurationMs,
            "metadata_duration_ms" to nextItem.mediaMetadata.durationMs,
          ),
        ),
      )
      return
    }
    if (primaryPlayer.audioSessionId != audioSessionId) {
      declineTransition(
        pair,
        LoggeRythmSmartHandoff.Failure(
          "smart-session-changed",
          "the primary plays on session ${primaryPlayer.audioSessionId}, the mixer on $audioSessionId",
          mapOf("player_session" to primaryPlayer.audioSessionId, "mixer_session" to audioSessionId),
        ),
      )
      return
    }
    val audio = checkNotNull(deckAudio) { "Smart deck exists without its mixer channel" }
    val handoff = LoggeRythmSmartHandoff(mixerCore, primaryLane, audio.lane())
    val gen = ++generation
    val entry = try {
      handoff.scheduleEntry(
        startAtMediaUs = plan.startAtMs * 1_000L,
        outgoingEndMediaUs = durationMs * 1_000L,
        fadeMs = plan.fadeDurationMs,
        onEntryFrame = { post(gen) { transition?.let { guarded(it) { onEntryReached(it) } } } },
        onFadeEnd = { post(gen) { transition?.let { guarded(it) { beginHandoff(it, outgoingEnded = false) } } } },
      )
    } catch (failed: LoggeRythmMixerFailedException) {
      handoff.abort(LoggeRythmSmartHandoff.AbortKind.JUMP)
      handoff.close()
      declineTransition(pair, LoggeRythmSmartHandoff.Failure("smart-mixer-failed", failed.message ?: "mixer failed", emptyMap()))
      return
    }
    if (entry is LoggeRythmSmartHandoff.Entry.Declined) {
      declineTransition(pair, entry.failure)
      return
    }
    entry as LoggeRythmSmartHandoff.Entry.Scheduled
    val incomingBase = loudnessScaleForMediaId(nextItem.mediaId).coerceIn(0f, 1f)
    duckMirror.reset(primaryPlayer.volume, primaryAudio.channelProvider.channel.baseGainTarget())
    // the deck's base gain is B's loudness scale (ducked like the primary); the fade is the mixer's
    deck.volume = (incomingBase * duckMirror.factor).coerceIn(0f, 1f)
    deck.play()
    transition = Transition(gen, sourceIndex, currentItem.mediaId, nextIndex, nextItem.mediaId, incomingBase, handoff)
    pendingFade.settled()
    Log.i(
      TAG,
      "Smart crossfade ${currentItem.mediaId} -> ${nextItem.mediaId}: fade over mixer frames " +
        "${entry.startFrame}..${entry.endFrame} at ${entry.sampleRate} Hz",
    )
  }

  /** A -> B is still the transition the primary is in (index, media id, next item, repeat mode). */
  private fun pairIntact(t: Transition): Boolean {
    val current = primaryPlayer.currentMediaItemIndex
    val currentId = primaryPlayer.currentMediaItem?.mediaId
    val targetHolds = t.targetIndex in 0 until primaryPlayer.mediaItemCount &&
      primaryPlayer.getMediaItemAt(t.targetIndex).mediaId == t.targetMediaId
    return when (t.stage) {
      Stage.FADING ->
        current == t.sourceIndex && currentId == t.sourceMediaId && targetHolds &&
          primaryPlayer.nextMediaItemIndex == t.targetIndex && primaryPlayer.repeatMode != Player.REPEAT_MODE_ONE
      Stage.HANDOFF, Stage.FINISHING -> current == t.targetIndex && currentId == t.targetMediaId
    }
  }

  // ---- mixer-driven fade and handoff ----------------------------------------------------------

  private fun onEntryReached(t: Transition) {
    if (t.stage == Stage.FINISHING) return
    t.handoff.checkEntry()?.let { failTransition(t, it) }
  }

  /** Fade end (or A ended first): the primary is inaudible now; seek it into B behind the deck. */
  private fun beginHandoff(t: Transition, outgoingEnded: Boolean) {
    if (t.stage != Stage.FADING) return
    val deck = checkNotNull(secondaryPlayer) { "Smart handoff without a deck" }
    if (primaryPlayer.audioSessionId != audioSessionId) {
      failTransition(
        t,
        t.handoff.failExternally(
          "smart-session-changed",
          "the primary moved to session ${primaryPlayer.audioSessionId}, the mixer is on $audioSessionId",
          "player_session" to primaryPlayer.audioSessionId,
          "mixer_session" to audioSessionId,
        ),
      )
      return
    }
    if (outgoingEnded) t.handoff.mutePrimaryNow()
    if (!outgoingEnded && !pairIntact(t)) {
      // onEvents ends user changes first; reaching this means a change it did not see
      failTransition(t, t.handoff.failExternally("smart-target-moved", "A -> B is no longer the next transition at the fade end"))
      return
    }
    if (
      t.targetIndex !in 0 until primaryPlayer.mediaItemCount ||
      primaryPlayer.getMediaItemAt(t.targetIndex).mediaId != t.targetMediaId
    ) {
      failTransition(t, t.handoff.failExternally("smart-target-moved", "B is no longer at queue index ${t.targetIndex}"))
      return
    }
    val seekMs = (deck.currentPosition - SEEK_BEHIND_DECK_MS).coerceAtLeast(0L)
    t.handoff.beginHandoff()
    t.stage = Stage.HANDOFF
    t.deadline = Runnable { onDeadline(t) }.also { mainHandler.postDelayed(it, HANDOFF_TIMEOUT_MS) }
    selfSeeks.expect(t.targetIndex, seekMs)
    primaryPlayer.seekTo(t.targetIndex, seekMs)
    scheduleStep(t) { onStep(t) }
  }

  /**
   * Runs [block] on the main thread once about [STEP_MS] more audio was mixed. The frame is read
   * and scheduled in separate lock sections, so a frame the mixer already passed fires at once.
   */
  private fun scheduleStep(t: Transition, block: () -> Unit) {
    guarded(t) {
      val frame = mixerCore.nextMixerFrame() + t.handoff.sampleRate.toLong() * STEP_MS / 1000L
      mixerCore.scheduleCallbackAtOrAfter(frame) { post(t.generation) { guarded(t) { block() } } }
    }
  }

  /**
   * Every step of a transition goes through here: a failed mixer (internal invariant) ends it with
   * `smart-mixer-failed`, any other runtime error with `smart-step-error` (logged with its stack).
   * Both are recorded, and the sound moves to the primary: playback always continues.
   */
  private inline fun guarded(t: Transition, block: () -> Unit) {
    try {
      block()
    } catch (failed: LoggeRythmMixerFailedException) {
      onStepError(t, "smart-mixer-failed", failed)
    } catch (error: RuntimeException) {
      onStepError(t, "smart-step-error", error)
    }
  }

  private fun onStepError(t: Transition, code: String, error: RuntimeException) {
    val mixerFailed = code == "smart-mixer-failed"
    Log.e(TAG, "Smart crossfade ${t.sourceMediaId} -> ${t.targetMediaId} [$code] in ${t.stage}: ${error.message}", error)
    if (transition !== t) {
      if (mixerFailed) return // the transition had ended and was recorded; the mixer reports its own death
      // an error after the transition ended is a bug in this controller: never hide it
      throw IllegalStateException("Smart transition hit $code after it ended", error)
    }
    if (t.stage == Stage.FINISHING) {
      endWithForcedCut(t, if (mixerFailed) "mixer-failed" else "step-error")
      return
    }
    failTransition(
      t,
      t.handoff.failExternally(
        code,
        error.message ?: error.javaClass.name,
        "error" to error.javaClass.simpleName.take(80).takeUnless { mixerFailed },
      ),
    )
  }

  private fun onStep(t: Transition) {
    if (t.stage != Stage.HANDOFF) return
    guarded(t) { handleStep(t, t.handoff.step()) }
  }

  private fun handleStep(t: Transition, step: LoggeRythmSmartHandoff.Step) {
    if (t.stage != Stage.HANDOFF) return
    when (step) {
      LoggeRythmSmartHandoff.Step.Wait -> scheduleStep(t) { onStep(t) }
      is LoggeRythmSmartHandoff.Step.Measure -> {
        val snapshot = step.snapshot
        alignExecutor.execute {
          val result = try {
            LoggeRythmSmartHandoff.measure(snapshot)
          } catch (error: Exception) {
            Log.e(TAG, "Smart alignment measurement failed", error)
            post(t.generation) {
              failTransition(
                t,
                t.handoff.failExternally(
                  "smart-align-error",
                  error.message ?: error.javaClass.name,
                  "error" to error.javaClass.simpleName.take(80),
                ),
              )
            }
            return@execute
          }
          post(t.generation) {
            if (t.stage == Stage.HANDOFF) guarded(t) { handleStep(t, t.handoff.onMeasured(snapshot, result)) }
          }
        }
      }
      is LoggeRythmSmartHandoff.Step.Splicing ->
        guarded(t) { mixerCore.scheduleCallbackAtOrAfter(step.endFrame) { post(t.generation) { guarded(t) { onStep(t) } } } }
      is LoggeRythmSmartHandoff.Step.Done -> finishTransition(t, step.detail)
      is LoggeRythmSmartHandoff.Step.Failed -> failTransition(t, step.failure)
    }
  }

  private fun onDeadline(t: Transition) {
    if (transition !== t) return
    when (t.stage) {
      Stage.HANDOFF -> failTransition(t, t.handoff.mixerFailure() ?: t.handoff.timeoutFailure())
      Stage.FINISHING -> endWithForcedCut(t, "cut-timeout")
      Stage.FADING -> Unit
    }
  }

  private fun finishTransition(t: Transition, detail: Map<String, Any?>) {
    endTransition(t)
    Log.i(TAG, "Smart handoff ${t.sourceMediaId} -> ${t.targetMediaId} spliced sample-continuous: $detail")
  }

  /**
   * A failure is recorded once and never left silent. Before the self-seek the fade is undone (A
   * continues, B comes through the regular transition); after it the sound moves to the primary at
   * B (aligned on the media mapping when possible, else the old-style cut) and the deck stops.
   */
  private fun failTransition(t: Transition, failure: LoggeRythmSmartHandoff.Failure) {
    if (transition !== t || t.stage == Stage.FINISHING) return
    record(t.sourceMediaId, t.targetMediaId, failure, t.stage.name.lowercase())
    failedTransition = t.sourceMediaId to t.targetMediaId
    if (t.stage == Stage.FADING) {
      t.handoff.abort(LoggeRythmSmartHandoff.AbortKind.JUMP)
      endTransition(t)
      return
    }
    cutToPrimary(t)
  }

  /** After the self-seek: move the sound from the deck to the primary (FINISHING), bounded in time. */
  private fun cutToPrimary(t: Transition) {
    t.deadline?.let(mainHandler::removeCallbacks)
    t.stage = Stage.FINISHING
    t.deadline = Runnable { onDeadline(t) }.also { mainHandler.postDelayed(it, CUT_TIMEOUT_MS) }
    guarded(t) { handleCut(t, t.handoff.fallbackCut { post(t.generation) { guarded(t) { onCutEnd(t) } } }) }
  }

  private fun handleCut(t: Transition, cut: LoggeRythmSmartHandoff.Cut) {
    when (cut) {
      is LoggeRythmSmartHandoff.Cut.Scheduled -> Unit // onCutEnd fires at its end frame
      LoggeRythmSmartHandoff.Cut.Waiting -> scheduleStep(t) { pollCut(t) }
      is LoggeRythmSmartHandoff.Cut.Unmuted -> {
        recordUnalignedCut(t, cut.why)
        endTransition(t)
      }
    }
  }

  private fun pollCut(t: Transition) {
    if (transition !== t || t.stage != Stage.FINISHING) return
    handleCut(t, t.handoff.cutStep { post(t.generation) { guarded(t) { onCutEnd(t) } } })
  }

  private fun endWithForcedCut(t: Transition, why: String) {
    t.handoff.forceCut(why)
    recordUnalignedCut(t, why)
    endTransition(t)
  }

  /** B jumps here (the primary sits ~200 ms+ behind the deck): an audible failure of its own. */
  private fun recordUnalignedCut(t: Transition, why: String) {
    record(
      t.sourceMediaId,
      t.targetMediaId,
      LoggeRythmSmartHandoff.Failure(
        "smart-cut-unaligned",
        "the primary was unmuted without aligning it to the deck ($why)",
        t.handoff.summary() + ("why" to why),
      ),
      "finishing",
    )
  }

  private fun onCutEnd(t: Transition) {
    if (transition !== t) return
    t.handoff.finishCut()?.let { failureCode ->
      record(
        t.sourceMediaId,
        t.targetMediaId,
        LoggeRythmSmartHandoff.Failure(
          "smart-fallback-ramp-failed",
          "the fallback ramp to the primary failed ($failureCode); primary unmuted directly",
          mapOf("mixer_failure" to failureCode),
        ),
        "finishing",
      )
    }
    endTransition(t)
  }

  private fun endTransition(t: Transition) {
    t.deadline?.let(mainHandler::removeCallbacks)
    t.deadline = null
    t.handoff.close()
    if (transition === t) transition = null
    selfSeeks.clear()
    stopDeck()
  }

  /**
   * Ends a running transition for [reason]. User actions just end it; [isFailure] reasons (A
   * rebuffered, the primary stopped or lost focus, a discontinuity nobody asked for) are recorded
   * first. A sleep fade after the self-seek finishes with the cut instead of jumping B back.
   */
  private fun abortTransition(
    reason: String,
    kind: LoggeRythmSmartHandoff.AbortKind = LoggeRythmSmartHandoff.AbortKind.JUMP,
    isFailure: Boolean = false,
  ) {
    val t = transition
    if (t == null) {
      releasePreparedDeck()
      return
    }
    val stage = t.stage.name.lowercase()
    if (isFailure) {
      record(
        t.sourceMediaId,
        t.targetMediaId,
        t.handoff.mixerFailure("abort_reason" to reason)
          ?: LoggeRythmSmartHandoff.Failure("smart-aborted-$reason", "the transition ended because of $reason", t.handoff.summary()),
        stage,
      )
      failedTransition = t.sourceMediaId to t.targetMediaId
    }
    if (t.stage == Stage.HANDOFF && reason == "sleep-fade") {
      Log.i(TAG, "Smart crossfade ${t.sourceMediaId} -> ${t.targetMediaId}: $reason during the handoff, cutting to the primary")
      cutToPrimary(t)
      return
    }
    val aligned = t.handoff.abort(kind)
    endTransition(t)
    if (!aligned) {
      record(
        t.sourceMediaId,
        t.targetMediaId,
        LoggeRythmSmartHandoff.Failure(
          "smart-pause-unaligned",
          "paused during the handoff before the primary could be aligned; it resumes behind the deck",
          t.handoff.summary() + ("reason" to reason),
        ),
        stage,
      )
    }
    Log.i(TAG, "Smart crossfade ${t.sourceMediaId} -> ${t.targetMediaId} ended in $stage ($reason)")
  }

  private fun mirrorDucking(t: Transition) {
    val deck = secondaryPlayer ?: return
    val factor = duckMirror.observe(primaryPlayer.volume, primaryAudio.channelProvider.channel.baseGainTarget()) ?: return
    deck.volume = (t.incomingBase * factor).coerceIn(0f, 1f)
  }

  private fun declineTransition(pair: Pair<String, String>, failure: LoggeRythmSmartHandoff.Failure) {
    record(pair.first, pair.second, failure, "plan")
    failedTransition = pair
    pendingFade.settled()
    releasePreparedDeck()
  }

  private fun interruptPendingFade() = pendingFade.interrupted(primaryPlayer.currentPosition)

  /** A ended on its own while the deck was requested and no fade armed: the crossfade is lost. */
  private fun recordIfEndedBeforeFade(fromMediaId: String?, toMediaId: String?) {
    if (isSleepFading()) {
      interruptPendingFade()
      return
    }
    val missed = pendingFade.onAutoTransition(
      fromMediaId,
      toMediaId,
      deckState = secondaryPlayer?.playbackState,
      realtimeMs = SystemClock.elapsedRealtime(),
    ) ?: return
    record(missed.request.sourceMediaId, missed.request.targetMediaId, missed.failure, "plan")
  }

  /** The deck failed (e.g. its rate differs from the running mix, which is never resampled). */
  private fun onDeckError(error: PlaybackException) {
    val mixerFailure = deckAudio?.channelProvider?.lastFailure
    val code = if (mixerFailure?.code == "mixer-rate-mismatch") "smart-rate-mismatch" else "smart-deck-error"
    val extra = mapOf<String, Any?>(
      "error_code" to error.errorCode,
      "error_name" to error.errorCodeName,
      "mixer_failure" to mixerFailure?.code,
    ) + (mixerFailure?.detail ?: emptyMap())
    Log.e(TAG, "Smart crossfade deck failed ($code)", error)
    val t = transition
    if (t != null) {
      if (t.stage == Stage.FINISHING) {
        // the cut is under way; it no longer needs the deck
        endWithForcedCut(t, "deck-error")
        return
      }
      val details = extra.toList().toTypedArray()
      failTransition(
        t,
        t.handoff.mixerFailure(*details)
          ?: t.handoff.failExternally(code, error.message ?: error.errorCodeName, *details),
      )
      return
    }
    val source = primaryPlayer.currentMediaItem?.mediaId
    val target = preparedTargetMediaId
    val failure = LoggeRythmSmartHandoff.Failure(code, error.message ?: error.errorCodeName, extra)
    if (source != null && target != null) {
      declineTransition(source to target, failure)
    } else {
      record(source, target, failure, "prepare")
      pendingFade.settled()
      releasePreparedDeck()
    }
  }

  private fun record(sourceMediaId: String?, targetMediaId: String?, failure: LoggeRythmSmartHandoff.Failure, stage: String) {
    Log.e(TAG, "Smart crossfade $sourceMediaId -> $targetMediaId failed in $stage [${failure.code}]: ${failure.message}")
    diagnostics.record(
      LoggeRythmDiagnosticsKind.SMART,
      failure.code,
      failure.detail + ("stage" to stage),
      fromTrackId = sourceMediaId?.let(trackIdForMediaId),
      toTrackId = targetMediaId?.let(trackIdForMediaId),
      mixerStats = mixerStats(),
    )
  }

  // ---- deck -----------------------------------------------------------------------------------

  /** Stops the deck; the mixer declicks it if it is still audible next to the primary. */
  private fun stopDeck() {
    secondaryPlayer?.let { deck ->
      deck.pause()
      deck.stop()
      deck.clearMediaItems()
    }
    preparedTargetIndex = C.INDEX_UNSET
    preparedTargetMediaId = null
  }

  private fun releasePreparedDeck() {
    if (preparedTargetIndex == C.INDEX_UNSET && preparedTargetMediaId == null) return
    stopDeck()
  }

  private fun ensureSecondaryPlayer(): ExoPlayer {
    secondaryPlayer?.let { return it }
    val mediaSourceFactory = DefaultMediaSourceFactory(deckDataSourceFactory())
      .setLoadErrorHandlingPolicy(LoggeRythmStreamLoadPolicy)
    val audio = newDeckAudio()
    return ExoPlayer.Builder(context.applicationContext, audio.renderersFactory)
      .setMediaSourceFactory(mediaSourceFactory)
      // Never request audio focus on the incoming deck so the primary player keeps focus.
      .setAudioAttributes(audioAttributes, false)
      .setWakeMode(C.WAKE_MODE_NETWORK)
      .build()
      .also { deck ->
        deck.setAudioSessionId(audioSessionId)
        deck.addListener(deckListener)
        deckAudio = audio
        secondaryPlayer = deck
      }
  }

  private fun releaseSecondaryPlayer() {
    secondaryPlayer?.let { deck ->
      deck.removeListener(deckListener)
      deck.stop()
      deck.release()
    }
    secondaryPlayer = null
    deckAudio = null
    preparedTargetIndex = C.INDEX_UNSET
    preparedTargetMediaId = null
  }

  private fun post(gen: Int, block: () -> Unit) {
    mainHandler.post { if (!released && transition?.generation == gen) block() }
  }

  private fun scheduleMonitorIfNeeded() {
    if (released || !config.enabled) {
      stopMonitor()
      return
    }
    val shouldRun = transition != null || (
      primaryPlayer.isPlaying &&
        primaryPlayer.nextMediaItemIndex != C.INDEX_UNSET &&
        primaryPlayer.repeatMode != Player.REPEAT_MODE_ONE
      )
    if (!shouldRun) {
      stopMonitor()
      return
    }
    if (!monitorScheduled) {
      monitorScheduled = true
      mainHandler.postDelayed(monitorRunnable, MONITOR_INTERVAL_MS)
    }
  }

  private fun stopMonitor() {
    if (!monitorScheduled) return
    mainHandler.removeCallbacks(monitorRunnable)
    monitorScheduled = false
  }

  companion object {
    private const val TAG = "LoggeRythmCrossfade"
    /** Planning, duck mirroring and abort checks only; the fade and splice run on mixer frames. */
    private const val MONITOR_INTERVAL_MS = 100L
    /** Arm this long before the planned start: the held deck needs to buffer its first frames. */
    private const val ARM_LEAD_MS = 400L
    /** The primary's seek into B lands this far behind the deck, so it is always dropped forward. */
    private const val SEEK_BEHIND_DECK_MS = 200L
    private const val HANDOFF_TIMEOUT_MS = 4_000L
    /** The fallback cut may wait this long for the primary while the deck keeps B audible. */
    private const val CUT_TIMEOUT_MS = 1_500L
    /** Alignment steps run every this many ms of mixed audio. */
    private const val STEP_MS = 10L
  }
}
