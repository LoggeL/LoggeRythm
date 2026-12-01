package top.logge.loggerythm.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmMixerHealthWindowTest {

  @Test
  fun aQuietMinuteReportsNothing() {
    val window = LoggeRythmMixerHealthWindow(windowMs = 60_000)
    assertTrue(window.observe(0, diag(), 0).isEmpty())
    assertTrue(window.observe(30_000, diag(), 0).isEmpty())
    assertTrue(window.observe(60_000, diag(), 0).isEmpty())
  }

  @Test
  fun underrunsAreAggregatedIntoOneBurstPerWindow() {
    val window = LoggeRythmMixerHealthWindow(windowMs = 60_000)
    window.observe(0, diag(), 0)
    assertTrue(window.observe(1_000, diag(channels = listOf(ch("primary", 1, 100))), 0).isEmpty())
    assertTrue(window.observe(2_000, diag(starvations = 1, channels = listOf(ch("primary", 3, 300))), 1).isEmpty())
    val findings = window.observe(60_000, diag(starvations = 2, channels = listOf(ch("primary", 4, 400))), 2)
    assertEquals(1, findings.size)
    val burst = findings.single()
    assertEquals("mixer-underrun-burst", burst.code)
    assertEquals(60_000L, burst.detail["window_ms"])
    assertEquals(4L, burst.detail["underrun_events"])
    assertEquals(400L, burst.detail["underrun_frames"])
    assertEquals(2L, burst.detail["output_starvations"])
    assertEquals(2L, burst.detail["track_underruns"])
    assertEquals(48_000, burst.detail["sample_rate"])
    // the next window only reports what is new
    assertTrue(window.observe(120_000, diag(starvations = 2, channels = listOf(ch("primary", 4, 400))), 2).isEmpty())
    val next = window.observe(180_000, diag(starvations = 2, channels = listOf(ch("primary", 5, 410))), 2).single()
    assertEquals(1L, next.detail["underrun_events"])
    assertEquals(10L, next.detail["underrun_frames"])
    assertEquals(0L, next.detail["output_starvations"])
  }

  @Test
  fun aRemovedChannelNeverMakesTheTotalShrink() {
    val window = LoggeRythmMixerHealthWindow(windowMs = 60_000)
    window.observe(0, diag(channels = listOf(ch("primary", 0, 0), ch("smart-deck-1", 2, 20))), 0)
    window.observe(1_000, diag(channels = listOf(ch("primary", 1, 5))), 0)
    // a new deck with the same name starts from zero again
    window.observe(2_000, diag(channels = listOf(ch("primary", 1, 5), ch("smart-deck-1", 1, 7))), 0)
    val burst = window.observe(60_000, diag(channels = listOf(ch("primary", 1, 5))), 0).single()
    assertEquals(4L, burst.detail["underrun_events"])
    assertEquals(32L, burst.detail["underrun_frames"])
  }

  @Test
  fun aChannelNotedRightBeforeItLeavesKeepsItsLastUnderruns() {
    val window = LoggeRythmMixerHealthWindow(windowMs = 60_000)
    window.observe(0, diag(channels = listOf(ch("primary", 0, 0), ch("smart-deck-1", 1, 10))), 0)
    // the deck underran again in its last second; the mixer notes it before removing the channel
    window.note(diag(channels = listOf(ch("primary", 0, 0), ch("smart-deck-1", 3, 50))), 0)
    val burst = window.flush(5_000, diag(channels = listOf(ch("primary", 0, 0))), 0).single()
    assertEquals(3L, burst.detail["underrun_events"])
    assertEquals(50L, burst.detail["underrun_frames"])
  }

  @Test
  fun clippingIsItsOwnFinding() {
    val window = LoggeRythmMixerHealthWindow(windowMs = 60_000)
    window.observe(0, diag(), 0)
    val findings = window.observe(60_000, diag(clipped = 480), 0)
    assertEquals(listOf("mixer-clipping"), findings.map { it.code })
    assertEquals(480L, findings.single().detail["clipped_frames"])
  }

  @Test
  fun flushReportsTheOpenWindowEarly() {
    val window = LoggeRythmMixerHealthWindow(windowMs = 60_000)
    assertTrue("nothing observed yet", window.flush(0, diag(clipped = 5), 0).isEmpty())
    window.observe(0, diag(), 0)
    val findings = window.flush(10_000, diag(clipped = 5, channels = listOf(ch("primary", 1, 3))), 0)
    assertEquals(setOf("mixer-underrun-burst", "mixer-clipping"), findings.map { it.code }.toSet())
    assertEquals(10_000L, findings.first().detail["window_ms"])
  }

  private fun ch(name: String, events: Long, frames: Long) =
    LoggeRythmMixerCore.ChannelDiagnostics(name, events, frames, droppedFrames = 0, heldFrames = 0, liveSegments = 1)

  private fun diag(
    clipped: Long = 0,
    starvations: Long = 0,
    channels: List<LoggeRythmMixerCore.ChannelDiagnostics> = emptyList(),
  ) = LoggeRythmMixerCore.Diagnostics(
    sampleRate = 48_000,
    mixedFrames = 0,
    playedFrames = 0,
    clippedFrames = clipped,
    outputStarvations = starvations,
    flushedFrames = 0,
    channels = channels,
  )
}
