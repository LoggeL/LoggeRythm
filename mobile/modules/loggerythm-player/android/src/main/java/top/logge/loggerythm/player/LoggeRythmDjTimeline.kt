package top.logge.loggerythm.player

import androidx.media3.common.MimeTypes
import kotlin.math.abs

/**
 * A server-rendered DJ clip ([LoggeRythmDjClip], seconds) in integer clip frames at its own rate R.
 * Clip frame c is the clip FLAC's sample c. The contract with render.py:
 * - A's ffmpeg sample = [aStart] + c while c < [aOnlyEnd] (A plays unstretched until shortly
 *   before its cue);
 * - B's ffmpeg sample = c + [bOffset] everywhere (B is never stretched).
 *
 * Every derived frame here is exact integer arithmetic; the DJ handoff never converts clip
 * positions to microseconds. Build it once per clip with [of]; invalid clips throw [Invalid].
 */
internal class LoggeRythmDjTimeline private constructor(
  val clipId: String,
  val sampleRate: Int,
  /** A's ffmpeg sample at clip frame 0. */
  val aStart: Long,
  /** B's ffmpeg sample = clip frame + bOffset. */
  val bOffset: Long,
  val deckStart: Long,
  val joinIn: Long,
  val cue: Long,
  val primarySeek: Long,
  val mixStart: Long,
  val mixEnd: Long,
  val joinOut: Long,
  val duration: Long,
  val joinRamp: Long,
  /** min(cue - [A_ONLY_MARGIN_MS], mixStart): the deck plays pure 1.0x A before this frame. */
  val aOnlyEnd: Long,
  /** aOnlyEnd - joinRamp: the join-in ramp must end inside the pure-A region. */
  val latestJoinIn: Long,
  /** duration - [END_MARGIN_MS] - joinRamp. */
  val latestJoinOut: Long,
  /** Seek-target estimate of B's skew before B's format is known; hold/drop removes its error. */
  val bSkewEstimate: Long,
  val aMime: String,
  val bMime: String,
  val aStartSkipS: Double,
  val bStartSkipS: Double,
) {
  /** [ms] in frames at [sampleRate], rounded down. */
  fun frames(ms: Long): Long = sampleRate.toLong() * ms / 1000

  /** The clip cannot be played frame-exactly; [what] is a stable kebab-case reason. */
  class Invalid(val what: String, detail: String) :
    IllegalArgumentException("dj-clip-timeline-invalid: $what ($detail)")

  companion object {
    const val A_ONLY_MARGIN_MS = 250L
    const val END_MARGIN_MS = 600L
    /** Correlation window W and maximum lag M of the alignment measurement (§4.6). */
    const val MEASURE_WINDOW_MS = 150L
    const val MEASURE_MAX_LAG_MS = 100L
    /** W + 2M: the leader span one measurement reads; both pure regions must hold one. */
    const val MEASURE_SPAN_MS = MEASURE_WINDOW_MS + 2 * MEASURE_MAX_LAG_MS

    /** Throws [Invalid] when the clip's frames do not leave room for a frame-exact run. */
    fun of(clip: LoggeRythmDjClip, joinRampMs: Long): LoggeRythmDjTimeline {
      require(joinRampMs > 0) { "joinRampMs must be > 0, was $joinRampMs" }
      val rate = clip.sampleRate
      fun at(seconds: Double): Long = Math.round(seconds * rate)
      fun frames(ms: Long): Long = rate.toLong() * ms / 1000

      val aStartExact = clip.aStartS * rate
      val aStart = Math.round(aStartExact)
      if (abs(aStartExact - aStart) >= 0.1) {
        throw Invalid("a-start-not-a-sample", "a_start_s ${clip.aStartS} is ${aStartExact} samples at $rate Hz")
      }
      val deckStart = at(clip.deckStartS)
      val joinIn = at(clip.joinInS)
      val cue = at(clip.cueS)
      val primarySeek = at(clip.primarySeekS)
      val mixStart = at(clip.mixStartS)
      val mixEnd = at(clip.mixEndS)
      val joinOut = at(clip.joinOutS)
      val duration = at(clip.durationS)
      val joinRamp = frames(joinRampMs)
      val span = frames(MEASURE_SPAN_MS)
      val aOnlyEnd = minOf(cue - frames(A_ONLY_MARGIN_MS), mixStart)
      val latestJoinIn = aOnlyEnd - joinRamp
      val latestJoinOut = duration - frames(END_MARGIN_MS) - joinRamp

      fun check(ok: Boolean, what: String, detail: () -> String) {
        if (!ok) throw Invalid(what, "${detail()}; frames at $rate Hz")
      }
      check(deckStart < joinIn, "deck-start-not-before-join-in") { "deck_start $deckStart, join_in $joinIn" }
      check(joinIn <= latestJoinIn, "join-in-after-latest") {
        "join_in $joinIn > latest $latestJoinIn (a_only_end $aOnlyEnd - ramp $joinRamp)"
      }
      check(joinIn + joinRamp <= primarySeek, "primary-seek-inside-join-in") {
        "primary_seek $primarySeek < join_in $joinIn + ramp $joinRamp"
      }
      check(primarySeek < mixEnd, "primary-seek-not-before-mix-end") { "primary_seek $primarySeek, mix_end $mixEnd" }
      check(mixEnd < joinOut, "join-out-not-after-mix-end") { "mix_end $mixEnd, join_out $joinOut" }
      check(joinOut <= latestJoinOut, "join-out-after-latest") {
        "join_out $joinOut > latest $latestJoinOut (duration $duration - ${frames(END_MARGIN_MS)} - ramp $joinRamp)"
      }
      check(mixEnd + span <= joinOut, "pure-b-window-too-short") {
        "mix_end $mixEnd + measurement span $span > join_out $joinOut"
      }
      check(deckStart + span < aOnlyEnd, "pure-a-window-too-short") {
        "deck_start $deckStart + measurement span $span >= a_only_end $aOnlyEnd"
      }

      val bSkipFrames = Math.round(clip.bStartSkipS * rate)
      val bDelayEstimate = when (clip.bMime) {
        MimeTypes.AUDIO_MPEG -> maxOf(0L, bSkipFrames - LoggeRythmDjDecoderOffset.MP3_DECODER_DELAY_SAMPLES)
        MimeTypes.AUDIO_FLAC -> 0L
        else -> throw Invalid("b-mime-unsupported", "b_mime ${clip.bMime}")
      }
      val bSkewEstimate = LoggeRythmDjDecoderOffset.skewFrames(
        clip.bMime, rate, Math.toIntExact(bDelayEstimate), trimmed = true, startSkipS = clip.bStartSkipS,
      )

      return LoggeRythmDjTimeline(
        clipId = clip.id,
        sampleRate = rate,
        aStart = aStart,
        bOffset = at(clip.bOffsetS),
        deckStart = deckStart,
        joinIn = joinIn,
        cue = cue,
        primarySeek = primarySeek,
        mixStart = mixStart,
        mixEnd = mixEnd,
        joinOut = joinOut,
        duration = duration,
        joinRamp = joinRamp,
        aOnlyEnd = aOnlyEnd,
        latestJoinIn = latestJoinIn,
        latestJoinOut = latestJoinOut,
        bSkewEstimate = bSkewEstimate,
        aMime = clip.aMime,
        bMime = clip.bMime,
        aStartSkipS = clip.aStartSkipS,
        bStartSkipS = clip.bStartSkipS,
      )
    }

    /**
     * Media sample of segment frame 0 of an exact [mapping] (§4.1). The sink pins each frame's
     * media time to floor(sample * 1e6 / rate) us, which loses less than one sample, so rounding
     * the product back recovers the sample. Negative for a gapless-shared segment whose frame 0
     * belongs to the previous item; frames inside the current stream still map linearly.
     * Callers evaluate it once per segment id and keep it (a 1 us re-anchor could otherwise flip
     * a rounding that sits on a half sample).
     */
    fun m0(mapping: LoggeRythmSegmentMediaMap.Mapping): Long {
      check(mapping.exact) { "m0 of segment ${mapping.segmentId}: the mapping is not exact (speed, pitch or silence skipping)" }
      return Math.floorDiv(mapping.mediaUsForFrame(0) * mapping.sampleRate + 500_000L, 1_000_000L)
    }
  }
}

/**
 * How one source (A or B) plays on the primary: its codec, rate, encoder delay, whether Media3
 * trimmed that delay, the decoder, and the resulting skew (ffmpeg sample = player media sample +
 * [skewFrames], see [LoggeRythmDjDecoderOffset.skewFrames]).
 */
internal data class LoggeRythmDjSourceTiming(
  val mime: String,
  val sampleRate: Int,
  val encoderDelay: Int,
  val trimmed: Boolean,
  val decoder: String,
  val skewFrames: Long,
) {
  init {
    require(sampleRate > 0) { "Source timing of $mime: sample rate $sampleRate" }
    require(encoderDelay >= 0) { "Source timing of $mime: encoder delay $encoderDelay" }
    require(decoder.isNotBlank()) { "Source timing of $mime: no decoder name" }
  }

  companion object {
    /** Builds the timing with its skew; throws for an unsupported mime like [LoggeRythmDjDecoderOffset.skewFrames]. */
    fun of(mime: String, sampleRate: Int, encoderDelay: Int, trimmed: Boolean, decoder: String, startSkipS: Double) =
      LoggeRythmDjSourceTiming(
        mime = mime,
        sampleRate = sampleRate,
        encoderDelay = encoderDelay,
        trimmed = trimmed,
        decoder = decoder,
        skewFrames = LoggeRythmDjDecoderOffset.skewFrames(mime, sampleRate, encoderDelay, trimmed, startSkipS),
      )
  }
}
