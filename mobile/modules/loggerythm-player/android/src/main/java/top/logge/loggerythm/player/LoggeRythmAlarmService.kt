package top.logge.loggerythm.player

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.util.concurrent.CompletableFuture

/**
 * Rings the music alarm. Started in the foreground by [LoggeRythmAlarmReceiver] when the
 * AlarmManager.setAlarmClock trigger fires (an exempt background start), it shows the alarm
 * notification (full-screen capable, Schlummern / Aus) and asks the media service to play the
 * chosen source with a 60 s fade-in.
 *
 * If the source cannot be played, nothing is substituted silently: the downloaded Lieblingstitel
 * play only when the user ticked "Offline-Ersatz"; otherwise the notification names the error and
 * the system alarm sound rings so the user still wakes up. Every failure is recorded in the client
 * diagnostics outbox.
 *
 * A too-quiet device is raised to the alarm volume floor (STREAM_MUSIC, see
 * [LoggeRythmAlarmSchedule.raisedMusicVolume]) for the ring and put back on Schlummern / Aus; the
 * mixer fade-in runs on top. Before the first unlock after a reboot ([startLocked]) the music
 * cannot load at all, so only the system alarm sound rings and the notification says why.
 */
class LoggeRythmAlarmService : Service() {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var ringtone: MediaPlayer? = null
  private var wakeLock: PowerManager.WakeLock? = null
  private var sourceTitle: String = ""
  private var generation = 0
  /** Set once the media service was asked to play: only then does Schlummern / Aus stop it. */
  private var musicRequested = false
  /** STREAM_MUSIC index before the alarm raised it, and the index it was raised to. */
  private var volumeRestore: Pair<Int, Int>? = null
  private val ringtoneTimeout = Runnable { stopRingtone() }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_RING -> ring(
        configJson = intent.getStringExtra(EXTRA_CONFIG),
        bookkeepingError = intent.getStringExtra(EXTRA_BOOKKEEPING_ERROR),
      )
      ACTION_RING_LOCKED -> ringLocked(
        sourceTitle = intent.getStringExtra(EXTRA_SOURCE_TITLE)
          ?: throw IllegalArgumentException("alarm-ring-locked-without-title"),
      )
      ACTION_SNOOZE -> finish(snooze = true)
      ACTION_DISMISS -> finish(snooze = false)
      else -> {
        // A restart without intent (START_NOT_STICKY makes this unexpected) has nothing to ring.
        LoggeRythmMusicAlarm.recordFailure(this, "alarm-service-unexpected-start", mapOf("action" to intent?.action))
        stopSelf(startId)
      }
    }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    generation++
    stopRingtone()
    restoreMusicVolume()
    releaseWakeLock()
    super.onDestroy()
  }

  private fun ring(configJson: String?, bookkeepingError: String?) {
    generation++
    val ticket = generation
    ensureChannel()
    acquireWakeLock()
    val config = try {
      configJson?.let(LoggeRythmAlarmConfig::parse)
    } catch (error: Exception) {
      LoggeRythmMusicAlarm.recordFailure(this, "alarm-config-unreadable", mapOf("error" to describe(error)))
      null
    }
    if (config == null) {
      sourceTitle = getString(R.string.loggerythm_alarm_title_fallback)
      startInForeground(
        getString(
          R.string.loggerythm_alarm_text_broken,
          bookkeepingError ?: getString(R.string.loggerythm_alarm_error_unknown),
        ),
      )
      startRingtone()
      return
    }
    sourceTitle = config.sourceTitle
    startInForeground(getString(R.string.loggerythm_alarm_text_loading, config.sourceTitle))
    val sourceKind = config.sourceId.substringBeforeLast(':')
    raiseMusicVolumeFloor()
    musicRequested = true
    val future: CompletableFuture<LoggeRythmAlarmPlayResult> = try {
      LoggeRythmVoiceBridge.playAlarmSource(this, config.sourceId, config.offlineFallback)
    } catch (error: Exception) {
      CompletableFuture<LoggeRythmAlarmPlayResult>().apply { completeExceptionally(error) }
    }
    future.whenComplete { result, error ->
      mainHandler.post {
        if (ticket != generation) return@post
        if (error != null) {
          val cause = describe(error.cause ?: error)
          LoggeRythmMusicAlarm.recordFailure(
            this,
            "alarm-source-failed",
            mapOf(
              "source_kind" to sourceKind,
              "offline_fallback" to config.offlineFallback,
              "error" to cause,
            ),
          )
          notifyText(getString(R.string.loggerythm_alarm_text_failed, config.sourceTitle, cause))
          startRingtone()
          return@post
        }
        val primaryFailure = result.primaryFailure
        if (primaryFailure != null) {
          LoggeRythmMusicAlarm.recordFailure(
            this,
            "alarm-offline-fallback-used",
            mapOf("source_kind" to sourceKind, "error" to primaryFailure.take(MAX_DETAIL)),
          )
          notifyText(getString(R.string.loggerythm_alarm_text_offline, config.sourceTitle, primaryFailure))
        } else {
          notifyText(getString(R.string.loggerythm_alarm_text_playing, config.sourceTitle))
        }
      }
    }
  }

  /** Before the first unlock: no media service, no browse tree — the system alarm sound rings. */
  private fun ringLocked(sourceTitle: String) {
    generation++
    ensureChannel()
    acquireWakeLock()
    this.sourceTitle = sourceTitle
    startInForeground(getString(R.string.loggerythm_alarm_text_locked, sourceTitle))
    startRingtone()
  }

  private fun finish(snooze: Boolean) {
    generation++
    stopRingtone()
    try {
      if (snooze) LoggeRythmMusicAlarm.snooze(this)
    } catch (error: Exception) {
      LoggeRythmMusicAlarm.recordFailure(this, "alarm-snooze-failed", mapOf("error" to describe(error)))
      notifyText(getString(R.string.loggerythm_alarm_text_snooze_failed, describe(error)))
      return
    }
    if (musicRequested) {
      musicRequested = false
      LoggeRythmVoiceBridge.stopAlarmPlayback(this).whenComplete { _, error ->
        if (error != null) {
          LoggeRythmMusicAlarm.recordFailure(
            this,
            "alarm-stop-playback-failed",
            mapOf("snooze" to snooze, "error" to describe(error.cause ?: error)),
          )
        }
      }
    }
    restoreMusicVolume()
    stopForeground(STOP_FOREGROUND_REMOVE)
    releaseWakeLock()
    stopSelf()
  }

  private fun startInForeground(text: String) {
    val notification = buildNotification(text)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
  }

  private fun notifyText(text: String) {
    val manager = getSystemService(NotificationManager::class.java)
      ?: throw IllegalStateException("alarm-notification-manager-unavailable")
    manager.notify(NOTIFICATION_ID, buildNotification(text))
  }

  private fun buildNotification(text: String): Notification {
    val contentIntent = LoggeRythmSessionActivity.pendingIntent(this)
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_loggerythm_widget_music_note)
      .setContentTitle(getString(R.string.loggerythm_alarm_title, sourceTitle))
      .setContentText(text)
      .setStyle(NotificationCompat.BigTextStyle().bigText(text))
      .setCategory(NotificationCompat.CATEGORY_ALARM)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setContentIntent(contentIntent)
      .setFullScreenIntent(contentIntent, true)
      .addAction(0, getString(R.string.loggerythm_alarm_action_snooze), actionIntent(ACTION_SNOOZE))
      .addAction(0, getString(R.string.loggerythm_alarm_action_dismiss), actionIntent(ACTION_DISMISS))
      .build()
  }

  private fun actionIntent(action: String): PendingIntent = PendingIntent.getService(
    this,
    action.hashCode(),
    Intent(this, LoggeRythmAlarmService::class.java).setAction(action),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
  )

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(NotificationManager::class.java)
      ?: throw IllegalStateException("alarm-notification-manager-unavailable")
    val channel = NotificationChannel(
      CHANNEL_ID,
      getString(R.string.loggerythm_alarm_channel),
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      description = getString(R.string.loggerythm_alarm_channel_description)
      setSound(null, null) // the alarm sound is the music, or the explicit ringtone below
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    manager.createNotificationChannel(channel)
  }

  /** The system alarm sound, looping on the alarm stream, for at most [RINGTONE_MAX_MS]. */
  private fun startRingtone() {
    if (ringtone != null) return
    try {
      val uri = RingtoneManager.getActualDefaultRingtoneUri(this, RingtoneManager.TYPE_ALARM)
        ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
        ?: throw IllegalStateException("alarm-no-system-alarm-sound")
      ringtone = MediaPlayer().apply {
        setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build(),
        )
        setDataSource(this@LoggeRythmAlarmService, uri)
        isLooping = true
        prepare()
        start()
      }
      mainHandler.postDelayed(ringtoneTimeout, RINGTONE_MAX_MS)
    } catch (error: Exception) {
      ringtone?.release()
      ringtone = null
      LoggeRythmMusicAlarm.recordFailure(this, "alarm-ringtone-failed", mapOf("error" to describe(error)))
      notifyText(getString(R.string.loggerythm_alarm_text_ringtone_failed, describe(error)))
    }
  }

  private fun stopRingtone() {
    mainHandler.removeCallbacks(ringtoneTimeout)
    ringtone?.let { player ->
      runCatching { player.stop() }
      player.release()
    }
    ringtone = null
  }

  /**
   * Raises STREAM_MUSIC to the alarm floor when the device is quieter, so a phone left near mute
   * still wakes the user. A refused change is recorded and shown; the alarm still rings.
   */
  private fun raiseMusicVolumeFloor() {
    if (volumeRestore != null) return // a second ring before Aus keeps the original level
    val audio = getSystemService(AudioManager::class.java)
      ?: throw IllegalStateException("alarm-audio-manager-unavailable")
    if (audio.isVolumeFixed) return // no adjustable volume on this device (e.g. fixed line out)
    val current = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
    val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
    val raised = LoggeRythmAlarmSchedule.raisedMusicVolume(current, max) ?: return
    try {
      audio.setStreamVolume(AudioManager.STREAM_MUSIC, raised, 0)
    } catch (error: SecurityException) {
      LoggeRythmMusicAlarm.recordFailure(
        this,
        "alarm-volume-raise-failed",
        mapOf("current" to current, "max" to max, "error" to describe(error)),
      )
      notifyText(getString(R.string.loggerythm_alarm_text_volume_failed, describe(error)))
      return
    }
    volumeRestore = current to raised
  }

  /** Puts the music volume back, unless the user changed it while the alarm rang. */
  private fun restoreMusicVolume() {
    val (previous, raised) = volumeRestore ?: return
    volumeRestore = null
    val audio = getSystemService(AudioManager::class.java)
      ?: throw IllegalStateException("alarm-audio-manager-unavailable")
    if (audio.getStreamVolume(AudioManager.STREAM_MUSIC) != raised) return
    audio.setStreamVolume(AudioManager.STREAM_MUSIC, previous, 0)
  }

  private fun acquireWakeLock() {
    if (wakeLock?.isHeld == true) return
    val power = getSystemService(PowerManager::class.java)
      ?: throw IllegalStateException("alarm-power-manager-unavailable")
    wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LoggeRythm:MusicAlarm").apply {
      acquire(WAKE_LOCK_MS)
    }
  }

  private fun releaseWakeLock() {
    wakeLock?.takeIf { it.isHeld }?.release()
    wakeLock = null
  }

  private fun describe(error: Throwable): String =
    (error.message ?: error.javaClass.simpleName).take(MAX_DETAIL)

  companion object {
    private const val ACTION_RING = "top.logge.loggerythm.player.alarm.RING"
    private const val ACTION_RING_LOCKED = "top.logge.loggerythm.player.alarm.RING_LOCKED"
    private const val ACTION_SNOOZE = "top.logge.loggerythm.player.alarm.SNOOZE"
    private const val ACTION_DISMISS = "top.logge.loggerythm.player.alarm.DISMISS"
    private const val EXTRA_CONFIG = "config"
    private const val EXTRA_BOOKKEEPING_ERROR = "bookkeepingError"
    private const val EXTRA_SOURCE_TITLE = "sourceTitle"
    private const val CHANNEL_ID = "loggerythm_music_alarm"
    private const val NOTIFICATION_ID = 0x4C57
    private const val RINGTONE_MAX_MS = 10 * 60_000L
    private const val WAKE_LOCK_MS = 2 * 60_000L
    private const val MAX_DETAIL = 200

    internal fun start(context: Context, configJson: String?, bookkeepingError: String?) {
      val intent = Intent(context, LoggeRythmAlarmService::class.java)
        .setAction(ACTION_RING)
        .putExtra(EXTRA_CONFIG, configJson)
        .putExtra(EXTRA_BOOKKEEPING_ERROR, bookkeepingError)
      ContextCompat.startForegroundService(context, intent)
    }

    /** The alarm fired before the first unlock after a reboot (see the class docs). */
    internal fun startLocked(context: Context, sourceTitle: String) {
      val intent = Intent(context, LoggeRythmAlarmService::class.java)
        .setAction(ACTION_RING_LOCKED)
        .putExtra(EXTRA_SOURCE_TITLE, sourceTitle)
      ContextCompat.startForegroundService(context, intent)
    }
  }
}

/** What the media service started for an alarm. */
internal data class LoggeRythmAlarmPlayResult(
  val queuedCount: Int,
  /** Non-null when the chosen source failed and the downloaded Lieblingstitel play instead. */
  val primaryFailure: String?,
)
