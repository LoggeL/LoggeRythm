package top.logge.loggerythm.player

import android.app.Instrumentation
import android.content.Context
import android.media.AudioManager
import android.net.Uri
import android.util.Log
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.exoplayer.ExoPlayer
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.io.InterruptedIOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.math.sin
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Real ExoPlayers, mixer and Smart controller with a deck whose source never delivers, so B is
 * never ready when A ends: Media3 advances on its own and the crossfade is lost. That must reach
 * the diagnostics outbox; a skip, seek, queue change or pause must not.
 *
 * A is 8 s long and the fade 0.5 s: the deck is requested at 5.8 s and its `smart-deck-not-ready`
 * deadline lies past A's end. Every user action runs after the request, so with less than the
 * 2.5 s of A left that a loss needs to count.
 */
@UnstableApi
@RunWith(AndroidJUnit4::class)
class LoggeRythmSmartLateDeckInstrumentedTest {
  private data class Move(val reason: Int, val mediaId: String?)

  private lateinit var instrumentation: Instrumentation
  private lateinit var context: Context
  private lateinit var dir: File
  private lateinit var diagnostics: LoggeRythmTransitionDiagnostics
  private lateinit var mixer: LoggeRythmMixer
  private lateinit var player: ExoPlayer
  private lateinit var controller: LoggeRythmDualPlayerCrossfadeController

  /** One entry per load the deck started: the file it asked for. */
  private val deckLoads = LinkedBlockingQueue<String>()
  private val moves = LinkedBlockingQueue<Move>()

  @Before
  fun setUp() {
    instrumentation = InstrumentationRegistry.getInstrumentation()
    context = instrumentation.targetContext.applicationContext
    dir = File(context.cacheDir, "smart_late_deck_test").apply {
      deleteRecursively()
      check(mkdirs()) { "Cannot create $path" }
    }
    diagnostics = LoggeRythmTransitionDiagnostics(
      outbox = LoggeRythmDiagnosticsOutbox(File(dir, "outbox.jsonl")),
      consentStore = LoggeRythmDiagnosticsConsentStore(File(dir, "consent.json")),
      appVersionSource = { "instrumentation" },
      deviceSource = LoggeRythmDiagnosticsDevice::current,
      log = { message, cause -> Log.e(LoggeRythmTransitionDiagnostics.TAG, message, cause) },
      executor = Executors.newSingleThreadExecutor(),
    )
    diagnostics.setConsent(LoggeRythmDiagnosticsConsent(transitions = true, includeTracks = true))
    val items = listOf(item("a", hz = 220.0), item("b", hz = 440.0))
    onMain {
      val attributes = AudioAttributes.Builder()
        .setUsage(C.USAGE_MEDIA)
        .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
        .build()
      val sessionId = (context.getSystemService(Context.AUDIO_SERVICE) as AudioManager).generateAudioSessionId()
      mixer = LoggeRythmMixer(context, attributes, sessionId, diagnostics)
      val primaryAudio = mixer.newPlayerAudio(context, "primary")
      player = ExoPlayer.Builder(context, primaryAudio.renderersFactory)
        .setAudioAttributes(attributes, false)
        .build()
      player.setAudioSessionId(sessionId)
      controller = LoggeRythmDualPlayerCrossfadeController(
        context = context,
        primaryPlayer = player,
        deckDataSourceFactory = { DataSource.Factory { StalledDataSource(deckLoads) } },
        audioAttributes = attributes,
        primaryAudio = primaryAudio,
        mixerCore = mixer.core,
        newDeckAudio = { mixer.newPlayerAudio(context, "smart-deck") },
        audioSessionId = sessionId,
        diagnostics = diagnostics,
        mixerStats = mixer::stats,
        trackIdForMediaId = { it },
        isSleepFading = { false },
        sleepsAfterCurrentItem = { false },
        loudnessScaleForMediaId = { 1f },
      )
      controller.setConfig(LoggeRythmCrossfadeConfig.validated(enabled = true, durationSec = 0.5))
      // after the controller's listener: what this one sees, the controller has handled
      player.addListener(object : Player.Listener {
        override fun onPositionDiscontinuity(
          oldPosition: Player.PositionInfo,
          newPosition: Player.PositionInfo,
          reason: Int,
        ) {
          moves.put(Move(reason, newPosition.mediaItem?.mediaId))
        }
      })
      player.setMediaItems(items, 0, START_MS)
      player.prepare()
      player.play()
    }
  }

  @After
  fun tearDown() {
    onMain {
      controller.release()
      player.release()
    }
    mixer.release()
    diagnostics.close()
    dir.deleteRecursively()
  }

  @Test
  fun aEndingBeforeTheDeckIsReadyIsRecordedOnce() {
    awaitDeckLoad("b")
    awaitMove(Player.DISCONTINUITY_REASON_AUTO_TRANSITION, "b")

    val event = smartEvents().single()
    assertEquals("smart-ended-before-fade", event.code)
    assertEquals("a", event.fromTrackId)
    assertEquals("b", event.toTrackId)
    val requestedAt = event.detail.getValue("requested_at_ms") as Long
    assertTrue("requested at $requestedAt ms", requestedAt in 5_800L until DURATION_MS)
    assertEquals(DURATION_MS - requestedAt, event.detail["remaining_at_request_ms"])
    assertEquals(DURATION_MS, event.detail["outgoing_duration_ms"])
    assertEquals(7_300L, event.detail["planned_start_ms"])
    assertEquals(500L, event.detail["fade_ms"])
    assertEquals(START_MS, event.detail["undisturbed_from_ms"])
    assertEquals(Player.STATE_BUFFERING.toLong(), event.detail["deck_state"])
    assertTrue(event.detail.getValue("since_request_wall_ms") as Long > 0L)
    assertEquals("plan", event.detail["stage"])
  }

  @Test
  fun skippingWhileTheDeckIsPendingIsNoFailure() {
    awaitDeckLoad("b")
    whileAPlays { player.seekToNextMediaItem() }
    awaitMove(Player.DISCONTINUITY_REASON_SEEK, "b")

    assertNoSmartEvents()
  }

  @Test
  fun seekingNearTheEndIsNoFailure() {
    awaitDeckLoad("b")
    // 2.1 s left: under the 2.5 s a loss needs, and past the request point, so the deck is asked at once
    whileAPlays { player.seekTo(0, 5_900L) }
    awaitMove(Player.DISCONTINUITY_REASON_AUTO_TRANSITION, "b")
    awaitDeckLoad("b") // asked again after the seek, and A ended on that request

    assertNoSmartEvents()
  }

  @Test
  fun changingTheNextItemNearTheEndIsNoFailure() {
    val inserted = item("c", hz = 330.0)
    awaitDeckLoad("b")
    whileAPlays { player.addMediaItem(1, inserted) }
    awaitMove(Player.DISCONTINUITY_REASON_AUTO_TRANSITION, "c")
    awaitDeckLoad("c")

    assertNoSmartEvents()
  }

  @Test
  fun pausingAndResumingNearTheEndIsNoFailure() {
    awaitDeckLoad("b")
    whileAPlays { player.pause() }
    Thread.sleep(300L)
    whileAPlays { player.play() }
    awaitMove(Player.DISCONTINUITY_REASON_AUTO_TRANSITION, "b")
    awaitDeckLoad("b")

    assertNoSmartEvents()
  }

  private fun whileAPlays(action: () -> Unit) = onMain {
    assertEquals("A had already ended when the test acted", "a", player.currentMediaItem?.mediaId)
    action()
  }

  private fun awaitDeckLoad(mediaId: String) {
    val file = deckLoads.poll(TIMEOUT_SECONDS, TimeUnit.SECONDS)
      ?: throw AssertionError("The deck never started loading $mediaId")
    assertEquals("$mediaId.wav", file)
  }

  private fun awaitMove(reason: Int, mediaId: String) {
    val seen = ArrayList<Move>()
    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(TIMEOUT_SECONDS)
    while (System.nanoTime() < deadline) {
      val move = moves.poll(100L, TimeUnit.MILLISECONDS) ?: continue
      if (move == Move(reason, mediaId)) return
      seen += move
    }
    fail("No discontinuity $reason into $mediaId; saw $seen")
  }

  private fun smartEvents(): List<LoggeRythmDiagnosticEvent> {
    instrumentation.waitForIdleSync()
    diagnostics.awaitPendingWrites()
    return diagnostics.snapshot().events.filter { it.kind == LoggeRythmDiagnosticsKind.SMART }
  }

  private fun assertNoSmartEvents() = assertEquals(emptyList<String>(), smartEvents().map { it.code })

  private fun onMain(block: () -> Unit) {
    var failure: Throwable? = null
    instrumentation.runOnMainSync {
      try {
        block()
      } catch (error: Throwable) {
        failure = error
      }
    }
    failure?.let { throw it }
  }

  /** An 8 s mono sine as `<mediaId>.wav`. */
  private fun item(mediaId: String, hz: Double): MediaItem {
    val sampleRate = 16_000
    val samples = (sampleRate * DURATION_MS / 1_000L).toInt()
    val dataSize = samples * 2
    val wav = ByteBuffer.allocate(44 + dataSize).order(ByteOrder.LITTLE_ENDIAN)
    wav.put("RIFF".toByteArray(Charsets.US_ASCII))
    wav.putInt(36 + dataSize)
    wav.put("WAVEfmt ".toByteArray(Charsets.US_ASCII))
    wav.putInt(16)
    wav.putShort(1) // PCM
    wav.putShort(1) // mono
    wav.putInt(sampleRate)
    wav.putInt(sampleRate * 2)
    wav.putShort(2)
    wav.putShort(16)
    wav.put("data".toByteArray(Charsets.US_ASCII))
    wav.putInt(dataSize)
    for (i in 0 until samples) wav.putShort((sin(2.0 * Math.PI * hz * i / sampleRate) * 6_000.0).toInt().toShort())
    val file = File(dir, "$mediaId.wav").apply { writeBytes(wav.array()) }
    return MediaItem.Builder()
      .setMediaId(mediaId)
      .setUri(Uri.fromFile(file))
      .setMediaMetadata(MediaMetadata.Builder().setDurationMs(DURATION_MS).build())
      .build()
  }

  /** Never delivers; ExoPlayer cancels the load by interrupting its thread (deck stop or release). */
  private class StalledDataSource(private val loads: LinkedBlockingQueue<String>) : BaseDataSource(false) {
    override fun open(dataSpec: DataSpec): Long {
      loads.put(checkNotNull(dataSpec.uri.lastPathSegment) { "Deck load without a file name: ${dataSpec.uri}" })
      try {
        Thread.sleep(Long.MAX_VALUE)
      } catch (cancelled: InterruptedException) {
        Thread.currentThread().interrupt()
        throw InterruptedIOException("stalled deck load cancelled")
      }
      throw IllegalStateException("a stalled load woke up on its own")
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int =
      throw IllegalStateException("a stalled source is never read")

    override fun getUri(): Uri? = null

    override fun close() = Unit
  }

  private companion object {
    const val DURATION_MS = 8_000L
    const val START_MS = 3_000L
    const val TIMEOUT_SECONDS = 20L
  }
}
