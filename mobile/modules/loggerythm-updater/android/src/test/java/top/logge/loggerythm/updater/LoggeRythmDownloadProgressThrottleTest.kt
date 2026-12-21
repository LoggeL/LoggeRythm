package top.logge.loggerythm.updater

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmDownloadProgressThrottleTest {
  private var nowMs = 5_000L
  private val emitted = mutableListOf<Long>()
  private val throttle = LoggeRythmDownloadProgressThrottle(100, { nowMs }) { emitted += it }

  @Test
  fun theFirstEventIsSentAtOnceAndTheRestAtMostEveryInterval() {
    throttle.report(0)
    throttle.report(1)
    nowMs += 99
    throttle.report(2)
    assertEquals(listOf(0L), emitted)
    nowMs++
    throttle.report(3)
    throttle.report(4)
    assertEquals(listOf(0L, 3L), emitted)
  }

  @Test
  fun aWholeApkSendsFewEventsAndEndsAtItsSize() {
    val size = 30_000_000L
    var bytes = 0L
    throttle.report(0)
    while (bytes < size) {
      bytes = minOf(size, bytes + 8_192)
      nowMs += 1
      throttle.report(bytes)
    }
    throttle.finish(size)
    assertTrue("${emitted.size} events", emitted.size in 30..40)
    assertEquals(size, emitted.last())
    assertEquals(emitted.sorted().distinct(), emitted)
  }

  @Test
  fun theFinalEventIsSentInsideTheIntervalButNeverTwice() {
    throttle.report(0)
    throttle.finish(10)
    throttle.finish(10)
    assertEquals(listOf(0L, 10L), emitted)
  }
}
