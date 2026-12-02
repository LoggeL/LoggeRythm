package top.logge.loggerythm.player

import android.media.AudioDeviceInfo
import org.json.JSONArray
import org.json.JSONObject

/**
 * One audio output route the sound settings can be remembered for.
 *
 * [key] identifies the route across connections ("speaker", "wired", "car", "bt:<address>", ...),
 * [kind] is what the UI localizes ("speaker", "wired", "bluetooth", "usb", "hdmi", "car",
 * "other"), and [name] is the device's own product name where Android reports one (Bluetooth and
 * USB devices), else empty.
 */
internal data class LoggeRythmOutputRoute(
  val key: String,
  val kind: String,
  val name: String,
)

/** The per-route part of the sound settings: equalizer and bass boost. */
internal data class LoggeRythmSoundProfile(
  val eqEnabled: Boolean,
  val eqPreset: String,
  val bandLevelsMb: List<Int>,
  val bassBoostEnabled: Boolean,
  val bassBoostStrength: Int,
) {
  fun toJson(): JSONObject = JSONObject()
    .put("eqEnabled", eqEnabled)
    .put("eqPreset", eqPreset)
    .put("bandLevelsMb", JSONArray().also { array -> bandLevelsMb.forEach(array::put) })
    .put("bassBoostEnabled", bassBoostEnabled)
    .put("bassBoostStrength", bassBoostStrength)

  companion object {
    /** The effects controller's state before anyone touched it: everything off and flat. */
    val INITIAL = LoggeRythmSoundProfile(
      eqEnabled = false,
      eqPreset = LoggeRythmEqualizerPreset.FLAT.wireName,
      bandLevelsMb = emptyList(),
      bassBoostEnabled = false,
      bassBoostStrength = 0,
    )

    fun fromJson(json: JSONObject): LoggeRythmSoundProfile {
      val levels = json.getJSONArray("bandLevelsMb")
      val strength = json.getInt("bassBoostStrength")
      if (strength !in 0..LoggeRythmAudioEffectsController.MAX_BASS_BOOST_STRENGTH) {
        throw LoggeRythmAudioEffectException("sound-profile-bass-strength-invalid")
      }
      val preset = json.getString("eqPreset")
      if (preset != LoggeRythmAudioEffectsController.CUSTOM_PRESET) {
        LoggeRythmEqualizerPreset.parse(preset)
      }
      return LoggeRythmSoundProfile(
        eqEnabled = json.getBoolean("eqEnabled"),
        eqPreset = preset,
        bandLevelsMb = List(levels.length()) { index -> levels.getInt(index) },
        bassBoostEnabled = json.getBoolean("bassBoostEnabled"),
        bassBoostStrength = strength,
      )
    }
  }
}

internal data class LoggeRythmRouteSoundProfile(
  val kind: String,
  val name: String,
  val profile: LoggeRythmSoundProfile,
)

/**
 * Persisted sound profiles. With [perDevice] off (the default) every route uses [shared]; with it
 * on, each route uses its own entry in [routes]. A route heard for the first time in per-device
 * mode starts from [shared].
 */
internal data class LoggeRythmSoundProfileStore(
  val perDevice: Boolean,
  val shared: LoggeRythmSoundProfile,
  val routes: Map<String, LoggeRythmRouteSoundProfile>,
) {
  fun profileFor(route: LoggeRythmOutputRoute): LoggeRythmSoundProfile =
    if (perDevice) routes[route.key]?.profile ?: shared else shared

  fun hasOwnProfile(route: LoggeRythmOutputRoute): Boolean = perDevice && routes.containsKey(route.key)

  /** Stores [profile] in the slot the active route currently uses. */
  fun withActiveProfile(
    route: LoggeRythmOutputRoute,
    profile: LoggeRythmSoundProfile,
  ): LoggeRythmSoundProfileStore =
    if (perDevice) {
      copy(routes = routes + (route.key to LoggeRythmRouteSoundProfile(route.kind, route.name, profile)))
    } else {
      copy(shared = profile)
    }

  /**
   * Switching modes keeps what the listener hears right now: turning per-device on gives the
   * current route the current settings; turning it off makes the current settings the shared
   * ones. Other routes' profiles are kept for when per-device is turned on again.
   */
  fun withPerDevice(
    enabled: Boolean,
    route: LoggeRythmOutputRoute,
    current: LoggeRythmSoundProfile,
  ): LoggeRythmSoundProfileStore =
    if (enabled) {
      copy(
        perDevice = true,
        routes = routes + (route.key to LoggeRythmRouteSoundProfile(route.kind, route.name, current)),
      )
    } else {
      copy(perDevice = false, shared = current)
    }

  fun encode(): String {
    val encodedRoutes = JSONObject()
    routes.forEach { (key, entry) ->
      encodedRoutes.put(
        key,
        JSONObject()
          .put("kind", entry.kind)
          .put("name", entry.name)
          .put("profile", entry.profile.toJson()),
      )
    }
    return JSONObject()
      .put("version", VERSION)
      .put("perDevice", perDevice)
      .put("shared", shared.toJson())
      .put("routes", encodedRoutes)
      .toString()
  }

  companion object {
    const val VERSION = 1

    val INITIAL = LoggeRythmSoundProfileStore(
      perDevice = false,
      shared = LoggeRythmSoundProfile.INITIAL,
      routes = emptyMap(),
    )

    fun decode(raw: String): LoggeRythmSoundProfileStore {
      val json = JSONObject(raw)
      val version = json.getInt("version")
      if (version != VERSION) {
        throw LoggeRythmAudioEffectException("sound-profiles-version-unsupported:$version")
      }
      val encodedRoutes = json.getJSONObject("routes")
      val routes = linkedMapOf<String, LoggeRythmRouteSoundProfile>()
      encodedRoutes.keys().forEach { key ->
        val entry = encodedRoutes.getJSONObject(key)
        routes[key] = LoggeRythmRouteSoundProfile(
          kind = entry.getString("kind"),
          name = entry.getString("name"),
          profile = LoggeRythmSoundProfile.fromJson(entry.getJSONObject("profile")),
        )
      }
      return LoggeRythmSoundProfileStore(
        perDevice = json.getBoolean("perDevice"),
        shared = LoggeRythmSoundProfile.fromJson(json.getJSONObject("shared")),
        routes = routes,
      )
    }
  }
}

/** Maps Android output devices onto stable [LoggeRythmOutputRoute] keys. */
internal object LoggeRythmOutputRoutes {
  val SPEAKER = LoggeRythmOutputRoute(key = "speaker", kind = "speaker", name = "")
  val WIRED = LoggeRythmOutputRoute(key = "wired", kind = "wired", name = "")
  val CAR = LoggeRythmOutputRoute(key = "car", kind = "car", name = "")

  /**
   * [address] is the Bluetooth MAC (possibly anonymized by Android, still stable per device);
   * a Bluetooth device without one is keyed by its product name.
   */
  fun fromDevice(type: Int, productName: String, address: String): LoggeRythmOutputRoute {
    val name = productName.trim()
    return when (type) {
      AudioDeviceInfo.TYPE_BUILTIN_SPEAKER,
      AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> SPEAKER
      AudioDeviceInfo.TYPE_WIRED_HEADSET,
      AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
      AudioDeviceInfo.TYPE_LINE_ANALOG -> WIRED
      AudioDeviceInfo.TYPE_BUS -> CAR
      AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
      AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
      TYPE_BLE_HEADSET,
      TYPE_BLE_SPEAKER -> {
        val id = address.trim().ifEmpty { name }
        if (id.isEmpty()) throw LoggeRythmAudioEffectException("bluetooth-route-unidentifiable")
        LoggeRythmOutputRoute(key = "bt:$id", kind = "bluetooth", name = name)
      }
      AudioDeviceInfo.TYPE_USB_DEVICE,
      AudioDeviceInfo.TYPE_USB_HEADSET,
      AudioDeviceInfo.TYPE_USB_ACCESSORY -> LoggeRythmOutputRoute(key = "usb:$name", kind = "usb", name = name)
      AudioDeviceInfo.TYPE_HDMI,
      AudioDeviceInfo.TYPE_HDMI_ARC -> LoggeRythmOutputRoute(key = "hdmi", kind = "hdmi", name = name)
      else -> LoggeRythmOutputRoute(key = "other:$type:$name", kind = "other", name = name)
    }
  }

  /**
   * Pre-Android-13 guess of the media route from the connected outputs, in Android's own media
   * routing priority: Bluetooth, then USB, then wired, then the speaker.
   */
  fun routePriority(type: Int): Int = when (type) {
    AudioDeviceInfo.TYPE_BUS -> 0
    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, TYPE_BLE_HEADSET, TYPE_BLE_SPEAKER -> 1
    AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_ACCESSORY -> 2
    AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_LINE_ANALOG -> 3
    AudioDeviceInfo.TYPE_HDMI, AudioDeviceInfo.TYPE_HDMI_ARC -> 4
    AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> 5
    else -> Int.MAX_VALUE
  }

  // AudioDeviceInfo.TYPE_BLE_HEADSET / TYPE_BLE_SPEAKER (API 31); inlined so lower API levels compile.
  private const val TYPE_BLE_HEADSET = 26
  private const val TYPE_BLE_SPEAKER = 27
}
