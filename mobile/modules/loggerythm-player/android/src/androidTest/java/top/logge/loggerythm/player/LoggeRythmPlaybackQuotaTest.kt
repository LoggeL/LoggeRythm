package top.logge.loggerythm.player

import android.net.Uri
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
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.io.File
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@UnstableApi
@RunWith(AndroidJUnit4::class)
class LoggeRythmPlaybackQuotaTest {
  @Test
  fun blockedStreamIsRequestedOnceAndCachedSongStillPlays() {
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    val context = instrumentation.targetContext
    val directory = File(context.cacheDir, "quota-${UUID.randomUUID()}")
    val cache = SimpleCache(directory, NoOpCacheEvictor(), StandaloneDatabaseProvider(context))
    val warm = Uri.parse("https://music.example/api/tracks/1/stream")
    val cold = Uri.parse("https://music.example/api/tracks/2/stream")
    val calls = AtomicInteger()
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
          if (calls.incrementAndGet() > 1) {
            throw InvalidResponseCodeException(429, null, null,
              mapOf("Retry-After" to listOf("90")), dataSpec, byteArrayOf())
          }
          return bytes.open(dataSpec)
        }
      }
    }
    val source = LoggeRythmFailSafeCacheDataSourceFactory(
      CacheDataSource.Factory().setCache(cache).setUpstreamDataSourceFactory(upstream), upstream,
    )
    val error = AtomicReference<PlaybackException>()
    val failed = CountDownLatch(1)
    val ended = CountDownLatch(1)
    var player: ExoPlayer? = null
    try {
      DataSourceInputStream(source.createDataSource(), DataSpec(warm)).use {
        assertArrayEquals(wav, it.readBytes())
      }
      instrumentation.runOnMainSync {
        player = ExoPlayer.Builder(context)
          .setMediaSourceFactory(DefaultMediaSourceFactory(source).setLoadErrorHandlingPolicy(LoggeRythmStreamLoadPolicy))
          .build().apply {
            addListener(object : Player.Listener {
              override fun onPlayerError(failure: PlaybackException) {
                error.set(failure)
                failed.countDown()
              }
              override fun onPlaybackStateChanged(state: Int) {
                if (state == Player.STATE_ENDED) ended.countDown()
              }
            })
            setMediaItem(MediaItem.fromUri(cold))
            prepare()
            play()
          }
      }
      assertTrue("Cold stream did not report its quota", failed.await(10, TimeUnit.SECONDS))
      assertEquals("90", error.get().httpRateLimit()?.headerFields?.get("Retry-After")?.single())
      instrumentation.runOnMainSync {
        player!!.setMediaItem(MediaItem.fromUri(warm))
        player!!.prepare()
        player!!.play()
      }
      assertTrue("Cached audio did not play to completion", ended.await(10, TimeUnit.SECONDS))
      assertEquals("One warm fill and one cold request", 2, calls.get())
    } finally {
      instrumentation.runOnMainSync { player?.release() }
      cache.release()
      directory.deleteRecursively()
    }
  }
}
