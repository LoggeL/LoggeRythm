package top.logge.loggerythm.player

import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.datasource.DataSourceException
import androidx.media3.datasource.FileDataSource
import androidx.media3.datasource.cache.Cache
import androidx.media3.datasource.cache.CacheDataSink
import java.io.IOException
import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** The cache may only be bypassed when it broke itself; network errors must surface once. */
class LoggeRythmCacheFallbackTest {
  private val content = ByteArray(1_000) { it.toByte() }

  private class FakeSource(
    private val content: ByteArray,
    private val chunk: Int = 100,
  ) : LoggeRythmRangeSource {
    val opened = mutableListOf<Pair<Long, Long>>()
    var closes = 0
    var failOpen: Exception? = null
    var failClose: Exception? = null
    /** [failRead] is thrown once the read position reaches this byte. */
    var failReadAt = Long.MAX_VALUE
    var failRead: Exception? = null
    private var position = 0L
    private var end = 0L

    override fun open(position: Long, length: Long): Long {
      opened += position to length
      failOpen?.let { throw it }
      this.position = position
      end = if (length == C.LENGTH_UNSET.toLong()) content.size.toLong() else position + length
      return end - position
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
      if (position >= failReadAt) throw checkNotNull(failRead)
      if (position == end) return C.RESULT_END_OF_INPUT
      val n = minOf(length.toLong(), chunk.toLong(), end - position).toInt()
      content.copyInto(buffer, offset, position.toInt(), position.toInt() + n)
      position += n
      return n
    }

    override fun close() {
      closes++
      failClose?.let { throw it }
    }
  }

  private val cached = FakeSource(content)
  private val direct = FakeSource(content)
  private val faults = mutableListOf<Triple<String, LoggeRythmCacheFault, Throwable>>()
  private val source = LoggeRythmCacheFallback(cached, direct) { stage, fault, cause ->
    faults += Triple(stage, fault, cause)
  }

  private fun fileError() = FileDataSource.FileDataSourceException(
    "read", IOException("EIO"), PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
  )

  private fun cacheFaults(): Map<LoggeRythmCacheFault, Exception> = mapOf(
    LoggeRythmCacheFault.WRITE to CacheDataSink.CacheDataSinkException(IOException("ENOSPC")),
    LoggeRythmCacheFault.INDEX to Cache.CacheException("index"),
    LoggeRythmCacheFault.FILE to fileError(),
    LoggeRythmCacheFault.LENGTH to
      DataSourceException(PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE),
  )

  private fun networkErrors(): List<Exception> = listOf(
    SocketTimeoutException("timeout"),
    IOException("unexpected end of stream"),
    InterruptedIOException(),
    DataSourceException(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED),
    // what HttpDataSourceException and InvalidResponseCodeException are here: a subclass
    object : DataSourceException(PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE) {},
  )

  private fun readAll(): ByteArray {
    val out = ArrayList<Byte>()
    val buffer = ByteArray(64)
    while (true) {
      val n = source.read(buffer, 0, buffer.size)
      if (n == C.RESULT_END_OF_INPUT) return out.toByteArray()
      for (i in 0 until n) out += buffer[i]
    }
  }

  @Test
  fun aHealthyCacheNeverTouchesTheNetworkSource() {
    assertEquals(1_000L, source.open(0, C.LENGTH_UNSET.toLong(), cacheable = true))
    assertArrayEquals(content, readAll())
    source.close()
    assertEquals(emptyList<Pair<Long, Long>>(), direct.opened)
    assertEquals(0, direct.closes)
    assertEquals(1, cached.closes)
  }

  @Test
  fun everyCacheFaultOnOpenFallsBackWithTheSameRange() {
    for ((fault, error) in cacheFaults()) {
      cached.failOpen = error
      direct.opened.clear()
      faults.clear()
      assertEquals(300L, source.open(200, 300, cacheable = true))
      assertArrayEquals(content.copyOfRange(200, 500), readAll())
      assertTrue(source.isDirect)
      source.close()
      assertEquals(listOf(200L to 300L), direct.opened)
      assertEquals(listOf(Triple("open", fault, error)), faults)
    }
  }

  @Test
  fun everyCacheFaultWhileReadingResumesAtTheNextByte() {
    for ((fault, error) in cacheFaults()) {
      for (length in listOf(C.LENGTH_UNSET.toLong(), 700L)) {
        cached.failRead = error
        cached.failReadAt = 350
        direct.opened.clear()
        faults.clear()
        source.open(100, length, cacheable = true)
        val end = if (length == 700L) 800 else 1_000
        assertArrayEquals("$fault, length $length", content.copyOfRange(100, end), readAll())
        source.close()
        // reads of 64 bytes from 100: the first at or behind 350 starts at 356
        val remaining = if (length == 700L) 444L else length
        assertEquals(listOf(356L to remaining), direct.opened)
        assertEquals(listOf(Triple("read", fault, error)), faults)
      }
    }
  }

  @Test
  fun aCacheFaultBehindTheLastByteEndsTheStream() {
    cached.failRead = fileError()
    cached.failReadAt = 300
    source.open(200, 100, cacheable = true)
    assertArrayEquals(content.copyOfRange(200, 300), readAll())
    assertEquals(emptyList<Pair<Long, Long>>(), direct.opened)
  }

  @Test
  fun networkErrorsPropagateOnceWithoutASecondRequest() {
    for (error in networkErrors()) {
      assertNull("$error", error.cacheFault())
      cached.failOpen = error
      assertSame(error, failure { source.open(0, C.LENGTH_UNSET.toLong(), cacheable = true) })
      source.close()

      cached.failOpen = null
      cached.failRead = error
      cached.failReadAt = 0
      source.open(0, C.LENGTH_UNSET.toLong(), cacheable = true)
      assertSame(error, failure { source.read(ByteArray(10), 0, 10) })
      source.close()
    }
    assertEquals(emptyList<Pair<Long, Long>>(), direct.opened)
    assertEquals(0, faults.size)
  }

  @Test
  fun anErrorOfTheFallbackItselfPropagates() {
    cached.failOpen = fileError()
    cached.failClose = IOException("close")
    val offline = SocketTimeoutException("offline")
    direct.failOpen = offline
    assertSame(offline, failure { source.open(0, C.LENGTH_UNSET.toLong(), cacheable = true) })
    assertEquals(listOf("close"), faults.single().third.suppressed.map { it.message })
  }

  @Test
  fun onlyCacheableStreamsGoThroughTheCache() {
    source.open(0, 10, cacheable = false)
    assertTrue(source.isDirect)
    direct.failRead = fileError()
    direct.failReadAt = 0
    assertSame(direct.failRead, failure { source.read(ByteArray(10), 0, 10) })
    assertEquals(emptyList<Pair<Long, Long>>(), cached.opened)
    assertEquals(0, faults.size)
  }

  private fun failure(block: () -> Unit): Throwable {
    try {
      block()
    } catch (error: Throwable) {
      return error
    }
    fail("expected an error")
    throw AssertionError()
  }
}
