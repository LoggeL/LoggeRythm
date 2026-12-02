package top.logge.loggerythm.player

import kotlin.math.PI
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.tanh
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import top.logge.loggerythm.player.LoggeRythmPcmAligner.Correlation
import top.logge.loggerythm.player.LoggeRythmPcmAligner.CorrelationParams
import top.logge.loggerythm.player.LoggeRythmPcmAligner.ExactMatch

class LoggeRythmPcmAlignerTest {
  private val maxLag = 4410
  private val referenceFrames = 12_000
  private val candidateFrames = 4096
  private val minOverlap = 2048

  // Stereo noise long enough for a reference window with maxLag room on both sides.
  private val noise = Random(42).let { random ->
    ShortArray((maxLag * 2 + referenceFrames + candidateFrames) * 2) {
      random.nextInt(Short.MIN_VALUE.toInt(), Short.MAX_VALUE + 1).toShort()
    }
  }

  @Test
  fun recoversEveryInjectedLagFromZeroTo4410() {
    val reference = frames(noise, maxLag, referenceFrames)
    for (lag in 0..maxLag) {
      val candidate = frames(noise, maxLag + lag, candidateFrames)
      val result = LoggeRythmPcmAligner.exactMatchLag(reference, candidate, 2, maxLag, minOverlap)
      if (result !is ExactMatch.Match || result.lagFrames != lag) fail("lag $lag gave $result")
    }
  }

  @Test
  fun recoversNegativeLags() {
    val reference = frames(noise, maxLag, referenceFrames)
    // Candidate frames before the reference start do not overlap, so the overlap shrinks by |lag|.
    for (lag in listOf(-1, -2, -17, -441, -2000, -(candidateFrames - minOverlap))) {
      val candidate = frames(noise, maxLag + lag, candidateFrames)
      val result = LoggeRythmPcmAligner.exactMatchLag(reference, candidate, 2, maxLag, minOverlap)
      assertEquals(ExactMatch.Match(lag, candidateFrames + lag), result)
    }
    // Deeper negative lags leave less than minOverlap and cannot be confirmed.
    val tooEarly = frames(noise, maxLag - 4000, candidateFrames)
    assertTrue(LoggeRythmPcmAligner.exactMatchLag(reference, tooEarly, 2, maxLag, minOverlap) is ExactMatch.NoMatch)
  }

  @Test
  fun overlapShrinksAtTheReferenceEnd() {
    val reference = frames(noise, maxLag, 6000)
    val candidate = frames(noise, maxLag + 3000, candidateFrames)
    assertEquals(ExactMatch.Match(3000, 3000), LoggeRythmPcmAligner.exactMatchLag(reference, candidate, 2, maxLag, minOverlap))
  }

  @Test
  fun singleBitDifferenceIsNoMatch() {
    val reference = frames(noise, maxLag, referenceFrames)
    val candidate = frames(noise, maxLag + 100, candidateFrames)
    candidate[candidate.size / 2] = (candidate[candidate.size / 2].toInt() xor 1).toShort()
    assertEquals(
      ExactMatch.NoMatch(maxLag, minOverlap),
      LoggeRythmPcmAligner.exactMatchLag(reference, candidate, 2, maxLag, minOverlap),
    )
  }

  @Test
  fun unrelatedContentAndLagsBeyondTheWindowAreNoMatch() {
    val reference = frames(noise, maxLag, referenceFrames)
    val other = Random(99).let { random -> ShortArray(candidateFrames * 2) { random.nextInt(-30000, 30000).toShort() } }
    assertTrue(LoggeRythmPcmAligner.exactMatchLag(reference, other, 2, maxLag, minOverlap) is ExactMatch.NoMatch)

    val tooFar = frames(noise, maxLag + 4500, candidateFrames)
    assertTrue(LoggeRythmPcmAligner.exactMatchLag(reference, tooFar, 2, maxLag, minOverlap) is ExactMatch.NoMatch)
  }

  @Test
  fun silenceIsAmbiguous() {
    val silence = ShortArray(referenceFrames * 2)
    val result = LoggeRythmPcmAligner.exactMatchLag(silence, ShortArray(candidateFrames * 2), 2, maxLag, minOverlap)
    result as ExactMatch.Ambiguous
    assertTrue(result.silentOverlap)
    assertTrue(result.lagsFrames.size >= 2)
  }

  @Test
  fun silentOverlapIsAmbiguousEvenWhenOnlyOneLagFits() {
    val reference = ShortArray(3000 * 2)
    val candidate = ShortArray(3000 * 2)
    val result = LoggeRythmPcmAligner.exactMatchLag(reference, candidate, 2, maxLag, 3000)
    assertEquals(ExactMatch.Ambiguous(listOf(0), silentOverlap = true), result)
  }

  @Test
  fun strictlyPeriodicContentIsAmbiguous() {
    // A 100-frame period repeats bit for bit, so every multiple of 100 matches too.
    val period = 100
    val tone = ShortArray((referenceFrames + 2 * maxLag) * 2) {
      val frame = it / 2
      (sin(2 * PI * (frame % period) / period) * 12000).roundToInt().toShort()
    }
    val reference = frames(tone, maxLag, referenceFrames)
    val candidate = frames(tone, maxLag + 250, candidateFrames)
    val result = LoggeRythmPcmAligner.exactMatchLag(reference, candidate, 2, maxLag, minOverlap)
    result as ExactMatch.Ambiguous
    assertTrue(!result.silentOverlap)
    assertTrue(result.lagsFrames.size >= 2)
    assertTrue(result.lagsFrames.all { (it - 250) % period == 0 })
  }

  @Test
  fun monoWorks() {
    val mono = ShortArray(20_000) { (it * 7919 % 65536 - 32768).toShort() }
    val reference = mono.copyOfRange(5000, 15000)
    val candidate = mono.copyOfRange(5000 + 321, 5000 + 321 + 3000)
    assertEquals(ExactMatch.Match(321, 3000), LoggeRythmPcmAligner.exactMatchLag(reference, candidate, 1, maxLag, 1000))
  }

  @Test
  fun tooShortInputsAreTyped() {
    assertEquals(
      ExactMatch.TooShort(100, candidateFrames, minOverlap),
      LoggeRythmPcmAligner.exactMatchLag(ShortArray(200), frames(noise, 0, candidateFrames), 2, maxLag, minOverlap),
    )
  }

  @Test
  fun malformedInputsThrow() {
    try {
      LoggeRythmPcmAligner.exactMatchLag(ShortArray(3), ShortArray(4), 2, maxLag, 1)
      fail("odd stereo sample count must throw")
    } catch (expected: IllegalArgumentException) {
      assertTrue(expected.message!!.contains("Reference"))
    }
    try {
      LoggeRythmPcmAligner.exactMatchLag(ShortArray(6), ShortArray(6), 3, maxLag, 1)
      fail("3 channels must throw")
    } catch (expected: IllegalArgumentException) {
      assertTrue(expected.message!!.contains("3 channels"))
    }
  }

  // ---- correlate: the DJ clip against the primary's own decode (never bit-identical) ----

  /** The DJ handoff's defaults (§3.5) at 44.1 kHz: W = 150 ms, M = 100 ms, both multiples of 4. */
  private val params = CorrelationParams(
    decimation = 4,
    refineFrames = 6,
    toleranceFrames = 1,
    neighbourhoodFrames = 44, // 1 ms
    minPeakPermille = 700,
    minMarginPermille = 100,
    silenceRms = 30,
  )
  private val w = 6_612
  private val m = 4_408

  /**
   * Music-like stereo source: low-passed noise (most energy low, like music) plus a little white
   * noise, the right channel partly independent. Interleaved int16.
   */
  private fun stereoSource(frames: Int, seed: Int): ShortArray {
    val random = Random(seed)
    val out = ShortArray(frames * 2)
    var low = 0.0
    var lowR = 0.0
    for (f in 0 until frames) {
      low = 0.9 * low + random.nextDouble(-2_500.0, 2_500.0)
      lowR = 0.9 * lowR + random.nextDouble(-2_500.0, 2_500.0)
      val left = low + random.nextDouble(-600.0, 600.0)
      val right = 0.7 * low + 0.3 * lowR + random.nextDouble(-600.0, 600.0)
      out[2 * f] = left.roundToInt().coerceIn(-32_768, 32_767).toShort()
      out[2 * f + 1] = right.roundToInt().coerceIn(-32_768, 32_767).toShort()
    }
    return out
  }

  /** Reference = stereo source frames [base, base + W + 2M). */
  private fun reference(source: ShortArray, base: Int): ShortArray = frames(source, base, w + 2 * m)

  /**
   * Mono candidate carrying reference frame (M + lag + i) at i: downmixed, gain 0.7, a tanh
   * limiter and +-2 LSB of noise (the server's limiter and FLAC against the player's decode).
   */
  private fun processedCandidate(source: ShortArray, base: Int, lag: Int, seed: Int = 7): ShortArray {
    val random = Random(seed)
    return ShortArray(w) { i ->
      val f = base + m + lag + i
      val mono = (source[2 * f] + source[2 * f + 1]) / 2.0
      val limited = 32_767 * tanh(4.0 * 0.7 * mono / 32_767) / tanh(4.0 * 0.7 * 0.5)
      (limited.roundToInt() + random.nextInt(-2, 3)).coerceIn(-32_768, 32_767).toShort()
    }
  }

  @Test
  fun correlateRecoversExactLagsUnderGainLimiterAndNoise() {
    val source = stereoSource(w + 2 * m + 2 * m + 100, seed = 3)
    val base = m + 50
    val reference = reference(source, base)
    for (lag in listOf(-m, -m + 1, -1, 0, 1, 37, m - 1, m)) {
      val result = LoggeRythmPcmAligner.correlate(reference, 2, processedCandidate(source, base, lag), 1, m, params)
      if (result !is Correlation.Match || result.lagFrames != lag) throw AssertionError("lag $lag gave $result")
      assertTrue("lag $lag: $result", result.peakPermille >= 900)
      assertTrue("lag $lag: $result", result.peakPermille - result.runnerUpPermille >= 500)
    }
  }

  @Test
  fun correlateMeasuresBrightContentBetweenTwoCoarseLagsAtFullRate() {
    // White noise: after box-filtering by 4 and differencing, a lag two frames off the coarse grid
    // correlates at only ~0.25 coarse. The peak must be measured at full rate, or bright content
    // would never confirm.
    val reference = frames(noise, 0, w + 2 * m)
    for (lag in listOf(2, -2, 38, 4_406)) {
      val candidate = ShortArray(w) { i ->
        val f = m + lag + i
        ((noise[2 * f] + noise[2 * f + 1]) / 2.0 * 0.7).roundToInt().toShort()
      }
      val result = LoggeRythmPcmAligner.correlate(reference, 2, candidate, 1, m, params)
      if (result !is Correlation.Match || result.lagFrames != lag) throw AssertionError("lag $lag gave $result")
      assertTrue("lag $lag: $result", result.peakPermille >= 990)
    }
  }

  @Test
  fun correlateIsGainInvariantAndTakesAStereoCandidate() {
    val source = stereoSource(w + 4 * m + 100, seed = 11)
    val base = m + 50
    val reference = reference(source, base)
    val quiet = ShortArray(w * 2) { (source[(base + m + 123) * 2 + it] * 0.05).roundToInt().toShort() }
    val result = LoggeRythmPcmAligner.correlate(reference, 2, quiet, 2, m, params)
    result as Correlation.Match
    assertEquals(123, result.lagFrames)
    assertTrue(result.toString(), result.peakPermille >= 990)
  }

  @Test
  fun correlateCallsDigitalSilenceQuiet() {
    val silent = LoggeRythmPcmAligner.correlate(ShortArray((w + 2 * m) * 2), 2, ShortArray(w), 1, m, params)
    assertEquals(Correlation.Quiet(0, 0), silent)
    // a candidate that is only DC is silent too; a loud reference does not help
    val source = stereoSource(w + 4 * m, seed = 5)
    val dcOnly = LoggeRythmPcmAligner.correlate(reference(source, 0), 2, ShortArray(w) { 1_000 }, 1, m, params)
    dcOnly as Correlation.Quiet
    assertEquals(0, dcOnly.candidateRms)
    assertTrue(dcOnly.toString(), dcOnly.referenceRms > 1_000)
  }

  @Test
  fun correlateCallsAPureSineAmbiguousWithZeroAmongBest() {
    val sine = ShortArray((w + 2 * m) * 2) { (sin(2 * PI * 440 * (it / 2) / 44_100.0) * 12_000).roundToInt().toShort() }
    val candidate = ShortArray(w) { sine[(m + it) * 2] }
    val result = LoggeRythmPcmAligner.correlate(sine, 2, candidate, 1, m, params)
    result as Correlation.Ambiguous
    assertTrue(result.toString(), result.zeroAmongBest)
    assertTrue(result.toString(), result.peakPermille >= 990)
    assertTrue(result.toString(), result.runnerUpPermille >= 990)
    // the same tone shifted by half a period: lag 0 is the worst lag, not among the best
    val shifted = ShortArray(w) { sine[(m + 50 + it) * 2] }
    val off = LoggeRythmPcmAligner.correlate(sine, 2, shifted, 1, m, params)
    off as Correlation.Ambiguous
    assertTrue(off.toString(), !off.zeroAmongBest)
  }

  @Test
  fun correlateCallsUnrelatedNoiseNoMatch() {
    val reference = reference(stereoSource(w + 2 * m, seed = 21), 0)
    for (seed in 30 until 40) {
      val other = processedCandidate(stereoSource(w + 2 * m, seed = seed), 0, 0)
      val result = LoggeRythmPcmAligner.correlate(reference, 2, other, 1, m, params)
      result as Correlation.NoMatch
      assertTrue("seed $seed: $result", !result.edge)
      assertTrue("seed $seed: $result", result.peakPermille < 300)
    }
  }

  @Test
  fun correlateFlagsAPeakJustBeyondTheSearchRangeAsEdge() {
    val source = stereoSource(w + 4 * m + 200, seed = 13)
    val base = m + 100
    val reference = reference(source, base)
    for (lag in listOf(m + 1, m + 3, -m - 2, -m - 5)) {
      val result = LoggeRythmPcmAligner.correlate(reference, 2, processedCandidate(source, base, lag), 1, m, params)
      if (result !is Correlation.NoMatch || !result.edge) throw AssertionError("lag $lag gave $result")
      assertTrue("lag $lag: $result", result.peakPermille >= params.minPeakPermille)
    }
    // far beyond the range nothing correlates: no match, and no claim about where the peak is
    val far = LoggeRythmPcmAligner.correlate(reference, 2, processedCandidate(source, base, m + 900), 1, m, params)
    far as Correlation.NoMatch
    assertTrue(far.toString(), !far.edge)
  }

  @Test
  fun correlateTypesWrongShapes() {
    val source = stereoSource(w + 4 * m, seed = 9)
    val candidate = processedCandidate(source, 0, 0)
    // reference must be exactly W + 2M frames
    assertEquals(
      Correlation.TooShort(w, w + 2 * m - 1),
      LoggeRythmPcmAligner.correlate(frames(source, 0, w + 2 * m - 1), 2, candidate, 1, m, params),
    )
    assertEquals(
      Correlation.TooShort(w, w + 2 * m + 4),
      LoggeRythmPcmAligner.correlate(frames(source, 0, w + 2 * m + 4), 2, candidate, 1, m, params),
    )
    // a candidate too short for the coarse pass and the refine guards
    val tiny = 8 * 4 + 2 * (6 + 4)
    assertEquals(
      Correlation.TooShort(tiny, tiny + 2 * m),
      LoggeRythmPcmAligner.correlate(frames(source, 0, tiny + 2 * m), 2, candidate.copyOf(tiny), 1, m, params),
    )
    // one more frame is enough to run
    val small = LoggeRythmPcmAligner.correlate(frames(source, 0, tiny + 1 + 2 * m), 2, candidate.copyOf(tiny + 1), 1, m, params)
    assertTrue(small.toString(), small !is Correlation.TooShort)
    // malformed inputs and inconsistent params are bugs and throw
    assertThrows(IllegalArgumentException::class.java) {
      LoggeRythmPcmAligner.correlate(ShortArray(3), 2, candidate, 1, m, params)
    }
    assertThrows(IllegalArgumentException::class.java) {
      LoggeRythmPcmAligner.correlate(reference(source, 0), 2, candidate, 1, m + 1, params)
    }
    assertThrows(IllegalArgumentException::class.java) { params.copy(decimation = 0) }
    assertThrows(IllegalArgumentException::class.java) { params.copy(minPeakPermille = 1_001) }
  }

  @Test
  fun correlateFullSizeWindowAt44100IsFast() {
    val source = stereoSource(w + 4 * m + 100, seed = 17)
    val reference = reference(source, m)
    val candidate = processedCandidate(source, m, 250)
    LoggeRythmPcmAligner.correlate(reference, 2, candidate, 1, m, params) // JIT warm-up
    val started = System.nanoTime()
    val result = LoggeRythmPcmAligner.correlate(reference, 2, candidate, 1, m, params)
    val elapsedMs = (System.nanoTime() - started) / 1_000_000
    assertEquals(250, (result as Correlation.Match).lagFrames)
    assertTrue("correlate took $elapsedMs ms", elapsedMs < 200)
  }

  private fun frames(source: ShortArray, startFrame: Int, count: Int): ShortArray =
    source.copyOfRange(startFrame * 2, (startFrame + count) * 2)
}
