package top.logge.loggerythm.player

import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Frame alignment on decoded PCM. [exactMatchLag] is for same-file, same-decoder content (Smart
 * handoff deck -> primary): there the right lag reproduces the samples bit for bit, so anything
 * short of one unique bit-identical overlap is a typed failure, never a best guess.
 * [correlate] is for content that is the same music but never bit-identical (the DJ clip against
 * the primary's own decode): a gain-invariant normalized cross-correlation.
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

  /**
   * Thresholds of [correlate]. [toleranceFrames] is not used by [correlate] itself; it travels with
   * the params so the caller judges a [Correlation.Match] lag with the same set.
   */
  data class CorrelationParams(
    val decimation: Int,
    val refineFrames: Int,
    val toleranceFrames: Int,
    val neighbourhoodFrames: Int,
    val minPeakPermille: Int,
    val minMarginPermille: Int,
    val silenceRms: Int,
  ) {
    init {
      require(decimation >= 1) { "decimation must be >= 1, was $decimation" }
      require(refineFrames >= 0) { "refineFrames must be >= 0, was $refineFrames" }
      require(toleranceFrames >= 0) { "toleranceFrames must be >= 0, was $toleranceFrames" }
      require(neighbourhoodFrames >= 0) { "neighbourhoodFrames must be >= 0, was $neighbourhoodFrames" }
      require(minPeakPermille in 0..1000) { "minPeakPermille must be in 0..1000, was $minPeakPermille" }
      require(minMarginPermille in 0..1000) { "minMarginPermille must be in 0..1000, was $minMarginPermille" }
      require(silenceRms >= 0) { "silenceRms must be >= 0, was $silenceRms" }
    }
  }

  /** Result of [correlate]. Lags: candidate[i] carries the content of reference[i + maxLag + lagFrames]. */
  sealed interface Correlation {
    /** One clear peak inside [-maxLag, maxLag]. */
    data class Match(val lagFrames: Int, val peakPermille: Int, val runnerUpPermille: Int) : Correlation

    /**
     * A strong peak, but another lag correlates almost as well (tonal or repetitive content).
     * [zeroAmongBest]: lag 0 (within one decimation step) is among the best lags.
     */
    data class Ambiguous(
      val lagFrames: Int,
      val peakPermille: Int,
      val runnerUpPermille: Int,
      val zeroAmongBest: Boolean,
    ) : Correlation

    /**
     * No lag inside [-maxLag, maxLag] correlates well enough. [edge]: a strong, unique peak exists
     * just outside that range (within refineFrames + decimation), so the true lag is beyond it.
     */
    data class NoMatch(val peakPermille: Int, val edge: Boolean) : Correlation

    /** Either input is too quiet to align (RMS in int16 units, DC removed). */
    data class Quiet(val candidateRms: Int, val referenceRms: Int) : Correlation

    /** The inputs do not have the shape [correlate] needs (a caller bug). */
    data class TooShort(val candidateFrames: Int, val referenceFrames: Int) : Correlation
  }

  /** The coarse candidate window must keep at least this many decimated frames. */
  private const val MIN_COARSE_FRAMES = 8

  /**
   * Finds the lag L in [-maxLagFrames, maxLagFrames] at which [candidate] (W frames) carries the
   * same content as [reference] (exactly W + 2 * maxLagFrames frames): candidate[i] ~
   * reference[i + maxLagFrames + L]. Each input is downmixed to mono with its own channel count
   * and its DC removed; both are pre-whitened by a first difference, so the normalized
   * correlation ignores gain, DC and most spectral tilt.
   *
   * A coarse pass on box-filtered, [CorrelationParams.decimation]-times decimated signals locates
   * the best lag, the best competing local maximum and the lag-0 region; each is then measured at
   * full rate (the coarse values underrate a peak that falls between two coarse lags). The edges
   * of the candidate are left out by a guard of `refineFrames + decimation` frames, so lags a few
   * frames beyond +-maxLag are measurable too: a strong peak there is [Correlation.NoMatch] with
   * `edge = true`, not a clamped wrong match.
   */
  fun correlate(
    reference: ShortArray,
    referenceChannels: Int,
    candidate: ShortArray,
    candidateChannels: Int,
    maxLagFrames: Int,
    params: CorrelationParams,
  ): Correlation {
    require(referenceChannels >= 1) { "correlate: reference has $referenceChannels channels" }
    require(candidateChannels >= 1) { "correlate: candidate has $candidateChannels channels" }
    require(reference.size % referenceChannels == 0) {
      "correlate: reference of ${reference.size} samples is not whole $referenceChannels-channel frames"
    }
    require(candidate.size % candidateChannels == 0) {
      "correlate: candidate of ${candidate.size} samples is not whole $candidateChannels-channel frames"
    }
    val d = params.decimation
    val m = maxLagFrames
    require(m >= d && m % d == 0) { "correlate: maxLagFrames $m must be a positive multiple of decimation $d" }
    val md = m / d
    val neighbourhood = ceil(params.neighbourhoodFrames.toDouble() / d).toInt()
    require(neighbourhood <= md) {
      "correlate: neighbourhood of ${params.neighbourhoodFrames} frames leaves no competing lag within +-$m"
    }

    val w = candidate.size / candidateChannels
    val referenceFrames = reference.size / referenceChannels
    val guard = params.refineFrames + d
    if (w < MIN_COARSE_FRAMES * d + 2 * guard + 1 || referenceFrames != w + 2 * m) {
      return Correlation.TooShort(w, referenceFrames)
    }

    val x = monoWithoutDc(candidate, candidateChannels)
    val y = monoWithoutDc(reference, referenceChannels)
    val candidateRms = rms(x)
    val referenceRms = rms(y)
    if (candidateRms < params.silenceRms || referenceRms < params.silenceRms) {
      return Correlation.Quiet(candidateRms.roundToInt(), referenceRms.roundToInt())
    }

    // Coarse pass. Decimated diff index j pairs with reference diff index j + l, l = coarse lag
    // from the reference start (full-rate lag L = l * d - m). l runs one step beyond [0, 2 md] on
    // both sides, so candidate diffs 1..wd-3 are used.
    val dx = firstDifference(boxDecimate(x, d))
    val dy = firstDifference(boxDecimate(y, d))
    val wd = w / d
    val coarse = normalizedCorrelation(dx, dy, firstIndex = 1, lastIndex = wd - 3, offsetFrom = -1, offsetTo = 2 * md + 1)
    fun fullRateLagOf(coarseIndex: Int): Int = (coarseIndex - 1) * d - m
    val best = argmax(coarse, 0, coarse.size - 1)
    // Strongest competitor: the best coarse local maximum outside the peak's neighbourhood (or,
    // without one, the best far lag, which only makes the margin smaller).
    var runnerUp = -1
    var runnerUpIsPeak = false
    for (i in coarse.indices) {
      if (abs(i - best) <= neighbourhood) continue
      val localMax = (i == 0 || coarse[i] > coarse[i - 1]) && (i == coarse.size - 1 || coarse[i] >= coarse[i + 1])
      if (localMax && (!runnerUpIsPeak || coarse[i] > coarse[runnerUp])) {
        runnerUp = i
        runnerUpIsPeak = true
      } else if (!runnerUpIsPeak && (runnerUp < 0 || coarse[i] > coarse[runnerUp])) {
        runnerUp = i
      }
    }
    check(runnerUp >= 0) { "correlate: no competing lag outside the neighbourhood of $best" }

    // Full-rate measurements of the located lags. Diff index i pairs with reference diff index
    // i + m + L; candidate diffs guard..w-2-guard allow L in [-m - guard, m + guard].
    val fx = firstDifference(x)
    val fy = firstDifference(y)
    val full = FullRate(fx, fy, firstIndex = guard, lastIndex = w - 2 - guard, shift = m, maxAbsLag = m + guard)
    val bestCenter = fullRateLagOf(best)
    val peakLag = full.argmaxIn(bestCenter - params.refineFrames, bestCenter + params.refineFrames)
    val peak = full.rho(peakLag)
    val runnerUpCenter = fullRateLagOf(runnerUp)
    val runnerUpRho = full.maxIn(runnerUpCenter - d / 2, runnerUpCenter + d / 2)
    val zeroRho = full.maxIn(-d, d)

    val peakPermille = permille(peak)
    val runnerUpPermille = permille(runnerUpRho)
    val zeroAmongBest = permille(zeroRho) >= peakPermille - params.minMarginPermille
    // A weak peak says nothing about where the lag is; a non-unique one is ambiguous wherever it
    // sits; only a strong, unique peak beyond +-maxLag is an edge.
    return when {
      peakPermille < params.minPeakPermille -> Correlation.NoMatch(peakPermille, edge = false)
      peakPermille - runnerUpPermille < params.minMarginPermille ->
        Correlation.Ambiguous(peakLag, peakPermille, runnerUpPermille, zeroAmongBest)
      abs(peakLag) > m -> Correlation.NoMatch(peakPermille, edge = true)
      else -> Correlation.Match(peakLag, peakPermille, runnerUpPermille)
    }
  }

  /** Normalized correlation of the diffed full-rate signals at full-rate lags. */
  private class FullRate(
    private val fx: DoubleArray,
    private val fy: DoubleArray,
    private val firstIndex: Int,
    private val lastIndex: Int,
    private val shift: Int,
    private val maxAbsLag: Int,
  ) {
    private val xEnergy = energy(fx, firstIndex, lastIndex)
    private val yPrefix = squaredPrefix(fy)

    fun rho(lag: Int): Double {
      check(lag in -maxAbsLag..maxAbsLag) { "correlate: full-rate lag $lag outside +-$maxAbsLag" }
      val offset = shift + lag
      var dot = 0.0
      for (i in firstIndex..lastIndex) dot += fx[i] * fy[i + offset]
      val yEnergy = yPrefix[lastIndex + offset + 1] - yPrefix[firstIndex + offset]
      return normalize(dot, xEnergy, yEnergy)
    }

    fun argmaxIn(from: Int, to: Int): Int {
      var bestLag = clamp(from)
      var bestRho = Double.NEGATIVE_INFINITY
      for (lag in clamp(from)..clamp(to)) {
        val r = rho(lag)
        if (r > bestRho) {
          bestRho = r
          bestLag = lag
        }
      }
      return bestLag
    }

    fun maxIn(from: Int, to: Int): Double = rho(argmaxIn(from, to))

    private fun clamp(lag: Int) = lag.coerceIn(-maxAbsLag, maxAbsLag)
  }

  private fun monoWithoutDc(samples: ShortArray, channels: Int): DoubleArray {
    val frames = samples.size / channels
    val out = DoubleArray(frames)
    var sum = 0.0
    for (f in 0 until frames) {
      var s = 0
      for (c in 0 until channels) s += samples[f * channels + c]
      val v = s.toDouble() / channels
      out[f] = v
      sum += v
    }
    val mean = sum / frames
    for (f in 0 until frames) out[f] -= mean
    return out
  }

  private fun rms(x: DoubleArray): Double = sqrt(energy(x, 0, x.size - 1) / x.size)

  private fun boxDecimate(x: DoubleArray, d: Int): DoubleArray {
    val out = DoubleArray(x.size / d)
    for (j in out.indices) {
      var s = 0.0
      for (k in 0 until d) s += x[j * d + k]
      out[j] = s / d
    }
    return out
  }

  private fun firstDifference(x: DoubleArray): DoubleArray = DoubleArray(x.size - 1) { x[it + 1] - x[it] }

  /** rho[l - offsetFrom] = normalized sum over j in [firstIndex, lastIndex] of x[j] * y[j + l]. */
  private fun normalizedCorrelation(
    x: DoubleArray,
    y: DoubleArray,
    firstIndex: Int,
    lastIndex: Int,
    offsetFrom: Int,
    offsetTo: Int,
  ): DoubleArray {
    check(firstIndex + offsetFrom >= 0 && lastIndex + offsetTo < y.size && lastIndex < x.size) {
      "correlate: window $firstIndex..$lastIndex with offsets $offsetFrom..$offsetTo exceeds ${x.size}/${y.size}"
    }
    val xEnergy = energy(x, firstIndex, lastIndex)
    val yPrefix = squaredPrefix(y)
    return DoubleArray(offsetTo - offsetFrom + 1) { k ->
      val l = offsetFrom + k
      var dot = 0.0
      for (j in firstIndex..lastIndex) dot += x[j] * y[j + l]
      normalize(dot, xEnergy, yPrefix[lastIndex + l + 1] - yPrefix[firstIndex + l])
    }
  }

  private fun energy(x: DoubleArray, first: Int, last: Int): Double {
    var e = 0.0
    for (i in first..last) e += x[i] * x[i]
    return e
  }

  private fun squaredPrefix(y: DoubleArray): DoubleArray {
    val prefix = DoubleArray(y.size + 1)
    for (i in y.indices) prefix[i + 1] = prefix[i] + y[i] * y[i]
    return prefix
  }

  /** Zero energy on either side means there is nothing to correlate: rho 0. */
  private fun normalize(dot: Double, xEnergy: Double, yEnergy: Double): Double {
    val denominator = sqrt(xEnergy * yEnergy)
    return if (denominator > 0.0) dot / denominator else 0.0
  }

  private fun argmax(values: DoubleArray, from: Int, to: Int): Int {
    var best = from
    for (i in from..to) if (values[i] > values[best]) best = i
    return best
  }

  private fun permille(rho: Double): Int = (rho * 1000).roundToInt().coerceIn(-1000, 1000)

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
