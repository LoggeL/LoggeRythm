package top.logge.loggerythm.player

import android.media.AudioDeviceInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmSoundProfilesTest {
  private val buds = LoggeRythmOutputRoutes.fromDevice(
    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
    "Pixel Buds Pro",
    "XX:XX:XX:XX:AB:CD",
  )
  private val rock = LoggeRythmSoundProfile(
    eqEnabled = true,
    eqPreset = "rock",
    bandLevelsMb = listOf(350, 150, -100, 250, 400),
    bassBoostEnabled = true,
    bassBoostStrength = 600,
  )

  @Test
  fun sharedModeUsesOneProfileForEveryRoute() {
    val store = LoggeRythmSoundProfileStore.INITIAL.withActiveProfile(buds, rock)
    assertFalse(store.perDevice)
    assertEquals(rock, store.profileFor(buds))
    assertEquals(rock, store.profileFor(LoggeRythmOutputRoutes.SPEAKER))
    assertFalse(store.hasOwnProfile(buds))
  }

  @Test
  fun perDeviceModeKeepsEachRoutesProfileAndSeedsNewRoutesFromShared() {
    val store = LoggeRythmSoundProfileStore.INITIAL
      .withPerDevice(enabled = true, route = buds, current = rock)
    assertTrue(store.hasOwnProfile(buds))
    assertEquals(rock, store.profileFor(buds))
    assertEquals(LoggeRythmSoundProfile.INITIAL, store.profileFor(LoggeRythmOutputRoutes.SPEAKER))

    val flatSpeaker = LoggeRythmSoundProfile.INITIAL.copy(eqEnabled = true)
    val updated = store.withActiveProfile(LoggeRythmOutputRoutes.SPEAKER, flatSpeaker)
    assertEquals(rock, updated.profileFor(buds))
    assertEquals(flatSpeaker, updated.profileFor(LoggeRythmOutputRoutes.SPEAKER))
  }

  @Test
  fun turningPerDeviceOffKeepsWhatIsPlayingNowAsTheSharedProfile() {
    val store = LoggeRythmSoundProfileStore.INITIAL
      .withPerDevice(enabled = true, route = buds, current = rock)
      .withPerDevice(enabled = false, route = buds, current = rock)
    assertFalse(store.perDevice)
    assertEquals(rock, store.profileFor(LoggeRythmOutputRoutes.CAR))
    // the device's own profile survives for the next time per-device is turned on
    assertTrue(store.routes.containsKey(buds.key))
  }

  @Test
  fun storeRoundTripsThroughJson() {
    val store = LoggeRythmSoundProfileStore.INITIAL
      .withPerDevice(enabled = true, route = buds, current = rock)
    assertEquals(store, LoggeRythmSoundProfileStore.decode(store.encode()))
  }

  @Test(expected = LoggeRythmAudioEffectException::class)
  fun decodeRejectsAnUnknownPreset() {
    val raw = LoggeRythmSoundProfileStore.INITIAL
      .withActiveProfile(buds, rock)
      .encode()
      .replace("\"rock\"", "\"polka\"")
    LoggeRythmSoundProfileStore.decode(raw)
  }

  @Test
  fun routesAreKeyedByDeviceIdentity() {
    assertEquals("bt:XX:XX:XX:XX:AB:CD", buds.key)
    assertEquals("Pixel Buds Pro", buds.name)
    assertEquals(
      LoggeRythmOutputRoutes.WIRED,
      LoggeRythmOutputRoutes.fromDevice(AudioDeviceInfo.TYPE_WIRED_HEADPHONES, "", ""),
    )
    assertEquals(
      LoggeRythmOutputRoutes.SPEAKER,
      LoggeRythmOutputRoutes.fromDevice(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, "Pixel 9", ""),
    )
    assertEquals(
      "bt:Car Kit",
      LoggeRythmOutputRoutes.fromDevice(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, "Car Kit", "").key,
    )
  }

  @Test(expected = LoggeRythmAudioEffectException::class)
  fun bluetoothRouteWithoutAddressOrNameFailsLoudly() {
    LoggeRythmOutputRoutes.fromDevice(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, " ", "")
  }
}
