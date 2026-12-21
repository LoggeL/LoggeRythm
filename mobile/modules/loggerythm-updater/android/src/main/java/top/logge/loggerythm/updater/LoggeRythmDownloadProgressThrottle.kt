package top.logge.loggerythm.updater

/**
 * Passes on the first download progress, then at most one per [intervalMs], and always the last
 * ([finish]). The download reads in small blocks; a React event for each of them cost thousands of
 * bridge calls per APK for a progress bar that shows whole percents.
 */
internal class LoggeRythmDownloadProgressThrottle(
  private val intervalMs: Long,
  private val clockMs: () -> Long,
  private val emit: (downloadedBytes: Long) -> Unit,
) {
  init {
    require(intervalMs > 0) { "Progress interval must be positive, was $intervalMs ms" }
  }

  private var emittedAtMs = 0L
  private var emittedBytes: Long? = null

  fun report(downloadedBytes: Long) {
    if (emittedBytes == null || clockMs() - emittedAtMs >= intervalMs) send(downloadedBytes)
  }

  /** The download ended at [downloadedBytes]; sent unless exactly this was the last event. */
  fun finish(downloadedBytes: Long) {
    if (emittedBytes != downloadedBytes) send(downloadedBytes)
  }

  private fun send(downloadedBytes: Long) {
    emittedAtMs = clockMs()
    emittedBytes = downloadedBytes
    emit(downloadedBytes)
  }
}
