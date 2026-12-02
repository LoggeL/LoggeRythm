package top.logge.loggerythm.player

import android.content.Context
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/*
 * Background upload of the diagnostics outbox. When an event reaches the outbox with consent, or a
 * foreground JS pass ends in "retry" or fails, [LoggeRythmDiagnosticsUploadScheduler] enqueues
 * unique work (network required, exponential backoff, KEEP). KEEP ignores a request while the work
 * is running, so the scheduler counts requests and a run that saw one arrive appends one follow-up
 * run when it succeeds (APPEND_OR_REPLACE, at most one per run). The worker starts the Headless JS task "LoggeRythmDiagnosticsUpload", which runs
 * the JS uploader (cookie session, POST /api/diagnostics/events) and reports its outcome back through
 * LoggeRythmPlayerModule.finishDiagnosticsUploadRun. Only an explicit "done" report succeeds the
 * work; a "retry" report, a task that finished without a report, or a timeout makes WorkManager
 * retry with backoff. The work request carries no data; the run id is a random UUID.
 */

internal object LoggeRythmDiagnosticsUploadScheduler {
  internal const val WORK_NAME = "top.logge.loggerythm.player.DIAGNOSTICS_UPLOAD"
  internal const val MIN_BACKOFF_MS = 30_000L
  /**
   * Batching window: findings stored in a burst (mixer health can report once a minute) go out
   * in one run and one Headless JS start instead of one each. The outbox keeps every event
   * durably meanwhile, and foreground passes still upload directly.
   */
  internal const val BATCH_DELAY_MINUTES = 15L

  /** Every request, also those KEEP ignored while a run was in progress (same process). */
  private val requests = AtomicLong(0)

  fun requestCount(): Long = requests.get()

  /** Enqueues the upload unless one is already enqueued or running (KEEP; see [requestCount]). */
  fun enqueue(context: Context) {
    requests.incrementAndGet()
    WorkManager.getInstance(context.applicationContext)
      .enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.KEEP, request())
  }

  /** From the running worker only: one more run after this one succeeds. */
  fun enqueueFollowUp(context: Context) {
    WorkManager.getInstance(context.applicationContext)
      .enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.APPEND_OR_REPLACE, request())
  }

  private fun request(): OneTimeWorkRequest =
    OneTimeWorkRequest.Builder(LoggeRythmDiagnosticsUploadWorker::class.java)
      .setInitialDelay(BATCH_DELAY_MINUTES, TimeUnit.MINUTES)
      .setConstraints(
        Constraints.Builder()
          .setRequiredNetworkType(NetworkType.CONNECTED)
          .setRequiresBatteryNotLow(true)
          .build(),
      )
      .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, MIN_BACKOFF_MS, TimeUnit.MILLISECONDS)
      .build()
}

/** What a finished worker run does next; pure, so the rules are JVM-tested. */
internal enum class LoggeRythmDiagnosticsUploadDecision {
  SUCCEED,
  /** Succeed and run once more: an upload was requested while this run was in progress. */
  SUCCEED_WITH_FOLLOW_UP,
  RETRY,
  ;

  companion object {
    fun of(
      outcome: LoggeRythmDiagnosticsUploadOutcome?,
      requestedDuringRun: Boolean,
    ): LoggeRythmDiagnosticsUploadDecision = when (outcome) {
      LoggeRythmDiagnosticsUploadOutcome.DONE -> if (requestedDuringRun) SUCCEED_WITH_FOLLOW_UP else SUCCEED
      // a retry runs again anyway, and so does a run without a report (did not start, timed out)
      LoggeRythmDiagnosticsUploadOutcome.RETRY, null -> RETRY
    }
  }
}

internal enum class LoggeRythmDiagnosticsUploadOutcome(val wire: String) {
  /** Nothing left to upload now (uploaded, no consent, or no session: wait for the next trigger). */
  DONE("done"),
  /** Keep the events and try again later with backoff (network, 429, 422, any thrown error). */
  RETRY("retry"),
  ;

  companion object {
    fun parse(wire: String): LoggeRythmDiagnosticsUploadOutcome =
      values().firstOrNull { it.wire == wire }
        ?: throw IllegalArgumentException("Unknown diagnostics upload outcome '$wire'; expected done or retry")
  }
}

/** Outcomes the headless task reports for the worker runs that are waiting for them. */
internal object LoggeRythmDiagnosticsUploadRuns {
  private val runs = ConcurrentHashMap<String, AtomicReference<LoggeRythmDiagnosticsUploadOutcome?>>()

  fun begin(runId: String) {
    check(runs.putIfAbsent(runId, AtomicReference(null)) == null) { "Diagnostics upload run $runId already started" }
  }

  fun report(runId: String, outcome: LoggeRythmDiagnosticsUploadOutcome) {
    val slot = runs[runId]
      ?: throw IllegalStateException("Diagnostics upload run $runId is unknown or already finished")
    check(slot.compareAndSet(null, outcome)) { "Diagnostics upload run $runId already reported ${slot.get()}" }
  }

  fun end(runId: String): LoggeRythmDiagnosticsUploadOutcome? = runs.remove(runId)?.get()
}

class LoggeRythmDiagnosticsUploadWorker(
  appContext: Context,
  workerParameters: WorkerParameters,
) : Worker(appContext, workerParameters) {
  override fun doWork(): Result {
    val runId = UUID.randomUUID().toString()
    val requestsAtStart = LoggeRythmDiagnosticsUploadScheduler.requestCount()
    LoggeRythmDiagnosticsUploadRuns.begin(runId)
    var outcome: LoggeRythmDiagnosticsUploadOutcome? = null
    val runner = LoggeRythmPlaybackEventHeadlessTaskRunner(applicationContext) { taskConfig(runId) }
    val finished = try {
      runner.runUntilFinished()
    } finally {
      outcome = LoggeRythmDiagnosticsUploadRuns.end(runId)
    }
    when {
      outcome == LoggeRythmDiagnosticsUploadOutcome.RETRY ->
        Log.e(TAG, "Diagnostics upload run $runId (attempt ${runAttemptCount + 1}) asked to retry; WorkManager backs off")
      outcome != null -> Unit
      !finished -> Log.e(
        TAG,
        "Diagnostics upload run $runId: the headless task did not start or finish in time; retrying",
        runner.failure,
      )
      else -> Log.e(TAG, "Diagnostics upload run $runId: the headless task finished without reporting an outcome; retrying")
    }
    val requestedDuringRun = LoggeRythmDiagnosticsUploadScheduler.requestCount() != requestsAtStart
    return when (LoggeRythmDiagnosticsUploadDecision.of(outcome, requestedDuringRun)) {
      LoggeRythmDiagnosticsUploadDecision.SUCCEED -> Result.success()
      LoggeRythmDiagnosticsUploadDecision.SUCCEED_WITH_FOLLOW_UP -> {
        // an event stored after the JS pass's last read would otherwise wait for the next trigger
        LoggeRythmDiagnosticsUploadScheduler.enqueueFollowUp(applicationContext)
        Result.success()
      }
      LoggeRythmDiagnosticsUploadDecision.RETRY -> Result.retry()
    }
  }

  companion object {
    internal const val TASK_KEY = "LoggeRythmDiagnosticsUpload"
    private const val TAG = LoggeRythmTransitionDiagnostics.TAG
    private const val TASK_TIMEOUT_MS = 50_000L

    internal fun taskConfig(runId: String): HeadlessJsTaskConfig =
      HeadlessJsTaskConfig(
        TASK_KEY,
        Arguments.createMap().apply { putString("runId", runId) },
        TASK_TIMEOUT_MS,
        true,
      )
  }
}
