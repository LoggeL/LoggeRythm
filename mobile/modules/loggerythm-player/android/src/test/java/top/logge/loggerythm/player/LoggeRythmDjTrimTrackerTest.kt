package top.logge.loggerythm.player

import androidx.media3.common.Player
import org.junit.Assert.assertEquals
import org.junit.Test

/** The primary's listener event sequences, in the order Media3 reports them, and the trim they leave. */
class LoggeRythmDjTrimTrackerTest {
  private sealed interface Event {
    data class Discontinuity(val reason: Int, val oldIndex: Int, val newIndex: Int) : Event
    data class ItemTransition(val reason: Int) : Event
    data class State(val state: Int) : Event
    data object AudioAdvancing : Event
  }

  private fun trimmedAfter(events: List<Event>): Boolean {
    val tracker = LoggeRythmDjTrimTracker()
    events.forEach { e ->
      when (e) {
        is Event.Discontinuity -> tracker.onPositionDiscontinuity(e.reason, e.oldIndex, e.newIndex)
        is Event.ItemTransition -> tracker.onMediaItemTransition(e.reason)
        is Event.State -> tracker.onPlaybackStateChanged(e.state)
        Event.AudioAdvancing -> tracker.onAudioPositionAdvancing()
      }
    }
    return tracker.trimmed
  }

  private val playing = listOf(Event.State(Player.STATE_BUFFERING), Event.State(Player.STATE_READY), Event.AudioAdvancing)
  private fun seek(from: Int, to: Int) = Event.Discontinuity(Player.DISCONTINUITY_REASON_SEEK, from, to)
  private val autoToB = listOf(
    Event.Discontinuity(Player.DISCONTINUITY_REASON_AUTO_TRANSITION, 0, 1),
    Event.ItemTransition(Player.MEDIA_ITEM_TRANSITION_REASON_AUTO),
  )

  @Test
  fun eventSequencesDecideTheTrim() {
    val table: List<Triple<String, List<Event>, Boolean>> = listOf(
      Triple("fresh tracker (first prepare)", listOf(), true),
      Triple("playing after prepare", playing, true),
      Triple("cross-item seek A -> B", playing + seek(0, 1) + Event.ItemTransition(Player.MEDIA_ITEM_TRANSITION_REASON_SEEK), true),
      Triple("same-item seek after audio flowed", playing + seek(0, 0), false),
      Triple("same-item seek before audio flowed", listOf(Event.State(Player.STATE_BUFFERING), seek(0, 0)), true),
      Triple("seek adjustment within the item after audio", playing + Event.Discontinuity(Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT, 0, 0), false),
      Triple("A auto-ended into B", playing + autoToB, true),
      // the DJ run's self-seek after A ended under the clip: B is the current item
      Triple("A auto-ended, then same-item seek into B", playing + autoToB + Event.AudioAdvancing + seek(1, 1), false),
      Triple("A auto-ended, seek into B before B's audio flowed", playing + autoToB + seek(1, 1), false),
      Triple("same-item seek, then cross-item seek", playing + seek(0, 0) + seek(0, 1), true),
      Triple("same-item seek, then stop and prepare", playing + seek(0, 0) + Event.State(Player.STATE_IDLE), true),
      Triple("same-item seek, then a removal", playing + seek(0, 0) + Event.Discontinuity(Player.DISCONTINUITY_REASON_REMOVE, 0, 0), true),
      Triple("same-item seek, then a repeat transition", playing + seek(0, 0) + Event.ItemTransition(Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT), true),
      Triple("prepare, then same-item seek once READY", listOf(Event.State(Player.STATE_IDLE), Event.State(Player.STATE_READY), seek(0, 0)), false),
      Triple("playlist change, then same-item seek before audio", playing + Event.ItemTransition(Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED) + seek(0, 0), true),
    )
    table.forEach { (name, events, expected) -> assertEquals(name, expected, trimmedAfter(events)) }
  }
}
