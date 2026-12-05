package top.logge.loggerythm.player

import androidx.media3.common.Player
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmSessionClosePolicyTest {
  @Test
  fun ongoingPlaybackSurvivesTheAppUiGoingAway() {
    assertTrue(keeps(playWhenReady = true, Player.STATE_READY))
    assertTrue(keeps(playWhenReady = true, Player.STATE_BUFFERING))
  }

  @Test
  fun pausedFinishedOrStoppedSessionsAreClosedWithTheAppUi() {
    assertFalse(keeps(playWhenReady = false, Player.STATE_READY))
    assertFalse(keeps(playWhenReady = false, Player.STATE_BUFFERING))
    assertFalse(keeps(playWhenReady = true, Player.STATE_ENDED))
    assertFalse(keeps(playWhenReady = true, Player.STATE_IDLE))
    assertFalse(keeps(playWhenReady = false, Player.STATE_IDLE))
  }

  @Test
  fun explicitPlayPreparesAnIdlePlayerWithAQueue() {
    assertTrue(LoggeRythmSessionClosePolicy.requiresPrepareBeforePlay(Player.STATE_IDLE, 3))
    assertFalse(LoggeRythmSessionClosePolicy.requiresPrepareBeforePlay(Player.STATE_IDLE, 0))
    assertFalse(LoggeRythmSessionClosePolicy.requiresPrepareBeforePlay(Player.STATE_READY, 3))
    assertFalse(LoggeRythmSessionClosePolicy.requiresPrepareBeforePlay(Player.STATE_ENDED, 3))
  }

  private fun keeps(playWhenReady: Boolean, playbackState: Int): Boolean =
    LoggeRythmSessionClosePolicy.keepsSessionWithoutUi(playWhenReady, playbackState)
}
