package top.logge.loggerythm.player

import androidx.media3.common.Player

internal object LoggeRythmProgressTickerPolicy {
  const val INTERVAL_MS = 1_000L

  /**
   * Player events whose whole effect is carried by the small progress payload
   * (position, buffered position, duration, play state, current item). A batch made only of
   * these is answered with a progress event; any other event in the batch (timeline, item
   * transition, metadata, repeat, shuffle, error, discontinuity, ...) needs the full queue
   * snapshot. `isLoading` toggles every time the loader refills the buffer, so it must not
   * re-serialize the whole queue. Neither must the player volume: neither payload carries it (JS
   * gets the device volume through its own events), and a sleep fade changes it every 250 ms.
   */
  private val PROGRESS_ONLY_EVENTS = setOf(
    Player.EVENT_IS_LOADING_CHANGED,
    Player.EVENT_IS_PLAYING_CHANGED,
    Player.EVENT_PLAYBACK_STATE_CHANGED,
    Player.EVENT_PLAYBACK_SUPPRESSION_REASON_CHANGED,
    Player.EVENT_VOLUME_CHANGED,
  )

  fun shouldRun(
    listenerCount: Int,
    isPlaying: Boolean,
    isBuffering: Boolean,
    playWhenReady: Boolean,
    invalidated: Boolean,
  ): Boolean =
    !invalidated &&
      listenerCount > 0 &&
      (isPlaying || (isBuffering && playWhenReady))

  /** True when the batched [Player.Events] flags must be answered with the full queue snapshot. */
  fun needsFullSnapshot(events: Collection<Int>): Boolean =
    events.isEmpty() || events.any { event -> event !in PROGRESS_ONLY_EVENTS }
}
