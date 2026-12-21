package top.logge.loggerythm.player

import kotlin.random.Random
import org.junit.Assert.fail

/*
 * Shared JVM harness for the mixer handoffs (Smart, DJ): the real mixer core, an in-memory output
 * and simulated players (a "decoder" per segment that writes song PCM as fast as the ring takes
 * it). Nothing is played.
 */

/** A lane the test drives by hand: the segment and mapping a player would expose. */
internal class TestLane(override val channel: LoggeRythmMixerCore.Channel) : LoggeRythmMixerLane {
  var seg: LoggeRythmMixerCore.Segment? = null
  var map: LoggeRythmSegmentMediaMap.Mapping? = null

  override fun segment(): LoggeRythmMixerCore.Segment? = seg

  override fun mapping(): LoggeRythmSegmentMediaMap.Mapping? = map
}

/**
 * A player's decoder: writes its content (from content frame [next] on) into the segment as fast as
 * the ring takes it. [warmup] imitates DefaultAudioSink's 20 ms ramp-up and a decoder warm-up after a
 * seek on the first segment frames; [transform] alters every sample (another decoder).
 */
internal class Producer(
  val segment: LoggeRythmMixerCore.Segment,
  private val content: ShortArray,
  private var next: Int,
  private val warmup: Boolean,
  private val transform: (Short) -> Short,
) {
  private var written = 0
  private val chunk = ShortArray(400 * 2)
  private var stallFrame: Int? = null
  private var stallTicksLeft = 0

  /** Segment frames written so far. */
  val writtenFrames: Int get() = written

  /**
   * Underrun injection: the decoder writes up to (not including) segment frame [segFrame], then
   * writes nothing for [ticks] calls of [fill], then continues. The frame must not be written yet.
   */
  fun stallAt(segFrame: Int, ticks: Int) {
    require(ticks > 0) { "A stall needs at least one tick, got $ticks" }
    check(stallFrame == null) { "${segment.label} already stalls at frame $stallFrame" }
    require(segFrame >= written) {
      "${segment.label}: cannot stall at segment frame $segFrame, $written frames are already written"
    }
    stallFrame = segFrame
    stallTicksLeft = ticks
  }

  fun fill() {
    stallFrame?.let { at ->
      if (written >= at) {
        if (stallTicksLeft > 0) {
          stallTicksLeft--
          return
        }
        stallFrame = null
      }
    }
    while (next < content.size / 2) {
      var count = minOf(400, content.size / 2 - next)
      stallFrame?.let { at -> count = minOf(count, at - written) }
      if (count == 0) return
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

/**
 * The simulated world at [rate]: a real [LoggeRythmMixerCore] with a [MemorySink] output, a
 * "primary" and a "deck" channel with their lanes, and a main-thread queue ([post]) that runs at
 * the end of every [tick].
 */
internal class World(val rate: Int) {
  val sinks = ArrayList<MemorySink>()
  val reports = ArrayList<Pair<String, String>>()
  val errors = ArrayList<String>()
  val infos = ArrayList<String>()

  /** Which segment frames made up every mixer frame mixed so far (recorded at mix time). */
  val sourceLog = HashMap<Long, List<LoggeRythmMixerCore.Source>>()
  private val mainQueue = ArrayList<() -> Unit>()
  private val producers = ArrayList<Producer>()
  val core = LoggeRythmMixerCore(
    sinkFactory = { r -> MemorySink(r).also { sinks += it } },
    log = object : LoggeRythmMixerLog {
      override fun error(message: String) {
        errors += message
      }

      override fun info(message: String) {
        infos += message
      }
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

  /**
   * Opens a segment on [lane]'s channel fed with [content] from content frame [contentStart] on, and
   * gives the lane an exact mapping whose segment frame 0 is media sample [mediaStartFrame] plus
   * [ptsErrorFrames] (a wrong PTS the mapping reports). Plays it when [play].
   */
  fun openSegment(
    lane: TestLane,
    content: ShortArray,
    contentStart: Int,
    mediaStartFrame: Int,
    play: Boolean,
    ptsErrorFrames: Int = 0,
    warmup: Boolean = false,
    transform: (Short) -> Short = { it },
  ): Producer {
    val segment = lane.channel.openSegment(rate, 2)
    val producer = Producer(segment, content, contentStart, warmup, transform)
    producers += producer
    lane.seg = segment
    lane.map = mapping(segment.id, mediaStartFrame + ptsErrorFrames)
    if (play) segment.play()
    return producer
  }

  fun openPrimary(
    content: ShortArray,
    contentStart: Int,
    mediaStartFrame: Int,
    warmup: Boolean = false,
    transform: (Short) -> Short = { it },
  ): Producer =
    openSegment(primaryLane, content, contentStart, mediaStartFrame, play = true, warmup = warmup, transform = transform)

  /** The deck's segment, pre-rolled but not played; its media start is its content start. */
  fun openDeck(content: ShortArray, contentStart: Int): Producer =
    openSegment(deckLane, content, contentStart, contentStart, play = false)

  /** The decoder that writes [segment]; fails when none does. */
  fun producerOf(segment: LoggeRythmMixerCore.Segment): Producer =
    producers.singleOrNull { it.segment === segment }
      ?: throw AssertionError("No producer writes ${segment.label}")

  fun releasePrimarySegment() {
    val segment = primaryLane.seg!!
    stopProducer(segment)
    segment.release()
    primaryLane.seg = null
    primaryLane.map = null
  }

  /** The decoder stops writing; the deck's segment also ends (its content reached the end). */
  fun stopProducer(segment: LoggeRythmMixerCore.Segment) {
    producers.removeAll { it.segment === segment }
    if (segment === deckLane.seg) segment.stop()
  }

  private fun mapping(segmentId: Int, mediaStartFrame: Int) = LoggeRythmSegmentMediaMap.Mapping(
    segmentId = segmentId,
    sampleRate = rate,
    anchorFrame = 0,
    anchorRendererUs = Math.floorDiv(mediaStartFrame * 1_000_000L, rate.toLong()),
    streamOffsetUs = 0,
    exact = true,
  )

  /**
   * One 10 ms step: decoders fill, the mixer ticks (every newly mixed frame goes to [sourceLog]),
   * the output plays 10 ms, the main thread runs.
   */
  fun tick() {
    producers.forEach { it.fill() }
    val firstNew = core.nextMixerFrame()
    core.tick()
    val end = core.nextMixerFrame()
    for (f in firstNew until end) sourceLog[f] = core.sourcesAt(f)
    sinks.lastOrNull()?.advance(rate / 100L)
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

/** The output: [advance] plays queued frames into [heard] like the hardware clock would. */
internal class MemorySink(override val sampleRate: Int) : LoggeRythmMixerSink {
  override val startThresholdFrames = 1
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

  /** Only a pause-abort during a fade flushes (the queued mix must not play on resume). */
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

/** Random stereo int16 noise, below 0.62 FS so A * cos + B * sin stays under full scale. */
internal fun song(seed: Int, frames: Int): ShortArray {
  val random = Random(seed)
  return ShortArray(frames * 2) { random.nextInt(-20_000, 20_000).toShort() }
}
