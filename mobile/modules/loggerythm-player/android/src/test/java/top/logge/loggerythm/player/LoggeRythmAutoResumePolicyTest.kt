package top.logge.loggerythm.player

import android.media.AudioDeviceInfo
import androidx.media3.common.Player
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmAutoResumePolicyTest {
  private val policy = LoggeRythmAutoResumePolicy
  private val headphones = LoggeRythmAutoResumeDevice(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, "XX:XX:XX:XX:12:34", "Pixel Buds")
  private val carStereo = LoggeRythmAutoResumeDevice(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, "XX:XX:XX:XX:AB:CD", "VW Radio")
  private val noisyPause = LoggeRythmAutoResumePause(pausedAtMs = 1_000L, privacyGeneration = 0L, goneDevices = setOf(headphones))

  private fun device(type: Int, address: String = "", name: String = "") = LoggeRythmAutoResumeDevice(type, address, name)

  private fun pauseFor(vararg gone: LoggeRythmAutoResumeDevice) = noisyPause.copy(goneDevices = gone.toSet())

  private fun facts(
    pending: LoggeRythmAutoResumePause? = noisyPause,
    nowMs: Long = 61_000L,
    added: Collection<LoggeRythmAutoResumeDevice> = listOf(headphones),
    enabled: Boolean = true,
    hasCurrentItem: Boolean = true,
    playWhenReady: Boolean = false,
    carMode: Boolean = false,
    remoteConnect: Boolean = false,
    partyGuest: Boolean = false,
    alarm: Boolean = false,
    privacyGeneration: Long = 0L,
  ) = LoggeRythmAutoResumeFacts(
    enabled = enabled,
    pending = pending,
    nowMs = nowMs,
    addedOutputs = added,
    hasCurrentItem = hasCurrentItem,
    playWhenReady = playWhenReady,
    carMode = carMode,
    remoteConnect = remoteConnect,
    partyGuest = partyGuest,
    alarmOwnsPlayback = alarm,
    privacyGeneration = privacyGeneration,
  )

  @Test
  fun platformConstantsMatchTheMirroredValues() {
    assertEquals(Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY, policy.REASON_AUDIO_BECOMING_NOISY)
    assertEquals(Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS, policy.REASON_AUDIO_FOCUS_LOSS)
    assertEquals(Player.PLAYBACK_SUPPRESSION_REASON_NONE, policy.SUPPRESSION_NONE)
    assertEquals(
      Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS,
      policy.SUPPRESSION_TRANSIENT_AUDIO_FOCUS_LOSS,
    )
    assertEquals(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, policy.TYPE_BUILTIN_SPEAKER)
    assertEquals(AudioDeviceInfo.TYPE_WIRED_HEADSET, policy.TYPE_WIRED_HEADSET)
    assertEquals(AudioDeviceInfo.TYPE_WIRED_HEADPHONES, policy.TYPE_WIRED_HEADPHONES)
    assertEquals(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, policy.TYPE_BLUETOOTH_A2DP)
    assertEquals(AudioDeviceInfo.TYPE_HDMI, policy.TYPE_HDMI)
    assertEquals(AudioDeviceInfo.TYPE_BUS, policy.TYPE_BUS)
    assertEquals(AudioDeviceInfo.TYPE_USB_HEADSET, policy.TYPE_USB_HEADSET)
    assertEquals(AudioDeviceInfo.TYPE_HEARING_AID, policy.TYPE_HEARING_AID)
    assertEquals(AudioDeviceInfo.TYPE_REMOTE_SUBMIX, policy.TYPE_REMOTE_SUBMIX)
    assertEquals(AudioDeviceInfo.TYPE_BLE_HEADSET, policy.TYPE_BLE_HEADSET)
    assertEquals(AudioDeviceInfo.TYPE_BLE_SPEAKER, policy.TYPE_BLE_SPEAKER)
  }

  @Test
  fun onlyPersonalListeningOutputsAreHeadphoneClass() {
    listOf(
      AudioDeviceInfo.TYPE_WIRED_HEADSET,
      AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
      AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
      AudioDeviceInfo.TYPE_BLE_HEADSET,
      AudioDeviceInfo.TYPE_USB_HEADSET,
      AudioDeviceInfo.TYPE_HEARING_AID,
    ).forEach { assertTrue("type $it", policy.isHeadphoneClass(it)) }
    listOf(
      AudioDeviceInfo.TYPE_BUILTIN_SPEAKER,
      AudioDeviceInfo.TYPE_HDMI,
      AudioDeviceInfo.TYPE_HDMI_ARC,
      AudioDeviceInfo.TYPE_BUS,
      AudioDeviceInfo.TYPE_REMOTE_SUBMIX,
      AudioDeviceInfo.TYPE_BLE_SPEAKER,
      AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
      AudioDeviceInfo.TYPE_USB_DEVICE,
    ).forEach { assertFalse("type $it", policy.isHeadphoneClass(it)) }
  }

  @Test
  fun noisyPauseThenReconnectWithinTheWindowResumes() {
    val pause = policy.afterPlayWhenReadyChanged(
      enabled = true,
      playWhenReady = false,
      reason = Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY,
      nowMs = 1_000L,
      privacyGeneration = 0L,
      // the speaker that took over is not something that "went away"
      goneDevices = listOf(headphones, device(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)),
    )
    assertEquals(noisyPause, pause)
    assertEquals(LoggeRythmAutoResumeDecision.Resume, policy.decide(facts(pending = pause, nowMs = 1_000L + 29 * 60_000L)))
  }

  @Test
  fun theSameBluetoothHeadphonesResume() {
    // a fresh AudioDeviceInfo of the same device: same type, address and name
    val again = device(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, "XX:XX:XX:XX:12:34", "Pixel Buds")
    assertEquals(LoggeRythmAutoResumeDecision.Resume, policy.decide(facts(added = listOf(again))))
    // the car connecting together with the headphones does not stop them
    assertEquals(LoggeRythmAutoResumeDecision.Resume, policy.decide(facts(added = listOf(carStereo, again))))
    // below API 28 there is no address: the name alone identifies the device
    val nameOnly = device(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, name = "Pixel Buds")
    assertEquals(LoggeRythmAutoResumeDecision.Resume, policy.decide(facts(pending = pauseFor(nameOnly), added = listOf(nameOnly))))
    val hearingAid = device(AudioDeviceInfo.TYPE_HEARING_AID, "XX:XX:XX:XX:00:01", "Hearing aid")
    assertEquals(LoggeRythmAutoResumeDecision.Resume, policy.decide(facts(pending = pauseFor(hearingAid), added = listOf(hearingAid))))
  }

  @Test
  fun anUnrelatedBluetoothDeviceDoesNotResumeButKeepsThePause() {
    val otherDevice = LoggeRythmAutoResumeDecision.Ignore("other-device", keepsPending = true)
    // a car stereo or speaker is an A2DP device too
    assertEquals(otherDevice, policy.decide(facts(added = listOf(carStereo))))
    // same masked address but another name, or same name but another address: not the same device
    assertEquals(
      otherDevice,
      policy.decide(facts(added = listOf(device(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, "XX:XX:XX:XX:12:34", "JBL Flip")))),
    )
    assertEquals(
      otherDevice,
      policy.decide(facts(added = listOf(device(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, "XX:XX:XX:XX:99:99", "Pixel Buds")))),
    )
    // the same device as another Bluetooth profile type is not matched
    assertEquals(
      otherDevice,
      policy.decide(facts(added = listOf(device(AudioDeviceInfo.TYPE_BLE_HEADSET, "XX:XX:XX:XX:12:34", "Pixel Buds")))),
    )
    // wired headphones do not bring back a Bluetooth pause, and Bluetooth does not bring back a wired one
    assertEquals(otherDevice, policy.decide(facts(added = listOf(device(AudioDeviceInfo.TYPE_WIRED_HEADPHONES)))))
    assertEquals(
      otherDevice,
      policy.decide(facts(pending = pauseFor(device(AudioDeviceInfo.TYPE_WIRED_HEADSET)), added = listOf(headphones))),
    )
  }

  @Test
  fun wiredAndUsbHeadsetsStillMatchByType() {
    val wiredPause = pauseFor(device(AudioDeviceInfo.TYPE_WIRED_HEADSET))
    listOf(AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES).forEach { type ->
      assertEquals("type $type", LoggeRythmAutoResumeDecision.Resume, policy.decide(facts(pending = wiredPause, added = listOf(device(type)))))
    }
    val usbPause = pauseFor(device(AudioDeviceInfo.TYPE_USB_HEADSET, name = "USB-C DAC"))
    assertEquals(
      LoggeRythmAutoResumeDecision.Resume,
      policy.decide(facts(pending = usbPause, added = listOf(device(AudioDeviceInfo.TYPE_USB_HEADSET, name = "Other DAC")))),
    )
    assertEquals(
      LoggeRythmAutoResumeDecision.Ignore("other-device", keepsPending = true),
      policy.decide(facts(pending = usbPause, added = listOf(device(AudioDeviceInfo.TYPE_WIRED_HEADPHONES)))),
    )
  }

  @Test
  fun unidentifiableBluetoothDevicesNeverResume() {
    val blank = device(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP)
    assertFalse(policy.isIdentifiable(blank))
    assertTrue(policy.isIdentifiable(device(AudioDeviceInfo.TYPE_WIRED_HEADSET)))
    assertFalse(policy.isSameDevice(blank, blank))
    // the device that went away could not be read (or was never seen): nothing can match, drop it
    assertEquals(
      LoggeRythmAutoResumeDecision.Ignore(LoggeRythmAutoResumePolicy.REASON_GONE_DEVICE_UNKNOWN, keepsPending = false),
      policy.decide(facts(pending = pauseFor(blank), added = listOf(blank))),
    )
    assertEquals(
      LoggeRythmAutoResumeDecision.Ignore(LoggeRythmAutoResumePolicy.REASON_GONE_DEVICE_UNKNOWN, keepsPending = false),
      policy.decide(facts(pending = pauseFor(), added = listOf(headphones))),
    )
    // an unreadable new device cannot be told apart from the car: keep waiting for the real one
    assertEquals(
      LoggeRythmAutoResumeDecision.Ignore(LoggeRythmAutoResumePolicy.REASON_ADDED_DEVICE_UNKNOWN, keepsPending = true),
      policy.decide(facts(added = listOf(blank))),
    )
  }

  @Test
  fun aUserPauseAfterTheNoisyPauseClearsIt() {
    val afterUserPause = policy.afterPlayWhenReadyChanged(
      enabled = true,
      playWhenReady = false,
      reason = Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST,
      nowMs = 2_000L,
      privacyGeneration = 0L,
      goneDevices = emptyList(),
    )
    assertNull(afterUserPause)
    assertEquals(
      LoggeRythmAutoResumeDecision.Ignore("no-noisy-pause", keepsPending = false),
      policy.decide(facts(pending = afterUserPause)),
    )
    // focus loss and a play also end the pending pause; with the setting off nothing is remembered
    val gone = listOf(headphones)
    assertNull(policy.afterPlayWhenReadyChanged(true, false, Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS, 2_000L, 0L, gone))
    assertNull(policy.afterPlayWhenReadyChanged(true, true, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST, 2_000L, 0L, gone))
    assertNull(policy.afterPlayWhenReadyChanged(false, false, Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY, 2_000L, 0L, gone))
  }

  @Test
  fun expiresAfterThirtyMinutes() {
    assertEquals(
      LoggeRythmAutoResumeDecision.Resume,
      policy.decide(facts(nowMs = 1_000L + LoggeRythmAutoResumePolicy.WINDOW_MS)),
    )
    assertEquals(
      LoggeRythmAutoResumeDecision.Expired,
      policy.decide(facts(nowMs = 1_000L + LoggeRythmAutoResumePolicy.WINDOW_MS + 1)),
    )
  }

  @Test(expected = IllegalArgumentException::class)
  fun aClockGoingBackwardsFailsLoudly() {
    policy.decide(facts(nowMs = 500L))
  }

  @Test
  fun speakerHdmiCarAndRemoteSubmixRoutesAreIgnoredButKeepThePause() {
    listOf(
      AudioDeviceInfo.TYPE_BUILTIN_SPEAKER,
      AudioDeviceInfo.TYPE_HDMI,
      AudioDeviceInfo.TYPE_BUS,
      AudioDeviceInfo.TYPE_REMOTE_SUBMIX,
    ).forEach { type ->
      assertEquals(
        LoggeRythmAutoResumeDecision.Ignore("no-headphone-device", keepsPending = true),
        policy.decide(facts(added = listOf(device(type)))),
      )
    }
    assertEquals(
      LoggeRythmAutoResumeDecision.Ignore("car-mode", keepsPending = true),
      policy.decide(facts(carMode = true)),
    )
  }

  @Test
  fun remotePartyAlarmAndPrivateSessionAreIgnoredAndDropThePause() {
    assertEquals(
      LoggeRythmAutoResumeDecision.Ignore("remote-connect", keepsPending = false),
      policy.decide(facts(remoteConnect = true)),
    )
    assertEquals(
      LoggeRythmAutoResumeDecision.Ignore("party-guest", keepsPending = false),
      policy.decide(facts(partyGuest = true)),
    )
    assertEquals(
      LoggeRythmAutoResumeDecision.Ignore("alarm", keepsPending = false),
      policy.decide(facts(alarm = true)),
    )
    assertEquals(
      LoggeRythmAutoResumeDecision.Ignore("private-session-changed", keepsPending = false),
      policy.decide(facts(privacyGeneration = 1L)),
    )
    assertEquals(
      LoggeRythmAutoResumeDecision.Ignore("no-media-item", keepsPending = false),
      policy.decide(facts(hasCurrentItem = false)),
    )
    assertEquals(
      LoggeRythmAutoResumeDecision.Ignore("already-playing", keepsPending = false),
      policy.decide(facts(playWhenReady = true)),
    )
    assertEquals(
      LoggeRythmAutoResumeDecision.Ignore("disabled", keepsPending = false),
      policy.decide(facts(enabled = false)),
    )
  }

  @Test
  fun routeStepWaitsForTheNewHeadphonesAndTimesOut() {
    val returning = listOf(headphones)
    val speaker = device(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)
    assertEquals(LoggeRythmAutoResumeRouteStep.Play, policy.routeStep(headphones, returning, 1_500L))
    assertEquals(LoggeRythmAutoResumeRouteStep.Wait(500L), policy.routeStep(speaker, returning, 1_500L))
    assertEquals(LoggeRythmAutoResumeRouteStep.Wait(500L), policy.routeStep(null, returning, 2_000L))
    // a different headphone than the one that came back is not "the device that came back"
    assertEquals(LoggeRythmAutoResumeRouteStep.Wait(200L), policy.routeStep(device(AudioDeviceInfo.TYPE_WIRED_HEADSET), returning, 9_800L))
    assertEquals(LoggeRythmAutoResumeRouteStep.Wait(200L), policy.routeStep(carStereo, returning, 9_800L))
    assertEquals(LoggeRythmAutoResumeRouteStep.Timeout, policy.routeStep(speaker, returning, 10_000L))
  }

  @Test
  fun playOutcomeSeparatesPlayingFocusDeniedAndStartTimeout() {
    assertEquals(LoggeRythmAutoResumePlayOutcome.PLAYING, policy.playOutcome(true, true, 0, 100L))
    assertEquals(LoggeRythmAutoResumePlayOutcome.FOCUS_DENIED, policy.playOutcome(false, false, 0, 0L))
    assertEquals(
      LoggeRythmAutoResumePlayOutcome.FOCUS_DENIED,
      policy.playOutcome(false, true, Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS, 0L),
    )
    assertEquals(LoggeRythmAutoResumePlayOutcome.WAIT, policy.playOutcome(false, true, 0, 9_999L))
    assertEquals(LoggeRythmAutoResumePlayOutcome.START_TIMEOUT, policy.playOutcome(false, true, 0, 10_000L))
  }
}
