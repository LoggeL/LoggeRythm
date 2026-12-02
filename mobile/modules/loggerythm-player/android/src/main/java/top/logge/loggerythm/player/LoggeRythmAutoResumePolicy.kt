package top.logge.loggerythm.player

/**
 * "Weiterspielen, wenn Kopfhörer verbunden werden" (device-local, default off).
 *
 * Pure decisions, no Android types: the media service feeds in what it saw (why the player paused,
 * when, which output device went away with the pause, which devices were added, what owns playback
 * right now) and gets back whether reconnecting headphones may resume playback. Only the same
 * headphones that went away resume: a Bluetooth car stereo or speaker connecting after a noisy
 * pause does not. [LoggeRythmAutoResumeController] runs the timing.
 *
 * Scope: this only works while the playback service is still alive. There is deliberately no
 * manifest Bluetooth receiver and no BLUETOOTH_CONNECT permission; the device callback comes from
 * the service's own AudioDeviceCallback ([LoggeRythmSoundRouteManager]).
 */

/**
 * One audio output as AudioDeviceInfo describes it, readable without BLUETOOTH_CONNECT: the type,
 * the address (API 28+; Android 14+ masks all but the last two bytes of a Bluetooth address for
 * apps without that permission, consistently for the same device) and the product name (the
 * Bluetooth device name). Address and name stay in this process: never log them or put them in
 * diagnostics.
 */
internal class LoggeRythmAutoResumeDevice(
  val type: Int,
  address: String,
  productName: String,
) {
  val address: String = address.trim()
  val productName: String = productName.trim()

  override fun equals(other: Any?): Boolean =
    other is LoggeRythmAutoResumeDevice &&
      other.type == type &&
      other.address == address &&
      other.productName == productName

  override fun hashCode(): Int = (type * 31 + address.hashCode()) * 31 + productName.hashCode()

  /** Deliberately without address and name. */
  override fun toString(): String = "LoggeRythmAutoResumeDevice(type=$type)"
}

/** The pause that may be undone: Media3 paused because audio became noisy (headphones removed). */
internal data class LoggeRythmAutoResumePause(
  /** elapsedRealtime of the noisy pause. */
  val pausedAtMs: Long,
  /** [LoggeRythmAutoResumeContext.privacyGeneration] when it paused; a change voids the pause. */
  val privacyGeneration: Long,
  /**
   * The headphone-class outputs that went away with this pause; only these resume it. Filled from
   * the routed device at the pause and from device removals around it (see
   * [LoggeRythmAutoResumePolicy.GONE_MATCH_MS]); empty when none was seen.
   */
  val goneDevices: Set<LoggeRythmAutoResumeDevice>,
)

/** What the service knows at the moment a device was added (or a debounced re-check runs). */
internal data class LoggeRythmAutoResumeFacts(
  val enabled: Boolean,
  val pending: LoggeRythmAutoResumePause?,
  val nowMs: Long,
  /** The output devices that were just added. */
  val addedOutputs: Collection<LoggeRythmAutoResumeDevice>,
  val hasCurrentItem: Boolean,
  val playWhenReady: Boolean,
  /** Android Auto / car UI mode: the car resumes on its own. */
  val carMode: Boolean,
  /** This device controls a remote Connect target, or the session volume is remote. */
  val remoteConnect: Boolean,
  /** This device follows a Jam as a guest; the host owns playback. */
  val partyGuest: Boolean,
  /** The music alarm (LoggeRythmMusicAlarm) owns playback. */
  val alarmOwnsPlayback: Boolean,
  val privacyGeneration: Long,
)

internal sealed class LoggeRythmAutoResumeDecision {
  object Resume : LoggeRythmAutoResumeDecision() {
    override fun toString() = "Resume"
  }

  /**
   * Not resuming. [keepsPending] is true when a later event (the right headphones, leaving car
   * mode) may still resume; otherwise the pending pause is dropped. The reasons in
   * [LoggeRythmAutoResumePolicy.DEVICE_UNKNOWN_REASONS] go to the diagnostics outbox.
   */
  data class Ignore(val reason: String, val keepsPending: Boolean) : LoggeRythmAutoResumeDecision()

  /** The noisy pause is older than [LoggeRythmAutoResumePolicy.WINDOW_MS]; it is dropped. */
  object Expired : LoggeRythmAutoResumeDecision() {
    override fun toString() = "Expired"
  }
}

/** After the debounce: is the new device the active media route yet? */
internal sealed class LoggeRythmAutoResumeRouteStep {
  object Play : LoggeRythmAutoResumeRouteStep() {
    override fun toString() = "Play"
  }

  data class Wait(val delayMs: Long) : LoggeRythmAutoResumeRouteStep()

  /** The route never switched within [LoggeRythmAutoResumePolicy.ROUTE_TIMEOUT_MS]. */
  object Timeout : LoggeRythmAutoResumeRouteStep() {
    override fun toString() = "Timeout"
  }
}

/** After play(): did audio actually start? */
internal enum class LoggeRythmAutoResumePlayOutcome { PLAYING, FOCUS_DENIED, WAIT, START_TIMEOUT }

internal object LoggeRythmAutoResumePolicy {
  /** A noisy pause older than this is not undone. */
  const val WINDOW_MS = 30L * 60_000L
  /** Bluetooth reports the device before A2DP is ready: wait, then check the routed device. */
  const val DEBOUNCE_MS = 1_500L
  const val ROUTE_RECHECK_MS = 500L
  /** From the device being added; afterwards the attempt is reported as a route timeout. */
  const val ROUTE_TIMEOUT_MS = 10_000L
  const val PLAY_RECHECK_MS = 500L
  /** From play(); a resume that never starts audio by then is reported. */
  const val PLAY_START_TIMEOUT_MS = 10_000L

  // AudioDeviceInfo.TYPE_* values (stable platform constants), kept here so the policy stays free
  // of Android types and runs in plain JVM tests.
  const val TYPE_BUILTIN_SPEAKER = 2
  const val TYPE_WIRED_HEADSET = 3
  const val TYPE_WIRED_HEADPHONES = 4
  const val TYPE_BLUETOOTH_A2DP = 8
  const val TYPE_HDMI = 9
  const val TYPE_REMOTE_SUBMIX = 25
  const val TYPE_USB_HEADSET = 22
  const val TYPE_HEARING_AID = 23
  const val TYPE_BLE_HEADSET = 26
  const val TYPE_BLE_SPEAKER = 27
  const val TYPE_BUS = 21

  /**
   * A headphone removal this close to the noisy pause (before or after it) is the device that went
   * away. Android sends the noisy broadcast shortly before it removes the device.
   */
  const val GONE_MATCH_MS = 5_000L

  /** The pause's devices could not be identified: no reconnect can ever match, the pause is dropped. */
  const val REASON_GONE_DEVICE_UNKNOWN = "gone-device-unknown"
  /** A Bluetooth headphone without readable address or name connected: it cannot be told apart. */
  const val REASON_ADDED_DEVICE_UNKNOWN = "added-device-unknown"
  val DEVICE_UNKNOWN_REASONS = setOf(REASON_GONE_DEVICE_UNKNOWN, REASON_ADDED_DEVICE_UNKNOWN)

  /** Media3 Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY. */
  const val REASON_AUDIO_BECOMING_NOISY = 3
  /** Media3 Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS. */
  const val REASON_AUDIO_FOCUS_LOSS = 2
  /** Media3 Player.PLAYBACK_SUPPRESSION_REASON_NONE / _TRANSIENT_AUDIO_FOCUS_LOSS. */
  const val SUPPRESSION_NONE = 0
  const val SUPPRESSION_TRANSIENT_AUDIO_FOCUS_LOSS = 1

  /**
   * Personal listening outputs only. Speaker, HDMI, BLE speakers, car/bus and remote-submix routes
   * never resume; Android Auto handles its own resume.
   */
  private val HEADPHONE_TYPES = setOf(
    TYPE_WIRED_HEADSET,
    TYPE_WIRED_HEADPHONES,
    TYPE_BLUETOOTH_A2DP,
    TYPE_BLE_HEADSET,
    TYPE_USB_HEADSET,
    TYPE_HEARING_AID,
  )

  /** Headphone outputs that only their own identity (address/name) tells apart from a car or speaker. */
  private val BLUETOOTH_HEADPHONE_TYPES = setOf(TYPE_BLUETOOTH_A2DP, TYPE_BLE_HEADSET, TYPE_HEARING_AID)

  /** The 3.5 mm jack: headset (with mic) and headphones are the same socket. */
  private val WIRED_JACK_TYPES = setOf(TYPE_WIRED_HEADSET, TYPE_WIRED_HEADPHONES)

  fun isHeadphoneClass(type: Int): Boolean = type in HEADPHONE_TYPES

  /** A Bluetooth headphone needs an address or a name; wired and USB headsets match by type. */
  fun isIdentifiable(device: LoggeRythmAutoResumeDevice): Boolean =
    device.type !in BLUETOOTH_HEADPHONE_TYPES || device.address.isNotEmpty() || device.productName.isNotEmpty()

  /**
   * Is [candidate] the headphone [gone] that went away with the noisy pause? Wired jack and USB
   * headsets match by type. Bluetooth headphones must have the same type and agree on every
   * identity field both sides could read (address, name), with at least one such field: an
   * unrelated A2DP car stereo or speaker never matches.
   */
  fun isSameDevice(gone: LoggeRythmAutoResumeDevice, candidate: LoggeRythmAutoResumeDevice): Boolean {
    if (!isHeadphoneClass(gone.type) || !isHeadphoneClass(candidate.type)) return false
    if (gone.type in WIRED_JACK_TYPES) return candidate.type in WIRED_JACK_TYPES
    if (gone.type !in BLUETOOTH_HEADPHONE_TYPES) return candidate.type == gone.type
    if (candidate.type != gone.type) return false
    var compared = 0
    if (gone.address.isNotEmpty() && candidate.address.isNotEmpty()) {
      if (gone.address != candidate.address) return false
      compared++
    }
    if (gone.productName.isNotEmpty() && candidate.productName.isNotEmpty()) {
      if (gone.productName != candidate.productName) return false
      compared++
    }
    return compared > 0
  }

  /** The added outputs that are a device of [pause] coming back. */
  fun returningDevices(
    pause: LoggeRythmAutoResumePause,
    added: Collection<LoggeRythmAutoResumeDevice>,
  ): List<LoggeRythmAutoResumeDevice> =
    added.filter { candidate -> pause.goneDevices.any { gone -> isSameDevice(gone, candidate) } }

  /**
   * The pending pause after a playWhenReady change: a noisy pause starts one (only while the
   * setting is on), anything else (user pause, play, focus loss, sleep timer) clears it.
   */
  fun afterPlayWhenReadyChanged(
    enabled: Boolean,
    playWhenReady: Boolean,
    reason: Int,
    nowMs: Long,
    privacyGeneration: Long,
    goneDevices: Collection<LoggeRythmAutoResumeDevice>,
  ): LoggeRythmAutoResumePause? =
    if (enabled && !playWhenReady && reason == REASON_AUDIO_BECOMING_NOISY) {
      LoggeRythmAutoResumePause(
        pausedAtMs = nowMs,
        privacyGeneration = privacyGeneration,
        goneDevices = goneDevices.filter { isHeadphoneClass(it.type) }.toSet(),
      )
    } else {
      null
    }

  fun decide(facts: LoggeRythmAutoResumeFacts): LoggeRythmAutoResumeDecision {
    val pending = facts.pending ?: return ignore("no-noisy-pause")
    if (!facts.enabled) return ignore("disabled")
    val age = facts.nowMs - pending.pausedAtMs
    require(age >= 0) { "Auto-resume clock went backwards: paused at ${pending.pausedAtMs}, now ${facts.nowMs}" }
    if (age > WINDOW_MS) return LoggeRythmAutoResumeDecision.Expired
    if (pending.privacyGeneration != facts.privacyGeneration) return ignore("private-session-changed")
    if (facts.playWhenReady) return ignore("already-playing")
    if (!facts.hasCurrentItem) return ignore("no-media-item")
    if (facts.alarmOwnsPlayback) return ignore("alarm")
    if (facts.remoteConnect) return ignore("remote-connect")
    if (facts.partyGuest) return ignore("party-guest")
    val headphones = facts.addedOutputs.filter { isHeadphoneClass(it.type) }
    if (headphones.isEmpty()) return ignore("no-headphone-device", keepsPending = true)
    if (returningDevices(pending, headphones).isEmpty()) {
      if (pending.goneDevices.none(::isIdentifiable)) return ignore(REASON_GONE_DEVICE_UNKNOWN)
      if (headphones.any { !isIdentifiable(it) }) return ignore(REASON_ADDED_DEVICE_UNKNOWN, keepsPending = true)
      return ignore("other-device", keepsPending = true)
    }
    if (facts.carMode) return ignore("car-mode", keepsPending = true)
    return LoggeRythmAutoResumeDecision.Resume
  }

  /**
   * [routed] is the device the media route uses now (null while there is none); only one of the
   * [returning] headphones counts as "the device that came back is active".
   */
  fun routeStep(
    routed: LoggeRythmAutoResumeDevice?,
    returning: Collection<LoggeRythmAutoResumeDevice>,
    elapsedSinceAddedMs: Long,
  ): LoggeRythmAutoResumeRouteStep {
    if (routed != null && returning.any { isSameDevice(it, routed) }) {
      return LoggeRythmAutoResumeRouteStep.Play
    }
    if (elapsedSinceAddedMs >= ROUTE_TIMEOUT_MS) return LoggeRythmAutoResumeRouteStep.Timeout
    return LoggeRythmAutoResumeRouteStep.Wait(minOf(ROUTE_RECHECK_MS, ROUTE_TIMEOUT_MS - elapsedSinceAddedMs))
  }

  /** Called after play() whenever the player changed and on a short re-check timer. */
  fun playOutcome(
    isPlaying: Boolean,
    playWhenReady: Boolean,
    suppressionReason: Int,
    elapsedSincePlayMs: Long,
  ): LoggeRythmAutoResumePlayOutcome = when {
    isPlaying -> LoggeRythmAutoResumePlayOutcome.PLAYING
    // play() was just called: only the audio-focus path turns it back off or suppresses it
    !playWhenReady || suppressionReason == SUPPRESSION_TRANSIENT_AUDIO_FOCUS_LOSS ->
      LoggeRythmAutoResumePlayOutcome.FOCUS_DENIED
    elapsedSincePlayMs >= PLAY_START_TIMEOUT_MS -> LoggeRythmAutoResumePlayOutcome.START_TIMEOUT
    else -> LoggeRythmAutoResumePlayOutcome.WAIT
  }

  private fun ignore(reason: String, keepsPending: Boolean = false) =
    LoggeRythmAutoResumeDecision.Ignore(reason, keepsPending)
}
