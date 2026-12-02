package top.logge.loggerythm.player

import android.content.Context
import androidx.core.app.NotificationCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequest
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/*
 * "Benachrichtigungen bei Empfehlungen von Freund:innen": a periodic WorkManager job (every 30
 * minutes, network required) that starts the Headless JS task "LoggeRythmInboxNotify". It shares
 * the release check's machinery (runHeadlessNotifyCheck: blocked-notification handling, run
 * reports, diagnostics outbox codes inbox-notify-failed / inbox-notify-blocked, backoff) but has
 * its own device-local switch (default off), cadence and notification channel ("Von Freund:innen").
 * The release check runs only twice a day, too rarely for something a friend just sent, so the
 * inbox check is its own work instead of piggybacking on it.
 */

internal object LoggeRythmInboxNotifySettings : LoggeRythmNotifySwitchPrefs(
  prefsName = "top.logge.loggerythm.player.inbox_notify",
  label = "inbox notification",
  schedule = { LoggeRythmInboxNotifyScheduler.schedule(it) },
  cancel = { LoggeRythmInboxNotifyScheduler.cancel(it) },
)

internal object LoggeRythmInboxNotifyScheduler {
  internal const val WORK_NAME = "top.logge.loggerythm.player.INBOX_NOTIFY"
  internal const val INTERVAL_MINUTES = 30L
  private const val FLEX_MINUTES = 10L
  private const val MIN_BACKOFF_MS = 15 * 60_000L

  /** KEEP: re-enabling does not push an already scheduled run further out. */
  fun schedule(context: Context) {
    val request = PeriodicWorkRequest.Builder(
      LoggeRythmInboxNotifyWorker::class.java,
      INTERVAL_MINUTES, TimeUnit.MINUTES,
      FLEX_MINUTES, TimeUnit.MINUTES,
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

internal object LoggeRythmInboxNotifyRuns : LoggeRythmNotifyRunRegistry("Inbox notify")

class LoggeRythmInboxNotifyWorker(
  appContext: Context,
  workerParameters: WorkerParameters,
) : Worker(appContext, workerParameters) {
  override fun doWork(): Result = runHeadlessNotifyCheck(applicationContext, runAttemptCount + 1, SPEC)

  companion object {
    internal const val TASK_KEY = "LoggeRythmInboxNotify"
    internal const val FAILURE_CODE = "inbox-notify-failed"
    internal const val BLOCKED_CODE = "inbox-notify-blocked"
    private const val TASK_TIMEOUT_MS = 50_000L

    private val SPEC = LoggeRythmNotifyCheckSpec(
      label = "Inbox notify",
      taskKey = TASK_KEY,
      failureCode = FAILURE_CODE,
      blockedCode = BLOCKED_CODE,
      switch = LoggeRythmInboxNotifySettings,
      runs = LoggeRythmInboxNotifyRuns,
      taskTimeoutMs = TASK_TIMEOUT_MS,
    )
  }
}

/** One notification per new inbox item on the "Von Freund:innen" channel, grouped if several. */
internal object LoggeRythmInboxNotifier {
  internal val CHANNEL = LoggeRythmNotifyChannel(
    id = "loggerythm.friend_items",
    groupKey = "top.logge.loggerythm.FRIEND_ITEMS",
    summaryId = 0x4C490000,
    idPrefix = "inbox",
    category = NotificationCompat.CATEGORY_SOCIAL,
    bigText = true,
  )

  fun post(context: Context, batch: LoggeRythmNotifyBatch): Int = postNotifyBatch(context, CHANNEL, batch)

  /**
   * Sign-out / account switch: the shown notifications belong to the departing account (their
   * mark-read link would run as the next one), so they go with it.
   */
  fun cancelForAccountBoundary(context: Context): Int = cancelNotifyChannel(context, CHANNEL)
}
