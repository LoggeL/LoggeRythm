package top.logge.loggerythm.player

import android.content.Context

/**
 * Playback ownership the JS side knows about (Connect remote target, Jam guest role, private
 * session), pushed by LoggeRythmPlayerModule.setAutoResumePlaybackContext. Process-wide, so a
 * push works with or without a running media service and survives a service restart.
 */
internal object LoggeRythmAutoResumeContext {
  data class Snapshot(
    val remoteConnect: Boolean,
    val partyGuest: Boolean,
    val privateSession: Boolean,
    /** Bumped on every private-session toggle and account boundary; voids a pending noisy pause. */
    val privacyGeneration: Long,
  )

  private val lock = Any()
  private var current = Snapshot(remoteConnect = false, partyGuest = false, privateSession = false, privacyGeneration = 0)

  fun snapshot(): Snapshot = synchronized(lock) { current }

  fun update(remoteConnect: Boolean, partyGuest: Boolean, privateSession: Boolean): Snapshot = synchronized(lock) {
    val generation = if (privateSession != current.privateSession) current.privacyGeneration + 1 else current.privacyGeneration
    current = Snapshot(remoteConnect, partyGuest, privateSession, generation)
    current
  }

  /** Sign-out / account switch: nothing of the old account's state may resume playback. */
  fun resetForAccountBoundary(): Snapshot = synchronized(lock) {
    current = Snapshot(
      remoteConnect = false,
      partyGuest = false,
      privateSession = false,
      privacyGeneration = current.privacyGeneration + 1,
    )
    current
  }
}

/** The device-local switch, stored next to the sound profiles. */
internal object LoggeRythmAutoResumeSettings {
  const val PREFERENCES = "loggerythm_player_preferences"
  const val KEY_ENABLED = "auto_resume_on_headphones_v1"

  private fun prefs(context: Context) =
    context.applicationContext.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

  fun isEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_ENABLED, false)

  fun setEnabled(context: Context, enabled: Boolean) {
    val committed = prefs(context).edit().putBoolean(KEY_ENABLED, enabled).commit()
    check(committed) { "Could not persist the auto-resume-on-headphones setting ($enabled)" }
  }
}

/** Player state the controller reads; all from the main thread. */
internal data class LoggeRythmAutoResumePlayerFacts(
  val hasCurrentItem: Boolean,
  val playWhenReady: Boolean,
  val isPlaying: Boolean,
  val suppressionReason: Int,
)

/** Everything Android the controller needs, injected so the timing runs in plain JVM tests. */
internal interface LoggeRythmAutoResumeHost {
  /** elapsedRealtime. */
  fun nowMs(): Long
  fun postDelayed(delayMs: Long, task: Runnable)
  fun removeCallbacks(task: Runnable)
  fun isEnabled(): Boolean
  fun playerFacts(): LoggeRythmAutoResumePlayerFacts
  fun carMode(): Boolean
  /** Remote volume (Connect) active in the native session, on top of the JS-pushed flag. */
  fun nativeRemoteVolumeActive(): Boolean
  fun alarmOwnsPlayback(): Boolean
  fun playbackContext(): LoggeRythmAutoResumeContext.Snapshot
  /** The device the media route uses now; null when there is none. */
  fun routedOutputDevice(): LoggeRythmAutoResumeDevice?
  /** player.play(): the normal audio-focus path. */
  fun play()
  /** A failure for the durable diagnostics outbox (never a user notice). */
  fun reportFailure(code: String, detail: Map<String, Any?>)
  /** A debug-level breadcrumb for the diagnostics outbox. */
  fun breadcrumb(code: String, detail: Map<String, Any?>)
  fun log(message: String)
}

/**
 * Undoes a noisy pause when headphones come back ("Weiterspielen, wenn Kopfhörer verbunden
 * werden"). Main thread only. Lives inside LoggeRythmMediaLibraryService and only works while that
 * service is alive: no manifest Bluetooth receiver, no BLUETOOTH_CONNECT permission.
 *
 * Flow: a Player.Listener reports playWhenReady changes ([onPlayWhenReadyChanged]); a noisy pause
 * leaves a pending pause that remembers which headphones went away: the device routed at the pause
 * plus headphone removals within [LoggeRythmAutoResumePolicy.GONE_MATCH_MS] before or after it
 * ([onOutputDevicesRemoved]). The sound-route device callback reports added outputs
 * ([onOutputDevicesAdded]); when [LoggeRythmAutoResumePolicy.decide] says Resume (the same
 * headphones are back), it waits [LoggeRythmAutoResumePolicy.DEBOUNCE_MS], then re-checks until
 * those headphones are the routed media device and calls play(). Route timeout, a throwing play()
 * and denied audio focus go to the diagnostics outbox; a successful resume and headphones that
 * cannot be identified leave a breadcrumb.
 */
internal class LoggeRythmAutoResumeController(private val host: LoggeRythmAutoResumeHost) {
  private var pending: LoggeRythmAutoResumePause? = null
  private var attempt: Attempt? = null
  private var verification: Verification? = null
  private var released = false
  /** Headphone-class outputs removed in the last [LoggeRythmAutoResumePolicy.GONE_MATCH_MS]. */
  private val recentRemovals = ArrayDeque<Pair<Long, LoggeRythmAutoResumeDevice>>()

  /** One reconnect (of the headphones that went away) waiting for its route. */
  private inner class Attempt(val addedAtMs: Long, val returning: List<LoggeRythmAutoResumeDevice>) : Runnable {
    override fun run() {
      if (attempt !== this || released) return
      checkRoute(this)
    }
  }

  /** play() was called; waits until audio plays or the focus path refuses. */
  private inner class Verification(val playedAtMs: Long, val routedType: Int, val pausedForMs: Long) : Runnable {
    override fun run() {
      if (verification !== this || released) return
      verify(this)
    }
  }

  val hasPending: Boolean get() = pending != null

  fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
    if (released) return
    verification?.let { running ->
      if (!playWhenReady) {
        if (reason == LoggeRythmAutoResumePolicy.REASON_AUDIO_FOCUS_LOSS) {
          finishVerification(running, LoggeRythmAutoResumePlayOutcome.FOCUS_DENIED)
        } else {
          // the user (or the sleep timer) paused again right after the resume: nothing to report
          stopVerification()
        }
      }
    }
    val enabled = host.isEnabled()
    val noisy = enabled && !playWhenReady && reason == LoggeRythmAutoResumePolicy.REASON_AUDIO_BECOMING_NOISY
    val next = LoggeRythmAutoResumePolicy.afterPlayWhenReadyChanged(
      enabled = enabled,
      playWhenReady = playWhenReady,
      reason = reason,
      nowMs = host.nowMs(),
      privacyGeneration = host.playbackContext().privacyGeneration,
      goneDevices = if (noisy) devicesGoneAtPause() else emptyList(),
    )
    if (next != null) {
      pending = next
      cancelAttempt()
      host.log("Noisy pause remembered for auto-resume (${next.goneDevices.size} headphone device(s) seen leaving)")
    } else {
      clear("play-when-ready-changed:$reason")
    }
  }

  /** Stop (STATE_IDLE), queue clear, account boundary, alarm stop, private-session toggle. */
  fun cancel(reason: String) {
    if (released) return
    clear(reason)
  }

  /** Re-runs the play verification after any player change (isPlaying, suppression). */
  fun onPlayerChanged() {
    if (released) return
    verification?.let(::verify)
  }

  /**
   * Outputs that went away. A headphone removal shortly after the noisy pause is the device that
   * paused it (Android sends the noisy broadcast before it removes the device); earlier ones are
   * kept for a pause that follows.
   */
  fun onOutputDevicesRemoved(devices: Collection<LoggeRythmAutoResumeDevice>) {
    if (released) return
    val now = host.nowMs()
    pruneRemovals(now)
    val headphones = devices.filter { LoggeRythmAutoResumePolicy.isHeadphoneClass(it.type) }
    if (headphones.isEmpty()) return
    headphones.forEach { recentRemovals.addLast(now to it) }
    val current = pending ?: return
    if (now - current.pausedAtMs <= LoggeRythmAutoResumePolicy.GONE_MATCH_MS) {
      pending = current.copy(goneDevices = current.goneDevices + headphones)
    }
  }

  fun onOutputDevicesAdded(devices: Collection<LoggeRythmAutoResumeDevice>) {
    if (released) return
    val current = pending
    when (val decision = decide(devices)) {
      LoggeRythmAutoResumeDecision.Resume -> {
        cancelAttempt()
        val next = Attempt(
          addedAtMs = host.nowMs(),
          returning = LoggeRythmAutoResumePolicy.returningDevices(requireNotNull(current), devices),
        )
        attempt = next
        host.postDelayed(LoggeRythmAutoResumePolicy.DEBOUNCE_MS, next)
      }
      LoggeRythmAutoResumeDecision.Expired -> {
        host.log("Noisy pause older than the auto-resume window; dropped")
        clear("expired")
      }
      is LoggeRythmAutoResumeDecision.Ignore -> {
        if (current != null) host.log("Auto-resume ignored: ${decision.reason}")
        if (decision.reason in LoggeRythmAutoResumePolicy.DEVICE_UNKNOWN_REASONS) {
          reportUnknownDevice(decision.reason, requireNotNull(current), devices)
        }
        if (!decision.keepsPending) clear(decision.reason)
      }
    }
  }

  fun release() {
    clear("released")
    stopVerification()
    released = true
  }

  /** The routed device (when it is still the headphones) plus headphone removals just before. */
  private fun devicesGoneAtPause(): List<LoggeRythmAutoResumeDevice> {
    val now = host.nowMs()
    pruneRemovals(now)
    val removed = recentRemovals.map { it.second }
    val routed = try {
      host.routedOutputDevice()
    } catch (error: Throwable) {
      // the removals (also the ones still to come) may identify the device; the cause is reported
      host.reportFailure(
        CODE_ROUTE_UNRESOLVED,
        mapOf("error" to describe(error), "stage" to "noisy-pause", "removed_count" to removed.size.toLong()),
      )
      null
    }
    return listOfNotNull(routed) + removed
  }

  private fun pruneRemovals(now: Long) {
    while (recentRemovals.isNotEmpty() &&
      now - recentRemovals.first().first > LoggeRythmAutoResumePolicy.GONE_MATCH_MS
    ) {
      recentRemovals.removeFirst()
    }
  }

  /** Bluetooth headphones without a readable address or name: never resumed, always recorded. */
  private fun reportUnknownDevice(
    reason: String,
    pause: LoggeRythmAutoResumePause,
    added: Collection<LoggeRythmAutoResumeDevice>,
  ) {
    host.breadcrumb(
      CODE_DEVICE_UNKNOWN,
      mapOf(
        "reason" to reason,
        "gone_types" to typeList(pause.goneDevices),
        "added_types" to typeList(added),
        "paused_for_ms" to host.nowMs() - pause.pausedAtMs,
        "level" to "info",
      ),
    )
  }

  private fun typeList(devices: Collection<LoggeRythmAutoResumeDevice>): String =
    devices.map { it.type }.sorted().joinToString(",")

  private fun decide(added: Collection<LoggeRythmAutoResumeDevice>): LoggeRythmAutoResumeDecision {
    val player = host.playerFacts()
    val context = host.playbackContext()
    return LoggeRythmAutoResumePolicy.decide(
      LoggeRythmAutoResumeFacts(
        enabled = host.isEnabled(),
        pending = pending,
        nowMs = host.nowMs(),
        addedOutputs = added,
        hasCurrentItem = player.hasCurrentItem,
        playWhenReady = player.playWhenReady,
        carMode = host.carMode(),
        remoteConnect = context.remoteConnect || host.nativeRemoteVolumeActive(),
        partyGuest = context.partyGuest,
        alarmOwnsPlayback = host.alarmOwnsPlayback(),
        privacyGeneration = context.privacyGeneration,
      ),
    )
  }

  private fun checkRoute(current: Attempt) {
    // anything may have changed during the debounce: run the whole policy again
    when (val decision = decide(current.returning)) {
      LoggeRythmAutoResumeDecision.Resume -> Unit
      LoggeRythmAutoResumeDecision.Expired -> {
        clear("expired")
        return
      }
      is LoggeRythmAutoResumeDecision.Ignore -> {
        host.log("Auto-resume ignored after debounce: ${decision.reason}")
        if (decision.keepsPending) cancelAttempt() else clear(decision.reason)
        return
      }
    }
    val elapsed = host.nowMs() - current.addedAtMs
    val routed = try {
      host.routedOutputDevice()
    } catch (error: Throwable) {
      val pausedFor = pending?.let { host.nowMs() - it.pausedAtMs }
      clear("route-unresolved")
      host.reportFailure(
        CODE_ROUTE_UNRESOLVED,
        mapOf("error" to describe(error), "stage" to "route-check", "elapsed_ms" to elapsed, "paused_for_ms" to pausedFor),
      )
      return
    }
    when (val step = LoggeRythmAutoResumePolicy.routeStep(routed, current.returning, elapsed)) {
      LoggeRythmAutoResumeRouteStep.Play -> resume(requireNotNull(routed).type)
      is LoggeRythmAutoResumeRouteStep.Wait -> host.postDelayed(step.delayMs, current)
      LoggeRythmAutoResumeRouteStep.Timeout -> {
        val pausedFor = pending?.let { host.nowMs() - it.pausedAtMs }
        clear("route-timeout")
        host.reportFailure(
          CODE_ROUTE_TIMEOUT,
          mapOf(
            "added_types" to typeList(current.returning),
            "routed_type" to routed?.type?.toLong(),
            "elapsed_ms" to elapsed,
            "paused_for_ms" to pausedFor,
          ),
        )
      }
    }
  }

  private fun resume(routedType: Int) {
    val pausedFor = pending?.let { host.nowMs() - it.pausedAtMs } ?: 0L
    clear("resuming")
    val started = Verification(playedAtMs = host.nowMs(), routedType = routedType, pausedForMs = pausedFor)
    // set before play(): the playWhenReady callback fires synchronously inside play()
    verification = started
    try {
      host.play()
    } catch (error: Throwable) {
      stopVerification()
      host.reportFailure(
        CODE_PLAY_FAILED,
        mapOf("error" to describe(error), "routed_type" to routedType.toLong(), "paused_for_ms" to pausedFor),
      )
      return
    }
    if (verification === started) verify(started)
  }

  private fun verify(current: Verification) {
    val player = host.playerFacts()
    val outcome = LoggeRythmAutoResumePolicy.playOutcome(
      isPlaying = player.isPlaying,
      playWhenReady = player.playWhenReady,
      suppressionReason = player.suppressionReason,
      elapsedSincePlayMs = host.nowMs() - current.playedAtMs,
    )
    if (outcome == LoggeRythmAutoResumePlayOutcome.WAIT) {
      host.removeCallbacks(current)
      host.postDelayed(LoggeRythmAutoResumePolicy.PLAY_RECHECK_MS, current)
      return
    }
    finishVerification(current, outcome)
  }

  private fun finishVerification(current: Verification, outcome: LoggeRythmAutoResumePlayOutcome) {
    stopVerification()
    val player = host.playerFacts()
    val detail = mapOf(
      "routed_type" to current.routedType.toLong(),
      "paused_for_ms" to current.pausedForMs,
      "elapsed_ms" to host.nowMs() - current.playedAtMs,
      "play_when_ready" to player.playWhenReady,
      "suppression_reason" to player.suppressionReason.toLong(),
    )
    when (outcome) {
      LoggeRythmAutoResumePlayOutcome.PLAYING -> host.breadcrumb(CODE_RESUMED, detail + ("level" to "debug"))
      LoggeRythmAutoResumePlayOutcome.FOCUS_DENIED -> host.reportFailure(CODE_FOCUS_DENIED, detail)
      LoggeRythmAutoResumePlayOutcome.START_TIMEOUT -> host.reportFailure(CODE_START_TIMEOUT, detail)
      LoggeRythmAutoResumePlayOutcome.WAIT -> error("WAIT is not a final auto-resume outcome")
    }
  }

  private fun stopVerification() {
    verification?.let(host::removeCallbacks)
    verification = null
  }

  private fun cancelAttempt() {
    attempt?.let(host::removeCallbacks)
    attempt = null
  }

  private fun clear(reason: String) {
    if (pending != null) host.log("Auto-resume pending pause cleared: $reason")
    pending = null
    cancelAttempt()
  }

  private fun describe(error: Throwable): String =
    "${error.javaClass.simpleName}: ${error.message ?: "no message"}".replace('\n', ' ').take(160)

  companion object {
    // The outbox accepts stable kebab-case codes only (player.auto_resume.* in the spec).
    const val CODE_ROUTE_TIMEOUT = "player-auto-resume-route-timeout"
    const val CODE_ROUTE_UNRESOLVED = "player-auto-resume-route-unresolved"
    const val CODE_PLAY_FAILED = "player-auto-resume-play-failed"
    const val CODE_FOCUS_DENIED = "player-auto-resume-focus-denied"
    const val CODE_START_TIMEOUT = "player-auto-resume-start-timeout"
    const val CODE_RESUMED = "player-auto-resume-resumed"
    const val CODE_DEVICE_UNKNOWN = "player-auto-resume-device-unknown"
  }
}
