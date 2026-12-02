package top.logge.loggerythm.player

import androidx.media3.common.Player

/**
 * Which primary-player events end a running DJ transition, and how. Pure, so the table is
 * JVM-tested. There is deliberately no `isPlaying` input: a rebuffer of the primary never aborts a
 * DJ run. Before the join-in the muted deck is parked with holds while A does not feed; after it
 * the deck carries the sound and the primary is muted (it buffers B by design after its seek).
 */
internal object LoggeRythmDjEventPolicy {
  data class Batch(
    /** The queue, repeat or shuffle mode changed so that A -> B is no longer the transition. */
    val queueMoved: Boolean,
    val mediaItemTransition: Boolean,
    val discontinuity: Boolean,
    /** Every discontinuity of the batch was the run's own (self-seek, or A ending under the clip). */
    val discontinuitiesExpected: Boolean,
    /** A discontinuity nobody asked for (an auto transition that is not A -> B, an internal one). */
    val unexpectedDiscontinuityIsFailure: Boolean,
    /** Speed, pitch or silence skipping changed: the primary's media mapping is no longer exact. */
    val playbackParametersChanged: Boolean,
    /** The primary moved to another audio session than the mixer's. */
    val audioSessionChanged: Boolean,
    val playWhenReady: Boolean,
    val playbackState: Int,
    val suppressed: Boolean,
  )

  /** [isFailure]: nobody asked for it; recorded as `dj-aborted-<reason>` (user actions are only logged). */
  data class Abort(val reason: String, val kind: LoggeRythmDjHandoff.AbortKind, val isFailure: Boolean)

  fun abortFor(batch: Batch): Abort? = when {
    batch.queueMoved -> Abort("queue-changed", JUMP, isFailure = false)
    batch.discontinuity && !batch.discontinuitiesExpected ->
      if (batch.unexpectedDiscontinuityIsFailure) {
        Abort("unexpected-discontinuity", JUMP, isFailure = true)
      } else {
        Abort("position-discontinuity", JUMP, isFailure = false)
      }
    batch.mediaItemTransition && !(batch.discontinuity && batch.discontinuitiesExpected) ->
      Abort("media-item-changed", JUMP, isFailure = false)
    batch.audioSessionChanged -> Abort("session-changed", JUMP, isFailure = true)
    !batch.playWhenReady -> Abort("paused", PAUSE, isFailure = false)
    batch.playbackState == Player.STATE_IDLE || batch.playbackState == Player.STATE_ENDED ->
      Abort("playback-stopped", JUMP, isFailure = true)
    batch.suppressed -> Abort("playback-suppressed", PAUSE, isFailure = true)
    batch.playbackParametersChanged -> Abort("playback-parameters-changed", JUMP, isFailure = false)
    else -> null
  }

  /** User seeks, skips and removals are user actions; anything else nobody asked for is a failure. */
  fun isFailureDiscontinuity(reason: Int): Boolean =
    reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION || reason == Player.DISCONTINUITY_REASON_INTERNAL

  private val JUMP = LoggeRythmDjHandoff.AbortKind.JUMP
  private val PAUSE = LoggeRythmDjHandoff.AbortKind.PAUSE
}
