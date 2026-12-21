package top.logge.loggerythm.player

import kotlin.math.max
import kotlin.math.min

/**
 * Mixer side of one Smart crossfade A -> B, pure Kotlin so the whole choreography is JVM-testable.
 * The Android controller owns the players and calls in here; nothing here touches a player.
 *
 * 1. [scheduleEntry]: the deck (B) is held in the mixer until the exact mixer frame where the
 *    primary (A) plays the planned start; from there the mixer runs a per-frame equal-power fade
 *    (A cos, B sin). [checkEntry] proves B's first frame landed on that frame.
 * 2. After the fade (or after A ended on its own, [mutePrimaryNow]) the controller self-seeks the
 *    primary into B ~200 ms behind the deck while the deck stays audible; [beginHandoff].
 * 3. [step] aligns the primary's new segment to the deck: the sinks' frame <-> media mapping gives
 *    the prior, [LoggeRythmPcmAligner.exactMatchLag] on both channels' int16 PCM confirms it, drops
 *    or holds correct it, and only a measured lag of 0 lets it splice (deck -> primary, 10 ms ramp)
 *    with the mixer re-checking bit identity at the splice frame. Never a splice on a guess.
 * 4. Every failure is a [Failure] with a stable reason code; [fallbackCut] then moves the sound to
 *    the primary (aligned on the media mapping when it can, so B does not jump; the old-style cut
 *    otherwise) and [abort] ends the transition for user actions.
 *
 * Cleanup paths ([abort], [fallbackCut], [finishCut], [close]) never throw on a failed mixer.
 *
 * Threads: call from one thread (the controller's main thread). [measure] is pure and may run on
 * a worker; feed its result back through [onMeasured].
 */
internal class LoggeRythmSmartHandoff(
  private val core: LoggeRythmMixerCore,
  private val primary: LoggeRythmMixerLane,
  private val deck: LoggeRythmMixerLane,
  private val config: Config = Config(),
) {
  data class Config(
    /** The fade starts at least this far after the next mixed frame (the deck needs to start). */
    val minLeadMs: Int = 120,
    /** A's fade-out ends at least this long before A's last frame. */
    val endMarginMs: Int = 50,
    val minFadeMs: Int = 100,
    val declickMs: Int = 10,
    val spliceRampMs: Int = 10,
    /** Primary segment frames before this are never compared (20 ms ramp-up, decoder warm-up). */
    val warmupMs: Int = 100,
    val candidateMs: Int = 200,
    val maxLagMs: Int = 100,
    val minOverlapMs: Int = 50,
    /** The mixer re-checks this many frames for bit identity at the splice frame. */
    val identityMs: Int = 20,
    val maxCorrections: Int = 8,
    val maxSpliceAttempts: Int = 2,
    /** Digital silence cannot tell lags apart; re-measure this often before giving up. */
    val maxSilentMeasurements: Int = 300,
  )

  /** [detail] holds whole numbers and short strings only (diagnostics outbox rules). */
  data class Failure(val code: String, val message: String, val detail: Map<String, Any?>)

  sealed interface Entry {
    data class Scheduled(val startFrame: Long, val endFrame: Long, val sampleRate: Int) : Entry

    data class Declined(val failure: Failure) : Entry
  }

  /** What [fallbackCut] / [cutStep] did. */
  sealed interface Cut {
    /** A deck -> primary ramp runs; stop the deck once [endFrame] was mixed ([onEnd] fires there). */
    data class Scheduled(val endFrame: Long) : Cut

    /** The deck keeps B audible while the primary gets ready; call [cutStep] again (or [forceCut]). */
    object Waiting : Cut

    /** The primary was made audible at once (no aligned cut possible); stop the deck now. */
    data class Unmuted(val why: String) : Cut
  }

  /** How [abort] ends a transition. */
  enum class AbortKind {
    /** The primary jumps elsewhere (seek, skip, queue change, stop, release): plain undo. */
    JUMP,

    /** The primary pauses where the listener is (pause, focus loss): keep that place. */
    PAUSE,
  }

  sealed interface Step {
    /** Nothing to do yet; call [step] again after the mixer moved on. */
    object Wait : Step

    /** Run [measure] on [snapshot] (may be off-thread), then [onMeasured]. */
    class Measure(val snapshot: Snapshot) : Step

    /** A splice was scheduled; call [step] once [endFrame] was mixed. */
    data class Splicing(val atFrame: Long, val endFrame: Long) : Step

    /** The primary carries B alone; stop the deck. */
    data class Done(val detail: Map<String, Any?>) : Step

    data class Failed(val failure: Failure) : Step
  }

  /** Both channels' upcoming PCM, copied under the mixer lock; candidate = primary, reference = deck. */
  class Snapshot internal constructor(
    internal val primarySegment: LoggeRythmMixerCore.Segment,
    internal val deckSegment: LoggeRythmMixerCore.Segment,
    val candidate: ShortArray,
    val reference: ShortArray,
    val channelCount: Int,
    /** Primary segment frame of candidate[0]. */
    val candidateStartFrame: Long,
    /** Deck segment frame of reference[0]. */
    val referenceStartFrame: Long,
    val maxLagFrames: Int,
    val minOverlapFrames: Int,
  )

  private enum class Phase { IDLE, FADING, HANDOFF, MEASURING, SPLICING, DONE, FAILED, CUTTING, ABORTED }

  private var phase = Phase.IDLE
  private var rate = 0
  private var entryStart = -1L
  private var entryEnd = -1L
  private val ownOps = ArrayList<LoggeRythmMixerCore.Operation>()
  private var fadeEndOp: LoggeRythmMixerCore.Operation? = null
  private var deckSegment: LoggeRythmMixerCore.Segment? = null
  private var previousPrimarySegmentId: Int? = null
  private var awaitedPrimarySegment = false

  /** Content relation: primary segment frame p carries the same audio as deck segment frame p + K. */
  private var contentOffset: Long? = null
  private var priorOffset: Long? = null
  private var verified = false
  private var corrections = 0
  private var droppedTotal = 0L
  private var heldTotal = 0L
  private var measurements = 0
  private var silentMeasurements = 0
  private var lastLag: Int? = null
  private var spliceAttempts = 0
  private var spliceOp: LoggeRythmMixerCore.Operation? = null
  private var spliceFrame = -1L
  private var cutOp: LoggeRythmMixerCore.Operation? = null
  private var failure: Failure? = null

  val isHandingOff: Boolean get() = phase == Phase.HANDOFF || phase == Phase.MEASURING || phase == Phase.SPLICING

  /** The mix rate the transition was planned at (0 before [scheduleEntry] succeeded). */
  val sampleRate: Int get() = rate

  // ---- entry and fade -------------------------------------------------------------------------

  /**
   * Schedules B's entry and the equal-power fade. [startAtMediaUs] / [outgoingEndMediaUs] are A's
   * media times (planned start, A's end); [onEntryFrame] fires when the start frame is reached,
   * [onFadeEnd] when the fade is fully mixed. Both run on the mixer thread; hand them off.
   */
  fun scheduleEntry(
    startAtMediaUs: Long,
    outgoingEndMediaUs: Long,
    fadeMs: Long,
    onEntryFrame: (Long) -> Unit,
    onFadeEnd: (Long) -> Unit,
  ): Entry {
    check(phase == Phase.IDLE) { "Smart entry scheduled twice (phase $phase)" }
    return core.atomically {
      val ps = primary.segment()
      val mapping = primary.mapping()
      val mixRate = core.mixSampleRate()
      val declined = when {
        core.isFailed() -> failure("smart-mixer-failed", "the mixer failed internally")
        mixRate == null -> failure("smart-mixer-no-output", "the mixer has no running output (being rebuilt)")
        ps == null || !ps.isFeeding() -> failure(
          "smart-primary-not-feeding",
          "the primary channel is not feeding the mix (${ps?.describe() ?: "no segment"})",
        )
        mapping == null || mapping.segmentId != ps.id ->
          failure("smart-primary-unmapped", "the primary's sink has not mapped segment ${ps.id} to media time yet")
        !mapping.exact ->
          failure("smart-mapping-inexact", "speed or silence skipping made the primary's media mapping non-linear")
        ps.sampleRate != mixRate ->
          failure("smart-rate-mismatch", "primary runs at ${ps.sampleRate} Hz, mix at $mixRate Hz", "primary_rate" to ps.sampleRate, "mix_rate" to mixRate)
        else -> null
      }
      if (declined != null) return@atomically Entry.Declined(declined)
      ps!!
      mapping!!
      rate = ps.sampleRate
      deck.segment()?.let { ds ->
        if (ds.sampleRate != rate) {
          return@atomically Entry.Declined(
            failure("smart-rate-mismatch", "deck runs at ${ds.sampleRate} Hz, mix at $rate Hz", "deck_rate" to ds.sampleRate, "mix_rate" to rate),
          )
        }
      }
      val now = core.nextMixerFrame()
      val pc = ps.consumedFrames()
      val predicted = now + (mapping.frameForMediaUs(startAtMediaUs) - pc)
      val start = max(predicted, now + frames(config.minLeadMs.toLong()))
      val primaryFrameAtStart = pc + (start - now)
      val maxFade = mapping.frameForMediaUs(outgoingEndMediaUs) - frames(config.endMarginMs.toLong()) - primaryFrameAtStart
      val fade = min(frames(fadeMs), maxFade)
      if (fade < frames(config.minFadeMs.toLong())) {
        return@atomically Entry.Declined(
          failure(
            "smart-start-too-late",
            "only $fade frames of A are left for the fade at mixer frame $start",
            "fade_frames" to fade,
            "planned_fade_frames" to frames(fadeMs),
            "late_frames" to (start - predicted),
            "sample_rate" to rate,
          ),
        )
      }
      core.clearAlignment(deck.channel)
      core.retargetGain(deck.channel, 0, 0f, LoggeRythmGainCurve.LINEAR)
      // B consumes nothing until the start frame, so its first frame lands exactly there
      if (start > now) ownOps += core.hold(deck.channel, now, start - now)
      core.scheduleGainRamp(deck.channel, start, fade, 1f, LoggeRythmGainCurve.EQUAL_POWER)
      core.scheduleGainRamp(primary.channel, start, fade, 0f, LoggeRythmGainCurve.EQUAL_POWER)
      // if A's stream ends before the fade does, B-from-0 on this segment is muted at the boundary
      core.armBoundaryMute(primary.channel, ps, frames(config.declickMs.toLong()).toInt())
      ownOps += core.scheduleCallback(start, onEntryFrame)
      fadeEndOp = core.scheduleCallback(start + fade, onFadeEnd).also { ownOps += it }
      entryStart = start
      entryEnd = start + fade
      phase = Phase.FADING
      Entry.Scheduled(start, start + fade, rate)
    }
  }

  /** Once the start frame was mixed: null when B's first frame entered exactly there. */
  fun checkEntry(): Failure? = core.atomically {
    check(phase == Phase.FADING || isHandingOff) { "Entry check in phase $phase" }
    val ds = deck.segment()
    val first = ds?.firstMixedFrame()
    if (ds == null || first != entryStart) {
      failure(
        "smart-deck-late",
        "B's first frame was mixed at ${first ?: "no frame yet"}, planned $entryStart",
        "planned_frame" to entryStart,
        "first_frame" to (first ?: -1L),
        "deck_buffered_frames" to (ds?.bufferedFrames() ?: 0),
        "sample_rate" to rate,
      )
    } else {
      deckSegment = ds
      null
    }
  }

  /** A ended before the fade did: mute the primary now (declick) so B-from-0 never sounds. */
  fun mutePrimaryNow() {
    check(phase == Phase.FADING) { "mutePrimaryNow in phase $phase" }
    core.atomically {
      fadeEndOp?.let(core::cancel)
      core.retargetGain(primary.channel, frames(config.declickMs.toLong()), 0f, LoggeRythmGainCurve.LINEAR)
    }
  }

  /** Call right before the self-seek of the primary into B; the primary is inaudible from here. */
  fun beginHandoff() {
    check(phase == Phase.FADING) { "beginHandoff in phase $phase" }
    core.atomically {
      val ds = deck.segment()
      if (deckSegment == null && ds?.firstMixedFrame() == entryStart) deckSegment = ds
      previousPrimarySegmentId = primary.segment()?.id
    }
    phase = Phase.HANDOFF
  }

  // ---- alignment ------------------------------------------------------------------------------

  fun step(): Step = when (phase) {
    Phase.HANDOFF -> core.atomically { alignStep() }
    Phase.MEASURING -> Step.Wait
    Phase.SPLICING -> spliceStep()
    Phase.DONE -> Step.Done(summary())
    Phase.FAILED -> Step.Failed(failure!!)
    else -> throw IllegalStateException("Smart handoff step in phase $phase")
  }

  private fun alignStep(): Step {
    val ps = primary.segment()
    if (ps == null || ps.id == previousPrimarySegmentId) return Step.Wait // the seek's new output is not there yet
    awaitedPrimarySegment = true
    val ds = deck.segment()
    val expectedDeck = deckSegment
    if (ds == null || (ds.stopped && ds.bufferedFrames() == 0)) {
      return fail("smart-deck-ended", "the deck ran out of B before the primary was aligned")
    }
    if (expectedDeck != null && ds !== expectedDeck) {
      return fail("smart-deck-segment-changed", "the deck restarted its output during the handoff")
    }
    if (ds.sampleRate != ps.sampleRate) {
      return fail("smart-rate-mismatch", "primary ${ps.sampleRate} Hz, deck ${ds.sampleRate} Hz", "primary_rate" to ps.sampleRate, "deck_rate" to ds.sampleRate)
    }
    if (ds.channelCount != ps.channelCount) {
      return fail("smart-channel-layout-mismatch", "primary ${ps.channelCount} ch, deck ${ds.channelCount} ch")
    }
    if (primary.channel.alignmentPending() || !ps.isFeeding() || !ds.isFeeding()) return Step.Wait
    val k = contentOffset ?: run {
      val mp = primary.mapping()
      val md = deck.mapping()
      if (mp == null || mp.segmentId != ps.id) return Step.Wait // first buffer not mapped yet
      if (md == null || md.segmentId != ds.id) {
        return fail("smart-deck-unmapped", "the deck's sink has no media mapping for its segment")
      }
      if (!mp.exact || !md.exact) {
        return fail("smart-mapping-inexact", "speed or silence skipping made a media mapping non-linear")
      }
      val pc = ps.consumedFrames()
      (md.frameForMediaUs(mp.mediaUsForFrame(pc)) - pc).also {
        contentOffset = it
        priorOffset = it
      }
    }
    val pc = ps.consumedFrames()
    val dc = ds.consumedFrames()
    // > 0: the primary's next frame is ahead of the deck's next frame in the song
    val offset = pc + k - dc
    if (offset != 0L) {
      if (corrections >= config.maxCorrections) {
        return fail("smart-align-not-converged", "still $offset frames apart after $corrections corrections", "offset_frames" to offset)
      }
      corrections++
      verified = false
      val now = core.nextMixerFrame()
      if (offset > 0) {
        ownOps += core.hold(primary.channel, now, offset)
        heldTotal += offset
      } else {
        ownOps += core.drop(ps, now, -offset)
        droppedTotal += -offset
      }
      return Step.Wait
    }
    if (!verified) {
      val skip = max(0L, frames(config.warmupMs.toLong()) - pc).toInt()
      val candidateFrames = frames(config.candidateMs.toLong()).toInt()
      val maxLag = frames(config.maxLagMs.toLong()).toInt()
      val referenceFrames = candidateFrames + maxLag
      if (ps.bufferedFrames() < skip + candidateFrames || ds.bufferedFrames() < skip + referenceFrames) return Step.Wait
      phase = Phase.MEASURING
      return Step.Measure(
        Snapshot(
          primarySegment = ps,
          deckSegment = ds,
          candidate = ps.peekPcm(skip, candidateFrames),
          reference = ds.peekPcm(skip, referenceFrames),
          channelCount = ps.channelCount,
          candidateStartFrame = pc + skip,
          referenceStartFrame = dc + skip,
          maxLagFrames = maxLag,
          minOverlapFrames = frames(config.minOverlapMs.toLong()).toInt(),
        ),
      )
    }
    // a seek that landed ahead was held back: its first frames (ramp-up, warm-up) must not reach the splice
    if (pc < frames(config.warmupMs.toLong())) return Step.Wait
    val at = max(core.nextMixerFrame(), max(primary.channel.envelopesEndFrame(), deck.channel.envelopesEndFrame()))
    val ramp = frames(config.spliceRampMs.toLong())
    spliceOp = core.splice(
      from = deck.channel,
      to = primary.channel,
      atMixerFrame = at,
      rampFrames = ramp,
      curve = LoggeRythmGainCurve.LINEAR,
      identicalFrames = frames(config.identityMs.toLong()).toInt(),
      report = false,
    ).also { ownOps += it }
    spliceAttempts++
    spliceFrame = at
    phase = Phase.SPLICING
    return Step.Splicing(at, at + ramp)
  }

  /** Feeds a [measure] result back; stale snapshots (a segment changed meanwhile) are re-taken. */
  fun onMeasured(snapshot: Snapshot, result: LoggeRythmPcmAligner.ExactMatch): Step {
    if (phase != Phase.MEASURING) return step()
    phase = Phase.HANDOFF
    if (primary.segment() !== snapshot.primarySegment || deck.segment() !== snapshot.deckSegment) return Step.Wait
    return when (result) {
      is LoggeRythmPcmAligner.ExactMatch.Match -> {
        measurements++
        lastLag = result.lagFrames
        // candidate[c] = primary frame cs + c equals reference[c + L] = deck frame rs + c + L
        contentOffset = snapshot.referenceStartFrame + result.lagFrames - snapshot.candidateStartFrame
        verified = result.lagFrames == 0
        Step.Wait
      }
      is LoggeRythmPcmAligner.ExactMatch.Ambiguous -> {
        measurements++
        if (result.silentOverlap && silentMeasurements < config.maxSilentMeasurements) {
          silentMeasurements++
          Step.Wait
        } else {
          fail(
            if (result.silentOverlap) "smart-align-silent" else "smart-align-ambiguous",
            "exact match is ambiguous at lags ${result.lagsFrames} (silent ${result.silentOverlap})",
            "lags" to result.lagsFrames.joinToString(","),
            "silent_measurements" to silentMeasurements,
          )
        }
      }
      is LoggeRythmPcmAligner.ExactMatch.NoMatch -> {
        measurements++
        fail("smart-align-no-match", "no bit-identical overlap within ±${result.maxLagFrames} frames", "max_lag_frames" to result.maxLagFrames)
      }
      is LoggeRythmPcmAligner.ExactMatch.TooShort -> fail(
        "smart-align-too-short",
        "snapshot of ${result.candidateFrames}/${result.referenceFrames} frames is shorter than ${result.minOverlapFrames}",
      )
    }
  }

  private fun spliceStep(): Step {
    val op = spliceOp ?: throw IllegalStateException("Splicing without a splice operation")
    return when (op.status) {
      LoggeRythmMixerCore.OpStatus.PENDING -> Step.Wait
      LoggeRythmMixerCore.OpStatus.DONE -> {
        phase = Phase.DONE
        Step.Done(summary())
      }
      LoggeRythmMixerCore.OpStatus.FAILED, LoggeRythmMixerCore.OpStatus.CANCELLED -> {
        val retryable = op.failure == "mixer-splice-content-mismatch" || op.failure == "mixer-splice-target-not-ready"
        if (retryable && spliceAttempts < config.maxSpliceAttempts) {
          // the channels drifted (an underrun) between measurement and splice: measure again
          verified = false
          phase = Phase.HANDOFF
          Step.Wait
        } else {
          fail(
            "smart-splice-failed",
            "splice at mixer frame $spliceFrame failed: ${op.failure} ${op.message ?: ""}".trim(),
            "mixer_failure" to (op.failure ?: op.status.name.lowercase()),
            "splice_frame" to spliceFrame,
          )
        }
      }
    }
  }

  /** The failure the controller reports when its handoff deadline passed. */
  fun timeoutFailure(): Failure {
    val code = if (awaitedPrimarySegment) "smart-align-timeout" else "smart-primary-no-frames"
    val message = if (awaitedPrimarySegment) {
      "the primary was not aligned in time (phase $phase)"
    } else {
      "the primary delivered no audio after its seek into B"
    }
    return failure(code, message).also {
      failure = it
      phase = Phase.FAILED
    }
  }

  /** Records a failure that happened outside the handoff (deck error, session change, ...). */
  fun failExternally(code: String, message: String, vararg extra: Pair<String, Any?>): Failure =
    failure(code, message, *extra).also {
      failure = it
      phase = Phase.FAILED
    }

  /**
   * `smart-mixer-failed` (recorded as this transition's failure) once the mixer failed internally,
   * else null. A dead mixer never fires the entry, fade-end, step or cut callbacks, so the
   * controller asks before it attributes a stopped primary, a deck error or a deadline to anything else.
   */
  fun mixerFailure(vararg extra: Pair<String, Any?>): Failure? =
    if (core.isFailed()) failExternally("smart-mixer-failed", "the mixer failed internally", *extra) else null

  // ---- endings --------------------------------------------------------------------------------

  /**
   * After a failed handoff: move the sound from the deck to the primary. When the primary carries
   * the post-seek audio and both media mappings are known, the primary is first dropped/held onto
   * the deck's position, then a plain 10 ms deck -> primary ramp runs (no content check: this is the
   * recorded failure path) and B does not jump. While the primary is not ready yet but the deck still
   * plays B, the deck stays audible ([Cut.Waiting]; poll [cutStep], end with [forceCut]). Otherwise
   * the primary is unmuted at once.
   */
  fun fallbackCut(onEnd: (Long) -> Unit): Cut = core.atomically {
    phase = Phase.CUTTING
    ownOps.forEach(core::cancel)
    ownOps.clear()
    core.clearAlignment(primary.channel)
    cutStepLocked(onEnd)
  }

  /** Polls a [Cut.Waiting] cut. */
  fun cutStep(onEnd: (Long) -> Unit): Cut = core.atomically {
    check(phase == Phase.CUTTING) { "cutStep in phase $phase" }
    if (cutOp != null) return@atomically Cut.Scheduled(cutEnd)
    cutStepLocked(onEnd)
  }

  /** The cut waited too long: unmute the primary where it is. */
  fun forceCut(why: String): Cut = core.atomically {
    ownOps.forEach(core::cancel)
    ownOps.clear()
    core.clearAlignment(primary.channel)
    unmutePrimary()
    Cut.Unmuted(why)
  }

  private var cutEnd = -1L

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
    val end = try {
      tryAlignedCut(onEnd)
    } catch (failed: LoggeRythmMixerFailedException) {
      unmutePrimary()
      return Cut.Unmuted("mixer-failed")
    } ?: return Cut.Waiting
    cutEnd = end
    return Cut.Scheduled(end)
  }

  /** Under the lock. Schedules the aligned cut and returns its end frame, or null to wait. */
  private fun tryAlignedCut(onEnd: (Long) -> Unit): Long? {
    val ps = primary.segment()
    val ds = deck.segment()
    if (ps == null || ps.id == previousPrimarySegmentId || ds == null) return null
    if (primary.channel.alignmentPending() || !ps.isFeeding() || !ds.isFeeding() || ps.sampleRate != ds.sampleRate) return null
    val k = contentOffset ?: mappingOffset(ps, ds) ?: return null
    val now = core.nextMixerFrame()
    val ramp = frames(config.spliceRampMs.toLong())
    val at = max(now, max(primary.channel.envelopesEndFrame(), deck.channel.envelopesEndFrame()))
    // > 0: the primary is ahead of the deck in the song
    val offset = ps.consumedFrames() + k - ds.consumedFrames()
    if (offset < 0 && ps.bufferedFrames() < -offset + ramp + (at - now)) {
      // the primary is muted: drop it forward now and splice once it has caught up
      ownOps += core.drop(ps, now, -offset)
      return null
    }
    if (offset == 0L && ps.bufferedFrames() < ramp + (at - now)) return null
    if (offset < 0) ownOps += core.drop(ps, at, -offset)
    if (offset > 0) ownOps += core.hold(primary.channel, at, offset)
    val spliceAt = at + max(0L, offset)
    cutOp = core.splice(deck.channel, primary.channel, spliceAt, ramp, LoggeRythmGainCurve.LINEAR, report = false)
      .also { ownOps += it }
    core.scheduleCallback(spliceAt + ramp, onEnd)
    return spliceAt + ramp
  }

  /** deck frame - primary frame for the same media time, from both sinks' mappings; null if unknown. */
  private fun mappingOffset(ps: LoggeRythmMixerCore.Segment, ds: LoggeRythmMixerCore.Segment): Long? {
    val mp = primary.mapping() ?: return null
    val md = deck.mapping() ?: return null
    if (mp.segmentId != ps.id || md.segmentId != ds.id || !mp.exact || !md.exact) return null
    val pc = ps.consumedFrames()
    return md.frameForMediaUs(mp.mediaUsForFrame(pc)) - pc
  }

  /** After [Cut.Scheduled]'s frame: unmutes the primary directly if that ramp could not run. */
  fun finishCut(): String? {
    val op = cutOp ?: return null
    if (op.status == LoggeRythmMixerCore.OpStatus.DONE) return null
    core.atomically { unmutePrimary() }
    return op.failure ?: op.status.name.lowercase()
  }

  /**
   * User action or state change: end the transition, declicked. Before the self-seek the fade is
   * undone (A continues); a [AbortKind.PAUSE] there also discards the queued A+B mix, so B never
   * leaks after the resume. After the self-seek a [AbortKind.PAUSE] drops the paused primary onto
   * the deck's position, so after the resume the queued deck audio flows straight into it.
   * Returns false when a pause after the self-seek could not be aligned (the primary resumes behind).
   */
  fun abort(kind: AbortKind): Boolean {
    if (phase == Phase.ABORTED) return true
    val handingOff = isHandingOff
    var aligned = true
    core.atomically {
      ownOps.forEach(core::cancel)
      ownOps.clear()
      core.clearAlignment(primary.channel)
      core.clearAlignment(deck.channel)
      if (kind == AbortKind.PAUSE && handingOff) {
        aligned = alignPausedPrimaryToDeck()
        core.retargetGain(primary.channel, if (aligned) 0 else frames(config.declickMs.toLong()), 1f, LoggeRythmGainCurve.LINEAR)
        core.retargetGain(deck.channel, 0, 0f, LoggeRythmGainCurve.LINEAR)
      } else {
        unmutePrimary()
        val deckMixed = deck.segment()?.firstMixedFrame() != null
        if (kind == AbortKind.PAUSE && phase == Phase.FADING && deckMixed && !core.isFailed()) core.discardQueuedAudio()
      }
    }
    phase = Phase.ABORTED
    return aligned
  }

  /** Under the lock, paused primary: drop it to the deck's next frame. False when not possible. */
  private fun alignPausedPrimaryToDeck(): Boolean {
    if (core.isFailed()) return false
    val ps = primary.segment() ?: return false
    val ds = deck.segment() ?: return false
    if (ps.id == previousPrimarySegmentId || ps.sampleRate != ds.sampleRate) return false
    val k = contentOffset ?: mappingOffset(ps, ds) ?: return false
    val offset = ps.consumedFrames() + k - ds.consumedFrames()
    if (offset > 0) return false // the primary is ahead; a paused segment cannot be held back
    if (offset < 0) ownOps += core.drop(ps, core.nextMixerFrame(), -offset)
    return true
  }

  /** Ends the mixer side of the transition (lifts the boundary mute); allowed after failures. */
  fun close() {
    core.disarmBoundaryMute(primary.channel)
  }

  private fun unmutePrimary() {
    val declick = frames(config.declickMs.toLong())
    core.clearAlignment(deck.channel)
    core.retargetGain(primary.channel, declick, 1f, LoggeRythmGainCurve.LINEAR)
    core.retargetGain(deck.channel, declick, 0f, LoggeRythmGainCurve.LINEAR)
  }

  /** Numbers for logs and diagnostics. */
  fun summary(): Map<String, Any?> = linkedMapOf(
    "sample_rate" to rate,
    "entry_frame" to entryStart,
    "fade_end_frame" to entryEnd,
    "splice_frame" to spliceFrame.takeIf { it >= 0 },
    "prior_offset_frames" to priorOffset,
    "content_offset_frames" to contentOffset,
    "last_lag_frames" to lastLag,
    "corrections" to corrections,
    "dropped_frames" to droppedTotal,
    "held_frames" to heldTotal,
    "measurements" to measurements,
    "splice_attempts" to spliceAttempts,
  )

  private fun fail(code: String, message: String, vararg extra: Pair<String, Any?>): Step {
    val f = failure(code, message, *extra)
    failure = f
    phase = Phase.FAILED
    return Step.Failed(f)
  }

  private fun failure(code: String, message: String, vararg extra: Pair<String, Any?>): Failure =
    Failure(code, message, summary() + extra.toMap())

  private fun frames(ms: Long): Long {
    val r = if (rate > 0) rate else checkNotNull(core.mixSampleRate()) { "Mixer has no output rate yet" }
    return r.toLong() * ms / 1000
  }


  companion object {
    /** Pure and possibly slow on unlucky content: run it off the main and mixer threads. */
    fun measure(snapshot: Snapshot): LoggeRythmPcmAligner.ExactMatch = LoggeRythmPcmAligner.exactMatchLag(
      reference = snapshot.reference,
      candidate = snapshot.candidate,
      channelCount = snapshot.channelCount,
      maxLagFrames = snapshot.maxLagFrames,
      minOverlapFrames = snapshot.minOverlapFrames,
    )
  }
}
