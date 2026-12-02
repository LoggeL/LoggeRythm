package top.logge.loggerythm.player

import androidx.media3.common.Player

/**
 * Whether Media3 trimmed the primary's current item's encoder delay since its last flush (see
 * [LoggeRythmDjDecoderOffset]): the `trimmed` input of A's and B's [LoggeRythmDjSourceTiming].
 * Pure, fed from the primary's listener callbacks in the order Media3 reports them, so the event
 * sequences (cross-item seek, A auto-ended then a same-item seek, prepare, removal) are
 * JVM-tested. A wrong answer moves the skew by the whole encoder delay.
 */
internal class LoggeRythmDjTrimTracker {
  /** The encoder delay is trimmed for the audio the primary plays (or will play) now. */
  var trimmed = true
    private set

  /** A reconfiguration (prepare, item change) has armed the trim but no audio went through yet. */
  private var pending = true

  fun onPositionDiscontinuity(reason: Int, oldIndex: Int, newIndex: Int) {
    when (reason) {
      Player.DISCONTINUITY_REASON_SEEK, Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT ->
        if (oldIndex != newIndex) {
          arm()
        } else if (!pending) {
          // a seek within the item after audio flowed flushes without reconfiguring the
          // sink, so the encoder delay is not trimmed again; before that the armed trim holds
          trimmed = false
        }
      // reported once the new item already plays: its trim (gapless reconfiguration) is spent
      Player.DISCONTINUITY_REASON_AUTO_TRANSITION -> spent()
      Player.DISCONTINUITY_REASON_REMOVE -> arm()
      else -> Unit
    }
  }

  fun onMediaItemTransition(reason: Int) {
    when (reason) {
      Player.MEDIA_ITEM_TRANSITION_REASON_AUTO, Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT -> spent()
      else -> arm() // seek to another item or playlist change: reconfigured, trim pending
    }
  }

  fun onPlaybackStateChanged(state: Int) {
    when (state) {
      Player.STATE_IDLE -> arm() // the next prepare reconfigures the sink
      // READY: the renderer has pushed audio through the sink, so the armed trim is spent
      Player.STATE_READY -> pending = false
      else -> Unit
    }
  }

  /** Audio reached the output, so an armed trim has been applied. */
  fun onAudioPositionAdvancing() {
    pending = false
  }

  private fun arm() {
    trimmed = true
    pending = true
  }

  private fun spent() {
    trimmed = true
    pending = false
  }
}
