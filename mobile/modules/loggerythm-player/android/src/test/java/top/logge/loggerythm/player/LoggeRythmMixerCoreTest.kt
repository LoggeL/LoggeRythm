package top.logge.loggerythm.player

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.PI
import kotlin.math.sin
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class LoggeRythmMixerCoreTest {
  // At 1 kHz the default config is easy to read: block 10, declick 10, start 20, queue 200, ring 500.
  private val rate = 1000

  // ---- ring -----------------------------------------------------------------------------------

  @Test
  fun ringWrapsAroundAndKeepsOrder() {
    val ring = LoggeRythmPcmRing(capacityFrames = 7, channelCount = 2)
    var next = 0
    var expected = 0
    val out = ShortArray(14)
    val sizes = intArrayOf(3, 5, 1, 7, 2, 6, 4)
    repeat(200) { round ->
      val want = sizes[round % sizes.size]
      val src = ShortArray(want * 2) { i -> if (i % 2 == 0) (next + i / 2).toShort() else (-(next + i / 2)).toShort() }
      val written = ring.write(src, 0, want)
      assertTrue(written <= want)
      assertTrue(ring.availableFrames() <= 7)
      next += written
      val read = ring.read(out, 0, sizes[(round + 3) % sizes.size])
      for (f in 0 until read) {
        assertEquals(expected.toShort(), out[f * 2])
        assertEquals((-expected).toShort(), out[f * 2 + 1])
        expected++
      }
    }
    assertEquals(next.toLong(), ring.writtenFrames)
    assertEquals(expected.toLong(), ring.readFrames)
  }

  @Test
  fun ringByteBufferWriteTakesWholeFramesAndAdvancesPosition() {
    val ring = LoggeRythmPcmRing(capacityFrames = 4, channelCount = 2)
    val buffer = ByteBuffer.allocate(10 * 4).order(ByteOrder.nativeOrder())
    for (i in 0 until 20) buffer.putShort((i * 3).toShort())
    buffer.flip()
    assertEquals(4, ring.write(buffer))
    assertEquals(16, buffer.position())
    assertEquals(0, ring.write(buffer))
    val out = ShortArray(8)
    assertEquals(4, ring.read(out, 0, 4))
    assertEquals((0 until 8).map { (it * 3).toShort() }, out.toList())
    assertEquals(4, ring.write(buffer))
    assertEquals(32, buffer.position())

    val odd = ByteBuffer.allocate(6)
    try {
      ring.write(odd)
      fail("partial frame must be rejected")
    } catch (expectedFailure: IllegalArgumentException) {
      assertTrue(expectedFailure.message!!.contains("6 bytes"))
    }
  }

  @Test
  fun ringSurvivesConcurrentWriterThread() {
    val ring = LoggeRythmPcmRing(capacityFrames = 257, channelCount = 2)
    val total = 300_000
    val writerError = AtomicReference<Throwable?>(null)
    val writer = Thread {
      try {
        val random = Random(7)
        var next = 0
        val src = ShortArray(2 * 600)
        while (next < total) {
          val want = minOf(random.nextInt(1, 600), total - next)
          for (f in 0 until want) {
            src[f * 2] = (next + f).toShort()
            src[f * 2 + 1] = ((next + f) xor 0x5555).toShort()
          }
          var offset = 0
          while (offset < want) {
            val n = ring.write(src, offset, want - offset)
            if (n == 0) Thread.yield()
            offset += n
          }
          next += want
        }
      } catch (t: Throwable) {
        writerError.set(t)
      }
    }
    writer.start()
    val out = ShortArray(2 * 300)
    var expected = 0
    val random = Random(11)
    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30)
    while (expected < total) {
      assertTrue("reader timed out at frame $expected", System.nanoTime() < deadline)
      val n = ring.read(out, 0, random.nextInt(1, 300))
      if (n == 0) Thread.yield()
      for (f in 0 until n) {
        assertEquals("left at $expected", expected.toShort(), out[f * 2])
        assertEquals("right at $expected", (expected xor 0x5555).toShort(), out[f * 2 + 1])
        expected++
      }
    }
    writer.join(5_000)
    assertEquals(null, writerError.get())
    assertEquals(0, ring.availableFrames())
  }

  // ---- pass-through and mixing ----------------------------------------------------------------

  @Test
  fun singleChannelPassThroughIsBitExact() {
    val rig = Rig(rate = 44_100)
    val channel = rig.core.addChannel("primary")
    val random = Random(1)
    val pcm = ShortArray(3000 * 2) { random.nextInt(Short.MIN_VALUE.toInt(), Short.MAX_VALUE + 1).toShort() }
    pcm[0] = Short.MIN_VALUE
    pcm[1] = Short.MAX_VALUE
    val segment = channel.openSegment(44_100, 2)
    assertTrue(segment.write(bytes(pcm)))
    segment.stop()
    segment.play()
    rig.drain()
    assertEquals(pcm.size, rig.sink.heard.size)
    for (i in pcm.indices) assertTrue("sample $i", rig.sink.heard[i] == pcm[i] / 32768f)
    assertEquals(3000L, segment.positionFrames())
    assertEquals(segment.writtenFrames, segment.positionFrames())
    assertFalse(rig.sink.playing)
    assertTrue(rig.core.tick().idle)
    assertEquals(0L, rig.core.diagnostics().clippedFrames)
  }

  @Test
  fun passThroughStaysExactWhenSinkAcceptsPartialBlocks() {
    val rig = Rig(rate = rate, sinkCapacity = 45)
    val segment = rig.core.addChannel("primary").openSegment(rate, 2)
    val pcm = ShortArray(400 * 2) { (it * 37 - 9000).toShort() }
    assertEquals(400, segment.write(pcm, 0, 400))
    segment.stop()
    segment.play()
    rig.core.tick()
    assertEquals(45, rig.sink.queuedFrames())
    assertEquals(0L, segment.positionFrames())
    rig.drain(advance = 7)
    assertEquals(pcm.map { it / 32768f }, rig.sink.heard)
    assertEquals(400L, segment.positionFrames())
  }

  @Test
  fun monoIsDuplicatedToBothSides() {
    val rig = Rig(rate = rate)
    val segment = rig.core.addChannel("primary").openSegment(rate, 1)
    val pcm = ShortArray(50) { (it * 100).toShort() }
    segment.write(pcm, 0, 50)
    segment.stop()
    segment.play()
    rig.drain()
    for (i in 0 until 50) {
      assertTrue(rig.sink.left(i) == pcm[i] / 32768f)
      assertTrue(rig.sink.right(i) == pcm[i] / 32768f)
    }
  }

  @Test
  fun twoChannelsAreSummedInFloat() {
    val rig = Rig(rate = rate)
    val a = rig.core.addChannel("a").openSegment(rate, 2)
    val b = rig.core.addChannel("b").openSegment(rate, 2)
    val random = Random(3)
    val pa = ShortArray(300 * 2) { random.nextInt(-16000, 16000).toShort() }
    val pb = ShortArray(300 * 2) { random.nextInt(-16000, 16000).toShort() }
    a.write(pa, 0, 300)
    b.write(pb, 0, 300)
    a.stop()
    b.stop()
    a.play()
    b.play()
    rig.drain()
    assertEquals(600, rig.sink.heard.size)
    for (i in pa.indices) assertTrue("sample $i", rig.sink.heard[i] == pa[i] / 32768f + pb[i] / 32768f)
    assertEquals(300L, a.positionFrames())
    assertEquals(300L, b.positionFrames())
  }

  @Test
  fun sumAboveFullScaleIsHardLimitedCountedAndLogged() {
    val rig = Rig(rate = rate)
    val a = rig.core.addChannel("a").openSegment(rate, 2)
    val b = rig.core.addChannel("b").openSegment(rate, 2)
    a.write(dc(100, 24576, -24576), 0, 100)
    b.write(dc(100, 24576, -24576), 0, 100)
    a.stop()
    b.stop()
    a.play()
    b.play()
    rig.drain()
    for (i in 0 until 100) {
      assertEquals(1f, rig.sink.left(i))
      assertEquals(-1f, rig.sink.right(i))
    }
    assertEquals(100L, rig.core.diagnostics().clippedFrames)
    assertTrue(rig.errors.any { it.contains("hard-limited") })
    assertTrue(rig.sink.heard.none { it.isNaN() || it.isInfinite() })
  }

  // ---- gains ----------------------------------------------------------------------------------

  @Test
  fun baseGainAppliesExactlyBeforeAudioAndRampsAfterwards() {
    val rig = Rig(rate = rate)
    val channel = rig.core.addChannel("primary")
    channel.setBaseGain(0.5f)
    val segment = channel.openSegment(rate, 2)
    segment.write(dc(400, 16384, 16384), 0, 400)
    segment.play()
    rig.core.tick()
    rig.sink.advance(200)
    assertEquals(0.25f, rig.sink.left(0))
    val changeAt = rig.core.nextMixerFrame().toInt()
    channel.setBaseGain(1f)
    rig.step(100)
    rig.step(100)
    // Linear 0.5 -> 1.0 over the 10-frame declick length, then exactly 1.
    for (k in 0 until 10) assertEquals(0.5f * (0.5f + 0.05f * (k + 1)), rig.sink.left(changeAt + k), 1e-6f)
    assertEquals(0.5f, rig.sink.left(changeAt + 10))
    try {
      channel.setBaseGain(Float.NaN)
      fail("NaN gain must be rejected")
    } catch (expected: IllegalArgumentException) {
      assertTrue(expected.message!!.contains("NaN"))
    }
  }

  @Test
  fun equalPowerEnvelopesStartOnTheExactFrameAndKeepUnityPower() {
    val rig = Rig(rate = rate)
    val a = rig.core.addChannel("a")
    val b = rig.core.addChannel("b")
    rig.core.scheduleGainRamp(b, 0, 0, 0f, LoggeRythmGainCurve.LINEAR)
    rig.core.scheduleGainRamp(a, 50, 40, 0f, LoggeRythmGainCurve.EQUAL_POWER)
    rig.core.scheduleGainRamp(b, 50, 40, 1f, LoggeRythmGainCurve.EQUAL_POWER)
    val sa = a.openSegment(rate, 2)
    val sb = b.openSegment(rate, 2)
    sa.write(dc(150, 16384, 0), 0, 150)
    sb.write(dc(150, 0, 16384), 0, 150)
    sa.stop()
    sb.stop()
    sa.play()
    sb.play()
    rig.drain()
    for (f in 0 until 150) {
      val ga = rig.sink.left(f) / 0.5f
      val gb = rig.sink.right(f) / 0.5f
      when {
        f <= 50 -> {
          assertEquals("a at $f", 1f, ga)
          assertEquals("b at $f", 0f, gb)
        }
        f >= 90 -> {
          assertEquals("a at $f", 0f, ga)
          assertEquals("b at $f", 1f, gb)
        }
        else -> {
          assertEquals("b at $f", sin(PI / 2 * (f - 50) / 40.0).toFloat(), gb, 1e-6f)
          assertTrue("a falls at $f", ga < 1f && ga > 0f)
        }
      }
      assertEquals("power at $f", 1f, ga * ga + gb * gb, 1e-5f)
    }
    assertEquals(0f, a.transitionGainNow())
    assertEquals(1f, b.transitionGainNow())
  }

  @Test
  fun overlappingOrPastRampsAreRejectedLoudly() {
    val rig = Rig(rate = rate)
    val a = rig.core.addChannel("a")
    rig.core.scheduleGainRamp(a, 100, 50, 0f, LoggeRythmGainCurve.LINEAR)
    try {
      rig.core.scheduleGainRamp(a, 120, 10, 1f, LoggeRythmGainCurve.LINEAR)
      fail("overlap must throw")
    } catch (expected: IllegalStateException) {
      assertTrue(expected.message!!.contains("overlaps"))
    }
    val segment = a.openSegment(rate, 2)
    segment.write(dc(100, 1, 1), 0, 100)
    segment.play()
    rig.core.tick()
    try {
      rig.core.hold(a, 5, 10)
      fail("past frame must throw")
    } catch (expected: IllegalStateException) {
      assertTrue(expected.message!!.contains("already mixed"))
    }
  }

  // ---- drop / hold / splice -------------------------------------------------------------------

  @Test
  fun dropSkipsExactlyAtTheMixerFrameAndCountsAsPlayed() {
    val rig = Rig(rate = rate)
    val segment = rig.core.addChannel("primary").openSegment(rate, 2)
    segment.write(ramp(400), 0, 400)
    val op = rig.core.drop(segment, 100, 37)
    segment.play()
    rig.core.tick()
    assertEquals(LoggeRythmMixerCore.OpStatus.DONE, op.status)
    rig.sink.advance(100)
    rig.core.tick()
    assertEquals(137L, segment.positionFrames())
    rig.sink.advance(5)
    rig.core.tick()
    assertEquals(142L, segment.positionFrames())
    for (f in 0 until 100) assertEquals(f / 32768f, rig.sink.left(f))
    for (f in 100 until 105) assertEquals((f + 37) / 32768f, rig.sink.left(f))
    assertEquals(37L, rig.core.diagnostics().channels.single().droppedFrames)
    assertEquals(listOf(LoggeRythmMixerCore.Source("primary", 0, 137L)), rig.core.sourcesAt(100))
  }

  @Test
  fun holdInsertsSilenceWithoutConsuming() {
    val rig = Rig(rate = rate)
    val channel = rig.core.addChannel("primary")
    val segment = channel.openSegment(rate, 2)
    segment.write(ramp(300), 0, 300)
    segment.stop()
    val op = rig.core.hold(channel, 100, 25)
    segment.play()
    rig.core.tick()
    assertEquals(LoggeRythmMixerCore.OpStatus.DONE, op.status)
    rig.sink.advance(112)
    rig.core.tick()
    assertEquals(100L, segment.positionFrames())
    rig.drain()
    for (f in 100 until 125) assertEquals("held $f", 0f, rig.sink.left(f))
    assertEquals(100 / 32768f, rig.sink.left(125))
    assertEquals(25L, rig.core.diagnostics().channels.single().heldFrames)
    assertEquals(0L, rig.core.diagnostics().channels.single().underrunEvents)
  }

  @Test
  fun spliceCrossfadesLinearlyAtTheExactFrame() {
    val rig = Rig(rate = rate)
    val a = rig.core.addChannel("deck")
    val b = rig.core.addChannel("primary")
    rig.core.scheduleGainRamp(b, 0, 0, 0f, LoggeRythmGainCurve.LINEAR)
    val sa = a.openSegment(rate, 2)
    val sb = b.openSegment(rate, 2)
    sa.write(dc(200, 8192, 8192), 0, 200)
    sb.write(dc(200, 16384, 16384), 0, 200)
    sa.stop()
    sb.stop()
    val op = rig.core.splice(a, b, 60, 20)
    sa.play()
    sb.play()
    rig.drain()
    assertEquals(LoggeRythmMixerCore.OpStatus.DONE, op.status)
    for (f in 0 until 200) {
      val t = ((f - 60) / 20.0).coerceIn(0.0, 1.0).toFloat()
      assertEquals("frame $f", 0.25f * (1 - t) + 0.5f * t, rig.sink.left(f), 1e-6f)
    }
    assertEquals(0.25f, rig.sink.left(60))
    assertTrue(rig.reports.isEmpty())
  }

  @Test
  fun spliceToAnUnreadyChannelFailsVisiblyAndChangesNothing() {
    val rig = Rig(rate = rate)
    val a = rig.core.addChannel("deck")
    val b = rig.core.addChannel("primary")
    val sa = a.openSegment(rate, 2)
    b.openSegment(rate, 2)
    sa.write(dc(200, 8192, 8192), 0, 200)
    sa.stop()
    val op = rig.core.splice(a, b, 60, 20)
    sa.play()
    rig.drain()
    assertEquals(LoggeRythmMixerCore.OpStatus.FAILED, op.status)
    assertEquals("mixer-splice-target-not-ready", op.failure)
    assertEquals("mixer-splice-target-not-ready", rig.reports.single().first)
    assertTrue(rig.reports.single().second.contains("primary"))
    assertTrue(rig.errors.any { it.contains("mixer-splice-target-not-ready") })
    assertEquals(0.25f, rig.sink.left(150))
  }

  @Test
  fun dropThatCannotCompleteIsReported() {
    val rig = Rig(rate = rate)
    val segment = rig.core.addChannel("primary").openSegment(rate, 2)
    segment.write(ramp(80), 0, 80)
    segment.stop()
    val op = rig.core.drop(segment, 10, 500)
    segment.play()
    rig.drain()
    assertEquals(LoggeRythmMixerCore.OpStatus.FAILED, op.status)
    assertEquals("mixer-drop-incomplete", rig.reports.single().first)
    assertEquals(80L, segment.positionFrames())
  }

  // ---- pause / declick / release / flush ------------------------------------------------------

  @Test
  fun pausingTheOnlyChannelPausesTheSinkImmediatelyAndResumesSeamlessly() {
    val rig = Rig(rate = rate)
    val segment = rig.core.addChannel("primary").openSegment(rate, 2)
    val pcm = ramp(450)
    segment.write(pcm, 0, 450)
    segment.stop()
    segment.play()
    rig.step(50)
    rig.core.tick()
    val mixedBefore = rig.core.nextMixerFrame()
    val requests = rig.tickRequests
    segment.pause()
    assertTrue(rig.tickRequests > requests)
    val result = rig.core.tick()
    assertFalse(rig.sink.playing)
    assertFalse(result.sinkPlaying)
    assertTrue(result.idle)
    assertEquals(mixedBefore, rig.core.nextMixerFrame())
    assertEquals(50L, segment.positionFrames())
    segment.play()
    rig.drain()
    assertEquals(pcm.map { it / 32768f }, rig.sink.heard)
    assertEquals(450L, segment.positionFrames())
  }

  @Test
  fun pausingOneOfTwoChannelsRampsItOutAndBackIn() {
    val rig = Rig(rate = rate)
    val a = rig.core.addChannel("a").openSegment(rate, 2)
    val b = rig.core.addChannel("b").openSegment(rate, 2)
    a.write(dc(450, 16384, 0), 0, 450)
    b.write(dc(450, 0, 16384), 0, 450)
    a.play()
    b.play()
    rig.core.tick()
    val pauseAt = rig.core.nextMixerFrame().toInt()
    a.pause()
    assertFalse(a.isPlaying())
    rig.step(200)
    rig.step(200)
    for (k in 0 until 10) assertEquals("ramp-out $k", 0.5f * (9 - k) / 10f, rig.sink.left(pauseAt + k), 1e-6f)
    assertEquals(0f, rig.sink.left(pauseAt + 10))
    assertEquals(0.5f, rig.sink.right(pauseAt + 10))
    rig.step(1000)
    rig.core.tick()
    assertEquals((pauseAt + 10).toLong(), a.positionFrames())

    val resumeAt = rig.core.nextMixerFrame().toInt()
    a.play()
    rig.step(100)
    rig.step(100)
    for (k in 0 until 10) assertEquals("ramp-in $k", 0.5f * (k + 1) / 10f, rig.sink.left(resumeAt + k), 1e-6f)
    assertEquals(0.5f, rig.sink.left(resumeAt + 10))
  }

  @Test
  fun releasingOneOfTwoChannelsRampsOutAndDiscardsTheRest() {
    val rig = Rig(rate = rate)
    val a = rig.core.addChannel("a").openSegment(rate, 2)
    val b = rig.core.addChannel("b").openSegment(rate, 2)
    a.write(dc(450, 16384, 0), 0, 450)
    b.write(dc(450, 0, 16384), 0, 450)
    b.stop()
    a.play()
    b.play()
    rig.core.tick()
    val releaseAt = rig.core.nextMixerFrame().toInt()
    a.release()
    rig.drain()
    for (k in 0 until 10) assertEquals(0.5f * (9 - k) / 10f, rig.sink.left(releaseAt + k), 1e-6f)
    for (f in releaseAt + 10 until 450) assertEquals(0f, rig.sink.left(f))
    assertEquals(0, rig.sink.flushes)
    assertEquals(0, rig.core.diagnostics().channels.first().liveSegments)
    try {
      a.write(dc(1, 1, 1), 0, 1)
      fail("write after release must throw")
    } catch (expected: IllegalStateException) {
      assertTrue(expected.message!!.contains("released"))
    }
  }

  @Test
  fun releasingTheOnlyChannelFlushesStaleAudioAndTheNextSegmentStartsAtZero() {
    val rig = Rig(rate = rate)
    val channel = rig.core.addChannel("primary")
    val old = channel.openSegment(rate, 2)
    old.write(dc(400, 8192, 8192), 0, 400)
    old.play()
    rig.step(30)
    rig.core.tick()
    val heardBefore = rig.sink.heard.size
    old.release()
    val seeked = channel.openSegment(rate, 2)
    seeked.write(dc(100, 16384, 16384), 0, 100)
    seeked.stop()
    seeked.play()
    rig.drain()
    assertEquals(1, rig.sink.flushes)
    assertEquals(heardBefore + 200, rig.sink.heard.size)
    assertTrue(rig.sink.heard.drop(heardBefore).all { it == 0.5f })
    assertEquals(100L, seeked.positionFrames())
    // 230 frames were mixed, 30 played: the other 200 were stale and flushed.
    assertEquals(200L, rig.core.diagnostics().flushedFrames)
  }

  // ---- end of stream, underruns, positions ----------------------------------------------------

  @Test
  fun endOfStreamPositionReachesExactlyTheWrittenCount() {
    val rig = Rig(rate = rate)
    val segment = rig.core.addChannel("primary").openSegment(rate, 2)
    segment.write(ramp(123), 0, 123)
    segment.play()
    rig.step(40)
    rig.core.tick()
    assertEquals(40L, segment.positionFrames())
    segment.stop()
    try {
      segment.write(ramp(1), 0, 1)
      fail("write after stop must throw")
    } catch (expected: IllegalStateException) {
      assertTrue(expected.message!!.contains("stop"))
    }
    rig.step(80)
    rig.core.tick()
    assertEquals(120L, segment.positionFrames())
    assertTrue(rig.sink.playing)
    rig.step(80)
    val result = rig.core.tick()
    assertEquals(123L, segment.positionFrames())
    assertFalse(rig.sink.playing)
    assertTrue(result.idle)
    assertEquals(0L, rig.core.diagnostics().channels.single().underrunEvents)
  }

  @Test
  fun positionSubtractsFramesStillQueuedInTheSink() {
    val rig = Rig(rate = rate)
    val segment = rig.core.addChannel("primary").openSegment(rate, 2)
    segment.write(ramp(450), 0, 450)
    segment.play()
    rig.core.tick()
    assertEquals(200L, rig.core.diagnostics().mixedFrames)
    assertEquals(0L, segment.positionFrames())
    rig.sink.advance(73)
    rig.core.tick()
    assertEquals(73L, segment.positionFrames())
    assertEquals(273L, rig.core.diagnostics().mixedFrames)
  }

  @Test
  fun lateJoiningChannelMapsFromItsFirstMixerFrame() {
    val rig = Rig(rate = rate)
    val a = rig.core.addChannel("a").openSegment(rate, 2)
    a.write(ramp(450), 0, 450)
    a.play()
    rig.core.tick()
    val joinAt = rig.core.nextMixerFrame()
    val b = rig.core.addChannel("b").openSegment(rate, 2)
    b.write(dc(300, 1, 1), 0, 300)
    b.play()
    rig.core.tick()
    rig.sink.advance(joinAt)
    rig.core.tick()
    rig.sink.advance(42)
    rig.core.tick()
    assertEquals(joinAt + 42, a.positionFrames())
    assertEquals(42L, b.positionFrames())
    val sources = rig.core.sourcesAt(joinAt + 50)
    assertEquals(LoggeRythmMixerCore.Source("a", 0, joinAt + 50), sources[0])
    assertEquals(LoggeRythmMixerCore.Source("b", 0, 50L), sources[1])
  }

  @Test
  fun underrunInsertsSilenceHoldsPositionAndLogsRateLimited() {
    val rig = Rig(rate = rate)
    val a = rig.core.addChannel("a").openSegment(rate, 2)
    val bChannel = rig.core.addChannel("b")
    val b = bChannel.openSegment(rate, 2)
    a.write(dc(450, 8192, 0), 0, 450)
    b.write(dc(30, 0, 8192), 0, 30)
    a.play()
    b.play()
    rig.step(200)
    rig.step(200)
    rig.core.tick()
    for (f in 0 until 30) assertEquals(0.25f, rig.sink.right(f))
    for (f in 30 until 200) assertEquals(0f, rig.sink.right(f))
    assertEquals(30L, b.positionFrames())
    val diag = rig.core.diagnostics().channels.first { it.name == "b" }
    assertEquals(1L, diag.underrunEvents)
    assertTrue(diag.underrunFrames >= 170)
    assertEquals(1, rig.errors.count { it.contains("underrun on 'b'") })

    // Recovers, starves again inside the log interval: counted, but the log is suppressed.
    a.write(dc(400, 8192, 0), 0, 400)
    b.write(dc(30, 0, 8192), 0, 30)
    rig.step(200)
    rig.step(200)
    assertEquals(2L, rig.core.diagnostics().channels.first { it.name == "b" }.underrunEvents)
    assertEquals(1, rig.errors.count { it.contains("underrun on 'b'") })

    rig.now += 6_000_000_000L
    a.write(dc(400, 8192, 0), 0, 400)
    b.write(dc(30, 0, 8192), 0, 30)
    rig.step(200)
    rig.step(200)
    assertEquals(3L, rig.core.diagnostics().channels.first { it.name == "b" }.underrunEvents)
    assertTrue(rig.errors.last { it.contains("underrun on 'b'") }.contains("+1 similar suppressed"))
  }

  @Test
  fun singleChannelStarvationIsCountedAsOutputStarvation() {
    val rig = Rig(rate = rate)
    val segment = rig.core.addChannel("primary").openSegment(rate, 2)
    segment.write(ramp(50), 0, 50)
    segment.play()
    rig.step(100)
    rig.step(100)
    rig.step(100)
    assertEquals(50L, segment.positionFrames())
    val diag = rig.core.diagnostics()
    assertEquals(1L, diag.outputStarvations)
    assertEquals(0L, diag.channels.single().underrunEvents)
    assertTrue(rig.errors.any { it.contains("ran dry") })
  }

  @Test
  fun newSegmentStartsOnlyOnceTheStartThresholdIsBuffered() {
    val rig = Rig(rate = rate)
    val segment = rig.core.addChannel("primary").openSegment(rate, 2)
    segment.write(ramp(10), 0, 10)
    segment.play()
    rig.core.tick()
    assertEquals(0L, rig.core.diagnostics().mixedFrames)
    segment.write(ramp(10), 0, 10)
    rig.core.tick()
    assertEquals(20L, rig.core.diagnostics().mixedFrames)
  }

  // ---- segments and sample rates --------------------------------------------------------------

  @Test
  fun endedSegmentIsReplacedWithoutFlushAndPositionsRestart() {
    val rig = Rig(rate = rate)
    val channel = rig.core.addChannel("primary")
    val first = channel.openSegment(rate, 2)
    first.write(ramp(100), 0, 100)
    first.stop()
    first.play()
    rig.drain()
    assertEquals(100L, first.positionFrames())
    first.release()
    val second = channel.openSegment(rate, 2)
    assertEquals(1, second.id)
    second.write(ramp(60), 0, 60)
    second.stop()
    second.play()
    rig.core.tick()
    assertEquals(listOf(LoggeRythmMixerCore.Source("primary", 1, 5L)), rig.core.sourcesAt(105))
    rig.drain()
    assertEquals(0, rig.sink.flushes)
    assertEquals(60L, second.positionFrames())
    assertEquals(160, rig.sink.heard.size / 2)
  }

  @Test
  fun onlyChannelChangingRateRecreatesTheSink() {
    val rig = Rig(rate = rate)
    val channel = rig.core.addChannel("primary")
    val first = channel.openSegment(1000, 2)
    first.write(ramp(100), 0, 100)
    first.stop()
    first.play()
    rig.drain()
    first.release()
    val second = channel.openSegment(2000, 2)
    second.write(ramp(100), 0, 100)
    second.stop()
    second.play()
    rig.drain()
    assertEquals(listOf(1000, 2000), rig.sinks.map { it.sampleRate })
    assertTrue(rig.sinks[0].released)
    assertEquals(2000, rig.core.mixSampleRate())
    assertEquals(100L, second.positionFrames())
    assertTrue(rig.infos.any { it.contains("1000 Hz -> 2000 Hz") })
  }

  @Test
  fun secondChannelWithAnotherRateFailsLoudly() {
    val rig = Rig(rate = rate)
    val a = rig.core.addChannel("primary").openSegment(44_100, 2)
    val deckChannel = rig.core.addChannel("deck")
    a.play()
    try {
      deckChannel.openSegment(48_000, 2)
      fail("rate clash must throw")
    } catch (expected: LoggeRythmMixerRateMismatchException) {
      assertTrue(expected.message!!.contains("48000"))
      assertTrue(expected.message!!.contains("44100"))
    }
    a.pause()
    val deck = deckChannel.openSegment(48_000, 2)
    deck.play()
    try {
      a.play()
      fail("resuming at another rate must throw")
    } catch (expected: LoggeRythmMixerRateMismatchException) {
      assertEquals(44_100, expected.requestedRate)
      assertEquals(48_000, expected.runningRate)
    }
  }

  @Test
  fun unsupportedChannelCountIsRejected() {
    val rig = Rig(rate = rate)
    try {
      rig.core.addChannel("primary").openSegment(rate, 6)
      fail("6 channels must be rejected")
    } catch (expected: IllegalArgumentException) {
      assertTrue(expected.message!!.contains("6-channel"))
    }
  }

  // ---- failure --------------------------------------------------------------------------------

  @Test
  fun sinkFailurePoisonsEveryChannelWrite() {
    val rig = Rig(rate = rate)
    val segment = rig.core.addChannel("primary").openSegment(rate, 2)
    segment.write(ramp(400), 0, 400)
    segment.play()
    rig.core.tick()
    rig.sink.failOnWrite = IllegalStateException("dead AudioTrack")
    rig.sink.advance(100)
    try {
      rig.core.tick()
      fail("tick must rethrow the sink failure")
    } catch (expected: IllegalStateException) {
      assertEquals("dead AudioTrack", expected.message)
    }
    try {
      segment.write(ramp(1), 0, 1)
      fail("write must surface the mixer failure")
    } catch (expected: LoggeRythmMixerFailedException) {
      assertTrue(expected.message!!.contains("dead AudioTrack"))
    }
    try {
      rig.core.tick()
      fail("tick must keep failing")
    } catch (expected: LoggeRythmMixerFailedException) {
      assertNotNull(expected.cause)
    }
    assertTrue(rig.errors.any { it.contains("dead AudioTrack") })
  }

  @Test
  fun aDeadOutputIsReportedRebuiltAndPlaybackContinues() {
    val rig = Rig(rate = rate)
    val segment = rig.core.addChannel("primary").openSegment(rate, 2)
    segment.write(dc(450, 8192, 8192), 0, 450)
    segment.play()
    rig.step(50)
    val first = rig.sink
    first.failOnWrite = LoggeRythmMixerOutputException("audioserver died")
    rig.step(0)
    assertTrue("the dead sink is released", first.released)
    assertEquals(listOf("mixer-output-failed"), rig.reports.map { it.first })
    // within the retry interval nothing is rebuilt, afterwards a new sink takes over
    rig.step(0)
    assertEquals(1, rig.sinks.size)
    rig.now += 50_000_000L
    rig.step(0)
    assertEquals(2, rig.sinks.size)
    assertEquals(listOf("mixer-output-failed", "mixer-output-rebuilt"), rig.reports.map { it.first })
    // the queued frames of the dead sink are lost (counted as played), the rest keeps flowing
    assertEquals(1L, rig.core.diagnostics().outputFailures)
    assertTrue(rig.core.diagnostics().flushedFrames > 0)
    segment.write(dc(10, 1, 1), 0, 10)
    segment.stop()
    rig.drain()
    assertEquals(460L, segment.positionFrames())
  }

  @Test
  fun anOutputThatStaysDownFailsTheWritesUntilAPlayerOpensANewOutput() {
    var failBuilds = false
    val rig = Rig(rate = rate, sinkFactoryGate = { if (failBuilds) throw LoggeRythmMixerOutputException("no AudioTrack") })
    val channel = rig.core.addChannel("primary")
    val segment = channel.openSegment(rate, 2)
    segment.write(dc(400, 1, 1), 0, 400)
    segment.play()
    rig.step(10)
    failBuilds = true
    rig.sink.failOnWrite = LoggeRythmMixerOutputException("dead")
    rig.step(0)
    // retries every 50 ms for 2 s, still loud only once until it gives up
    repeat(45) {
      rig.now += 50_000_000L
      rig.core.tick()
    }
    assertEquals(listOf("mixer-output-failed", "mixer-output-unavailable"), rig.reports.map { it.first })
    try {
      segment.write(dc(1, 1, 1), 0, 1)
      fail("writes must fail once the output stayed down")
    } catch (expected: LoggeRythmMixerFailedException) {
      assertTrue(expected.message!!.contains("unavailable"))
    }
    assertFalse("not an internal failure", rig.core.isFailed())
    // the player errors out and re-prepares: its new output tries again
    segment.release()
    failBuilds = false
    val retry = channel.openSegment(rate, 2)
    retry.write(dc(100, 1, 1), 0, 100)
    retry.play()
    rig.now += 50_000_000L
    rig.step(10)
    assertEquals("mixer-output-rebuilt", rig.reports.last().first)
  }

  @Test
  fun bluetoothOutputStartsEvenWhenItsThresholdExceedsTheNormalQueueBudget() {
    // Pixel 10, BLE headset: AudioFlinger waited for 10,608 or 12,376 frames at 44.1 kHz.
    for (threshold in listOf(10_608, 12_376)) {
      val rig = Rig(rate = 44_100, sinkCapacity = threshold, startThresholdFrames = threshold)
      val segment = rig.core.addChannel("primary").openSegment(44_100, 2)
      val pcm = ramp(22_050)
      assertEquals(22_050, segment.write(pcm, 0, 22_050))
      segment.stop()
      segment.play()
      rig.step(441)
      rig.core.tick()
      assertEquals("playback head at threshold $threshold", 441L, segment.positionFrames())
      rig.drain()
      assertEquals(pcm.map { it / 32768f }, rig.sink.heard)
    }
  }

  @Test
  fun routeChangeDuringStartupUsesTheNewThresholdAndKeepsTheNormalSpeakerBudget() {
    val rig = Rig(rate = 44_100, sinkCapacity = 12_376)
    val segment = rig.core.addChannel("primary").openSegment(44_100, 2)
    segment.write(ramp(22_050), 0, 22_050)
    segment.play()
    rig.core.tick()
    assertEquals(8_820, rig.sink.queuedFrames())
    rig.sink.startThresholdFrames = 12_376
    rig.step(4_410)
    rig.sink.startThresholdFrames = 8_820
    rig.core.tick()
    assertEquals(4_410L, segment.positionFrames())
    assertEquals(8_820, rig.sink.queuedFrames())
  }

  @Test
  fun aTailBelowTheStartThresholdIsHeardAndFinishes() {
    // Without silence behind it, AudioTrack never starts such a tail and the player reports P1003.
    for (threshold in listOf(8_820, 12_376)) {
      for (frames in listOf(2_000, 5_000)) {
        val rig = Rig(rate = 44_100, sinkCapacity = threshold, startThresholdFrames = threshold)
        val segment = rig.core.addChannel("primary").openSegment(44_100, 2)
        val pcm = ramp(frames)
        segment.write(pcm, 0, frames)
        segment.play()
        rig.step(441)
        assertEquals("an unfinished stream waits for its PCM", frames.toLong(), rig.core.diagnostics().mixedFrames)
        assertEquals(0L, rig.core.diagnostics().paddedFrames)

        segment.stop()
        rig.step(441)
        rig.core.tick()
        assertEquals("position counts only the segment's own frames", 441L, segment.positionFrames())
        assertEquals((threshold - frames).toLong(), rig.core.diagnostics().paddedFrames)
        rig.drain(441)
        assertEquals(frames.toLong(), segment.positionFrames())
        assertEquals(pcm.map { it / 32768f }, rig.sink.heard.take(frames * 2))
        assertTrue("only silence follows", rig.sink.heard.drop(frames * 2).all { it == 0f })
        val d = rig.core.diagnostics()
        assertEquals(0L, d.outputStarvations)
        assertEquals(0L, d.channels.single().underrunEvents)
        assertEquals(emptyList<String>(), rig.errors)
        assertEquals(emptyList<Pair<String, String>>(), rig.reports)
      }
    }
  }

  @Test
  fun aShortTailAfterASeekIsHeard() {
    val threshold = 12_376
    val rig = Rig(rate = 44_100, sinkCapacity = threshold, startThresholdFrames = threshold)
    val channel = rig.core.addChannel("primary")
    val before = channel.openSegment(44_100, 2)
    before.write(dc(22_050, 100, 100), 0, 22_050)
    before.play()
    repeat(5) { rig.step(441) }
    // the seek flushes the player's output and opens a new one close to the end of the track
    before.release()
    val tail = channel.openSegment(44_100, 2)
    tail.write(dc(2_000, 200, 200), 0, 2_000)
    tail.stop()
    tail.play()
    rig.drain(441)
    assertEquals(2_000L, tail.positionFrames())
    assertEquals(2_000, rig.sinks.flatMap { it.heard }.count { it == 200 / 32768f } / 2)
    assertEquals(0L, rig.core.diagnostics().outputStarvations)
  }

  @Test
  fun aTailPausedBelowTheStartThresholdResumes() {
    val threshold = 8_820
    val rig = Rig(rate = 44_100, sinkCapacity = threshold, startThresholdFrames = threshold)
    val segment = rig.core.addChannel("primary").openSegment(44_100, 2)
    segment.write(dc(9_000, 100, 100), 0, 9_000)
    segment.stop()
    segment.play()
    repeat(10) { rig.step(441) }
    assertEquals("a moving output needs no silence", 0L, rig.core.diagnostics().paddedFrames)
    segment.pause()
    rig.step(441)
    val paused = segment.positionFrames()
    segment.play()
    rig.core.tick()
    assertEquals(threshold, rig.sink.queuedFrames())
    assertEquals(paused, segment.positionFrames())
    rig.drain(441)
    assertEquals(9_000L, segment.positionFrames())
  }

  @Test
  fun aFollowingSegmentWithPcmTakesThePlaceOfTheSilence() {
    val threshold = 8_820
    val rig = Rig(rate = 44_100, sinkCapacity = threshold, startThresholdFrames = threshold)
    val channel = rig.core.addChannel("primary")
    val tail = channel.openSegment(44_100, 2)
    tail.write(dc(2_000, 100, 100), 0, 2_000)
    tail.stop()
    tail.play()
    val next = channel.openSegment(44_100, 2)
    next.write(dc(20_000, 200, 200), 0, 20_000)
    next.stop()
    next.play()
    rig.drain(441)
    assertEquals(0L, rig.core.diagnostics().paddedFrames)
    assertEquals(22_000 * 2, rig.sink.heard.size)
    assertEquals(200 / 32768f, rig.sink.left(2_000), 0f)
    assertEquals(20_000L, next.positionFrames())
  }

  @Test
  fun aFollowingSegmentThatIsStillBufferingIsNotDelayedBySilence() {
    val threshold = 8_820
    val rig = Rig(rate = 44_100, sinkCapacity = threshold, startThresholdFrames = threshold)
    val channel = rig.core.addChannel("primary")
    val tail = channel.openSegment(44_100, 2)
    tail.write(dc(2_000, 100, 100), 0, 2_000)
    tail.stop()
    tail.play()
    val next = channel.openSegment(44_100, 2)
    next.play()
    rig.step(441)
    assertEquals(0L, rig.core.diagnostics().paddedFrames)
    next.write(dc(20_000, 200, 200), 0, 20_000)
    rig.step(441)
    rig.step(2_000)
    assertEquals(200 / 32768f, rig.sink.left(2_000), 0f)
  }

  @Test
  fun leftoverSilenceDoesNotDelayASegmentThatStartsAfterTheTailWasHeard() {
    val threshold = 12_376
    val rig = Rig(rate = 44_100, sinkCapacity = threshold, startThresholdFrames = threshold)
    val channel = rig.core.addChannel("primary")
    val tail = channel.openSegment(44_100, 2)
    tail.write(dc(441, 100, 100), 0, 441)
    tail.stop()
    tail.play()
    rig.step(441)
    rig.core.tick()
    assertEquals(441L, tail.positionFrames())
    tail.release()
    val next = channel.openSegment(44_100, 2)
    next.write(dc(20_000, 200, 200), 0, 20_000)
    next.play()
    rig.step(441)
    assertEquals(1, rig.sink.flushes)
    rig.step(441)
    assertEquals(200 / 32768f, rig.sink.left(441), 0f)
    assertEquals(441L, tail.positionFrames())
  }

  @Test
  fun aShortTailIsHeardBeforeASegmentWithAnotherRate() {
    val threshold = 8_820
    val rig = Rig(rate = 44_100, sinkCapacity = threshold, startThresholdFrames = threshold)
    val channel = rig.core.addChannel("primary")
    val tail = channel.openSegment(44_100, 2)
    tail.write(dc(2_000, 100, 100), 0, 2_000)
    tail.stop()
    tail.play()
    // DefaultAudioSink drains the old output before it opens one with another format
    rig.drain(441)
    assertEquals(2_000L, tail.positionFrames())
    tail.release()
    val next = channel.openSegment(48_000, 2)
    next.write(dc(2_000, 200, 200), 0, 2_000)
    next.stop()
    next.play()
    rig.drain(480)
    assertEquals(2_000L, next.positionFrames())
    assertEquals(listOf(44_100, 48_000), rig.sinks.map { it.sampleRate })
    assertEquals(2_000, rig.sinks[0].heard.count { it == 100 / 32768f } / 2)
    assertEquals(200 / 32768f, rig.sinks[1].left(0), 0f)
    assertEquals(2_000, rig.sinks[1].heard.count { it == 200 / 32768f } / 2)
    assertEquals(0L, rig.core.diagnostics().outputStarvations)
  }

  @Test
  fun theQueueBudgetCountsWhatLeftTheSinkNotWhatWasHeard() {
    // 150 frames of downstream latency (a Bluetooth link): heard lags the track's head
    val rig = Rig(rate = rate, latencyFrames = 150)
    val segment = rig.core.addChannel("primary").openSegment(rate, 2)
    segment.write(dc(500, 1, 1), 0, 500)
    segment.play()
    rig.step(100)
    rig.step(100)
    rig.core.tick()
    val d = rig.core.diagnostics()
    // 200 frames sit inside the track on top of the 150 still on their way to the speaker
    assertEquals(200L + 150L, d.mixedFrames - d.playedFrames)
  }

  @Test
  fun aCallbackForAFrameTheMixerAlreadyPassedFiresAtTheNextFrame() {
    val rig = Rig(rate = rate)
    val segment = rig.core.addChannel("primary").openSegment(rate, 2)
    segment.write(dc(400, 1, 1), 0, 400)
    segment.play()
    rig.step(0)
    val passed = rig.core.nextMixerFrame() - 50
    try {
      rig.core.scheduleCallback(passed) {}
      fail("an absolute callback in the past is a programming error")
    } catch (expected: IllegalStateException) {
      assertTrue(expected.message!!.contains("already mixed"))
    }
    var firedAt = -1L
    val op = rig.core.scheduleCallbackAtOrAfter(passed) { firedAt = it }
    assertEquals(rig.core.nextMixerFrame(), op.mixerFrame)
    rig.step(100)
    rig.step(100)
    assertEquals(op.mixerFrame, firedAt)
  }

  @Test
  fun aThrowingReportDoesNotLoseTheRestOfTheBatch() {
    val rig = Rig(rate = rate, reporterThrowsFor = "mixer-drop-segment-gone")
    val channel = rig.core.addChannel("primary")
    val segment = channel.openSegment(rate, 2)
    segment.write(dc(400, 1, 1), 0, 400)
    segment.play()
    rig.step(0)
    segment.stop()
    rig.drain()
    val fresh = channel.openSegment(rate, 2)
    var fired = 0
    rig.core.drop(segment, rig.core.nextMixerFrame(), 10)
    rig.core.scheduleCallback(rig.core.nextMixerFrame()) { fired++ }
    fresh.write(dc(100, 1, 1), 0, 100)
    fresh.play()
    try {
      rig.core.tick()
      fail("the reporter's failure must surface")
    } catch (expected: IllegalStateException) {
      assertTrue(expected.message!!.contains("reporter"))
    }
    assertEquals("the callback of the same batch still ran", 1, fired)
  }

  @Test
  fun cleanupCallsWorkAfterAnInternalFailure() {
    val rig = Rig(rate = rate)
    val channel = rig.core.addChannel("primary")
    val segment = channel.openSegment(rate, 2)
    segment.write(ramp(400), 0, 400)
    segment.play()
    rig.core.tick()
    rig.sink.failOnWrite = IllegalStateException("broken")
    rig.sink.advance(100)
    try {
      rig.core.tick()
      fail("internal failure")
    } catch (_: IllegalStateException) {
    }
    rig.core.retargetGain(channel, 10, 1f, LoggeRythmGainCurve.LINEAR)
    rig.core.clearAlignment(channel)
    rig.core.disarmBoundaryMute(channel)
    rig.core.discardQueuedAudio()
    segment.pause()
    assertTrue(rig.core.isFailed())
  }

  @Test
  fun anArmedBoundaryMuteSilencesTheSegmentFromTheStreamBoundary() {
    val rig = Rig(rate = rate)
    val channel = rig.core.addChannel("primary")
    val segment = channel.openSegment(rate, 2)
    rig.core.armBoundaryMute(channel, segment, 10)
    segment.write(dc(300, 16384, 16384), 0, 300)
    // the sink reports the next item's stream starting at segment frame 300 (A ends there)
    segment.markStreamBoundary(300)
    segment.write(dc(200, 16384, 16384), 0, 200)
    segment.stop()
    segment.play()
    rig.drain()
    for (f in 0 until 300) assertEquals(0.5f, rig.sink.left(f))
    for (k in 0 until 10) assertEquals(0.5f * (9 - k) / 10f, rig.sink.left(300 + k), 1e-6f)
    for (f in 310 until 500) assertEquals(0f, rig.sink.left(f))
    // disarmed: a later boundary of the next segment is not muted
    rig.core.disarmBoundaryMute(channel)
    val next = channel.openSegment(rate, 2)
    next.markStreamBoundary(5)
    assertEquals(1f, next.boundaryGain(10))
  }

  @Test
  fun discardingTheQueueFlushesAndEndsAPauseRampAtSilence() {
    val rig = Rig(rate = rate)
    val a = rig.core.addChannel("a").openSegment(rate, 2)
    val b = rig.core.addChannel("b").openSegment(rate, 2)
    a.write(dc(450, 8000, 8000), 0, 450)
    b.write(dc(450, 8000, 8000), 0, 450)
    a.play()
    b.play()
    rig.step(50)
    a.pause() // declicks next to the running b
    b.pause()
    rig.core.discardQueuedAudio()
    rig.core.tick()
    assertEquals(1, rig.sink.flushes)
    assertEquals(0, rig.sink.queuedFrames())
    assertFalse(a.isPlaying())
    val consumed = a.consumedFrames()
    rig.core.tick()
    assertEquals("the rest of the pause ramp is not mixed after the flush", consumed, a.consumedFrames())
    assertEquals(0, rig.sink.queuedFrames())
  }

  // ---- Smart handoff primitives --------------------------------------------------------------

  @Test
  fun sameContentSpliceWithIdentityCheckIsSampleContinuous() {
    val rig = Rig(rate = rate)
    val deck = rig.core.addChannel("deck")
    val primary = rig.core.addChannel("primary")
    rig.core.scheduleGainRamp(primary, 0, 0, 0f, LoggeRythmGainCurve.LINEAR)
    val content = noise(seed = 5, frames = 2_000)
    val sd = deck.openSegment(rate, 2)
    val sp = primary.openSegment(rate, 2)
    sd.write(content, 0, 400)
    sp.write(content, 0, 400) // same song, same position: what the aligner produces
    sd.play()
    sp.play()
    rig.core.tick()
    val op = rig.core.splice(deck, primary, 300, 10, identicalFrames = 40, report = false)
    var written = 400
    repeat(300) {
      if (written < 2_000) {
        // both rings drain at the same rate (the muted primary is mixed too), so they take the same
        val n = sd.write(content, written, minOf(200, 2_000 - written))
        assertEquals(n, sp.write(content, written, n))
        written += n
      } else if (!sd.isPlaying() && !sp.isPlaying()) {
        return@repeat
      }
      rig.step(10)
      if (written == 2_000 && op.status == LoggeRythmMixerCore.OpStatus.DONE && sd.isPlaying()) {
        sd.pause()
        sd.release()
        sp.stop()
      }
    }
    rig.drain()
    assertEquals(LoggeRythmMixerCore.OpStatus.DONE, op.status)
    assertTrue(rig.reports.isEmpty())
    val heard = rig.sink.heard.size / 2
    assertTrue("heard $heard", heard >= 1_900)
    var zeroRun = 0
    for (f in 0 until heard) {
      for (c in 0..1) {
        val expected = content[f * 2 + c] / 32768f
        val actual = rig.sink.heard[f * 2 + c]
        // the deck alone at gain 1, then the primary alone at gain 1: bit-exact; in the 10 frame
        // ramp both carry the same sample, so only float rounding (far below one LSB) remains
        if (f in 300 until 310) assertEquals("ramp frame $f", expected, actual, 1e-6f) else assertTrue("frame $f", expected == actual)
      }
      zeroRun = if (rig.sink.left(f) == 0f && rig.sink.right(f) == 0f) zeroRun + 1 else 0
      assertTrue("zero run at $f", zeroRun < 2)
    }
  }

  @Test
  fun spliceWithIdentityCheckRefusesDifferentContentAndLeavesTheFailureToTheCaller() {
    val rig = Rig(rate = rate)
    val deck = rig.core.addChannel("deck")
    val primary = rig.core.addChannel("primary")
    rig.core.scheduleGainRamp(primary, 0, 0, 0f, LoggeRythmGainCurve.LINEAR)
    val content = noise(seed = 6, frames = 400)
    val shifted = ShortArray(content.size) { if (it < 2) 0 else content[it - 2] } // one frame late
    val sd = deck.openSegment(rate, 2)
    val sp = primary.openSegment(rate, 2)
    sd.write(content, 0, 400)
    sp.write(shifted, 0, 400)
    sd.stop()
    sp.stop()
    val op = rig.core.splice(deck, primary, 100, 10, identicalFrames = 40, report = false)
    sd.play()
    sp.play()
    rig.drain()
    assertEquals(LoggeRythmMixerCore.OpStatus.FAILED, op.status)
    assertEquals("mixer-splice-content-mismatch", op.failure)
    assertTrue(op.message!!.contains("differ from frame 0"))
    assertTrue("caller owns the report", rig.reports.isEmpty())
    assertTrue(rig.errors.any { it.contains("mixer-splice-content-mismatch") })
    // nothing changed: the deck stays audible, the primary muted
    assertEquals(content[150 * 2] / 32768f, rig.sink.left(150))
  }

  @Test
  fun callbacksFireAtTheirFrameOutsideTheLock() {
    val rig = Rig(rate = rate)
    val segment = rig.core.addChannel("primary").openSegment(rate, 2)
    segment.write(ramp(400), 0, 400)
    segment.stop()
    val fired = ArrayList<Pair<Long, Long>>()
    rig.core.scheduleCallback(123) { frame ->
      // outside the lock: calling back into the core must not deadlock or nest
      fired += frame to rig.core.nextMixerFrame()
      rig.core.scheduleCallback(rig.core.nextMixerFrame() + 7) { second -> fired += second to -1L }
    }
    segment.play()
    rig.drain()
    assertEquals(123L, fired[0].first)
    assertTrue("callback ran after its tick mixed on", fired[0].second >= 123L)
    assertEquals(fired[0].second + 7, fired[1].first)
  }

  @Test
  fun retargetStartsFromTheCurrentGainAndReplacesTheRunningEnvelope() {
    val rig = Rig(rate = rate)
    val a = rig.core.addChannel("primary")
    val segment = a.openSegment(rate, 2)
    segment.write(dc(400, 16384, 16384), 0, 400)
    segment.stop()
    rig.core.scheduleGainRamp(a, 0, 200, 0f, LoggeRythmGainCurve.LINEAR)
    segment.play()
    rig.core.tick() // mixes 0..199 (queue limit)
    assertEquals(200L, rig.core.nextMixerFrame())
    rig.core.retargetGain(a, 0, 1f, LoggeRythmGainCurve.LINEAR)
    rig.drain()
    assertEquals(0.5f * (1 - 199 / 200f), rig.sink.left(199), 1e-6f)
    assertEquals(0.5f, rig.sink.left(200))
  }

  @Test
  fun clearAlignmentCancelsHoldsAndWaitingDrops() {
    val rig = Rig(rate = rate)
    val channel = rig.core.addChannel("primary")
    val segment = channel.openSegment(rate, 2)
    segment.write(ramp(100), 0, 100)
    segment.play()
    val hold = rig.core.hold(channel, 0, 500)
    rig.core.tick()
    assertEquals(LoggeRythmMixerCore.OpStatus.DONE, hold.status)
    assertTrue(channel.alignmentPending())
    rig.core.clearAlignment(channel)
    assertTrue(!channel.alignmentPending())
    val drop = rig.core.drop(segment, rig.core.nextMixerFrame(), 10_000)
    rig.core.clearAlignment(channel)
    assertEquals(LoggeRythmMixerCore.OpStatus.CANCELLED, drop.status)
    assertTrue(!channel.alignmentPending())
  }

  @Test
  fun waitingForADropIsSilenceButNotAnUnderrun() {
    val rig = Rig(rate = rate)
    val deck = rig.core.addChannel("deck")
    val primary = rig.core.addChannel("primary")
    val sd = deck.openSegment(rate, 2)
    val sp = primary.openSegment(rate, 2)
    sd.write(dc(500, 100, 100), 0, 500)
    sp.write(ramp(300), 0, 300)
    sd.play()
    sp.play()
    rig.core.tick() // 200 frames mixed, 100 of the primary left
    val drop = rig.core.drop(sp, rig.core.nextMixerFrame(), 300)
    rig.step(50)
    rig.step(50)
    assertEquals(LoggeRythmMixerCore.OpStatus.PENDING, drop.status)
    sp.write(ramp(400), 0, 400)
    rig.step(50)
    assertEquals(LoggeRythmMixerCore.OpStatus.DONE, drop.status)
    val primaryDiag = rig.core.diagnostics().channels.single { it.name == "primary" }
    assertEquals(0L, primaryDiag.underrunEvents)
    assertTrue(primaryDiag.dropWaitFrames > 0)
  }

  @Test
  fun releasingTheDeckKeepsAPausedPrimarysQueuedAudio() {
    val rig = Rig(rate = rate)
    val primary = rig.core.addChannel("primary")
    val deck = rig.core.addChannel("deck")
    val sp = primary.openSegment(rate, 2)
    val sd = deck.openSegment(rate, 2)
    sp.write(dc(500, 1000, 1000), 0, 500)
    sd.write(dc(500, 0, 0), 0, 500)
    sp.play()
    sd.play()
    rig.core.tick() // 200 frames of both queued
    rig.core.retargetGain(deck, 0, 0f, LoggeRythmGainCurve.LINEAR)
    sp.pause() // user pause: the primary declicks next to the running deck
    rig.core.tick()
    sd.pause()
    sd.release()
    rig.core.tick()
    assertEquals("the primary's queued frames stay in the output", 0, rig.sink.flushes)
  }

  // ---- guarded splice (DJ joins) -------------------------------------------------------------

  @Test
  fun guardedSpliceRunsWhenBothChannelsFedContinuously() {
    val g = GuardRig()
    g.startDeck(afterMixerFrames = 300)
    val (op, guard) = g.scheduleGuardedSplice(lead = 50)
    val s = op.mixerFrame
    // the deck joined later, so the two segments sit at different frames: the guard pins both
    assertTrue("from ${guard.fromFrame} to ${guard.toFrame}", guard.fromFrame != guard.toFrame)
    g.runUntilHeard(s + g.ramp + 100)
    assertEquals(LoggeRythmMixerCore.OpStatus.DONE, op.status)
    assertEquals(null, op.failure)
    val sink = g.rig.sink
    // before S only the primary sounds (the deck is muted): bit-exact
    for (f in s - 100 until s) {
      assertTrue("frame $f", g.primaryLeft(guard.fromFrame - (s - f)) == sink.left(f.toInt()))
    }
    // the ramp starts on S exactly: from = primary at fromFrame + k, to = deck at toFrame + k
    for (k in 0 until g.ramp) {
      val t = k.toDouble() / g.ramp
      val a = g.primaryLeft(guard.fromFrame + k).toDouble()
      val b = g.deckLeft(guard.toFrame + k).toDouble()
      assertEquals("ramp frame $k", (1 - t) * a + t * b, sink.left((s + k).toInt()).toDouble(), 1e-6)
    }
    for (k in g.ramp.toLong() until g.ramp + 100L) {
      assertTrue("after ramp $k", g.deckLeft(guard.toFrame + k) == sink.left((s + k).toInt()))
    }
    assertEquals(0f, g.primary.transitionGainNow())
    assertEquals(1f, g.deck.transitionGainNow())
    assertTrue(g.rig.reports.isEmpty())
    assertTrue(g.rig.errors.toString(), g.rig.errors.isEmpty())
  }

  @Test
  fun guardFailsWhenFromUnderrunsBeforeTheFrame() {
    val g = GuardRig()
    g.startDeck(afterMixerFrames = 300)
    val (op, guard) = g.scheduleGuardedSplice(lead = 150)
    // the primary's producer delivers only up to 10 frames before the guarded frame
    g.primaryStopAt = guard.fromFrame - 10
    g.runUntilMixed(op.mixerFrame + g.ramp + 100)
    assertGuardFailedAndNothingChanged(g, op)
    assertTrue(op.message!!, op.message!!.contains("primary#0 at frame ${guard.fromFrame - 10}, expected ${guard.fromFrame}"))
    assertEquals("the underrun itself is logged too", 1L, g.rig.core.diagnostics().channels.single { it.name == "primary" }.underrunEvents)
  }

  @Test
  fun guardFailsWhenToSegmentWasReplaced() {
    val g = GuardRig()
    g.startDeck(afterMixerFrames = 300)
    val (op, guard) = g.scheduleGuardedSplice(lead = 150)
    // a new deck segment replaces the guarded one before the frame; it is ready, but not the one
    g.runUntilMixed(op.mixerFrame - 100)
    g.replaceDeckSegment()
    g.runUntilMixed(op.mixerFrame + g.ramp + 100)
    assertGuardFailedAndNothingChanged(g, op)
    assertTrue(guard.toSegment !== g.sd)
    assertTrue(op.message!!, op.message!!.contains("deck feeds ${g.sd.label}, not ${guard.toSegment.label}"))
  }

  @Test
  fun guardFailsWhenFromGetsHeld() {
    val g = GuardRig()
    g.startDeck(afterMixerFrames = 300)
    val (op, guard) = g.scheduleGuardedSplice(lead = 150)
    val hold = g.rig.core.hold(g.primary, op.mixerFrame - 5, 20)
    g.runUntilMixed(op.mixerFrame + g.ramp + 100)
    assertEquals(LoggeRythmMixerCore.OpStatus.DONE, hold.status)
    assertGuardFailedAndNothingChanged(g, op)
    assertTrue(op.message!!, op.message!!.contains("primary is not feeding: primary#0 at frame ${guard.fromFrame - 5}, expected ${guard.fromFrame}"))
  }

  @Test
  fun segmentFrameAtIsTheInverseOfMixerFrameAtAndRefusesHeldSegments() {
    val g = GuardRig()
    g.startDeck(afterMixerFrames = 300)
    val core = g.rig.core
    val next = core.nextMixerFrame()
    for (seg in listOf(g.sp, g.sd)) {
      for (ahead in listOf(0L, 1L, 37L, 1_000L)) {
        val segFrame = core.segmentFrameAt(seg, next + ahead)
        assertEquals(seg.consumedFrames() + ahead, segFrame)
        assertEquals(next + ahead, core.mixerFrameAt(seg, segFrame))
      }
    }
    assertTrue(core.segmentFrameAt(g.sp, next) != core.segmentFrameAt(g.sd, next))
    val past = runCatching { core.segmentFrameAt(g.sp, next - 1) }.exceptionOrNull()
    assertTrue("$past", past is IllegalArgumentException && past.message!!.contains("already mixed"))

    // a scheduled hold is invisible here (the caller checks alignmentPending), an executed one refuses
    core.hold(g.primary, next, 30)
    assertTrue(g.primary.alignmentPending())
    assertEquals(g.sp.consumedFrames() + 5, core.segmentFrameAt(g.sp, next + 5))
    g.step()
    val held = runCatching { core.segmentFrameAt(g.sp, core.nextMixerFrame()) }.exceptionOrNull()
    assertTrue("$held", held is IllegalStateException && held.message!!.contains("Cannot predict segment frame for primary#0"))
    val heldInverse = runCatching { core.mixerFrameAt(g.sp, g.sp.consumedFrames()) }.exceptionOrNull()
    assertTrue("$heldInverse", heldInverse is IllegalStateException && heldInverse.message!!.contains("Cannot predict mixer frame"))
    // the unheld deck still answers
    assertEquals(g.sd.consumedFrames(), core.segmentFrameAt(g.sd, core.nextMixerFrame()))

    // a waiting drop and a paused segment refuse as well
    core.drop(g.sd, core.nextMixerFrame(), 100_000)
    g.step()
    val dropping = runCatching { core.segmentFrameAt(g.sd, core.nextMixerFrame()) }.exceptionOrNull()
    assertTrue("$dropping", dropping is IllegalStateException)
    val paused = g.deck.openSegment(rate, 2)
    val notFront = runCatching { core.segmentFrameAt(paused, core.nextMixerFrame()) }.exceptionOrNull()
    assertTrue("$notFront", notFront is IllegalStateException)
  }

  @Test
  fun guardMustBelongToTheSplicedChannels() {
    val g = GuardRig()
    g.startDeck(afterMixerFrames = 300)
    val core = g.rig.core
    val at = core.nextMixerFrame() + 50
    val swapped = LoggeRythmMixerCore.SpliceGuard(g.sd, 0, g.sp, 0)
    val wrong = runCatching {
      core.splice(g.primary, g.deck, at, g.ramp.toLong(), report = false, guard = swapped)
    }.exceptionOrNull()
    assertTrue("$wrong", wrong is IllegalArgumentException && wrong.message!!.contains("does not belong"))
    val negative = LoggeRythmMixerCore.SpliceGuard(g.sp, -1, g.sd, 0)
    val bad = runCatching {
      core.splice(g.primary, g.deck, at, g.ramp.toLong(), report = false, guard = negative)
    }.exceptionOrNull()
    assertTrue("$bad", bad is IllegalArgumentException)
    assertTrue("nothing was scheduled", !g.primary.alignmentPending() && !g.deck.alignmentPending())
  }

  private fun assertGuardFailedAndNothingChanged(g: GuardRig, op: LoggeRythmMixerCore.Operation) {
    assertEquals(LoggeRythmMixerCore.OpStatus.FAILED, op.status)
    assertEquals("mixer-splice-position-mismatch", op.failure)
    assertTrue(op.message!!, op.message!!.startsWith("splice primary -> deck at mixer frame ${op.mixerFrame}: "))
    assertEquals(1f, g.primary.transitionGainNow())
    assertEquals(0f, g.deck.transitionGainNow())
    assertTrue("report = false: the caller owns it", g.rig.reports.isEmpty())
    val logged = g.rig.errors.filter { it.contains("mixer-splice-position-mismatch") }
    assertEquals(g.rig.errors.toString(), 1, logged.size)
    assertTrue("only the splice and underruns are logged: ${g.rig.errors}", g.rig.errors.all { it in logged || it.contains("underrun") })
  }

  /**
   * Primary (audible) and deck (muted) both fed from noise, with a shallow ring so a producer stop
   * shows up within a few blocks. One [step] plays and mixes [stepFrames] frames.
   */
  private inner class GuardRig {
    val rig = Rig(rate = rate)
    val ramp = 20
    val stepFrames = 10L
    private val lead = 60
    val primary = rig.core.addChannel("primary")
    val deck = rig.core.addChannel("deck")
    private val primaryContent = noise(seed = 11, frames = 6_000)
    private var deckContent = noise(seed = 12, frames = 6_000)
    val sp: LoggeRythmMixerCore.Segment = primary.openSegment(rate, 2)
    lateinit var sd: LoggeRythmMixerCore.Segment
    var primaryStopAt = Long.MAX_VALUE

    init {
      rig.core.scheduleGainRamp(deck, 0, 0, 0f, LoggeRythmGainCurve.LINEAR)
      // the first tick fills the whole 200 frame queue, then each step needs only stepFrames
      sp.write(primaryContent, 0, 200 + lead)
      sp.play()
      rig.core.tick()
    }

    fun primaryLeft(segFrame: Long): Float = primaryContent[(segFrame * 2).toInt()] / 32768f

    fun deckLeft(segFrame: Long): Float = deckContent[(segFrame * 2).toInt()] / 32768f

    fun startDeck(afterMixerFrames: Long) {
      runUntilMixed(afterMixerFrames)
      sd = deck.openSegment(rate, 2)
      sd.write(deckContent, 0, lead)
      sd.play()
      repeat(5) { step() }
      assertTrue(sp.isFeeding() && sd.isFeeding())
    }

    fun replaceDeckSegment() {
      sd.release()
      deckContent = noise(seed = 13, frames = 6_000)
      sd = deck.openSegment(rate, 2)
      sd.write(deckContent, 0, lead)
      sd.play()
    }

    /** Guard from [LoggeRythmMixerCore.segmentFrameAt], scheduled atomically [lead] frames ahead. */
    fun scheduleGuardedSplice(lead: Long): Pair<LoggeRythmMixerCore.Operation, LoggeRythmMixerCore.SpliceGuard> =
      rig.core.atomically {
        assertTrue(sp.isFeeding() && sd.isFeeding())
        assertTrue(!primary.alignmentPending() && !deck.alignmentPending())
        val s = rig.core.nextMixerFrame() + lead
        val guard = LoggeRythmMixerCore.SpliceGuard(sp, rig.core.segmentFrameAt(sp, s), sd, rig.core.segmentFrameAt(sd, s))
        val op = rig.core.splice(primary, deck, s, ramp.toLong(), LoggeRythmGainCurve.LINEAR, report = false, guard = guard)
        op to guard
      }

    fun step() {
      feed(sp, primaryContent, primaryStopAt)
      if (::sd.isInitialized) feed(sd, deckContent, Long.MAX_VALUE)
      rig.step(stepFrames)
    }

    fun runUntilMixed(mixerFrame: Long) {
      var guard = 0
      while (rig.core.nextMixerFrame() < mixerFrame) {
        step()
        check(++guard < 10_000) { "mixer stuck at ${rig.core.nextMixerFrame()}" }
      }
    }

    fun runUntilHeard(mixerFrame: Long) {
      var guard = 0
      while (rig.sink.heard.size / 2 <= mixerFrame) {
        step()
        check(++guard < 10_000) { "sink stuck at ${rig.sink.heard.size / 2} heard frames" }
      }
    }

    private fun feed(segment: LoggeRythmMixerCore.Segment, content: ShortArray, stopAt: Long) {
      val target = minOf(segment.consumedFrames() + lead, stopAt, content.size / 2L)
      val n = (target - segment.writtenFrames).toInt()
      if (n > 0) assertEquals(n, segment.write(content, segment.writtenFrames.toInt(), n))
    }
  }

  // ---- harness --------------------------------------------------------------------------------

  private class MemorySink(
    override val sampleRate: Int,
    private val capacityFrames: Int,
    private val latencyFrames: Long = 0,
    override var startThresholdFrames: Int = 1,
  ) : LoggeRythmMixerSink {
    val heard = ArrayList<Float>()
    private val queue = ArrayList<Float>()
    private var queueRead = 0
    private var consumed = 0L
    var playing = false
    var flushes = 0
    var released = false
    var failOnWrite: Throwable? = null

    fun queuedFrames(): Int = (queue.size - queueRead) / 2

    fun left(frame: Int): Float = heard[frame * 2]

    fun right(frame: Int): Float = heard[frame * 2 + 1]

    /** Plays up to [frames] queued frames, like the hardware clock running while the track plays. */
    fun advance(frames: Long) {
      if (!playing) return
      if (consumed == 0L && queuedFrames() < startThresholdFrames) return
      val n = minOf(frames, queuedFrames().toLong()).toInt()
      for (i in 0 until n * 2) heard += queue[queueRead + i]
      queueRead += n * 2
      consumed += n
    }

    override fun writeFloat(interleaved: FloatArray, offsetFrames: Int, frameCount: Int): Int {
      failOnWrite?.let { throw it }
      check(!released)
      val n = minOf(frameCount, capacityFrames - queuedFrames())
      for (i in 0 until n * 2) queue += interleaved[offsetFrames * 2 + i]
      return n
    }

    /** Heard = what left the queue minus the downstream latency. */
    override fun playedFrames(): Long = maxOf(0L, consumed - latencyFrames)

    override fun consumedFrames(): Long = consumed

    override fun play() {
      playing = true
    }

    override fun pause() {
      playing = false
    }

    override fun flush() {
      flushes++
      queue.clear()
      queueRead = 0
      consumed = 0
      playing = false
    }

    override fun release() {
      released = true
      playing = false
    }
  }

  private class Rig(
    rate: Int,
    sinkCapacity: Int = Int.MAX_VALUE / 4,
    latencyFrames: Long = 0,
    startThresholdFrames: Int = 1,
    sinkFactoryGate: () -> Unit = {},
    reporterThrowsFor: String? = null,
  ) {
    val sinks = ArrayList<MemorySink>()
    val errors = ArrayList<String>()
    val infos = ArrayList<String>()
    val reports = ArrayList<Pair<String, String>>()
    var now = 0L
    var tickRequests = 0
    val core = LoggeRythmMixerCore(
      sinkFactory = { r ->
        sinkFactoryGate()
        MemorySink(r, sinkCapacity, latencyFrames, startThresholdFrames).also { sinks += it }
      },
      log = object : LoggeRythmMixerLog {
        override fun error(message: String) {
          errors += message
        }

        override fun info(message: String) {
          infos += message
        }
      },
      reporter = { code, message ->
        reports += code to message
        if (code == reporterThrowsFor) throw IllegalStateException("reporter failed on $code")
      },
      nanoTime = { now },
      requestTick = { tickRequests++ },
    )

    val sink: MemorySink get() = sinks.last()

    init {
      require(rate > 0)
    }

    fun step(advance: Long) {
      core.tick()
      sinks.lastOrNull()?.advance(advance)
    }

    fun step(advance: Int) = step(advance.toLong())

    fun drain(advance: Int = 1000) {
      repeat(10_000) {
        val result = core.tick()
        val s = sinks.lastOrNull()
        if (result.idle && (s == null || s.queuedFrames() == 0 || !s.playing)) return
        s?.advance(advance.toLong())
      }
      fail("mixer did not drain")
    }
  }

  private fun dc(frames: Int, left: Int, right: Int): ShortArray =
    ShortArray(frames * 2) { if (it % 2 == 0) left.toShort() else right.toShort() }

  private fun noise(seed: Int, frames: Int): ShortArray {
    val random = Random(seed)
    return ShortArray(frames * 2) { random.nextInt(-20_000, 20_000).toShort() }
  }

  /** Left = frame index, right = -frame index: every frame identifies itself. */
  private fun ramp(frames: Int): ShortArray =
    ShortArray(frames * 2) { if (it % 2 == 0) (it / 2).toShort() else (-(it / 2)).toShort() }

  private fun bytes(pcm: ShortArray): ByteBuffer {
    val buffer = ByteBuffer.allocate(pcm.size * 2).order(ByteOrder.nativeOrder())
    pcm.forEach { buffer.putShort(it) }
    buffer.flip()
    return buffer
  }
}
