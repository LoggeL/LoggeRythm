package top.logge.loggerythm.player

import kotlin.math.PI
import org.junit.Assert.assertEquals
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
}
