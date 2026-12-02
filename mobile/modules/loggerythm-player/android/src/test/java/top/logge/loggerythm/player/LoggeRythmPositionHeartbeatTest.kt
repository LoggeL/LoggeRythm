package top.logge.loggerythm.player

import androidx.media3.common.Player
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmPositionHeartbeatTest {
  /** Minimal fake of a Handler on a virtual clock. */
  private class FakeClock {
    var nowMs = 0L
    private val tasks = mutableListOf<Pair<Long, Runnable>>()

    fun postDelayed(task: Runnable, delayMs: Long) {
      tasks += (nowMs + delayMs) to task
    }

    fun removeCallbacks(task: Runnable) {
      tasks.removeAll { it.second === task }
    }

    val pendingCount: Int get() = tasks.size

    fun advanceTo(targetMs: Long) {
      while (true) {
        val next = tasks.filter { it.first <= targetMs }.minByOrNull { it.first } ?: break
        tasks.remove(next)
        nowMs = next.first
        next.second.run()
      }
      nowMs = targetMs
    }
  }

  private class World(intervalMs: Long = INTERVAL) {
    val clock = FakeClock()
    var playing = true
    val saves = mutableListOf<Long>()
    val heartbeat = LoggeRythmPositionHeartbeat(
      intervalMs = intervalMs,
      postDelayed = clock::postDelayed,
      removeCallbacks = clock::removeCallbacks,
      shouldRun = { playing },
      persist = { saves += clock.nowMs },
    )

    /** What the coordinator's onEvents does with a batch. */
    fun onEvents(vararg events: Int) {
      if (LoggeRythmPositionHeartbeat.affectsSchedule(events.toList())) heartbeat.sync()
    }
  }

  @Test
  fun isLoadingBatchesEvery25sStillSaveOncePerInterval() {
    val world = World()
    world.heartbeat.sync()
    var t = 0L
    while (t < 10 * INTERVAL) {
      t += 25_000L
      world.clock.advanceTo(t)
      world.onEvents(Player.EVENT_IS_LOADING_CHANGED)
    }
    world.clock.advanceTo(10 * INTERVAL)
    assertEquals((1L..10L).map { it * INTERVAL }, world.saves)
    assertEquals(1, world.clock.pendingCount)
  }

  @Test
  fun repeatedSyncWhilePlayingNeverPushesTheBeatOut() {
    val world = World()
    world.heartbeat.sync()
    for (t in 1_000L until INTERVAL step 1_000L) {
      world.clock.advanceTo(t)
      world.heartbeat.sync()
    }
    world.clock.advanceTo(INTERVAL)
    assertEquals(listOf(INTERVAL), world.saves)
    assertEquals(1, world.clock.pendingCount)
  }

  @Test
  fun stoppingPlaybackCancelsAndResumingRearmsFromResume() {
    val world = World()
    world.heartbeat.sync()
    world.clock.advanceTo(30_000L)
    world.playing = false
    world.onEvents(Player.EVENT_IS_PLAYING_CHANGED)
    assertFalse(world.heartbeat.pending)
    assertEquals(0, world.clock.pendingCount)

    world.clock.advanceTo(200_000L)
    assertTrue(world.saves.isEmpty())

    world.playing = true
    world.onEvents(Player.EVENT_IS_PLAYING_CHANGED, Player.EVENT_PLAYBACK_STATE_CHANGED)
    world.clock.advanceTo(200_000L + INTERVAL)
    assertEquals(listOf(200_000L + INTERVAL), world.saves)
  }

  @Test
  fun beatThatFindsPlaybackStoppedDoesNotSaveAndDisarms() {
    val world = World()
    world.heartbeat.sync()
    // Playback stopped without an IS_PLAYING batch reaching the scheduler (e.g. session not ready).
    world.playing = false
    world.clock.advanceTo(3 * INTERVAL)
    assertTrue(world.saves.isEmpty())
    assertFalse(world.heartbeat.pending)
    assertEquals(0, world.clock.pendingCount)

    world.playing = true
    world.heartbeat.sync()
    assertTrue(world.heartbeat.pending)
  }

  @Test
  fun cancelThenSyncRearms() {
    val world = World()
    world.heartbeat.sync()
    world.heartbeat.cancel()
    assertEquals(0, world.clock.pendingCount)
    world.heartbeat.sync()
    assertEquals(1, world.clock.pendingCount)
  }

  @Test
  fun onlyPlayingStateFlipsAffectTheSchedule() {
    assertTrue(LoggeRythmPositionHeartbeat.affectsSchedule(listOf(Player.EVENT_IS_PLAYING_CHANGED)))
    for (event in listOf(
      Player.EVENT_IS_LOADING_CHANGED,
      Player.EVENT_PLAYBACK_STATE_CHANGED,
      Player.EVENT_PLAYBACK_SUPPRESSION_REASON_CHANGED,
      Player.EVENT_TIMELINE_CHANGED,
      Player.EVENT_MEDIA_METADATA_CHANGED,
    )) {
      assertFalse(LoggeRythmPositionHeartbeat.affectsSchedule(listOf(event)))
    }
    assertFalse(LoggeRythmPositionHeartbeat.affectsSchedule(emptyList()))
  }

  @Test
  fun rejectsNonPositiveInterval() {
    assertThrows(IllegalArgumentException::class.java) { World(intervalMs = 0L) }
  }

  private companion object {
    const val INTERVAL = 60_000L
  }
}
