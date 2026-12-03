package top.logge.loggerythm.player

import kotlin.math.PI
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import top.logge.loggerythm.player.LoggeRythmWrappedGeometry as G

/**
 * Pure Hörjahr geometry. The frame-grid, guess-board and beat vectors are mirrored in
 * `src/wrapped/exhibitionModel.test.ts`: RN places the guess tap targets over native pixels, so
 * both sides must agree to the pixel.
 */
class LoggeRythmWrappedGeometryTest {
  private val eps = 1e-6

  private fun assertRect(expected: DoubleArray, actual: WRect) {
    assertEquals(expected[0], actual.x, eps)
    assertEquals(expected[1], actual.y, eps)
    assertEquals(expected[2], actual.w, eps)
    assertEquals(expected[3], actual.h, eps)
  }

  @Test
  fun frameGridParityVectors() {
    val story = G.frameGrid("story", 1080.0, 1920.0)
    assertEquals(1.0, story.u, eps)
    assertEquals(64.8, story.margin, eps)
    assertRect(doubleArrayOf(88.8, 88.8, 902.4, 1742.4), story.box)
    assertRect(doubleArrayOf(88.8, 160.8, 902.4, 975.744), story.art)

    val square = G.frameGrid("quadrat", 1080.0, 1080.0)
    assertRect(doubleArrayOf(99.6, 171.6, 880.8, 510.864), square.art)

    val phone = G.frameGrid("story", 720.0, 1600.0)
    assertEquals(720.0 / 1080.0, phone.u, eps)
    assertRect(doubleArrayOf(59.2, 107.2, 601.6, 829.696), phone.art)

    assertThrows(IllegalArgumentException::class.java) { G.frameGrid("panorama", 1.0, 1.0) }
  }

  @Test
  fun dieFuenfOpensWithTheGuessThenCountsDownToTwo() {
    // With the Ohrwurm: guess board first, then #5 … #2; #1 is left to the Ohrwurm's reveal.
    assertTrue(G.fuenfIsGuessBoard(true, 0))
    assertEquals(listOf(5, 4, 3, 2), (1..4).map { G.fuenfRankAtStep(5, true, it) })
    assertTrue((1..4).none { G.fuenfIsGuessBoard(true, it) })
    assertThrows(IllegalArgumentException::class.java) { G.fuenfRankAtStep(5, true, 0) }
    assertThrows(IllegalArgumentException::class.java) { G.fuenfRankAtStep(5, true, 5) }
    assertEquals(listOf(3, 2), (1..2).map { G.fuenfRankAtStep(3, true, it) })

    // Without the Ohrwurm nothing could answer a guess: the countdown runs #5 … #1.
    assertTrue((0..4).none { G.fuenfIsGuessBoard(false, it) })
    assertEquals(listOf(5, 4, 3, 2, 1), (0..4).map { G.fuenfRankAtStep(5, false, it) })
    assertThrows(IllegalArgumentException::class.java) { G.fuenfRankAtStep(5, false, 5) }
  }

  @Test
  fun guessBoardParityVectors() {
    val story = G.frameGrid("story", 1080.0, 1920.0)
    val row = G.guessCandidateRects(story.art, story.u)
    assertRect(doubleArrayOf(124.896, 502.336, 252.672, 252.672), row[0])
    assertRect(doubleArrayOf(413.664, 502.336, 252.672, 252.672), row[1])
    assertRect(doubleArrayOf(702.432, 502.336, 252.672, 252.672), row[2])

    // Narrower than 900u: candidates stack vertically.
    val square = G.frameGrid("quadrat", 1080.0, 1080.0)
    val column = G.guessCandidateRects(square.art, square.u)
    val side = 0.28 * 880.8
    val gap = (510.864 - 3 * side) / 4
    assertRect(doubleArrayOf(99.6 + (880.8 - side) / 2, 171.6 + gap, side, side), column[0])
    assertRect(doubleArrayOf(99.6 + (880.8 - side) / 2, 171.6 + 2 * gap + side, side, side), column[1])
  }

  @Test
  fun beatQuantisation() {
    assertEquals(500.0, G.beatMs(120.0), eps)
    assertEquals(3500L, G.quantizeToBeat(3100.0, 120.0))
    assertEquals(3000L, G.quantizeToBeat(3000.0, 120.0))
    assertEquals(0.25, G.frameProgress(0, 4), eps)
    assertEquals(1.0, G.frameProgress(3, 4), eps)
  }

  @Test
  fun easingEndpointsAndLayers() {
    assertEquals(0.0, G.settle(0.0), eps)
    assertEquals(1.0, G.settle(1.0), eps)
    assertTrue(G.settle(0.5) > 0.5)
    assertEquals(0.0, G.layer(0.1, 0.2, 0.4), eps)
    assertEquals(0.5, G.layer(0.3, 0.2, 0.4), eps)
    assertEquals(1.0, G.layer(0.9, 0.2, 0.4), eps)
    assertEquals(1.0, G.layer(0.5, 0.5, 0.5), eps)
  }

  @Test
  fun calendarArithmeticWithoutJavaTime() {
    assertEquals(0, G.dayIndex(2026, 1, 1))
    assertEquals(59, G.dayIndex(2026, 3, 1))
    assertEquals(60, G.dayIndex(2024, 3, 1))
    assertEquals(364, G.dayIndex(2026, 12, 31))
    assertEquals(365, G.dayIndex(2024, 12, 31))
    assertEquals(31, G.dayIndexIn("2026-02-01T08:00:00", 2026))
    assertNull(G.dayIndexIn("2025-02-01", 2026))
    assertThrows(IllegalArgumentException::class.java) { G.dayIndex(2026, 2, 29) }
    assertThrows(IllegalArgumentException::class.java) { G.dayIndexIn("gestern", 2026) }
  }

  @Test
  fun rugWeeksCoverTheYear() {
    // 2026 starts on a Thursday (weekday index 3, Monday = 0).
    assertEquals(53, G.rugWeeks(365, 3))
    assertEquals(53, G.rugWeeks(365, 0))
    assertEquals(54, G.rugWeeks(366, 6))
    val grid = WRect(0.0, 0.0, 530.0, 70.0)
    val jan1 = G.rugCell(0, 3, grid, 53)
    assertEquals(0.0, jan1.x, eps)
    assertEquals(30.0, jan1.y, eps)
  }

  @Test
  fun clockArcsLeaveAGap() {
    val (start, sweep) = G.hourArc(0)
    assertTrue(start > -PI / 2)
    assertTrue(sweep < 2 * PI / 24)
    assertEquals(-PI / 2, G.minuteAngle(0), eps)
    assertEquals(PI / 2, G.minuteAngle(720), eps)
  }

  @Test
  fun squarifyKeepsAreaProportional() {
    val rect = WRect(0.0, 0.0, 600.0, 400.0)
    val values = listOf(6.0, 6.0, 4.0, 3.0, 2.0, 2.0, 1.0)
    val tiles = G.squarify(values, rect)
    assertEquals(values.size, tiles.size)
    val total = values.sum()
    tiles.forEachIndexed { i, tile ->
      assertEquals(values[i] / total * 240000.0, tile.w * tile.h, 1e-3)
      assertTrue(tile.x >= -eps && tile.right <= 600.0 + eps && tile.y >= -eps && tile.bottom <= 400.0 + eps)
    }
  }

  @Test
  fun marchingSquaresFindsTheIsoline() {
    val grid = listOf(arrayOf<Double?>(0.0, 10.0), arrayOf<Double?>(0.0, 10.0))
    val segments = G.marchingSquares(grid, 5.0, { c -> c.toDouble() }, { r -> r.toDouble() })
    assertEquals(1, segments.size)
    assertEquals(0.5, segments[0].a.x, eps)
    assertEquals(0.5, segments[0].b.x, eps)
    // Missing cells (null) never produce contours.
    assertEquals(0, G.marchingSquares(listOf(arrayOf<Double?>(null, 10.0), arrayOf<Double?>(0.0, 10.0)), 5.0, { it.toDouble() }, { it.toDouble() }).size)
  }

  @Test
  fun colourContrastPicksReadableInk() {
    assertEquals(G.INK_LIGHT, G.inkOn("#101010"))
    assertEquals(G.INK_DARK, G.inkOn("#F4F0E6"))
    assertEquals("#808080", G.mix("#000000", "#FFFFFF", 0.5).uppercase().let { if (it == "#7F7F7F") "#808080" else it })
    assertTrue(G.contrast("#000000", "#FFFFFF") > 20.9)
  }

  @Test
  fun duotoneMapsBlackToDarkAndWhiteToLight() {
    val m = G.duotoneMatrix(intArrayOf(10, 20, 30), intArrayOf(200, 210, 220))
    // Black input → offsets only.
    assertEquals(10.0, m[4].toDouble(), 0.5)
    assertEquals(20.0, m[9].toDouble(), 0.5)
    assertEquals(30.0, m[14].toDouble(), 0.5)
    // White input → dark + (light − dark).
    val r = (m[0] + m[1] + m[2]) * 255 + m[4]
    assertEquals(200.0, r.toDouble(), 1.0)
  }

  @Test
  fun bohrkernStrataStayPositiveAndFillTheCoreWhenFewDaysWereActive() {
    // Same rectangle as paintBohrkern: the core starts 6 % below the art box top.
    val sizes = listOf("story" to (1080.0 to 1920.0), "story" to (720.0 to 1600.0), "quadrat" to (1080.0 to 1080.0), "hochformat" to (1080.0 to 1350.0), "a4" to (2480.0 to 3508.0))
    for ((format, size) in sizes) {
      val grid = G.frameGrid(format, size.first, size.second)
      val top = grid.art.y + 0.06 * grid.art.h
      val height = grid.art.bottom - top
      for (activeDays in listOf(3, 25, 150, 336)) {
        val label = "$format ${size.first.toInt()}x${size.second.toInt()} / $activeDays active days"
        val secs = IntArray(365) { day -> if (day < activeDays) 600 + (day * 37) % 5400 else 0 }
        val plays = IntArray(secs.size) { if (secs[it] > 0) 1 else 0 }
        val strata = G.coreStrata(plays, secs, secs.sum(), top, height, grid.u)
        assertEquals(label, 365, strata.size)
        strata.forEach { st -> assertTrue("$label: day ${st.dayIndex} has height ${st.h}", st.h > 0) }
        strata.zipWithNext { a, b -> assertEquals("$label: day ${b.dayIndex} starts where ${a.dayIndex} ends", a.y + a.h, b.y, eps) }
        assertEquals("$label: first stratum starts at the core top", top, strata.first().y, eps)
        assertEquals("$label: stack fills the core", grid.art.bottom, strata.last().y + strata.last().h, 1e-6)
        val seam = strata.first { !it.active }.h
        assertTrue("$label: seam $seam is at most 1.5u", seam <= 1.5 * grid.u + eps)
      }
    }
  }

  @Test
  fun bohrkernKeepsTheSpecSeamWhenItFitsAndFailsLoudlyWithoutListeningTime() {
    val secs = IntArray(10) { if (it % 2 == 0) 100 else 0 }
    val plays = IntArray(10) { if (it % 2 == 0) 3 else 0 }
    val strata = G.coreStrata(plays, secs, 500, 0.0, 1000.0, 1.0)
    assertEquals(1.5, strata[1].h, eps)
    assertEquals((1000.0 - 5 * 1.5) / 5, strata[0].h, eps)
    val error = assertThrows(IllegalStateException::class.java) { G.coreStrata(plays, secs, 0, 0.0, 1000.0, 1.0) }
    assertTrue(error.message!!.contains("listening"))
    val mismatch = assertThrows(IllegalArgumentException::class.java) { G.coreStrata(IntArray(9), secs, 500, 0.0, 1000.0, 1.0) }
    assertTrue(mismatch.message!!.contains("9 play counts for 10 days"))
  }

  @Test
  fun bohrkernTreatsADayWithPlaysButNoSecondsAsActiveLikeWeb() {
    // Day 1 has plays whose durations are all unknown (sec 0): active with zero height, no seam.
    val secs = intArrayOf(100, 0, 0, 100)
    val plays = intArrayOf(2, 4, 0, 1)
    val strata = G.coreStrata(plays, secs, 200, 0.0, 1000.0, 1.0)
    assertTrue(strata[1].active)
    assertEquals(0.0, strata[1].h, eps)
    assertFalse(strata[2].active)
    assertEquals(1.5, strata[2].h, eps)
    assertEquals((1000.0 - 1.5) / 2, strata[0].h, eps)
    assertEquals(1000.0, strata.last().y + strata.last().h, eps)
  }

  // ------------------------------------------------------------------ Finissage summary card

  private val fullInput = WFinInput(tileCount = 6, artistRows = 5, trackRows = 5, smallPrintLines = 3, showEmblem = true, showTempo = true)

  private fun overlaps(a: WRect, b: WRect): Boolean = a.x < b.right - eps && b.x < a.right - eps && a.y < b.bottom - eps && b.y < a.bottom - eps

  private fun inside(outer: WRect, inner: WRect): Boolean =
    inner.x >= outer.x - eps && inner.y >= outer.y - eps && inner.right <= outer.right + eps && inner.bottom <= outer.bottom + eps

  private fun layoutFor(format: String, w: Double, h: Double, input: WFinInput): WFinLayout {
    val grid = G.frameGrid(format, w, h)
    return G.finissageLayout(format, grid.box, grid.u, G.chipsTop(grid.box, grid.u), input.copy(showEmblem = input.showEmblem && format != "quadrat"))
  }

  /** Every block inside the box, above the content bottom, no two blocks overlapping, no type under 24u. */
  private fun assertCardFits(format: String, w: Double, h: Double, input: WFinInput): WFinLayout {
    val grid = G.frameGrid(format, w, h)
    val u = grid.u
    val fin = layoutFor(format, w, h, input)
    val blocks = buildList {
      add(fin.head)
      fin.emblem?.let(::add)
      add(fin.hero)
      addAll(fin.tiles)
      add(fin.artistsHeader)
      addAll(fin.artistRows)
      add(fin.songsHeader)
      addAll(fin.songRows)
      add(fin.accent)
      if (fin.smallPrint.h > 0) add(fin.smallPrint)
    }
    for (block in blocks) assertTrue("$format: $block leaves the box", inside(grid.box, block))
    val chipsTop = G.chipsTop(grid.box, u)
    // Right of the middle (where the chips are) nothing reaches below chipsTop − 28u.
    for (block in blocks) {
      if (block.right > grid.box.x + 0.5 * grid.box.w + eps) assertTrue("$format: $block runs into the chips", block.bottom <= chipsTop - 28 * u + eps)
    }
    val distinct = blocks.filter { it != fin.head && it != fin.emblem }
    for (i in distinct.indices) for (j in i + 1 until distinct.size) {
      if (distinct[i] == fin.hero && inside(fin.hero, distinct[j])) continue
      assertFalse("$format: ${distinct[i]} overlaps ${distinct[j]}", overlaps(distinct[i], distinct[j]))
    }
    fin.emblem?.let { assertFalse("$format: emblem overlaps the hero", overlaps(it, fin.hero)) }
    assertTrue(inside(fin.hero, fin.portrait))
    assertTrue(inside(fin.hero, fin.heroText) || fin.heroEyebrowOnTop)
    assertTrue(inside(fin.accent, fin.bar))
    fin.tempo?.let { assertTrue(inside(fin.accent, it)) }
    val z = fin.sizes
    for (size in listOf(z.eyebrow, z.heroEyebrow, z.heroSub, z.heroSub2, z.statLabel, z.listHeader, z.rank, z.name, z.sub, z.accentLabel, z.small)) {
      assertTrue("$format: type of ${size / u}u is under 24u", size >= 24 * u - eps)
    }
    assertTrue(z.statNumMin <= z.statNum && z.titleMin <= z.title && z.heroNameMin <= z.heroName)
    return fin
  }

  /**
   * The web golden rects (web/tests/wrappedExhibition.test.mjs, FINISSAGE_GOLDEN): same box, u and
   * chips top in, same rects out — the Kotlin layout is a port, not a lookalike.
   */
  @Test
  fun finissageMatchesTheWebGoldenRects() {
    class Case(val format: String, val box: WRect, val u: Double, val chipsY: Double, val reserve: Double, val scale: Double, val rects: Map<String, DoubleArray?>, val bottom: Double, val rowH: Double)
    val cases = listOf(
      Case(
        "story", WRect(88.8, 88.8, 902.4, 1742.4), 1.0, 1765.2, 138.0, 1.0,
        mapOf(
          "head" to doubleArrayOf(88.8, 152.8, 902.4, 150.0), "emblem" to doubleArrayOf(841.2, 152.8, 150.0, 150.0),
          "hero" to doubleArrayOf(88.8, 345.28, 902.4, 260.0), "portrait" to doubleArrayOf(88.8, 345.28, 260.0, 260.0),
          "stats" to doubleArrayOf(88.8, 655.76, 902.4, 324.0), "artists" to doubleArrayOf(88.8, 1030.24, 435.2, 364.0),
          "songs" to doubleArrayOf(556.0, 1030.24, 435.2, 364.0), "accent" to doubleArrayOf(88.8, 1440.72, 902.4, 64.0),
          "small" to doubleArrayOf(88.8, 1535.2, 902.4, 64.0),
        ),
        1599.2, 64.0,
      ),
      Case(
        "quadrat", WRect(99.6, 99.6, 880.8, 880.8), 1.0, 914.4, 0.0, 1.0,
        mapOf(
          "head" to doubleArrayOf(99.6, 163.6, 424.4, 100.0), "emblem" to null,
          "hero" to doubleArrayOf(99.6, 330.0, 424.4, 220.0), "portrait" to doubleArrayOf(99.6, 370.0, 180.0, 180.0),
          "stats" to doubleArrayOf(99.6, 620.4, 424.4, 344.0), "artists" to doubleArrayOf(556.0, 163.6, 424.4, 256.0),
          "songs" to doubleArrayOf(556.0, 456.53, 424.4, 256.0), "accent" to doubleArrayOf(556.0, 749.47, 424.4, 48.0),
          "small" to doubleArrayOf(556.0, 826.4, 424.4, 60.0),
        ),
        886.4, 44.0,
      ),
      Case(
        "hochformat", WRect(99.6, 99.6, 880.8, 1150.8), 1.0, 1184.4, 0.0, 0.95,
        mapOf(
          "head" to doubleArrayOf(99.6, 163.6, 880.8, 104.5), "emblem" to doubleArrayOf(875.9, 163.6, 104.5, 104.5),
          "hero" to doubleArrayOf(99.6, 297.84, 880.8, 161.5), "portrait" to doubleArrayOf(99.6, 297.84, 161.5, 161.5),
          "stats" to doubleArrayOf(99.6, 492.88, 880.8, 224.2), "artists" to doubleArrayOf(99.6, 750.62, 424.4, 256.1),
          "songs" to doubleArrayOf(556.0, 750.62, 424.4, 256.1), "accent" to doubleArrayOf(99.6, 1036.46, 880.8, 45.6),
          "small" to doubleArrayOf(99.6, 1100.4, 880.8, 56.0),
        ),
        1156.4, 44.0,
      ),
      Case(
        "a4", WRect(253.51111111111112, 253.51111111111112, 1972.9777777777776, 3000.9777777777776), 2.2962962962962963, 3102.933333333333, 0.0, 0.95,
        mapOf(
          "head" to doubleArrayOf(110.4, 174.4, 859.2, 114.0), "emblem" to doubleArrayOf(855.6, 174.4, 114.0, 114.0),
          "hero" to doubleArrayOf(110.4, 318.3, 859.2, 190.0), "portrait" to doubleArrayOf(110.4, 318.3, 190.0, 190.0),
          "stats" to doubleArrayOf(110.4, 541.99, 859.2, 247.0), "artists" to doubleArrayOf(110.4, 822.69, 413.6, 342.0),
          "songs" to doubleArrayOf(556.0, 822.69, 413.6, 342.0), "accent" to doubleArrayOf(110.4, 1194.58, 859.2, 53.2),
          "small" to doubleArrayOf(110.4, 1266.28, 859.2, 57.0),
        ),
        1323.28, 60.8,
      ),
    )
    for (c in cases) {
      val input = WFinInput(6, 5, 5, 2, showEmblem = c.format != "quadrat", showTempo = false, reserveActionsU = c.reserve)
      val fin = G.finissageLayout(c.format, c.box, c.u, c.chipsY, input)
      val near = 0.006
      assertEquals("${c.format}: scale", c.scale, fin.scale, near)
      assertEquals("${c.format}: bottom", c.bottom, fin.bottom / c.u, near)
      assertEquals("${c.format}: rowH", c.rowH, fin.rowH / c.u, near)
      val actual = mapOf(
        "head" to fin.head, "emblem" to fin.emblem, "hero" to fin.hero, "portrait" to fin.portrait, "stats" to fin.stats,
        "artists" to fin.artists, "songs" to fin.songs, "accent" to fin.accent, "small" to fin.smallPrint,
      )
      for ((key, want) in c.rects) {
        val got = actual.getValue(key)
        if (want == null) {
          assertNull("${c.format}: $key", got)
          continue
        }
        val r = got ?: throw AssertionError("${c.format}: $key is null")
        val values = doubleArrayOf(r.x / c.u, r.y / c.u, r.w / c.u, r.h / c.u)
        for (k in 0..3) assertEquals("${c.format}: $key[$k]", want[k], values[k], near)
      }
    }
  }

  @Test
  fun finissageStoryUsesBaseSizesAndSpreadsTheSurplus() {
    val fin = assertCardFits("story", 1080.0, 1920.0, fullInput)
    assertEquals(1.0, fin.scale, eps)
    assertEquals(88.8 + 64, fin.head.y, eps)
    assertEquals(150.0, fin.head.h, eps)
    assertRect(doubleArrayOf(88.8 + 902.4 - 150, 152.8, 150.0, 150.0), fin.emblem!!)
    assertEquals(260.0, fin.portrait.w, eps)
    assertEquals(3, fin.statColumns)
    assertEquals((902.4 - 48) / 3, fin.tiles[0].w, eps)
    assertEquals(64.0, fin.artistRows[0].h, eps)
    assertEquals(5, fin.artistRows.size)
    // The card ends exactly at chipsTop − 28u: the surplus went into the gaps.
    assertEquals(G.chipsTop(G.frameGrid("story", 1080.0, 1920.0).box, 1.0) - 28, fin.smallPrint.bottom, 1e-6)
  }

  @Test
  fun finissageFitsEveryPosterFormat() {
    for ((format, w, h) in listOf(Triple("story", 1080.0, 1920.0), Triple("hochformat", 1080.0, 1350.0), Triple("quadrat", 1080.0, 1080.0))) {
      assertCardFits(format, w, h, fullInput)
      // Zahlen off: four tiles in two columns.
      val plain = assertCardFits(format, w, h, fullInput.copy(tileCount = 4))
      assertEquals(2, plain.statColumns)
      // A sparse year: two artists, one song, a longer small print.
      assertCardFits(format, w, h, fullInput.copy(artistRows = 2, trackRows = 1, smallPrintLines = 4))
      // A finished year with every picture loaded: no small print, no gap for it.
      val bare = assertCardFits(format, w, h, fullInput.copy(smallPrintLines = 0))
      assertEquals(0.0, bare.smallPrint.h, eps)
      assertEquals(bare.accent.bottom, bare.smallPrint.y, eps)
    }
    // Story stage on a phone (720 px wide) scales with u.
    assertCardFits("story", 720.0, 1600.0, fullInput)
    val quadrat = assertCardFits("quadrat", 1080.0, 1080.0, fullInput)
    assertNull(quadrat.emblem)
    assertTrue(quadrat.heroEyebrowOnTop)
    assertFalse("no song line under the Quadrat hero (web parity)", quadrat.heroSong)
    assertTrue("lists on the right", quadrat.artistRows[0].x > quadrat.tiles[0].right)
    assertTrue("small print on the right, under the lists", quadrat.smallPrint.x > quadrat.tiles[0].right)
  }

  @Test
  fun finissageQuadratTakesTheSparseSmallPrintOfALowDataUser() {
    // Before the small print was trimmed, a low-data user's Quadrat (9 lines in a 24-character
    // column) threw `wrapped-finissage-overflow`. The right column takes up to the content it fits.
    assertCardFits("quadrat", 1080.0, 1080.0, fullInput.copy(artistRows = 2, trackRows = 2, smallPrintLines = 2))
    assertCardFits("quadrat", 1080.0, 1080.0, fullInput.copy(artistRows = 2, trackRows = 2, smallPrintLines = 9))
  }

  @Test
  fun finissageShrinksBeforeItGivesUpAndThenThrowsLoudly() {
    val fin = assertCardFits("hochformat", 1080.0, 1350.0, fullInput.copy(smallPrintLines = 6))
    assertTrue(fin.scale < 1.0)
    val squat = G.frameGrid("story", 1080.0, 900.0)
    val error = assertThrows(IllegalStateException::class.java) { G.finissageLayout("story", squat.box, squat.u, G.chipsTop(squat.box, squat.u), fullInput) }
    assertTrue(error.message!!, error.message!!.startsWith("Hörjahr: Finissage passt nicht ins Format story ("))
    assertThrows(IllegalArgumentException::class.java) { G.finissageLayout("story", squat.box, squat.u, 1000.0, fullInput.copy(artistRows = 0)) }
    assertThrows(IllegalArgumentException::class.java) { G.finissageLayout("story", squat.box, squat.u, 1000.0, fullInput.copy(smallPrintLines = -1)) }
    assertThrows(IllegalArgumentException::class.java) { G.finissageLayout("leinwand", squat.box, squat.u, 1000.0, fullInput) }
  }

  @Test
  fun wrapUnitsKeepNumbersWithTheirWords() {
    assertEquals(listOf("gehört:", "7. Januar", "bis", "10. Februar."), G.wrapUnits("gehört: 7. Januar bis 10. Februar."))
    assertEquals(listOf("34 Stunden", "·", "8 %"), G.wrapUnits("34 Stunden · 8 %"))
    assertEquals("Am längsten: 34\u00A0Stunden.", G.keepNumbersWithWords("Am längsten: 34 Stunden."))
  }

  @Test
  fun listeningHeadlineRoundsHoursAndFallsBackToMinutes() {
    assertEquals(283 to true, LoggeRythmWrappedFormat.listening((282.6 * 3600).toInt()))
    assertEquals(2 to true, LoggeRythmWrappedFormat.listening((1.6 * 3600).toInt()))
    assertEquals(20 to false, LoggeRythmWrappedFormat.listening(20 * 60))
    assertEquals(1 to true, LoggeRythmWrappedFormat.listening(3570))
    assertEquals("283", LoggeRythmWrappedFormat.hours((282.6 * 3600).toInt(), "de"))
  }

  @Test
  fun footnotesAndPlateKeepTheTextClearOfTheChips() {
    val grid = G.frameGrid("story", 1080.0, 1920.0)
    val box = grid.box
    // No Museumsschild: the plate sits on the wordmark baseline, footnotes above it.
    assertEquals(box.bottom - 28 - 10 - 64, G.footnoteTop(box, 1.0, 2, false), eps)
    assertEquals(G.chipsTop(box, 1.0) - 24, G.textBottom(box, 1.0, 0, false), eps)
    assertEquals(G.footnoteTop(box, 1.0, 2, false) - 24, G.textBottom(box, 1.0, 2, false), eps)
    // With the Museumsschild the footnotes sit above its rule.
    assertEquals(box.bottom - 196 - 10 - 32, G.footnoteTop(box, 1.0, 1, true), eps)
    assertThrows(IllegalArgumentException::class.java) { G.footnoteTop(box, 1.0, 3, false) }
    assertEquals(0.0, G.legendHeight(0, 1.0), eps)
    assertEquals(18.0 + 68.0, G.legendHeight(2, 1.0), eps)
  }
}
