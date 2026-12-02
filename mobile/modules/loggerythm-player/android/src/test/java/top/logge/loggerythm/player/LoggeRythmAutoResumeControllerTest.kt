package top.logge.loggerythm.player

import android.media.AudioDeviceInfo
import androidx.media3.common.Player
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private val speaker = LoggeRythmAutoResumeDevice(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, "", "")
private val headphones = LoggeRythmAutoResumeDevice(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, "XX:XX:XX:XX:12:34", "Pixel Buds")
private val carStereo = LoggeRythmAutoResumeDevice(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, "XX:XX:XX:XX:AB:CD", "VW Radio")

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
    var routed: LoggeRythmAutoResumeDevice? = speaker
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
    override fun routedOutputDevice(): LoggeRythmAutoResumeDevice? {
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

  private fun device(type: Int, address: String = "", name: String = "") = LoggeRythmAutoResumeDevice(type, address, name)

  /**
   * Android's order: the noisy broadcast while [gone] is still routed, then the device is removed
   * and the speaker takes over.
   */
  private fun noisyPause(gone: LoggeRythmAutoResumeDevice = headphones) {
    host.routed = gone
    host.playWhenReady = false
    host.isPlaying = false
    controller.onPlayWhenReadyChanged(false, Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY)
    host.advance(300L)
    host.routed = speaker
    controller.onOutputDevicesRemoved(listOf(gone))
  }

  private fun reconnect(vararg devices: LoggeRythmAutoResumeDevice = arrayOf(headphones)) =
    controller.onOutputDevicesAdded(devices.toList())

  @Test
  fun resumesOnlyAfterTheDebounceOnceTheHeadphonesAreRouted() {
    noisyPause()
    host.advance(5 * 60_000L)
    reconnect()
    host.routed = speaker
    host.advance(LoggeRythmAutoResumePolicy.DEBOUNCE_MS - 1)
    assertEquals(0, host.plays)
    host.advance(1)
    assertEquals("speaker still routed: no play yet", 0, host.plays)
    host.routed = headphones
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
    host.routed = headphones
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
    assertEquals(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP.toString(), host.failures.single().second["added_types"])
    assertFalse(controller.hasPending)
    assertEquals(0, host.pendingTasks)
  }

  @Test
  fun aUserPauseAfterTheNoisyPauseIgnoresTheReconnect() {
    noisyPause()
    controller.onPlayWhenReadyChanged(true, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
    controller.onPlayWhenReadyChanged(false, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
    host.playWhenReady = false
    host.routed = headphones
    reconnect()
    host.advance(20_000L)
    assertEquals(0, host.plays)
    assertTrue(host.failures.isEmpty())
  }

  @Test
  fun aUserPauseDuringTheDebounceCancelsIt() {
    noisyPause()
    host.routed = headphones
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
    host.routed = headphones
    reconnect()
    host.advance(20_000L)
    assertEquals(0, host.plays)
    assertFalse(controller.hasPending)
  }

  @Test
  fun speakerOrCarDeviceKeepsWaitingForRealHeadphones() {
    noisyPause(gone = device(AudioDeviceInfo.TYPE_WIRED_HEADSET))
    reconnect(speaker)
    reconnect(device(AudioDeviceInfo.TYPE_BUS))
    host.advance(20_000L)
    assertEquals(0, host.plays)
    assertTrue(controller.hasPending)
    // the jack matches by type: headset unplugged, headphones plugged in
    host.routed = device(AudioDeviceInfo.TYPE_WIRED_HEADPHONES)
    reconnect(device(AudioDeviceInfo.TYPE_WIRED_HEADPHONES))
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
      host.routed = headphones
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
    host.routed = headphones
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
    host.routed = headphones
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
    host.routed = headphones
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
    host.routed = headphones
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
    host.routed = headphones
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
  fun aCarStereoConnectingAfterTheNoisyPauseDoesNotResume() {
    noisyPause()
    host.routed = carStereo
    reconnect(carStereo)
    host.advance(20_000L)
    assertEquals(0, host.plays)
    assertTrue(host.failures.isEmpty())
    assertTrue(host.breadcrumbs.isEmpty())
    assertTrue("still waiting for the headphones that went away", controller.hasPending)
    // the same headphones come back while the car is connected
    host.routed = headphones
    reconnect(headphones)
    host.advance(LoggeRythmAutoResumePolicy.DEBOUNCE_MS)
    assertEquals(1, host.plays)
    assertEquals(listOf("player-auto-resume-resumed"), host.breadcrumbs.map { it.first })
  }

  @Test
  fun theRemovalIdentifiesTheDeviceWhenItArrivesBeforeOrAfterThePause() {
    // removed first: at the pause the speaker is already routed
    controller.onOutputDevicesRemoved(listOf(headphones))
    host.advance(800L)
    host.playWhenReady = false
    host.isPlaying = false
    controller.onPlayWhenReadyChanged(false, Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY)
    host.routed = headphones
    reconnect(headphones)
    host.advance(LoggeRythmAutoResumePolicy.DEBOUNCE_MS)
    assertEquals(1, host.plays)

    // routed device unreadable at the pause (reported), the removal after it still identifies it
    host.advance(LoggeRythmAutoResumePolicy.GONE_MATCH_MS + 1)
    host.routed = speaker
    host.routeError = IllegalStateException("audio service died")
    host.playWhenReady = false
    host.isPlaying = false
    controller.onPlayWhenReadyChanged(false, Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY)
    assertEquals(listOf("player-auto-resume-route-unresolved"), host.failures.map { it.first })
    assertEquals("noisy-pause", host.failures.single().second["stage"])
    host.routeError = null
    host.advance(LoggeRythmAutoResumePolicy.GONE_MATCH_MS)
    controller.onOutputDevicesRemoved(listOf(headphones))
    host.routed = headphones
    reconnect(headphones)
    host.advance(LoggeRythmAutoResumePolicy.DEBOUNCE_MS)
    assertEquals(2, host.plays)
  }

  @Test
  fun removalsFarFromThePauseDoNotCount() {
    controller.onOutputDevicesRemoved(listOf(headphones))
    host.advance(LoggeRythmAutoResumePolicy.GONE_MATCH_MS + 1)
    host.playWhenReady = false
    host.isPlaying = false
    controller.onPlayWhenReadyChanged(false, Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY)
    host.advance(LoggeRythmAutoResumePolicy.GONE_MATCH_MS + 1)
    controller.onOutputDevicesRemoved(listOf(headphones))
    host.routed = headphones
    reconnect(headphones)
    host.advance(20_000L)
    assertEquals(0, host.plays)
    assertEquals(listOf("player-auto-resume-device-unknown"), host.breadcrumbs.map { it.first })
    assertEquals(LoggeRythmAutoResumePolicy.REASON_GONE_DEVICE_UNKNOWN, host.breadcrumbs.single().second["reason"])
    assertEquals("", host.breadcrumbs.single().second["gone_types"])
    assertFalse(controller.hasPending)
  }

  @Test
  fun unreadableBluetoothIdentityNeverResumesAndLeavesABreadcrumb() {
    val blank = device(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP)
    noisyPause(gone = blank)
    host.routed = blank
    reconnect(blank)
    host.advance(20_000L)
    assertEquals(0, host.plays)
    assertTrue(host.failures.isEmpty())
    val (code, detail) = host.breadcrumbs.single()
    assertEquals("player-auto-resume-device-unknown", code)
    assertEquals(LoggeRythmAutoResumePolicy.REASON_GONE_DEVICE_UNKNOWN, detail["reason"])
    assertEquals(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP.toString(), detail["gone_types"])
    assertEquals(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP.toString(), detail["added_types"])
    assertFalse("address and name never reach diagnostics", detail.values.any { it.toString().contains("XX:") })
    assertFalse(controller.hasPending)

    // known headphones went away, an unreadable Bluetooth device connects: no resume, keep waiting
    host.breadcrumbs.clear()
    noisyPause()
    host.routed = blank
    reconnect(blank)
    host.advance(20_000L)
    assertEquals(0, host.plays)
    assertEquals(LoggeRythmAutoResumePolicy.REASON_ADDED_DEVICE_UNKNOWN, host.breadcrumbs.single().second["reason"])
    assertTrue(controller.hasPending)
  }

  @Test
  fun disabledSettingRemembersNothing() {
    host.enabled = false
    noisyPause()
    assertFalse(controller.hasPending)
    host.enabled = true
    host.routed = headphones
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
