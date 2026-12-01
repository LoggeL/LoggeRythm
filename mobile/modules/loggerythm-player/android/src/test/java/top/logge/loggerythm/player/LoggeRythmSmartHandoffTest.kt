package top.logge.loggerythm.player

import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * The Smart handoff against the real mixer core, an in-memory output and simulated players (a
 * "decoder" per segment that writes song PCM as fast as the ring takes it). Nothing is played.
 */
class LoggeRythmSmartHandoffTest {
  // 8 kHz keeps the numbers small: 1 frame = 125 us, 10 ms = 80 frames, ring 4000, queue 1600.
  private val rate = 8_000
  private val songA = song(seed = 1, frames = 4 * 8_000)
  private val songB = song(seed = 2, frames = 10 * 8_000)
  private val bStart = 8_000 // B's intro offset on the deck: 1 s

  @Test
  fun fadeEntersOnTheExactFrameAndSpliceIsSampleContinuous() {
    val run = SmartRun()
    run.playA()
    run.arm()
    run.runFadeAndHandoff()
    run.assertDone()
    run.finishOnPrimary()
    run.assertContinuousB()
    val summary = run.done!!
    assertEquals(0L, summary["last_lag_frames"]?.let { (it as Int).toLong() })
    // P started 200 ms behind the deck's played position (+ the mixer queue), all of it dropped
    assertTrue("dropped ${summary["dropped_frames"]}", (summary["dropped_frames"] as Long) > 1_600L)
    assertEquals(1, summary["splice_attempts"])
    // the deck alone carried B until the splice: no channel underran on the way
    assertEquals(0L, run.world.core.diagnostics().channels.sumOf { it.underrunEvents })
    assertTrue(run.world.reports.isEmpty())
  }

  @Test
  fun aWrongMediaMappingPriorIsCorrectedByTheMeasuredLag() {
    val run = SmartRun(priorErrorFrames = 37)
    run.playA()
    run.arm()
    run.runFadeAndHandoff()
    run.assertDone()
    run.finishOnPrimary()
    run.assertContinuousB()
    val summary = run.done!!
    // the prior was 37 frames off; the bit match moved it there and then confirmed lag 0
    assertEquals(-37L, (summary["content_offset_frames"] as Long) - (summary["prior_offset_frames"] as Long))
    assertTrue((summary["measurements"] as Int) >= 2)
  }

  @Test
  fun aSeekThatLandsAheadOfTheDeckIsHeldBack() {
    // a coarse (VBR-like) seek: the primary's B starts 300 ms ahead of what the deck plays
    val run = SmartRun(primaryAheadFrames = 2_400 + 1_600 + 1_600)
    run.playA()
    run.arm()
    run.runFadeAndHandoff()
    run.assertDone()
    run.finishOnPrimary()
    run.assertContinuousB()
    assertTrue((run.done!!["held_frames"] as Long) > 0L)
  }

  @Test
  fun aEndingBeforeTheFadeEndMutesThePrimaryAndTakesTheSameAlignedPath() {
    val run = SmartRun()
    run.playA()
    run.arm()
    run.untilFrame(run.entry.startFrame + 2_000)
    // A's auto transition: mute now (declicked), then the same seek-and-align handoff
    run.handoff.mutePrimaryNow()
    run.world.tick()
    run.world.tick()
    assertEquals(0f, run.world.primary.transitionGainNow())
    run.handoff.beginHandoff()
    run.simulatePrimarySeek()
    run.align()
    run.assertDone()
    run.finishOnPrimary()
    // the deck's fade-in keeps running to its end frame; from there B is continuous
    run.assertContinuousB()
  }

  @Test
  fun contentThatNeverMatchesFailsLoudlyAndCutsToThePrimary() {
    // another decoder: every primary sample is one LSB off, so no lag is bit-identical
    val run = SmartRun(primaryTransform = { s -> (s + 1).toShort() })
    run.playA()
    run.arm()
    run.runFadeAndHandoff()
    val failed = run.failed
    assertNotNull(failed)
    assertEquals("smart-align-no-match", failed!!.code)
    assertEquals(800L, (failed.detail["max_lag_frames"] as Int).toLong())
    val end = run.cutUntilScheduled(run.handoff.fallbackCut { })
    run.untilFrame(end + 1)
    assertNull(run.handoff.finishCut())
    assertEquals(1f, run.world.primary.transitionGainNow())
    assertEquals(0f, run.world.deck.transitionGainNow())
    // never a silent state: after the cut the output carries the primary at full gain
    run.stopDeck()
    val probe = run.world.core.nextMixerFrame()
    repeat(30) { run.world.tick() }
    val source = run.world.core.sourcesAt(probe + 100).single()
    assertTrue(source.toString(), source.channel == "primary")
    // the cut was aligned on the media mapping: the primary plays exactly where B is
    assertEquals(bStart + (probe + 100 - run.entry.startFrame), run.primaryContentStart + source.segmentFrame)
  }

  @Test
  fun aFailureBeforeThePrimaryHasAudioKeepsTheDeckAudibleThenCutsAligned() {
    val run = SmartRun()
    run.playA()
    run.arm()
    run.untilFadeEnd()
    run.handoff.beginHandoff()
    run.world.releasePrimarySegment()
    repeat(3) { run.world.tick() }
    run.handoff.failExternally("smart-test-failure", "forced")
    assertEquals(LoggeRythmSmartHandoff.Cut.Waiting, run.handoff.fallbackCut { })
    assertEquals("the deck keeps B audible meanwhile", 1f, run.world.deck.transitionGainNow())
    run.simulatePrimarySeek(releaseFirst = false)
    val end = run.cutUntilScheduled(LoggeRythmSmartHandoff.Cut.Waiting)
    run.spliceEnd = end
    run.spliceAt = end - 80
    run.untilFrame(end + 1)
    assertNull(run.handoff.finishCut())
    run.handoff.close()
    run.finishOnPrimary()
    // B never jumps: the plain cut ramp moved between two copies of the same samples
    run.assertContinuousB()
  }

  @Test
  fun pauseDuringTheHandoffDropsThePausedPrimaryOntoTheDeck() {
    val run = SmartRun()
    run.playA()
    run.arm()
    run.untilFadeEnd()
    run.handoff.beginHandoff()
    run.simulatePrimarySeek()
    repeat(5) { run.world.tick() }
    val primary = run.world.primaryLane.seg!!
    val deck = run.world.deckLane.seg!!
    primary.pause()
    val deckNext = bStart + deck.consumedFrames()
    assertTrue(run.handoff.abort(LoggeRythmSmartHandoff.AbortKind.PAUSE))
    run.stopDeck()
    repeat(20) { run.world.tick() }
    // after the resume the primary continues exactly where the queued deck audio ends
    assertEquals(deckNext, run.primaryContentStart + primary.consumedFrames())
    assertEquals(1f, run.world.primary.transitionGainNow())
    assertEquals(0, run.world.sink.flushes)
  }

  @Test
  fun pauseDuringTheFadeDiscardsTheQueuedMixSoBNeverLeaksAfterTheResume() {
    val run = SmartRun()
    run.playA()
    run.arm()
    run.untilFrame(run.entry.startFrame + 2_000)
    val primary = run.world.primaryLane.seg!!
    primary.pause()
    run.handoff.abort(LoggeRythmSmartHandoff.AbortKind.PAUSE)
    run.stopDeck()
    run.world.tick()
    assertEquals(1, run.world.sink.flushes)
    assertEquals(0, run.world.sink.queuedFrames())
    assertTrue(run.world.core.diagnostics().flushedFrames > 0)
    // resumed: only A comes out, ramping in from silence
    primary.play()
    repeat(30) { run.world.tick() }
    val probe = run.world.core.playedMixerFrame() - 1
    assertEquals(listOf("primary"), run.world.core.sourcesAt(probe).map { it.channel })
  }

  @Test
  fun cleanupAfterAnInternalMixerFailureNeverThrows() {
    val run = SmartRun()
    run.playA()
    run.arm()
    run.untilFadeEnd()
    run.handoff.beginHandoff()
    run.simulatePrimarySeek()
    run.world.sink.failOnWrite = IllegalStateException("invariant broken")
    try {
      run.world.tick()
      fail("the tick must surface the internal failure")
    } catch (expected: IllegalStateException) {
      assertEquals("invariant broken", expected.message)
    }
    assertTrue(run.world.core.isFailed())
    val cut = run.handoff.fallbackCut { }
    assertEquals(LoggeRythmSmartHandoff.Cut.Unmuted("mixer-failed"), cut)
    assertNull(run.handoff.finishCut())
    run.handoff.abort(LoggeRythmSmartHandoff.AbortKind.PAUSE)
    run.handoff.close()
    val next = LoggeRythmSmartHandoff(run.world.core, run.world.primaryLane, run.world.deckLane)
    val entry = next.scheduleEntry(1_500_000, 4_000_000, 1_000, {}, {})
    assertEquals("smart-mixer-failed", (entry as LoggeRythmSmartHandoff.Entry.Declined).failure.code)
  }

  @Test
  fun deckThatIsNotFeedingAtTheStartFrameFailsTheEntry() {
    val run = SmartRun()
    run.playA()
    run.arm(playDeck = false)
    run.untilFrame(run.entry.startFrame + 400)
    val failure = run.handoff.checkEntry()
    assertEquals("smart-deck-late", failure?.code)
    assertEquals(run.entry.startFrame, failure!!.detail["planned_frame"])
    assertEquals(-1L, failure.detail["first_frame"])
    run.handoff.abort(LoggeRythmSmartHandoff.AbortKind.JUMP)
    run.untilFrame(run.world.core.nextMixerFrame() + 200)
    assertEquals(1f, run.world.primary.transitionGainNow())
    assertEquals(0f, run.world.deck.transitionGainNow())
  }

  @Test
  fun abortMidFadeRampsBackAndCancelsTheDeckHold() {
    val run = SmartRun()
    run.playA()
    run.arm()
    // abort while the deck is still held before the start frame
    run.world.tick()
    assertTrue(run.world.deck.alignmentPending())
    run.handoff.abort(LoggeRythmSmartHandoff.AbortKind.JUMP)
    assertTrue(!run.world.deck.alignmentPending())
    run.untilFrame(run.world.core.nextMixerFrame() + 100)
    assertEquals(1f, run.world.primary.transitionGainNow())
    assertEquals(0f, run.world.deck.transitionGainNow())
  }

  @Test
  fun entryTooCloseToTheEndOfAIsDeclined() {
    val run = SmartRun()
    run.playA()
    val entry = run.handoff.scheduleEntry(
      startAtMediaUs = 3_900_000,
      outgoingEndMediaUs = 4_000_000,
      fadeMs = 1_000,
      onEntryFrame = {},
      onFadeEnd = {},
    )
    assertTrue(entry is LoggeRythmSmartHandoff.Entry.Declined)
    assertEquals("smart-start-too-late", (entry as LoggeRythmSmartHandoff.Entry.Declined).failure.code)
    assertTrue(!run.world.deck.alignmentPending())
  }

  @Test
  fun timeoutNamesWhetherThePrimaryEverDeliveredAudio() {
    val run = SmartRun()
    run.playA()
    run.arm()
    run.untilFadeEnd()
    run.handoff.beginHandoff()
    run.world.releasePrimarySegment()
    assertEquals(LoggeRythmSmartHandoff.Step.Wait, run.handoff.step())
    assertEquals("smart-primary-no-frames", run.handoff.timeoutFailure().code)
  }

  @Test
  fun deckRunningOutBeforeTheAlignmentFails() {
    val run = SmartRun()
    run.playA()
    run.arm()
    run.untilFadeEnd()
    // B ends on the deck: its decoder stops and the ring is nearly drained before the seek lands
    run.world.stopProducer(run.world.deckLane.seg!!)
    repeat(40) { run.world.tick() }
    run.handoff.beginHandoff()
    run.simulatePrimarySeek()
    var failure: LoggeRythmSmartHandoff.Failure? = null
    repeat(200) {
      if (failure != null) return@repeat
      run.world.tick()
      when (val step = run.handoff.step()) {
        is LoggeRythmSmartHandoff.Step.Failed -> failure = step.failure
        is LoggeRythmSmartHandoff.Step.Measure ->
          run.handoff.onMeasured(step.snapshot, LoggeRythmSmartHandoff.measure(step.snapshot))
        else -> Unit
      }
    }
    assertEquals("smart-deck-ended", failure?.code)
  }

  // ---- scenario driver ------------------------------------------------------------------------

  private inner class SmartRun(
    private val priorErrorFrames: Int = 0,
    private val primaryAheadFrames: Int = 0,
    private val primaryTransform: (Short) -> Short = { it },
  ) {
    val world = World(rate)
    val handoff = LoggeRythmSmartHandoff(world.core, world.primaryLane, world.deckLane)
    lateinit var entry: LoggeRythmSmartHandoff.Entry.Scheduled
    var entryFired: Long? = null
    var fadeEndFired: Long? = null
    var done: Map<String, Any?>? = null
    var failed: LoggeRythmSmartHandoff.Failure? = null
    var spliceAt = -1L
    var spliceEnd = -1L
    /** B content frame of the primary's post-seek segment frame 0. */
    var primaryContentStart = 0L

    fun playA() {
      world.openPrimary(songA, 0, mediaStartFrame = 0)
      untilPlayed(8_000)
    }

    fun arm(playDeck: Boolean = true) {
      world.openDeck(songB, bStart)
      val result = handoff.scheduleEntry(
        startAtMediaUs = 1_500_000,
        outgoingEndMediaUs = 4_000_000,
        fadeMs = 1_000,
        onEntryFrame = { frame -> world.post { entryFired = frame } },
        onFadeEnd = { frame -> world.post { fadeEndFired = frame } },
      )
      entry = result as LoggeRythmSmartHandoff.Entry.Scheduled
      // the start frame is exactly where the primary plays A's 1.5 s
      assertEquals(12_000L, world.primaryLane.seg!!.consumedFrames() + (entry.startFrame - world.core.nextMixerFrame()))
      assertEquals(entry.startFrame + 8_000, entry.endFrame)
      if (playDeck) world.deckLane.seg!!.play()
    }

    fun untilFadeEnd() {
      repeat(5_000) {
        if (fadeEndFired != null) return
        world.tick()
        if (entryFired != null && it % 50 == 0) assertNull(handoff.checkEntry())
      }
      fail("fade end never reached")
    }

    fun runFadeAndHandoff() {
      untilFadeEnd()
      assertEquals(entry.startFrame, entryFired)
      assertNull(handoff.checkEntry())
      assertEquals(entry.endFrame, fadeEndFired)
      handoff.beginHandoff()
      simulatePrimarySeek()
      align()
    }

    /** Polls a fallback cut (ticking) until its ramp is scheduled; returns its end frame. */
    fun cutUntilScheduled(first: LoggeRythmSmartHandoff.Cut): Long {
      var cut = first
      repeat(500) {
        when (val c = cut) {
          is LoggeRythmSmartHandoff.Cut.Scheduled -> return c.endFrame
          is LoggeRythmSmartHandoff.Cut.Unmuted -> fail("cut gave up: ${c.why}")
          LoggeRythmSmartHandoff.Cut.Waiting -> Unit
        }
        world.tick()
        cut = handoff.cutStep { }
      }
      fail("cut never scheduled")
      throw AssertionError()
    }

    /** The primary's seek into B: its output is released now, the new one opens after 30 ms. */
    fun simulatePrimarySeek(releaseFirst: Boolean = true) {
      if (releaseFirst) {
        world.releasePrimarySegment()
        repeat(3) { world.tick() }
      }
      val deckPlayed = world.deckLane.seg!!.positionFrames()
      val contentStart = (bStart + deckPlayed - 1_600 + primaryAheadFrames).toInt()
      primaryContentStart = contentStart.toLong()
      world.openPrimary(
        songB,
        contentStart,
        mediaStartFrame = contentStart + priorErrorFrames,
        warmup = true,
        transform = primaryTransform,
      )
    }

    fun align() {
      repeat(2_000) {
        world.tick()
        if (spliceEnd >= 0 && world.core.nextMixerFrame() <= spliceEnd) return@repeat
        when (val step = handoff.step()) {
          LoggeRythmSmartHandoff.Step.Wait -> Unit
          is LoggeRythmSmartHandoff.Step.Measure -> {
            val next = handoff.onMeasured(step.snapshot, LoggeRythmSmartHandoff.measure(step.snapshot))
            if (next is LoggeRythmSmartHandoff.Step.Failed) {
              failed = next.failure
              return
            }
          }
          is LoggeRythmSmartHandoff.Step.Splicing -> {
            spliceAt = step.atFrame
            spliceEnd = step.endFrame
          }
          is LoggeRythmSmartHandoff.Step.Done -> {
            done = step.detail
            return
          }
          is LoggeRythmSmartHandoff.Step.Failed -> {
            failed = step.failure
            return
          }
        }
      }
      fail("handoff neither finished nor failed")
    }

    fun assertDone() {
      assertNull("failed: ${failed?.code} ${failed?.message}", failed)
      assertNotNull(done)
      assertEquals(1f, world.primary.transitionGainNow())
      assertEquals(0f, world.deck.transitionGainNow())
    }

    fun stopDeck() {
      val deck = world.deckLane.seg!!
      world.stopProducer(deck)
      deck.pause()
      deck.release()
      world.deckLane.seg = null
    }

    /** Deck stopped (as the controller does), the primary plays on, then everything drains. */
    fun finishOnPrimary() {
      stopDeck()
      repeat(150) { world.tick() }
      val primary = world.primaryLane.seg!!
      world.stopProducer(primary)
      primary.stop()
      world.drain()
    }

    /**
     * From the fade end on, every output frame is B's next sample: the deck's (entered at the
     * start frame, gain 1) and after the splice the primary's. Bit-exact outside the 10 ms splice
     * ramp (gain exactly 1); inside it both carry the same sample, so only float rounding remains.
     */
    fun assertContinuousB(from: Long = entry.endFrame) {
      val heard = world.sink.heard
      val until = minOf(heard.size / 2L, spliceEnd + 8_000)
      assertTrue("splice at $spliceAt must be covered (heard until $until)", spliceEnd in from until until)
      var exact = 0
      for (m in from until until) {
        val b = bStart + (m - entry.startFrame)
        for (c in 0..1) {
          val expected = songB[(b * 2 + c).toInt()] / 32768f
          val actual = heard[(m * 2 + c).toInt()]
          if (m in spliceAt until spliceEnd) {
            assertEquals("frame $m ch $c (splice ramp)", expected, actual, 1e-6f)
          } else {
            assertTrue("frame $m ch $c: expected $expected, heard $actual", expected == actual)
            exact++
          }
        }
      }
      assertTrue("only $exact samples compared", exact >= 2 * 4_000)
    }

    fun untilPlayed(frames: Long) {
      repeat(10_000) {
        if (world.core.playedMixerFrame() >= frames) return
        world.tick()
      }
      fail("never played $frames frames")
    }

    fun untilFrame(frame: Long) {
      repeat(10_000) {
        if (world.core.nextMixerFrame() > frame) return
        world.tick()
      }
      fail("never mixed frame $frame")
    }
  }

  // ---- simulated world ------------------------------------------------------------------------

  private class TestLane(override val channel: LoggeRythmMixerCore.Channel) : LoggeRythmSmartHandoff.Lane {
    var seg: LoggeRythmMixerCore.Segment? = null
    var map: LoggeRythmSegmentMediaMap.Mapping? = null

    override fun segment(): LoggeRythmMixerCore.Segment? = seg

    override fun mapping(): LoggeRythmSegmentMediaMap.Mapping? = map
  }

  /** A player's decoder: writes its content into the segment as fast as the ring takes it. */
  private class Producer(
    val segment: LoggeRythmMixerCore.Segment,
    private val content: ShortArray,
    private var next: Int,
    private val warmup: Boolean,
    private val transform: (Short) -> Short,
  ) {
    private var written = 0
    private val chunk = ShortArray(400 * 2)

    fun fill() {
      while (next < content.size / 2) {
        val count = minOf(400, content.size / 2 - next)
        for (f in 0 until count) {
          for (c in 0..1) {
            var v = transform(content[(next + f) * 2 + c]).toInt()
            val segFrame = written + f
            // DefaultAudioSink's 20 ms ramp-up and a decoder warm-up after the seek
            if (warmup && segFrame < 160) v = v * segFrame / 160
            if (warmup && segFrame < 300) v = v xor 0x15
            chunk[f * 2 + c] = v.toShort()
          }
        }
        val n = segment.write(chunk, 0, count)
        next += n
        written += n
        if (n < count) return
      }
    }
  }

  private class World(val rate: Int) {
    val sinks = ArrayList<MemorySink>()
    val reports = ArrayList<Pair<String, String>>()
    private val mainQueue = ArrayList<() -> Unit>()
    private val producers = ArrayList<Producer>()
    val core = LoggeRythmMixerCore(
      sinkFactory = { r -> MemorySink(r).also { sinks += it } },
      log = object : LoggeRythmMixerLog {
        override fun error(message: String) = Unit

        override fun info(message: String) = Unit
      },
      reporter = { code, message -> reports += code to message },
    )
    val primary = core.addChannel("primary")
    val deck = core.addChannel("deck")
    val primaryLane = TestLane(primary)
    val deckLane = TestLane(deck)

    val sink: MemorySink get() = sinks.single()

    fun post(block: () -> Unit) {
      mainQueue += block
    }

    fun openPrimary(
      content: ShortArray,
      contentStart: Int,
      mediaStartFrame: Int,
      warmup: Boolean = false,
      transform: (Short) -> Short = { it },
    ) {
      val segment = primary.openSegment(rate, 2)
      producers += Producer(segment, content, contentStart, warmup, transform)
      primaryLane.seg = segment
      primaryLane.map = mapping(segment.id, mediaStartFrame)
      segment.play()
    }

    fun openDeck(content: ShortArray, contentStart: Int) {
      val segment = deck.openSegment(rate, 2)
      producers += Producer(segment, content, contentStart, warmup = false, transform = { it })
      deckLane.seg = segment
      deckLane.map = mapping(segment.id, contentStart)
    }

    fun releasePrimarySegment() {
      val segment = primaryLane.seg!!
      stopProducer(segment)
      segment.release()
      primaryLane.seg = null
      primaryLane.map = null
    }

    fun stopProducer(segment: LoggeRythmMixerCore.Segment) {
      producers.removeAll { it.segment === segment }
      if (segment === deckLane.seg) segment.stop()
    }

    private fun mapping(segmentId: Int, mediaStartFrame: Int) = LoggeRythmSegmentMediaMap.Mapping(
      segmentId = segmentId,
      sampleRate = rate,
      anchorFrame = 0,
      anchorRendererUs = mediaStartFrame * 1_000_000L / rate,
      streamOffsetUs = 0,
      exact = true,
    )

    /** One 10 ms step: decoders fill, the mixer ticks, the output plays 10 ms, main thread runs. */
    fun tick() {
      producers.forEach { it.fill() }
      core.tick()
      sinks.lastOrNull()?.advance(80)
      val due = ArrayList(mainQueue)
      mainQueue.clear()
      due.forEach { it() }
    }

    fun drain() {
      repeat(10_000) {
        val result = core.tick()
        val s = sinks.last()
        if (result.idle && (s.queuedFrames() == 0 || !s.playing)) return
        s.advance(1_000)
      }
      fail("mixer did not drain")
    }
  }

  private class MemorySink(override val sampleRate: Int) : LoggeRythmMixerSink {
    val heard = ArrayList<Float>()
    private val queue = ArrayList<Float>()
    private var queueRead = 0
    private var played = 0L
    var playing = false
    var flushes = 0
    var failOnWrite: Throwable? = null

    fun queuedFrames(): Int = (queue.size - queueRead) / 2

    fun advance(frames: Long) {
      if (!playing) return
      val n = minOf(frames, queuedFrames().toLong()).toInt()
      for (i in 0 until n * 2) heard += queue[queueRead + i]
      queueRead += n * 2
      played += n
    }

    override fun writeFloat(interleaved: FloatArray, offsetFrames: Int, frameCount: Int): Int {
      failOnWrite?.let { throw it }
      for (i in 0 until frameCount * 2) queue += interleaved[offsetFrames * 2 + i]
      return frameCount
    }

    override fun playedFrames(): Long = played

    override fun play() {
      playing = true
    }

    override fun pause() {
      playing = false
    }

    /** Only a pause-abort during the fade flushes (the queued A+B mix must not play on resume). */
    override fun flush() {
      flushes++
      queue.subList(queueRead, queue.size).clear()
      played = 0
      playing = false
    }

    override fun release() {
      playing = false
    }
  }

  private fun song(seed: Int, frames: Int): ShortArray {
    val random = Random(seed)
    // below 0.62 FS, so A * cos + B * sin stays under full scale
    return ShortArray(frames * 2) { random.nextInt(-20_000, 20_000).toShort() }
  }
}
