package top.logge.loggerythm.player

/**
 * Frame alignment on decoded PCM. [exactMatchLag] is for same-file, same-decoder content (Smart
 * handoff deck -> primary): there the right lag reproduces the samples bit for bit, so anything
 * short of one unique bit-identical overlap is a typed failure, never a best guess.
 */
internal object LoggeRythmPcmAligner {
  /** Cap on collected lags; two already prove ambiguity, a few more help the log. */
  private const val MAX_REPORTED_LAGS = 4

  sealed interface ExactMatch {
    /** candidate[c] == reference[c + lagFrames] for every overlapping frame. */
    data class Match(val lagFrames: Int, val overlapFrames: Int) : ExactMatch

    /** No lag in [-maxLagFrames, maxLagFrames] gives a bit-identical overlap. */
    data class NoMatch(val maxLagFrames: Int, val minOverlapFrames: Int) : ExactMatch

    /**
     * More than one lag matches (periodic content), or the matching overlap is digital silence,
     * which cannot tell lags apart. [lagsFrames] holds the first few matching lags.
     */
    data class Ambiguous(val lagsFrames: List<Int>, val silentOverlap: Boolean) : ExactMatch

    /** The inputs cannot overlap by [minOverlapFrames] at any lag. */
    data class TooShort(val referenceFrames: Int, val candidateFrames: Int, val minOverlapFrames: Int) : ExactMatch
  }

  /**
   * Searches lags in [-maxLagFrames, maxLagFrames] for which the interleaved int16 [candidate]
   * equals [reference] shifted by the lag over at least [minOverlapFrames] frames.
   */
  fun exactMatchLag(
    reference: ShortArray,
    candidate: ShortArray,
    channelCount: Int,
    maxLagFrames: Int,
    minOverlapFrames: Int,
  ): ExactMatch {
    require(channelCount == 1 || channelCount == 2) { "exactMatchLag takes mono or stereo, got $channelCount channels" }
    require(reference.size % channelCount == 0) { "Reference of ${reference.size} samples is not whole $channelCount-channel frames" }
    require(candidate.size % channelCount == 0) { "Candidate of ${candidate.size} samples is not whole $channelCount-channel frames" }
    require(maxLagFrames >= 0) { "maxLagFrames must be >= 0, was $maxLagFrames" }
    require(minOverlapFrames > 0) { "minOverlapFrames must be > 0, was $minOverlapFrames" }
    val referenceFrames = reference.size / channelCount
    val candidateFrames = candidate.size / channelCount
    if (referenceFrames < minOverlapFrames || candidateFrames < minOverlapFrames) {
      return ExactMatch.TooShort(referenceFrames, candidateFrames, minOverlapFrames)
    }

    val lags = ArrayList<Int>()
    var matchOverlap = 0
    var silent = false
    for (lag in -maxLagFrames..maxLagFrames) {
      // Overlap: candidate frames c with 0 <= c + lag < referenceFrames.
      val first = maxOf(0, -lag)
      val end = minOf(candidateFrames, referenceFrames - lag)
      val overlap = end - first
      if (overlap < minOverlapFrames) continue
      if (!matchesAt(reference, candidate, channelCount, lag, first, end)) continue
      lags += lag
      matchOverlap = overlap
      if (isSilent(candidate, first * channelCount, end * channelCount)) silent = true
      if (lags.size >= MAX_REPORTED_LAGS) break
    }
    return when {
      lags.isEmpty() -> ExactMatch.NoMatch(maxLagFrames, minOverlapFrames)
      lags.size == 1 && !silent -> ExactMatch.Match(lags[0], matchOverlap)
      else -> ExactMatch.Ambiguous(lags.toList(), silent)
    }
  }

  private fun matchesAt(
    reference: ShortArray,
    candidate: ShortArray,
    channelCount: Int,
    lag: Int,
    firstFrame: Int,
    endFrame: Int,
  ): Boolean {
    val shift = lag * channelCount
    for (i in firstFrame * channelCount until endFrame * channelCount) {
      if (candidate[i] != reference[i + shift]) return false
    }
    return true
  }

  private fun isSilent(samples: ShortArray, from: Int, to: Int): Boolean {
    for (i in from until to) if (samples[i].toInt() != 0) return false
    return true
  }
}
