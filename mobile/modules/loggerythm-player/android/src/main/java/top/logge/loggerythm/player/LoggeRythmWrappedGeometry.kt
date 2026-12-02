package top.logge.loggerythm.player

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Hörjahr geometry (spec §4–§5) — pure Kotlin, no android.* imports, so every formula is covered
 * by JVM parity tests that share their vectors with the web `geometry.ts`.
 *
 * All lengths are in output pixels; callers pass `u = width / 1080`.
 */

internal data class WRect(val x: Double, val y: Double, val w: Double, val h: Double) {
  val right: Double get() = x + w
  val bottom: Double get() = y + h
  val cx: Double get() = x + w / 2
  val cy: Double get() = y + h / 2
  fun inset(d: Double) = WRect(x + d, y + d, w - 2 * d, h - 2 * d)
}

internal data class WPoint(val x: Double, val y: Double)

internal data class WSegment(val a: WPoint, val b: WPoint)

/** One cubic Bézier piece: start, two control points, end. */
internal data class WCubic(val p0: WPoint, val c1: WPoint, val c2: WPoint, val p1: WPoint)

internal data class WFrameGrid(val width: Double, val height: Double, val u: Double, val margin: Double, val box: WRect, val art: WRect)

internal data class WStratum(val dayIndex: Int, val y: Double, val h: Double, val active: Boolean)

internal object LoggeRythmWrappedGeometry {
  // ---------------------------------------------------------------- easing / timeline (§4.5, §4.6)

  fun clamp01(v: Double): Double = if (v < 0.0) 0.0 else if (v > 1.0) 1.0 else v

  /** Layer progress of window [a, b] at exhibit progress p. */
  fun layer(p: Double, a: Double, b: Double): Double = if (b <= a) (if (p >= a) 1.0 else 0.0) else clamp01((p - a) / (b - a))

  /** CSS cubic-bezier(x1, y1, x2, y2) evaluated at time t (Newton + bisection on x). */
  fun cubicBezier(x1: Double, y1: Double, x2: Double, y2: Double, t: Double): Double {
    val tt = clamp01(t)
    if (tt == 0.0 || tt == 1.0) return tt
    fun bx(s: Double) = 3 * (1 - s) * (1 - s) * s * x1 + 3 * (1 - s) * s * s * x2 + s * s * s
    fun by(s: Double) = 3 * (1 - s) * (1 - s) * s * y1 + 3 * (1 - s) * s * s * y2 + s * s * s
    fun dbx(s: Double) = 3 * (1 - s) * (1 - s) * x1 + 6 * (1 - s) * s * (x2 - x1) + 3 * s * s * (1 - x2)
    var s = tt
    repeat(8) {
      val d = dbx(s)
      if (abs(d) < 1e-6) return@repeat
      s -= (bx(s) - tt) / d
    }
    if (s !in 0.0..1.0 || abs(bx(s) - tt) > 1e-5) {
      var lo = 0.0
      var hi = 1.0
      s = tt
      repeat(40) {
        if (bx(s) < tt) lo = s else hi = s
        s = (lo + hi) / 2
      }
    }
    return by(s)
  }

  fun settle(t: Double): Double = cubicBezier(0.16, 1.0, 0.3, 1.0, t)

  fun dissolve(t: Double): Double = cubicBezier(0.4, 0.0, 1.0, 1.0, t)

  fun beatMs(bpm: Double): Double {
    require(bpm in 40.0..220.0) { "wrapped.tempo_clock.bpm: out of range ($bpm)" }
    return 60_000.0 / bpm
  }

  fun quantizeToBeat(ms: Double, bpm: Double): Long {
    val beat = beatMs(bpm)
    return Math.round(ceil(ms / beat - 1e-9) * beat)
  }

  /** p of frame i of n (§4.6): p_i = (i + 1) / n. */
  fun frameProgress(index: Int, count: Int): Double = (index + 1).toDouble() / count

  fun fract(v: Double): Double = v - floor(v)

  /** The shader-style hash used for jitter and melt thresholds: fract(sin(x)·43758.5453). */
  fun hash(x: Double): Double = fract(sin(x) * 43758.5453)

  fun isLeapYear(year: Int): Boolean = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0

  /** Zero-based day of the year (no java.time: minSdk is 24). Rejects impossible dates loudly. */
  fun dayIndex(year: Int, month: Int, day: Int): Int {
    val lengths = intArrayOf(31, if (isLeapYear(year)) 29 else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)
    require(month in 1..12 && day in 1..lengths[month - 1]) { "wrapped.date: impossible date $year-$month-$day" }
    var index = day - 1
    for (m in 0 until month - 1) index += lengths[m]
    return index
  }

  private val ISO_DAY = Regex("^(\\d{4})-(\\d{2})-(\\d{2})")

  /** Zero-based day of [iso] within [year]; null when the date lies in another year. */
  fun dayIndexIn(iso: String, year: Int): Int? {
    val match = ISO_DAY.find(iso) ?: throw IllegalArgumentException("wrapped.date: not an ISO date ($iso)")
    val (y, m, d) = match.destructured
    if (y.toInt() != year) return null
    return dayIndex(y.toInt(), m.toInt(), d.toInt())
  }

  // ---------------------------------------------------------------- frame grid (§4.1)

  private val MARGIN = mapOf("story" to 0.06, "quadrat" to 0.07, "hochformat" to 0.07, "a4" to 0.08)
  private val ART_SHARE = mapOf("story" to 0.56, "quadrat" to 0.58, "hochformat" to 0.58, "a4" to 0.56)

  fun frameGrid(format: String, width: Double, height: Double): WFrameGrid {
    val marginShare = MARGIN[format] ?: throw IllegalArgumentException("wrapped.options.format: unknown format $format")
    val u = width / 1080.0
    val margin = marginShare * width
    val inset = margin + 24 * u
    val box = WRect(inset, inset, width - 2 * inset, height - 2 * inset)
    val art = WRect(box.x, box.y + 72 * u, box.w, box.h * ART_SHARE.getValue(format))
    return WFrameGrid(width, height, u, margin, box, art)
  }

  // ---------------------------------------------------------------- 01 Signatur spiral

  fun spiralPoint(dayIndex: Int, minuteOfDay: Int, daysInYear: Int, j: Int, cx: Double, cy: Double, radius: Double): WPoint {
    val t = (dayIndex + minuteOfDay / 1440.0 + 0.5) / daysInYear
    var r = radius * sqrt(t)
    r += (hash(j * 12.9898) - 0.5) * 0.008 * radius
    val theta = 2 * PI * minuteOfDay / 1440.0 - PI / 2
    return WPoint(cx + r * cos(theta), cy + r * sin(theta))
  }

  // ---------------------------------------------------------------- 05 Jahresuhr

  /** Radius of month ring m (0 = January, innermost). */
  fun ringRadius(month0: Int, inner: Double, outer: Double): Double = inner + (outer - inner) * (month0 + 0.5) / 12.0

  fun ringMaxThickness(inner: Double, outer: Double): Double = 0.86 * (outer - inner) / 12.0

  private val HOUR_GAP = 0.6 * PI / 180.0

  /** Start angle (radians) and sweep of hour h's arc, the 0.6° gap split evenly at both ends. */
  fun hourArc(hour: Int): Pair<Double, Double> {
    val start = -PI / 2 + 2 * PI * hour / 24.0
    return Pair(start + HOUR_GAP / 2, 2 * PI / 24.0 - HOUR_GAP)
  }

  fun minuteAngle(minuteOfDay: Int): Double = -PI / 2 + 2 * PI * minuteOfDay / 1440.0

  // ---------------------------------------------------------------- 06 Webteppich

  fun rugWeeks(daysInYear: Int, jan1Weekday: Int): Int = (daysInYear - 1 + jan1Weekday) / 7 + 1

  fun rugCell(dayIndex: Int, jan1Weekday: Int, grid: WRect, weeks: Int): WRect {
    val cw = grid.w / weeks
    val ch = grid.h / 7
    val col = (dayIndex + jan1Weekday) / 7
    val row = (dayIndex + jan1Weekday) % 7
    return WRect(grid.x + col * cw, grid.y + row * ch, cw, ch)
  }

  /** Stitch count n = 1 + round(4·sqrt(sec/max)). */
  fun stitchCount(sec: Int, maxSec: Int): Int = if (sec <= 0 || maxSec <= 0) 0 else 1 + Math.round(4 * sqrt(sec.toDouble() / maxSec)).toInt()

  // ---------------------------------------------------------------- 04 Bohrkern

  /**
   * One stratum per calendar day, stacked from [top] over [height]. Spec: an inactive day is a
   * 1.5u seam. Small formats (Quadrat, sparse Hochformat) cannot fit hundreds of 1.5u seams, which
   * would leave a negative height for the active strata, so seams shrink until they take at most
   * half of the core (same rule as web `painters/bohrkern.ts`).
   *
   * A day is inactive (a seam) when it has no plays, not when it has no seconds: the server can
   * send plays > 0 with sec 0 when none of the day's plays has a duration. Such a day is active
   * and gets height usable·0/listening_sec = 0, exactly as on web.
   */
  fun coreStrata(dayPlays: IntArray, daySecs: IntArray, listeningSec: Int, top: Double, height: Double, u: Double): List<WStratum> {
    if (dayPlays.size != daySecs.size) {
      throw IllegalArgumentException("wrapped.bohrkern: ${dayPlays.size} play counts for ${daySecs.size} days")
    }
    if (!(listeningSec > 0)) throw IllegalStateException("wrapped.bohrkern: no listening time (listening_sec $listeningSec)")
    val inactive = dayPlays.count { it == 0 }
    val seam = if (inactive > 0) min(1.5 * u, 0.5 * height / inactive) else 1.5 * u
    val usable = height - seam * inactive
    if (!(usable > 0)) {
      throw IllegalStateException("wrapped.bohrkern: no room for active days (core ${height}px, $inactive seams)")
    }
    var y = top
    return daySecs.mapIndexed { day, sec ->
      if (dayPlays[day] == 0) {
        WStratum(day, y, seam, false).also { y += seam }
      } else {
        val h = usable * sec / listeningSec
        WStratum(day, y, h, true).also { y += h }
      }
    }
  }

  // ---------------------------------------------------------------- 07 Jahresfries

  fun friesColsRows(format: String): Pair<Int, Int> = when (format) {
    "story", "a4" -> Pair(3, 4)
    "quadrat", "hochformat" -> Pair(4, 3)
    else -> throw IllegalArgumentException("wrapped.options.format: unknown format $format")
  }

  fun friesCells(format: String, art: WRect, u: Double): List<WRect> {
    val (cols, rows) = friesColsRows(format)
    val gap = 12 * u
    val cw = (art.w - (cols - 1) * gap) / cols
    val ch = (art.h - (rows - 1) * gap) / rows
    return (0 until 12).map { i ->
      val col = i % cols
      val row = i / cols
      WRect(art.x + col * (cw + gap), art.y + row * (ch + gap), cw, ch)
    }
  }

  /** The panel inside a cell: bottom-aligned above the 40u caption band. */
  fun friesPanel(cell: WRect, u: Double, sec: Int, maxSec: Int): WRect {
    val band = 40 * u
    val ratio = if (maxSec > 0) sec.toDouble() / maxSec else 0.0
    val h = (cell.h - band) * (0.35 + 0.65 * ratio)
    return WRect(cell.x, cell.bottom - band - h, cell.w, h)
  }

  // ---------------------------------------------------------------- 08 Fluss (Catmull–Rom → Bézier)

  fun catmullRom(points: List<WPoint>): List<WCubic> {
    if (points.size < 2) return emptyList()
    fun p(i: Int) = points[i.coerceIn(0, points.size - 1)]
    return (0 until points.size - 1).map { i ->
      val p0 = p(i - 1)
      val p1 = p(i)
      val p2 = p(i + 1)
      val p3 = p(i + 2)
      WCubic(
        p1,
        WPoint(p1.x + (p2.x - p0.x) / 6, p1.y + (p2.y - p0.y) / 6),
        WPoint(p2.x - (p3.x - p1.x) / 6, p2.y - (p3.y - p1.y) / 6),
        p2,
      )
    }
  }

  fun flussX(month0: Int, art: WRect): Double = art.x + art.w * month0 / 11.0

  /** Maps a stream value onto A's middle 80 %, inverted (larger values higher). */
  fun flussY(value: Double, yMin: Double, yMax: Double, art: WRect): Double {
    val span = yMax - yMin
    val t = if (span > 0) (value - yMin) / span else 0.5
    return art.y + 0.1 * art.h + 0.8 * art.h * (1 - t)
  }

  // ---------------------------------------------------------------- 03 Pigment (squarified treemap)

  fun squarify(values: List<Double>, rect: WRect): List<WRect> {
    require(values.isNotEmpty()) { "wrapped.pigment.tiles: treemap needs at least one value" }
    val total = values.sum()
    require(total > 0) { "wrapped.pigment.tiles: treemap values must sum to more than 0" }
    val scaled = values.map { it * rect.w * rect.h / total }
    val out = arrayOfNulls<WRect>(values.size)
    var r = rect
    var i = 0
    fun worst(row: List<Int>, side: Double): Double {
      val s = row.sumOf { scaled[it] }
      if (s <= 0 || side <= 0) return Double.MAX_VALUE
      val mx = row.maxOf { scaled[it] }
      val mn = row.minOf { scaled[it] }
      return max(side * side * mx / (s * s), s * s / (side * side * max(mn, 1e-12)))
    }
    while (i < values.size) {
      val side = min(r.w, r.h)
      val row = mutableListOf(i)
      var j = i + 1
      while (j < values.size && worst(row + j, side) <= worst(row, side)) {
        row += j
        j += 1
      }
      val rowSum = row.sumOf { scaled[it] }
      if (r.w >= r.h) {
        val colW = if (r.h > 0) rowSum / r.h else 0.0
        var y = r.y
        for (k in row) {
          val h = if (colW > 0) scaled[k] / colW else 0.0
          out[k] = WRect(r.x, y, colW, h)
          y += h
        }
        r = WRect(r.x + colW, r.y, r.w - colW, r.h)
      } else {
        val rowH = if (r.w > 0) rowSum / r.w else 0.0
        var x = r.x
        for (k in row) {
          val w = if (rowH > 0) scaled[k] / rowH else 0.0
          out[k] = WRect(x, r.y, w, rowH)
          x += w
        }
        r = WRect(r.x, r.y + rowH, r.w, r.h - rowH)
      }
      i = j
    }
    return out.map { it!! }
  }

  // ---------------------------------------------------------------- 12 Relief (marching squares)

  /**
   * Iso-line segments at [level] over a grid of cell-centre values (`values[row][col]`, null =
   * unmeasured). A square with any null corner emits nothing. Saddles are resolved by the centre
   * average. [xAt]/[yAt] give the centre coordinate of a column/row.
   */
  fun marchingSquares(values: List<Array<Double?>>, level: Double, xAt: (Int) -> Double, yAt: (Int) -> Double): List<WSegment> {
    val out = mutableListOf<WSegment>()
    for (r in 0 until values.size - 1) {
      val cols = values[r].size
      for (c in 0 until cols - 1) {
        val tl = values[r][c] ?: continue
        val tr = values[r][c + 1] ?: continue
        val br = values[r + 1][c + 1] ?: continue
        val bl = values[r + 1][c] ?: continue
        val idx = (if (tl >= level) 8 else 0) or (if (tr >= level) 4 else 0) or (if (br >= level) 2 else 0) or (if (bl >= level) 1 else 0)
        if (idx == 0 || idx == 15) continue
        val x0 = xAt(c)
        val x1 = xAt(c + 1)
        val y0 = yAt(r)
        val y1 = yAt(r + 1)
        fun lerp(a: Double, b: Double) = if (b == a) 0.5 else (level - a) / (b - a)
        val top = WPoint(x0 + (x1 - x0) * lerp(tl, tr), y0)
        val right = WPoint(x1, y0 + (y1 - y0) * lerp(tr, br))
        val bottom = WPoint(x0 + (x1 - x0) * lerp(bl, br), y1)
        val left = WPoint(x0, y0 + (y1 - y0) * lerp(tl, bl))
        val centreHigh = (tl + tr + br + bl) / 4 >= level
        when (idx) {
          1, 14 -> out += WSegment(left, bottom)
          2, 13 -> out += WSegment(bottom, right)
          3, 12 -> out += WSegment(left, right)
          4, 11 -> out += WSegment(top, right)
          6, 9 -> out += WSegment(top, bottom)
          7, 8 -> out += WSegment(left, top)
          5 -> if (centreHigh) {
            out += WSegment(left, top)
            out += WSegment(bottom, right)
          } else {
            out += WSegment(top, right)
            out += WSegment(left, bottom)
          }
          10 -> if (centreHigh) {
            out += WSegment(top, right)
            out += WSegment(left, bottom)
          } else {
            out += WSegment(left, top)
            out += WSegment(bottom, right)
          }
        }
      }
    }
    return out
  }

  /** Contour levels every 5 BPM strictly inside [min, max]. */
  fun contourLevels(minBpm: Int, maxBpm: Int): List<Double> {
    val first = (minBpm / 5 + 1) * 5
    return generateSequence(first) { it + 5 }.takeWhile { it < maxBpm }.map { it.toDouble() }.toList()
  }

  // ---------------------------------------------------------------- 13 Rillenbild

  fun grooveRadius(day: Double, daysInYear: Int, rd: Double): Double = 0.74 * rd + 0.24 * rd * day / daysInYear

  fun grooveAngle(day: Double, daysInYear: Int): Double = -PI / 2 + 2 * PI * 12 * day / daysInYear

  fun notchLength(plays: Int, rd: Double): Double = 0.012 * rd * min(plays, 8)

  /**
   * Die Fünf step order (mirrored in `exhibitionModel.ts` and the web timeline): with the guess,
   * step 0 is the guess board and steps 1..n−1 count down #n … #2 (#1 is the Ohrwurm's reveal);
   * without it, steps 0..n−1 count down #n … #1.
   */
  fun fuenfIsGuessBoard(withGuess: Boolean, step: Int): Boolean = withGuess && step == 0

  /** Rank shown at countdown [step]; throws for the guess board or a step outside the chapter. */
  fun fuenfRankAtStep(entryCount: Int, withGuess: Boolean, step: Int): Int {
    val first = if (withGuess) 1 else 0
    require(step in first until entryCount) {
      if (fuenfIsGuessBoard(withGuess, step)) "Die Fünf step $step is the guess board, not a countdown step"
      else "Die Fünf has no countdown step $step ($entryCount entries)"
    }
    return entryCount - step + first
  }

  /** Guess board: three candidate squares in a row (a column when A is narrower than 900u). */
  fun guessCandidateRects(art: WRect, u: Double): List<WRect> {
    val side = 0.28 * art.w
    return if (art.w < 900 * u) {
      val gap = (art.h - 3 * side) / 4
      val x = art.x + (art.w - side) / 2
      (0 until 3).map { i -> WRect(x, art.y + gap + i * (side + gap), side, side) }
    } else {
      val gap = (art.w - 3 * side) / 4
      val y = art.y + (art.h - side) / 2 - 20 * u
      (0 until 3).map { i -> WRect(art.x + gap + i * (side + gap), y, side, side) }
    }
  }

  // ---------------------------------------------------------------- 11 Salon

  /** (cx in A.w, cy in A.h, side in min(A.w, A.h)) for ranks 1..9. */
  val SALON_TALL = listOf(
    Triple(.50, .45, .40), Triple(.17, .20, .26), Triple(.83, .22, .26), Triple(.16, .62, .22), Triple(.84, .66, .24),
    Triple(.38, .86, .20), Triple(.64, .88, .18), Triple(.40, .10, .16), Triple(.60, .11, .14),
  )
  val SALON_WIDE = listOf(
    Triple(.50, .48, .70), Triple(.16, .28, .40), Triple(.85, .30, .42), Triple(.15, .76, .36), Triple(.85, .76, .36),
    Triple(.33, .92, .16), Triple(.67, .92, .16), Triple(.33, .07, .12), Triple(.67, .07, .12),
  )

  fun salonSlot(rankIndex: Int, art: WRect): WRect {
    val table = if (art.w / art.h < 1.2) SALON_TALL else SALON_WIDE
    val (cx, cy, side) = table[rankIndex]
    val s = side * min(art.w, art.h)
    return WRect(art.x + cx * art.w - s / 2, art.y + cy * art.h - s / 2, s, s)
  }

  fun salonFrameSide(slotSide: Double, sec: Int, maxSec: Int, rank: Int): Double =
    if (rank == 1 || maxSec <= 0) slotSide else slotSide * (0.62 + 0.38 * sqrt(sec.toDouble() / maxSec))

  // ---------------------------------------------------------------- 15 Selbstporträt

  fun axisAngle(k: Int): Double = -PI / 2 + k * PI / 3

  /** Radius of an axis; a missing value draws at v = 50. */
  fun axisRadius(value: Int?, radius: Double): Double = radius * (0.18 + 0.82 * (value ?: 50) / 100.0)

  fun contourRadius(axisR: Double, j: Int, k: Int, seed: Long, radius: Double): Double =
    axisR * (1 - 0.022 * j) + sin(0.7 * j + 1.3 * k + (seed % 628) / 100.0) * 0.006 * radius

  // ---------------------------------------------------------------- colour matrices (4×5, offsets 0..255)

  /** Duotone: out = dark + (light − dark)·Y, Y = 0.2126R + 0.7152G + 0.0722B (Android ColorMatrix layout). */
  fun duotoneMatrix(dark: IntArray, light: IntArray): FloatArray {
    val m = FloatArray(20)
    for (c in 0 until 3) {
      val delta = (light[c] - dark[c]) / 255.0
      m[c * 5 + 0] = (delta * 0.2126).toFloat()
      m[c * 5 + 1] = (delta * 0.7152).toFloat()
      m[c * 5 + 2] = (delta * 0.0722).toFloat()
      m[c * 5 + 4] = dark[c].toFloat()
    }
    m[18] = 1f
    return m
  }

  private val DEVELOP_TINT = doubleArrayOf(1.0, 0.78, 0.55)

  /** Colour negative → positive: M(d) = (1 − d)·tint·invert + d·I. */
  fun developMatrix(d: Double): FloatArray {
    val m = FloatArray(20)
    for (c in 0 until 3) {
      val neg = -DEVELOP_TINT[c]
      m[c * 5 + c] = ((1 - d) * neg + d).toFloat()
      m[c * 5 + 4] = ((1 - d) * 255 * DEVELOP_TINT[c]).toFloat()
    }
    m[18] = 1f
    return m
  }

  // ---------------------------------------------------------------- colour helpers

  fun rgb(hex: String): IntArray {
    require(Regex("^#[0-9A-Fa-f]{6}$").matches(hex)) { "wrapped.colour: invalid hex $hex" }
    val v = hex.substring(1).toInt(16)
    return intArrayOf((v shr 16) and 0xFF, (v shr 8) and 0xFF, v and 0xFF)
  }

  fun hex(rgb: IntArray): String = String.format(java.util.Locale.ROOT, "#%02X%02X%02X", rgb[0], rgb[1], rgb[2])

  /** sRGB lerp a → b. */
  fun mix(a: String, b: String, t: Double): String {
    val x = rgb(a)
    val y = rgb(b)
    return hex(IntArray(3) { i -> Math.round(x[i] + (y[i] - x[i]) * clamp01(t)).toInt().coerceIn(0, 255) })
  }

  fun relativeLuminance(hex: String): Double {
    val c = rgb(hex).map { v ->
      val s = v / 255.0
      if (s <= 0.04045) s / 12.92 else ((s + 0.055) / 1.055).pow(2.4)
    }
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
  }

  fun contrast(a: String, b: String): Double {
    val la = relativeLuminance(a)
    val lb = relativeLuminance(b)
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)
  }

  const val INK_DARK = "#1A1815"
  const val INK_LIGHT = "#F1ECE3"

  /** Ink for text drawn on a pigment fill: whichever of the two inks has the higher contrast. */
  fun inkOn(fill: String): String = if (contrast(fill, INK_DARK) >= contrast(fill, INK_LIGHT)) INK_DARK else INK_LIGHT
}

/** Number/date formatting (§4.3) against the JS-supplied catalog. */
internal object LoggeRythmWrappedFormat {
  fun int(value: Long, locale: String): String {
    val digits = abs(value).toString()
    val sep = if (locale == "de") '.' else ','
    val grouped = StringBuilder()
    digits.forEachIndexed { i, ch ->
      if (i > 0 && (digits.length - i) % 3 == 0) grouped.append(sep)
      grouped.append(ch)
    }
    return (if (value < 0) "-" else "") + grouped
  }

  fun int(value: Int, locale: String): String = int(value.toLong(), locale)

  fun duration(seconds: Int, strings: WrappedStrings): String {
    val totalMinutes = seconds / 60
    val hours = totalMinutes / 60
    return when {
      hours >= 10 -> strings.t("fmt.hours", "h" to int(hours, strings.locale))
      hours >= 1 -> strings.t("fmt.hoursMinutes", "h" to hours, "m" to totalMinutes % 60)
      else -> strings.t("fmt.minutes", "m" to totalMinutes)
    }
  }

  fun hours(seconds: Int, locale: String): String = int(seconds / 3600, locale)

  private val DATE = Regex("^(\\d{4})-(\\d{2})-(\\d{2})")

  fun date(iso: String, exhibitionYear: Int, strings: WrappedStrings): String {
    val match = DATE.find(iso) ?: throw IllegalArgumentException("wrapped.date: not an ISO date ($iso)")
    val (y, m, d) = match.destructured
    val month = strings.months[m.toInt() - 1]
    return if (y.toInt() == exhibitionYear) {
      strings.t("fmt.dateDay", "d" to d.toInt(), "month" to month)
    } else {
      strings.t("fmt.dateDayYear", "d" to d.toInt(), "month" to month, "year" to y.toInt())
    }
  }

  fun time(minuteOfDay: Int): String = String.format(java.util.Locale.ROOT, "%02d:%02d", minuteOfDay / 60, minuteOfDay % 60)

  private val TIME = Regex("T(\\d{2}):(\\d{2}):(\\d{2})")

  fun time(isoLocal: String, withSeconds: Boolean = false): String {
    val match = TIME.find(isoLocal) ?: throw IllegalArgumentException("wrapped.time: not an ISO datetime ($isoLocal)")
    val (h, m, s) = match.destructured
    return if (withSeconds) "$h:$m:$s" else "$h:$m"
  }

  fun pct(value: Double): Int = Math.round(value * 100).toInt()

  fun oneDecimal(value: Double, locale: String): String {
    val rounded = Math.round(value * 10) / 10.0
    val text = if (rounded % 1.0 == 0.0) rounded.toLong().toString() else String.format(java.util.Locale.ROOT, "%.1f", rounded)
    return if (locale == "de") text.replace('.', ',') else text
  }
}
