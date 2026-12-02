package top.logge.loggerythm.player

import android.app.UiModeManager
import android.content.Context
import android.content.res.Configuration
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.util.Log

internal data class LoggeRythmSoundRouteState(
  val perDevice: Boolean,
  val route: LoggeRythmOutputRoute,
  val hasOwnProfile: Boolean,
  /** Why the remembered profiles could not be read or applied; null when everything applied. */
  val error: String?,
)

/** In-process bridge: the service reports route/profile switches to the React Native module. */
internal object LoggeRythmSoundProfileEventBridge {
  private val lock = Any()
  private var listener: ((LoggeRythmSoundRouteState) -> Unit)? = null

  fun attach(callback: (LoggeRythmSoundRouteState) -> Unit) = synchronized(lock) {
    listener = callback
  }

  fun detach(callback: (LoggeRythmSoundRouteState) -> Unit) = synchronized(lock) {
    if (listener === callback) listener = null
  }

  fun emit(state: LoggeRythmSoundRouteState) {
    synchronized(lock) { listener }?.invoke(state)
  }
}

/**
 * Remembers equalizer and bass boost per audio output route ("Klang pro Ausgabegerät") and
 * switches the [effects] when the media route changes. Lives in the playback service, persists in
 * plain SharedPreferences (device settings, no account data, no secret), so it works with no
 * React context, e.g. during Android Auto or a notification-only session.
 *
 * Main thread only. Failures are logged, kept in [LoggeRythmSoundRouteState.error] for the sound
 * sheet and emitted; a user write that cannot be persisted throws to the caller.
 */
internal class LoggeRythmSoundRouteManager(
  context: Context,
  private val handler: Handler,
  private val effects: LoggeRythmAudioEffectsController,
) {
  private val appContext = context.applicationContext
  private val audioManager = appContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    ?: throw LoggeRythmAudioEffectException("audio-manager-unavailable")
  private val uiModeManager = appContext.getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
    ?: throw LoggeRythmAudioEffectException("ui-mode-manager-unavailable")
  private val mediaAttributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_MEDIA)
    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
    .build()

  private var store: LoggeRythmSoundProfileStore = LoggeRythmSoundProfileStore.INITIAL
  private var route: LoggeRythmOutputRoute = LoggeRythmOutputRoutes.SPEAKER
  private var error: String? = null
  private var started = false

  /**
   * Output devices that were just added, for the auto-resume controller. Shares this manager's
   * single AudioDeviceCallback instead of registering a second one. Note that registering the
   * callback reports every present device once.
   */
  var onOutputDevicesAdded: ((List<LoggeRythmAutoResumeDevice>) -> Unit)? = null

  /** Output devices that were just removed, for the auto-resume controller (which device left). */
  var onOutputDevicesRemoved: ((List<LoggeRythmAutoResumeDevice>) -> Unit)? = null

  private val refreshRunnable = Runnable { refreshRoute() }
  private val deviceCallback = object : AudioDeviceCallback() {
    override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
      scheduleRefresh()
      val outputs = addedDevices.filter { it.isSink }.map(::outputDevice)
      if (outputs.isNotEmpty()) onOutputDevicesAdded?.invoke(outputs)
    }

    override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
      scheduleRefresh()
      val outputs = removedDevices.filter { it.isSink }.map(::outputDevice)
      if (outputs.isNotEmpty()) onOutputDevicesRemoved?.invoke(outputs)
    }
  }

  fun start() {
    check(!started) { "LoggeRythmSoundRouteManager already started" }
    started = true
    store = try {
      readStore()
    } catch (cause: Throwable) {
      // Keep the defaults in memory; the error stays visible in the sheet until the user's next
      // change rewrites the store.
      recordError("sound-profiles-unreadable", cause)
      LoggeRythmSoundProfileStore.INITIAL
    }
    route = try {
      resolveRoute()
    } catch (cause: Throwable) {
      recordError("audio-route-unresolved", cause)
      LoggeRythmOutputRoutes.SPEAKER
    }
    if (error == null) applyActiveProfile()
    effects.onProfileChanged = ::onEffectsChanged
    audioManager.registerAudioDeviceCallback(deviceCallback, handler)
  }

  fun stop() {
    if (!started) return
    started = false
    effects.onProfileChanged = null
    handler.removeCallbacks(refreshRunnable)
    audioManager.unregisterAudioDeviceCallback(deviceCallback)
  }

  /** Car mode (Android Auto) and device changes settle a moment after the callback fires. */
  fun scheduleRefresh() {
    if (!started) return
    handler.removeCallbacks(refreshRunnable)
    handler.postDelayed(refreshRunnable, ROUTE_SETTLE_MS)
  }

  fun state(): LoggeRythmSoundRouteState = LoggeRythmSoundRouteState(
    perDevice = store.perDevice,
    route = route,
    hasOwnProfile = store.hasOwnProfile(route),
    error = error,
  )

  fun setPerDevice(enabled: Boolean): LoggeRythmSoundRouteState {
    val next = store.withPerDevice(enabled, route, effects.currentSoundProfile())
    writeStore(next)
    store = next
    error = null
    return state().also(LoggeRythmSoundProfileEventBridge::emit)
  }

  private fun onEffectsChanged(profile: LoggeRythmSoundProfile) {
    val next = store.withActiveProfile(route, profile)
    writeStore(next)
    store = next
    error = null
  }

  private fun refreshRoute() {
    if (!started) return
    val resolved = try {
      resolveRoute()
    } catch (cause: Throwable) {
      recordError("audio-route-unresolved", cause)
      LoggeRythmSoundProfileEventBridge.emit(state())
      return
    }
    if (resolved == route) return
    val previous = route
    route = resolved
    Log.i(TAG, "Audio route ${previous.key} -> ${resolved.key} (perDevice=${store.perDevice})")
    if (store.perDevice) applyActiveProfile()
    LoggeRythmSoundProfileEventBridge.emit(state())
  }

  private fun applyActiveProfile() {
    try {
      effects.applySoundProfile(store.profileFor(route))
    } catch (cause: Throwable) {
      recordError("sound-profile-apply-failed", cause)
    }
  }

  fun isCarMode(): Boolean = uiModeManager.currentModeType == Configuration.UI_MODE_TYPE_CAR

  /**
   * The device media is routed to right now, or null when Android reports none (e.g. while a
   * Bluetooth device is still connecting). Before Android 13 there is no routing query; the
   * highest-priority connected output stands in for it.
   */
  fun mediaRouteOutputDevice(): LoggeRythmAutoResumeDevice? = mediaRouteDevice()?.let(::outputDevice)

  /**
   * Type, address and product name: all readable without BLUETOOTH_CONNECT (Android 14+ masks the
   * leading bytes of a Bluetooth address, stably per device). The address needs API 28; below it
   * a Bluetooth device is told apart by its name only.
   */
  private fun outputDevice(device: AudioDeviceInfo): LoggeRythmAutoResumeDevice =
    LoggeRythmAutoResumeDevice(
      type = device.type,
      address = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) device.address.orEmpty() else "",
      productName = device.productName?.toString().orEmpty(),
    )

  private fun mediaRouteDevice(): AudioDeviceInfo? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      audioManager.getAudioDevicesForAttributes(mediaAttributes).firstOrNull()
    } else {
      audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        .filter { LoggeRythmOutputRoutes.routePriority(it.type) != Int.MAX_VALUE }
        .minByOrNull { LoggeRythmOutputRoutes.routePriority(it.type) }
    }

  private fun resolveRoute(): LoggeRythmOutputRoute {
    if (isCarMode()) {
      return LoggeRythmOutputRoutes.CAR
    }
    val device = mediaRouteDevice() ?: throw LoggeRythmAudioEffectException("audio-route-empty")
    val address = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) device.address.orEmpty() else ""
    return LoggeRythmOutputRoutes.fromDevice(
      type = device.type,
      productName = device.productName?.toString().orEmpty(),
      address = address,
    )
  }

  private fun recordError(code: String, cause: Throwable) {
    val detail = "$code: ${cause.javaClass.simpleName}: ${cause.message}"
    Log.e(TAG, detail, cause)
    error = detail
  }

  private fun readStore(): LoggeRythmSoundProfileStore {
    val raw = preferences().getString(KEY_PROFILES, null) ?: return LoggeRythmSoundProfileStore.INITIAL
    return LoggeRythmSoundProfileStore.decode(raw)
  }

  private fun writeStore(next: LoggeRythmSoundProfileStore) {
    val written = preferences().edit().putString(KEY_PROFILES, next.encode()).commit()
    if (!written) throw LoggeRythmAudioEffectException("sound-profiles-write-failed")
  }

  private fun preferences() = appContext.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

  private companion object {
    const val TAG = "LoggeRythmSoundRoute"
    const val PREFERENCES = "loggerythm_player_preferences"
    const val KEY_PROFILES = "sound_profiles_v1"
    const val ROUTE_SETTLE_MS = 400L
  }
}
