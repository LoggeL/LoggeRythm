package top.logge.loggerythm.player

import androidx.media3.common.Player
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmProgressTickerPolicyTest {
  @Test
  fun runsOnlyForObservedPlayingOrPlayWhenReadyBufferingState() {
    assertTrue(policy(isPlaying = true))
    assertTrue(policy(isBuffering = true, playWhenReady = true))
    assertFalse(policy())
    assertFalse(policy(isBuffering = true, playWhenReady = false))
    assertFalse(policy(isPlaying = true, listenerCount = 0))
    assertFalse(policy(isPlaying = true, invalidated = true))
  }

  @Test
  fun intervalIsApproximatelyOneSecond() {
    assertTrue(LoggeRythmProgressTickerPolicy.INTERVAL_MS in 900L..1_100L)
  }

  @Test
  fun loadingAndPlayStateBatchesOnlyNeedTheSmallProgressPayload() {
    assertFalse(full(Player.EVENT_IS_LOADING_CHANGED))
    assertFalse(full(Player.EVENT_IS_PLAYING_CHANGED, Player.EVENT_PLAYBACK_STATE_CHANGED))
    assertFalse(full(Player.EVENT_PLAYBACK_SUPPRESSION_REASON_CHANGED))
  }

  @Test
  fun aSleepFadeDoesNotSerializeTheQueueWithEveryVolumeStep() {
    assertFalse(full(Player.EVENT_VOLUME_CHANGED))
    assertFalse(full(Player.EVENT_VOLUME_CHANGED, Player.EVENT_IS_LOADING_CHANGED))
    // the end of the fade pauses, and that needs the snapshot
    assertTrue(full(Player.EVENT_VOLUME_CHANGED, Player.EVENT_PLAY_WHEN_READY_CHANGED))
    assertTrue(full(Player.EVENT_DEVICE_VOLUME_CHANGED))
  }

  @Test
  fun queueMetadataModeAndErrorChangesAlwaysNeedTheFullSnapshot() {
    for (event in listOf(
      Player.EVENT_TIMELINE_CHANGED,
      Player.EVENT_MEDIA_ITEM_TRANSITION,
      Player.EVENT_MEDIA_METADATA_CHANGED,
      Player.EVENT_PLAYLIST_METADATA_CHANGED,
      Player.EVENT_REPEAT_MODE_CHANGED,
      Player.EVENT_SHUFFLE_MODE_ENABLED_CHANGED,
      Player.EVENT_PLAYER_ERROR,
      Player.EVENT_POSITION_DISCONTINUITY,
      Player.EVENT_PLAY_WHEN_READY_CHANGED,
    )) {
      assertTrue("event $event", full(event))
      assertTrue("event $event mixed with loading", full(Player.EVENT_IS_LOADING_CHANGED, event))
    }
  }

  @Test
  fun anEmptyBatchFailsSafeToTheFullSnapshot() {
    assertTrue(full())
  }

  private fun full(vararg events: Int): Boolean =
    LoggeRythmProgressTickerPolicy.needsFullSnapshot(events.toList())

  private fun policy(
    listenerCount: Int = 1,
    isPlaying: Boolean = false,
    isBuffering: Boolean = false,
    playWhenReady: Boolean = false,
    invalidated: Boolean = false,
  ): Boolean = LoggeRythmProgressTickerPolicy.shouldRun(
    listenerCount,
    isPlaying,
    isBuffering,
    playWhenReady,
    invalidated,
  )
}
