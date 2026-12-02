package top.logge.loggerythm.player

import androidx.media3.common.Player

/**
 * Periodic position save during steady playback. It only bounds position loss after a hard
 * process kill: pause, play/pause, transitions, seeks and ended/idle already save at once.
 *
 * The beat is armed once and then left alone. Player event batches must not re-arm it, because
 * ExoPlayer toggles `isLoading` (and similar progress-only flags) far more often than the
 * interval while streaming; re-arming on each batch would push the beat out forever.
 */
internal class LoggeRythmPositionHeartbeat(
  private val intervalMs: Long,
  private val postDelayed: (Runnable, Long) -> Unit,
  private val removeCallbacks: (Runnable) -> Unit,
  /** True while a beat may save: the session is ready and the player is actually playing. */
  private val shouldRun: () -> Boolean,
  private val persist: () -> Unit,
) {
  init {
    require(intervalMs > 0L) { "position heartbeat interval must be positive, was $intervalMs" }
  }

  var pending: Boolean = false
    private set

  private val tick = Runnable {
    pending = false
    if (!shouldRun()) return@Runnable
    persist()
    sync()
  }

  /** Arms the beat when it should run and is not armed yet; disarms it when it should not run. */
  fun sync() {
    if (shouldRun()) {
      if (pending) return
      pending = true
      postDelayed(tick, intervalMs)
    } else {
      cancel()
    }
  }

  fun cancel() {
    if (!pending) return
    pending = false
    removeCallbacks(tick)
  }

  companion object {
    /**
     * Whether a batch of [Player.Events] flags can change [shouldRun]. Only a playing-state flip
     * can; readiness changes outside player events and is synced explicitly by the coordinator.
     * Everything else (loading, buffered position, metadata, ...) leaves an armed beat untouched.
     */
    fun affectsSchedule(events: Collection<Int>): Boolean =
      Player.EVENT_IS_PLAYING_CHANGED in events
  }
}
