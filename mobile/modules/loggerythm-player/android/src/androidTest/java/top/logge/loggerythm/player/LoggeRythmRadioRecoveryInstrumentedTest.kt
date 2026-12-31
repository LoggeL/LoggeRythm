package top.logge.loggerythm.player

import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.ByteArrayDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Real Media3 timeline, encrypted journal, Android KeyStore and WorkManager. No network or audio. */
@UnstableApi
@RunWith(AndroidJUnit4::class)
class LoggeRythmRadioRecoveryInstrumentedTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val context = instrumentation.targetContext.applicationContext
  private val origin = "https://example.invalid"
  private val binding = LoggeRythmPersistedSessionBinding(accountScope = "user:900003", origin = origin)
  private lateinit var engine: ExoPlayer
  private lateinit var coordinator: LoggeRythmPersistedPlayerCoordinator

  @Test
  fun partialTimelineFailurePreservesSeekAndNeverReissuesTheLeasedFavorite() {
    check(LoggeRythmPlayerRuntime.currentSessionBinding() == null)
    LoggeRythmEncryptedAndroidKeyStoreCipher().clearKey()
    LoggeRythmEncryptedAndroidBlobFile(context).clear()
    val interruptions = mutableListOf<Boolean>()
    val failures = mutableListOf<String>()
    val lost = mutableListOf<String>()
    val scheduler = LoggeRythmPlaybackJournalScheduler(context)
    // This test holds the dispatch slot and consumes the events itself, without a React host.
    val slot = LoggeRythmPlaybackJournalWorkSlot.A
    check(scheduler.workerStarted(slot))
    try {
      val audio = silence()
      val first = item(71)
      val second = item(72)
      val tail = listOf(item(73), item(74), item(75))
      main {
        engine = ExoPlayer.Builder(context)
          .setMediaSourceFactory(DefaultMediaSourceFactory { ByteArrayDataSource(audio) })
          .build()
        val interruptingPlayer = object : ExoPlayer by engine {
          override fun addMediaItems(mediaItems: List<MediaItem>) {
            engine.addMediaItems(mediaItems)
            // The new timeline is already visible when the error reaches the coordinator.
            engine.seekTo(32_123L)
            error("synthetic post-append failure")
          }
        }
        coordinator = LoggeRythmPersistedPlayerCoordinator(
          context, interruptingPlayer,
          clearCache = { it(Result.success(LoggeRythmCacheClearResult(0L, 0L, 0, true))) },
          onSessionLost = { stage, _ -> lost.add(stage) },
          onJournalFailed = { stage, cause ->
            failures.add(stage + "/" + (cause as? LoggeRythmPersistedPlayerException)?.code)
          },
          onRadioInterrupted = { interruptions.add(it) },
          onFavoriteSyncFailed = { failures.add("favorite") },
        )
      }
      call<Unit> { coordinator.bindSession(binding, it) }
      call<Unit> { coordinator.syncLikedTrackIds(emptySet(), it) }
      main {
        engine.setMediaItems(LoggeRythmPlayerRuntime.installQueue(listOf(first, second)), 0, 7_000L)
      }
      val metadata = LoggeRythmPlaybackEventJournal.trackMetadataFromExtras(first.extrasJson)
      call<Unit> { coordinator.enqueueFavoriteToggle(first.id, metadata, true, it) }
      fun claim() = JSONObject(call<String> { coordinator.claimPlaybackEvents(8, 60_000L, it) })
      val batch = claim()
      val lease = batch.getString("leaseId")
      val events = batch.getJSONArray("events")
      val byType = (0 until events.length()).map(events::getJSONObject).associateBy { it.getString("type") }
      val radio = byType.getValue("RADIO")
      val favoriteId = byType.getValue("FAVORITE").getString("eventId")
      val completion = LoggeRythmRadioPlaybackCompletionSpec(
        radio.getLong("queueGeneration"), radio.getString("activeMediaId"), tail,
      )
      val result = call<RadioPublication> {
        coordinator.completeRadioPlaybackEvent(lease, radio.getString("eventId"), completion, it)
      }
      assertEquals(RadioPublication.RESTORED, result)
      main {
        assertTrue(coordinator.isReady())
        assertFalse(coordinator.radioRestoreFailed)
        assertEquals(binding, LoggeRythmPlayerRuntime.currentSessionBinding())
        assertEquals(listOf(true), interruptions)
        assertEquals(listOf("radio-publish/radio-timeline-add"), failures)
        assertTrue(lost.isEmpty())
        val expected = (listOf(first, second) + tail).map { it.id }
        assertEquals(expected, (0 until engine.mediaItemCount).map { engine.getMediaItemAt(it).mediaId })
        assertEquals(expected, LoggeRythmPlayerRuntime.queueSources().map { it.id })
        assertEquals(first.id, engine.currentMediaItem?.mediaId)
        assertEquals(32_123L, engine.currentPosition)
        assertFalse(engine.playWhenReady)
        assertEquals(mapOf("71" to true), coordinator.currentFavoriteProjection().second)
      }
      // The old lease remains valid. No second dispatcher can claim these events.
      assertEquals(0, claim().getJSONArray("events").length())
      call<Unit> { coordinator.completeFavoritePlaybackEvent(lease, favoriteId, it) }
      main {
        assertEquals(setOf("71"), coordinator.currentFavoriteProjection().first)
        assertTrue(coordinator.currentFavoriteProjection().second.isEmpty())
      }
      assertEquals(0, claim().getJSONArray("events").length())
    } finally {
      try {
        if (::coordinator.isInitialized) call<LoggeRythmCacheClearResult> { coordinator.clearPersistedState(it) }
      } finally {
        main {
          if (::coordinator.isInitialized) coordinator.close()
          if (::engine.isInitialized) engine.release()
        }
        scheduler.cancel()
        scheduler.workerFinished(slot)
      }
    }
  }

  private fun item(id: Int) = PlayerItemSpec(
    id = "radio:fixture:$id", url = "$origin/$id.wav", title = "Fixture $id",
    artist = "Instrumentation", album = "Synthetic", artworkUrl = null, durationMs = 60_000L,
    cookie = "test=fixture",
    extrasJson = """{"radio":true,"track":{"id":"$id","title":"Fixture $id","artist":"Instrumentation",
      "artist_id":"10","artists":[{"id":"10","name":"Instrumentation"}],"album":"Synthetic",
      "album_id":"20","duration_sec":60,"rank":9,"release_date":"2026-01-01"}}""",
  )

  private fun main(block: () -> Unit) {
    val result = AtomicReference<Result<Unit>>()
    instrumentation.runOnMainSync { result.set(runCatching(block)) }
    result.get().getOrThrow()
  }

  private fun <T> call(start: ((Result<T>) -> Unit) -> Unit): T {
    val latch = CountDownLatch(1)
    val result = AtomicReference<Result<T>>()
    main { start { result.set(it); latch.countDown() } }
    check(latch.await(15, TimeUnit.SECONDS)) { "Radio coordinator did not settle" }
    return result.get().getOrThrow()
  }

  private fun silence(): ByteArray {
    val size = 60 * 16_000
    return ByteBuffer.allocate(44 + size).order(ByteOrder.LITTLE_ENDIAN)
      .put("RIFF".toByteArray()).putInt(36 + size).put("WAVEfmt ".toByteArray()).putInt(16)
      .putShort(1).putShort(1).putInt(8_000).putInt(16_000).putShort(2).putShort(16)
      .put("data".toByteArray()).putInt(size).array()
  }
}
