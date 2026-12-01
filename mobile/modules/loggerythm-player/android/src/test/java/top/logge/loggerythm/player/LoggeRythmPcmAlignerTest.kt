package top.logge.loggerythm.player

import kotlin.math.PI
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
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

  private fun frames(source: ShortArray, startFrame: Int, count: Int): ShortArray =
    source.copyOfRange(startFrame * 2, (startFrame + count) * 2)
}
