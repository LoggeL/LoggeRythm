package top.logge.loggerythm.player

import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.SettableFuture

/**
 * Serializes structural queue edits behind an in-flight playback-event journal commit.
 *
 * Every Media3 track transition durably journals its PLAY event as a complete encrypted player
 * snapshot, and [LoggeRythmJournalQueueCommitGate] blocks structural queue mutations across that
 * fsync/rename. A queue edit landing inside that window (a voice command, an Android Auto /
 * Assistant play request, the music alarm firing, a queue edit from the app) is ordinary input,
 * not a conflict: it waits here instead of failing with `playback-event-queue-commit-active`.
 *
 * Contract:
 * - [runWhenAdmitted] runs `onAdmitted` in the same main-thread turn as the `isBlocked()` check
 *   that returned false, so no new commit can begin between admission and the queue mutation.
 * - Waiters are admitted strictly FIFO; a command that arrives while others wait queues behind them
 *   even if the gate happens to be open, so "queue A" then "queue B" keeps its order.
 * - A gate that stays closed past [timeoutMs] rejects the waiter loudly with [timeoutError]; it is
 *   never admitted late or dropped silently.
 * - [close] rejects every pending waiter with the given error and every later request too.
 *
 * Callbacks must not throw; callers catch and report their own failures. Android-free so the
 * ordering contract is covered by local JVM tests; the service supplies the main-thread scheduler.
 */
internal class LoggeRythmQueueCommitAdmission(
  private val isBlocked: () -> Boolean,
  private val postDelayed: (delayMs: Long, task: () -> Unit) -> Unit,
  private val nowMs: () -> Long,
  private val timeoutError: () -> Throwable,
  private val timeoutMs: Long = DEFAULT_TIMEOUT_MS,
  private val pollIntervalMs: Long = DEFAULT_POLL_INTERVAL_MS,
) {
  private class Waiter(
    val deadlineMs: Long,
    val onAdmitted: () -> Unit,
    val onRejected: (Throwable) -> Unit,
  )

  private val waiters = ArrayDeque<Waiter>()
  private var pollScheduled = false
  private var closedError: Throwable? = null

  init {
    require(timeoutMs > 0L) { "queue-commit-admission-timeout-invalid" }
    require(pollIntervalMs > 0L) { "queue-commit-admission-poll-invalid" }
  }

  fun pendingCount(): Int = waiters.size

  fun runWhenAdmitted(onAdmitted: () -> Unit, onRejected: (Throwable) -> Unit) {
    closedError?.let { error ->
      onRejected(error)
      return
    }
    if (waiters.isEmpty() && !isBlocked()) {
      onAdmitted()
      return
    }
    waiters.addLast(Waiter(nowMs() + timeoutMs, onAdmitted, onRejected))
    schedulePoll()
  }

  /**
   * Future form for callbacks that must hand Media3 a [ListenableFuture] instead of blocking the
   * main thread: [produce] runs in the admitted main-thread turn and its value (or exception)
   * completes the returned future in that same turn. A timeout or [close] fails it loudly.
   */
  fun <T> admit(produce: () -> T): ListenableFuture<T> {
    val future = SettableFuture.create<T>()
    runWhenAdmitted(
      onAdmitted = {
        val value = try {
          produce()
        } catch (error: Throwable) {
          future.setException(error)
          return@runWhenAdmitted
        }
        future.set(value)
      },
      onRejected = { error -> future.setException(error) },
    )
    return future
  }

  fun close(error: Throwable) {
    if (closedError != null) return
    closedError = error
    while (waiters.isNotEmpty()) waiters.removeFirst().onRejected(error)
  }

  private fun schedulePoll() {
    if (pollScheduled) return
    pollScheduled = true
    postDelayed(pollIntervalMs, ::poll)
  }

  private fun poll() {
    pollScheduled = false
    if (closedError != null) return
    while (waiters.isNotEmpty()) {
      if (isBlocked()) {
        // Every waiter gets the same timeout and enqueue times are monotonic, so deadlines are
        // ordered and only the head can be the next to expire.
        val now = nowMs()
        while (waiters.isNotEmpty() && waiters.first().deadlineMs <= now) {
          waiters.removeFirst().onRejected(timeoutError())
        }
        if (waiters.isNotEmpty()) schedulePoll()
        return
      }
      // Re-check the gate before each waiter: an admitted command may itself start a commit.
      val admitted = waiters.removeFirst()
      // A throwing callback still crashes loudly, but cannot strand the waiters queued behind it.
      if (waiters.isNotEmpty()) schedulePoll()
      admitted.onAdmitted()
      if (closedError != null) return
    }
  }

  companion object {
    /** Long enough for a slow-storage encrypted commit, short enough for an assistant reply. */
    const val DEFAULT_TIMEOUT_MS = 8_000L
    const val DEFAULT_POLL_INTERVAL_MS = 20L
  }
}
