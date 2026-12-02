package top.logge.loggerythm.player

import android.media.AudioDeviceInfo
import androidx.media3.common.Player
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmAutoResumeControllerTest {
  private class FakeHost : LoggeRythmAutoResumeHost {
    var now = 10_000L
    private val tasks = mutableListOf<Pair<Long, Runnable>>()
    var enabled = true
    var hasItem = true
    var playWhenReady = true
    var isPlaying = true
    var suppression = Player.PLAYBACK_SUPPRESSION_REASON_NONE
    var car = false
    var remoteVolume = false
    var alarm = false
    var context = LoggeRythmAutoResumeContext.Snapshot(false, false, false, 0L)
    var routed: Int? = AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
    var routeError: Throwable? = null
    var playError: Throwable? = null
    /** What play() does to the player; default: audio starts. */
    var onPlay: () -> Unit = {
      playWhenReady = true
      isPlaying = true
    }
    var listener: ((Boolean, Int) -> Unit)? = null
    var plays = 0
    val failures = mutableListOf<Pair<String, Map<String, Any?>>>()
    val breadcrumbs = mutableListOf<Pair<String, Map<String, Any?>>>()

    override fun nowMs() = now
    override fun postDelayed(delayMs: Long, task: Runnable) {
      tasks += (now + delayMs) to task
    }
    override fun removeCallbacks(task: Runnable) {
      tasks.removeAll { it.second === task }
    }
    override fun isEnabled() = enabled
    override fun playerFacts() = LoggeRythmAutoResumePlayerFacts(hasItem, playWhenReady, isPlaying, suppression)
    override fun carMode() = car
    override fun nativeRemoteVolumeActive() = remoteVolume
    override fun alarmOwnsPlayback() = alarm
    override fun playbackContext() = context
    override fun routedOutputType(): Int? {
      routeError?.let { throw it }
      return routed
    }
    override fun play() {
      plays++
      playError?.let { throw it }
      onPlay()
      listener?.invoke(playWhenReady, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
    }
    override fun reportFailure(code: String, detail: Map<String, Any?>) {
      LoggeRythmTransitionDiagnostics.normalizeDetail(detail)
      failures += code to detail
    }
    override fun breadcrumb(code: String, detail: Map<String, Any?>) {
      LoggeRythmTransitionDiagnostics.normalizeDetail(detail)
      breadcrumbs += code to detail
    }
    override fun log(message: String) = Unit

    val pendingTasks: Int get() = tasks.size

    fun advance(ms: Long) {
      val until = now + ms
      while (true) {
        val next = tasks.filter { it.first <= until }.minByOrNull { it.first } ?: break
        tasks.remove(next)
        now = next.first
        next.second.run()
      }
      now = until
    }
  }

  private val host = FakeHost()
  private val controller = LoggeRythmAutoResumeController(host).also { c ->
    host.listener = c::onPlayWhenReadyChanged
  }

  private fun noisyPause() {
    host.playWhenReady = false
    host.isPlaying = false
    controller.onPlayWhenReadyChanged(false, Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY)
  }

  private fun reconnect(vararg types: Int = intArrayOf(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP)) =
    controller.onOutputDevicesAdded(types.toList())

  @Test
  fun resumesOnlyAfterTheDebounceOnceTheHeadphonesAreRouted() {
    noisyPause()
    host.advance(5 * 60_000L)
    reconnect()
    host.routed = AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
    host.advance(LoggeRythmAutoResumePolicy.DEBOUNCE_MS - 1)
    assertEquals(0, host.plays)
    host.advance(1)
    assertEquals("speaker still routed: no play yet", 0, host.plays)
    host.routed = AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
    host.advance(LoggeRythmAutoResumePolicy.ROUTE_RECHECK_MS)
    assertEquals(1, host.plays)
    assertEquals(listOf("player-auto-resume-resumed"), host.breadcrumbs.map { it.first })
    assertEquals("debug", host.breadcrumbs.single().second["level"])
    assertTrue(host.failures.isEmpty())
    assertFalse(controller.hasPending)
  }

  @Test
  fun aRepeatedDeviceCallbackRestartsTheDebounce() {
    noisyPause()
    host.routed = AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
    reconnect()
    host.advance(1_000L)
    reconnect()
    host.advance(1_000L)
    assertEquals(0, host.plays)
    host.advance(500L)
    assertEquals(1, host.plays)
  }

  @Test
  fun reportsARouteTimeoutWhenTheHeadphonesNeverBecomeActive() {
    noisyPause()
    reconnect()
    host.advance(LoggeRythmAutoResumePolicy.ROUTE_TIMEOUT_MS)
    assertEquals(0, host.plays)
    assertEquals(listOf("player-auto-resume-route-timeout"), host.failures.map { it.first })
    assertEquals(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER.toLong(), host.failures.single().second["routed_type"])
    assertFalse(controller.hasPending)
    assertEquals(0, host.pendingTasks)
  }

  @Test
  fun aUserPauseAfterTheNoisyPauseIgnoresTheReconnect() {
    noisyPause()
    controller.onPlayWhenReadyChanged(true, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
    controller.onPlayWhenReadyChanged(false, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
    host.playWhenReady = false
    host.routed = AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
    reconnect()
    host.advance(20_000L)
    assertEquals(0, host.plays)
    assertTrue(host.failures.isEmpty())
  }

  @Test
  fun aUserPauseDuringTheDebounceCancelsIt() {
    noisyPause()
    host.routed = AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
    reconnect()
    controller.cancel("stopped")
    host.advance(20_000L)
    assertEquals(0, host.plays)
    assertEquals(0, host.pendingTasks)
  }

  @Test
  fun expiresAfterThirtyMinutes() {
    noisyPause()
    host.advance(LoggeRythmAutoResumePolicy.WINDOW_MS + 1)
    host.routed = AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
    reconnect()
    host.advance(20_000L)
    assertEquals(0, host.plays)
    assertFalse(controller.hasPending)
  }

  @Test
  fun speakerOrCarDeviceKeepsWaitingForRealHeadphones() {
    noisyPause()
    reconnect(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)
    reconnect(AudioDeviceInfo.TYPE_BUS)
    host.advance(20_000L)
    assertEquals(0, host.plays)
    assertTrue(controller.hasPending)
    host.routed = AudioDeviceInfo.TYPE_WIRED_HEADPHONES
    reconnect(AudioDeviceInfo.TYPE_WIRED_HEADPHONES)
    host.advance(LoggeRythmAutoResumePolicy.DEBOUNCE_MS)
    assertEquals(1, host.plays)
  }

  @Test
  fun remotePartyAlarmAndPrivateSessionNeverResume() {
    fun attempt(setup: () -> Unit) {
      host.context = LoggeRythmAutoResumeContext.Snapshot(false, false, false, 0L)
      host.remoteVolume = false
      host.alarm = false
      noisyPause()
      setup()
      host.routed = AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
      reconnect()
      host.advance(20_000L)
    }
    attempt { host.context = host.context.copy(remoteConnect = true) }
    attempt { host.remoteVolume = true }
    attempt { host.context = host.context.copy(partyGuest = true) }
    attempt { host.alarm = true }
    attempt { host.context = host.context.copy(privateSession = true, privacyGeneration = 1L) }
    assertEquals(0, host.plays)
    assertTrue(host.failures.isEmpty())
  }

  @Test
  fun aFlagThatAppearsDuringTheDebounceStillBlocks() {
    noisyPause()
    host.routed = AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
    reconnect()
    host.alarm = true
    host.advance(20_000L)
    assertEquals(0, host.plays)
  }

  @Test
  fun reportsDeniedAudioFocus() {
    host.onPlay = {
      // focus request failed: Media3 keeps playWhenReady but suppresses playback
      host.playWhenReady = true
      host.isPlaying = false
      host.suppression = Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS
    }
    noisyPause()
    host.routed = AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
    reconnect()
    host.advance(LoggeRythmAutoResumePolicy.DEBOUNCE_MS)
    assertEquals(1, host.plays)
    assertEquals(listOf("player-auto-resume-focus-denied"), host.failures.map { it.first })
    assertTrue(host.breadcrumbs.isEmpty())
  }

  @Test
  fun reportsAFocusLossPauseRightAfterPlay() {
    host.onPlay = {
      host.playWhenReady = true
      host.isPlaying = false
    }
    noisyPause()
    host.routed = AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
    reconnect()
    host.advance(LoggeRythmAutoResumePolicy.DEBOUNCE_MS)
    host.playWhenReady = false
    controller.onPlayWhenReadyChanged(false, Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS)
    assertEquals(listOf("player-auto-resume-focus-denied"), host.failures.map { it.first })
    assertEquals(0, host.pendingTasks)
  }

  @Test
  fun reportsAThrowingPlayAndAStartTimeout() {
    host.playError = IllegalStateException("player released")
    noisyPause()
    host.routed = AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
    reconnect()
    host.advance(LoggeRythmAutoResumePolicy.DEBOUNCE_MS)
    assertEquals(listOf("player-auto-resume-play-failed"), host.failures.map { it.first })
    assertEquals("IllegalStateException: player released", host.failures.single().second["error"])

    host.playError = null
    host.onPlay = {
      host.playWhenReady = true
      host.isPlaying = false
    }
    noisyPause()
    reconnect()
    host.advance(LoggeRythmAutoResumePolicy.DEBOUNCE_MS + LoggeRythmAutoResumePolicy.PLAY_START_TIMEOUT_MS)
    assertEquals(
      listOf("player-auto-resume-play-failed", "player-auto-resume-start-timeout"),
      host.failures.map { it.first },
    )
  }

  @Test
  fun reportsAnUnresolvableRoute() {
    noisyPause()
    host.routeError = IllegalStateException("audio service died")
    reconnect()
    host.advance(LoggeRythmAutoResumePolicy.DEBOUNCE_MS)
    assertEquals(listOf("player-auto-resume-route-unresolved"), host.failures.map { it.first })
    assertFalse(controller.hasPending)
  }

  @Test
  fun disabledSettingRemembersNothing() {
    host.enabled = false
    noisyPause()
    assertFalse(controller.hasPending)
    host.enabled = true
    host.routed = AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
    reconnect()
    host.advance(20_000L)
    assertEquals(0, host.plays)
  }

  @Test
  fun privacyGenerationBumpsOnToggleAndAccountBoundary() {
    val start = LoggeRythmAutoResumeContext.snapshot().privacyGeneration
    LoggeRythmAutoResumeContext.update(remoteConnect = true, partyGuest = false, privateSession = false)
    assertEquals(start, LoggeRythmAutoResumeContext.snapshot().privacyGeneration)
    LoggeRythmAutoResumeContext.update(remoteConnect = true, partyGuest = false, privateSession = true)
    assertEquals(start + 1, LoggeRythmAutoResumeContext.snapshot().privacyGeneration)
    val reset = LoggeRythmAutoResumeContext.resetForAccountBoundary()
    assertEquals(start + 2, reset.privacyGeneration)
    assertFalse(reset.remoteConnect || reset.partyGuest || reset.privateSession)
  }
}
