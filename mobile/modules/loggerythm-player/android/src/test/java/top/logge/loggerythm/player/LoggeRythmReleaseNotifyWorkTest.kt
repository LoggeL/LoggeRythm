package top.logge.loggerythm.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class LoggeRythmReleaseNotifyWorkTest {
  @Test
  fun doneRunRecordsNothing() {
    val report = LoggeRythmReleaseNotifyReport(LoggeRythmReleaseNotifyOutcome.DONE, null)
    assertNull(releaseNotifyFailureDetail(report, taskFinished = true, runnerFailure = null, attempt = 1))
  }

  @Test
  fun retryCarriesTheJsErrorTruncated() {
    val report = LoggeRythmReleaseNotifyReport(LoggeRythmReleaseNotifyOutcome.RETRY, "x".repeat(500))
    val detail = releaseNotifyFailureDetail(report, taskFinished = true, runnerFailure = null, attempt = 3)!!
    assertEquals("retry", detail["reason"])
    assertEquals(3, detail["attempt"])
    assertEquals(RELEASE_NOTIFY_MAX_ERROR, (detail["error"] as String).length)
  }

  @Test
  fun missingReportNamesTheRunnerFailure() {
    val detail = releaseNotifyFailureDetail(
      null,
      taskFinished = false,
      runnerFailure = IllegalStateException("boom"),
      attempt = 1,
    )!!
    assertEquals("task-not-finished", detail["reason"])
    assertEquals("IllegalStateException: boom", detail["error"])
    assertEquals("no-report", releaseNotifyFailureDetail(null, true, null, 1)!!["reason"])
  }

  @Test
  fun backgroundKindFollowsThePerformanceConsent() {
    assertEquals(false, LoggeRythmDiagnosticsConsent(transitions = true).allows(LoggeRythmDiagnosticsKind.BACKGROUND))
    assertEquals(true, LoggeRythmDiagnosticsConsent(audioPerformance = true).allows(LoggeRythmDiagnosticsKind.BACKGROUND))
  }

  @Test
  fun unknownOutcomeThrows() {
    assertThrows(IllegalArgumentException::class.java) { LoggeRythmReleaseNotifyOutcome.parse("ok") }
  }
}
