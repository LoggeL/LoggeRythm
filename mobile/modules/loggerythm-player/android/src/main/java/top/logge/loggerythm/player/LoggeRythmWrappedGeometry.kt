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

  // ---------------------------------------------------------------- chrome rects (plan R3/R4)

  /** Top of the pigment chips (bottom-right, above the „LOGGERYTHM“ wordmark on the box bottom). */
  fun chipsTop(box: WRect, u: Double): Double = box.bottom - 28 * u - 14 * u - 22 * u

  /** Footnotes drawn when present (max 2 lines, 32u pitch): above the plate, or above the Museumsschild rule. */
  fun footnoteTop(box: WRect, u: Double, lines: Int, werkschild: Boolean): Double {
    require(lines in 0..2) { "wrapped.footnotes: $lines lines (at most 2)" }
    val anchor = if (werkschild) box.bottom - 196 * u else box.bottom - 28 * u
    return anchor - 10 * u - lines * 32 * u
  }

  /**
   * Bottom of the text block T: clear of the footnotes, the plate (or the Museumsschild) and the
   * pigment chips on the right.
   */
  fun textBottom(box: WRect, u: Double, footLines: Int, werkschild: Boolean): Double {
    if (werkschild) return footnoteTop(box, u, footLines, true) - 32 * u + (if (footLines == 0) 10 * u else 0.0)
    val plateTop = box.bottom - 28 * u
    val above = if (footLines > 0) footnoteTop(box, u, footLines, false) else plateTop
    return min(above, chipsTop(box, u)) - 24 * u
  }

  /** Height of an art legend (plan R5): 18u gap + 34u per line; 0 without one. */
  fun legendHeight(lines: Int, u: Double): Double {
    require(lines in 0..2) { "wrapped.legend: $lines lines (at most 2)" }
    return if (lines == 0) 0.0 else 18 * u + lines * 34 * u
  }

  // ---------------------------------------------------------------- 14 Finissage summary card (§3.2)

  /** Base sizes of the stacked Finissage (in u); every block has a floor it never shrinks below. */
  private data class FinSpec(
    val head: Double, val title: Double, val emblem: Double, val gapHead: Double,
    val hero: Double, val heroName: Double, val heroSub: Double, val heroSub2: Double, val gapHero: Double,
    val tile: Double, val tileRowGap: Double, val statNum: Double, val statLabel: Double, val gapStats: Double,
    val listHeader: Double, val row: Double, val rank: Double, val thumb: Double, val name: Double, val gapLists: Double,
    val accent: Double, val gapAccent: Double, val smallLine: Double,
  )

  private val FIN_STACKED = mapOf(
    "story" to FinSpec(150.0, 96.0, 150.0, 32.0, 260.0, 80.0, 32.0, 28.0, 40.0, 150.0, 24.0, 104.0, 26.0, 40.0, 44.0, 60.0, 28.0, 48.0, 30.0, 36.0, 64.0, 20.0, 32.0),
    "hochformat" to FinSpec(110.0, 72.0, 110.0, 24.0, 170.0, 56.0, 26.0, 24.0, 28.0, 110.0, 16.0, 72.0, 24.0, 28.0, 38.0, 46.0, 24.0, 36.0, 26.0, 24.0, 48.0, 12.0, 28.0),
    "a4" to FinSpec(120.0, 80.0, 120.0, 28.0, 200.0, 64.0, 28.0, 26.0, 32.0, 120.0, 20.0, 80.0, 24.0, 32.0, 40.0, 50.0, 24.0, 40.0, 26.0, 28.0, 56.0, 16.0, 30.0),
  )

  /** Columns of the stat tiles: 2 when four or fewer (Zahlen off), else 3. */
  fun finStatColumns(tileCount: Int): Int = if (tileCount <= 4) 2 else 3

  /**
   * Rects and type sizes (px) of the Finissage summary card. Stacked on story/hochformat/A4, two
   * columns on Quadrat. Content runs from `box.y + 64u` to `chipsTop − 28u` (Quadrat's left column,
   * which has no chips under it, to `box.bottom − 8u`). Too tall: every size and gap shrinks in 5 %
   * steps down to its floor; still too tall throws (never clipped, never overlapping). Surplus
   * height goes equally into the gaps between blocks.
   */
  fun finissageLayout(format: String, box: WRect, u: Double, input: WFinInput): WFinLayout {
    require(input.tileCount in 1..6) { "wrapped.finissage: ${input.tileCount} stat tiles (1..6)" }
    require(input.artistRows in 1..5 && input.trackRows in 1..5) {
      "wrapped.finissage: ${input.artistRows} artist / ${input.trackRows} song rows (1..5 each)"
    }
    require(input.smallPrintLines in 0..6) { "wrapped.finissage: ${input.smallPrintLines} small-print lines" }
    return if (format == "quadrat") finQuadrat(box, u, input) else finStacked(format, box, u, input)
  }

  private fun stepScales(): Sequence<Double> = generateSequence(1.0) { it - 0.05 }.takeWhile { it >= 0.45 - 1e-9 }

  private fun finStacked(format: String, box: WRect, u: Double, input: WFinInput): WFinLayout {
    val spec = FIN_STACKED[format] ?: throw IllegalArgumentException("wrapped.options.format: unknown format $format")
    val y0 = box.y + 64 * u
    val y1 = chipsTop(box, u) - 28 * u
    val avail = (y1 - y0) / u
    val cols = finStatColumns(input.tileCount)
    val tileRows = (input.tileCount + cols - 1) / cols
    val listRows = max(input.artistRows, input.trackRows)
    fun blocks(s: Double): DoubleArray {
      val head = max(spec.head * s, 100.0)
      val hero = max(spec.hero * s, 150.0)
      val tile = max(spec.tile * s, 96.0)
      val stats = tileRows * tile + (tileRows - 1) * max(spec.tileRowGap * s, 8.0)
      val lists = max(spec.listHeader * s, 36.0) + listRows * max(spec.row * s, 44.0)
      val accent = max(spec.accent * s, 48.0)
      val small = input.smallPrintLines * max(spec.smallLine * s, 28.0)
      return doubleArrayOf(head, hero, stats, lists, accent, small)
    }
    fun gaps(s: Double) = doubleArrayOf(spec.gapHead, spec.gapHero, spec.gapStats, spec.gapLists, spec.gapAccent).map { max(it * s, 8.0) }
    var scale = Double.NaN
    for (s in stepScales()) {
      if (blocks(s).sum() + gaps(s).sum() <= avail + 1e-9) {
        scale = s
        break
      }
    }
    if (scale.isNaN()) {
      val need = blocks(0.45).sum() + gaps(0.45).sum()
      throw IllegalStateException("Hörjahr: Finissage passt nicht ins Format $format (${need.roundToIntString()}u > ${avail.roundToIntString()}u).")
    }
    val s = scale
    val b = blocks(s)
    val surplus = (avail - b.sum() - gaps(s).sum()) / 5
    val g = gaps(s).map { it + surplus }
    var y = y0
    fun take(hu: Double): WRect = WRect(box.x, y, box.w, hu * u).also { y += hu * u }
    val head = take(b[0])
    y += g[0] * u
    val hero = take(b[1])
    y += g[1] * u
    val stats = take(b[2])
    y += g[2] * u
    val lists = take(b[3])
    y += g[3] * u
    val accent = take(b[4])
    y += g[4] * u
    val small = take(b[5])
    val emblem = if (input.showEmblem) WRect(box.right - head.h, head.y, head.h, head.h) else null
    val portraitSide = hero.h
    val portrait = WRect(hero.x, hero.y, portraitSide, portraitSide)
    val heroText = WRect(portrait.right + 32 * u, hero.y, hero.right - portrait.right - 32 * u, hero.h)
    val tileH = max(spec.tile * s, 96.0) * u
    val tileGap = max(spec.tileRowGap * s, 8.0) * u
    val colGap = 24 * u
    val tileW = (stats.w - (cols - 1) * colGap) / cols
    val tiles = (0 until input.tileCount).map { i ->
      WRect(stats.x + (i % cols) * (tileW + colGap), stats.y + (i / cols) * (tileH + tileGap), tileW, tileH)
    }
    val colW = (lists.w - 32 * u) / 2
    val headerH = max(spec.listHeader * s, 36.0) * u
    val rowH = max(spec.row * s, 44.0) * u
    fun column(x: Double, rows: Int) = WRect(x, lists.y, colW, headerH) to (0 until rows).map { i -> WRect(x, lists.y + headerH + i * rowH, colW, rowH) }
    val (artistsHeader, artistRows) = column(lists.x, input.artistRows)
    val (songsHeader, songRows) = column(lists.x + colW + 32 * u, input.trackRows)
    fun f(base: Double, floor: Double) = max(base * s, floor) * u
    val sizes = WFinSizes(
      eyebrow = f(26.0, 24.0), title = f(spec.title, 56.0), titleMin = 56 * u,
      heroEyebrow = f(26.0, 24.0), heroName = f(spec.heroName, 44.0), heroNameMin = 44 * u, heroSub = f(spec.heroSub, 24.0), heroSub2 = f(spec.heroSub2, 24.0),
      statNum = f(spec.statNum, 56.0), statNumMin = 56 * u, statLabel = f(spec.statLabel, 24.0),
      listHeader = f(26.0, 24.0), rank = f(spec.rank, 24.0), thumb = f(spec.thumb, 32.0), name = f(spec.name, 24.0), sub = f(24.0, 24.0),
      accentLabel = f(26.0, 24.0), accentValue = f(48.0, 36.0), small = 24 * u, smallLine = max(spec.smallLine * s, 28.0) * u,
    )
    return WFinLayout(
      format = format, scale = s, top = y0, bottom = y1, head = head, emblem = emblem, hero = hero, portrait = portrait,
      heroText = heroText, heroEyebrowOnTop = false, tiles = tiles, statColumns = cols, artistsHeader = artistsHeader, artistRows = artistRows,
      songsHeader = songsHeader, songRows = songRows, subInline = format == "hochformat", accent = accent, smallPrint = small, sizes = sizes,
    )
  }

  /** Quadrat: head, hero, stats and small print on the left; both lists and the accent on the right. */
  private fun finQuadrat(box: WRect, u: Double, input: WFinInput): WFinLayout {
    val y0 = box.y + 64 * u
    val leftBottom = box.bottom - 8 * u
    val rightBottom = chipsTop(box, u) - 28 * u
    val colW = 0.5 * box.w - 16 * u
    val rightX = box.x + 0.5 * box.w + 16 * u
    val cols = finStatColumns(input.tileCount).coerceAtMost(2)
    val tileRows = (input.tileCount + cols - 1) / cols
    fun left(s: Double): DoubleArray {
      val head = max(100 * s, 80.0)
      val hero = 32 + max(150 * s, 110.0) + 8
      val stats = tileRows * max(104 * s, 88.0) + (tileRows - 1) * max(16 * s, 8.0)
      val small = input.smallPrintLines * 30.0
      return doubleArrayOf(head, max(24 * s, 8.0), hero, max(28 * s, 8.0), stats, if (input.smallPrintLines > 0) max(24 * s, 12.0) else 0.0, small)
    }
    fun right(s: Double): DoubleArray {
      val header = max(36 * s, 32.0)
      val row = max(44 * s, 40.0)
      return doubleArrayOf(header + input.artistRows * row, max(24 * s, 8.0), header + input.trackRows * row, max(24 * s, 8.0), 48.0)
    }
    val availLeft = (leftBottom - y0) / u
    val availRight = (rightBottom - y0) / u
    val scale = stepScales().firstOrNull { s -> left(s).sum() <= availLeft + 1e-9 && right(s).sum() <= availRight + 1e-9 }
      ?: throw IllegalStateException(
        "Hörjahr: Finissage passt nicht ins Format quadrat (${max(left(0.45).sum() - availLeft, right(0.45).sum() - availRight).let { "+" + it.roundToIntString() }}u).",
      )
    val l = left(scale)
    val r = right(scale)
    var y = y0
    val head = WRect(box.x, y, colW, l[0] * u)
    y += (l[0] + l[1]) * u
    val hero = WRect(box.x, y, colW, l[2] * u)
    val portraitSide = max(150 * scale, 110.0) * u
    val portrait = WRect(box.x, hero.y + 32 * u, portraitSide, portraitSide)
    val heroText = WRect(portrait.right + 24 * u, portrait.y, hero.right - portrait.right - 24 * u, portraitSide)
    y += (l[2] + l[3]) * u
    val stats = WRect(box.x, y, colW, l[4] * u)
    val tileH = max(104 * scale, 88.0) * u
    val tileGap = max(16 * scale, 8.0) * u
    val tileW = (colW - (cols - 1) * 16 * u) / cols
    val tiles = (0 until input.tileCount).map { i ->
      WRect(stats.x + (i % cols) * (tileW + 16 * u), stats.y + (i / cols) * (tileH + tileGap), tileW, tileH)
    }
    y += (l[4] + l[5]) * u
    val small = WRect(box.x, y, colW, l[6] * u)
    val headerH = max(36 * scale, 32.0) * u
    val rowH = max(44 * scale, 40.0) * u
    var ry = y0
    val artistsHeader = WRect(rightX, ry, colW, headerH)
    val artistRows = (0 until input.artistRows).map { i -> WRect(rightX, ry + headerH + i * rowH, colW, rowH) }
    ry += (r[0] + r[1]) * u
    val songsHeader = WRect(rightX, ry, colW, headerH)
    val songRows = (0 until input.trackRows).map { i -> WRect(rightX, ry + headerH + i * rowH, colW, rowH) }
    ry += (r[2] + r[3]) * u
    val accent = WRect(rightX, ry, colW, r[4] * u)
    val sizes = WFinSizes(
      eyebrow = 24 * u, title = 64 * u, titleMin = 48 * u,
      heroEyebrow = 24 * u, heroName = 48 * u, heroNameMin = 32 * u, heroSub = 24 * u, heroSub2 = 24 * u,
      statNum = max(64 * scale, 48.0) * u, statNumMin = 40 * u, statLabel = 24 * u,
      listHeader = 24 * u, rank = 24 * u, thumb = max(36 * scale, 30.0) * u, name = 26 * u, sub = 24 * u,
      accentLabel = 24 * u, accentValue = 36 * u, small = 24 * u, smallLine = 30 * u,
    )
    return WFinLayout(
      format = "quadrat", scale = scale, top = y0, bottom = rightBottom, head = head, emblem = null, hero = hero, portrait = portrait,
      heroText = heroText, heroEyebrowOnTop = true, tiles = tiles, statColumns = cols, artistsHeader = artistsHeader, artistRows = artistRows,
      songsHeader = songsHeader, songRows = songRows, subInline = true, accent = accent, smallPrint = small, sizes = sizes,
    )
  }

  private fun Double.roundToIntString(): String = Math.round(this).toString()
}

/** What the Finissage has to show (counts decide the layout). */
internal data class WFinInput(
  val tileCount: Int,
  val artistRows: Int,
  val trackRows: Int,
  val smallPrintLines: Int,
  val showEmblem: Boolean,
)

/** Type sizes of the Finissage in px (already × u); the `*Min` sizes are fit-down floors. */
internal data class WFinSizes(
  val eyebrow: Double, val title: Double, val titleMin: Double,
  val heroEyebrow: Double, val heroName: Double, val heroNameMin: Double, val heroSub: Double, val heroSub2: Double,
  val statNum: Double, val statNumMin: Double, val statLabel: Double,
  val listHeader: Double, val rank: Double, val thumb: Double, val name: Double, val sub: Double,
  val accentLabel: Double, val accentValue: Double, val small: Double, val smallLine: Double,
)

internal data class WFinLayout(
  val format: String,
  /** Shrink factor the fit loop settled on (1 = base sizes). */
  val scale: Double,
  val top: Double,
  val bottom: Double,
  val head: WRect,
  /** Signatur emblem (right of the head); null on Quadrat or when not shown. */
  val emblem: WRect?,
  val hero: WRect,
  val portrait: WRect,
  val heroText: WRect,
  /** Quadrat puts the hero eyebrow on its own line above the portrait. */
  val heroEyebrowOnTop: Boolean,
  val tiles: List<WRect>,
  val statColumns: Int,
  val artistsHeader: WRect,
  val artistRows: List<WRect>,
  val songsHeader: WRect,
  val songRows: List<WRect>,
  /** List sub-values right-aligned on the name line (Hochformat, Quadrat) instead of under it. */
  val subInline: Boolean,
  val accent: WRect,
  val smallPrint: WRect,
  val sizes: WFinSizes,
)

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

  /** Parts of a duration, rounded like web `fmtDuration`: ≥ 10 h whole hours, ≥ 1 h hours + minutes, else minutes. */
  sealed class DurationParts {
    data class Hours(val h: Int) : DurationParts()
    data class HoursMinutes(val h: Int, val m: Int) : DurationParts()
    data class Minutes(val m: Int) : DurationParts()
  }

  fun durationParts(seconds: Int): DurationParts {
    require(seconds >= 0) { "wrapped.duration: negative duration ($seconds s)" }
    val totalMinutes = Math.round(seconds / 60.0).toInt()
    if (seconds >= 36_000) return DurationParts.Hours(Math.round(seconds / 3600.0).toInt())
    if (totalMinutes >= 60) {
      val h = totalMinutes / 60
      val m = totalMinutes % 60
      return if (m == 0) DurationParts.Hours(h) else DurationParts.HoursMinutes(h, m)
    }
    return DurationParts.Minutes(totalMinutes)
  }

  /** Short durations for labels and plaques: „97 Std.“, „4 Std. 14 Min.“, „58 Min.“ (mono callers uppercase). */
  fun duration(seconds: Int, strings: WrappedStrings): String = when (val p = durationParts(seconds)) {
    is DurationParts.Hours -> strings.t("fmt.hours", "h" to int(p.h, strings.locale))
    is DurationParts.HoursMinutes -> strings.t("fmt.hoursMinutes", "h" to p.h, "m" to p.m)
    is DurationParts.Minutes -> strings.t("fmt.minutes", "m" to p.m)
  }

  /** Durations in sentences: „97 Stunden“, „4 Std. 14 Min.“, „58 Minuten“; singular „1 Stunde“, „1 Minute“. */
  fun durationLong(seconds: Int, strings: WrappedStrings): String = when (val p = durationParts(seconds)) {
    is DurationParts.Hours -> strings.tn("fmt.long.hours", p.h, "h" to int(p.h, strings.locale))
    is DurationParts.HoursMinutes -> strings.t("fmt.long.hoursMinutes", "h" to p.h, "m" to p.m)
    is DurationParts.Minutes -> strings.tn("fmt.long.minutes", p.m, "m" to p.m)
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
