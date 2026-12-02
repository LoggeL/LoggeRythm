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
  /** AudioDeviceInfo type of the device the media route uses now; null when there is none. */
  fun routedOutputType(): Int?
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
 * leaves a pending pause. The sound-route device callback reports added outputs
 * ([onOutputDevicesAdded]); when [LoggeRythmAutoResumePolicy.decide] says Resume, it waits
 * [LoggeRythmAutoResumePolicy.DEBOUNCE_MS], then re-checks until the new headphones are the routed
 * media device and calls play(). Route timeout, a throwing play() and denied audio focus go to the
 * diagnostics outbox; a successful resume leaves a debug breadcrumb.
 */
internal class LoggeRythmAutoResumeController(private val host: LoggeRythmAutoResumeHost) {
  private var pending: LoggeRythmAutoResumePause? = null
  private var attempt: Attempt? = null
  private var verification: Verification? = null
  private var released = false

  /** One reconnect waiting for its route. */
  private inner class Attempt(val addedAtMs: Long, val headphoneTypes: Set<Int>) : Runnable {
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
    val next = LoggeRythmAutoResumePolicy.afterPlayWhenReadyChanged(
      enabled = host.isEnabled(),
      playWhenReady = playWhenReady,
      reason = reason,
      nowMs = host.nowMs(),
      privacyGeneration = host.playbackContext().privacyGeneration,
    )
    if (next != null) {
      pending = next
      cancelAttempt()
      host.log("Noisy pause remembered for auto-resume")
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

  fun onOutputDevicesAdded(types: Collection<Int>) {
    if (released) return
    val decision = decide(types)
    when (decision) {
      LoggeRythmAutoResumeDecision.Resume -> {
        cancelAttempt()
        val next = Attempt(
          addedAtMs = host.nowMs(),
          headphoneTypes = types.filter(LoggeRythmAutoResumePolicy::isHeadphoneClass).toSet(),
        )
        attempt = next
        host.postDelayed(LoggeRythmAutoResumePolicy.DEBOUNCE_MS, next)
      }
      LoggeRythmAutoResumeDecision.Expired -> {
        host.log("Noisy pause older than the auto-resume window; dropped")
        clear("expired")
      }
      is LoggeRythmAutoResumeDecision.Ignore -> {
        if (pending != null) host.log("Auto-resume ignored: ${decision.reason}")
        if (!decision.keepsPending) clear(decision.reason)
      }
    }
  }

  fun release() {
    clear("released")
    stopVerification()
    released = true
  }

  private fun decide(types: Collection<Int>): LoggeRythmAutoResumeDecision {
    val player = host.playerFacts()
    val context = host.playbackContext()
    return LoggeRythmAutoResumePolicy.decide(
      LoggeRythmAutoResumeFacts(
        enabled = host.isEnabled(),
        pending = pending,
        nowMs = host.nowMs(),
        addedOutputTypes = types,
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
    when (val decision = decide(current.headphoneTypes)) {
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
    val routedType = try {
      host.routedOutputType()
    } catch (error: Throwable) {
      val pausedFor = pending?.let { host.nowMs() - it.pausedAtMs }
      clear("route-unresolved")
      host.reportFailure(
        CODE_ROUTE_UNRESOLVED,
        mapOf("error" to describe(error), "elapsed_ms" to elapsed, "paused_for_ms" to pausedFor),
      )
      return
    }
    when (val step = LoggeRythmAutoResumePolicy.routeStep(routedType, current.headphoneTypes, elapsed)) {
      LoggeRythmAutoResumeRouteStep.Play -> resume(requireNotNull(routedType))
      is LoggeRythmAutoResumeRouteStep.Wait -> host.postDelayed(step.delayMs, current)
      LoggeRythmAutoResumeRouteStep.Timeout -> {
        val pausedFor = pending?.let { host.nowMs() - it.pausedAtMs }
        clear("route-timeout")
        host.reportFailure(
          CODE_ROUTE_TIMEOUT,
          mapOf(
            "added_types" to current.headphoneTypes.sorted().joinToString(","),
            "routed_type" to routedType?.toLong(),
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
  }
}
