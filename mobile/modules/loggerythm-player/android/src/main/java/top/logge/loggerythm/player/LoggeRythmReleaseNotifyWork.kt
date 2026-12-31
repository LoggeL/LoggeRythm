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
import androidx.work.ListenableWorker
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

/** A device-local notification switch (default off) plus its "blocked period recorded" marker. */
internal open class LoggeRythmNotifySwitchPrefs(
  private val prefsName: String,
  private val label: String,
  private val schedule: (Context) -> Unit,
  private val cancel: (Context) -> Unit,
) {
  private fun prefs(context: Context) =
    context.applicationContext.getSharedPreferences(prefsName, Context.MODE_PRIVATE)

  fun isEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_ENABLED, false)

  fun isBlockedRecorded(context: Context): Boolean = prefs(context).getBoolean(KEY_BLOCKED_RECORDED, false)

  fun setBlockedRecorded(context: Context, recorded: Boolean) {
    val committed = prefs(context).edit().putBoolean(KEY_BLOCKED_RECORDED, recorded).commit()
    check(committed) { "Could not persist the $label blocked marker ($recorded)" }
  }

  fun setEnabled(context: Context, enabled: Boolean) {
    val committed = prefs(context).edit().putBoolean(KEY_ENABLED, enabled).commit()
    check(committed) { "Could not persist the $label setting ($enabled)" }
    if (enabled) schedule(context) else cancel(context)
  }

  fun cancelScheduled(context: Context) = cancel(context)

  private companion object {
    const val KEY_ENABLED = "enabled"
    /** Set once the current blocked period was recorded; cleared when notifications work again. */
    const val KEY_BLOCKED_RECORDED = "blocked_recorded"
  }
}

internal object LoggeRythmReleaseNotifySettings : LoggeRythmNotifySwitchPrefs(
  prefsName = "top.logge.loggerythm.player.release_notify",
  label = "release notification",
  schedule = { LoggeRythmReleaseNotifyScheduler.schedule(it) },
  cancel = { LoggeRythmReleaseNotifyScheduler.cancel(it) },
)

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
      .setConstraints(
        Constraints.Builder()
          .setRequiredNetworkType(NetworkType.CONNECTED)
          .setRequiresBatteryNotLow(true)
          .build(),
      )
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
internal open class LoggeRythmNotifyRunRegistry(private val label: String) {
  private val runs = ConcurrentHashMap<String, AtomicReference<LoggeRythmReleaseNotifyReport?>>()

  fun begin(runId: String) {
    check(runs.putIfAbsent(runId, AtomicReference(null)) == null) { "$label run $runId already started" }
  }

  fun report(runId: String, report: LoggeRythmReleaseNotifyReport) {
    val slot = runs[runId]
      ?: throw IllegalStateException("$label run $runId is unknown or already finished")
    check(slot.compareAndSet(null, report)) { "$label run $runId already reported ${slot.get()}" }
  }

  fun end(runId: String): LoggeRythmReleaseNotifyReport? = runs.remove(runId)?.get()
}

internal object LoggeRythmReleaseNotifyRuns : LoggeRythmNotifyRunRegistry("Release notify")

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

/** What distinguishes one headless notification check (releases, inbox) from another. */
internal class LoggeRythmNotifyCheckSpec(
  /** Human-readable name for logs and errors, e.g. "Release notify". */
  val label: String,
  val taskKey: String,
  val failureCode: String,
  val blockedCode: String,
  val switch: LoggeRythmNotifySwitchPrefs,
  val runs: LoggeRythmNotifyRunRegistry,
  val taskTimeoutMs: Long,
)

/**
 * One worker run of a headless notification check: skips (and records once) while Android blocks
 * notifications, otherwise starts the Headless JS task and waits for its "done"/"retry" report.
 * A failure is recorded in the diagnostics outbox (kind background) and retried with backoff.
 */
internal fun runHeadlessNotifyCheck(context: Context, attempt: Int, spec: LoggeRythmNotifyCheckSpec): ListenableWorker.Result {
  val app = context.applicationContext
  if (!spec.switch.isEnabled(app)) {
    // switched off after this run was already handed to WorkManager
    spec.switch.cancelScheduled(app)
    return ListenableWorker.Result.success()
  }
  val blockedReason = LoggeRythmReleaseNotifier.blockedReason(app)
  val alreadyRecorded = spec.switch.isBlockedRecorded(app)
  when (releaseNotifyBlockedStep(blockedReason, alreadyRecorded)) {
    LoggeRythmReleaseNotifyBlockedStep.RUN ->
      if (alreadyRecorded) spec.switch.setBlockedRecorded(app, false)
    LoggeRythmReleaseNotifyBlockedStep.RECORD_AND_SKIP -> {
      Log.w(NOTIFY_TAG, "${spec.label}: notifications are blocked ($blockedReason); skipping the check until they are allowed")
      LoggeRythmTransitionDiagnostics.process(app)
        .record(LoggeRythmDiagnosticsKind.BACKGROUND, spec.blockedCode, linkedMapOf("reason" to blockedReason))
      spec.switch.setBlockedRecorded(app, true)
      return ListenableWorker.Result.success()
    }
    LoggeRythmReleaseNotifyBlockedStep.SKIP -> return ListenableWorker.Result.success()
  }
  val runId = UUID.randomUUID().toString()
  spec.runs.begin(runId)
  var report: LoggeRythmReleaseNotifyReport? = null
  val runner = LoggeRythmPlaybackEventHeadlessTaskRunner(app) {
    HeadlessJsTaskConfig(
      spec.taskKey,
      Arguments.createMap().apply { putString("runId", runId) },
      spec.taskTimeoutMs,
      true,
    )
  }
  val finished = try {
    runner.runUntilFinished()
  } finally {
    report = spec.runs.end(runId)
  }
  val detail = releaseNotifyFailureDetail(report, finished, runner.failure, attempt)
    ?: return ListenableWorker.Result.success()
  Log.e(NOTIFY_TAG, "${spec.label} run $runId failed: $detail", runner.failure)
  LoggeRythmTransitionDiagnostics.process(app)
    .record(LoggeRythmDiagnosticsKind.BACKGROUND, spec.failureCode, detail)
  return ListenableWorker.Result.retry()
}

private const val NOTIFY_TAG = LoggeRythmTransitionDiagnostics.TAG

class LoggeRythmReleaseNotifyWorker(
  appContext: Context,
  workerParameters: WorkerParameters,
) : Worker(appContext, workerParameters) {
  override fun doWork(): Result = runHeadlessNotifyCheck(applicationContext, runAttemptCount + 1, SPEC)

  companion object {
    internal const val TASK_KEY = "LoggeRythmReleaseNotify"
    internal const val FAILURE_CODE = "release-notify-failed"
    internal const val BLOCKED_CODE = "release-notify-blocked"
    private const val TASK_TIMEOUT_MS = 50_000L

    private val SPEC = LoggeRythmNotifyCheckSpec(
      label = "Release notify",
      taskKey = TASK_KEY,
      failureCode = FAILURE_CODE,
      blockedCode = BLOCKED_CODE,
      switch = LoggeRythmReleaseNotifySettings,
      runs = LoggeRythmReleaseNotifyRuns,
      taskTimeoutMs = TASK_TIMEOUT_MS,
    )
  }
}

/** One notification; `key` identifies the item (album id, inbox item id) for its stable notification id. */
internal data class LoggeRythmNotifyItem(
  val key: String,
  val title: String,
  val text: String,
  val url: String,
)

/** Strings are localized by JS; native posts one notification per item, grouped if several. */
internal data class LoggeRythmNotifyBatch(
  val channelName: String,
  val channelDescription: String,
  val summaryTitle: String,
  val summaryUrl: String,
  val items: List<LoggeRythmNotifyItem>,
)

/** A notification channel with its group and the namespace of its notification ids. */
internal class LoggeRythmNotifyChannel(
  val id: String,
  val groupKey: String,
  val summaryId: Int,
  /** Prefix of the per-item notification id hash, e.g. "release". */
  val idPrefix: String,
  val category: String,
  /** Long texts (messages) are shown expanded instead of cut off after one line. */
  val bigText: Boolean,
) {
  fun notificationId(key: String): Int = ("$idPrefix:$key").hashCode().let { if (it == summaryId) it + 1 else it }
}

/** Posts one notification per new release on the "Neuerscheinungen" channel, grouped if several. */
internal object LoggeRythmReleaseNotifier {
  internal val CHANNEL = LoggeRythmNotifyChannel(
    id = "loggerythm.new_releases",
    groupKey = "top.logge.loggerythm.NEW_RELEASES",
    summaryId = 0x4C520000,
    idPrefix = "release",
    category = NotificationCompat.CATEGORY_RECOMMENDATION,
    bigText = false,
  )

  fun notificationId(albumId: String): Int = CHANNEL.notificationId(albumId)

  /**
   * Why Android would not show the app's notifications now ("post-notifications-not-granted" or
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

  fun post(context: Context, batch: LoggeRythmNotifyBatch): Int = postNotifyBatch(context, CHANNEL, batch)
}

/** Posts the batch on [channel]: one notification per item, plus a group summary if several. */
internal fun postNotifyBatch(context: Context, channel: LoggeRythmNotifyChannel, batch: LoggeRythmNotifyBatch): Int {
  val app = context.applicationContext
  if (batch.items.isEmpty()) return 0
  LoggeRythmReleaseNotifier.blockedReason(app)?.let { reason ->
    throw IllegalStateException("Notifications are blocked ($reason); cannot post ${batch.items.size} on ${channel.id}")
  }
  val manager = NotificationManagerCompat.from(app)
  ensureNotifyChannel(app, channel, batch)
  val grouped = batch.items.size > 1
  batch.items.forEach { item ->
    val id = channel.notificationId(item.key)
    val notification = NotificationCompat.Builder(app, channel.id)
      .setSmallIcon(R.drawable.ic_loggerythm_widget_music_note)
      .setContentTitle(item.title)
      .setContentText(item.text)
      .setAutoCancel(true)
      .setCategory(channel.category)
      // Replaying the same album after interrupted persistence updates its existing notification quietly.
      .setOnlyAlertOnce(channel.id == LoggeRythmReleaseNotifier.CHANNEL.id)
      .setContentIntent(notifyOpenIntent(app, item.url, id))
      .apply {
        if (channel.bigText) setStyle(NotificationCompat.BigTextStyle().bigText(item.text))
        if (grouped) setGroup(channel.groupKey)
      }
      .build()
    notifyChecked(app, manager, channel.id, id, notification)
  }
  if (grouped) {
    val inbox = NotificationCompat.InboxStyle().setBigContentTitle(batch.summaryTitle)
    batch.items.take(6).forEach { inbox.addLine("${it.title} – ${it.text}") }
    val summary = NotificationCompat.Builder(app, channel.id)
      .setSmallIcon(R.drawable.ic_loggerythm_widget_music_note)
      .setContentTitle(batch.summaryTitle)
      .setStyle(inbox)
      .setGroup(channel.groupKey)
      .setGroupSummary(true)
      .setAutoCancel(true)
      .setContentIntent(notifyOpenIntent(app, batch.summaryUrl, channel.summaryId))
      .build()
    notifyChecked(app, manager, channel.id, channel.summaryId, summary)
  }
  return batch.items.size
}

/**
 * Posts one notification after re-checking POST_NOTIFICATIONS right at the call (lint
 * MissingPermission). The channel id is the tag, so [cancelNotifyChannel] finds the posts again
 * on Android versions without notification channels.
 */
private fun notifyChecked(
  app: Context,
  manager: NotificationManagerCompat,
  tag: String,
  id: Int,
  notification: android.app.Notification,
) {
  if (
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
    ContextCompat.checkSelfPermission(app, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
  ) {
    throw IllegalStateException("Notifications are blocked (post-notifications-not-granted)")
  }
  manager.notify(tag, id, notification)
}

/** Whether an active notification (its tag and, from Android 8, its channel) was posted on [channel]. */
internal fun notifyChannelOwns(channel: LoggeRythmNotifyChannel, tag: String?, notificationChannelId: String?): Boolean =
  tag == channel.id || notificationChannelId == channel.id

/** Removes every shown notification of [channel] (items and group summary); returns how many. */
internal fun cancelNotifyChannel(context: Context, channel: LoggeRythmNotifyChannel): Int {
  val manager = context.applicationContext.getSystemService(NotificationManager::class.java)
    ?: throw IllegalStateException("NotificationManager is unavailable")
  var cancelled = 0
  manager.activeNotifications.forEach { shown ->
    val channelId = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) shown.notification.channelId else null
    if (notifyChannelOwns(channel, shown.tag, channelId)) {
      manager.cancel(shown.tag, shown.id)
      cancelled += 1
    }
  }
  return cancelled
}

private fun ensureNotifyChannel(context: Context, channel: LoggeRythmNotifyChannel, batch: LoggeRythmNotifyBatch) {
  if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
  val manager = context.getSystemService(NotificationManager::class.java)
    ?: throw IllegalStateException("NotificationManager is unavailable")
  val created = NotificationChannel(channel.id, batch.channelName, NotificationManager.IMPORTANCE_DEFAULT)
    .apply { description = batch.channelDescription }
  // creating an existing channel only updates its name and description (localized by JS)
  manager.createNotificationChannel(created)
}

private fun notifyOpenIntent(context: Context, url: String, requestCode: Int): PendingIntent {
  val uri = Uri.parse(url)
  require(uri.scheme == "loggerythm") { "Notification link must be a loggerythm:// deep link, got '$url'" }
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
