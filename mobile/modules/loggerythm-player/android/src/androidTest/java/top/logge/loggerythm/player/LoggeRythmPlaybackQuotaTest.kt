package top.logge.loggerythm.player

import android.net.Uri
import android.os.Looper
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.ByteArrayDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSourceInputStream
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.NoOpCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaController
import androidx.media3.session.MediaSession
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.io.File
import java.util.UUID
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicBoolean
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@UnstableApi
@RunWith(AndroidJUnit4::class)
class LoggeRythmPlaybackQuotaTest {
  @Test
  fun cachedSongPlaysDuringQuotaAndExplicitPlayResumesTheBlockedSongAfterwards() {
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    val context = instrumentation.targetContext
    val directory = File(context.cacheDir, "quota-${UUID.randomUUID()}")
    val cache = SimpleCache(directory, NoOpCacheEvictor(), StandaloneDatabaseProvider(context))
    val warm = Uri.parse("https://music.example/api/tracks/1/stream")
    val cold = Uri.parse("https://music.example/api/tracks/2/stream")
    val calls = AtomicInteger()
    val limited = AtomicBoolean(true)
    // A quarter-second mono PCM WAV. The real Media3 player can decode it.
    val wav = ByteBuffer.allocate(44 + 4000).order(ByteOrder.LITTLE_ENDIAN).apply {
      put("RIFF".toByteArray()).putInt(capacity() - 8).put("WAVEfmt ".toByteArray())
      putInt(16).putShort(1).putShort(1).putInt(8000).putInt(16000).putShort(2).putShort(16)
      put("data".toByteArray()).putInt(4000)
    }.array()
    val upstream = DataSource.Factory {
      val bytes = ByteArrayDataSource(wav)
      object : DataSource by bytes {
        override fun open(dataSpec: DataSpec): Long {
          calls.incrementAndGet()
          if (dataSpec.uri == cold && limited.get()) {
            throw InvalidResponseCodeException(429, null, null,
              mapOf("Retry-After" to listOf("90")), dataSpec, byteArrayOf())
          }
          return bytes.open(dataSpec)
        }
      }
    }
    val source = LoggeRythmFailSafeCacheDataSourceFactory(
      CacheDataSource.Factory().setCache(cache).setUpstreamDataSourceFactory(upstream), upstream,
      onCacheFault = { _, _, cause -> throw AssertionError("The cache must stay healthy", cause) },
    )
    val failures = LinkedBlockingQueue<PlaybackException>()
    val completed = LinkedBlockingQueue<String>()
    val coldItem = MediaItem.Builder().setMediaId("blocked").setUri(cold).build()
    val cachedItem = MediaItem.Builder().setMediaId("cached").setUri(warm).build()
    var player: ExoPlayer? = null
    var session: MediaSession? = null
    var controller: MediaController? = null
    try {
      DataSourceInputStream(source.createDataSource(), DataSpec(warm)).use {
        assertArrayEquals(wav, it.readBytes())
      }
      instrumentation.runOnMainSync {
        val engine = ExoPlayer.Builder(context)
          .setMediaSourceFactory(DefaultMediaSourceFactory(source).setLoadErrorHandlingPolicy(LoggeRythmStreamLoadPolicy))
          .build()
        player = engine
        session = MediaSession.Builder(context, engine).setId("quota-test").build()
      }
      val controls = MediaController.Builder(context, session!!.token)
        .setApplicationLooper(Looper.getMainLooper()).buildAsync().get(10, TimeUnit.SECONDS)
      controller = controls
      instrumentation.runOnMainSync {
        controls.addListener(object : Player.Listener {
          override fun onPlayerError(error: PlaybackException) { failures.offer(error) }
          override fun onPlaybackStateChanged(state: Int) {
            if (state == Player.STATE_ENDED) controls.currentMediaItem?.mediaId?.let(completed::offer)
          }
        })
        controls.setMediaItem(coldItem)
        controls.prepare()
        applyPlayerCommand(controls, PlayerCommand.Play)
      }
      val reported = failures.poll(10, TimeUnit.SECONDS)
      assertNotNull("The app controller did not receive the source failure", reported)
      instrumentation.runOnMainSync {
        val liveError = player!!.playerError!!
        assertEquals(liveError.timestampMs, reported!!.timestampMs)
        assertEquals(90L, liveError.httpRateLimit()!!.retryAfterSeconds())
        // What a car shows: origin, HTTP status and stable code, never the raw message.
        val shown = playbackErrorText(context.resources, liveError)
        assertTrue(shown, shown.endsWith(" (HTTP 429) · P${liveError.errorCode}"))
        controls.setMediaItem(cachedItem)
        controls.prepare()
        applyPlayerCommand(controls, PlayerCommand.Play)
      }
      assertEquals("cached", completed.poll(10, TimeUnit.SECONDS))
      assertEquals("One warm fill and one cold request", 2, calls.get())

      instrumentation.runOnMainSync {
        controls.setMediaItem(coldItem)
        controls.prepare()
        applyPlayerCommand(controls, PlayerCommand.Play)
      }
      assertNotNull(failures.poll(10, TimeUnit.SECONDS))
      instrumentation.runOnMainSync {
        applyPlayerCommand(controls, PlayerCommand.Pause)
        limited.set(false)
        applyPlayerCommand(controls, PlayerCommand.Play)
      }
      assertEquals("blocked", completed.poll(10, TimeUnit.SECONDS))
      assertEquals("One more blocked request and one explicit retry", 4, calls.get())
    } finally {
      instrumentation.runOnMainSync {
        controller?.release()
        session?.release()
        player?.release()
      }
      cache.release()
      directory.deleteRecursively()
    }
  }
}
