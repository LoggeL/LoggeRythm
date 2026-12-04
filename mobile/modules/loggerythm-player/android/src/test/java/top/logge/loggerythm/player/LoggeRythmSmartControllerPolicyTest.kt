package top.logge.loggerythm.player

import androidx.media3.common.Player
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Smart crossfade controller's decisions that do not need a player. */
class LoggeRythmSmartControllerPolicyTest {
  // ---- self-seek matching ---------------------------------------------------------------------

  @Test
  fun ownSeekMatchesOnlyByIndexAndPositionAndOnlyOnce() {
    val seeks = LoggeRythmSelfSeekTracker()
    seeks.expect(index = 4, positionMs = 61_234)
    assertFalse("a user seek elsewhere", seeks.consume(Player.DISCONTINUITY_REASON_SEEK, 4, 10_000))
    assertFalse("same position, other item", seeks.consume(Player.DISCONTINUITY_REASON_SEEK, 3, 61_234))
    assertFalse("not a seek", seeks.consume(Player.DISCONTINUITY_REASON_AUTO_TRANSITION, 4, 61_234))
    assertTrue(seeks.consume(Player.DISCONTINUITY_REASON_SEEK, 4, 61_234))
    assertFalse("consumed", seeks.consume(Player.DISCONTINUITY_REASON_SEEK, 4, 61_234))
    // Media3 may adjust our seek inside the same item; that is still ours
    assertTrue(seeks.consume(Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT, 4, 61_200))
    assertFalse(seeks.consume(Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT, 5, 0))
    seeks.clear()
    assertFalse(seeks.consume(Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT, 4, 61_200))
  }

  @Test
  fun adjustmentWithoutAnOwnSeekIsNotOurs() {
    val seeks = LoggeRythmSelfSeekTracker()
    assertFalse(seeks.consume(Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT, 0, 0))
    seeks.expect(1, 500)
    assertFalse("only after the seek itself", seeks.consume(Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT, 1, 480))
  }

  // ---- ducking mirror -------------------------------------------------------------------------

  @Test
  fun duckFactorIsMirroredFromStableReadingsOnly() {
    val mirror = LoggeRythmDuckMirror()
    mirror.reset(playerVolume = 1f, channelGain = 1f)
    assertEquals(1f, mirror.factor)
    // focus ducking: Media3 multiplies the primary's output volume (0.25 keeps the floats exact)
    assertNull("first reading of a new value waits", mirror.observe(1f, 0.25f))
    assertEquals(0.25f, mirror.observe(1f, 0.25f)!!)
    assertNull("unchanged", mirror.observe(1f, 0.25f))
    // the coordinator sets B's loudness: the player volume moves first, the channel follows later
    assertNull(mirror.observe(0.5f, 0.25f))
    assertNull("the lagging pair is never mirrored", mirror.observe(0.5f, 0.125f))
    assertNull("same factor", mirror.observe(0.5f, 0.125f))
    assertEquals(0.25f, mirror.factor)
    // focus back
    assertNull(mirror.observe(0.5f, 0.5f))
    assertEquals(1f, mirror.observe(0.5f, 0.5f)!!)
  }

  @Test
  fun mutedPlayerKeepsTheLastFactor() {
    val mirror = LoggeRythmDuckMirror()
    mirror.reset(0f, 0f)
    assertEquals(1f, mirror.factor)
    assertNull(mirror.observe(0f, 0f))
    assertNull(mirror.observe(0f, 0f))
    assertEquals(1f, mirror.factor)
  }

  // ---- abort policy ---------------------------------------------------------------------------

  private fun batch(
    queueMoved: Boolean = false,
    mediaItemTransition: Boolean = false,
    discontinuity: Boolean = false,
    expected: Boolean = true,
    unexpectedIsFailure: Boolean = false,
    paramsChanged: Boolean = false,
    playWhenReady: Boolean = true,
    playbackState: Int = Player.STATE_READY,
    isPlaying: Boolean = true,
    suppressed: Boolean = false,
  ) = LoggeRythmSmartEventPolicy.Batch(
    queueMoved,
    mediaItemTransition,
    discontinuity,
    expected,
    unexpectedIsFailure,
    paramsChanged,
    playWhenReady,
    playbackState,
    isPlaying,
    suppressed,
  )

  @Test
  fun ownSeekAndItsItemChangeDoNotAbortTheHandoff() {
    val selfSeek = batch(
      mediaItemTransition = true,
      discontinuity = true,
      expected = true,
      playbackState = Player.STATE_BUFFERING,
      isPlaying = false,
    )
    assertNull(LoggeRythmSmartEventPolicy.abortReason(fading = false, batch = selfSeek))
  }

  @Test
  fun userActionsAbortWithoutARecord() {
    val policy = LoggeRythmSmartEventPolicy
    val jump = LoggeRythmSmartHandoff.AbortKind.JUMP
    val pause = LoggeRythmSmartHandoff.AbortKind.PAUSE
    assertEquals(LoggeRythmSmartEventPolicy.Abort("queue-changed", jump, false), policy.abortFor(false, batch(queueMoved = true)))
    assertEquals(LoggeRythmSmartEventPolicy.Abort("position-discontinuity", jump, false), policy.abortFor(false, batch(discontinuity = true, expected = false)))
    assertEquals(LoggeRythmSmartEventPolicy.Abort("media-item-changed", jump, false), policy.abortFor(true, batch(mediaItemTransition = true)))
    assertEquals(LoggeRythmSmartEventPolicy.Abort("paused", pause, false), policy.abortFor(false, batch(playWhenReady = false, isPlaying = false)))
    assertEquals(
      LoggeRythmSmartEventPolicy.Abort("playback-parameters-changed", jump, false),
      policy.abortFor(true, batch(paramsChanged = true)),
    )
  }

  @Test
  fun abortsNobodyAskedForAreFailures() {
    val policy = LoggeRythmSmartEventPolicy
    val jump = LoggeRythmSmartHandoff.AbortKind.JUMP
    assertEquals(
      LoggeRythmSmartEventPolicy.Abort("playback-stopped", jump, true),
      policy.abortFor(false, batch(playbackState = Player.STATE_IDLE, isPlaying = false)),
    )
    assertEquals(
      LoggeRythmSmartEventPolicy.Abort("playback-suppressed", LoggeRythmSmartHandoff.AbortKind.PAUSE, true),
      policy.abortFor(false, batch(suppressed = true, isPlaying = false)),
    )
    assertEquals(
      LoggeRythmSmartEventPolicy.Abort("unexpected-discontinuity", jump, true),
      policy.abortFor(false, batch(discontinuity = true, expected = false, unexpectedIsFailure = true)),
    )
    assertTrue(policy.isFailureDiscontinuity(Player.DISCONTINUITY_REASON_INTERNAL))
    assertTrue(policy.isFailureDiscontinuity(Player.DISCONTINUITY_REASON_AUTO_TRANSITION))
    assertFalse(policy.isFailureDiscontinuity(Player.DISCONTINUITY_REASON_SEEK))
    assertFalse(policy.isFailureDiscontinuity(Player.DISCONTINUITY_REASON_SKIP))
    assertFalse(policy.isFailureDiscontinuity(Player.DISCONTINUITY_REASON_REMOVE))
  }

  @Test
  fun aSourceUpdateOrAppendThatKeepsAAndBDoesNotAbort() {
    // the controller only sets queueMoved when A -> B moved; a bare timeline event is nothing
    assertNull(LoggeRythmSmartEventPolicy.abortFor(true, batch(queueMoved = false)))
  }

  @Test
  fun speedChangesEndOnlyTheFade() {
    assertNull(LoggeRythmSmartEventPolicy.abortFor(fading = false, batch = batch(paramsChanged = true)))
  }

  @Test
  fun rebufferAbortsTheFadeAsAFailureButNotTheHandoff() {
    val rebuffer = batch(playbackState = Player.STATE_BUFFERING, isPlaying = false)
    val abort = LoggeRythmSmartEventPolicy.abortFor(fading = true, batch = rebuffer)
    assertEquals("not-playing", abort?.reason)
    assertTrue(abort!!.isFailure)
    assertNull(LoggeRythmSmartEventPolicy.abortReason(fading = false, batch = rebuffer))
  }

  @Test
  fun aEndingOnItsOwnDuringTheFadeIsExpected() {
    val autoTransition = batch(mediaItemTransition = true, discontinuity = true, expected = true)
    assertNull(LoggeRythmSmartEventPolicy.abortReason(fading = true, batch = autoTransition))
  }

  // ---- A ending before the fade ---------------------------------------------------------------

  private fun request(positionMs: Long = 5_800L, target: String = "b") = LoggeRythmPendingFade.Request(
    sourceMediaId = "a",
    targetMediaId = target,
    positionMs = positionMs,
    outgoingDurationMs = 8_000L,
    startAtMs = 7_300L,
    fadeMs = 500L,
    realtimeMs = 100_000L,
  )

  private fun LoggeRythmPendingFade.aEnds(from: String = "a", to: String = "b") =
    onAutoTransition(from, to, deckState = Player.STATE_BUFFERING, realtimeMs = 102_500L)

  @Test
  fun aEndingWhileTheDeckIsStillPendingIsAFailureWithItsNumbers() {
    val pending = LoggeRythmPendingFade()
    pending.requested(request())
    val missed = pending.aEnds()!!
    assertEquals("a", missed.request.sourceMediaId)
    assertEquals("b", missed.request.targetMediaId)
    assertEquals("smart-ended-before-fade", missed.failure.code)
    assertEquals(
      mapOf<String, Any?>(
        "requested_at_ms" to 5_800L,
        "remaining_at_request_ms" to 2_200L,
        "since_request_wall_ms" to 2_500L,
        "planned_start_ms" to 7_300L,
        "fade_ms" to 500L,
        "outgoing_duration_ms" to 8_000L,
        "undisturbed_from_ms" to 0L,
        "deck_state" to Player.STATE_BUFFERING,
      ),
      missed.failure.detail,
    )
    assertNull("once per transition", pending.aEnds())
  }

  @Test
  fun nothingIsLostWithoutARequestOrAfterTheFadeWasArmedOrDeclined() {
    val pending = LoggeRythmPendingFade()
    assertNull(pending.aEnds())
    pending.requested(request())
    pending.settled()
    assertNull(pending.aEnds())
  }

  @Test
  fun onlyTheRequestedTransitionCounts() {
    val pending = LoggeRythmPendingFade()
    pending.requested(request())
    assertNull("another next item", pending.aEnds(to = "c"))
    pending.requested(request())
    assertNull("another current item", pending.aEnds(from = "x"))
    // repeat-all with a single item: A fades into itself
    pending.requested(request(target = "a"))
    assertEquals("smart-ended-before-fade", pending.aEnds(to = "a")?.failure?.code)
  }

  @Test
  fun aUserActionDropsThePendingRequest() {
    val pending = LoggeRythmPendingFade()
    pending.requested(request())
    pending.interrupted(1_000L)
    assertNull(pending.aEnds())
  }

  @Test
  fun aRequestAfterAUserActionCountsOnlyWhenTheDeckHadItsTime() {
    assertEquals(2_500L, LoggeRythmPendingFade.MIN_UNDISTURBED_MS)
    val pending = LoggeRythmPendingFade()
    // sought, resumed or edited with 2499 ms of A left: no time to prepare B
    pending.interrupted(5_501L)
    pending.requested(request())
    assertNull(pending.aEnds())
    // 2500 ms left: the deck had as long as a late request ever gets
    pending.interrupted(5_500L)
    pending.requested(request())
    val missed = pending.aEnds()!!
    assertEquals(5_500L, missed.failure.detail["undisturbed_from_ms"])
  }

  @Test
  fun aLateRequestWithoutAUserActionStillCounts() {
    // e.g. a stalled main thread: only 400 ms were left at the request, but nobody interrupted A
    val pending = LoggeRythmPendingFade()
    pending.requested(request(positionMs = 7_600L))
    assertEquals(400L, pending.aEnds()!!.failure.detail["remaining_at_request_ms"])
  }

  @Test
  fun theNextItemStartsUndisturbed() {
    val pending = LoggeRythmPendingFade()
    pending.interrupted(7_900L)
    assertNull(pending.aEnds())
    pending.requested(request())
    assertEquals(0L, pending.aEnds()!!.failure.detail["undisturbed_from_ms"])
  }
}
