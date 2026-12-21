package top.logge.loggerythm.player

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.PI
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/*
 * Pure-Kotlin core of the single-output mixer: every ExoPlayer of the service writes int16 PCM into
 * its own channel, the mixer thread pulls all channels, applies gains in float and writes one
 * interleaved stereo float stream into one output sink. No Android or Media3 types live here, so
 * the whole frame bookkeeping is JVM-testable; the Android LoggeRythmMixer only owns the thread,
 * the real AudioTrack sink and the tick loop.
 *
 * Threads: each Segment has one producer (its player's playback thread, write path lock-free on an
 * SPSC ring). Everything else - mixing, control calls, position queries - runs under one lock, so
 * whoever holds the lock is the single ring consumer. Building, flushing and releasing the real
 * output (AudioTrack IPC) happens on the ticking thread outside that lock, so producers and the
 * main thread never wait for audioserver.
 */

/** The one real output. Interleaved stereo float frames. Only called from the mixer thread. */
internal interface LoggeRythmMixerSink {
  val sampleRate: Int

  /** Frames the current output must hold before it will begin consuming PCM. */
  val startThresholdFrames: Int

  /** Accepts up to [frameCount] frames starting at [offsetFrames]; returns frames taken (0 = full). */
  fun writeFloat(interleaved: FloatArray, offsetFrames: Int, frameCount: Int): Int

  /** Frames played since creation or the last [flush] (output latency compensated). */
  fun playedFrames(): Long

  /**
   * Frames the sink's own buffer has handed downstream since creation or the last [flush], without
   * output-latency compensation. The mixer caps what it keeps queued on this, so downstream latency
   * (HAL periods, Bluetooth) never eats the queue budget.
   */
  fun consumedFrames(): Long = playedFrames()

  fun play()

  fun pause()

  /** Discards every queued frame; the sink is paused afterwards and [playedFrames] restarts at 0. */
  fun flush()

  fun release()

  fun interface Factory {
    fun create(sampleRate: Int): LoggeRythmMixerSink
  }
}

internal interface LoggeRythmMixerLog {
  fun error(message: String)

  fun info(message: String)
}

/** Receives scheduled-operation failures so they reach the diagnostics outbox, not only logcat. */
internal fun interface LoggeRythmMixerFailureReporter {
  fun report(code: String, message: String)
}

internal enum class LoggeRythmGainCurve { LINEAR, EQUAL_POWER }

internal open class LoggeRythmMixerException(message: String, cause: Throwable? = null) :
  RuntimeException(message, cause)

/** A second running channel would need a different output rate; there is no resampling. */
internal class LoggeRythmMixerRateMismatchException(
  val channelName: String,
  val requestedRate: Int,
  val runningChannelName: String,
  val runningRate: Int,
) : LoggeRythmMixerException(
  "Mixer channel '$channelName' needs $requestedRate Hz but channel '$runningChannelName' is " +
    "running at $runningRate Hz; the mixer does not resample",
)

/** The output failed; every channel's next write surfaces this. */
internal class LoggeRythmMixerFailedException(cause: Throwable) :
  LoggeRythmMixerException("Mixer output failed: ${cause.message ?: cause.javaClass.name}", cause)

/**
 * The real output (the AudioTrack) could not be built, flushed or written. Transient by nature
 * (audioserver restart, a release still pending): the core drops the sink, reports it and builds a
 * new one; only when that keeps failing for [LoggeRythmMixerCore.Config.outputRetryWindowMs] do the
 * channels' writes fail, until a player opens a new output (a retry).
 */
internal class LoggeRythmMixerOutputException(message: String, cause: Throwable? = null) :
  LoggeRythmMixerException(message, cause)

/** Lock-free single-producer/single-consumer ring of int16 frames. */
internal class LoggeRythmPcmRing(val capacityFrames: Int, val channelCount: Int) {
  init {
    require(capacityFrames > 0) { "Ring capacity must be positive, was $capacityFrames" }
    require(channelCount == 1 || channelCount == 2) { "Ring takes 1 or 2 channels, was $channelCount" }
  }

  private val samples = ShortArray(capacityFrames * channelCount)

  // Monotonic frame counters; each is written by exactly one side and published via volatile set.
  private val written = AtomicLong(0)
  private val read = AtomicLong(0)

  val writtenFrames: Long get() = written.get()
  val readFrames: Long get() = read.get()

  fun availableFrames(): Int = (written.get() - read.get()).toInt()

  /** Producer: copies as many frames as fit; returns frames written. */
  fun write(src: ShortArray, offsetFrames: Int, frameCount: Int): Int {
    require(offsetFrames >= 0 && frameCount >= 0 && (offsetFrames + frameCount) * channelCount <= src.size) {
      "Ring write [$offsetFrames, +$frameCount) outside ${src.size / channelCount} source frames"
    }
    val w = written.get()
    val n = min(capacityFrames - (w - read.get()).toInt(), frameCount)
    if (n <= 0) return 0
    val start = (w % capacityFrames).toInt()
    val first = min(n, capacityFrames - start)
    System.arraycopy(src, offsetFrames * channelCount, samples, start * channelCount, first * channelCount)
    if (n > first) {
      System.arraycopy(src, (offsetFrames + first) * channelCount, samples, 0, (n - first) * channelCount)
    }
    written.set(w + n)
    return n
  }

  /** Producer: copies whole native-order int16 frames and advances [src]'s position by what fit. */
  fun write(src: ByteBuffer): Int {
    val frameBytes = 2 * channelCount
    require(src.remaining() % frameBytes == 0) {
      "PCM buffer of ${src.remaining()} bytes is not a whole number of $channelCount-channel int16 frames"
    }
    val w = written.get()
    val n = min(capacityFrames - (w - read.get()).toInt(), src.remaining() / frameBytes)
    if (n <= 0) return 0
    val view = src.duplicate().order(ByteOrder.nativeOrder())
    var bytePos = view.position()
    var index = (w % capacityFrames).toInt() * channelCount
    repeat(n * channelCount) {
      samples[index] = view.getShort(bytePos)
      bytePos += 2
      index++
      if (index == samples.size) index = 0
    }
    src.position(src.position() + n * frameBytes)
    written.set(w + n)
    return n
  }

  /** Consumer: copies up to [frameCount] frames after skipping [skipFrames] unread ones, without consuming. */
  fun peek(dst: ShortArray, dstOffsetFrames: Int, skipFrames: Int, frameCount: Int): Int {
    require(dstOffsetFrames >= 0 && skipFrames >= 0 && frameCount >= 0) { "Negative peek argument" }
    val r = read.get() + skipFrames
    val n = min(max((written.get() - r).toInt(), 0), frameCount)
    require((dstOffsetFrames + n) * channelCount <= dst.size) { "Peek destination too small" }
    if (n == 0) return 0
    val start = (r % capacityFrames).toInt()
    val first = min(n, capacityFrames - start)
    System.arraycopy(samples, start * channelCount, dst, dstOffsetFrames * channelCount, first * channelCount)
    if (n > first) {
      System.arraycopy(samples, 0, dst, (dstOffsetFrames + first) * channelCount, (n - first) * channelCount)
    }
    return n
  }

  /** Consumer: copies and consumes. */
  fun read(dst: ShortArray, dstOffsetFrames: Int, frameCount: Int): Int {
    val n = peek(dst, dstOffsetFrames, 0, frameCount)
    read.set(read.get() + n)
    return n
  }

  /** Consumer: consumes without copying. */
  fun skip(frameCount: Int): Int {
    val n = min(availableFrames(), max(frameCount, 0))
    read.set(read.get() + n)
    return n
  }

  fun discardAll(): Int = skip(Int.MAX_VALUE)
}

internal class LoggeRythmMixerCore(
  private val sinkFactory: LoggeRythmMixerSink.Factory,
  private val log: LoggeRythmMixerLog,
  private val reporter: LoggeRythmMixerFailureReporter,
  val config: Config = Config(),
  private val nanoTime: () -> Long = System::nanoTime,
  /** Wakes the mixer thread after a control change (pause must reach the sink at once). */
  private val requestTick: () -> Unit = {},
) {
  data class Config(
    val ringMs: Int = 500,
    /** Normal queue budget. A larger hardware start threshold takes precedence. */
    val maxQueuedMs: Int = 200,
    val blockMs: Int = 10,
    val declickMs: Int = 10,
    /** A new segment starts feeding the mix once this much is buffered (or it is stopped). */
    val startThresholdMs: Int = 20,
    val logIntervalMs: Long = 5_000,
    /** After an output failure a new sink is tried at most this often. */
    val outputRetryIntervalMs: Long = 50,
    /** Output failures for this long in a row (while playback is wanted) fail the channels' writes. */
    val outputRetryWindowMs: Long = 2_000,
  ) {
    init {
      require(ringMs > 0 && maxQueuedMs > 0 && blockMs > 0 && declickMs > 0 && startThresholdMs >= 0)
      require(startThresholdMs < ringMs) { "startThresholdMs must be below ringMs" }
      require(logIntervalMs >= 0)
      require(outputRetryIntervalMs >= 0 && outputRetryWindowMs >= 0)
    }
  }

  enum class OpStatus { PENDING, DONE, FAILED, CANCELLED }

  /** Handle of a scheduled frame operation; [failure] names the reason code when it failed. */
  class Operation internal constructor(val description: String, val mixerFrame: Long) {
    @Volatile var status: OpStatus = OpStatus.PENDING
      internal set

    @Volatile var failure: String? = null
      internal set

    /** Human-readable cause of a failure (the reason code is in [failure]). */
    @Volatile var message: String? = null
      internal set
  }

  data class Source(val channel: String, val segmentId: Int, val segmentFrame: Long)

  /**
   * Positions both segments must have when a guarded [splice] executes: [fromSegment] at
   * [fromFrame] and [toSegment] at [toFrame], each being the segment frame mixed at the splice frame.
   */
  data class SpliceGuard(
    val fromSegment: Segment,
    val fromFrame: Long,
    val toSegment: Segment,
    val toFrame: Long,
  )

  data class ChannelDiagnostics(
    val name: String,
    val underrunEvents: Long,
    val underrunFrames: Long,
    val droppedFrames: Long,
    val heldFrames: Long,
    val liveSegments: Int,
    /** Mixer frames this channel sat silent waiting for a drop's frames (alignment, not an underrun). */
    val dropWaitFrames: Long = 0,
  )

  data class Diagnostics(
    val sampleRate: Int?,
    val mixedFrames: Long,
    val playedFrames: Long,
    val clippedFrames: Long,
    val outputStarvations: Long,
    val flushedFrames: Long,
    val channels: List<ChannelDiagnostics>,
    /** Output (AudioTrack) build/flush/write failures so far; each was reported. */
    val outputFailures: Long = 0,
    /** Silence mixed behind short final tails so the output starts at all (see [mustPadTail]). */
    val paddedFrames: Long = 0,
  )

  data class TickResult(
    val mixedFrames: Int,
    val sinkPlaying: Boolean,
    /** Nothing plays or waits to be played out; the mixer thread may park until [requestTick]. */
    val idle: Boolean,
  )

  private val lock = Any()
  private val channels = ArrayList<Channel>()
  private val ops = ArrayList<PendingOp>()
  private val reports = ArrayList<Pair<String, String>>()
  private val firedCallbacks = ArrayList<Pair<(Long) -> Unit, Long>>()
  private val rateLimiter = RateLimiter()

  private var sink: LoggeRythmMixerSink? = null
  private var sinkPlaying = false
  private var sinkBase = 0L
  private var acceptedFrames = 0L
  private var mixedFrames = 0L
  private var playedFrames = 0L
  /** Mixer frames the sink's buffer has handed downstream (>= [playedFrames]); caps the queue. */
  private var consumedOutFrames = 0L
  /** The sink's buffer moved since the last [LoggeRythmMixerSink.play] and has not run empty since. */
  private var outputMoving = false
  /** End of the last silence padded behind a tail; 0 = none queued. */
  private var paddingEnd = 0L
  private var paddedFrames = 0L
  private var pendingOffset = 0
  private var pendingCount = 0
  private var mixBuffer = FloatArray(0)
  private var outputFadeMs = 0L
  private var outputFadeStartFrame = -1L
  private var scratch = ShortArray(0)
  private var flushRequested = false
  private var released = false
  /** An internal invariant broke: permanent, every call fails from here on. */
  @Volatile private var failure: Throwable? = null

  // Output outage (ticking thread, under the lock): the sink failed and is being rebuilt.
  private var outage: Outage? = null
  /** The outage outlasted the retry window: channel writes fail until a player opens a new output. */
  @Volatile private var outputFailure: LoggeRythmMixerOutputException? = null
  private var lastCreateAttemptNs = 0L
  /** Sinks dropped under the lock; released outside it by the ticking thread. */
  private val detachedSinks = ArrayList<LoggeRythmMixerSink>()

  private var clippedFrames = 0L
  private var outputStarvations = 0L
  private var inStarvation = false
  private var flushedFrames = 0L
  private var outputFailures = 0L

  private class Outage(val startNs: Long) {
    var attempts = 0
    /** Start of the current run of failed attempts while playback was wanted; null while nobody wants output. */
    var retryStartNs: Long? = null
  }

  // ---- channels -------------------------------------------------------------------------------

  fun addChannel(name: String): Channel = locked {
    checkUsable()
    check(channels.none { it.name == name }) { "Mixer channel '$name' already exists" }
    Channel(name).also { channels += it }
  }

  fun removeChannel(channel: Channel) = locked {
    check(channel.segments.isEmpty()) {
      "Mixer channel '${channel.name}' still has ${channel.segments.size} live segment(s); release them first"
    }
    check(channels.remove(channel)) { "Mixer channel '${channel.name}' is not registered" }
    ops.removeAll { op ->
      val touches = op.touches(channel)
      if (touches) fail(op, "mixer-channel-removed", "channel '${channel.name}' was removed before the operation ran")
      touches
    }
  }

  /**
   * Removes [channel] once its last segment is gone (a released segment can still be ramping out
   * on the mixer thread); returns false while segments remain, so the caller retries after a tick.
   */
  fun removeChannelIfDrained(channel: Channel): Boolean {
    val drained = locked {
      requireRegistered(channel)
      channel.segments.isEmpty()
    }
    if (drained) removeChannel(channel)
    return drained
  }

  // ---- scheduling -----------------------------------------------------------------------------

  /** Next mixer frame that will be mixed. Operations must be scheduled at or after it. */
  fun nextMixerFrame(): Long = locked { mixedFrames }

  /** Mixer frame the output has played up to (cached per tick). */
  fun playedMixerFrame(): Long = locked { playedFrames }

  /**
   * Music alarm: scales the whole mix from [LoggeRythmAlarmSchedule.FADE_FLOOR] to full over
   * [durationMs], anchored at the next frame that is actually mixed (so buffering before the first
   * audio does not eat the fade). Independent of player volumes (loudness, sleep fade, decks).
   */
  fun startOutputFadeIn(durationMs: Long) = locked {
    require(durationMs > 0L) { "Output fade-in must be positive, was $durationMs ms" }
    outputFadeMs = durationMs
    outputFadeStartFrame = -1L
  }

  fun cancelOutputFade() = locked {
    outputFadeMs = 0L
    outputFadeStartFrame = -1L
  }

  /** The running output's rate; null before the first sink and while the output is being rebuilt. */
  fun mixSampleRate(): Int? = locked { sink?.sampleRate }

  /** True once an internal invariant broke; every scheduling call throws from then on. */
  fun isFailed(): Boolean = failure != null

  /**
   * Moves [channel]'s transition gain from its value at [startFrame] to [target] over [lengthFrames]
   * mixer frames (0 = step). Ramps on a channel must be scheduled in order and must not overlap.
   */
  fun scheduleGainRamp(
    channel: Channel,
    startFrame: Long,
    lengthFrames: Long,
    target: Float,
    curve: LoggeRythmGainCurve,
  ) = locked {
    checkUsable()
    requireRegistered(channel)
    requireGain(target, "ramp target for '${channel.name}'")
    require(lengthFrames >= 0) { "Ramp length must be >= 0, was $lengthFrames" }
    checkFuture(startFrame, "gain ramp on '${channel.name}'")
    channel.addEnvelope(Envelope(startFrame, lengthFrames, target, curve))
  }

  /** From [atMixerFrame] on, [channel] contributes silence and consumes nothing for [frames] mixer frames. */
  fun hold(channel: Channel, atMixerFrame: Long, frames: Long): Operation = locked {
    checkUsable()
    requireRegistered(channel)
    require(frames > 0) { "Hold length must be positive, was $frames" }
    checkFuture(atMixerFrame, "hold on '${channel.name}'")
    schedule(PendingOp.Hold(Operation("hold ${channel.name} $frames", atMixerFrame), channel, frames))
  }

  /** At [atMixerFrame], discards the next [frames] unmixed frames of [segment] (they count as played). */
  fun drop(segment: Segment, atMixerFrame: Long, frames: Long): Operation = locked {
    checkUsable()
    requireRegistered(segment.channel)
    require(frames > 0) { "Drop length must be positive, was $frames" }
    checkFuture(atMixerFrame, "drop on '${segment.label}'")
    schedule(PendingOp.Drop(Operation("drop ${segment.label} $frames", atMixerFrame), segment, frames))
  }

  /**
   * At [atMixerFrame], crossfades [from] -> [to] with complementary ramps over [rampFrames].
   * Fails (nothing changes) when [to] cannot deliver the ramp frames at that moment. With
   * [identicalFrames] > 0 it also requires both channels to be feeding and their next
   * [identicalFrames] frames to be bit-identical ("mixer-splice-content-mismatch" otherwise), so a
   * same-content handoff never splices on a guess. [report] = false leaves the failure to the
   * caller, which must read [Operation.failure] and surface it itself.
   *
   * With a [guard], the splice also requires, at the exact frame and under the mixer lock, that
   * [from] still feeds [SpliceGuard.fromSegment] continuously at segment frame
   * [SpliceGuard.fromFrame] and that [to] feeds [SpliceGuard.toSegment] at [SpliceGuard.toFrame]
   * ("mixer-splice-position-mismatch" otherwise, and nothing changes). A hold, a drop, an underrun
   * or a replaced segment since scheduling all leave a segment off its expected frame, so a
   * position-exact join never runs on stale positions. [segmentFrameAt] gives the expected frames.
   */
  fun splice(
    from: Channel,
    to: Channel,
    atMixerFrame: Long,
    rampFrames: Long,
    curve: LoggeRythmGainCurve = LoggeRythmGainCurve.LINEAR,
    identicalFrames: Int = 0,
    report: Boolean = true,
    guard: SpliceGuard? = null,
  ): Operation = locked {
    checkUsable()
    requireRegistered(from)
    requireRegistered(to)
    require(from !== to) { "Splice needs two different channels, got '${from.name}' twice" }
    require(rampFrames > 0) { "Splice ramp must be positive, was $rampFrames" }
    require(identicalFrames >= 0) { "identicalFrames must be >= 0, was $identicalFrames" }
    require(guard == null || (guard.fromSegment.channel === from && guard.toSegment.channel === to)) {
      "Splice guard ${guard?.fromSegment?.label} -> ${guard?.toSegment?.label} does not belong to " +
        "'${from.name}' -> '${to.name}'"
    }
    require(guard == null || (guard.fromFrame >= 0 && guard.toFrame >= 0)) {
      "Splice guard frames must be >= 0, were ${guard?.fromFrame} and ${guard?.toFrame}"
    }
    checkFuture(atMixerFrame, "splice '${from.name}' -> '${to.name}'")
    schedule(
      PendingOp.Splice(
        Operation("splice ${from.name}->${to.name}", atMixerFrame),
        from,
        to,
        rampFrames,
        curve,
        identicalFrames,
        report,
        guard,
      ),
    )
  }

  /**
   * Calls [callback] with the mixer frame once the mixer reaches [atMixerFrame] (before that frame
   * is mixed). It runs on the thread that ticks the mixer, outside the mixer lock; hand work off.
   */
  fun scheduleCallback(atMixerFrame: Long, callback: (Long) -> Unit): Operation = locked {
    checkUsable()
    checkFuture(atMixerFrame, "callback")
    schedule(PendingOp.Callback(Operation("callback", atMixerFrame), callback))
  }

  /**
   * Like [scheduleCallback], but a frame the mixer already passed fires at the next mixed frame.
   * For polling callers that read a frame and schedule against it in separate lock sections.
   */
  fun scheduleCallbackAtOrAfter(atMixerFrame: Long, callback: (Long) -> Unit): Operation = locked {
    checkUsable()
    val at = max(atMixerFrame, mixedFrames)
    schedule(PendingOp.Callback(Operation("callback", at), callback))
  }

  /**
   * Throws away everything mixed but not played yet (the sink is flushed at the next tick); the
   * channels continue from what they consumed. For an abort while paused, whose queued mix holds
   * audio of a channel that must not sound any more.
   */
  fun discardQueuedAudio() {
    locked {
      // a cleanup path: a failed mixer has nothing left to flush
      if (released || failure != null) return@locked
      if (mixedFrames > playedFrames) flushRequested = true
    }
    requestTick()
  }

  /** Cancels a pending operation (a no-op once it ran). */
  fun cancel(op: Operation) = locked {
    val index = ops.indexOfFirst { it.op === op }
    if (index >= 0) {
      ops.removeAt(index)
      op.status = OpStatus.CANCELLED
    }
  }

  /**
   * Drops every envelope of [channel] and moves its transition gain from the value it has at the
   * next mixed frame to [target] over [lengthFrames] (0 = step). For aborts and forced mutes.
   */
  fun retargetGain(channel: Channel, lengthFrames: Long, target: Float, curve: LoggeRythmGainCurve) = locked {
    // allowed after a failure: abort and cleanup paths must still run
    check(!released) { "Mixer was released" }
    requireRegistered(channel)
    requireGain(target, "retarget gain for '${channel.name}'")
    require(lengthFrames >= 0) { "Ramp length must be >= 0, was $lengthFrames" }
    channel.retarget(mixedFrames, lengthFrames, target, curve)
  }

  /**
   * Cancels everything that would move [channel] off its natural feed: pending holds, drops and
   * splices touching it, the hold still running and a drop still waiting for frames.
   */
  fun clearAlignment(channel: Channel) = locked {
    requireRegistered(channel)
    ops.removeAll { pending ->
      val touches = pending !is PendingOp.Callback && pending.touches(channel)
      if (touches) pending.op.status = OpStatus.CANCELLED
      touches
    }
    channel.holdRemaining = 0
    if (channel.pendingDrop > 0) {
      channel.pendingDropOp?.status = OpStatus.CANCELLED
      channel.pendingDrop = 0
      channel.pendingDropSegment = null
      channel.pendingDropOp = null
    }
  }

  /**
   * While armed, a stream boundary inside [segment] (a gapless item change its sink reports through
   * [Segment.markStreamBoundary]) mutes that segment from the boundary frame on, ramped over
   * [rampFrames]. The Smart fade arms it on the primary so that, when A ends before the fade does,
   * B-from-0 never sounds there; [disarmBoundaryMute] lifts it. Other segments are never muted.
   */
  fun armBoundaryMute(channel: Channel, segment: Segment, rampFrames: Int) = locked {
    checkUsable()
    requireRegistered(channel)
    require(segment.channel === channel) { "${segment.label} is not a segment of '${channel.name}'" }
    require(rampFrames >= 0) { "Boundary mute ramp must be >= 0, was $rampFrames" }
    channel.boundaryMuteSegment = segment
    channel.boundaryMuteRamp = rampFrames
  }

  /** Allowed after a failure (cleanup path); a no-op for a channel that already left. */
  fun disarmBoundaryMute(channel: Channel) = locked {
    channel.boundaryMuteSegment?.muteFrom = Long.MAX_VALUE
    channel.boundaryMuteSegment = null
    channel.boundaryMuteRamp = -1
  }

  /** Runs [block] under the mixer lock: several reads and schedules see one consistent state. */
  fun <T> atomically(block: () -> T): T = locked(block)

  /**
   * Mixer frame at which [segmentFrame] of [segment] will be mixed, assuming no underrun until then.
   * Only valid while the segment is the one its channel is feeding continuously.
   */
  fun mixerFrameAt(segment: Segment, segmentFrame: Long): Long = locked {
    checkUsable()
    checkPredictable(segment, "mixer frame")
    require(segmentFrame >= segment.consumed) {
      "Frame $segmentFrame of ${segment.label} was already mixed (consumed ${segment.consumed})"
    }
    mixedFrames + (segmentFrame - segment.consumed)
  }

  /**
   * Segment frame [segment] mixes at [mixerFrame], assuming no underrun until then: the inverse of
   * [mixerFrameAt], with the same preconditions. Holds, drops and splices that are scheduled but not
   * executed yet are not visible here; a caller that needs an exact answer also checks
   * [Channel.alignmentPending] in the same [atomically] section.
   */
  fun segmentFrameAt(segment: Segment, mixerFrame: Long): Long = locked {
    checkUsable()
    checkPredictable(segment, "segment frame")
    require(mixerFrame >= mixedFrames) { "Mixer frame $mixerFrame was already mixed (next $mixedFrames)" }
    segment.consumed + (mixerFrame - mixedFrames)
  }

  /** Throws unless [segment] is its channel's front and will be mixed continuously from the next frame on. */
  private fun checkPredictable(segment: Segment, what: String) {
    val channel = segment.channel
    val front = channel.settle()
    check(
      front === segment && segment.state == PLAYING && !segment.pausing && !segment.retiring &&
        segment.started && channel.holdRemaining == 0L && !channel.hasPendingDropFor(segment),
    ) { "Cannot predict $what for ${segment.label}: ${segment.describe()}" }
  }

  /** Which segment frames make up [mixerFrame] (chunk log lookup; pruned once played). */
  fun sourcesAt(mixerFrame: Long): List<Source> = locked {
    channels.flatMap { channel ->
      channel.segments.mapNotNull { segment ->
        segment.chunks.firstOrNull { mixerFrame >= it.mixerStart && mixerFrame < it.mixerStart + it.count }
          ?.let { Source(channel.name, segment.id, it.segStart + (mixerFrame - it.mixerStart)) }
      }
    }
  }

  fun diagnostics(): Diagnostics = locked {
    Diagnostics(
      sampleRate = sink?.sampleRate,
      mixedFrames = mixedFrames,
      playedFrames = playedFrames,
      clippedFrames = clippedFrames,
      outputStarvations = outputStarvations,
      flushedFrames = flushedFrames,
      outputFailures = outputFailures,
      paddedFrames = paddedFrames,
      channels = channels.map {
        ChannelDiagnostics(
          it.name,
          it.underrunEvents,
          it.underrunFrames,
          it.droppedFrames,
          it.heldFrames,
          it.segments.size,
          it.dropWaitFrames,
        )
      },
    )
  }

  // ---- mixer thread ---------------------------------------------------------------------------

  /**
   * One mixer-thread step: sync the output clock, mix until the queue target is met, play/pause.
   * Building, flushing and releasing the sink run between two lock sections (AudioTrack IPC must
   * not block producers or the main thread). A failing sink is dropped, reported and rebuilt on a
   * later tick; anything else that throws here is an internal failure and permanent.
   */
  fun tick(): TickResult = guarded {
    val plan = locked {
      checkUsable()
      planOutput()
    }
    val outcome = applyOutputPlan(plan)
    val result = locked {
      installOutput(plan, outcome)
      tickLocked()
    }
    releaseDetachedSinks()
    result
  }

  fun release() {
    val gone: List<LoggeRythmMixerSink> = locked {
      if (released) return@locked emptyList<LoggeRythmMixerSink>()
      released = true
      val all = ArrayList(detachedSinks)
      detachedSinks.clear()
      sink?.let { all += it }
      sink = null
      sinkPlaying = false
      all
    }
    gone.forEach { it.release() }
  }

  private inline fun <T> guarded(block: () -> T): T = try {
    block()
  } catch (t: Throwable) {
    if (failure == null) {
      failure = t
      log.error("Mixer tick failed, every channel now fails: ${t.message ?: t.javaClass.name}")
    }
    throw t
  }

  private class OutputPlan(
    val flush: LoggeRythmMixerSink?,
    val release: LoggeRythmMixerSink?,
    val createRate: Int?,
  )

  private class OutputOutcome(
    val created: LoggeRythmMixerSink? = null,
    val failure: LoggeRythmMixerOutputException? = null,
    /** The sink whose flush failed (it must be dropped). */
    val failedSink: LoggeRythmMixerSink? = null,
  )

  /** Under the lock: what the sink needs (flush, rate switch, (re)build) before mixing. */
  private fun planOutput(): OutputPlan {
    sink?.let { s ->
      try {
        updatePlayed()
      } catch (error: LoggeRythmMixerOutputException) {
        dropSink(s, error)
      }
    }
    var flush: LoggeRythmMixerSink? = null
    var release: LoggeRythmMixerSink? = null
    // The padded tail was heard: the rest of its silence must not delay what plays next.
    if (paddingEnd > consumedOutFrames && channels.none { c -> c.segments.any { it.mixEnd > playedFrames } }) {
      flushRequested = true
    }
    if (flushRequested) {
      flushRequested = false
      discardQueued()
      flush = sink
    }
    val required = requiredRate()
    val current = sink
    if (current != null && required != null && current.sampleRate != required) {
      log.info("Mixer output switches ${current.sampleRate} Hz -> $required Hz")
      discardQueued()
      sink = null
      release = current
      flush = null
    }
    var createRate: Int? = null
    if (sink == null) {
      val o = outage
      if (required == null) {
        // nobody waits for output: the retry window starts again with the next attempt
        o?.retryStartNs = null
      } else if (outputFailure == null) {
        val now = nanoTime()
        if (o == null || now - lastCreateAttemptNs >= config.outputRetryIntervalMs * 1_000_000L) {
          lastCreateAttemptNs = now
          createRate = required
        }
      }
    }
    return OutputPlan(flush, release, createRate)
  }

  /** Outside the lock, ticking thread only: the slow sink work. */
  private fun applyOutputPlan(plan: OutputPlan): OutputOutcome {
    plan.release?.release()
    plan.flush?.let { s ->
      try {
        s.flush()
      } catch (error: LoggeRythmMixerOutputException) {
        return OutputOutcome(failure = error, failedSink = s)
      }
    }
    val rate = plan.createRate ?: return OutputOutcome()
    return try {
      OutputOutcome(created = sinkFactory.create(rate))
    } catch (error: LoggeRythmMixerOutputException) {
      OutputOutcome(failure = error)
    }
  }

  /** Under the lock: takes the outcome of [applyOutputPlan]. */
  private fun installOutput(plan: OutputPlan, outcome: OutputOutcome) {
    outcome.failure?.let { error ->
      val failed = outcome.failedSink
      if (failed != null) dropSink(failed, error) else onOutputFailure(error)
    }
    val created = outcome.created ?: return
    check(created.sampleRate == plan.createRate) { "Sink factory built ${created.sampleRate} Hz for ${plan.createRate} Hz" }
    if (released || sink != null || requiredRate() != created.sampleRate) {
      // the channels changed while it was being built; the next tick builds the right one
      detachedSinks += created
      return
    }
    sink = created
    sinkBase = mixedFrames
    acceptedFrames = mixedFrames
    playedFrames = mixedFrames
    consumedOutFrames = mixedFrames
    outputMoving = false
    sinkPlaying = false
  }

  private fun releaseDetachedSinks() {
    val gone: List<LoggeRythmMixerSink> = locked {
      if (detachedSinks.isEmpty()) return@locked emptyList<LoggeRythmMixerSink>()
      ArrayList(detachedSinks).also { detachedSinks.clear() }
    }
    gone.forEach { it.release() }
  }

  /** The sink failed: everything queued in it is lost (counted as played), it is released later. */
  private fun dropSink(s: LoggeRythmMixerSink, error: LoggeRythmMixerOutputException) {
    if (sink === s) {
      discardQueued()
      sink = null
      detachedSinks += s
    }
    onOutputFailure(error)
  }

  /** Loud, never silent: the first failure of an outage is reported, a long one fails the writes. */
  private fun onOutputFailure(error: LoggeRythmMixerOutputException) {
    outputFailures++
    val now = nanoTime()
    val o = outage ?: Outage(now).also {
      outage = it
      report("mixer-output-failed", "Mixer output failed; rebuilding it: ${error.message}")
    }
    o.attempts++
    if (o.attempts > 1) {
      rateLimiter.error("output") { "Mixer output still failing (attempt ${o.attempts}): ${error.message}" }
    }
    val start = o.retryStartNs ?: now.also { o.retryStartNs = it }
    if (outputFailure == null && now - start >= config.outputRetryWindowMs * 1_000_000L) {
      val downMs = (now - o.startNs) / 1_000_000L
      outputFailure = LoggeRythmMixerOutputException(
        "Mixer output unavailable for $downMs ms after ${o.attempts} attempts: ${error.message}",
        error,
      )
      o.retryStartNs = null
      report(
        "mixer-output-unavailable",
        "Mixer output still failing after $downMs ms and ${o.attempts} attempts; players' writes fail until one opens a new output",
      )
    }
  }

  private fun onOutputWorking() {
    val o = outage ?: return
    outage = null
    report(
      "mixer-output-rebuilt",
      "Mixer output works again after ${(nanoTime() - o.startNs) / 1_000_000L} ms and ${o.attempts} failed attempt(s)",
    )
  }

  private fun tickLocked(): TickResult {
    var mixedThisTick = 0
    val s = sink
    if (s != null) {
      try {
        mixedThisTick = fillSink(s)
      } catch (error: LoggeRythmMixerOutputException) {
        dropSink(s, error)
      }
    }
    channels.forEach { channel -> channel.segments.forEach { it.pruneChunks(playedFrames) } }
    val wantPlay = wantsPlayback()
    val live = sink
    if (live != null) {
      try {
        if (wantPlay && !sinkPlaying) {
          live.play()
          sinkPlaying = true
          // a resumed AudioTrack waits for its start threshold again
          outputMoving = false
        } else if (!wantPlay && sinkPlaying) {
          live.pause()
          sinkPlaying = false
          outputMoving = false
        }
      } catch (error: LoggeRythmMixerOutputException) {
        dropSink(live, error)
      }
    }
    detectStarvation(mixedThisTick)
    return TickResult(mixedThisTick, sinkPlaying, idle = !wantPlay)
  }

  /** Mixes and writes until the sink is full or the queue budget is used; returns frames mixed. */
  private fun fillSink(s: LoggeRythmMixerSink): Int {
    updatePlayed()
    var mixedThisTick = 0
    // AudioTrack cannot advance its head until the current route's start threshold is met.
    // A lower cap would wait forever for the very first frame to leave the buffer (P1003).
    val maxQueued = max(framesFor(s.sampleRate, config.maxQueuedMs), s.startThresholdFrames)
    while (true) {
      if (pendingCount > 0) {
        val accepted = s.writeFloat(mixBuffer, pendingOffset, pendingCount)
        check(accepted in 0..pendingCount) { "Sink accepted $accepted of $pendingCount frames" }
        if (accepted > 0) onOutputWorking()
        acceptedFrames += accepted
        pendingOffset += accepted
        pendingCount -= accepted
        if (pendingCount > 0) break
      }
      // budget against what left the sink's buffer, not what was heard (downstream latency excluded)
      val room = maxQueued - (mixedFrames - consumedOutFrames)
      if (room <= 0) break
      var n = mixStep(s.sampleRate, room.toInt())
      if (n == 0) {
        val missing = s.startThresholdFrames - (mixedFrames - consumedOutFrames)
        if (missing <= 0 || !mustPadTail()) break
        n = mixStep(s.sampleRate, missing.toInt(), padding = true)
        if (n == 0) break
      }
      mixedThisTick += n
      pendingOffset = 0
      pendingCount = n
    }
    updatePlayed()
    return mixedThisTick
  }

  /**
   * The rest of a finished stream sits in a sink that is not moving, and nobody can deliver PCM
   * behind it. AudioTrack does not start below its start threshold, so a shorter rest (a seek close
   * to the end, a very short track) would never be heard and never finish (P1003). Only then may
   * silence fill the gap: it belongs to no segment, so no position counts it.
   */
  private fun mustPadTail(): Boolean = !outputMoving &&
    channels.none { it.front()?.state == PLAYING } &&
    channels.any { channel -> channel.segments.any { it.state == PLAYING && it.mixEnd > consumedOutFrames } }

  private fun updatePlayed() {
    val s = sink ?: return
    val played = s.playedFrames()
    val consumed = s.consumedFrames()
    check(played >= 0 && consumed >= 0) { "Sink reported negative frames (played $played, consumed $consumed)" }
    val candidate = min(sinkBase + played, acceptedFrames)
    if (candidate > playedFrames) playedFrames = candidate
    val drained = max(min(sinkBase + consumed, acceptedFrames), playedFrames)
    if (drained > consumedOutFrames) {
      consumedOutFrames = drained
      outputMoving = sinkPlaying
    }
    // run dry: AudioFlinger may stop the track, and it then waits for the threshold again
    if (consumedOutFrames >= acceptedFrames) outputMoving = false
  }

  /** Everything mixed so far counts as played (it was played or thrown away). */
  private fun discardQueued() {
    val discarded = mixedFrames - playedFrames
    if (discarded > 0) flushedFrames += discarded
    playedFrames = mixedFrames
    acceptedFrames = mixedFrames
    consumedOutFrames = mixedFrames
    outputMoving = false
    paddingEnd = 0
    sinkBase = mixedFrames
    pendingOffset = 0
    pendingCount = 0
    sinkPlaying = false
    // a declick ramp in flight was thrown away with the queue: end those pauses/releases at 0
    channels.forEach { channel ->
      channel.segments.forEach { segment -> if (segment.pausing || segment.retiring) segment.declickPos = 0 }
    }
  }

  private fun requiredRate(): Int? {
    var rate: Int? = null
    var owner: Channel? = null
    for (channel in channels) {
      val segment = channel.front() ?: continue
      if (segment.state != PLAYING) continue
      if (rate != null && rate != segment.sampleRate) {
        throw LoggeRythmMixerRateMismatchException(channel.name, segment.sampleRate, owner!!.name, rate)
      }
      rate = segment.sampleRate
      owner = channel
    }
    return rate
  }

  private fun wantsPlayback(): Boolean = channels.any { channel ->
    channel.segments.any { it.state == PLAYING && (!it.consumedAll || it.mixEnd > playedFrames) }
  }

  private fun detectStarvation(mixedThisTick: Int) {
    val starving = sinkPlaying && mixedThisTick == 0 && pendingCount == 0 && playedFrames >= mixedFrames &&
      channels.any { channel ->
        val segment = channel.front()
        segment != null && segment.state == PLAYING && segment.started && !segment.stopped &&
          !segment.pausing && !segment.retiring
      }
    if (starving && !inStarvation) {
      outputStarvations++
      rateLimiter.error("starvation") { "Mixer output ran dry: no channel delivered PCM (total $outputStarvations)" }
    }
    inStarvation = starving
  }

  /** Mixes one block; with [padding] a block of silence that no segment delivered (see [mustPadTail]). */
  private fun mixStep(rate: Int, room: Int, padding: Boolean = false): Int {
    executeDueOps(rate)
    var n = min(framesFor(rate, config.blockMs), room)
    ops.firstOrNull()?.let { n = min(n.toLong(), it.op.mixerFrame - mixedFrames).toInt() }
    var need = if (padding) room else 0
    for (channel in channels) need = max(need, channel.framesNeeded())
    n = min(n, need)
    if (n <= 0) return 0
    if (mixBuffer.size < n * 2) mixBuffer = FloatArray(n * 2)
    mixBuffer.fill(0f, 0, n * 2)
    for (channel in channels) channel.mixInto(n)
    applyOutputFade(rate, n)
    clip(n)
    mixedFrames += n
    if (padding) {
      paddingEnd = mixedFrames
      paddedFrames += n
    }
    for (channel in channels) channel.retireEnvelopes(mixedFrames)
    return n
  }

  private fun applyOutputFade(rate: Int, n: Int) {
    if (outputFadeMs <= 0L) return
    if (outputFadeStartFrame < 0L) outputFadeStartFrame = mixedFrames
    val total = (rate.toLong() * outputFadeMs / 1000L).coerceAtLeast(1L)
    for (frame in 0 until n) {
      val progress = (mixedFrames + frame - outputFadeStartFrame).toDouble() / total
      val gain = LoggeRythmAlarmSchedule.fadeInGain(progress)
      mixBuffer[frame * 2] *= gain
      mixBuffer[frame * 2 + 1] *= gain
    }
    if (mixedFrames + n - outputFadeStartFrame >= total) {
      outputFadeMs = 0L
      outputFadeStartFrame = -1L
    }
  }

  private fun clip(n: Int) {
    var clipped = 0
    for (frame in 0 until n) {
      var hit = false
      for (c in 0..1) {
        val i = frame * 2 + c
        val v = mixBuffer[i]
        check(!v.isNaN() && !v.isInfinite()) { "Mixer produced non-finite sample $v at mixer frame ${mixedFrames + frame}" }
        if (v > 1f) {
          mixBuffer[i] = 1f
          hit = true
        } else if (v < -1f) {
          mixBuffer[i] = -1f
          hit = true
        }
      }
      if (hit) clipped++
    }
    if (clipped > 0) {
      clippedFrames += clipped
      rateLimiter.error("clip") {
        "Mixer hard-limited $clipped frame(s) above full scale at mixer frame $mixedFrames (total $clippedFrames)"
      }
    }
  }

  private fun executeDueOps(rate: Int) {
    while (ops.isNotEmpty() && ops[0].op.mixerFrame == mixedFrames) {
      val pending = ops.removeAt(0)
      when (pending) {
        is PendingOp.Hold -> {
          pending.channel.holdRemaining += pending.frames
          pending.op.status = OpStatus.DONE
        }
        is PendingOp.Drop -> executeDrop(pending)
        is PendingOp.Splice -> executeSplice(pending, rate)
        is PendingOp.Callback -> {
          pending.op.status = OpStatus.DONE
          firedCallbacks += pending.callback to mixedFrames
        }
      }
    }
  }

  private fun executeDrop(pending: PendingOp.Drop) {
    val segment = pending.segment
    val channel = segment.channel
    if (segment.released || segment.consumedAll || segment !in channel.segments) {
      fail(pending, "mixer-drop-segment-gone", "${segment.label} ended before the drop at mixer frame $mixedFrames")
      return
    }
    if (channel.hasPendingDrop() && !channel.hasPendingDropFor(segment)) {
      fail(pending, "mixer-drop-conflict", "${channel.name} still has a pending drop on another segment")
      return
    }
    channel.pendingDropSegment = segment
    channel.pendingDrop += pending.frames
    channel.pendingDropOp = pending.op
    channel.applyPendingDrop(segment, mixedFrames)
  }

  private fun executeSplice(pending: PendingOp.Splice, rate: Int) {
    val to = pending.to
    val segment = to.settle()
    val ready = max(pending.rampFrames, pending.identicalFrames.toLong())
    val notReady = when {
      segment == null -> "no live segment"
      segment.state != PLAYING || segment.pausing || segment.retiring -> "not playing (${segment.describe()})"
      !segment.started && !segment.readyToStart() -> "not started, ${segment.ring.availableFrames()} frames buffered"
      to.holdRemaining > 0 -> "held for ${to.holdRemaining} more frames"
      to.hasPendingDropFor(segment) -> "drop of ${to.pendingDrop} frames still pending"
      segment.ring.availableFrames() < ready ->
        "only ${segment.ring.availableFrames()} of $ready frames buffered"
      segment.sampleRate != rate -> "segment rate ${segment.sampleRate} Hz differs from mix rate $rate Hz"
      else -> null
    }
    if (notReady != null) {
      fail(pending, "mixer-splice-target-not-ready", "splice ${pending.from.name} -> ${to.name} at mixer frame $mixedFrames: ${to.name} $notReady")
      return
    }
    pending.guard?.let { guard ->
      val drift = guardDrift(pending.from, segment!!, guard)
      if (drift != null) {
        fail(pending, "mixer-splice-position-mismatch", "splice ${pending.from.name} -> ${to.name} at mixer frame $mixedFrames: $drift")
        return
      }
    }
    if (pending.identicalFrames > 0) {
      val mismatch = identityMismatch(pending.from, segment!!, pending.identicalFrames)
      if (mismatch != null) {
        fail(pending, "mixer-splice-content-mismatch", "splice ${pending.from.name} -> ${to.name} at mixer frame $mixedFrames: $mismatch")
        return
      }
    }
    if (!pending.from.canAppendEnvelopeAt(mixedFrames) || !to.canAppendEnvelopeAt(mixedFrames)) {
      fail(pending, "mixer-splice-envelope-conflict", "splice ${pending.from.name} -> ${to.name} at mixer frame $mixedFrames overlaps a scheduled gain ramp")
      return
    }
    pending.from.addEnvelope(Envelope(mixedFrames, pending.rampFrames, 0f, pending.curve))
    to.addEnvelope(Envelope(mixedFrames, pending.rampFrames, 1f, pending.curve))
    pending.op.status = OpStatus.DONE
  }

  /**
   * Null when, at the frame about to be mixed, [from] feeds [SpliceGuard.fromSegment] at
   * [SpliceGuard.fromFrame] and [toSegment] (the target's settled front) is [SpliceGuard.toSegment]
   * at [SpliceGuard.toFrame]; otherwise what drifted. Runs before [Channel.mixInto] of the frame, so
   * `consumed` is exactly the segment frame that would be mixed next.
   */
  private fun guardDrift(from: Channel, toSegment: Segment, guard: SpliceGuard): String? {
    val fromSegment = from.settle()
    return when {
      fromSegment == null -> "${from.name} feeds nothing, not ${guard.fromSegment.label}"
      fromSegment !== guard.fromSegment -> "${from.name} feeds ${fromSegment.label}, not ${guard.fromSegment.label}"
      !fromSegment.feedingNow() ->
        "${from.name} is not feeding: ${fromSegment.label} at frame ${fromSegment.consumed}, " +
          "expected ${guard.fromFrame} (${fromSegment.describe()})"
      fromSegment.consumed != guard.fromFrame ->
        "${fromSegment.label} at frame ${fromSegment.consumed}, expected ${guard.fromFrame}"
      toSegment !== guard.toSegment ->
        "${toSegment.channel.name} feeds ${toSegment.label}, not ${guard.toSegment.label}"
      toSegment.consumed != guard.toFrame ->
        "${toSegment.label} at frame ${toSegment.consumed}, expected ${guard.toFrame}"
      else -> null
    }
  }

  /** Null when [from]'s next [frames] frames equal [toSegment]'s next [frames], else why not. */
  private fun identityMismatch(from: Channel, toSegment: Segment, frames: Int): String? {
    val fromSegment = from.settle()
    return when {
      fromSegment == null -> "${from.name} has no live segment"
      !fromSegment.feedingNow() -> "${from.name} is not feeding (${fromSegment.describe()})"
      fromSegment.channelCount != toSegment.channelCount ->
        "${from.name} has ${fromSegment.channelCount} channels, ${toSegment.channel.name} ${toSegment.channelCount}"
      fromSegment.ring.availableFrames() < frames ->
        "${from.name} buffers only ${fromSegment.ring.availableFrames()} of $frames compared frames"
      else -> {
        val a = ShortArray(frames * fromSegment.channelCount)
        val b = ShortArray(frames * toSegment.channelCount)
        fromSegment.ring.peek(a, 0, 0, frames)
        toSegment.ring.peek(b, 0, 0, frames)
        val first = a.indices.firstOrNull { a[it] != b[it] }
        first?.let {
          "next $frames frames differ from frame ${it / fromSegment.channelCount} " +
            "(${from.name}#${fromSegment.id}@${fromSegment.consumed} vs ${toSegment.label}@${toSegment.consumed})"
        }
      }
    }
  }

  // ---- helpers --------------------------------------------------------------------------------

  private fun schedule(pending: PendingOp): Operation {
    val index = ops.indexOfFirst { it.op.mixerFrame > pending.op.mixerFrame }
    if (index < 0) ops += pending else ops.add(index, pending)
    requestTick()
    return pending.op
  }

  private fun fail(pending: PendingOp, code: String, message: String) {
    pending.op.status = OpStatus.FAILED
    pending.op.failure = code
    pending.op.message = message
    if (pending is PendingOp.Splice && !pending.report) {
      // the caller owns this failure (it reads op.failure and records it); still logged here
      log.error("Mixer operation failed [$code]: $message")
    } else {
      report(code, message)
    }
  }

  private fun report(code: String, message: String) {
    log.error("Mixer [$code]: $message")
    reports += code to message
  }

  private fun checkFuture(frame: Long, what: String) {
    check(frame >= mixedFrames) { "Cannot schedule $what at mixer frame $frame: frames before $mixedFrames are already mixed" }
  }

  private fun requireRegistered(channel: Channel) {
    check(channel in channels) { "Mixer channel '${channel.name}' is not registered" }
  }

  private fun checkUsable() {
    check(!released) { "Mixer was released" }
    failure?.let { throw LoggeRythmMixerFailedException(it) }
  }

  private fun otherChannelQueued(self: Channel): Boolean =
    channels.any { it !== self && it.lastMixEnd > playedFrames }

  private fun otherChannelRunning(self: Channel): Boolean = channels.any { channel ->
    if (channel === self) return@any false
    val segment = channel.front()
    segment != null && segment.state == PLAYING && segment.started && !segment.pausing && !segment.retiring
  }

  private inline fun <T> locked(block: () -> T): T {
    try {
      return synchronized(lock) { block() }
    } finally {
      dispatchReports()
    }
  }

  /**
   * Runs every drained report and callback even when one throws (none of the batch is lost), then
   * rethrows the first failure with the others attached as suppressed.
   */
  private fun dispatchReports() {
    if (Thread.holdsLock(lock)) return // a nested atomically{} block; the outermost one dispatches
    val (drained, callbacks) = synchronized(lock) {
      if (reports.isEmpty() && firedCallbacks.isEmpty()) return
      Pair(ArrayList(reports).also { reports.clear() }, ArrayList(firedCallbacks).also { firedCallbacks.clear() })
    }
    var first: Throwable? = null
    fun attempt(block: () -> Unit) {
      try {
        block()
      } catch (t: Throwable) {
        if (first == null) first = t else first!!.addSuppressed(t)
      }
    }
    drained.forEach { (code, message) -> attempt { reporter.report(code, message) } }
    callbacks.forEach { (callback, frame) -> attempt { callback(frame) } }
    first?.let { throw it }
  }

  private fun requireGain(gain: Float, what: String) {
    require(!gain.isNaN() && !gain.isInfinite() && gain >= 0f) { "Invalid $what: $gain" }
  }

  private inner class RateLimiter {
    private val lastAt = HashMap<String, Long>()
    private val suppressed = HashMap<String, Int>()

    fun error(key: String, message: () -> String) {
      val now = nanoTime()
      val last = lastAt[key]
      if (last != null && now - last < config.logIntervalMs * 1_000_000L) {
        suppressed[key] = (suppressed[key] ?: 0) + 1
        return
      }
      lastAt[key] = now
      val skipped = suppressed.remove(key) ?: 0
      log.error(if (skipped > 0) "${message()} (+$skipped similar suppressed)" else message())
    }
  }

  internal class Envelope(val start: Long, val length: Long, val target: Float, val curve: LoggeRythmGainCurve) {
    val end: Long get() = start + length
  }

  internal class Chunk(val mixerStart: Long, val segStart: Long, var count: Long)

  private sealed class PendingOp(val op: Operation) {
    abstract fun touches(channel: Channel): Boolean

    class Hold(op: Operation, val channel: Channel, val frames: Long) : PendingOp(op) {
      override fun touches(channel: Channel) = channel === this.channel
    }

    class Drop(op: Operation, val segment: Segment, val frames: Long) : PendingOp(op) {
      override fun touches(channel: Channel) = channel === segment.channel
    }

    class Splice(
      op: Operation,
      val from: Channel,
      val to: Channel,
      val rampFrames: Long,
      val curve: LoggeRythmGainCurve,
      val identicalFrames: Int,
      val report: Boolean,
      val guard: SpliceGuard?,
    ) : PendingOp(op) {
      override fun touches(channel: Channel) = channel === from || channel === to
    }

    class Callback(op: Operation, val callback: (Long) -> Unit) : PendingOp(op) {
      override fun touches(channel: Channel) = false
    }
  }

  // ---- channel --------------------------------------------------------------------------------

  /** One player's input. Its segments are fed one after another (one per AudioOutput). */
  inner class Channel internal constructor(val name: String) {
    internal val segments = ArrayList<Segment>()
    private var nextSegmentId = 0

    // Base gain = AudioOutput.setVolume; changes ramp over the declick length to avoid zipper noise.
    private var baseTarget = 1f
    private var baseCurrent = 1f
    private var baseStep = 0f
    private var baseRampLeft = 0
    private var hasMixedAudio = false

    // Transition gain = mixer-owned envelopes, evaluated per mixer frame.
    private var transitionBase = 1f
    private val envelopes = ArrayList<Envelope>()

    /** The segment [armBoundaryMute] guards, and its mute ramp in frames. */
    internal var boundaryMuteSegment: Segment? = null
    internal var boundaryMuteRamp = -1
    internal var holdRemaining = 0L
    internal var pendingDrop = 0L
    internal var pendingDropSegment: Segment? = null
    internal var pendingDropOp: Operation? = null

    /** Written under the lock, read lock-free by producers ([underrunEventCount]). */
    @Volatile internal var underrunEvents = 0L
    internal var underrunFrames = 0L
    internal var droppedFrames = 0L
    internal var heldFrames = 0L
    internal var dropWaitFrames = 0L
    /** End of the last mixer frame this channel contributed audio to (any segment). */
    internal var lastMixEnd = 0L
    private var inUnderrun = false

    /** Producer thread: a new AudioOutput of this player. Throws on a rate clash with a running channel. */
    fun openSegment(sampleRate: Int, channelCount: Int): Segment = locked {
      checkUsable()
      requireRegistered(this)
      require(sampleRate > 0) { "Invalid sample rate $sampleRate for '$name'" }
      require(channelCount == 1 || channelCount == 2) {
        "Mixer channel '$name' got $channelCount-channel PCM; only mono or stereo is supported"
      }
      checkRateAgainstOthers(sampleRate)
      outputFailure?.let {
        // a player opens a new output after the output failure failed its writes: try again
        outputFailure = null
        log.info("Mixer channel '$name' opens a new output after the output failure; rebuilding the output")
      }
      Segment(this, nextSegmentId++, sampleRate, channelCount, framesFor(sampleRate, config.ringMs))
        .also { segments += it }
    }

    /** Player volume (focus ducking, loudness, sleep fade). Allowed after an output failure. */
    fun setBaseGain(gain: Float) {
      locked {
        requireGain(gain, "base gain for '$name'")
        baseTarget = gain
        val rate = sink?.sampleRate
        if (!hasMixedAudio || rate == null) {
          baseCurrent = gain
          baseRampLeft = 0
        } else {
          baseRampLeft = framesFor(rate, config.declickMs)
          baseStep = (gain - baseCurrent) / baseRampLeft
        }
      }
    }

    /** Transition gain at the next mixed frame (diagnostics and tests). */
    fun transitionGainNow(): Float = locked { transitionGainAt(mixedFrames) }

    /** Throws [LoggeRythmMixerRateMismatchException] when another running channel plays at another rate. */
    fun checkRate(sampleRate: Int) = locked {
      checkUsable()
      requireRegistered(this)
      checkRateAgainstOthers(sampleRate)
    }

    /** Underrun events of this channel so far (AudioOutput.Listener.onUnderrun is derived from it). Lock-free. */
    fun underrunEventCount(): Long = underrunEvents

    /** The base gain this channel moves to (the player volume the output last got). */
    fun baseGainTarget(): Float = locked { baseTarget }

    /** First mixer frame at which no scheduled envelope of this channel is still running. */
    fun envelopesEndFrame(): Long = locked { max(mixedFrames, envelopes.lastOrNull()?.end ?: 0L) }

    /** True while a hold, a waiting drop or a scheduled hold/drop/splice will move this channel. */
    fun alignmentPending(): Boolean = locked {
      holdRemaining > 0 || pendingDrop > 0 || ops.any { it !is PendingOp.Callback && it.touches(this) }
    }

    /** The segment this channel feeds from next, or null. */
    fun frontSegment(): Segment? = locked { settle() }

    internal fun checkRateAgainstOthers(sampleRate: Int) {
      for (other in channels) {
        if (other === this) continue
        val segment = other.front() ?: continue
        if (segment.state == PLAYING && segment.sampleRate != sampleRate) {
          throw LoggeRythmMixerRateMismatchException(name, sampleRate, other.name, segment.sampleRate)
        }
      }
    }

    internal fun front(): Segment? = segments.firstOrNull { !it.consumedAll }

    internal fun hasPendingDrop(): Boolean = pendingDrop > 0 && pendingDropSegment != null

    internal fun hasPendingDropFor(segment: Segment): Boolean = pendingDrop > 0 && pendingDropSegment === segment

    internal fun audibleNow(): Boolean = max(baseCurrent, baseTarget) > 0f && transitionGainAt(mixedFrames) > 0f

    /** Resolves finished segments and finished declick ramps; returns the segment to feed from. */
    internal fun settle(): Segment? {
      while (true) {
        val segment = front() ?: return null
        val available = segment.ring.availableFrames()
        if (segment.retiring && (available == 0 || segment.declickPos == 0)) {
          abandonDrop(segment, "released")
          segment.ring.discardAll()
          segments.remove(segment)
          continue
        }
        if (segment.pausing && (available == 0 || segment.declickPos == 0)) {
          segment.pausing = false
          segment.state = PAUSED
          return segment
        }
        if (segment.stopped && available == 0) {
          abandonDrop(segment, "drained to end of stream")
          segment.consumedAll = true
          continue
        }
        return segment
      }
    }

    internal fun abandonDrop(segment: Segment, why: String) {
      if (!hasPendingDropFor(segment)) return
      val op = pendingDropOp
      val missing = pendingDrop
      pendingDrop = 0
      pendingDropSegment = null
      pendingDropOp = null
      val message = "${segment.label} $why with $missing frames of its drop still pending"
      if (op != null) {
        op.status = OpStatus.FAILED
        op.failure = "mixer-drop-incomplete"
      }
      report("mixer-drop-incomplete", message)
    }

    internal fun applyPendingDrop(segment: Segment, mixerFrame: Long) {
      if (!hasPendingDropFor(segment)) return
      val dropped = segment.ring.skip(min(pendingDrop, Int.MAX_VALUE.toLong()).toInt())
      if (dropped == 0) return
      segment.consumed += dropped
      segment.appendChunk(mixerFrame, segment.consumed, 0)
      droppedFrames += dropped
      pendingDrop -= dropped
      if (pendingDrop == 0L) {
        pendingDropSegment = null
        pendingDropOp?.status = OpStatus.DONE
        pendingDropOp = null
      }
    }

    internal fun framesNeeded(): Int {
      val segment = settle() ?: return 0
      if (segment.state != PLAYING) return 0
      if (!segment.started && !segment.readyToStart()) return 0
      if (holdRemaining > 0) return min(holdRemaining, Int.MAX_VALUE.toLong()).toInt()
      var available = segment.ring.availableFrames()
      if (hasPendingDropFor(segment)) available = max(0, available - min(pendingDrop, Int.MAX_VALUE.toLong()).toInt())
      if (segment.declickTarget == 0) available = min(available, segment.declickPos)
      return available
    }

    internal fun mixInto(n: Int) {
      var k = 0
      while (k < n) {
        val segment = settle()
        if (segment == null || segment.state != PLAYING || (!segment.started && !segment.tryStart())) {
          holdRemaining = max(0L, holdRemaining - (n - k))
          inUnderrun = false
          return
        }
        if (holdRemaining > 0) {
          val held = min(holdRemaining, (n - k).toLong()).toInt()
          holdRemaining -= held
          heldFrames += held
          k += held
          continue
        }
        applyPendingDrop(segment, mixedFrames + k)
        if (hasPendingDropFor(segment) && !segment.stopped && !segment.retiring && !segment.pausing) {
          // waiting for the frames a drop must discard: silence by design, position held
          dropWaitFrames += n - k
          inUnderrun = false
          return
        }
        var available = if (hasPendingDropFor(segment)) 0 else segment.ring.availableFrames()
        if (segment.declickTarget == 0) available = min(available, segment.declickPos)
        if (available == 0) {
          // settle() resolves these on the next pass; anything else is a real underrun.
          if (segment.stopped || segment.retiring || segment.pausing) continue
          underrun(segment, n - k)
          return
        }
        val take = min(available, n - k)
        mixFrames(segment, take, k)
        k += take
        inUnderrun = false
      }
    }

    private fun underrun(segment: Segment, frames: Int) {
      underrunFrames += frames
      if (!inUnderrun) {
        underrunEvents++
        inUnderrun = true
        val events = underrunEvents
        rateLimiter.error("underrun:$name") {
          "Mixer underrun on '$name' (${segment.label}) at mixer frame ${mixedFrames}: silence inserted, " +
            "position held (events $events, frames $underrunFrames)"
        }
      }
    }

    private fun mixFrames(segment: Segment, take: Int, bufferOffset: Int) {
      val cc = segment.channelCount
      if (scratch.size < take * cc) scratch = ShortArray(take * cc)
      val read = segment.ring.read(scratch, 0, take)
      check(read == take) { "Ring of ${segment.label} delivered $read of $take frames" }
      val firstMixerFrame = mixedFrames + bufferOffset
      for (i in 0 until take) {
        val gain = nextBaseGain() * transitionGainAt(firstMixerFrame + i) * segment.nextDeclick() *
          segment.boundaryGain(segment.consumed + i)
        val out = (bufferOffset + i) * 2
        if (cc == 2) {
          mixBuffer[out] += scratch[i * 2] / 32768f * gain
          mixBuffer[out + 1] += scratch[i * 2 + 1] / 32768f * gain
        } else {
          val v = scratch[i] / 32768f * gain
          mixBuffer[out] += v
          mixBuffer[out + 1] += v
        }
      }
      segment.appendChunk(firstMixerFrame, segment.consumed, take.toLong())
      if (segment.firstMixed < 0) segment.firstMixed = firstMixerFrame
      segment.consumed += take
      segment.mixEnd = firstMixerFrame + take
      lastMixEnd = segment.mixEnd
      hasMixedAudio = true
    }

    private fun nextBaseGain(): Float {
      if (baseRampLeft > 0) {
        baseRampLeft--
        baseCurrent = if (baseRampLeft == 0) baseTarget else baseCurrent + baseStep
      }
      return baseCurrent
    }

    internal fun transitionGainAt(frame: Long): Float {
      var value = transitionBase
      for (envelope in envelopes) {
        if (frame < envelope.start) return value
        if (frame < envelope.end) {
          return curve(value, envelope.target, (frame - envelope.start).toDouble() / envelope.length, envelope.curve)
        }
        value = envelope.target
      }
      return value
    }

    internal fun canAppendEnvelopeAt(start: Long): Boolean = envelopes.lastOrNull()?.let { start >= it.end } ?: true

    internal fun addEnvelope(envelope: Envelope) {
      check(canAppendEnvelopeAt(envelope.start)) {
        "Gain ramp on '$name' at mixer frame ${envelope.start} overlaps or precedes the ramp ending at ${envelopes.last().end}"
      }
      envelopes += envelope
    }

    internal fun retarget(atFrame: Long, lengthFrames: Long, target: Float, curve: LoggeRythmGainCurve) {
      val current = transitionGainAt(atFrame)
      envelopes.clear()
      transitionBase = current
      envelopes += Envelope(atFrame, lengthFrames, target, curve)
    }

    internal fun retireEnvelopes(mixedUpTo: Long) {
      while (envelopes.isNotEmpty() && envelopes[0].end <= mixedUpTo) {
        transitionBase = envelopes.removeAt(0).target
      }
    }
  }

  // ---- segment --------------------------------------------------------------------------------

  /** One AudioOutput's stream: frames numbered from 0, position mapped through the chunk log. */
  inner class Segment internal constructor(
    val channel: Channel,
    val id: Int,
    val sampleRate: Int,
    val channelCount: Int,
    capacityFrames: Int,
  ) {
    internal val ring = LoggeRythmPcmRing(capacityFrames, channelCount)
    internal val chunks = ArrayDeque<Chunk>()
    private val declickFrames = framesFor(sampleRate, config.declickMs)

    internal var state = PAUSED
    internal var pausing = false
    internal var retiring = false
    @Volatile internal var stopped = false
    @Volatile internal var released = false
    internal var started = false
    internal var consumedAll = false
    internal var consumed = 0L
    internal var mixEnd = 0L
    /** Mixer frame of this segment's first mixed frame; -1 until then. */
    internal var firstMixed = -1L
    internal var declickPos = declickFrames
    internal var declickTarget = declickFrames
    /** Segment frame from which [armBoundaryMute] silences this segment; MAX_VALUE = no mute. */
    internal var muteFrom = Long.MAX_VALUE
    private var muteRamp = 0

    val label: String get() = "${channel.name}#$id"
    val capacityFrames: Int get() = ring.capacityFrames
    val writtenFrames: Long get() = ring.writtenFrames

    /** Producer thread. Returns true when [buffer] was taken completely, false when the ring is full. */
    fun write(buffer: ByteBuffer): Boolean {
      checkWritable()
      ring.write(buffer)
      return !buffer.hasRemaining()
    }

    /** Producer thread. Returns frames taken. */
    fun write(samples: ShortArray, offsetFrames: Int, frameCount: Int): Int {
      checkWritable()
      return ring.write(samples, offsetFrames, frameCount)
    }

    fun play() {
      locked {
        checkUsable()
        check(!released) { "play() on released $label" }
        if (state == PLAYING && !pausing) return@locked
        channel.checkRateAgainstOthers(sampleRate)
        state = PLAYING
        pausing = false
        // A declicked pause ramps back in; an immediate (sink-paused) one resumes seamlessly.
        declickTarget = declickFrames
      }
      requestTick()
    }

    /** Allowed after an output failure, so the player's error path can still pause. */
    fun pause() {
      locked {
        check(!released) { "pause() on released $label" }
        if (state == PAUSED || pausing) return@locked
        if (needsDeclick()) {
          pausing = true
          declickTarget = 0
        } else {
          state = PAUSED
        }
      }
      requestTick()
    }

    /** End of stream: the rest drains, then [positionFrames] reaches [writtenFrames]. */
    fun stop() {
      locked {
        checkUsable()
        check(!released) { "stop() on released $label" }
        stopped = true
      }
      requestTick()
    }

    fun release() {
      locked {
        if (released) return@locked
        released = true
        if (this !in channel.segments) return@locked
        if (channel.front() === this && needsDeclick()) {
          retiring = true
          pausing = false
          declickTarget = 0
        } else {
          channel.settleReleased(this)
        }
      }
      requestTick()
    }

    /**
     * Playback thread: the sink starts a new stream (a gapless item change) at about [segmentFrame].
     * Mutes from there when the channel's boundary mute is armed; otherwise nothing happens.
     */
    fun markStreamBoundary(segmentFrame: Long) {
      locked {
        if (released || channel.boundaryMuteSegment !== this || segmentFrame <= 0) return@locked
        val from = max(segmentFrame, consumed)
        if (from < muteFrom) {
          muteFrom = from
          muteRamp = channel.boundaryMuteRamp
          log.info("Mixer mutes $label from frame $from (stream boundary at $segmentFrame)")
        }
      }
    }

    internal fun boundaryGain(segmentFrame: Long): Float = when {
      segmentFrame < muteFrom -> 1f
      muteRamp == 0 -> 0f
      else -> max(0f, 1f - (segmentFrame - muteFrom + 1).toFloat() / muteRamp)
    }

    /** Frames of this segment that left the speaker (played, dropped or flushed). */
    fun positionFrames(): Long = locked { positionAt(playedFrames) }

    fun isPlaying(): Boolean = locked { state == PLAYING && !pausing }

    /** Frames consumed so far (mixed or dropped): the segment frame the mixer feeds next. */
    fun consumedFrames(): Long = locked { consumed }

    /** Frames written but not consumed yet. */
    fun bufferedFrames(): Int = locked { ring.availableFrames() }

    /** Mixer frame at which this segment's first frame was mixed, or null before that. */
    fun firstMixedFrame(): Long? = locked { firstMixed.takeIf { it >= 0 } }

    /** Mixed continuously from the next mixer frame on: playing, started, nothing held or dropping, frames buffered. */
    fun isFeeding(): Boolean = locked { channel.settle() === this && feedingNow() }

    /** Copies (without consuming) up to [frames] frames after skipping [skipFrames] unread ones. */
    fun peekPcm(skipFrames: Int, frames: Int): ShortArray = locked {
      val out = ShortArray(frames * channelCount)
      val n = ring.peek(out, 0, skipFrames, frames)
      check(n == frames) { "Peek of $frames frames (+$skipFrames) on $label found only $n buffered" }
      out
    }

    internal fun feedingNow(): Boolean =
      state == PLAYING && !pausing && !retiring && started && channel.holdRemaining == 0L &&
        !channel.hasPendingDropFor(this) && ring.availableFrames() > 0

    internal fun readyToStart(): Boolean =
      stopped || ring.availableFrames() >= framesFor(sampleRate, config.startThresholdMs)

    internal fun tryStart(): Boolean {
      if (readyToStart()) started = true
      return started
    }

    internal fun nextDeclick(): Float {
      if (declickPos < declickTarget) declickPos++ else if (declickPos > declickTarget) declickPos--
      return if (declickPos == declickFrames) 1f else declickPos.toFloat() / declickFrames
    }

    internal fun appendChunk(mixerStart: Long, segStart: Long, count: Long) {
      val last = chunks.lastOrNull()
      when {
        last != null && last.mixerStart + last.count == mixerStart && last.segStart + last.count == segStart ->
          last.count += count
        last != null && last.count == 0L && last.mixerStart == mixerStart -> {
          chunks.removeLast()
          chunks.addLast(Chunk(mixerStart, segStart, count))
        }
        else -> chunks.addLast(Chunk(mixerStart, segStart, count))
      }
    }

    internal fun positionAt(playedMixerFrame: Long): Long {
      var position = 0L
      for (chunk in chunks) {
        if (chunk.mixerStart > playedMixerFrame) break
        position = chunk.segStart + min(chunk.count, playedMixerFrame - chunk.mixerStart)
      }
      return position
    }

    internal fun pruneChunks(playedMixerFrame: Long) {
      while (chunks.size >= 2 && chunks[1].mixerStart <= playedMixerFrame) chunks.removeFirst()
    }

    internal fun describe(): String =
      "state=$state pausing=$pausing retiring=$retiring started=$started stopped=$stopped " +
        "released=$released consumed=$consumed buffered=${ring.availableFrames()}"

    private fun needsDeclick(): Boolean =
      channel.front() === this && state == PLAYING && started && declickPos > 0 &&
        channel.audibleNow() && otherChannelRunning(channel)

    private fun checkWritable() {
      (failure ?: outputFailure)?.let { throw LoggeRythmMixerFailedException(it) }
      check(!released) { "write() on released $label" }
      check(!stopped) { "write() after stop() on $label" }
    }
  }

  /** Released without a declick ramp: drop its buffered PCM now; flush the sink if it was the only sound. */
  private fun Channel.settleReleased(segment: Segment) {
    val wasFront = front() === segment
    abandonDrop(segment, "released")
    segment.ring.discardAll()
    segments.remove(segment)
    // Flush only stale audio of this channel alone: another channel's frames still queued in the
    // sink (a paused primary next to a released deck) must not be thrown away with it.
    if (wasFront && segment.mixEnd > playedFrames && !otherChannelRunning(this) && !otherChannelQueued(this)) {
      flushRequested = true
    }
  }

  private companion object {
    const val PAUSED = 0
    const val PLAYING = 1

    fun framesFor(sampleRate: Int, ms: Int): Int = max(1, (sampleRate.toLong() * ms / 1000).toInt())

    fun curve(from: Float, to: Float, t: Double, curve: LoggeRythmGainCurve): Float = when (curve) {
      LoggeRythmGainCurve.LINEAR -> (from + (to - from) * t).toFloat()
      LoggeRythmGainCurve.EQUAL_POWER -> {
        // Power moves along sin^2, so a cos fade-out plus a sin fade-in keeps total power constant.
        val s = sin(PI / 2 * t)
        val f2 = from.toDouble() * from
        sqrt(max(0.0, f2 + (to.toDouble() * to - f2) * s * s)).toFloat()
      }
    }
  }
}
