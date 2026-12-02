package top.logge.loggerythm.player

import androidx.media3.common.MimeTypes
import androidx.media3.common.Player
import java.io.File
import java.nio.file.Files
import java.util.concurrent.Executors
import kotlin.math.PI
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.tanh
import kotlin.random.Random
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * The DJ handoff end to end against the real mixer core, an in-memory output and simulated players
 * (the shared harness in LoggeRythmMixerTestWorld.kt). A and B are noise "songs", the clip is
 * rendered like render.py does (limited A, a blend with a stretched A and B, then B), quantized
 * with +-2 LSB noise so it is never bit-identical to its sources. Every assertion is frame-exact:
 * which segment frame the mixer mixed at which mixer frame (recorded at mix time) and what the
 * output heard. Nothing is played.
 *
 * Every failure and notice a test produces is recorded through a real
 * [LoggeRythmTransitionDiagnostics] after the test ([recordEverythingThroughRealDiagnostics]), so
 * a detail map that would break the upload schema fails the test that produced it.
 */
class LoggeRythmDjHandoffTest {
  /** (stage, failure or notice) of every run of the current test. */
  private val recorded = ArrayList<Pair<String, LoggeRythmDjHandoff.Failure>>()

  @After
  fun recordEverythingThroughRealDiagnostics() {
    // the clip id is derived from the track pair on the server: it must never travel without consent
    recorded.forEach { (_, failure) ->
      assertFalse("${failure.code} carries the clip id", failure.detail.values.any { it == CLIP_ID })
    }
    recordAll(recorded)
  }

  // ---- 1-3: entry and join-in ------------------------------------------------------------------

  @Test
  fun happyPathJoinsSeeksAndJoinsOutAtExactFrames() {
    happyPath(8_000)
  }

  @Test
  fun gainDriftIgnoresThePerMilleTruncationOfAQuietTrackButNotARealDrift() {
    // a quiet B: volumeScale 0.0559 on the primary, the controller expects floor(55.9) / 1000
    val quiet = DjRun(DjFixture(8_000), expectedPrimaryGain = 0.055f)
    quiet.world.primary.setBaseGain(0.0559f)
    assertTrue(quiet.startAndArm(1.5) is LoggeRythmDjHandoff.Arm.Armed)
    quiet.untilEnd()
    quiet.assertDone()
    assertTrue("rounding is no drift: ${quiet.notices}", quiet.notices.none { it.code == "dj-gain-drift" })

    // a duck change of 10 % is a real drift
    val ducked = DjRun(DjFixture(8_000), expectedPrimaryGain = 0.9f)
    assertTrue(ducked.startAndArm(1.5) is LoggeRythmDjHandoff.Arm.Armed)
    ducked.untilEnd()
    ducked.assertDone(expectNoNotices = false)
    val drift = ducked.notices.single { it.code == "dj-gain-drift" }
    assertEquals(1000, drift.detail["primary_gain_permille"])
    assertEquals(900, drift.detail["expected_gain_permille"])
  }

  @Test
  fun deckWithoutPrerollIsDroppedMutedOntoA() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx, preRoll = false)
    assertTrue(run.startAndArm(1.5) is LoggeRythmDjHandoff.Arm.Armed)
    assertNull("no deck segment at arm: nothing was planned", run.handoff.summary()["entry_frame"])
    run.untilEnd()
    run.assertDone()
    val t = fx.timeline
    val j = run.done!!["join_in_frame"] as Long
    run.finishOnPrimary(j + t.joinRamp + 400)
    assertEquals(j, run.firstFrame { run.primaryClip(it) == t.joinIn })
    assertEquals(t.joinIn, run.deckClip(j))
    run.assertPrimaryOnly(0 until j)
    run.assertRamp(j, t.joinRamp, from = "primary")
    assertNull(run.done!!["entry_frame"])
    assertTrue("a_correction_frames ${run.done!!["a_correction_frames"]}", (run.done!!["a_correction_frames"] as Long) < 0)
  }

  @Test
  fun lateArmDropsTheMutedDeckForward() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx)
    run.prepare(1.0 + 1.2)
    val tP = run.primaryClipNext()
    assertTrue(run.arm() is LoggeRythmDjHandoff.Arm.Armed)
    assertEquals(fx.timeline.deckStart - tP, run.handoff.summary()["a_correction_frames"])
    assertTrue((run.handoff.summary()["a_correction_frames"] as Long) < 0)
    run.untilEnd()
    run.assertDone()
    val t = fx.timeline
    val j = run.done!!["join_in_frame"] as Long
    run.finishOnPrimary(j + t.joinRamp + 400)
    assertEquals(j, run.firstFrame { run.primaryClip(it) == t.joinIn })
    assertEquals(t.joinIn, run.deckClip(j))
    run.assertPrimaryOnly(0 until j)
    run.assertIdentity(j until j + t.joinRamp, expectBoth = true)
  }

  // ---- 4-6: A priors ---------------------------------------------------------------------------

  @Test
  fun aSkewIsAppliedExactly() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx, skewATrue = 96, skewAPassed = 96)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.untilEnd()
    run.assertDone()
    assertEquals(run.done!!["a_prior_k_frames"], run.done!!["a_k_frames"])
    assertEquals(96L, run.done!!["a_skew_frames"])
    run.finishOnPrimary((run.done!!["join_in_frame"] as Long) + 2_000)
    assertEquals(run.done!!["join_in_frame"], run.firstFrame { run.primaryClip(it) == fx.timeline.joinIn })
  }

  @Test
  fun wrongASkewIsMeasuredCorrectedAndNoticed() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx, skewATrue = 96, skewAPassed = 0)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.untilEnd()
    run.assertDone(expectNoNotices = false)
    val notice = run.notices.single()
    assertEquals("dj-a-prior-off", notice.code)
    // the prior's K was 96 frames too large: K - K_prior = -96 (§4.3)
    assertEquals(-96L, notice.detail["residual_frames"])
    assertEquals(MimeTypes.AUDIO_FLAC, notice.detail["mime"])
    val j = run.done!!["join_in_frame"] as Long
    run.finishOnPrimary(j + 2_000)
    assertEquals(j, run.firstFrame { run.primaryClip(it) == fx.timeline.joinIn })
    assertEquals(fx.timeline.joinIn, run.deckClip(j))
    run.assertIdentity(j until j + fx.timeline.joinRamp, expectBoth = true)
  }

  @Test
  fun aPtsErrorBeyondSearchRangeDeclines() {
    val fx = DjFixture(8_000)
    // the primary's mapping reports a PTS 900 frames late: beyond M = 800
    val run = DjRun(fx, ptsErrorA = 900)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.untilEnd()
    val failed = run.failed!!
    assertEquals("dj-align-a-unconfirmed", failed.code)
    assertEquals("no-match", failed.detail["last_result"])
    assertFalse(run.handoff.committed)
    assertTrue(run.handoff.joinInOps.isEmpty())
    val res = run.handoff.abort(LoggeRythmDjHandoff.AbortKind.JUMP)
    assertEquals(LoggeRythmDjHandoff.AbortResult(true, null), res)
    assertFalse(run.world.primary.alignmentPending())
    assertFalse(run.world.deck.alignmentPending())
    val end = run.world.core.nextMixerFrame()
    run.stopDeck()
    run.tickUntilHeard(end + 400)
    // the deck was mixed (muted) the whole time: the output is A, bit-exact
    run.assertPrimaryOnly(0 until end + 400)
    assertTrue(run.countBoth(0 until end) > 10_000)
  }

  // ---- 7-9: underruns around the join-in ------------------------------------------------------

  @Test
  fun primaryStallBeforeJoinParksTheDeck() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    // A stalls ~300 ms at clip 3 s (the ring first plays out what it holds)
    run.stall(run.world.producerOf(run.aSeg!!), run.aSegFrameOfClip(fx.fr(3.0)), gapTicks = 30)
    run.runUntil(2_000) { run.primaryClipNext() >= fx.fr(2.5) }
    val before = run.channels()
    run.untilEnd()
    run.assertDone()
    val after = run.channels()
    val primaryUnderrun = after.getValue("primary").underrunFrames - before.getValue("primary").underrunFrames
    val deckHeld = after.getValue("deck").heldFrames - before.getValue("deck").heldFrames
    val deckDropped = after.getValue("deck").droppedFrames - before.getValue("deck").droppedFrames
    assertTrue("primary underran $primaryUnderrun frames", primaryUnderrun >= 2_000)
    // the parked deck kept exactly the primary's place: held - dropped = A's gap, frame for frame
    assertEquals(primaryUnderrun, deckHeld - deckDropped)
    assertTrue("deck held $deckHeld frames", deckHeld >= primaryUnderrun)
    val j = run.done!!["join_in_frame"] as Long
    run.finishOnPrimary(j + 2_000)
    assertEquals(fx.timeline.joinIn, run.primaryClip(j))
    assertEquals(fx.timeline.joinIn, run.deckClip(j))
    // every frame that mixed both carried the same clip frame (the muted deck never drifted audibly)
    run.assertIdentity(0 until run.seekFrame, minBoth = 30_000)
  }

  @Test
  fun stallInsideTheLastStepBeforeTheJoinFailsTheGuardAndReschedules() {
    val fx = DjFixture(8_000)
    // A starts 40 frames off the 10 ms grid, so the join frame lies mid-tick: the last step before
    // the tick that mixes it cannot see the stall
    val run = DjRun(fx, aLeadFrames = 4_040)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    // A's decoder stops 5 frames before the join frame; the ring hides it until the last step
    val fromFrame = run.aSegFrameOfClip(fx.timeline.joinIn)
    run.stall(run.world.producerOf(run.aSeg!!), fromFrame - 5, gapTicks = 8)
    run.untilEnd()
    run.assertDone()
    val joins = run.handoff.joinInOps
    assertEquals(2, joins.size)
    assertEquals(LoggeRythmMixerCore.OpStatus.FAILED, joins[0].status)
    assertEquals("mixer-splice-position-mismatch", joins[0].failure)
    assertTrue(joins[0].message!!, joins[0].message!!.contains("expected $fromFrame"))
    assertEquals(LoggeRythmMixerCore.OpStatus.DONE, joins[1].status)
    assertEquals(3, run.done!!["splice_attempts"]) // two join-ins, one join-out
    assertTrue(run.world.reports.isEmpty())
    val j2 = joins[1].mixerFrame
    assertEquals(run.done!!["join_in_frame"], j2)
    run.finishOnPrimary(j2 + 2_000)
    assertEquals(run.primaryClip(j2), run.deckClip(j2))
    run.assertIdentity(0 until run.seekFrame, minBoth = 30_000)
    run.assertRamp(j2, fx.timeline.joinRamp, from = "primary")
  }

  /**
   * #9. The mixer refuses a splice whose target has less than the ramp buffered
   * (mixer-splice-target-not-ready), so a deck (target) stall inside [J, J+ramp) can never play:
   * the first join fails, the handoff realigns and joins exactly once the deck recovered. An
   * underrun that does land inside the ramp comes from the source side (the primary at join-in);
   * the end marker sees it and the run notices dj-join-in-glitched and continues to Done.
   */
  @Test
  fun deckUnderrunInsideJoinRampIsNoticedGlitched() {
    val fx = DjFixture(8_000)
    val t = fx.timeline

    // the deck's decoder would stall 300 frames into the join ramp: the splice is refused
    val refused = DjRun(fx)
    assertTrue(refused.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    refused.stall(refused.world.producerOf(refused.deckSeg!!), t.joinIn - t.deckStart + 300, gapTicks = 5)
    refused.untilEnd()
    refused.assertDone(expectNoDeckUnderrun = false)
    val joins = refused.handoff.joinInOps
    assertEquals(LoggeRythmMixerCore.OpStatus.FAILED, joins.first().status)
    assertEquals("mixer-splice-target-not-ready", joins.first().failure)
    assertTrue(joins.first().message!!, joins.first().message!!.contains("only 300 of ${t.joinRamp} frames buffered"))
    assertEquals(LoggeRythmMixerCore.OpStatus.DONE, joins.last().status)
    assertEquals(1L, refused.channels().getValue("deck").underrunEvents)
    val j1 = joins.last().mixerFrame
    refused.finishOnPrimary(j1 + t.joinRamp + 400)
    refused.assertIdentity(j1 until j1 + t.joinRamp, expectBoth = true)
    refused.assertRamp(j1, t.joinRamp, from = "primary")

    // the primary's decoder stalls 300 frames into the join ramp: the ramp mixes different content
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.stall(run.world.producerOf(run.aSeg!!), run.aSegFrameOfClip(t.joinIn + 300), gapTicks = 5)
    run.untilEnd()
    run.assertDone(expectNoNotices = false)
    val j = run.done!!["join_in_frame"] as Long
    assertEquals(LoggeRythmMixerCore.OpStatus.DONE, run.handoff.joinInOps.single().status)
    val primaryUnderrun = run.channels().getValue("primary").underrunFrames
    assertEquals(1L, run.channels().getValue("primary").underrunEvents)
    assertTrue("primary underran $primaryUnderrun frames", primaryUnderrun in 1L until t.joinRamp - 300)
    val glitch = run.notices.single()
    assertEquals("dj-join-in-glitched", glitch.code)
    // the primary (the leader at join-in) lags the deck by its gap: offset = p - (d + K) < 0
    assertEquals(-primaryUnderrun, glitch.detail["offset_frames"])
    assertEquals("none", glitch.detail["missing"])
    assertEquals(j + t.joinRamp - 1, glitch.detail["check_frame"])
    run.finishOnPrimary(j + t.joinRamp + 400)
    run.assertIdentity(j until j + 300, expectBoth = true)
  }

  // ---- 10-12: declines before anything is audible ---------------------------------------------

  @Test
  fun armTooCloseToLatestJoinInDeclinesStartTooLate() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx)
    val t = fx.timeline
    run.prepareAtClip(t.latestJoinIn - t.frames(800))
    val arm = run.arm()
    assertEquals("dj-start-too-late", (arm as LoggeRythmDjHandoff.Arm.Declined).failure.code)
    assertTrue((arm.failure.detail["late_frames"] as Long) > 0)
    assertEquals(LoggeRythmDjHandoff.Phase.IDLE, run.handoff.phase)
    assertFalse(run.world.deck.alignmentPending())
    assertEquals(1f, run.world.deck.transitionGainNow())
  }

  @Test
  fun quietAIsUnconfirmedAndDeclines() {
    val fx = DjFixture(8_000, aContent = AContent.SILENT)
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.untilEnd()
    assertEquals("dj-align-a-unconfirmed", run.failed!!.code)
    assertEquals("quiet", run.failed!!.detail["last_result"])
    run.handoff.abort(LoggeRythmDjHandoff.AbortKind.JUMP)
    val end = run.world.core.nextMixerFrame()
    run.stopDeck()
    run.tickUntilHeard(end)
    run.assertPrimaryOnly(0 until end)
  }

  @Test
  fun tonalAIsAmbiguousAndDeclines() {
    val fx = DjFixture(8_000, aContent = AContent.SINE)
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.untilEnd()
    assertEquals("dj-align-a-unconfirmed", run.failed!!.code)
    assertEquals("ambiguous", run.failed!!.detail["last_result"])
    assertFalse(run.handoff.committed)
  }

  // ---- 13-17: the B side -----------------------------------------------------------------------

  @Test
  fun bSkewTrimmedCrossItemAndUntrimmedSameItem() {
    val delay = 1_105
    val skips = ArrayList<Long>()
    // physical truth: a cross-item seek reconfigures (Media3 trims the encoder delay); after A ended
    // under the clip B is the current item, and the self-seek within it after audio flowed does not
    for (aEndsUnderClip in listOf(false, true)) {
      val physicallyTrimmed = !aEndsUnderClip
      val fx = DjFixture(8_000, bMime = MimeTypes.AUDIO_MPEG, bStartSkipS = 0.1)
      val truth = LoggeRythmDjSourceTiming.of(MimeTypes.AUDIO_MPEG, 8_000, delay, physicallyTrimmed, "c2.android.mp3.decoder", 0.1)
      // the controller's input: the trim tracker fed the primary's events of that variant (A is
      // window 0, B window 1); a wrong answer moves the prior by D = 1105 frames > M = 800
      val trim = LoggeRythmDjTrimTracker()
      trim.onPlaybackStateChanged(Player.STATE_READY)
      trim.onAudioPositionAdvancing()
      if (aEndsUnderClip) {
        trim.onPositionDiscontinuity(Player.DISCONTINUITY_REASON_AUTO_TRANSITION, 0, 1)
        trim.onMediaItemTransition(Player.MEDIA_ITEM_TRANSITION_REASON_AUTO)
        trim.onAudioPositionAdvancing()
        trim.onPositionDiscontinuity(Player.DISCONTINUITY_REASON_SEEK, 1, 1)
      } else {
        trim.onPositionDiscontinuity(Player.DISCONTINUITY_REASON_SEEK, 0, 1)
        trim.onMediaItemTransition(Player.MEDIA_ITEM_TRANSITION_REASON_SEEK)
      }
      val passed = LoggeRythmDjSourceTiming.of(MimeTypes.AUDIO_MPEG, 8_000, delay, trim.trimmed, "c2.android.mp3.decoder", 0.1)
      val run = DjRun(
        fx,
        bTiming = passed,
        bSkewTrue = truth.skewFrames.toInt(),
        aEndsAtClip = if (aEndsUnderClip) fx.fr(7.2) else null,
      )
      assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
      run.untilEnd()
      run.assertDone()
      assertEquals(aEndsUnderClip, run.aEndedSeg != null)
      skips += run.done!!["b_skew_frames"] as Long
      run.assertJoinOutExact()
    }
    assertEquals(delay.toLong(), skips[0] - skips[1])
  }

  @Test
  fun bLandingAheadIsHeldAndBehindIsDropped() {
    for ((landing, sign) in listOf(2_000 to 1L, -2_400 to -1L)) {
      val fx = DjFixture(8_000)
      val run = DjRun(fx, landingError = landing)
      assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
      run.untilEnd()
      run.assertDone()
      val correction = run.done!!["b_correction_frames"] as Long
      // without a landing error the seek lead minus the seek latency is held: 250 ms - 3 ticks
      val leadHold = fx.timeline.frames(250) - 3 * run.tickFrames
      assertEquals("b_correction_frames $correction for landing $landing", leadHold + landing, correction)
      assertEquals(sign, java.lang.Long.signum(correction - leadHold).toLong())
      run.assertJoinOutExact()
      assertTrue(run.assertWarmupMuted() > 0)
    }
  }

  @Test
  fun bVbrPtsErrorIsCorrectedAndNoticed() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx, vbrPtsError = 320)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.untilEnd()
    run.assertDone(expectNoNotices = false)
    val notice = run.notices.single()
    assertEquals("dj-b-prior-off", notice.code)
    assertEquals(-320L, notice.detail["residual_frames"])
    run.assertJoinOutExact()
  }

  @Test
  fun deckUnderrunInClipIsNoticedAndJoinOutStaysExact() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.stall(run.world.producerOf(run.deckSeg!!), fx.fr(9.0) - fx.timeline.deckStart, gapTicks = 5)
    run.untilEnd()
    run.assertDone(expectNoNotices = false, expectNoDeckUnderrun = false)
    assertEquals(listOf("dj-deck-underrun"), run.notices.map { it.code })
    assertEquals(1L, run.notices.single().detail["events"])
    assertEquals(1L, run.channels().getValue("deck").underrunEvents)
    run.assertJoinOutExact()
  }

  @Test
  fun quietBTailJoinsOnPriorAndNotices() {
    val fx = DjFixture(8_000, bZero = true)
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.untilEnd()
    run.assertDone(expectNoNotices = false)
    val notice = run.notices.single()
    assertEquals("dj-align-b-unconfirmed", notice.code)
    assertEquals("quiet", notice.detail["last_result"])
    assertEquals(0, notice.detail["confirmations"])
    val t = fx.timeline
    val s = run.done!!["join_out_frame"] as Long
    run.finishOnPrimary(s + t.joinRamp + 400)
    val deadline = t.latestJoinOut - t.frames(400) - t.frames(100)
    assertTrue("join-out at deck clip ${run.deckClip(s)}", run.deckClip(s)!! >= deadline)
    run.assertIdentity(s until s + t.joinRamp, expectBoth = true)
  }

  // ---- 18-20: B failures -----------------------------------------------------------------------

  @Test
  fun bDisagreementFallsBackToAlignedCut() {
    val fx = DjFixture(8_000)
    // the primary's B skips 40 frames every 200 ms: every measurement moves K again
    val run = DjRun(fx, bSkip = 1_600 to 20)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.untilEnd()
    assertEquals("dj-align-b-disagrees", run.failed!!.code)
    assertTrue(run.handoff.committed)
    val end = run.cutUntilScheduled(run.handoff.handBack { })
    run.runUntil(100) { run.world.core.nextMixerFrame() > end }
    assertNull(run.handoff.finishCut())
    assertEquals(1f, run.world.primary.transitionGainNow())
    assertEquals(0f, run.world.deck.transitionGainNow())
    run.finishOnPrimary(end + 2_000)
    val ramp = fx.timeline.frames(10)
    run.assertRamp(end - ramp, ramp, from = "deck")
    run.assertPrimaryOnly(end until end + 2_000)
  }

  @Test
  fun joinOutTargetNotReadyRetriesThenCuts() {
    val fx = DjFixture(8_000)
    // the primary's decoder keeps only ~15 ms buffered: never enough for a 150 ms join ramp
    val run = DjRun(fx, bTrickleFrames = 200)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.untilEnd()
    assertEquals("dj-join-out-failed", run.failed!!.code)
    assertEquals("mixer-splice-target-not-ready", run.failed!!.detail["mixer_failure"])
    val joins = run.handoff.joinOutOps
    assertEquals(4, joins.size)
    assertTrue(joins.all { it.status == LoggeRythmMixerCore.OpStatus.FAILED && it.failure == "mixer-splice-target-not-ready" })
    assertEquals("dj-align-b-unconfirmed", run.notices.single().code)
    val end = run.cutUntilScheduled(run.handoff.handBack { })
    run.runUntil(100) { run.world.core.nextMixerFrame() > end }
    assertNull(run.handoff.finishCut())
    assertEquals(1f, run.world.primary.transitionGainNow())
    assertEquals(0f, run.world.deck.transitionGainNow())
    run.stopDeck()
    run.tickUntilHeard(end + 400)
    run.assertPrimaryOnly(end until end + 400)
  }

  @Test
  fun primaryNeverDeliversAfterSeek() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx, primaryNeverReturns = true)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.untilEnd()
    assertEquals("dj-primary-no-frames", run.failed!!.code)
    assertEquals("seeking", run.failedStage)
    val deadline = fx.timeline.latestJoinOut - fx.timeline.frames(500)
    assertEquals(deadline, run.deckClipNext() - (run.deckClipNext() - deadline).coerceIn(0L, run.tickFrames - 1))
    assertEquals(LoggeRythmDjHandoff.Cut.Waiting, run.handoff.handBack { })
    assertEquals("the deck keeps B audible meanwhile", 1f, run.world.deck.transitionGainNow())
    run.tick()
    assertEquals(LoggeRythmDjHandoff.Cut.Waiting, run.handoff.cutStep { })
    assertEquals(LoggeRythmDjHandoff.Cut.Unmuted("cut-timeout"), run.handoff.forceCut("cut-timeout"))
    repeat(3) { run.tick() }
    assertEquals(1f, run.world.primary.transitionGainNow())
    assertEquals(0f, run.world.deck.transitionGainNow())
  }

  // ---- 21: abort matrix ------------------------------------------------------------------------

  @Test
  fun abortMatrixJumpInAlignA() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.runUntil(1_000) { run.primaryClipNext() >= fx.fr(3.0) }
    assertEquals(LoggeRythmDjHandoff.Phase.ALIGN_A, run.handoff.phase)
    assertEquals(LoggeRythmDjHandoff.AbortResult(true, null), run.handoff.abort(LoggeRythmDjHandoff.AbortKind.JUMP))
    run.stepping = false
    val end = run.world.core.nextMixerFrame()
    run.stopDeck()
    run.tickUntilHeard(end + 800)
    run.assertPrimaryOnly(0 until end + 800)
    assertEquals(1f, run.world.primary.transitionGainNow())
    assertEquals(0f, run.world.deck.transitionGainNow())
    assertFalse(run.world.deck.alignmentPending())
  }

  @Test
  fun abortMatrixJumpMidJoinInRamp() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.runUntil(2_000) { run.handoff.committed }
    val j = run.handoff.joinInOps.last().mixerFrame
    val now = run.world.core.nextMixerFrame()
    assertTrue("abort inside the ramp: next $now, join $j", now > j && now < j + fx.timeline.joinRamp)
    assertEquals(LoggeRythmDjHandoff.AbortResult(true, null), run.handoff.abort(LoggeRythmDjHandoff.AbortKind.JUMP))
    run.stepping = false
    run.runUntil(10) { run.world.core.nextMixerFrame() >= now + fx.timeline.frames(10) }
    assertEquals(1f, run.world.primary.transitionGainNow())
    assertEquals(0f, run.world.deck.transitionGainNow())
  }

  @Test
  fun abortMatrixPauseInClipBeforeAOnlyEndKeepsThePlace() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.runUntil(2_000) { run.handoff.phase == LoggeRythmDjHandoff.Phase.CLIP && run.deckClipNext() >= fx.fr(6.75) }
    run.pauseAndExpect(LoggeRythmDjHandoff.AbortResult(true, null))
    // after the resume A continues with the clip frame after the last one the deck played
    val at = run.abortFrame
    assertEquals(run.deckClip(at - 1)!! + 1, run.primaryClip(at))
    assertEquals(1f, run.world.primary.transitionGainNow())
  }

  @Test
  fun abortMatrixPauseInClipWithAWrongAPriorKeepsThePlace() {
    // the join aligned on the measured K_A (residual -96 against the prior): the pause must too
    val fx = DjFixture(8_000)
    val run = DjRun(fx, skewATrue = 96, skewAPassed = 0)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.runUntil(2_000) { run.handoff.phase == LoggeRythmDjHandoff.Phase.CLIP && run.deckClipNext() >= fx.fr(6.75) }
    assertEquals(-96L, run.notices.single { it.code == "dj-a-prior-off" }.detail["residual_frames"])
    run.pauseAndExpect(LoggeRythmDjHandoff.AbortResult(true, null))
    assertNull("aligned already: nothing to drop", run.handoff.pauseDropOp)
    val at = run.abortFrame
    assertEquals(run.deckClip(at - 1)!! + 1, run.primaryClip(at))
  }

  @Test
  fun abortMatrixPauseAfterAPrimaryRebufferInClipDropsItOntoTheDeck() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    // the muted primary rebuffers 30 ms in CLIP while the deck plays on: it falls behind
    run.stall(run.world.producerOf(run.aSeg!!), run.aSegFrameOfClip(fx.fr(6.5)), gapTicks = 3)
    run.runUntil(2_000) { run.handoff.phase == LoggeRythmDjHandoff.Phase.CLIP && run.deckClipNext() >= fx.fr(6.75) }
    assertTrue(run.channels().getValue("primary").underrunFrames > 0)
    // pauseAndExpect closes the handoff right after the abort, like the controller's endRun
    run.pauseAndExpect(LoggeRythmDjHandoff.AbortResult(true, null))
    val drop = run.handoff.pauseDropOp!!
    assertEquals(LoggeRythmMixerCore.OpStatus.DONE, drop.status)
    val at = run.abortFrame
    assertEquals(run.deckClip(at - 1)!! + 1, run.primaryClip(at))
  }

  @Test
  fun abortRecordsOnlyWhatNobodyRecordedYet() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.runUntil(1_000) { run.handoff.phase == LoggeRythmDjHandoff.Phase.ALIGN_A && run.primaryClipNext() >= fx.fr(2.0) }
    val h = run.handoff
    assertNull("user actions are logged only", h.abortFailure("paused", isFailure = false, alreadyRecorded = false))
    val aborted = h.abortFailure("playback-suppressed", isFailure = true, alreadyRecorded = false)!!
    assertEquals("dj-aborted-playback-suppressed", aborted.code)
    recorded += "align-a" to aborted
    // a run that failed and is handing back already recorded its cause: the abort only ends the cut
    assertNull(h.abortFailure("playback-suppressed", isFailure = true, alreadyRecorded = true))
    assertNull(h.mixerFailure())
    assertEquals("dj-align-a-timeout", h.timeoutFailure().code)
  }

  @Test
  fun abortMatrixPauseInClipAfterAOnlyEndDiscardsTheQueuedMix() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.runUntil(2_000) { run.handoff.phase == LoggeRythmDjHandoff.Phase.CLIP }
    // the controller's next step would seek; pause before it, with the deck past pure A
    run.stepping = false
    run.runUntil(2_000) { run.deckClipNext() >= fx.timeline.aOnlyEnd + 80 }
    val primary = run.aSeg!!
    primary.pause()
    assertEquals(
      LoggeRythmDjHandoff.AbortResult(false, "clip-stretched"),
      run.handoff.abort(LoggeRythmDjHandoff.AbortKind.PAUSE),
    )
    run.stopDeck()
    run.tick()
    assertEquals(1, run.world.sink.flushes)
    assertEquals(0, run.world.sink.queuedFrames())
  }

  @Test
  fun abortMatrixPauseInAlignBIsAligned() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.runUntil(3_000) { run.handoff.phase == LoggeRythmDjHandoff.Phase.ALIGN_B && run.deckClipNext() >= fx.fr(9.0) }
    run.pauseAndExpect(LoggeRythmDjHandoff.AbortResult(true, null), primary = run.bSeg!!)
    val at = run.abortFrame
    assertEquals(run.deckClip(at - 1)!! + 1, run.primaryClip(at))
    assertEquals(0, run.world.sink.flushes)
  }

  @Test
  fun abortMatrixPauseAfterADeckUnderrunInClipIsUnaligned() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.stall(run.world.producerOf(run.deckSeg!!), fx.fr(6.6) - fx.timeline.deckStart, gapTicks = 3)
    run.runUntil(2_000) { run.handoff.phase == LoggeRythmDjHandoff.Phase.CLIP && run.deckClipNext() >= fx.fr(7.0) }
    assertTrue(run.channels().getValue("deck").underrunFrames > 0)
    val primary = run.aSeg!!
    primary.pause()
    assertEquals(
      LoggeRythmDjHandoff.AbortResult(false, "primary-ahead"),
      run.handoff.abort(LoggeRythmDjHandoff.AbortKind.PAUSE),
    )
    assertFalse("a paused segment is never held", run.world.primary.alignmentPending())
  }

  // ---- 22-25: hand-back, mixer failure, arm preconditions --------------------------------------

  @Test
  fun handBackFromClipBeforeAOnlyEndIsSeamless() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.runUntil(2_000) { run.handoff.phase == LoggeRythmDjHandoff.Phase.CLIP && run.deckClipNext() >= fx.fr(6.8) }
    run.stepping = false
    val cut = run.handoff.handBack { }
    val end = (cut as LoggeRythmDjHandoff.Cut.Scheduled).endFrame
    run.runUntil(100) { run.world.core.nextMixerFrame() > end }
    assertNull(run.handoff.finishCut())
    run.finishOnPrimary(end + 2_000)
    val ramp = fx.timeline.frames(10)
    run.assertIdentity(end - ramp until end, expectBoth = true)
    run.assertRamp(end - ramp, ramp, from = "deck")
    run.assertPrimaryOnly(end until end + 2_000)
    // A continues with the clip frame after the last one the cut ramp mixed
    assertEquals(run.primaryClip(end - 1)!! + 1, run.primaryClip(end))
  }

  @Test
  fun targetMovedAtTheSeekHandsBackAlignedOnSideA() {
    // render.py seeks well before a_only_end (primary_seek ~ cue - 1.7 s); B moved, so no seek
    val fx = DjFixture(8_000)
    val timeline = LoggeRythmDjTimeline.of(fx.clip.copy(primarySeekS = 6.9), 150)
    val run = DjRun(fx, timeline = timeline, refuseSeek = true)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.untilEnd()
    assertEquals("dj-target-moved", run.failed!!.code)
    assertEquals("clip", run.failedStage)
    assertTrue(run.handoff.committed)
    val cut = run.handoff.handBack { }
    assertEquals(LoggeRythmDjHandoff.Side.A, run.handoff.handBackSide)
    val end = (cut as LoggeRythmDjHandoff.Cut.Scheduled).endFrame
    run.runUntil(100) { run.world.core.nextMixerFrame() > end }
    assertNull(run.handoff.finishCut())
    run.finishOnPrimary(end + 2_000)
    val ramp = fx.timeline.frames(10)
    run.assertIdentity(end - ramp until end, expectBoth = true)
    run.assertPrimaryOnly(end until end + 2_000)
    assertEquals(run.primaryClip(end - 1)!! + 1, run.primaryClip(end))
  }

  @Test
  fun mixerFailureMidRunCleanupNeverThrows() {
    val fx = DjFixture(8_000)
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.runUntil(2_000) { run.handoff.phase == LoggeRythmDjHandoff.Phase.CLIP }
    run.world.sink.failOnWrite = IllegalStateException("invariant broken")
    try {
      run.world.tick()
      fail("the tick must surface the internal failure")
    } catch (expected: IllegalStateException) {
      assertEquals("invariant broken", expected.message)
    }
    assertTrue(run.world.core.isFailed())
    // a dead mixer fires no step again: every other path names it instead of its symptom
    val stopped = run.handoff.abortFailure("playback-stopped", isFailure = true, alreadyRecorded = false)!!
    assertEquals("dj-mixer-failed", stopped.code)
    assertEquals("playback-stopped", stopped.detail["abort_reason"])
    recorded += "clip" to stopped
    assertEquals("dj-mixer-failed", run.handoff.abortFailure("paused", isFailure = false, alreadyRecorded = false)!!.code)
    assertNull(run.handoff.abortFailure("paused", isFailure = false, alreadyRecorded = true))
    val deckError = run.handoff.mixerFailure("error_code" to 5002, "error_name" to "ERROR_CODE_AUDIO_TRACK_WRITE_FAILED")!!
    assertEquals("dj-mixer-failed", deckError.code)
    recorded += "clip" to deckError
    assertEquals("dj-mixer-failed", run.handoff.timeoutFailure().code)
    assertEquals(LoggeRythmDjHandoff.Cut.Unmuted("mixer-failed"), run.handoff.handBack { })
    assertNull(run.handoff.finishCut())
    assertEquals(LoggeRythmDjHandoff.Cut.Unmuted("cut-timeout"), run.handoff.forceCut("cut-timeout"))
    run.handoff.abort(LoggeRythmDjHandoff.AbortKind.PAUSE)
    run.handoff.close()
    val next = LoggeRythmDjHandoff(run.world.core, run.world.primaryLane, run.world.deckLane, fx.timeline, markerSink = { })
    val arm = next.arm(run.aTiming)
    assertEquals("dj-mixer-failed", (arm as LoggeRythmDjHandoff.Arm.Declined).failure.code)
    recorded += "plan" to arm.failure
  }

  @Test
  fun rateMismatchDeclinesBeforeScheduling() {
    val fx = DjFixture(8_000)
    val clip44 = fx.clip.copy(sampleRate = 44_100, aSampleRate = 44_100, bSampleRate = 44_100)
    val run = DjRun(fx, timeline = LoggeRythmDjTimeline.of(clip44, 150))
    run.prepare(0.7)
    val arm = run.arm()
    val failure = (arm as LoggeRythmDjHandoff.Arm.Declined).failure
    assertEquals("dj-rate-mismatch", failure.code)
    assertEquals(44_100, failure.detail["clip_rate"])
    assertEquals(8_000, failure.detail["mix_rate"])
    assertFalse(run.world.deck.alignmentPending())
    assertEquals(1f, run.world.deck.transitionGainNow())
  }

  @Test
  fun inexactMappingDeclines() {
    val run = DjRun(DjFixture(8_000))
    run.prepare(0.7)
    run.world.primaryLane.map = run.world.primaryLane.map!!.copy(exact = false)
    val failure = (run.arm() as LoggeRythmDjHandoff.Arm.Declined).failure
    assertEquals("dj-mapping-inexact", failure.code)
    assertEquals("a", failure.detail["side"])
    assertFalse(run.world.deck.alignmentPending())
  }

  @Test
  fun primaryGainBusyDeclines() {
    val run = DjRun(DjFixture(8_000))
    run.prepare(0.7)
    run.world.core.retargetGain(run.world.primary, 0, 0.5f, LoggeRythmGainCurve.LINEAR)
    val failure = (run.arm() as LoggeRythmDjHandoff.Arm.Declined).failure
    assertEquals("dj-primary-gain-busy", failure.code)
    assertEquals(500, failure.detail["primary_gain_permille"])
    assertEquals(1f, run.world.deck.transitionGainNow())
  }

  @Test
  fun notReadyUntilPrimaryIsMapped() {
    val run = DjRun(DjFixture(8_000))
    run.prepare(0.7)
    val mapping = run.world.primaryLane.map
    run.world.primaryLane.map = null
    val notReady = run.arm()
    assertEquals("dj-primary-unmapped", (notReady as LoggeRythmDjHandoff.Arm.NotReady).failure.code)
    assertEquals(LoggeRythmDjHandoff.Phase.IDLE, run.handoff.phase)
    assertFalse(run.world.deck.alignmentPending())
    run.tick()
    run.world.primaryLane.map = mapping
    assertEquals(LoggeRythmDjHandoff.Arm.Armed(8_000), run.arm())
    assertEquals(LoggeRythmDjHandoff.Phase.ALIGN_A, run.handoff.phase)
  }

  // ---- 26-27 -----------------------------------------------------------------------------------

  @Test
  fun realRateHappyPathAt44100() {
    happyPath(44_100)
  }

  @Test
  fun everyFailureFitsTheDiagnosticsSchema() {
    // in-run failures with the most extras the handoff gives, on a real run's summary
    val fx = DjFixture(8_000)
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    run.runUntil(200) { run.primaryClipNext() >= fx.fr(1.5) }
    assertEquals(
      listOf(
        "sample_rate", "entry_frame", "entry_late_frames", "a_skew_frames", "a_prior_k_frames", "a_k_frames",
        "a_correction_frames", "join_in_frame", "b_skew_frames", "b_prior_k_frames", "b_k_frames", "b_correction_frames",
        "join_out_frame", "measurements", "splice_attempts", "last_lag_frames", "last_peak_permille",
      ),
      run.handoff.summary().keys.toList(),
    )
    val worst = run.handoff.failExternally(
      "dj-deck-error",
      "deck player error",
      "error_code" to 5001,
      "error_name" to "ERROR_CODE_AUDIO_TRACK_INIT_FAILED",
      "mixer_failure" to "mixer-rate-mismatch",
      "channel_rate" to 48_000,
      "mix_rate" to 44_100,
    )
    assertEquals(22, worst.detail.size)
    recorded += "align-a" to worst
    try {
      run.handoff.failExternally("dj-too-much", "x", *Array(6) { "k$it" to it })
      fail("six extras do not fit the schema")
    } catch (expected: IllegalArgumentException) {
      assertTrue(expected.message!!.contains("dj-too-much"))
    }
    // the plan-stage failures the controller builds (§7), with their extras and no run summary
    val plan = listOf(
      "dj-no-session-for-origin" to mapOf(),
      "dj-quality-mismatch" to mapOf("from_quality" to "lossless", "to_quality" to "account-default"),
      "dj-loudness-boost-differs" to mapOf("a_boost_mb" to 300, "b_boost_mb" to 0),
      "dj-plan-fetch-failed" to mapOf("error_class" to "IOException", "http_status" to 503),
      "dj-plan-invalid" to mapOf("error" to "dj-plan-field-invalid: No value for sample_rate"),
      "dj-clip-download-failed" to mapOf("error_class" to "IOException", "http_status" to 404),
      "dj-clip-timeline-invalid" to mapOf("what" to "pure-b-window-too-short"),
      "dj-start-too-late" to mapOf("late_frames" to 4_410L, "sample_rate" to 44_100),
      "dj-crossfade-already-running" to mapOf(),
      "dj-deck-prepare-failed" to mapOf("error_code" to 2005, "error_name" to "ERROR_CODE_IO_FILE_NOT_FOUND"),
      "dj-deck-not-ready" to mapOf(),
      "dj-deck-late" to mapOf(),
      "dj-session-changed" to mapOf("player_session" to 17, "mixer_session" to 23),
      "dj-unverified-primary-timing" to mapOf("side" to "a", "decoder" to "c2.exynos.mp3.decoder", "mime" to "audio/mpeg"),
      "dj-source-codec-mismatch" to mapOf("side" to "a", "expected_mime" to "audio/flac", "playing_mime" to "audio/mpeg"),
      "dj-rate-mismatch" to mapOf("clip_rate" to 44_100, "a_rate" to 48_000, "b_rate" to 44_100, "primary_rate" to 48_000, "mix_rate" to 44_100),
      "dj-aborted-unexpected-discontinuity" to mapOf(),
      "dj-pause-unaligned" to mapOf("why" to "primary-ahead", "reason" to "paused"),
      "dj-cut-unaligned" to mapOf("why" to "clip-stretched", "side" to "a"),
      "dj-fallback-ramp-failed" to mapOf("mixer_failure" to "mixer-splice-target-not-ready"),
    )
    plan.forEach { (code, extras) ->
      recorded += "plan" to LoggeRythmDjHandoff.Failure(code, code, run.handoff.summary() + extras)
    }
    recordAll(recorded.toList())
  }

  // ---- shared scenario -------------------------------------------------------------------------

  private fun happyPath(rate: Int) {
    val fx = DjFixture(rate)
    val t = fx.timeline
    val run = DjRun(fx)
    assertTrue(run.startAndArm(0.7) is LoggeRythmDjHandoff.Arm.Armed)
    val deck = run.deckSeg!!
    run.untilEnd()
    run.assertDone()
    val summary = run.done!!
    // the pre-rolled deck's first frame entered exactly where the arm's hold planned it
    assertEquals(summary["entry_frame"], deck.firstMixedFrame())
    assertEquals(0L, summary["entry_late_frames"])
    assertEquals(summary["a_prior_k_frames"], summary["a_k_frames"])
    assertEquals(summary["b_prior_k_frames"], summary["b_k_frames"])
    assertEquals(2, summary["splice_attempts"])
    val joinIn = summary["join_in_frame"] as Long
    val joinOut = summary["join_out_frame"] as Long
    val ramp = t.joinRamp
    run.finishOnPrimary(joinOut + ramp + rate / 2)

    // join-in: exactly where the primary plays A's join-in sample
    val j = run.firstFrame { run.primaryClip(it) == t.joinIn }
    assertEquals(j, joinIn)
    assertEquals(t.joinIn, run.deckClip(j))
    run.assertPrimaryOnly(0 until j)
    run.assertRamp(j, ramp, from = "primary")
    run.assertIdentity(j until j + ramp, expectBoth = true)
    run.assertDeckOnly(j + ramp until joinOut)

    // the self-seek target at the first step past primary_seek (§4.5)
    val (positionMs, cD) = run.seeks.single()
    assertTrue("seek at clip frame $cD", cD >= t.primarySeek && cD < t.primarySeek + run.tickFrames)
    assertEquals(Math.floorDiv((cD + t.frames(250) + t.bOffset - t.bSkewEstimate) * 1000, rate.toLong()), positionMs)

    // join-out: exactly at the deck's join-out clip frame; B on the primary from there
    val s = run.firstFrame(from = j) { run.deckClip(it) == t.joinOut }
    assertEquals(s, joinOut)
    run.assertRamp(s, ramp, from = "deck")
    run.assertIdentity(s until s + ramp, expectBoth = true)
    run.assertPrimaryOnly(s + ramp until s + ramp + rate / 2)
  }

  /** Writes every (stage, failure) through a real diagnostics recorder with consent on. */
  private fun recordAll(items: List<Pair<String, LoggeRythmDjHandoff.Failure>>) {
    if (items.isEmpty()) return
    val dir = Files.createTempDirectory("dj-handoff-diag").toFile()
    val executor = Executors.newSingleThreadExecutor()
    val diag = LoggeRythmTransitionDiagnostics(
      outbox = LoggeRythmDiagnosticsOutbox(File(dir, "outbox.jsonl")),
      consentStore = LoggeRythmDiagnosticsConsentStore(File(dir, "consent.json")),
      appVersionSource = { "1.0.0 (1)" },
      deviceSource = { LoggeRythmDiagnosticsDevice("JVM", 35) },
      log = { _, _ -> },
      executor = executor,
    )
    try {
      diag.setConsent(LoggeRythmDiagnosticsConsent(transitions = true, audioPerformance = true, includeTracks = true))
      val stats = LoggeRythmTransitionDiagnostics.MIXER_STAT_KEYS.associateWith { 1L }
      items.forEach { (stage, failure) ->
        assertTrue("stage $stage", stage in STAGES)
        assertFalse("${failure.code} carries a Double or Float", failure.detail.values.any { it is Double || it is Float })
        diag.record(
          LoggeRythmDiagnosticsKind.DJ,
          failure.code,
          failure.detail + ("stage" to stage),
          fromTrackId = "101",
          toTrackId = "202",
          mixerStats = stats,
        )
      }
      diag.awaitPendingWrites()
      val stored = diag.snapshot().events
      assertEquals(items.map { it.first + "/" + it.second.code }, stored.map { it.detail["stage"].toString() + "/" + it.code })
    } finally {
      diag.close()
      dir.deleteRecursively()
    }
  }

  // ---- fixture and driver ----------------------------------------------------------------------

  private enum class AContent { NOISE, SILENT, SINE }

  /**
   * The clip of §10.4 at [rate]: a_start 10 s, deck_start 1 s, join_in 6.2 s, mix_start 7.5 s,
   * cue 8 s, primary_seek 7.5 s, mix_end 12 s, join_out 13.3 s, duration 16.3 s, b_offset -7 s.
   */
  private class DjFixture(
    val rate: Int,
    aContent: AContent = AContent.NOISE,
    bZero: Boolean = false,
    bMime: String = MimeTypes.AUDIO_FLAC,
    bStartSkipS: Double = 0.0,
  ) {
    private val songFrames = 40 * rate
    val a: ShortArray = when (aContent) {
      AContent.NOISE -> song(seed = 1, frames = songFrames)
      AContent.SILENT -> ShortArray(songFrames * 2)
      AContent.SINE -> ShortArray(songFrames * 2) { (12_000 * sin(2 * PI * 440 * (it / 2) / rate)).roundToInt().toShort() }
    }
    val b: ShortArray = if (bZero) ShortArray(songFrames * 2) else song(seed = 2, frames = songFrames)
    val clip = LoggeRythmDjClip(
      id = CLIP_ID,
      durationS = 16.3,
      aStartS = 10.0,
      bOffsetS = -7.0,
      cueS = 8.0,
      deckStartS = 1.0,
      joinInS = 6.2,
      primarySeekS = 7.5,
      mixStartS = 7.5,
      mixEndS = 12.0,
      joinOutS = 13.3,
      aSpeed = 0.97,
      aStartSkipS = 0.0,
      bStartSkipS = bStartSkipS,
      aMime = MimeTypes.AUDIO_FLAC,
      bMime = bMime,
      sampleRate = rate,
      aSampleRate = rate,
      bSampleRate = rate,
    )
    val timeline = LoggeRythmDjTimeline.of(clip, 150)
    val aStart = timeline.aStart
    val bOffset = timeline.bOffset

    /** The clip FLAC's PCM (stereo int16), rendered like render.py. */
    val pcm: ShortArray = render()

    fun fr(seconds: Double): Long = Math.round(seconds * rate)

    private fun render(): ShortArray {
      val t = timeline
      val n = t.duration.toInt()
      val out = ShortArray(n * 2)
      val noise = Random(3)
      for (c in 0 until n) {
        for (ch in 0..1) {
          val v = when {
            c < t.mixStart -> 32_767.0 * tanh(0.8 * a[((aStart + c) * 2 + ch).toInt()] / 32_767.0)
            c < t.mixEnd -> {
              // A is stretched 0.97x from the cue on; B is never stretched
              val aIndex = if (c < t.cue) aStart + c else aStart + t.cue + Math.round((c - t.cue) * 0.97)
              0.5 * a[(aIndex * 2 + ch).toInt()] + 0.5 * b[((c + bOffset) * 2 + ch).toInt()]
            }
            else -> 0.7 * b[((c + bOffset) * 2 + ch).toInt()]
          }
          out[c * 2 + ch] = (Math.round(v) + noise.nextInt(-2, 3)).coerceIn(-32_768L, 32_767L).toShort()
        }
      }
      return out
    }
  }

  private enum class Kind { A, B, CLIP }

  /** What a segment carries: [song] sample index of segment frame f is [index] (f). */
  private class SegInfo(val song: ShortArray, val kind: Kind, val warmupFrames: Long, val index: (Long) -> Long)

  /** Per mixer frame: which primary / deck segment frame was mixed (compact copy of World.sourceLog). */
  private class FrameLog {
    var pSeg = IntArray(1 shl 16) { -1 }
    var pFrame = LongArray(1 shl 16)
    var dSeg = IntArray(1 shl 16) { -1 }
    var dFrame = LongArray(1 shl 16)
    var size = 0L

    fun put(frame: Long, sources: List<LoggeRythmMixerCore.Source>) {
      while (frame >= pSeg.size) grow()
      for (source in sources) {
        val i = frame.toInt()
        when (source.channel) {
          "primary" -> {
            check(pSeg[i] < 0) { "two primary sources at mixer frame $frame" }
            pSeg[i] = source.segmentId
            pFrame[i] = source.segmentFrame
          }
          "deck" -> {
            check(dSeg[i] < 0) { "two deck sources at mixer frame $frame" }
            dSeg[i] = source.segmentId
            dFrame[i] = source.segmentFrame
          }
          else -> throw AssertionError("unknown channel ${source.channel}")
        }
      }
      size = maxOf(size, frame + 1)
    }

    private fun grow() {
      val n = pSeg.size * 2
      pSeg = pSeg.copyOf(n).also { it.fill(-1, pSeg.size, n) }
      pFrame = pFrame.copyOf(n)
      dSeg = dSeg.copyOf(n).also { it.fill(-1, dSeg.size, n) }
      dFrame = dFrame.copyOf(n)
    }
  }

  /**
   * One DJ run mirroring the controller (§6.4) synchronously: every 10 ms tick the world mixes,
   * markers arrive through the main queue, then [LoggeRythmDjHandoff.step]; a Measure is
   * correlated inline; a SeekPrimary releases the primary's A output and opens its B output
   * [seekLatencyTicks] later with the true skew and the configured errors.
   */
  private inner class DjRun(
    val fx: DjFixture,
    skewATrue: Int = 0,
    skewAPassed: Int = 0,
    private val ptsErrorA: Int = 0,
    private val preRoll: Boolean = true,
    private val deckOpenDelayTicks: Int = 12,
    private val bSkewTrue: Int = 0,
    bTiming: LoggeRythmDjSourceTiming? = null,
    private val landingError: Int = 0,
    private val vbrPtsError: Int = 0,
    private val seekLatencyTicks: Int = 3,
    /** (every, frames): the primary's B skips `frames` content frames every `every` segment frames. */
    private val bSkip: Pair<Int, Int>? = null,
    /** > 0: the primary's B decoder keeps only this many frames buffered. */
    private val bTrickleFrames: Int = 0,
    private val primaryNeverReturns: Boolean = false,
    timeline: LoggeRythmDjTimeline? = null,
    /** The controller refuses the seek (B moved in the queue): `seekNotIssued` + `dj-target-moved`. */
    private val refuseSeek: Boolean = false,
    /** A ends under the clip at this deck clip frame: its output goes, B's plays gaplessly from B's start. */
    private val aEndsAtClip: Long? = null,
    /** Frames the primary's A starts before clip frame 0 (its segment frame 0 is mixer frame 0). */
    aLeadFrames: Long = fx.rate / 2L,
    /** What the controller passes to setExpectedPrimaryGain (B's per-mille gain x duck). */
    private val expectedPrimaryGain: Float = 1f,
  ) {
    val world = World(fx.rate)
    val rate = fx.rate
    val tickFrames = rate / 100L
    private val skewTrueA = skewATrue
    /** A's ffmpeg sample written at primary segment frame 0: the primary started [aLeadFrames] before clip 0. */
    val ffStart = fx.aStart - aLeadFrames
    val aTiming = LoggeRythmDjSourceTiming(MimeTypes.AUDIO_FLAC, rate, 0, true, "c2.android.flac.decoder", skewAPassed.toLong())
    private val bTimingPassed = bTiming ?: LoggeRythmDjSourceTiming(MimeTypes.AUDIO_FLAC, rate, 0, true, "c2.android.flac.decoder", 0)
    lateinit var handoff: LoggeRythmDjHandoff

    var stepping = false
    var ticks = 0
    var done: Map<String, Any?>? = null
    var failed: LoggeRythmDjHandoff.Failure? = null
    var failedStage: String? = null
    val notices = ArrayList<LoggeRythmDjHandoff.Failure>()
    /** (positionMs, deck clip frame) of every SeekPrimary. */
    val seeks = ArrayList<Pair<Long, Long>>()
    var seekFrame = -1L
    var abortFrame = -1L
    var aSeg: LoggeRythmMixerCore.Segment? = null
    var deckSeg: LoggeRythmMixerCore.Segment? = null
    var bSeg: LoggeRythmMixerCore.Segment? = null
    /** The gapless B output after A ended under the clip ([aEndsAtClip]). */
    var aEndedSeg: LoggeRythmMixerCore.Segment? = null
    private var deckOpenAtTick = -1
    private var pendingB: Pair<Long, Int>? = null
    private var trickleSeg: LoggeRythmMixerCore.Segment? = null
    private var trickleNext = 0L
    private val log = FrameLog()
    private val segInfo = HashMap<Pair<String, Int>, SegInfo>()

    init {
      handoff = LoggeRythmDjHandoff(
        world.core,
        world.primaryLane,
        world.deckLane,
        timeline ?: fx.timeline,
        markerSink = { marker -> world.post { handoff.onMarker(marker) } },
      )
    }

    // ---- setup ----

    /** The primary plays A; the deck is pre-rolled; ticks until A's clip frame [armClipS]. */
    fun prepare(armClipS: Double) = prepareAtClip(fx.fr(armClipS))

    fun prepareAtClip(clipFrame: Long) {
      val producer = world.openSegment(
        world.primaryLane,
        fx.a,
        ffStart.toInt(),
        mediaStartFrame = (ffStart - skewTrueA).toInt(),
        play = true,
        ptsErrorFrames = ptsErrorA,
      )
      aSeg = producer.segment
      register(producer.segment, SegInfo(fx.a, Kind.A, 0) { ffStart + it })
      if (preRoll) openDeck(play = false)
      runUntil(10_000) { primaryClipNext() >= clipFrame }
    }

    fun arm(): LoggeRythmDjHandoff.Arm {
      val result = handoff.arm(aTiming)
      when (result) {
        is LoggeRythmDjHandoff.Arm.Armed -> {
          stepping = true
          if (deckSeg != null) deckSeg!!.play() else deckOpenAtTick = ticks + deckOpenDelayTicks
        }
        is LoggeRythmDjHandoff.Arm.Declined -> recorded += "plan" to result.failure
        is LoggeRythmDjHandoff.Arm.NotReady -> recorded += "plan" to result.failure
      }
      return result
    }

    fun startAndArm(armClipS: Double): LoggeRythmDjHandoff.Arm {
      prepare(armClipS)
      return arm()
    }

    private fun openDeck(play: Boolean) {
      val start = fx.timeline.deckStart.toInt()
      val producer = world.openSegment(world.deckLane, fx.pcm, start, start, play)
      deckSeg = producer.segment
      register(producer.segment, SegInfo(fx.pcm, Kind.CLIP, 0) { start + it })
    }

    private fun register(segment: LoggeRythmMixerCore.Segment, info: SegInfo) {
      segInfo[segment.channel.name to segment.id] = info
    }

    fun stall(producer: Producer, segFrame: Long, gapTicks: Int) {
      // the ring (500 ms = 50 ticks) first plays out what the decoder wrote before the stall
      producer.stallAt(segFrame.toInt(), RING_TICKS + gapTicks)
    }

    fun aSegFrameOfClip(clipFrame: Long): Long = clipFrame + fx.aStart - ffStart

    // ---- driving ----

    fun tick() {
      if (deckOpenAtTick == ticks) openDeck(play = true)
      pendingB?.let { (ms, at) ->
        if (at == ticks) {
          pendingB = null
          openB(ms)
        }
      }
      trickle()
      endAUnderTheClip()
      world.tick()
      ticks++
      for ((frame, sources) in world.sourceLog) log.put(frame, sources)
      world.sourceLog.clear()
      if (stepping) {
        handle(handoff.step())
        collectNotices()
      }
    }

    fun runUntil(maxTicks: Int, condition: () -> Boolean) {
      repeat(maxTicks) {
        if (condition()) return
        tick()
      }
      if (!condition()) fail("condition not reached within $maxTicks ticks (phase ${handoff.phase}, failed ${failed?.code}: ${failed?.message})")
    }

    fun untilEnd() = runUntil(5_000) { done != null || failed != null }

    private fun handle(first: LoggeRythmDjHandoff.Step) {
      var step = first
      while (true) {
        when (val s = step) {
          LoggeRythmDjHandoff.Step.Wait -> return
          is LoggeRythmDjHandoff.Step.Measure -> step = handoff.onMeasured(s.snapshot, LoggeRythmDjHandoff.measure(s.snapshot))
          is LoggeRythmDjHandoff.Step.SeekPrimary -> {
            seeks += s.positionMs to deckClipNext()
            if (refuseSeek) {
              handoff.seekNotIssued()
              step = LoggeRythmDjHandoff.Step.Failed(handoff.failExternally("dj-target-moved", "B is no longer at its queue index"))
              continue
            }
            onSeek(s.positionMs)
            return
          }
          is LoggeRythmDjHandoff.Step.Done -> {
            done = s.detail
            stepping = false
            return
          }
          is LoggeRythmDjHandoff.Step.Failed -> {
            failed = s.failure
            failedStage = stage()
            recorded += failedStage!! to s.failure
            stepping = false
            collectNotices()
            return
          }
        }
      }
    }

    private fun endAUnderTheClip() {
      val at = aEndsAtClip ?: return
      if (aEndedSeg != null || deckSeg == null || handoff.phase != LoggeRythmDjHandoff.Phase.CLIP || deckClipNext() < at) return
      world.releasePrimarySegment()
      // the auto transition (the controller's own discontinuity): B from its first sample
      val producer = world.openSegment(world.primaryLane, fx.b, 0, 0, play = true)
      aEndedSeg = producer.segment
      register(producer.segment, SegInfo(fx.b, Kind.B, 0) { it })
    }

    private fun collectNotices() {
      handoff.takeNotices().forEach {
        notices += it
        recorded += stage() to it
      }
    }

    private fun stage(): String = when (handoff.lastActivePhase) {
      LoggeRythmDjHandoff.Phase.IDLE -> "plan"
      LoggeRythmDjHandoff.Phase.ALIGN_A -> "align-a"
      LoggeRythmDjHandoff.Phase.JOIN_IN -> "join-in"
      LoggeRythmDjHandoff.Phase.CLIP -> "clip"
      LoggeRythmDjHandoff.Phase.SEEKING -> "seeking"
      LoggeRythmDjHandoff.Phase.ALIGN_B -> "align-b"
      LoggeRythmDjHandoff.Phase.JOIN_OUT -> "join-out"
      else -> "finishing"
    }

    /** The controller's seek: A's output goes away now, B's arrives [seekLatencyTicks] later. */
    private fun onSeek(positionMs: Long) {
      seekFrame = world.core.nextMixerFrame()
      world.releasePrimarySegment()
      if (!primaryNeverReturns) pendingB = positionMs to ticks + seekLatencyTicks
    }

    private fun openB(positionMs: Long) {
      val media = Math.floorDiv(positionMs * rate, 1000L)
      val start = media + bSkewTrue + landingError
      when {
        bTrickleFrames > 0 -> {
          val segment = world.primary.openSegment(rate, 2)
          world.primaryLane.seg = segment
          world.primaryLane.map = LoggeRythmSegmentMediaMap.Mapping(
            segmentId = segment.id,
            sampleRate = rate,
            anchorFrame = 0,
            anchorRendererUs = Math.floorDiv((media + landingError + vbrPtsError) * 1_000_000L, rate.toLong()),
            streamOffsetUs = 0,
            exact = true,
          )
          segment.play()
          trickleSeg = segment
          trickleNext = start
          bSeg = segment
          register(segment, SegInfo(fx.b, Kind.B, 0) { start + it })
        }
        bSkip != null -> {
          val (every, skip) = bSkip
          val index = { p: Long -> start + p + skip * (p / every) }
          val n = ((fx.b.size / 2 - start) * every / (every + skip) - every).toInt()
          val content = ShortArray(n * 2) { fx.b[(index((it / 2).toLong()) * 2 + it % 2).toInt()] }
          val producer = world.openSegment(world.primaryLane, content, 0, (media + landingError).toInt(), true, vbrPtsError, warmup = true)
          bSeg = producer.segment
          register(producer.segment, SegInfo(fx.b, Kind.B, WARMUP_FRAMES, index))
        }
        else -> {
          // the player landed landingError frames off the target; its mapping reports where it landed
          val producer = world.openSegment(world.primaryLane, fx.b, start.toInt(), (media + landingError).toInt(), true, vbrPtsError, warmup = true)
          bSeg = producer.segment
          register(producer.segment, SegInfo(fx.b, Kind.B, WARMUP_FRAMES) { start + it })
        }
      }
      handoff.setBTiming(bTimingPassed)
      handoff.setExpectedPrimaryGain(expectedPrimaryGain)
    }

    private fun trickle() {
      val segment = trickleSeg ?: return
      if (segment.released) return
      val need = bTrickleFrames - segment.bufferedFrames()
      if (need <= 0) return
      val chunk = ShortArray(need * 2) { fx.b[(trickleNext * 2 + it).toInt()] }
      trickleNext += segment.write(chunk, 0, need)
    }

    /** What the controller does at Done or after an abort: the deck player pauses and stops. */
    fun stopDeck() {
      val deck = world.deckLane.seg ?: return
      world.stopProducer(deck)
      deck.pause()
      deck.release()
      world.deckLane.seg = null
    }

    fun finishOnPrimary(untilFrame: Long) {
      stepping = false
      stopDeck()
      tickUntilHeard(untilFrame)
    }

    fun tickUntilHeard(frame: Long) = runUntil(10_000) { world.sink.heard.size / 2 > frame }

    fun cutUntilScheduled(first: LoggeRythmDjHandoff.Cut): Long {
      var cut = first
      repeat(500) {
        when (val c = cut) {
          is LoggeRythmDjHandoff.Cut.Scheduled -> return c.endFrame
          is LoggeRythmDjHandoff.Cut.Unmuted -> fail("cut gave up: ${c.why}")
          LoggeRythmDjHandoff.Cut.Waiting -> Unit
        }
        tick()
        cut = handoff.cutStep { }
      }
      fail("cut never scheduled")
      throw AssertionError()
    }

    /** Pauses [primary] like the player would, aborts with PAUSE, stops the deck, resumes. */
    fun pauseAndExpect(expected: LoggeRythmDjHandoff.AbortResult, primary: LoggeRythmMixerCore.Segment = aSeg!!) {
      stepping = false
      primary.pause()
      assertEquals(expected, handoff.abort(LoggeRythmDjHandoff.AbortKind.PAUSE))
      // the controller's endRun closes the handoff at once, before the mixer thread ran anything
      handoff.close()
      abortFrame = world.core.nextMixerFrame()
      stopDeck()
      repeat(5) { tick() }
      primary.play()
      tickUntilHeard(abortFrame + 800)
    }

    // ---- reading the run ----

    fun primaryClipNext(): Long = ffStart + aSeg!!.consumedFrames() - fx.aStart

    fun deckClipNext(): Long = fx.timeline.deckStart + deckSeg!!.consumedFrames()

    fun channels(): Map<String, LoggeRythmMixerCore.ChannelDiagnostics> =
      world.core.diagnostics().channels.associateBy { it.name }

    private fun info(channel: String, segment: Int): SegInfo =
      segInfo[channel to segment] ?: throw AssertionError("no content registered for $channel#$segment")

    private fun clipOf(channel: String, segment: Int, segFrame: Long): Long {
      val info = info(channel, segment)
      val index = info.index(segFrame)
      return when (info.kind) {
        Kind.A -> index - fx.aStart
        Kind.B -> index - fx.bOffset
        Kind.CLIP -> index
      }
    }

    /** Clip frame of the primary's content mixed at mixer [frame], or null. */
    fun primaryClip(frame: Long): Long? {
      if (frame >= log.size) return null
      val s = log.pSeg[frame.toInt()]
      return if (s < 0) null else clipOf("primary", s, log.pFrame[frame.toInt()])
    }

    fun deckClip(frame: Long): Long? {
      if (frame >= log.size) return null
      val s = log.dSeg[frame.toInt()]
      return if (s < 0) null else clipOf("deck", s, log.dFrame[frame.toInt()])
    }

    fun firstFrame(from: Long = 0, predicate: (Long) -> Boolean): Long {
      for (f in from until log.size) if (predicate(f)) return f
      throw AssertionError("no mixer frame from $from matches")
    }

    fun countBoth(range: LongRange): Int = range.count { primaryClip(it) != null && deckClip(it) != null }

    private fun sample(channel: String, frame: Long, ch: Int): Float {
      val i = frame.toInt()
      val (segment, segFrame) = if (channel == "primary") log.pSeg[i] to log.pFrame[i] else log.dSeg[i] to log.dFrame[i]
      assertTrue("no $channel source at mixer frame $frame", segment >= 0)
      val info = info(channel, segment)
      assertTrue("$channel#$segment frame $segFrame is a warm-up frame", segFrame >= info.warmupFrames)
      return info.song[(info.index(segFrame) * 2 + ch).toInt()] / 32768f
    }

    private fun heard(frame: Long, ch: Int): Float = world.sink.heard[(frame * 2 + ch).toInt()]

    /** The output is exactly the primary's content (the deck, if mixed, at transition gain 0). */
    fun assertPrimaryOnly(range: LongRange) = assertOnly("primary", range)

    fun assertDeckOnly(range: LongRange) = assertOnly("deck", range)

    private fun assertOnly(channel: String, range: LongRange) {
      assertTrue("heard ${world.sink.heard.size / 2} frames, need ${range.last}", world.sink.heard.size / 2 > range.last)
      for (f in range) {
        for (ch in 0..1) {
          val expected = sample(channel, f, ch)
          val actual = heard(f, ch)
          if (expected != actual) fail("mixer frame $f ch $ch: expected $channel $expected, heard $actual")
        }
      }
    }

    /** A LINEAR [from] -> other ramp starting at [start]: heard = (1 - t) * from + t * to. */
    fun assertRamp(start: Long, ramp: Long, from: String) {
      val to = if (from == "primary") "deck" else "primary"
      for (k in 0 until ramp) {
        val f = start + k
        val t = k.toDouble() / ramp
        val gFrom = (1f + (0f - 1f) * t).toFloat()
        val gTo = (0f + (1f - 0f) * t).toFloat()
        for (ch in 0..1) {
          val expected = sample(from, f, ch) * gFrom + sample(to, f, ch) * gTo
          assertEquals("ramp frame $f (k $k) ch $ch", expected, heard(f, ch), 1e-6f)
        }
      }
    }

    /** Every mixer frame in [range] that mixed both channels carried the same clip frame on both. */
    fun assertIdentity(range: LongRange, expectBoth: Boolean = false, minBoth: Int = 1) {
      var both = 0
      for (f in range) {
        val p = primaryClip(f)
        val d = deckClip(f)
        if (p == null || d == null) {
          if (expectBoth) fail("mixer frame $f: primary $p, deck $d")
          continue
        }
        both++
        if (p != d) fail("mixer frame $f: primary plays clip frame $p, deck $d")
      }
      assertTrue("only $both frames mixed both channels in $range", both >= minBoth)
    }

    /** Frames where the primary's B output was still warming up: heard is exactly the deck. */
    fun assertWarmupMuted(): Int {
      var count = 0
      val b = bSeg!!
      for (f in 0 until log.size) {
        val i = f.toInt()
        if (log.pSeg[i] != b.id || log.pFrame[i] >= WARMUP_FRAMES || f >= world.sink.heard.size / 2) continue
        for (ch in 0..1) assertEquals("warm-up frame at mixer frame $f", sample("deck", f, ch), heard(f, ch))
        count++
      }
      return count
    }

    /** Join-out exactly at the deck's join-out clip frame, same content on both, B after the ramp. */
    fun assertJoinOutExact() {
      val t = fx.timeline
      val s = done!!["join_out_frame"] as Long
      finishOnPrimary(s + t.joinRamp + 2_000)
      assertEquals(s, firstFrame { deckClip(it) == t.joinOut })
      assertEquals(t.joinOut, primaryClip(s))
      assertIdentity(s until s + t.joinRamp, expectBoth = true)
      assertRamp(s, t.joinRamp, from = "deck")
      assertPrimaryOnly(s + t.joinRamp until s + t.joinRamp + 2_000)
    }

    fun assertDone(expectNoNotices: Boolean = true, expectNoDeckUnderrun: Boolean = true) {
      assertNull("failed: ${failed?.code} ${failed?.message}", failed)
      assertNotNull(done)
      assertEquals(LoggeRythmDjHandoff.Phase.DONE, handoff.phase)
      assertEquals(1f, world.primary.transitionGainNow())
      assertEquals(0f, world.deck.transitionGainNow())
      assertFalse(world.primary.alignmentPending())
      assertFalse(world.deck.alignmentPending())
      assertTrue("mixer reports ${world.reports}", world.reports.isEmpty())
      if (expectNoNotices) assertTrue("notices ${notices.map { it.code to it.message }}", notices.isEmpty())
      if (expectNoDeckUnderrun) assertEquals(0L, channels().getValue("deck").underrunEvents)
    }
  }

  private companion object {
    /** Producer warm-up frames (ramp-up + XOR'd decoder warm-up) of a post-seek output. */
    const val WARMUP_FRAMES = 300L
    /** Ticks the 500 ms ring needs to play out what a stalled decoder wrote before. */
    const val RING_TICKS = 50
    const val CLIP_ID = "0123456789abcdef0123456789abcdef"
    val STAGES = setOf("plan", "align-a", "join-in", "clip", "seeking", "align-b", "join-out", "finishing")
  }
}
