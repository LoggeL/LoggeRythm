package top.logge.loggerythm.player

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Mixer side of one DJ transition A -> clip -> B, pure Kotlin so the whole choreography runs
 * frame-exactly against the real mixer core on the JVM. The controller owns the players; nothing
 * here touches one. Every number is an integer frame at R = [LoggeRythmDjTimeline.sampleRate]
 * (the clip's, A's, B's, the deck's and the mixer's rate): no speed change, no microseconds.
 *
 * 1. [arm]: the deck (the clip FLAC) is muted by transition gain and held or dropped so that its
 *    content lines up with what the primary plays (A).
 * 2. ALIGN_A: the muted deck follows A. Its offset is recomputed from both segments' consumed
 *    frames every [step] and corrected with hold/drop on the deck only; two gain-invariant
 *    correlation [LoggeRythmPcmAligner.Correlation.Match]es at lag <= 1 frame confirm the content
 *    relation K. While A does not feed (underrun, rebuffer), the deck is parked with holds.
 * 3. JOIN_IN: a position-guarded 150 ms splice primary -> deck at the mixer frame where the deck
 *    plays the clip's join-in frame; the mixer refuses it under its lock if either side moved.
 * 4. CLIP: the deck is audible; at the clip's primary-seek frame [Step.SeekPrimary] asks the
 *    controller to self-seek the (muted) primary into B, landing ~250 ms ahead of the deck.
 * 5. ALIGN_B: the muted primary follows the deck in the pure-B tail (same loop, hold/drop on the
 *    primary); JOIN_OUT splices deck -> primary at the clip's join-out frame. Done.
 *
 * Failures are [Failure]s with stable `dj-*` codes; non-fatal events are notices ([takeNotices]).
 * After the join-in committed, [handBack] moves the sound back to the primary (aligned while the
 * deck still plays unstretched A or once the primary carries B), [abort] ends the run for user
 * actions. Cleanup paths ([abort], [handBack] on a failed mixer, [forceCut], [finishCut],
 * [close]) only use operations the mixer allows after an internal failure and never throw on one.
 *
 * Threads: every call comes from the controller's main thread. [measure] is pure and runs on a
 * worker; [markerSink] is called on the mixer thread.
 */
internal class LoggeRythmDjHandoff(
  private val core: LoggeRythmMixerCore,
  private val primary: LoggeRythmMixerLane,
  private val deck: LoggeRythmMixerLane,
  private val timeline: LoggeRythmDjTimeline,
  /** Called on the MIXER thread from scheduled callbacks; the controller hops to main (post(gen)). */
  private val markerSink: (Marker) -> Unit,
  private val config: Config = Config(),
) {
  data class Config(
    val joinRampMs: Long = 150,
    val cutRampMs: Long = 10,
    val declickMs: Long = 10,
    /** A join starts at least this far after the next mixed frame. */
    val leadMs: Long = 20,
    /** A join is scheduled at most this far ahead (keeps the guard's prediction short). */
    val scheduleWindowMs: Long = 400,
    /** Follower frames before this are never measured (Media3 ramp-up, decoder warm-up). */
    val warmupMs: Long = 100,
    val windowMs: Long = LoggeRythmDjTimeline.MEASURE_WINDOW_MS,
    val maxLagMs: Long = LoggeRythmDjTimeline.MEASURE_MAX_LAG_MS,
    val decimation: Int = 4,
    val refineFrames: Int = 6,
    val toleranceFrames: Int = 1,
    val neighbourhoodMs: Long = 1,
    val minPeakPermille: Int = 700,
    val minMarginPermille: Int = 100,
    val silenceRms: Int = 30,
    val confirmations: Int = 2,
    val confirmSpacingMs: Long = 100,
    val maxCorrections: Int = 12,
    val maxMappingCorrections: Int = 2,
    val maxSpliceAttempts: Int = 4,
    val parkMs: Long = 200,
    val minRehearsalMs: Long = 1_000,
    val seekLeadMs: Long = 250,
  ) {
    init {
      require(joinRampMs > 0 && cutRampMs > 0 && declickMs > 0) { "DJ ramps must be > 0 ms: $this" }
      require(leadMs >= 0 && scheduleWindowMs > leadMs) { "DJ schedule window must exceed the lead: $this" }
      require(warmupMs >= 0 && confirmSpacingMs >= 0 && parkMs > 0 && minRehearsalMs >= 0 && seekLeadMs >= 0) {
        "DJ timing values out of range: $this"
      }
      require(windowMs > 0 && maxLagMs > 0) { "DJ measurement window and lag must be > 0 ms: $this" }
      // the timeline checks that both pure regions hold MEASURE_SPAN_MS; a larger span would not fit
      require(windowMs + 2 * maxLagMs <= LoggeRythmDjTimeline.MEASURE_SPAN_MS) {
        "DJ measurement span ${windowMs + 2 * maxLagMs} ms exceeds the timeline's ${LoggeRythmDjTimeline.MEASURE_SPAN_MS} ms"
      }
      require(confirmations >= 1 && maxCorrections >= 1 && maxMappingCorrections >= 0 && maxSpliceAttempts >= 1) {
        "DJ attempt limits out of range: $this"
      }
    }
  }

  /** [detail] holds whole numbers, booleans and short strings only (diagnostics outbox rules). */
  data class Failure(val code: String, val message: String, val detail: Map<String, Any?>)

  enum class Phase { IDLE, ALIGN_A, JOIN_IN, CLIP, SEEKING, ALIGN_B, JOIN_OUT, DONE, FAILED, CUTTING, ABORTED }

  enum class Side { A, B }

  enum class AbortKind {
    /** The primary jumps elsewhere (seek, skip, queue change, stop, release): plain undo. */
    JUMP,

    /** The primary pauses where the listener is (pause, focus loss): keep that place. */
    PAUSE,
  }

  enum class MarkerKind { JOIN_IN_START, JOIN_IN_END, JOIN_OUT_START, JOIN_OUT_END }

  /** What the mixer mixed at [frame] (first and last frame of a join ramp), read on the mixer thread. */
  data class Marker(
    val kind: MarkerKind,
    val frame: Long,
    val sources: List<LoggeRythmMixerCore.Source>,
    val deckUnderruns: Long,
    val primaryUnderruns: Long,
  )

  sealed interface Arm {
    data class Armed(val sampleRate: Int) : Arm

    /** Transient: the controller retries on its next monitor tick. */
    data class NotReady(val failure: Failure) : Arm

    data class Declined(val failure: Failure) : Arm
  }

  sealed interface Step {
    /** Nothing to do yet; call [step] again after the mixer moved on. */
    object Wait : Step

    /** Run [measure] on [snapshot] (off the main thread), then [onMeasured]. */
    class Measure(val snapshot: Snapshot) : Step

    /** Self-seek the primary into B at this B media position (ms) in the same main task. */
    data class SeekPrimary(val positionMs: Long) : Step

    /** The primary carries B alone; stop the deck. */
    data class Done(val detail: Map<String, Any?>) : Step

    data class Failed(val failure: Failure) : Step
  }

  /** What [handBack] / [cutStep] did (same meaning as [LoggeRythmSmartHandoff.Cut]). */
  sealed interface Cut {
    /** A deck -> primary ramp runs; stop the deck once [endFrame] was mixed (onEnd fires there). */
    data class Scheduled(val endFrame: Long) : Cut

    /** The deck stays audible while the primary gets ready; call [cutStep] again (or [forceCut]). */
    object Waiting : Cut

    /** The primary was made audible at once (no aligned cut possible); stop the deck now. */
    data class Unmuted(val why: String) : Cut
  }

  /** [aligned] = false: a pause could not keep the listener's place ([why] says why). */
  data class AbortResult(val aligned: Boolean, val why: String?)

  /** Both channels' upcoming PCM, copied under the mixer lock; candidate = follower, reference = leader. */
  class Snapshot internal constructor(
    internal val side: Side,
    internal val followerSegment: LoggeRythmMixerCore.Segment,
    internal val leaderSegment: LoggeRythmMixerCore.Segment,
    /** follower.peekPcm(M, W) */
    val candidate: ShortArray,
    val candidateChannels: Int,
    /** leader.peekPcm(0, W + 2M) */
    val reference: ShortArray,
    val referenceChannels: Int,
    /** Follower segment frame of candidate[0]. */
    val candidateStartFrame: Long,
    /** Leader segment frame of reference[0]. */
    val referenceStartFrame: Long,
    val maxLagFrames: Int,
    internal val params: LoggeRythmPcmAligner.CorrelationParams,
  )

  /** Alignment state of one phase (A: follower deck, leader primary; B: follower primary, leader deck). */
  private class SideState(val side: Side) {
    /** Follower frame f carries the same content as leader frame f + k. */
    var k: Long? = null
    var kPrior: Long? = null
    var confirmations = 0
    var mappingCorrections = 0
    var corrections = 0
    /** Signed sum of the follower's alignment: holds +, drops -. */
    var correctionFrames = 0L
    var parked = false
    var lastResult = "none"
    var consistent = 0
    var lastMeasureSegment: LoggeRythmMixerCore.Segment? = null
    var lastMeasureStart = Long.MIN_VALUE
    val code: String get() = side.name.lowercase()
  }

  /** A failure raised inside a step; caught in [step] / [onMeasured]. */
  private class Bail(val failure: Failure) : RuntimeException(failure.code, null, false, false)

  private val rate = timeline.sampleRate
  private val windowFrames: Int
  private val maxLagFrames: Int
  private val params: LoggeRythmPcmAligner.CorrelationParams

  init {
    require(timeline.joinRamp == timeline.frames(config.joinRampMs)) {
      "Timeline join ramp ${timeline.joinRamp} frames was built for another ramp than ${config.joinRampMs} ms"
    }
    require(config.windowMs + 2 * config.maxLagMs < core.config.ringMs) {
      "DJ measurement span ${config.windowMs + 2 * config.maxLagMs} ms does not fit the mixer ring of ${core.config.ringMs} ms"
    }
    val d = config.decimation
    windowFrames = (timeline.frames(config.windowMs) / d * d).toInt()
    maxLagFrames = (timeline.frames(config.maxLagMs) / d * d).toInt()
    require(maxLagFrames >= d && windowFrames >= d) {
      "DJ measurement of ${config.windowMs}/${config.maxLagMs} ms is shorter than one decimation step at $rate Hz"
    }
    params = LoggeRythmPcmAligner.CorrelationParams(
      decimation = d,
      refineFrames = config.refineFrames,
      toleranceFrames = config.toleranceFrames,
      neighbourhoodFrames = timeline.frames(config.neighbourhoodMs).toInt(),
      minPeakPermille = config.minPeakPermille,
      minMarginPermille = config.minMarginPermille,
      silenceRms = config.silenceRms,
    )
  }

  private var phaseValue = Phase.IDLE
  /** The last running phase (ALIGN_A..JOIN_OUT); tells [handBack] and stages where a failure happened. */
  private var activePhase = Phase.IDLE
  private var failure: Failure? = null

  private val ownOps = ArrayList<LoggeRythmMixerCore.Operation>()
  private val markerOps = ArrayList<LoggeRythmMixerCore.Operation>()

  private var aTiming: LoggeRythmDjSourceTiming? = null
  private var bTiming: LoggeRythmDjSourceTiming? = null
  private var expectedPrimaryGain: Float? = null

  private var armedPrimarySegment: LoggeRythmMixerCore.Segment? = null
  /** Clip frame = primary (A) segment frame + deltaA; frozen at arm. */
  private var deltaA = 0L
  private var deckSegment: LoggeRythmMixerCore.Segment? = null
  /** Clip frame = deck segment frame + deltaD; frozen when the deck segment is latched. */
  private var deltaD = 0L
  private var plannedEntry: Long? = null
  private val sideA = SideState(Side.A)
  private val sideB = SideState(Side.B)

  private var previousPrimarySegment: LoggeRythmMixerCore.Segment? = null
  private var awaitedPrimary = false
  private var bSegment: LoggeRythmMixerCore.Segment? = null

  private var measuring = false
  private var measurements = 0
  private var lastLag: Int? = null
  private var lastPeak: Int? = null

  /** The current join (in or out) and its markers. */
  private var joinOp: LoggeRythmMixerCore.Operation? = null
  private var joinIsIn = true
  private var joinFrame = -1L
  private var kAtJoin = 0L
  private var attemptsThisJoin = 0
  private var spliceAttempts = 0
  private var startMarker: Marker? = null
  private var endMarker: Marker? = null
  private var joinInFrame: Long? = null
  private var joinOutFrame: Long? = null
  private var deckUnderrunsAtJoin: Long? = null
  private val joinInHistory = ArrayList<LoggeRythmMixerCore.Operation>()
  private val joinOutHistory = ArrayList<LoggeRythmMixerCore.Operation>()

  private val notices = ArrayList<Failure>()
  private val noticed = HashSet<String>()

  private var cutSide = Side.A
  private var cutOp: LoggeRythmMixerCore.Operation? = null
  private var cutEnd = -1L

  /**
   * The drop a PAUSE [abort] scheduled to keep the listener's place. Deliberately not an own op:
   * it belongs to the resumed primary, so [close] (which the controller calls right after the
   * abort, before the mixer thread ran it) must not cancel it.
   */
  private var pauseDrop: LoggeRythmMixerCore.Operation? = null

  val phase: Phase get() = phaseValue

  /** The join-in splice ran: the deck is audible from its frame on. */
  val committed: Boolean get() = joinInHistory.any { it.status == LoggeRythmMixerCore.OpStatus.DONE }

  /** The controller must offer B's timing ([setBTiming]). */
  val needsBTiming: Boolean get() = phaseValue == Phase.ALIGN_B && bTiming == null

  val sampleRate: Int get() = rate

  /** Every join-in / join-out splice scheduled so far, in order (diagnostics and tests). */
  internal val joinInOps: List<LoggeRythmMixerCore.Operation> get() = joinInHistory
  internal val joinOutOps: List<LoggeRythmMixerCore.Operation> get() = joinOutHistory

  /** The running phase a failure or cut happened in (ALIGN_A..JOIN_OUT; IDLE before [arm]). */
  internal val lastActivePhase: Phase get() = activePhase

  /** The side [handBack] cuts on (A: the primary still plays A; B: after the seek). Valid once it ran. */
  internal val handBackSide: Side get() = cutSide

  /** The drop a PAUSE [abort] scheduled onto the deck's position, if one was needed (tests). */
  internal val pauseDropOp: LoggeRythmMixerCore.Operation? get() = pauseDrop

  // ---- arm ------------------------------------------------------------------------------------

  /** Mutes the deck and lines it up with A. Nothing is scheduled unless the result is [Arm.Armed]. */
  fun arm(aTiming: LoggeRythmDjSourceTiming): Arm {
    check(phaseValue == Phase.IDLE) { "DJ handoff armed twice (phase $phaseValue)" }
    return core.atomically { armLocked(aTiming) }
  }

  private fun armLocked(timing: LoggeRythmDjSourceTiming): Arm {
    if (core.isFailed()) return Arm.Declined(failure("dj-mixer-failed", "the mixer failed internally"))
    val mix = core.mixSampleRate()
      ?: return Arm.NotReady(failure("dj-mixer-no-output", "the mixer has no running output (being rebuilt)"))
    val ps = primary.segment()
    if (ps == null || !ps.isFeeding()) {
      return Arm.NotReady(
        failure("dj-primary-not-feeding", "the primary channel is not feeding the mix (${ps?.describe() ?: "no segment"})"),
      )
    }
    val mp = primary.mapping()
    if (mp == null || mp.segmentId != ps.id) {
      return Arm.NotReady(failure("dj-primary-unmapped", "the primary's sink has not mapped ${ps.label} to media time yet"))
    }
    if (!mp.exact) {
      return Arm.Declined(
        failure("dj-mapping-inexact", "speed or silence skipping made the primary's media mapping non-linear", "side" to "a"),
      )
    }
    val ds = deck.segment()
    val md = deck.mapping()?.takeIf { ds != null && it.segmentId == ds.id }
    if (ps.sampleRate != mix || rate != mix || timing.sampleRate != mix || (ds != null && ds.sampleRate != mix)) {
      return Arm.Declined(
        failure(
          "dj-rate-mismatch",
          "clip $rate Hz, A ${timing.sampleRate} Hz, primary ${ps.sampleRate} Hz, deck ${ds?.sampleRate ?: "-"} Hz, mix $mix Hz",
          "clip_rate" to rate,
          "a_rate" to timing.sampleRate,
          "primary_rate" to ps.sampleRate,
          "deck_rate" to ds?.sampleRate,
          "mix_rate" to mix,
        ),
      )
    }
    if (md != null && !md.exact) {
      return Arm.Declined(failure("dj-mapping-inexact", "the deck's media mapping is not linear", "side" to "deck"))
    }
    val now = core.nextMixerFrame()
    val gain = primary.channel.transitionGainNow()
    if (gain != 1f || primary.channel.envelopesEndFrame() > now || primary.channel.alignmentPending()) {
      return Arm.Declined(
        failure(
          "dj-primary-gain-busy",
          "the primary's transition gain is $gain with ramps until ${primary.channel.envelopesEndFrame()} " +
            "(next frame $now, alignment pending ${primary.channel.alignmentPending()})",
          "primary_gain_permille" to (gain * 1000).roundToInt(),
        ),
      )
    }
    val pc = ps.consumedFrames()
    val dA = LoggeRythmDjTimeline.m0(mp) + timing.skewFrames - timeline.aStart
    val tP = pc + dA
    val latestStart = timeline.latestJoinIn - f(config.minRehearsalMs)
    if (tP > latestStart) {
      return Arm.Declined(
        failure(
          "dj-start-too-late",
          "the primary plays clip frame $tP, later than $latestStart (latest join-in ${timeline.latestJoinIn} - rehearsal)",
          "late_frames" to (tP - latestStart),
        ),
      )
    }
    aTiming = timing
    deltaA = dA
    armedPrimarySegment = ps
    core.clearAlignment(deck.channel)
    core.retargetGain(deck.channel, 0, 0f, LoggeRythmGainCurve.LINEAR)
    if (ds != null && md != null) {
      latchDeck(ds, md)
      val offset = ds.consumedFrames() + sideA.k!! - pc
      val fresh = ds.firstMixedFrame() == null
      when {
        offset > 0 -> {
          ownOps += core.hold(deck.channel, now, offset)
          if (fresh) plannedEntry = now + offset
        }
        offset < 0 -> {
          // beyond the deck's buffer the drop waits (silently, the deck is muted) once it plays
          ownOps += core.drop(ds, now, -offset)
          if (fresh) plannedEntry = now
        }
        else -> if (fresh) plannedEntry = now
      }
      sideA.correctionFrames += offset
    }
    setPhase(Phase.ALIGN_A)
    return Arm.Armed(rate)
  }

  private fun latchDeck(ds: LoggeRythmMixerCore.Segment, md: LoggeRythmSegmentMediaMap.Mapping) {
    if (ds.sampleRate != rate) {
      bail("dj-rate-mismatch", "the deck runs at ${ds.sampleRate} Hz, the clip at $rate Hz", "deck_rate" to ds.sampleRate, "clip_rate" to rate)
    }
    if (!md.exact) bail("dj-mapping-inexact", "the deck's media mapping is not linear", "side" to "deck")
    deckSegment = ds
    deltaD = LoggeRythmDjTimeline.m0(md)
    sideA.k = deltaD - deltaA
    sideA.kPrior = sideA.k
  }

  // ---- steps ----------------------------------------------------------------------------------

  fun step(): Step {
    when (phaseValue) {
      Phase.IDLE -> throw IllegalStateException("DJ handoff step before arm")
      Phase.DONE -> return Step.Done(summary())
      Phase.FAILED -> return Step.Failed(failure!!)
      Phase.CUTTING, Phase.ABORTED -> throw IllegalStateException("DJ handoff step in phase $phaseValue")
      else -> Unit
    }
    return try {
      core.atomically {
        when (phaseValue) {
          Phase.ALIGN_A -> alignAStep()
          Phase.JOIN_IN -> joinInStep()
          Phase.CLIP -> clipStep()
          Phase.SEEKING -> seekingStep()
          Phase.ALIGN_B -> alignBStep()
          Phase.JOIN_OUT -> joinOutStep()
          else -> throw IllegalStateException("DJ handoff step in phase $phaseValue")
        }
      }
    } catch (bail: Bail) {
      Step.Failed(bail.failure)
    }
  }

  private fun alignAStep(): Step {
    val ps = primary.segment()
    val armed = armedPrimarySegment!!
    if (ps !== armed) {
      bail("dj-primary-segment-changed", "the primary's output changed from ${armed.label} to ${ps?.label ?: "none"} before the join-in")
    }
    val mp = primary.mapping()
    if (mp != null && mp.segmentId == ps.id && !mp.exact) {
      bail("dj-mapping-inexact", "speed or silence skipping made the primary's media mapping non-linear", "side" to "a")
    }
    val tP = ps.consumedFrames() + deltaA
    if (joinOp == null && tP + f(config.leadMs) > timeline.latestJoinIn) {
      bail("dj-join-in-too-late", "the primary plays clip frame $tP, too late for a join-in by ${timeline.latestJoinIn}", "late_frames" to (tP + f(config.leadMs) - timeline.latestJoinIn))
    }
    val ds = deckSegment?.let { checkDeck() } ?: run {
      val candidate = deck.segment() ?: return Step.Wait
      val md = deck.mapping()
      if (md == null || md.segmentId != candidate.id) return Step.Wait
      latchDeck(candidate, md)
      candidate
    }
    return alignAndJoin(sideA, follower = deck, leader = primary, fs = ds, ls = ps)
  }

  private fun joinInStep(): Step {
    checkDeck()
    if (endMarker == null) return Step.Wait
    val start = checkNotNull(startMarker) { "Join-in end marker arrived without its start marker" }
    deckUnderrunsAtJoin = start.deckUnderruns
    setPhase(Phase.CLIP)
    return clipStep()
  }

  private fun clipStep(): Step {
    val ds = checkDeck()
    val cD = ds.consumedFrames() + deltaD
    if (cD < timeline.primarySeek) return Step.Wait
    previousPrimarySegment = primary.segment()
    val target = cD + f(config.seekLeadMs) + timeline.bOffset - timeline.bSkewEstimate
    check(target >= 0) { "B seek target $target is before B's start (clip frame $cD, b_offset ${timeline.bOffset})" }
    setPhase(Phase.SEEKING)
    return Step.SeekPrimary(Math.floorDiv(target * 1000, rate.toLong()))
  }

  /**
   * The controller refused the [Step.SeekPrimary] it got (B moved in the queue): no seek was
   * issued, so the primary still plays A and the run is still in CLIP. A failure that follows
   * ([failExternally]) is staged `clip` and [handBack] cuts on side A.
   */
  fun seekNotIssued() {
    check(phaseValue == Phase.SEEKING && !awaitedPrimary) { "seekNotIssued in phase $phaseValue (awaited primary $awaitedPrimary)" }
    previousPrimarySegment = null
    setPhase(Phase.CLIP)
  }

  private fun seekingStep(): Step {
    val ds = checkDeck()
    val cD = ds.consumedFrames() + deltaD
    if (cD >= bConfirmDeadline()) throw Bail(timeoutFailure())
    val ps = primary.segment()
    if (ps == null || ps === previousPrimarySegment) return Step.Wait // the seek's new output is not there yet
    awaitedPrimary = true
    bSegment = ps
    resetJoin()
    setPhase(Phase.ALIGN_B)
    return alignBStep()
  }

  private fun alignBStep(): Step {
    val ds = checkDeck()
    val cD = ds.consumedFrames() + deltaD
    if (joinOp == null && cD + f(config.leadMs) > timeline.latestJoinOut) {
      bail("dj-join-out-too-late", "the deck plays clip frame $cD, too late for a join-out by ${timeline.latestJoinOut}", "late_frames" to (cD + f(config.leadMs) - timeline.latestJoinOut))
    }
    val ps = primary.segment()
    val latched = bSegment!!
    if (ps !== latched) {
      bail("dj-primary-segment-changed", "the primary's output changed from ${latched.label} to ${ps?.label ?: "none"} after the seek into B")
    }
    val mp = primary.mapping()
    if (sideB.k == null) {
      val timing = bTiming
      if (cD >= bConfirmDeadline()) throw Bail(timeoutFailure())
      if (mp == null || mp.segmentId != ps.id) return Step.Wait
      if (!mp.exact) bail("dj-mapping-inexact", "speed or silence skipping made the primary's B mapping non-linear", "side" to "b")
      if (ps.sampleRate != rate) {
        bail("dj-rate-mismatch", "the primary plays B at ${ps.sampleRate} Hz, the clip runs at $rate Hz", "primary_rate" to ps.sampleRate, "clip_rate" to rate)
      }
      if (timing == null) return Step.Wait
      if (timing.sampleRate != rate) {
        bail("dj-rate-mismatch", "B is ${timing.sampleRate} Hz, the clip $rate Hz", "b_rate" to timing.sampleRate, "clip_rate" to rate)
      }
      if (timing.mime != timeline.bMime) {
        bail(
          "dj-source-codec-mismatch",
          "the primary plays B as ${timing.mime}, the clip was rendered from ${timeline.bMime}",
          "side" to "b",
          "expected_mime" to timeline.bMime,
          "playing_mime" to timing.mime,
        )
      }
      val deltaB = LoggeRythmDjTimeline.m0(mp) + timing.skewFrames - timeline.bOffset
      sideB.k = deltaB - deltaD
      sideB.kPrior = sideB.k
    } else if (mp != null && mp.segmentId == ps.id && !mp.exact) {
      bail("dj-mapping-inexact", "speed or silence skipping made the primary's B mapping non-linear", "side" to "b")
    }
    return alignAndJoin(sideB, follower = primary, leader = deck, fs = ps, ls = ds)
  }

  private fun joinOutStep(): Step {
    if (endMarker == null) return Step.Wait
    val end = endMarker!!
    deckUnderrunsAtJoin?.let { atJoin ->
      val events = end.deckUnderruns - atJoin
      if (events > 0) {
        notice("dj-deck-underrun", "the deck underran $events time(s) while it was audible", "events" to events)
      }
    }
    setPhase(Phase.DONE)
    return Step.Done(summary())
  }

  /**
   * The shared ALIGN loop of both phases, under the lock: join status, parking, correction,
   * measurement, join scheduling. [fs] follows [ls]: follower frame f carries leader frame f + K.
   */
  private fun alignAndJoin(
    s: SideState,
    follower: LoggeRythmMixerLane,
    leader: LoggeRythmMixerLane,
    fs: LoggeRythmMixerCore.Segment,
    ls: LoggeRythmMixerCore.Segment,
  ): Step {
    val now = core.nextMixerFrame()
    val k = s.k!!
    joinOp?.let { op -> return joinStatus(op, s, fs, ls, k) }

    // parking: the leader does not feed (underrun, rebuffer); keep the muted follower in place
    if (!ls.isFeeding()) {
      if (fs.isFeeding() && !follower.channel.alignmentPending()) {
        ownOps += core.hold(follower.channel, now, f(config.parkMs))
        s.parked = true
      }
      return Step.Wait
    }
    if (s.parked) {
      core.clearAlignment(follower.channel)
      s.parked = false
    }

    // correction: offset > 0 = the follower's content is ahead
    if (!fs.isFeeding() || follower.channel.alignmentPending() || leader.channel.alignmentPending()) return Step.Wait
    val offset = fs.consumedFrames() + k - ls.consumedFrames()
    if (offset != 0L) {
      if (s.corrections >= config.maxCorrections) {
        bail(
          "dj-align-${s.code}-not-converged",
          "the ${follower.channel.name} is still $offset frames off after ${s.corrections} corrections",
          "offset_frames" to offset,
        )
      }
      s.corrections++
      ownOps += if (offset > 0) core.hold(follower.channel, now, offset) else core.drop(fs, now, -offset)
      s.correctionFrames += offset
      return Step.Wait
    }

    // measurement
    val cD = deckClipFrame()
    val span = (windowFrames + 2L * maxLagFrames)
    var unconfirmedJoin = false
    if (s.confirmations < config.confirmations) {
      if (s.side == Side.A) {
        if (cD + span > timeline.aOnlyEnd) {
          bail(
            "dj-align-a-unconfirmed",
            "no confirmed alignment with A before the clip leaves pure A (last result ${s.lastResult})",
            "last_result" to s.lastResult,
            "confirmations" to s.confirmations,
          )
        }
        return measureOrWait(s, fs, ls)
      }
      if (cD < bConfirmDeadline()) {
        if (cD >= timeline.mixEnd && cD + span <= timeline.duration) return measureOrWait(s, fs, ls)
        return Step.Wait
      }
      unconfirmedJoin = true
    }

    // join
    val (target, latest) = if (s.side == Side.A) timeline.joinIn to timeline.latestJoinIn else timeline.joinOut to timeline.latestJoinOut
    val tooLate = if (s.side == Side.A) "dj-join-in-too-late" else "dj-join-out-too-late"
    val tJ = max(target, cD + f(config.leadMs))
    if (tJ > latest) bail(tooLate, "the join would start at clip frame $tJ, after $latest", "late_frames" to (tJ - latest))
    val planned = now + (tJ - cD)
    if (planned - now > f(config.scheduleWindowMs)) return Step.Wait
    val at = maxOf(planned, primary.channel.envelopesEndFrame(), deck.channel.envelopesEndFrame())
    if (at > planned && cD + (at - now) > latest) {
      bail(tooLate, "a running gain ramp moves the join to clip frame ${cD + (at - now)}, after $latest", "late_frames" to (cD + (at - now) - latest))
    }
    if (unconfirmedJoin) {
      // phase B has no safe exit (the deck runs out): the mapping prior is the best truth
      notice(
        "dj-align-b-unconfirmed",
        "joining B on the unconfirmed content offset $k (last result ${s.lastResult})",
        "last_result" to s.lastResult,
        "confirmations" to s.confirmations,
        "consistent_measurements" to s.consistent,
      )
    }
    if (s.side == Side.B) checkGain()
    // the sound moves from the leader to the follower: A primary -> deck, B deck -> primary
    val from = ls
    val to = fs
    val guard = LoggeRythmMixerCore.SpliceGuard(from, core.segmentFrameAt(from, at), to, core.segmentFrameAt(to, at))
    val op = core.splice(
      from = from.channel,
      to = to.channel,
      atMixerFrame = at,
      rampFrames = timeline.joinRamp,
      curve = LoggeRythmGainCurve.LINEAR, // both carry the same coherent audio: equal-gain, not equal-power
      identicalFrames = 0,
      report = false,
      guard = guard,
    )
    ownOps += op
    joinOp = op
    joinIsIn = s.side == Side.A
    joinFrame = at
    kAtJoin = k
    attemptsThisJoin++
    spliceAttempts++
    startMarker = null
    endMarker = null
    if (joinIsIn) {
      joinInHistory += op
      joinInFrame = at
    } else {
      joinOutHistory += op
      joinOutFrame = at
    }
    val inKinds = MarkerKind.JOIN_IN_START to MarkerKind.JOIN_IN_END
    val outKinds = MarkerKind.JOIN_OUT_START to MarkerKind.JOIN_OUT_END
    val (startKind, endKind) = if (joinIsIn) inKinds else outKinds
    // frame `at` is mixed before the callback at `at` + 1 fires and is played much later, so the
    // chunk log still holds it (chunks are pruned only once played)
    scheduleMarker(startKind, callbackFrame = at + 1, sourceFrame = at)
    scheduleMarker(endKind, callbackFrame = at + timeline.joinRamp, sourceFrame = at + timeline.joinRamp - 1)
    return Step.Wait
  }

  /** A join is scheduled: watch it until it ran, failed or must be withdrawn. */
  private fun joinStatus(
    op: LoggeRythmMixerCore.Operation,
    s: SideState,
    fs: LoggeRythmMixerCore.Segment,
    ls: LoggeRythmMixerCore.Segment,
    k: Long,
  ): Step = when (op.status) {
    LoggeRythmMixerCore.OpStatus.PENDING -> {
      // the guard is the hard protection; this only avoids an attempt that is bound to fail
      if (!fs.isFeeding() || !ls.isFeeding() || fs.consumedFrames() + k - ls.consumedFrames() != 0L) {
        core.cancel(op)
        clearJoin()
      }
      Step.Wait
    }
    LoggeRythmMixerCore.OpStatus.FAILED -> {
      val retryable = op.failure == "mixer-splice-position-mismatch" || op.failure == "mixer-splice-target-not-ready"
      if (retryable && attemptsThisJoin < config.maxSpliceAttempts) {
        clearJoin() // realign, then reschedule
        Step.Wait
      } else {
        val code = if (s.side == Side.A) "dj-join-in-failed" else "dj-join-out-failed"
        bail(
          code,
          "join at mixer frame $joinFrame failed after $attemptsThisJoin attempt(s): ${op.failure} ${op.message ?: ""}".trim(),
          "mixer_failure" to (op.failure ?: "failed"),
          "splice_frame" to joinFrame,
        )
      }
    }
    LoggeRythmMixerCore.OpStatus.CANCELLED -> {
      clearJoin()
      Step.Wait
    }
    LoggeRythmMixerCore.OpStatus.DONE -> {
      if (s.side == Side.A) {
        setPhase(Phase.JOIN_IN)
        joinInStep()
      } else {
        setPhase(Phase.JOIN_OUT)
        joinOutStep()
      }
    }
  }

  private fun measureOrWait(s: SideState, fs: LoggeRythmMixerCore.Segment, ls: LoggeRythmMixerCore.Segment): Step {
    if (measuring) return Step.Wait
    val fc = fs.consumedFrames()
    if (fc < f(config.warmupMs)) return Step.Wait
    if (fs.bufferedFrames() < maxLagFrames + windowFrames || ls.bufferedFrames() < windowFrames + 2 * maxLagFrames) return Step.Wait
    val candidateStart = fc + maxLagFrames
    if (s.lastMeasureSegment === fs && candidateStart < s.lastMeasureStart + f(config.confirmSpacingMs)) return Step.Wait
    s.lastMeasureSegment = fs
    s.lastMeasureStart = candidateStart
    measuring = true
    return Step.Measure(
      Snapshot(
        side = s.side,
        followerSegment = fs,
        leaderSegment = ls,
        candidate = fs.peekPcm(maxLagFrames, windowFrames),
        candidateChannels = fs.channelCount,
        reference = ls.peekPcm(0, windowFrames + 2 * maxLagFrames),
        referenceChannels = ls.channelCount,
        candidateStartFrame = candidateStart,
        referenceStartFrame = ls.consumedFrames(),
        maxLagFrames = maxLagFrames,
        params = params,
      ),
    )
  }

  /** Feeds a [measure] result back; a stale snapshot (a segment changed meanwhile) gives [Step.Wait]. */
  fun onMeasured(snapshot: Snapshot, result: LoggeRythmPcmAligner.Correlation): Step {
    measuring = false
    if (phaseValue == Phase.FAILED) return Step.Failed(failure!!)
    val s = when {
      phaseValue == Phase.ALIGN_A && snapshot.side == Side.A -> sideA
      phaseValue == Phase.ALIGN_B && snapshot.side == Side.B -> sideB
      else -> return Step.Wait
    }
    val (follower, leader) = if (s.side == Side.A) deck to primary else primary to deck
    if (follower.segment() !== snapshot.followerSegment || leader.segment() !== snapshot.leaderSegment) return Step.Wait
    measurements++
    return try {
      applyMeasurement(s, snapshot, result)
    } catch (bail: Bail) {
      Step.Failed(bail.failure)
    }
  }

  private fun applyMeasurement(s: SideState, snapshot: Snapshot, result: LoggeRythmPcmAligner.Correlation): Step {
    when (result) {
      is LoggeRythmPcmAligner.Correlation.Match -> {
        lastLag = result.lagFrames
        lastPeak = result.peakPermille
        s.lastResult = "match"
        if (abs(result.lagFrames) <= config.toleranceFrames) {
          s.confirmations++
          if (s.confirmations == config.confirmations) onConfirmed(s, result.peakPermille)
        } else {
          // candidate[i] = follower frame cs + i carries reference[i + M + L] = leader frame rs + M + L + i
          s.k = snapshot.referenceStartFrame + snapshot.maxLagFrames + result.lagFrames - snapshot.candidateStartFrame
          s.confirmations = 0
          s.mappingCorrections++
          if (s.mappingCorrections > config.maxMappingCorrections) {
            bail(
              "dj-align-${s.code}-disagrees",
              "measurements keep moving the content offset (lag ${result.lagFrames} after ${s.mappingCorrections} corrections)",
              "lag_frames" to result.lagFrames,
            )
          }
        }
      }
      is LoggeRythmPcmAligner.Correlation.Ambiguous -> {
        lastLag = result.lagFrames
        lastPeak = result.peakPermille
        s.lastResult = "ambiguous"
        if (s.side == Side.B && result.zeroAmongBest) s.consistent++
      }
      is LoggeRythmPcmAligner.Correlation.NoMatch -> {
        lastPeak = result.peakPermille
        s.lastResult = "no-match"
      }
      is LoggeRythmPcmAligner.Correlation.Quiet -> s.lastResult = "quiet"
      is LoggeRythmPcmAligner.Correlation.TooShort -> bail(
        "dj-align-too-short",
        "snapshot of ${result.candidateFrames}/${result.referenceFrames} frames is too short to correlate",
        "error" to "too-short-${result.candidateFrames}-${result.referenceFrames}",
      )
    }
    return Step.Wait
  }

  private fun onConfirmed(s: SideState, peak: Int) {
    val k = s.k!!
    val prior = s.kPrior!!
    val residual = k - prior
    if (abs(residual) <= 1) return
    val timing = if (s.side == Side.A) aTiming!! else bTiming!!
    notice(
      "dj-${s.code}-prior-off",
      "${s.side} content offset measured $residual frames off the decoder prior",
      "residual_frames" to residual,
      "mime" to timing.mime,
      "trimmed" to timing.trimmed,
      "encoder_delay" to timing.encoderDelay,
      "peak_permille" to peak,
    )
  }

  // ---- markers --------------------------------------------------------------------------------

  private fun scheduleMarker(kind: MarkerKind, callbackFrame: Long, sourceFrame: Long) {
    markerOps += core.scheduleCallback(callbackFrame) { _ ->
      markerSink(
        Marker(
          kind = kind,
          frame = sourceFrame,
          sources = core.sourcesAt(sourceFrame),
          deckUnderruns = deck.channel.underrunEventCount(),
          primaryUnderruns = primary.channel.underrunEventCount(),
        ),
      )
    }
  }

  /** A join marker from [markerSink], back on main. Stale markers (failed or withdrawn joins) are ignored. */
  fun onMarker(marker: Marker) {
    if (phaseValue !in RUNNING) return
    val op = joinOp ?: return
    val isIn = marker.kind == MarkerKind.JOIN_IN_START || marker.kind == MarkerKind.JOIN_IN_END
    val isStart = marker.kind == MarkerKind.JOIN_IN_START || marker.kind == MarkerKind.JOIN_OUT_START
    val expected = if (isStart) joinFrame else joinFrame + timeline.joinRamp - 1
    if (isIn != joinIsIn || marker.frame != expected || op.status != LoggeRythmMixerCore.OpStatus.DONE) return
    val pSeg = if (isIn) armedPrimarySegment else bSegment
    val dSeg = deckSegment
    val p = marker.sources.firstOrNull { it.channel == primary.channel.name && it.segmentId == pSeg?.id }
    val d = marker.sources.firstOrNull { it.channel == deck.channel.name && it.segmentId == dSeg?.id }
    // join-in: primary frame = deck frame + K_A; join-out: deck frame = primary frame + K_B.
    // offset > 0: the follower (deck at join-in, primary at join-out) lags, i.e. it underran
    val offset = when {
      p == null || d == null -> null
      isIn -> p.segmentFrame - (d.segmentFrame + kAtJoin)
      else -> d.segmentFrame - (p.segmentFrame + kAtJoin)
    }
    if (offset != 0L) {
      val missing = when {
        p == null && d == null -> "both"
        p == null -> "primary"
        d == null -> "deck"
        else -> "none"
      }
      notice(
        if (isIn) "dj-join-in-glitched" else "dj-join-out-glitched",
        "the join ramp at mixer frame ${marker.frame} did not mix the same content (offset $offset, missing $missing)",
        "offset_frames" to offset,
        "missing" to missing,
        "check_frame" to marker.frame,
      )
    }
    if (isStart) startMarker = marker else endMarker = marker
  }

  // ---- B timing and gains ---------------------------------------------------------------------

  /** B's format and decoder as the primary plays it after the seek; the first value is kept. */
  fun setBTiming(timing: LoggeRythmDjSourceTiming) {
    if (bTiming == null) bTiming = timing
  }

  /** The primary's base gain the join-out expects (B's loudness x duck factor). */
  fun setExpectedPrimaryGain(gain: Float) {
    require(!gain.isNaN() && gain >= 0f) { "Invalid expected primary gain $gain" }
    expectedPrimaryGain = gain
  }

  private fun checkGain() {
    val expected = checkNotNull(expectedPrimaryGain) { "The join-out needs setExpectedPrimaryGain() first" }
    val actual = primary.channel.baseGainTarget()
    // the expectation comes from a per-mille gain (truncated): allow that 0.001 step on top of 1 %,
    // or every quiet track (scale <= 0.1) would record a drift that is only rounding
    if (abs(actual - expected) > 0.01f * expected + 0.001f) {
      notice(
        "dj-gain-drift",
        "the primary's base gain is $actual, the join-out expects $expected",
        "primary_gain_permille" to (actual * 1000).roundToInt(),
        "expected_gain_permille" to (expected * 1000).roundToInt(),
        "deck_gain_permille" to (deck.channel.baseGainTarget() * 1000).roundToInt(),
      )
    }
  }

  fun takeNotices(): List<Failure> = ArrayList(notices).also { notices.clear() }

  // ---- failures -------------------------------------------------------------------------------

  /** The failure the controller reports when one of its wall deadlines passed. */
  fun timeoutFailure(): Failure {
    // a dead mixer stops every step and marker: that, not the phase, is why the deadline passed
    mixerFailure()?.let { return it }
    val (code, message) = when {
      phaseValue == Phase.SEEKING && !awaitedPrimary -> "dj-primary-no-frames" to "the primary delivered no audio after its seek into B"
      phaseValue == Phase.ALIGN_B && bTiming == null -> "dj-b-format-unknown" to "B's format and decoder were never reported after the seek"
      phaseValue == Phase.ALIGN_B -> "dj-align-b-timeout" to "the primary was not aligned to B in time"
      phaseValue == Phase.ALIGN_A -> "dj-align-a-timeout" to "the deck was not aligned to A in time"
      else -> "dj-run-timeout" to "the DJ run did not finish in time (phase $phaseValue)"
    }
    return failExternally(code, message)
  }

  /**
   * `dj-mixer-failed` (recorded as this run's failure) once the mixer failed internally, else null.
   * A dead mixer never fires the run's steps, markers or cut callbacks, so the controller asks
   * before it attributes a deck error, a stopped primary or a deadline to anything else.
   */
  fun mixerFailure(vararg extra: Pair<String, Any?>): Failure? =
    if (core.isFailed()) failExternally("dj-mixer-failed", "the mixer failed internally", *extra) else null

  /**
   * What an abort for [reason] records: `dj-mixer-failed` when a dead mixer is the real cause,
   * `dj-aborted-<reason>` when nobody asked for it ([isFailure]), and nothing when the run already
   * recorded its failure ([alreadyRecorded]: it is handing back, and the abort only ends that) or
   * for user actions. Call it before [abort].
   */
  fun abortFailure(reason: String, isFailure: Boolean, alreadyRecorded: Boolean): Failure? = when {
    alreadyRecorded -> null
    core.isFailed() -> failure("dj-mixer-failed", "the mixer failed internally (the run ended: $reason)", "abort_reason" to reason)
    isFailure -> failure("dj-aborted-$reason", "the DJ run ended because of $reason")
    else -> null
  }

  /** Records a failure that happened outside the handoff (deck error, session change, ...). */
  fun failExternally(code: String, message: String, vararg extra: Pair<String, Any?>): Failure =
    failure(code, message, *extra).also {
      failure = it
      phaseValue = Phase.FAILED
    }

  private fun bail(code: String, message: String, vararg extra: Pair<String, Any?>): Nothing =
    throw Bail(failExternally(code, message, *extra))

  // ---- endings --------------------------------------------------------------------------------

  /**
   * User action or state change: ends the run, declicked. Before the join-in committed the muted
   * deck simply goes away. After it, [AbortKind.JUMP] unmutes the primary over 10 ms; a
   * [AbortKind.PAUSE] keeps the listener's place where it can (drops the paused primary onto the
   * deck's content) and says why not otherwise ([AbortResult.aligned] = false).
   */
  fun abort(kind: AbortKind): AbortResult {
    if (phaseValue == Phase.ABORTED) return AbortResult(true, null)
    val onA = activePhase == Phase.ALIGN_A || activePhase == Phase.JOIN_IN || activePhase == Phase.CLIP
    val result = core.atomically {
      // under the lock: the mixer thread cannot execute the join-in between this read and the
      // cancel below, so an audible deck is never treated as an uncommitted one (hard mute = click)
      val wasCommitted = committed
      cancelOwn()
      core.clearAlignment(primary.channel)
      core.clearAlignment(deck.channel)
      when {
        !wasCommitted -> {
          core.retargetGain(deck.channel, 0, 0f, LoggeRythmGainCurve.LINEAR)
          core.retargetGain(primary.channel, f(config.declickMs), 1f, LoggeRythmGainCurve.LINEAR)
          AbortResult(true, null)
        }
        kind == AbortKind.JUMP -> {
          unmutePrimary()
          AbortResult(true, null)
        }
        core.isFailed() -> {
          unmutePrimary()
          AbortResult(false, "mixer-failed")
        }
        onA -> pauseOnA()
        else -> pauseOnB()
      }
    }
    phaseValue = Phase.ABORTED
    return result
  }

  /** Under the lock, committed, primary still on A, paused. */
  private fun pauseOnA(): AbortResult {
    val ps = primary.segment()
    val ds = deckSegment
    if (ps == null || ps !== armedPrimarySegment || ds == null || deck.segment() !== ds) {
      unmutePrimary()
      return AbortResult(false, "segment-changed")
    }
    val deckClip = ds.consumedFrames() + deltaD
    if (deckClip >= timeline.aOnlyEnd) {
      // the queued mix already holds stretched A / B from the deck: throw it away, resume on A
      core.discardQueuedAudio()
      core.retargetGain(primary.channel, 0, 1f, LoggeRythmGainCurve.LINEAR)
      core.retargetGain(deck.channel, 0, 0f, LoggeRythmGainCurve.LINEAR)
      return AbortResult(false, "clip-stretched")
    }
    // the measured relation (deck d ≡ primary d + K_A), not the arm priors: the join aligned on it
    val diff = ds.consumedFrames() + sideA.k!! - ps.consumedFrames()
    if (diff < 0) {
      // the primary is ahead (the deck underran); a paused segment is never held
      unmutePrimary()
      return AbortResult(false, "primary-ahead")
    }
    if (diff > 0) pauseDrop = core.drop(ps, core.nextMixerFrame(), diff)
    core.retargetGain(primary.channel, 0, 1f, LoggeRythmGainCurve.LINEAR)
    core.retargetGain(deck.channel, 0, 0f, LoggeRythmGainCurve.LINEAR)
    return AbortResult(true, null)
  }

  /** Under the lock, primary on B (after the seek), paused: drop it onto the deck's position. */
  private fun pauseOnB(): AbortResult {
    val ps = primary.segment()
    val ds = deckSegment
    val why = when {
      ps == null || ps === previousPrimarySegment -> "no-primary-segment"
      ds == null || deck.segment() !== ds -> "segment-changed"
      else -> null
    }
    val kPD = if (why == null) primaryDeckOffset(ps!!) else null
    val offset = kPD?.let { ps!!.consumedFrames() + it - ds!!.consumedFrames() }
    val reason = why ?: when {
      kPD == null -> "no-b-timing"
      offset!! > 0 -> "primary-ahead"
      else -> null
    }
    if (reason != null) {
      unmutePrimary()
      return AbortResult(false, reason)
    }
    if (offset!! < 0) pauseDrop = core.drop(ps!!, core.nextMixerFrame(), -offset)
    core.retargetGain(primary.channel, 0, 1f, LoggeRythmGainCurve.LINEAR)
    core.retargetGain(deck.channel, 0, 0f, LoggeRythmGainCurve.LINEAR)
    return AbortResult(true, null)
  }

  /**
   * After a failure with the deck audible: moves the sound back to the primary. While the primary
   * still plays A and the cut ends inside pure A, or once it carries B, the primary is dropped or
   * held onto the deck's content and a plain 10 ms deck -> primary ramp runs ([Cut.Scheduled]).
   * While the primary is not ready yet the deck stays audible ([Cut.Waiting]; poll [cutStep], end
   * with [forceCut]). Otherwise the primary is unmuted at once.
   */
  fun handBack(onEnd: (Long) -> Unit): Cut = core.atomically {
    cutSide = if (
      (activePhase == Phase.ALIGN_A || activePhase == Phase.JOIN_IN || activePhase == Phase.CLIP) &&
      primary.segment() === armedPrimarySegment
    ) {
      Side.A
    } else {
      Side.B
    }
    phaseValue = Phase.CUTTING
    cancelOwn()
    core.clearAlignment(primary.channel)
    cutStepLocked(onEnd)
  }

  /** Polls a [Cut.Waiting] cut. */
  fun cutStep(onEnd: (Long) -> Unit): Cut = core.atomically {
    check(phaseValue == Phase.CUTTING) { "cutStep in phase $phaseValue" }
    if (cutOp != null) return@atomically Cut.Scheduled(cutEnd)
    cutStepLocked(onEnd)
  }

  /** The cut waited too long: unmute the primary where it is. */
  fun forceCut(why: String): Cut = core.atomically {
    phaseValue = Phase.CUTTING
    cancelOwn()
    core.clearAlignment(primary.channel)
    unmutePrimary()
    Cut.Unmuted(why)
  }

  /** After [Cut.Scheduled]'s frame: unmutes the primary directly if that ramp could not run; returns its failure. */
  fun finishCut(): String? {
    val op = cutOp ?: return null
    if (op.status == LoggeRythmMixerCore.OpStatus.DONE) return null
    core.atomically { unmutePrimary() }
    return op.failure ?: op.status.name.lowercase()
  }

  private fun cutStepLocked(onEnd: (Long) -> Unit): Cut {
    if (core.isFailed()) {
      unmutePrimary()
      return Cut.Unmuted("mixer-failed")
    }
    val ds = deck.segment()
    val deckAudible = ds != null && ds.isPlaying() && !(ds.stopped && ds.bufferedFrames() == 0)
    if (!deckAudible) {
      unmutePrimary()
      return Cut.Unmuted("deck-not-playing")
    }
    return try {
      tryAlignedCut(ds!!, onEnd)
    } catch (failed: LoggeRythmMixerFailedException) {
      unmutePrimary()
      Cut.Unmuted("mixer-failed")
    }
  }

  /** Under the lock. Schedules the aligned cut, waits, or unmutes when no aligned cut is possible. */
  private fun tryAlignedCut(ds: LoggeRythmMixerCore.Segment, onEnd: (Long) -> Unit): Cut {
    val ps = primary.segment() ?: return Cut.Waiting
    if (cutSide == Side.A && ps !== armedPrimarySegment) {
      unmutePrimary()
      return Cut.Unmuted("primary-segment-changed")
    }
    if (cutSide == Side.B && ps === previousPrimarySegment) return Cut.Waiting // the seek's output is not there yet
    if (ds !== deckSegment) {
      unmutePrimary()
      return Cut.Unmuted("deck-segment-changed")
    }
    if (primary.channel.alignmentPending() || !ps.isFeeding() || !ds.isFeeding() || ps.sampleRate != ds.sampleRate) return Cut.Waiting
    val kPD = primaryDeckOffset(ps) ?: return Cut.Waiting
    val now = core.nextMixerFrame()
    val ramp = f(config.cutRampMs)
    val at = maxOf(now, primary.channel.envelopesEndFrame(), deck.channel.envelopesEndFrame())
    // > 0: the primary is ahead of the deck in the content
    val offset = ps.consumedFrames() + kPD - ds.consumedFrames()
    if (offset < 0 && ps.bufferedFrames() < -offset + ramp + (at - now)) {
      // the primary is muted: drop it forward now and cut once it has caught up
      ownOps += core.drop(ps, now, -offset)
      return Cut.Waiting
    }
    if (offset == 0L && ps.bufferedFrames() < ramp + (at - now)) return Cut.Waiting
    val spliceAt = at + max(0L, offset)
    if (cutSide == Side.A) {
      val endClip = ds.consumedFrames() + deltaD + (spliceAt + ramp - now)
      if (endClip > timeline.aOnlyEnd) {
        unmutePrimary()
        return Cut.Unmuted("clip-stretched")
      }
    }
    if (offset < 0) ownOps += core.drop(ps, at, -offset)
    if (offset > 0) ownOps += core.hold(primary.channel, at, offset)
    val op = core.splice(deck.channel, primary.channel, spliceAt, ramp, LoggeRythmGainCurve.LINEAR, report = false)
    ownOps += op
    cutOp = op
    ownOps += core.scheduleCallback(spliceAt + ramp, onEnd)
    cutEnd = spliceAt + ramp
    return Cut.Scheduled(cutEnd)
  }

  /** Primary frame p carries deck frame p + result; null when it is not known (yet). */
  private fun primaryDeckOffset(ps: LoggeRythmMixerCore.Segment): Long? {
    if (cutSideOrPhaseIsA(ps)) return sideA.k?.let { -it }
    if (ps === bSegment && sideB.k != null) return sideB.k
    // a primary segment the B loop never latched: the mapping prior
    val mp = primary.mapping() ?: return null
    val timing = bTiming ?: return null
    if (mp.segmentId != ps.id || !mp.exact) return null
    return LoggeRythmDjTimeline.m0(mp) + timing.skewFrames - timeline.bOffset - deltaD
  }

  private fun cutSideOrPhaseIsA(ps: LoggeRythmMixerCore.Segment): Boolean = ps === armedPrimarySegment &&
    (activePhase == Phase.ALIGN_A || activePhase == Phase.JOIN_IN || activePhase == Phase.CLIP)

  /**
   * Cancels the handoff's pending operations and marker callbacks; allowed after a mixer failure.
   * A PAUSE abort's place-keeping drop is not the handoff's any more and stays.
   */
  fun close() {
    core.atomically { cancelOwn() }
  }

  private fun cancelOwn() {
    ownOps.forEach(core::cancel)
    ownOps.clear()
    markerOps.forEach(core::cancel)
    markerOps.clear()
  }

  private fun unmutePrimary() {
    val declick = f(config.declickMs)
    core.clearAlignment(deck.channel)
    core.retargetGain(primary.channel, declick, 1f, LoggeRythmGainCurve.LINEAR)
    core.retargetGain(deck.channel, declick, 0f, LoggeRythmGainCurve.LINEAR)
  }

  // ---- helpers --------------------------------------------------------------------------------

  /** The latched deck segment, still the deck's output and not drained; fails otherwise. */
  private fun checkDeck(): LoggeRythmMixerCore.Segment {
    val latched = deckSegment!!
    val ds = deck.segment()
    if (ds !== latched) {
      bail("dj-deck-segment-changed", "the deck's output changed from ${latched.label} to ${ds?.label ?: "none"}")
    }
    if (latched.stopped && latched.bufferedFrames() == 0) {
      bail("dj-deck-ended", "the deck ran out of the clip at its frame ${latched.consumedFrames()}")
    }
    return latched
  }

  /** Clip frame of the deck's next mixed frame. */
  private fun deckClipFrame(): Long = deckSegment!!.consumedFrames() + deltaD

  private fun bConfirmDeadline(): Long = timeline.latestJoinOut - f(config.scheduleWindowMs) - f(100)

  private fun clearJoin() {
    markerOps.forEach(core::cancel)
    markerOps.clear()
    joinOp = null
    startMarker = null
    endMarker = null
  }

  private fun resetJoin() {
    clearJoin()
    attemptsThisJoin = 0
  }

  private fun setPhase(next: Phase) {
    phaseValue = next
    activePhase = next
  }

  private fun notice(code: String, message: String, vararg extra: Pair<String, Any?>) {
    if (noticed.add(code)) notices += failure(code, message, *extra)
  }

  private fun failure(code: String, message: String, vararg extra: Pair<String, Any?>): Failure {
    require(extra.size <= MAX_EXTRAS) { "DJ failure $code has ${extra.size} extras; at most $MAX_EXTRAS fit the diagnostics schema" }
    return Failure(code, message, summary() + extra.toMap())
  }

  private fun f(ms: Long): Long = timeline.frames(ms)

  /**
   * The 17 numbers every in-run record carries. No clip id: the server derives it from the track
   * pair, so it would identify A -> B even when the user did not allow track ids in diagnostics.
   */
  fun summary(): Map<String, Any?> {
    val entryLate = plannedEntry?.let { planned -> deckSegment?.firstMixedFrame()?.let { it - planned } }
    return linkedMapOf(
      "sample_rate" to rate,
      "entry_frame" to plannedEntry,
      "entry_late_frames" to entryLate,
      "a_skew_frames" to aTiming?.skewFrames,
      "a_prior_k_frames" to sideA.kPrior,
      "a_k_frames" to sideA.k,
      "a_correction_frames" to sideA.correctionFrames,
      "join_in_frame" to joinInFrame,
      "b_skew_frames" to bTiming?.skewFrames,
      "b_prior_k_frames" to sideB.kPrior,
      "b_k_frames" to sideB.k,
      "b_correction_frames" to sideB.correctionFrames,
      "join_out_frame" to joinOutFrame,
      "measurements" to measurements,
      "splice_attempts" to spliceAttempts,
      "last_lag_frames" to lastLag,
      "last_peak_permille" to lastPeak,
    )
  }

  companion object {
    /** Extras per failure: 17 summary keys + 5 + stage + 8 mixer stats = 31 <= MAX_DETAIL_KEYS (32). */
    const val MAX_EXTRAS = 5

    private val RUNNING = setOf(Phase.ALIGN_A, Phase.JOIN_IN, Phase.CLIP, Phase.SEEKING, Phase.ALIGN_B, Phase.JOIN_OUT)

    /** Pure; run it off the main and mixer threads. */
    fun measure(s: Snapshot): LoggeRythmPcmAligner.Correlation = LoggeRythmPcmAligner.correlate(
      reference = s.reference,
      referenceChannels = s.referenceChannels,
      candidate = s.candidate,
      candidateChannels = s.candidateChannels,
      maxLagFrames = s.maxLagFrames,
      params = s.params,
    )
  }
}
