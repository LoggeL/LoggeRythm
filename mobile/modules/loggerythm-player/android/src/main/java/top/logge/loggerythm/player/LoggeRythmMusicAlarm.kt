package top.logge.loggerythm.player

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.os.Build
import android.os.UserManager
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

  /**
   * The STREAM_MUSIC index the alarm raises a too-quiet device to ([VOLUME_FLOOR_FRACTION] of
   * [maxIndex], rounded up), or null when [currentIndex] is already at or above it.
   */
  fun raisedMusicVolume(currentIndex: Int, maxIndex: Int): Int? {
    require(maxIndex > 0) { "alarm-volume-max-invalid: $maxIndex" }
    require(currentIndex in 0..maxIndex) { "alarm-volume-current-invalid: $currentIndex of $maxIndex" }
    val floor = Math.ceil(maxIndex * VOLUME_FLOOR_FRACTION).toInt().coerceIn(1, maxIndex)
    return floor.takeIf { currentIndex < it }
  }

  const val VOLUME_FLOOR_FRACTION = 0.4
  const val FADE_FLOOR = 0.02f
  const val FADE_IN_MS = 60_000L
  const val SNOOZE_MS = 10 * 60_000L
}

/** What [LoggeRythmAlarmPlayback] may touch in the media service (its player, mixer, auto-resume). */
internal interface LoggeRythmAlarmPlaybackHost {
  fun currentMediaId(): String?
  /** Playing, or set to start as soon as it has buffered. */
  fun wantsToPlay(): Boolean
  fun pause()
  fun cancelOutputFade()
  fun cancelAutoResume(reason: String)
}

/**
 * The media service's alarm playback ownership. The alarm owns playback only while its own queue
 * (media ids under [MEDIA_ID_PREFIX]) is current: once the listener replaced it (app, Assistant,
 * car), Schlummern / Aus must leave that music alone. A start that failed for good silences the
 * alarm queue, so a stream that finishes buffering later cannot play on top of the ringtone.
 * Main thread only.
 */
internal class LoggeRythmAlarmPlayback(private val host: LoggeRythmAlarmPlaybackHost) {
  private var active = false

  fun ownsPlayback(): Boolean = active && host.currentMediaId()?.startsWith(MEDIA_ID_PREFIX) == true

  /** The alarm queue was installed and asked to play. */
  fun queueStarted() {
    active = true
  }

  /** Schlummern / Aus. Returns whether the alarm still owned playback (and was silenced). */
  fun stop(): Boolean = release("alarm-stopped")

  /** The alarm could not start (and no fallback follows). Returns whether its queue was silenced. */
  fun startFailed(): Boolean = release("alarm-start-failed")

  private fun release(reason: String): Boolean {
    val owned = ownsPlayback()
    active = false
    // The output fade only ever belongs to the alarm: whatever plays now gets full gain.
    host.cancelOutputFade()
    if (!owned) return false
    // The alarm's queue may sit in a noisy pause: headphones must not restart it.
    host.cancelAutoResume(reason)
    if (host.wantsToPlay()) host.pause()
    return true
  }

  companion object {
    const val MEDIA_ID_PREFIX = "alarm:"
  }
}

/**
 * "Offline-Ersatz": the downloaded Lieblingstitel, resolved from the installed browse tree only
 * (never a network source).
 *
 * An online-published tree has the `library:liked` node: its downloaded (file) leaves play. A tree
 * published while offline holds only `library:downloads`; then the downloaded leaves whose track id
 * is in the account's persisted liked snapshot (synced by the app, plus not-yet-uploaded heart
 * toggles) play, once per track. Every miss throws with the specific cause.
 */
internal object LoggeRythmAlarmOfflineSelection {
  const val DOWNLOADS_ID = "library:downloads"

  fun select(
    tree: RuntimeBrowseTree,
    likedTrackIds: Set<String>?,
    pendingFavorites: Map<String, Boolean>,
    trackIdOf: (PlayerItemSpec) -> String,
  ): List<String> {
    val likedNode = tree.nodes[LoggeRythmAlarmConfig.LIKED_SOURCE_ID]
    // In a paged library only the first range is inline. Resolve the whole
    // downloaded selection from the account's liked snapshot in that case.
    val ids = if (likedNode != null && likedNode.childIds.firstOrNull() != "liked-page:first") {
      likedNode.childIds.filter { id -> tree.nodes[id]?.source?.isDownloaded() == true }
    } else {
      val downloads = tree.nodes[DOWNLOADS_ID]
        ?: throw LoggeRythmVoiceException(LoggeRythmVoiceErrorCode.NOTHING_TO_PLAY, "alarm-offline-no-downloads")
      val known = likedTrackIds
        ?: throw LoggeRythmVoiceException(LoggeRythmVoiceErrorCode.NOTHING_TO_PLAY, "alarm-offline-liked-ids-unknown")
      val liked = known + pendingFavorites.filterValues { it }.keys - pendingFavorites.filterValues { !it }.keys
      val seenTracks = mutableSetOf<String>()
      downloadedLeaves(tree, downloads).filter { (_, source) ->
        val trackId = trackIdOf(source)
        trackId in liked && seenTracks.add(trackId)
      }.map { (id, _) -> id }
    }
    if (ids.isEmpty()) {
      throw LoggeRythmVoiceException(LoggeRythmVoiceErrorCode.NOTHING_TO_PLAY, "alarm-offline-no-downloaded-liked-songs")
    }
    return ids
  }

  /** Depth-first, in published order. */
  private fun downloadedLeaves(tree: RuntimeBrowseTree, container: RuntimeBrowseNode): List<Pair<String, PlayerItemSpec>> =
    container.childIds.flatMap { id ->
      val node = tree.nodes[id] ?: return@flatMap emptyList()
      val source = node.source
      when {
        source == null -> downloadedLeaves(tree, node)
        source.isDownloaded() -> listOf(id to source)
        else -> emptyList()
      }
    }

  private fun PlayerItemSpec.isDownloaded(): Boolean = url.startsWith("file:")
}

/**
 * Plain SharedPreferences (no secrets: a time, weekdays and a public browse id) in device-protected
 * storage, so the alarm can be re-armed on LOCKED_BOOT_COMPLETED and rung before the first unlock
 * after a reboot. Values from the old credential-protected file move over once, while unlocked.
 */
internal class LoggeRythmAlarmStore(context: Context) {
  private val prefs = deviceProtectedPrefs(context)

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

  companion object {
    private const val PREFS = "loggerythm_music_alarm"
    private const val KEY_CONFIG = "config"
    private const val KEY_ENABLED = "enabled"
    private const val KEY_SNOOZE_AT = "snoozeAtMs"

    /** Bookkeeping that must survive [write]'s clear(): migration marker and locked diagnostics. */
    private const val META_PREFS = "loggerythm_music_alarm_meta"
    private const val KEY_MIGRATED = "migratedToDeviceProtected"
    private const val KEY_PENDING_DIAGNOSTICS = "pendingDiagnostics"
    private const val KEY_DROPPED_DIAGNOSTICS = "droppedDiagnostics"
    private const val MAX_PENDING_DIAGNOSTICS = 20
    private val lock = Any()

    private fun deviceStorage(context: Context): Context =
      context.applicationContext.createDeviceProtectedStorageContext()

    private fun meta(context: Context): SharedPreferences =
      deviceStorage(context).getSharedPreferences(META_PREFS, Context.MODE_PRIVATE)

    /** Whether the one-time move to device-protected storage ran (readable while locked). */
    fun isMigrated(context: Context): Boolean = synchronized(lock) { meta(context).getBoolean(KEY_MIGRATED, false) }

    private fun deviceProtectedPrefs(context: Context): SharedPreferences = synchronized(lock) {
      val device = deviceStorage(context)
      val meta = meta(context)
      if (!meta.getBoolean(KEY_MIGRATED, false)) {
        // Locked, the old credential-protected file is unreadable: an empty store would silently
        // drop the user's alarm, so this throws until the first unlock (BOOT_COMPLETED) migrates.
        check(LoggeRythmMusicAlarm.isUserUnlocked(context)) {
          "alarm-store-not-migrated-while-locked: the alarm moves to device storage after the first unlock"
        }
        check(device.moveSharedPreferencesFrom(context.applicationContext, PREFS)) {
          "alarm-store-migration-failed: could not move $PREFS to device-protected storage"
        }
        check(meta.edit().putBoolean(KEY_MIGRATED, true).commit()) { "alarm-store-migration-marker-write-failed" }
      }
      device.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    }

    /**
     * Diagnostics recorded while the user is still locked: the outbox lives in credential-protected
     * storage, so they wait here (bounded; drops are counted) until [drainLockedDiagnostics].
     */
    fun queueLockedDiagnostic(context: Context, code: String, detail: Map<String, Any?>) = synchronized(lock) {
      val prefs = meta(context)
      val pending = JSONArray(prefs.getString(KEY_PENDING_DIAGNOSTICS, "[]"))
      val editor = prefs.edit()
      if (pending.length() >= MAX_PENDING_DIAGNOSTICS) {
        editor.putInt(KEY_DROPPED_DIAGNOSTICS, prefs.getInt(KEY_DROPPED_DIAGNOSTICS, 0) + 1)
      } else {
        val detailJson = JSONObject()
        detail.forEach { (key, value) -> if (value != null) detailJson.put(key, value) }
        pending.put(JSONObject().put("code", code).put("detail", detailJson))
        editor.putString(KEY_PENDING_DIAGNOSTICS, pending.toString())
      }
      check(editor.commit()) { "alarm-locked-diagnostics-write-failed" }
    }

    /** Hands the queued locked-state diagnostics to [sink] and clears them (only once all went through). */
    fun drainLockedDiagnostics(context: Context, sink: (code: String, detail: Map<String, Any?>) -> Unit) =
      synchronized(lock) {
        val prefs = meta(context)
        val raw = prefs.getString(KEY_PENDING_DIAGNOSTICS, null)
        val dropped = prefs.getInt(KEY_DROPPED_DIAGNOSTICS, 0)
        if (raw == null && dropped == 0) return@synchronized
        val pending = JSONArray(raw ?: "[]")
        for (index in 0 until pending.length()) {
          val event = pending.getJSONObject(index)
          val detailJson = event.getJSONObject("detail")
          val detail = detailJson.keys().asSequence().associateWith { detailJson.get(it) }
          sink(event.getString("code"), detail + ("recorded_while_locked" to true))
        }
        if (dropped > 0) sink("alarm-locked-diagnostics-dropped", mapOf("dropped" to dropped))
        check(prefs.edit().remove(KEY_PENDING_DIAGNOSTICS).remove(KEY_DROPPED_DIAGNOSTICS).commit()) {
          "alarm-locked-diagnostics-clear-failed"
        }
      }
  }
}

/** Decisions of [LoggeRythmAlarmReceiver] around a reboot, kept pure for tests. */
internal object LoggeRythmAlarmBootPolicy {
  enum class Resync {
    /** Re-arm from the store. */
    SYNC,

    /**
     * Locked, and the store was never moved to device storage: no alarm can be armed yet. An alarm
     * is only armed by [LoggeRythmMusicAlarm.set] (or an app update's resync) while unlocked, and
     * that moves the store first; a never-migrated store (fresh install, cleared data, alarm UI
     * never opened) therefore holds nothing to ring. BOOT_COMPLETED after the first unlock
     * migrates and re-arms.
     */
    NOTHING_ARMED_BEFORE_MIGRATION,
  }

  fun resync(unlocked: Boolean, storeMigrated: Boolean): Resync =
    if (!unlocked && !storeMigrated) Resync.NOTHING_ARMED_BEFORE_MIGRATION else Resync.SYNC

  /**
   * A failed resync is recorded either way. Only LOCKED_BOOT_COMPLETED does not rethrow: crashing
   * the process before the first unlock helps nobody, and BOOT_COMPLETED right after the unlock
   * retries (and rethrows if the failure persists).
   */
  fun rethrowsResyncFailure(action: String): Boolean = action != Intent.ACTION_LOCKED_BOOT_COMPLETED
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

  /** False only between a reboot and the first unlock (credential-protected storage unavailable). */
  fun isUserUnlocked(context: Context): Boolean {
    val users = context.getSystemService(UserManager::class.java)
      ?: throw IllegalStateException("alarm-user-manager-unavailable")
    return users.isUserUnlocked
  }

  private fun alarmManager(context: Context): AlarmManager =
    context.getSystemService(AlarmManager::class.java) ?: throw IllegalStateException("alarm-manager-unavailable")

  /**
   * setAlarmClock is an exact alarm: from Android 12 it needs SCHEDULE_EXACT_ALARM (API 31-32, user
   * revocable under "Alarms & reminders") or USE_EXACT_ALARM (API 33+, granted at install).
   */
  private fun requireExactAlarmPermission(alarmManager: AlarmManager) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !alarmManager.canScheduleExactAlarms()) {
      throw IllegalStateException(
        "$EXACT_PERMISSION_MISSING: Android does not allow exact alarms for LoggeRythm " +
          "(Settings > Apps > LoggeRythm > Alarms & reminders)",
      )
    }
  }

  /** Re-arms the system alarm from the store. Throws if AlarmManager refuses. */
  fun sync(context: Context): LoggeRythmAlarmStore.State {
    if (isUserUnlocked(context)) flushLockedDiagnostics(context)
    val state = LoggeRythmAlarmStore(context).read()
    val alarmManager = alarmManager(context)
    val operation = firePendingIntent(context)
    val trigger = nextTriggerMs(state, System.currentTimeMillis())
    if (trigger == null) {
      alarmManager.cancel(operation)
      return state
    }
    requireExactAlarmPermission(alarmManager)
    alarmManager.setAlarmClock(
      AlarmManager.AlarmClockInfo(trigger, LoggeRythmSessionActivity.pendingIntent(context)),
      operation,
    )
    return state
  }

  fun set(context: Context, config: LoggeRythmAlarmConfig): LoggeRythmAlarmStore.State {
    // Checked before the write, so a refused alarm is never stored (and shown) as armed.
    requireExactAlarmPermission(alarmManager(context))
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
    requireExactAlarmPermission(alarmManager(context))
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
    if (!isUserUnlocked(context)) {
      // The outbox (and its upload worker) live in credential-protected storage: queue until unlock.
      LoggeRythmAlarmStore.queueLockedDiagnostic(context, code, clean)
      return
    }
    flushLockedDiagnostics(context)
    LoggeRythmTransitionDiagnostics.process(context).record(LoggeRythmDiagnosticsKind.ALARM, code, clean)
  }

  /** Records what happened before the first unlock; runs on every sync/record once unlocked. */
  private fun flushLockedDiagnostics(context: Context) {
    LoggeRythmAlarmStore.drainLockedDiagnostics(context) { code, detail ->
      LoggeRythmTransitionDiagnostics.process(context).record(LoggeRythmDiagnosticsKind.ALARM, code, detail)
    }
  }

  const val EXACT_PERMISSION_MISSING = "alarm-exact-permission-missing"

  /** A snooze set a few seconds early by AlarmManager batching still counts as due. */
  private const val FIRE_TOLERANCE_MS = 60_000L
}

/**
 * Receives the AlarmManager trigger and every event after which the trigger must be re-armed
 * (reboot, app update, clock or time zone change). Not exported: system broadcasts reach it via
 * the manifest filters and only the app's own PendingIntent can send FIRE. Direct-boot aware:
 * LOCKED_BOOT_COMPLETED re-arms the alarm before the first unlock, and a FIRE while still locked
 * rings the system alarm sound (see [LoggeRythmAlarmService.startLocked]).
 */
class LoggeRythmAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      LoggeRythmMusicAlarm.ACTION_FIRE -> fire(context)
      Intent.ACTION_LOCKED_BOOT_COMPLETED,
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
      val plan = LoggeRythmAlarmBootPolicy.resync(
        unlocked = LoggeRythmMusicAlarm.isUserUnlocked(context),
        storeMigrated = LoggeRythmAlarmStore.isMigrated(context),
      )
      when (plan) {
        LoggeRythmAlarmBootPolicy.Resync.NOTHING_ARMED_BEFORE_MIGRATION -> return
        LoggeRythmAlarmBootPolicy.Resync.SYNC -> LoggeRythmMusicAlarm.sync(context)
      }
    } catch (error: Exception) {
      LoggeRythmMusicAlarm.recordFailure(
        context,
        "alarm-reschedule-failed",
        mapOf("trigger" to action.substringAfterLast('.'), "error" to describe(error)),
      )
      if (LoggeRythmAlarmBootPolicy.rethrowsResyncFailure(action)) throw error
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
    if (!LoggeRythmMusicAlarm.isUserUnlocked(context)) {
      // Before the first unlock after a reboot the media service, the browse tree, downloads and
      // credentials are all in credential-protected storage: ring the system alarm sound and say why.
      LoggeRythmMusicAlarm.recordFailure(
        context,
        "alarm-fired-before-unlock",
        mapOf("source_kind" to config.sourceId.substringBeforeLast(':')),
      )
      LoggeRythmAlarmService.startLocked(context, sourceTitle = config.sourceTitle)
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
