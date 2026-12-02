package top.logge.loggerythm.player

import androidx.media3.common.util.Util
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmSegmentMediaMapTest {

  @Test
  fun frameMathMatchesMedia3RoundingSoTheRoundTripIsExact() {
    for (rate in intArrayOf(8_000, 22_050, 44_100, 48_000, 96_000)) {
      for (frames in longArrayOf(0, 1, 2, 441, 1_234_567, 9_876_543_210)) {
        val us = LoggeRythmSegmentMediaMap.framesToUs(frames, rate)
        assertEquals(Util.sampleCountToDurationUs(frames, rate), us)
        assertEquals(Util.durationUsToSampleCount(us, rate), LoggeRythmSegmentMediaMap.usToFramesCeil(us, rate))
        assertEquals(frames, LoggeRythmSegmentMediaMap.usToFramesCeil(us, rate))
      }
    }
    // negative inputs keep floor / ceil semantics instead of rounding toward zero
    assertEquals(-23L, LoggeRythmSegmentMediaMap.framesToUs(-1, 44_100))
    assertEquals(-1L, LoggeRythmSegmentMediaMap.usToFramesCeil(-23, 44_100))
  }

  @Test
  fun aNewSegmentPinsFrameZeroToTheFirstBufferAndSubtractsTheStreamOffset() {
    val map = LoggeRythmSegmentMediaMap()
    map.onStreamOffset(1_000_000_000_000L, null, 0)
    map.onSegmentStarted(segmentId = 3, sampleRate = 44_100, firstRendererUs = 1_000_000_500_000L)
    val mapping = map.current!!
    assertEquals(3, mapping.segmentId)
    assertTrue(mapping.exact)
    assertEquals(500_000L, mapping.mediaUsForFrame(0))
    assertEquals(500_000L + Util.sampleCountToDurationUs(44_100, 44_100), mapping.mediaUsForFrame(44_100))
    assertEquals(44_100L, mapping.frameForMediaUs(1_500_000L))
    // first frame at or after a time between two frames
    assertEquals(1L, mapping.frameForMediaUs(500_001L))
    assertEquals(0L, mapping.frameForMediaUs(500_000L))
  }

  @Test
  fun positionsReAnchorAndKeepTheMappingLinear() {
    val map = LoggeRythmSegmentMediaMap()
    map.onStreamOffset(0, null, 0)
    map.onSegmentStarted(1, 48_000, 0)
    map.onPosition(1, segmentFrame = 48_000, rendererTimeUs = 1_000_000, exact = true)
    val mapping = map.current!!
    assertEquals(48_000L, mapping.anchorFrame)
    assertEquals(0L, mapping.mediaUsForFrame(0))
    assertEquals(2_000_000L, mapping.mediaUsForFrame(96_000))
    for (frame in longArrayOf(0, 1, 47_999, 48_000, 123_457)) {
      assertEquals(frame, mapping.frameForMediaUs(mapping.mediaUsForFrame(frame)))
    }
  }

  @Test
  fun aPositionOfAnUnmappedSegmentIsIgnored() {
    val map = LoggeRythmSegmentMediaMap()
    map.onSegmentStarted(1, 48_000, 0)
    val before = map.current
    map.onPosition(2, 100, 5_000_000, exact = true)
    assertEquals(before, map.current)
  }

  @Test
  fun gaplessItemsInsideOneSegmentUseTheirOwnStreamOffset() {
    val map = LoggeRythmSegmentMediaMap()
    map.onStreamOffset(1_000_000_000_000L, null, 0)
    map.onSegmentStarted(7, 1_000, 1_000_000_000_000L)
    // the next item starts 10 s later in renderer time, written from segment frame 10_000 on
    map.onStreamOffset(1_000_010_000_000L, 7, 10_000)
    map.onPosition(7, 9_000, 1_000_009_000_000L, exact = true)
    assertEquals(1_000_000_000_000L, map.current!!.streamOffsetUs)
    assertEquals(9_000_000L, map.current!!.mediaUsForFrame(9_000))
    map.onPosition(7, 10_500, 1_000_010_500_000L, exact = true)
    assertEquals(1_000_010_000_000L, map.current!!.streamOffsetUs)
    assertEquals(500_000L, map.current!!.mediaUsForFrame(10_500))
    assertEquals(10_000L, map.current!!.frameForMediaUs(0))
  }

  @Test
  fun speedOrSilenceSkippingMarksTheSegmentInexactUntilTheNextSegment() {
    val map = LoggeRythmSegmentMediaMap()
    map.onSegmentStarted(1, 44_100, 0)
    map.onPosition(1, 100, 2_000, exact = false)
    assertFalse(map.current!!.exact)
    map.onPosition(1, 200, 4_000, exact = true)
    assertFalse("inexactness sticks to the segment", map.current!!.exact)
    map.onSegmentStarted(2, 44_100, 0)
    assertTrue(map.current!!.exact)
  }

  @Test
  fun flushForgetsTheSegment() {
    val map = LoggeRythmSegmentMediaMap()
    map.onSegmentStarted(1, 44_100, 0)
    map.onFlush()
    assertNull(map.current)
    map.onPosition(1, 10, 10, exact = true)
    assertNull(map.current)
  }

  @Test(expected = IllegalArgumentException::class)
  fun anInvalidRateIsRejected() {
    LoggeRythmSegmentMediaMap().onSegmentStarted(1, 0, 0)
  }
}
