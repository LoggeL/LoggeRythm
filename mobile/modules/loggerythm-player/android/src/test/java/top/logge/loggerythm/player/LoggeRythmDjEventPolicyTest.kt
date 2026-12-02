package top.logge.loggerythm.player

import androidx.media3.common.Player
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmDjEventPolicyTest {
  private val jump = LoggeRythmDjHandoff.AbortKind.JUMP
  private val pause = LoggeRythmDjHandoff.AbortKind.PAUSE

  /** Playing, READY, nothing happened. */
  private fun batch(
    queueMoved: Boolean = false,
    mediaItemTransition: Boolean = false,
    discontinuity: Boolean = false,
    discontinuitiesExpected: Boolean = true,
    unexpectedDiscontinuityIsFailure: Boolean = false,
    playbackParametersChanged: Boolean = false,
    audioSessionChanged: Boolean = false,
    playWhenReady: Boolean = true,
    playbackState: Int = Player.STATE_READY,
    suppressed: Boolean = false,
  ) = LoggeRythmDjEventPolicy.Batch(
    queueMoved = queueMoved,
    mediaItemTransition = mediaItemTransition,
    discontinuity = discontinuity,
    discontinuitiesExpected = discontinuitiesExpected,
    unexpectedDiscontinuityIsFailure = unexpectedDiscontinuityIsFailure,
    playbackParametersChanged = playbackParametersChanged,
    audioSessionChanged = audioSessionChanged,
    playWhenReady = playWhenReady,
    playbackState = playbackState,
    suppressed = suppressed,
  )

  private fun abort(reason: String, kind: LoggeRythmDjHandoff.AbortKind, isFailure: Boolean) =
    LoggeRythmDjEventPolicy.Abort(reason, kind, isFailure)

  @Test
  fun aRebufferNeverAbortsARun() {
    assertNull(LoggeRythmDjEventPolicy.abortFor(batch()))
    // buffering (A rebuffers, or the primary loads B after its self-seek) while still wanting to play
    assertNull(LoggeRythmDjEventPolicy.abortFor(batch(playbackState = Player.STATE_BUFFERING)))
  }

  @Test
  fun ownDiscontinuitiesAndTheirItemTransitionDoNotAbort() {
    // the self-seek into B (SEEK + media item transition), or A ending under the clip (AUTO)
    assertNull(LoggeRythmDjEventPolicy.abortFor(batch(discontinuity = true, mediaItemTransition = true)))
    assertNull(LoggeRythmDjEventPolicy.abortFor(batch(discontinuity = true)))
  }

  @Test
  fun userActionsEndTheRunWithoutAFailure() {
    assertEquals(abort("queue-changed", jump, false), LoggeRythmDjEventPolicy.abortFor(batch(queueMoved = true)))
    assertEquals(
      abort("position-discontinuity", jump, false),
      LoggeRythmDjEventPolicy.abortFor(batch(discontinuity = true, discontinuitiesExpected = false)),
    )
    assertEquals(
      abort("media-item-changed", jump, false),
      LoggeRythmDjEventPolicy.abortFor(batch(mediaItemTransition = true)),
    )
    // an item change next to a discontinuity that was not ours is that discontinuity's abort
    assertEquals(
      abort("position-discontinuity", jump, false),
      LoggeRythmDjEventPolicy.abortFor(batch(mediaItemTransition = true, discontinuity = true, discontinuitiesExpected = false)),
    )
    assertEquals(abort("paused", pause, false), LoggeRythmDjEventPolicy.abortFor(batch(playWhenReady = false)))
    assertEquals(
      abort("playback-parameters-changed", jump, false),
      LoggeRythmDjEventPolicy.abortFor(batch(playbackParametersChanged = true)),
    )
  }

  @Test
  fun eventsNobodyAskedForAreFailures() {
    assertEquals(
      abort("unexpected-discontinuity", jump, true),
      LoggeRythmDjEventPolicy.abortFor(
        batch(discontinuity = true, discontinuitiesExpected = false, unexpectedDiscontinuityIsFailure = true),
      ),
    )
    assertEquals(abort("playback-stopped", jump, true), LoggeRythmDjEventPolicy.abortFor(batch(playbackState = Player.STATE_IDLE)))
    assertEquals(abort("playback-stopped", jump, true), LoggeRythmDjEventPolicy.abortFor(batch(playbackState = Player.STATE_ENDED)))
    assertEquals(abort("playback-suppressed", pause, true), LoggeRythmDjEventPolicy.abortFor(batch(suppressed = true)))
    assertEquals(abort("session-changed", jump, true), LoggeRythmDjEventPolicy.abortFor(batch(audioSessionChanged = true)))
  }

  @Test
  fun precedenceFollowsTheTable() {
    // a queue change wins over everything that came with it
    assertEquals(
      "queue-changed",
      LoggeRythmDjEventPolicy.abortFor(
        batch(queueMoved = true, discontinuity = true, discontinuitiesExpected = false, playWhenReady = false),
      )?.reason,
    )
    // a session change is recorded even when the listener paused in the same batch
    assertEquals(
      abort("session-changed", jump, true),
      LoggeRythmDjEventPolicy.abortFor(batch(audioSessionChanged = true, playWhenReady = false)),
    )
    // a pause keeps the listener's place even when the player stopped in the same batch
    assertEquals(
      abort("paused", pause, false),
      LoggeRythmDjEventPolicy.abortFor(batch(playWhenReady = false, playbackState = Player.STATE_IDLE, suppressed = true)),
    )
    assertEquals(
      "playback-stopped",
      LoggeRythmDjEventPolicy.abortFor(batch(playbackState = Player.STATE_ENDED, suppressed = true, playbackParametersChanged = true))?.reason,
    )
    assertEquals(
      "playback-suppressed",
      LoggeRythmDjEventPolicy.abortFor(batch(suppressed = true, playbackParametersChanged = true))?.reason,
    )
  }

  @Test
  fun onlyAutoAndInternalDiscontinuitiesAreFailures() {
    assertTrue(LoggeRythmDjEventPolicy.isFailureDiscontinuity(Player.DISCONTINUITY_REASON_AUTO_TRANSITION))
    assertTrue(LoggeRythmDjEventPolicy.isFailureDiscontinuity(Player.DISCONTINUITY_REASON_INTERNAL))
    assertFalse(LoggeRythmDjEventPolicy.isFailureDiscontinuity(Player.DISCONTINUITY_REASON_SEEK))
    assertFalse(LoggeRythmDjEventPolicy.isFailureDiscontinuity(Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT))
    assertFalse(LoggeRythmDjEventPolicy.isFailureDiscontinuity(Player.DISCONTINUITY_REASON_SKIP))
    assertFalse(LoggeRythmDjEventPolicy.isFailureDiscontinuity(Player.DISCONTINUITY_REASON_REMOVE))
  }
}
