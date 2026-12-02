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
  fun multiLineJsErrorsAreCollapsedSoTheOutboxAcceptsThem() {
    val report = LoggeRythmReleaseNotifyReport(
      LoggeRythmReleaseNotifyOutcome.RETRY,
      "TypeError: boom\n    at check (index.js:1)\r\n\tat run   (index.js:2)",
    )
    val detail = releaseNotifyFailureDetail(report, taskFinished = true, runnerFailure = null, attempt = 1)!!
    assertEquals("TypeError: boom at check (index.js:1) at run (index.js:2)", detail["error"])
    // normalizeDetail throws on a newline; the collapsed detail must pass it
    LoggeRythmTransitionDiagnostics.normalizeDetail(detail)
    val long = LoggeRythmReleaseNotifyReport(LoggeRythmReleaseNotifyOutcome.RETRY, "line\n".repeat(200))
    val longDetail = releaseNotifyFailureDetail(long, taskFinished = true, runnerFailure = null, attempt = 1)!!
    assertEquals(RELEASE_NOTIFY_MAX_ERROR, (longDetail["error"] as String).length)
    LoggeRythmTransitionDiagnostics.normalizeDetail(longDetail)
  }

  @Test
  fun blockedNotificationsAreRecordedOncePerBlockedPeriod() {
    assertEquals(LoggeRythmReleaseNotifyBlockedStep.RUN, releaseNotifyBlockedStep(null, alreadyRecorded = false))
    assertEquals(LoggeRythmReleaseNotifyBlockedStep.RUN, releaseNotifyBlockedStep(null, alreadyRecorded = true))
    assertEquals(
      LoggeRythmReleaseNotifyBlockedStep.RECORD_AND_SKIP,
      releaseNotifyBlockedStep("notifications-disabled", alreadyRecorded = false),
    )
    assertEquals(
      LoggeRythmReleaseNotifyBlockedStep.SKIP,
      releaseNotifyBlockedStep("post-notifications-not-granted", alreadyRecorded = true),
    )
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
  fun inboxChecksHaveTheirOwnRunsAndChannel() {
    LoggeRythmInboxNotifyRuns.begin("shared-id")
    // a release run with the same id is unknown to the release registry
    assertThrows(IllegalStateException::class.java) {
      LoggeRythmReleaseNotifyRuns.report("shared-id", LoggeRythmReleaseNotifyReport(LoggeRythmReleaseNotifyOutcome.DONE, null))
    }
    LoggeRythmInboxNotifyRuns.report("shared-id", LoggeRythmReleaseNotifyReport(LoggeRythmReleaseNotifyOutcome.DONE, null))
    assertEquals(LoggeRythmReleaseNotifyOutcome.DONE, LoggeRythmInboxNotifyRuns.end("shared-id")?.outcome)
    assertEquals("loggerythm.friend_items", LoggeRythmInboxNotifier.CHANNEL.id)
    assertEquals(true, LoggeRythmInboxNotifier.CHANNEL.notificationId("7") != LoggeRythmReleaseNotifier.notificationId("7"))
    // ids of existing release notifications stay the same after the refactor
    assertEquals("release:42".hashCode(), LoggeRythmReleaseNotifier.notificationId("42"))
  }

  @Test
  fun accountBoundaryFindsInboxNotificationsByTagOrChannel() {
    val inbox = LoggeRythmInboxNotifier.CHANNEL
    // posted with the channel id as tag (all Android versions)
    assertEquals(true, notifyChannelOwns(inbox, "loggerythm.friend_items", null))
    // posted before tags existed: found through the channel (Android 8+)
    assertEquals(true, notifyChannelOwns(inbox, null, "loggerythm.friend_items"))
    // release notifications and the media notification stay
    assertEquals(false, notifyChannelOwns(inbox, "loggerythm.new_releases", "loggerythm.new_releases"))
    assertEquals(false, notifyChannelOwns(inbox, null, "loggerythm.playback"))
  }

  @Test
  fun jsDiagnosticDetailKeepsWholeNumbersAndRejectsTheRest() {
    assertEquals(
      mapOf("reason" to "account-mismatch", "attempt" to 3L, "tapped" to true, "missing" to null),
      diagnosticDetailFromJs(mapOf("reason" to "account-mismatch", "attempt" to 3.0, "tapped" to true, "missing" to null)),
    )
    assertThrows(IllegalArgumentException::class.java) { diagnosticDetailFromJs(mapOf("ratio" to 0.5)) }
    assertThrows(IllegalArgumentException::class.java) { diagnosticDetailFromJs(mapOf("list" to listOf(1))) }
  }

  @Test
  fun unknownOutcomeThrows() {
    assertThrows(IllegalArgumentException::class.java) { LoggeRythmReleaseNotifyOutcome.parse("ok") }
  }
}
