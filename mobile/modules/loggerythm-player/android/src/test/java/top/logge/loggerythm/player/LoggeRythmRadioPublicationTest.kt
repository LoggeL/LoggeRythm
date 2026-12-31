package top.logge.loggerythm.player

import androidx.media3.session.SessionError
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class LoggeRythmRadioPublicationTest {
  @Test
  fun restoresExactlyOnceFromEveryPartialPublishAndReportsOnlyTheStep() {
    val steps = RadioPublishStep.entries.filter { it != RadioPublishStep.RESTORE }
    assertEquals(steps.size, steps.map { it.code }.distinct().size)
    steps.forEach { failAt ->
      val diagnostics = mutableListOf<String>()
      val durable = listOf(1, 2, 3, 4)
      var queue = listOf(1, 2)
      var replacements = 0
      val result = RadioPublisher.publish(
        stillBound = { true },
        report = { diagnostics.add(it.code) },
        replaceQueue = {
          replacements++
          queue = durable
        },
      ) {
        for (stage in steps) at(stage) {
          if (stage == RadioPublishStep.APPEND) queue += listOf(3, 4)
          if (stage == failAt) error("private payload")
        }
      }
      assertEquals(RadioPublication.RESTORED, result)
      assertEquals(listOf(failAt.code), diagnostics)
      assertEquals(durable, queue)
      assertEquals(1, replacements)
    }
    assertFalse(LoggeRythmCarError.RADIO_INTERRUPTED.offersOpenApp)
    assertEquals(SessionError.ERROR_IO, LoggeRythmCarError.RADIO_INTERRUPTED.sessionErrorCode)
  }

  @Test
  fun neverRebindsAnAccountThatLoggedOutOrChanged() {
    for (beforePublish in listOf(true, false)) {
      var bound = !beforePublish
      val result = RadioPublisher.publish(
        stillBound = { bound },
        report = {},
        replaceQueue = { throw AssertionError("replaced a different account") },
      ) {
        if (beforePublish) throw AssertionError("published to a different account")
        bound = false
        error("superseded")
      }
      assertEquals(RadioPublication.SUPERSEDED, result)
    }
  }

  @Test
  fun failedRecoveryLeavesDurableQueueForReopenWithNoSecondAttempt() {
    val diagnostics = mutableListOf<String>()
    var attempts = 0
    val result = RadioPublisher.publish(
      stillBound = { true },
      report = { diagnostics.add(it.code) },
      replaceQueue = { attempts++; error("unavailable") },
    ) { at(RadioPublishStep.TIMELINE) { error("payload") } }
    assertEquals(RadioPublication.REOPEN, result)
    assertEquals(listOf("radio-timeline-add", "radio-restore-failed"), diagnostics)
    assertEquals(1, attempts)
  }
}
