package top.logge.loggerythm.player

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import java.util.Calendar
import java.util.TimeZone
import org.json.JSONArray
import org.json.JSONObject

/**
 * Music alarm ("Musik-Wecker"): one alarm per device, set from the Now Playing sleep/alarm sheet.
 *
 * [config] is what the user picked; [enabled] arms it. A one-shot alarm (no weekdays) disarms
 * itself when it fires but keeps its config, so the sheet can re-arm it with one tap. A snooze is
 * a separate one-shot trigger that does not change the config.
 */
internal data class LoggeRythmAlarmConfig(
  val hour: Int,
  val minute: Int,
  /** ISO weekdays 1 = Monday .. 7 = Sunday; empty = once. */
  val weekdays: Set<Int>,
  /** A browse-tree container id the media service can resolve on its own (see [isValidSourceId]). */
  val sourceId: String,
  /** Localized label shown in the alarm notification; never used to resolve the source. */
  val sourceTitle: String,
  /** Play downloaded Lieblingstitel if [sourceId] cannot be played at fire time. */
  val offlineFallback: Boolean,
) {
  init {
    require(hour in 0..23) { "alarm-hour-invalid: $hour" }
    require(minute in 0..59) { "alarm-minute-invalid: $minute" }
    require(weekdays.all { it in 1..7 }) { "alarm-weekdays-invalid: $weekdays" }
    require(isValidSourceId(sourceId)) { "alarm-source-invalid: $sourceId" }
    require(sourceTitle.isNotBlank() && sourceTitle.length <= MAX_TITLE) {
      "alarm-source-title-invalid: length ${sourceTitle.length}"
    }
  }

  val repeats: Boolean get() = weekdays.isNotEmpty()

  fun toJson(): JSONObject = JSONObject()
    .put("hour", hour)
    .put("minute", minute)
    .put("weekdays", JSONArray(weekdays.sorted()))
    .put("sourceId", sourceId)
    .put("sourceTitle", sourceTitle)
    .put("offlineFallback", offlineFallback)

  companion object {
    const val LIKED_SOURCE_ID = "library:liked"
    const val MAX_TITLE = 120
    private val MIX_SOURCE_IDS = setOf("catalog:mix:weekly", "catalog:mix:chill", "catalog:mix:discover")
    private val PLAYLIST_SOURCE = Regex("^catalog:playlist:[A-Za-z0-9_-]{1,64}$")
    private val KEYS = setOf("hour", "minute", "weekdays", "sourceId", "sourceTitle", "offlineFallback")

    fun isValidSourceId(id: String): Boolean =
      id == LIKED_SOURCE_ID || id in MIX_SOURCE_IDS || PLAYLIST_SOURCE.matches(id)

    /** Strict parse: unknown keys, wrong types and out-of-range values all throw with the cause. */
    fun parse(json: String): LoggeRythmAlarmConfig {
      val obj = JSONObject(json)
      val keys = obj.keys().asSequence().toSet()
      require(keys == KEYS) { "alarm-config-keys-invalid: expected $KEYS, got $keys" }
      val weekdaysJson = obj.get("weekdays") as? JSONArray
        ?: throw IllegalArgumentException("alarm-weekdays-not-array")
      val weekdays = (0 until weekdaysJson.length()).map { index ->
        weekdaysJson.get(index) as? Int ?: throw IllegalArgumentException("alarm-weekday-not-int at $index")
      }
      require(weekdays.toSet().size == weekdays.size) { "alarm-weekdays-duplicate: $weekdays" }
      return LoggeRythmAlarmConfig(
        hour = obj.get("hour") as? Int ?: throw IllegalArgumentException("alarm-hour-not-int"),
        minute = obj.get("minute") as? Int ?: throw IllegalArgumentException("alarm-minute-not-int"),
        weekdays = weekdays.toSet(),
        sourceId = obj.get("sourceId") as? String ?: throw IllegalArgumentException("alarm-source-not-string"),
        sourceTitle = obj.get("sourceTitle") as? String
          ?: throw IllegalArgumentException("alarm-source-title-not-string"),
        offlineFallback = obj.get("offlineFallback") as? Boolean
          ?: throw IllegalArgumentException("alarm-offline-fallback-not-boolean"),
      )
    }
  }
}

internal object LoggeRythmAlarmSchedule {
  /** Calendar.DAY_OF_WEEK (Sunday = 1) -> ISO weekday (Monday = 1). */
  fun isoWeekday(calendarDayOfWeek: Int): Int = ((calendarDayOfWeek + 5) % 7) + 1

  /**
   * The first wall-clock [LoggeRythmAlarmConfig.hour]:[LoggeRythmAlarmConfig.minute] strictly after
   * [nowMs] in [zone] on an allowed weekday. Recomputed per day, so DST shifts keep the wall time.
   */
  fun nextTriggerMs(config: LoggeRythmAlarmConfig, nowMs: Long, zone: TimeZone): Long {
    val day = Calendar.getInstance(zone).apply { timeInMillis = nowMs }
    for (offset in 0..7) {
      val candidate = (day.clone() as Calendar).apply {
        add(Calendar.DAY_OF_MONTH, offset)
        set(Calendar.HOUR_OF_DAY, config.hour)
        set(Calendar.MINUTE, config.minute)
        set(Calendar.SECOND, 0)
        set(Calendar.MILLISECOND, 0)
      }
      if (candidate.timeInMillis <= nowMs) continue
      if (config.repeats && isoWeekday(candidate.get(Calendar.DAY_OF_WEEK)) !in config.weekdays) continue
      return candidate.timeInMillis
    }
    throw IllegalStateException("alarm-no-trigger-within-a-week: weekdays ${config.weekdays}")
  }

  /** Fade-in gain for progress [t] in 0..1: quadratic (perceptually even) from [floor] to 1. */
  fun fadeInGain(t: Double, floor: Float = FADE_FLOOR): Float {
    val clamped = t.coerceIn(0.0, 1.0)
    return (floor + (1f - floor) * (clamped * clamped).toFloat()).coerceIn(0f, 1f)
  }

  const val FADE_FLOOR = 0.02f
  const val FADE_IN_MS = 60_000L
  const val SNOOZE_MS = 10 * 60_000L
}

/** Plain SharedPreferences (no secrets: a time, weekdays and a public browse id). */
internal class LoggeRythmAlarmStore(context: Context) {
  private val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  data class State(val config: LoggeRythmAlarmConfig?, val enabled: Boolean, val snoozeAtMs: Long?)

  fun read(): State {
    val raw = prefs.getString(KEY_CONFIG, null)
    val config = raw?.let {
      try {
        LoggeRythmAlarmConfig.parse(it)
      } catch (error: Exception) {
        throw IllegalStateException("alarm-store-corrupt: ${error.message}", error)
      }
    }
    val snooze = prefs.getLong(KEY_SNOOZE_AT, 0L).takeIf { it > 0L }
    val enabled = prefs.getBoolean(KEY_ENABLED, false)
    check(!enabled || config != null) { "alarm-store-corrupt: enabled without config" }
    return State(config, enabled, snooze)
  }

  fun write(state: State) {
    val editor = prefs.edit().clear()
    state.config?.let { editor.putString(KEY_CONFIG, it.toJson().toString()) }
    editor.putBoolean(KEY_ENABLED, state.enabled)
    state.snoozeAtMs?.let { editor.putLong(KEY_SNOOZE_AT, it) }
    check(editor.commit()) { "alarm-store-write-failed" }
  }

  private companion object {
    const val PREFS = "loggerythm_music_alarm"
    const val KEY_CONFIG = "config"
    const val KEY_ENABLED = "enabled"
    const val KEY_SNOOZE_AT = "snoozeAtMs"
  }
}

/** Arms exactly one AlarmManager.setAlarmClock trigger (the earlier of snooze and next alarm). */
internal object LoggeRythmMusicAlarm {
  private const val TAG = "LoggeRythmAlarm"
  const val ACTION_FIRE = "top.logge.loggerythm.player.alarm.FIRE"
  private const val FIRE_REQUEST_CODE = 0x4C41

  fun nextTriggerMs(state: LoggeRythmAlarmStore.State, nowMs: Long): Long? {
    val alarm = state.config?.takeIf { state.enabled }
      ?.let { LoggeRythmAlarmSchedule.nextTriggerMs(it, nowMs, TimeZone.getDefault()) }
    return listOfNotNull(alarm, state.snoozeAtMs).minOrNull()
  }

  /** Re-arms the system alarm from the store. Throws if AlarmManager refuses. */
  fun sync(context: Context): LoggeRythmAlarmStore.State {
    val state = LoggeRythmAlarmStore(context).read()
    val alarmManager = context.getSystemService(AlarmManager::class.java)
      ?: throw IllegalStateException("alarm-manager-unavailable")
    val operation = firePendingIntent(context)
    val trigger = nextTriggerMs(state, System.currentTimeMillis())
    if (trigger == null) {
      alarmManager.cancel(operation)
      return state
    }
    alarmManager.setAlarmClock(
      AlarmManager.AlarmClockInfo(trigger, LoggeRythmSessionActivity.pendingIntent(context)),
      operation,
    )
    return state
  }

  fun set(context: Context, config: LoggeRythmAlarmConfig): LoggeRythmAlarmStore.State {
    LoggeRythmAlarmStore(context).write(LoggeRythmAlarmStore.State(config, enabled = true, snoozeAtMs = null))
    return sync(context)
  }

  fun disable(context: Context): LoggeRythmAlarmStore.State {
    val store = LoggeRythmAlarmStore(context)
    store.write(store.read().copy(enabled = false, snoozeAtMs = null))
    return sync(context)
  }

  /** The alarm's source belongs to the signed-in account: sign-out/switch removes it entirely. */
  fun clearForAccountBoundary(context: Context) {
    LoggeRythmAlarmStore(context).write(LoggeRythmAlarmStore.State(null, enabled = false, snoozeAtMs = null))
    sync(context)
  }

  fun snooze(context: Context, nowMs: Long = System.currentTimeMillis()): LoggeRythmAlarmStore.State {
    val store = LoggeRythmAlarmStore(context)
    store.write(store.read().copy(snoozeAtMs = nowMs + LoggeRythmAlarmSchedule.SNOOZE_MS))
    return sync(context)
  }

  /**
   * Bookkeeping when the trigger fires: consumes a due snooze or a one-shot alarm, re-arms the
   * next occurrence, and returns the config to ring with (null when nothing was armed).
   */
  fun consumeFire(context: Context, nowMs: Long = System.currentTimeMillis()): LoggeRythmAlarmConfig? {
    val store = LoggeRythmAlarmStore(context)
    val state = store.read()
    val config = state.config ?: return null.also { sync(context) }
    val snoozeDue = state.snoozeAtMs != null && state.snoozeAtMs <= nowMs + FIRE_TOLERANCE_MS
    if (!snoozeDue && !state.enabled) return null.also { sync(context) }
    val next = when {
      snoozeDue -> state.copy(snoozeAtMs = null)
      config.repeats -> state
      else -> state.copy(enabled = false)
    }
    store.write(next)
    sync(context)
    return config
  }

  fun statusJson(context: Context): String {
    val state = LoggeRythmAlarmStore(context).read()
    val now = System.currentTimeMillis()
    val nextAlarm = state.config?.takeIf { state.enabled }
      ?.let { LoggeRythmAlarmSchedule.nextTriggerMs(it, now, TimeZone.getDefault()) }
    return JSONObject()
      .put("config", state.config?.toJson() ?: JSONObject.NULL)
      .put("enabled", state.enabled)
      .put("nextTriggerAtMs", nextAlarm ?: JSONObject.NULL)
      .put("snoozeUntilMs", state.snoozeAtMs ?: JSONObject.NULL)
      .put("notificationsEnabled", NotificationManagerCompat.from(context).areNotificationsEnabled())
      .toString()
  }

  private fun firePendingIntent(context: Context): PendingIntent = PendingIntent.getBroadcast(
    context,
    FIRE_REQUEST_CODE,
    Intent(context, LoggeRythmAlarmReceiver::class.java).setAction(ACTION_FIRE),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
  )

  fun recordFailure(context: Context, code: String, detail: Map<String, Any?>) {
    Log.e(TAG, "[$code] $detail")
    // The outbox accepts only short single-line strings; error messages can be multi-line.
    val clean = detail.mapValues { (_, value) ->
      if (value is String) value.replace(Regex("\\s+"), " ").take(200) else value
    }
    LoggeRythmTransitionDiagnostics.process(context).record(LoggeRythmDiagnosticsKind.ALARM, code, clean)
  }

  /** A snooze set a few seconds early by AlarmManager batching still counts as due. */
  private const val FIRE_TOLERANCE_MS = 60_000L
}

/**
 * Receives the AlarmManager trigger and every event after which the trigger must be re-armed
 * (reboot, app update, clock or time zone change). Not exported: system broadcasts reach it via
 * the manifest filters and only the app's own PendingIntent can send FIRE.
 */
class LoggeRythmAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      LoggeRythmMusicAlarm.ACTION_FIRE -> fire(context)
      Intent.ACTION_BOOT_COMPLETED,
      Intent.ACTION_MY_PACKAGE_REPLACED,
      Intent.ACTION_TIME_CHANGED,
      Intent.ACTION_TIMEZONE_CHANGED,
      -> resync(context, intent.action!!)
      else -> throw IllegalArgumentException("alarm-receiver-unexpected-action: ${intent.action}")
    }
  }

  private fun resync(context: Context, action: String) {
    try {
      LoggeRythmMusicAlarm.sync(context)
    } catch (error: Exception) {
      LoggeRythmMusicAlarm.recordFailure(
        context,
        "alarm-reschedule-failed",
        mapOf("trigger" to action.substringAfterLast('.'), "error" to describe(error)),
      )
      throw error
    }
  }

  private fun fire(context: Context) {
    val config = try {
      LoggeRythmMusicAlarm.consumeFire(context)
    } catch (error: Exception) {
      LoggeRythmMusicAlarm.recordFailure(context, "alarm-fire-bookkeeping-failed", mapOf("error" to describe(error)))
      // Still ring (system alarm sound): a broken store must not let the user oversleep.
      LoggeRythmAlarmService.start(context, configJson = null, bookkeepingError = describe(error))
      return
    }
    if (config == null) {
      LoggeRythmMusicAlarm.recordFailure(context, "alarm-fired-while-disarmed", emptyMap())
      return
    }
    LoggeRythmAlarmService.start(context, configJson = config.toJson().toString(), bookkeepingError = null)
  }

  private fun describe(error: Throwable): String =
    (error.message ?: error.javaClass.simpleName).take(MAX_DETAIL)

  private companion object {
    const val MAX_DETAIL = 200
  }
}
