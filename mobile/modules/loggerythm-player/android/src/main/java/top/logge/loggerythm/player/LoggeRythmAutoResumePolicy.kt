package top.logge.loggerythm.player

/**
 * "Weiterspielen, wenn Kopfhörer verbunden werden" (device-local, default off).
 *
 * Pure decisions, no Android types: the media service feeds in what it saw (why the player paused,
 * when, which output device types were added, what owns playback right now) and gets back whether
 * reconnecting headphones may resume playback. [LoggeRythmAutoResumeController] runs the timing.
 *
 * Scope: this only works while the playback service is still alive. There is deliberately no
 * manifest Bluetooth receiver and no BLUETOOTH_CONNECT permission; the device callback comes from
 * the service's own AudioDeviceCallback ([LoggeRythmSoundRouteManager]).
 */

/** The pause that may be undone: Media3 paused because audio became noisy (headphones removed). */
internal data class LoggeRythmAutoResumePause(
  /** elapsedRealtime of the noisy pause. */
  val pausedAtMs: Long,
  /** [LoggeRythmAutoResumeContext.privacyGeneration] when it paused; a change voids the pause. */
  val privacyGeneration: Long,
)

/** What the service knows at the moment a device was added (or a debounced re-check runs). */
internal data class LoggeRythmAutoResumeFacts(
  val enabled: Boolean,
  val pending: LoggeRythmAutoResumePause?,
  val nowMs: Long,
  /** AudioDeviceInfo types of the output devices that were just added. */
  val addedOutputTypes: Collection<Int>,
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
   * mode) may still resume; otherwise the pending pause is dropped.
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

  fun isHeadphoneClass(type: Int): Boolean = type in HEADPHONE_TYPES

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
  ): LoggeRythmAutoResumePause? =
    if (enabled && !playWhenReady && reason == REASON_AUDIO_BECOMING_NOISY) {
      LoggeRythmAutoResumePause(pausedAtMs = nowMs, privacyGeneration = privacyGeneration)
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
    if (facts.addedOutputTypes.none(::isHeadphoneClass)) return ignore("no-headphone-device", keepsPending = true)
    if (facts.carMode) return ignore("car-mode", keepsPending = true)
    return LoggeRythmAutoResumeDecision.Resume
  }

  /**
   * [routedType] is the AudioDeviceInfo type the media route uses now (null while there is none);
   * only a headphone among [addedHeadphoneTypes] counts as "the new device is active".
   */
  fun routeStep(
    routedType: Int?,
    addedHeadphoneTypes: Set<Int>,
    elapsedSinceAddedMs: Long,
  ): LoggeRythmAutoResumeRouteStep {
    if (routedType != null && isHeadphoneClass(routedType) && routedType in addedHeadphoneTypes) {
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
