package top.logge.loggerythm.player

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequest
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/*
 * "Benachrichtigungen bei Neuerscheinungen": a periodic WorkManager job (about every 12 hours,
 * network required) that starts the Headless JS task "LoggeRythmReleaseNotify". JS owns the cookie
 * session, the Release Radar request and the per-account "already notified" state; it hands the new
 * releases to [LoggeRythmReleaseNotifier] (postReleaseNotifications) and reports "done" or "retry"
 * through finishReleaseNotifyRun. A "retry", a missing report or a timeout is recorded in the
 * diagnostics outbox (kind background, code release-notify-failed) and retried with backoff; the
 * listener never sees a toast for it. The switch is device-local and persisted here, default off.
 * While Android blocks the app's notifications the worker does not start the JS task at all: it
 * records one "release-notify-blocked" event per blocked period and the settings panel shows a hint.
 */

internal object LoggeRythmReleaseNotifySettings {
  private const val PREFS = "top.logge.loggerythm.player.release_notify"
  private const val KEY_ENABLED = "enabled"
  /** Set once the current blocked period was recorded; cleared when notifications work again. */
  private const val KEY_BLOCKED_RECORDED = "blocked_recorded"

  private fun prefs(context: Context) =
    context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun isEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_ENABLED, false)

  fun isBlockedRecorded(context: Context): Boolean = prefs(context).getBoolean(KEY_BLOCKED_RECORDED, false)

  fun setBlockedRecorded(context: Context, recorded: Boolean) {
    val committed = prefs(context).edit().putBoolean(KEY_BLOCKED_RECORDED, recorded).commit()
    check(committed) { "Could not persist the release notification blocked marker ($recorded)" }
  }

  fun setEnabled(context: Context, enabled: Boolean) {
    val committed = prefs(context).edit().putBoolean(KEY_ENABLED, enabled).commit()
    check(committed) { "Could not persist the release notification setting ($enabled)" }
    if (enabled) LoggeRythmReleaseNotifyScheduler.schedule(context) else LoggeRythmReleaseNotifyScheduler.cancel(context)
  }
}

internal object LoggeRythmReleaseNotifyScheduler {
  internal const val WORK_NAME = "top.logge.loggerythm.player.RELEASE_NOTIFY"
  internal const val INTERVAL_HOURS = 12L
  private const val FLEX_HOURS = 2L
  private const val MIN_BACKOFF_MS = 15 * 60_000L

  /** KEEP: re-enabling does not push an already scheduled run further out. */
  fun schedule(context: Context) {
    val request = PeriodicWorkRequest.Builder(
      LoggeRythmReleaseNotifyWorker::class.java,
      INTERVAL_HOURS, TimeUnit.HOURS,
      FLEX_HOURS, TimeUnit.HOURS,
    )
      .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
      .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, MIN_BACKOFF_MS, TimeUnit.MILLISECONDS)
      .build()
    WorkManager.getInstance(context.applicationContext)
      .enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request)
  }

  fun cancel(context: Context) {
    WorkManager.getInstance(context.applicationContext).cancelUniqueWork(WORK_NAME)
  }
}

internal enum class LoggeRythmReleaseNotifyOutcome(val wire: String) {
  /** Checked (and notified, or seeded on the first run, or no session: nothing to check). */
  DONE("done"),
  /** The check failed; JS passes the reason, the worker records it and backs off. */
  RETRY("retry"),
  ;

  companion object {
    fun parse(wire: String): LoggeRythmReleaseNotifyOutcome =
      values().firstOrNull { it.wire == wire }
        ?: throw IllegalArgumentException("Unknown release notify outcome '$wire'; expected done or retry")
  }
}

internal data class LoggeRythmReleaseNotifyReport(
  val outcome: LoggeRythmReleaseNotifyOutcome,
  val error: String?,
)

/** Outcomes the headless task reports for the worker runs that are waiting for them. */
internal object LoggeRythmReleaseNotifyRuns {
  private val runs = ConcurrentHashMap<String, AtomicReference<LoggeRythmReleaseNotifyReport?>>()

  fun begin(runId: String) {
    check(runs.putIfAbsent(runId, AtomicReference(null)) == null) { "Release notify run $runId already started" }
  }

  fun report(runId: String, report: LoggeRythmReleaseNotifyReport) {
    val slot = runs[runId]
      ?: throw IllegalStateException("Release notify run $runId is unknown or already finished")
    check(slot.compareAndSet(null, report)) { "Release notify run $runId already reported ${slot.get()}" }
  }

  fun end(runId: String): LoggeRythmReleaseNotifyReport? = runs.remove(runId)?.get()
}

/** The diagnostics detail of a failed run; pure, so the rules are JVM-tested. */
internal fun releaseNotifyFailureDetail(
  report: LoggeRythmReleaseNotifyReport?,
  taskFinished: Boolean,
  runnerFailure: Throwable?,
  attempt: Int,
): Map<String, Any?>? {
  if (report?.outcome == LoggeRythmReleaseNotifyOutcome.DONE) return null
  val reason = when {
    report != null -> "retry"
    !taskFinished -> "task-not-finished"
    else -> "no-report"
  }
  val error = report?.error ?: runnerFailure?.let { "${it.javaClass.simpleName}: ${it.message}" }
  return linkedMapOf(
    "reason" to reason,
    "attempt" to attempt,
    // JS errors carry stacks over several lines; the outbox only takes single-line strings
    "error" to (error ?: "none").replace(WHITESPACE_RUN, " ").take(RELEASE_NOTIFY_MAX_ERROR),
  )
}

internal const val RELEASE_NOTIFY_MAX_ERROR = 160
private val WHITESPACE_RUN = Regex("\\s+")

internal enum class LoggeRythmReleaseNotifyBlockedStep {
  /** Notifications can be posted: run the check (and forget an earlier blocked period). */
  RUN,
  /** Blocked and not yet recorded for this blocked period: record once, skip the check. */
  RECORD_AND_SKIP,
  /** Blocked and already recorded: skip the check quietly, the panel shows the hint. */
  SKIP,
}

/** What a worker run does given why notifications are blocked (null: not blocked); pure, JVM-tested. */
internal fun releaseNotifyBlockedStep(blockedReason: String?, alreadyRecorded: Boolean): LoggeRythmReleaseNotifyBlockedStep =
  when {
    blockedReason == null -> LoggeRythmReleaseNotifyBlockedStep.RUN
    alreadyRecorded -> LoggeRythmReleaseNotifyBlockedStep.SKIP
    else -> LoggeRythmReleaseNotifyBlockedStep.RECORD_AND_SKIP
  }

class LoggeRythmReleaseNotifyWorker(
  appContext: Context,
  workerParameters: WorkerParameters,
) : Worker(appContext, workerParameters) {
  override fun doWork(): Result {
    if (!LoggeRythmReleaseNotifySettings.isEnabled(applicationContext)) {
      // switched off after this run was already handed to WorkManager
      LoggeRythmReleaseNotifyScheduler.cancel(applicationContext)
      return Result.success()
    }
    val blockedReason = LoggeRythmReleaseNotifier.blockedReason(applicationContext)
    val alreadyRecorded = LoggeRythmReleaseNotifySettings.isBlockedRecorded(applicationContext)
    when (releaseNotifyBlockedStep(blockedReason, alreadyRecorded)) {
      LoggeRythmReleaseNotifyBlockedStep.RUN ->
        if (alreadyRecorded) LoggeRythmReleaseNotifySettings.setBlockedRecorded(applicationContext, false)
      LoggeRythmReleaseNotifyBlockedStep.RECORD_AND_SKIP -> {
        Log.w(TAG, "Release notifications are blocked ($blockedReason); skipping the check until they are allowed")
        LoggeRythmTransitionDiagnostics.process(applicationContext)
          .record(LoggeRythmDiagnosticsKind.BACKGROUND, BLOCKED_CODE, linkedMapOf("reason" to blockedReason))
        LoggeRythmReleaseNotifySettings.setBlockedRecorded(applicationContext, true)
        return Result.success()
      }
      LoggeRythmReleaseNotifyBlockedStep.SKIP -> return Result.success()
    }
    val runId = UUID.randomUUID().toString()
    LoggeRythmReleaseNotifyRuns.begin(runId)
    var report: LoggeRythmReleaseNotifyReport? = null
    val runner = LoggeRythmPlaybackEventHeadlessTaskRunner(applicationContext) { taskConfig(runId) }
    val finished = try {
      runner.runUntilFinished()
    } finally {
      report = LoggeRythmReleaseNotifyRuns.end(runId)
    }
    val detail = releaseNotifyFailureDetail(report, finished, runner.failure, runAttemptCount + 1)
      ?: return Result.success()
    Log.e(TAG, "Release notify run $runId failed: $detail", runner.failure)
    LoggeRythmTransitionDiagnostics.process(applicationContext)
      .record(LoggeRythmDiagnosticsKind.BACKGROUND, FAILURE_CODE, detail)
    return Result.retry()
  }

  companion object {
    internal const val TASK_KEY = "LoggeRythmReleaseNotify"
    internal const val FAILURE_CODE = "release-notify-failed"
    internal const val BLOCKED_CODE = "release-notify-blocked"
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

internal data class LoggeRythmReleaseNotification(
  val albumId: String,
  val title: String,
  val text: String,
  val url: String,
)

internal data class LoggeRythmReleaseNotificationBatch(
  val channelName: String,
  val channelDescription: String,
  val summaryTitle: String,
  val summaryUrl: String,
  val items: List<LoggeRythmReleaseNotification>,
)

/** Posts one notification per new release on the "Neuerscheinungen" channel, grouped if several. */
internal object LoggeRythmReleaseNotifier {
  internal const val CHANNEL_ID = "loggerythm.new_releases"
  private const val GROUP_KEY = "top.logge.loggerythm.NEW_RELEASES"
  private const val SUMMARY_ID = 0x4C520000

  fun notificationId(albumId: String): Int = ("release:$albumId").hashCode().let { if (it == SUMMARY_ID) it + 1 else it }

  /**
   * Why Android would not show release notifications now ("post-notifications-not-granted" or
   * "notifications-disabled"), or null when they can be posted.
   */
  fun blockedReason(context: Context): String? {
    val app = context.applicationContext
    if (
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      ContextCompat.checkSelfPermission(app, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) {
      return "post-notifications-not-granted"
    }
    if (!NotificationManagerCompat.from(app).areNotificationsEnabled()) return "notifications-disabled"
    return null
  }

  /** Posts one notification after re-checking POST_NOTIFICATIONS right at the call (lint MissingPermission). */
  private fun notifyChecked(
    app: Context,
    manager: NotificationManagerCompat,
    id: Int,
    notification: android.app.Notification,
  ) {
    if (
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      ContextCompat.checkSelfPermission(app, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) {
      throw IllegalStateException("Release notifications are blocked (post-notifications-not-granted)")
    }
    manager.notify(id, notification)
  }

  fun post(context: Context, batch: LoggeRythmReleaseNotificationBatch): Int {
    val app = context.applicationContext
    if (batch.items.isEmpty()) return 0
    blockedReason(app)?.let { reason ->
      throw IllegalStateException("Release notifications are blocked ($reason); cannot post ${batch.items.size} of them")
    }
    val manager = NotificationManagerCompat.from(app)
    ensureChannel(app, batch)
    val grouped = batch.items.size > 1
    batch.items.forEach { item ->
      val notification = NotificationCompat.Builder(app, CHANNEL_ID)
        .setSmallIcon(R.drawable.ic_loggerythm_widget_music_note)
        .setContentTitle(item.title)
        .setContentText(item.text)
        .setAutoCancel(true)
        .setCategory(NotificationCompat.CATEGORY_RECOMMENDATION)
        .setContentIntent(openIntent(app, item.url, notificationId(item.albumId)))
        .apply { if (grouped) setGroup(GROUP_KEY) }
        .build()
      notifyChecked(app, manager, notificationId(item.albumId), notification)
    }
    if (grouped) {
      val inbox = NotificationCompat.InboxStyle().setBigContentTitle(batch.summaryTitle)
      batch.items.take(6).forEach { inbox.addLine("${it.title} – ${it.text}") }
      val summary = NotificationCompat.Builder(app, CHANNEL_ID)
        .setSmallIcon(R.drawable.ic_loggerythm_widget_music_note)
        .setContentTitle(batch.summaryTitle)
        .setStyle(inbox)
        .setGroup(GROUP_KEY)
        .setGroupSummary(true)
        .setAutoCancel(true)
        .setContentIntent(openIntent(app, batch.summaryUrl, SUMMARY_ID))
        .build()
      notifyChecked(app, manager, SUMMARY_ID, summary)
    }
    return batch.items.size
  }

  private fun ensureChannel(context: Context, batch: LoggeRythmReleaseNotificationBatch) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(NotificationManager::class.java)
      ?: throw IllegalStateException("NotificationManager is unavailable")
    val channel = NotificationChannel(CHANNEL_ID, batch.channelName, NotificationManager.IMPORTANCE_DEFAULT)
      .apply { description = batch.channelDescription }
    // creating an existing channel only updates its name and description (localized by JS)
    manager.createNotificationChannel(channel)
  }

  private fun openIntent(context: Context, url: String, requestCode: Int): PendingIntent {
    val uri = Uri.parse(url)
    require(uri.scheme == "loggerythm") { "Release notification link must be a loggerythm:// deep link, got '$url'" }
    val intent = Intent(Intent.ACTION_VIEW, uri)
      .setPackage(context.packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    return PendingIntent.getActivity(
      context,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }
}
