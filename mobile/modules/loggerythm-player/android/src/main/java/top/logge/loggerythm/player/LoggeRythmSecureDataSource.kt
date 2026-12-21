package top.logge.loggerythm.player

import android.content.Context
import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSourceException
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.FileDataSource
import androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.cache.Cache
import androidx.media3.datasource.cache.CacheDataSink
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy.LoadErrorInfo
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

/**
 * Creates the only HTTP transport used by Media3. Redirects stay disabled even after an optional
 * test-only builder customization, so a vaulted Cookie can never be replayed to a Location target.
 */
internal fun failClosedMediaHttpDataSourceFactory(
  configure: OkHttpClient.Builder.() -> Unit = {},
): DataSource.Factory = OkHttpDataSource.Factory(failClosedMediaHttpClient {
  // A cold stream can still be preparing its first bytes after OkHttp's 10s default.
  readTimeout(45, TimeUnit.SECONDS)
  configure()
})

internal fun failClosedMediaHttpClient(
  configure: OkHttpClient.Builder.() -> Unit = {},
): OkHttpClient = OkHttpClient.Builder()
    .apply(configure)
    .followRedirects(false)
    .followSslRedirects(false)
    .build()

@UnstableApi
internal fun Throwable.httpRateLimit(): InvalidResponseCodeException? =
  generateSequence(this) { it.cause }.filterIsInstance<InvalidResponseCodeException>()
    .firstOrNull { it.responseCode == 429 }

@UnstableApi
internal fun InvalidResponseCodeException.retryAfterSeconds(): Long? =
  headerFields.entries.firstOrNull { it.key.equals("Retry-After", ignoreCase = true) }
    ?.value?.firstOrNull()?.trim()?.toLongOrNull()?.takeIf { it > 0 }

@UnstableApi
internal object LoggeRythmStreamLoadPolicy : DefaultLoadErrorHandlingPolicy() {
  override fun getRetryDelayMsFor(loadErrorInfo: LoadErrorInfo): Long =
    if (loadErrorInfo.exception.httpRateLimit() != null) C.TIME_UNSET
    else super.getRetryDelayMsFor(loadErrorInfo)
}

/**
 * Opens with the current session Cookie. When the server [refused] it and the session got a new one
 * in the meantime (password change), the request is repeated once with that. Before the new Cookie is
 * here, Media3's own load retries (0 s, 1 s, 2 s) lead back to this function.
 */
internal fun <T> openWithSessionCookie(
  cookie: () -> String?,
  refused: (Exception) -> Boolean,
  reset: () -> Unit,
  open: (String?) -> T,
): T {
  val sent = cookie()
  return try {
    open(sent)
  } catch (error: Exception) {
    val current = cookie()
    if (!refused(error) || sent == null || current == null || current == sent) throw error
    reset()
    open(current)
  }
}

@UnstableApi
internal class LoggeRythmSecureDataSourceFactory internal constructor(
  private val upstreamFactory: DataSource.Factory,
  private val cookieFor: (String) -> String?,
) : DataSource.Factory {
  constructor(context: Context) : this(
    DefaultDataSource.Factory(
      context.applicationContext,
      failClosedMediaHttpDataSourceFactory(),
    ),
    LoggeRythmPlayerRuntime::cookieFor,
  )

  override fun createDataSource(): DataSource = SecureDataSource(
    upstreamFactory.createDataSource(),
    cookieFor,
  )

  private class SecureDataSource(
    private val upstream: DataSource,
    private val cookieFor: (String) -> String?,
  ) : DataSource {
    private var openedUri: Uri? = null

    override fun addTransferListener(transferListener: TransferListener) {
      upstream.addTransferListener(transferListener)
    }

    override fun open(dataSpec: DataSpec): Long {
      openedUri = dataSpec.uri
      return try {
        openWithSessionCookie(
          cookie = { cookieFor(dataSpec.uri.toString()) },
          refused = { (it as? InvalidResponseCodeException)?.responseCode == 401 },
          reset = upstream::close,
        ) { cookie ->
          val allowedHeaders = if (cookie == null) emptyMap() else mapOf("Cookie" to cookie)
          upstream.open(dataSpec.withRequestHeaders(allowedHeaders))
        }
      } catch (error: Exception) {
        openedUri = null
        throw error
      }
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int =
      upstream.read(buffer, offset, length)

    // Keep redirects or upstream implementation details out of cache metadata.
    override fun getUri(): Uri? = openedUri

    override fun getResponseHeaders(): Map<String, List<String>> = upstream.responseHeaders

    override fun close() {
      try {
        upstream.close()
      } finally {
        openedUri = null
      }
    }
  }
}

/** What broke when a stream had to bypass the cache; [code] is stable for diagnostics. */
internal enum class LoggeRythmCacheFault(val code: String) {
  WRITE("cache-write-failed"),
  INDEX("cache-index-failed"),
  FILE("cache-file-failed"),
  LENGTH("cache-length-mismatch"),
}

/**
 * The part of the cache that caused this error of a [CacheDataSource], or null when the network did.
 * CacheDataSource throws the errors of its sources unwrapped (Media3 1.10.1), and only https reaches
 * it here, so a [FileDataSource] error can only come from reading a cached span. The bare
 * [DataSourceException] is its own check of the position against the cached content length.
 */
@UnstableApi
internal fun Throwable.cacheFault(): LoggeRythmCacheFault? = when {
  this is CacheDataSink.CacheDataSinkException -> LoggeRythmCacheFault.WRITE
  this is Cache.CacheException -> LoggeRythmCacheFault.INDEX
  this is FileDataSource.FileDataSourceException -> LoggeRythmCacheFault.FILE
  javaClass == DataSourceException::class.java &&
    (this as DataSourceException).reason == PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE ->
    LoggeRythmCacheFault.LENGTH
  else -> null
}

/** One byte range source, free of Android types so that [LoggeRythmCacheFallback] runs in JVM tests. */
internal interface LoggeRythmRangeSource {
  /** [length] may be [C.LENGTH_UNSET]. */
  fun open(position: Long, length: Long): Long
  fun read(buffer: ByteArray, offset: Int, length: Int): Int
  fun close()
}

/**
 * Reads through [cached] and goes on from [direct] at the same byte when the cache itself is broken.
 * Network and HTTP errors are thrown as they are: Media3's load error policy owns their retries, and
 * asking the server a second time here would only double its load and the wait for the error.
 */
@UnstableApi
internal class LoggeRythmCacheFallback(
  private val cached: LoggeRythmRangeSource,
  private val direct: LoggeRythmRangeSource,
  private val onCacheFault: (stage: String, fault: LoggeRythmCacheFault, cause: Throwable) -> Unit,
) {
  private var active: LoggeRythmRangeSource? = null
  private var position = 0L
  private var remaining = C.LENGTH_UNSET.toLong()

  val isDirect: Boolean get() = active === direct

  fun open(position: Long, length: Long, cacheable: Boolean): Long {
    this.position = position
    remaining = length
    if (!cacheable) {
      active = direct
      return direct.open(position, length)
    }
    active = cached
    return try {
      cached.open(position, length)
    } catch (error: Exception) {
      leaveCache("open", error)
      direct.open(position, length)
    }
  }

  fun read(buffer: ByteArray, offset: Int, length: Int): Int {
    val source = active ?: throw IllegalStateException("player-data-source-not-open")
    val read = try {
      source.read(buffer, offset, length)
    } catch (error: Exception) {
      if (source !== cached) throw error
      leaveCache("read", error)
      if (remaining == 0L) return C.RESULT_END_OF_INPUT
      direct.open(position, remaining)
      direct.read(buffer, offset, length)
    }
    if (read != C.RESULT_END_OF_INPUT) {
      position += read
      if (remaining != C.LENGTH_UNSET.toLong()) remaining = (remaining - read).coerceAtLeast(0L)
    }
    return read
  }

  fun close() {
    try {
      active?.close()
    } finally {
      active = null
    }
  }

  private fun leaveCache(stage: String, error: Exception) {
    val fault = error.cacheFault() ?: throw error
    try {
      cached.close()
    } catch (closing: Exception) {
      error.addSuppressed(closing)
    }
    onCacheFault(stage, fault, error)
    active = direct
  }
}

@UnstableApi
internal class LoggeRythmFailSafeCacheDataSourceFactory(
  private val cacheFactory: CacheDataSource.Factory,
  private val fallbackFactory: DataSource.Factory,
  private val onCacheFault: (stage: String, fault: LoggeRythmCacheFault, cause: Throwable) -> Unit,
) : DataSource.Factory {
  override fun createDataSource(): DataSource = FailSafeCacheDataSource(
    cacheFactory.createDataSource(),
    fallbackFactory.createDataSource(),
    onCacheFault,
  )

  private class FailSafeCacheDataSource(
    private val cached: DataSource,
    private val direct: DataSource,
    onCacheFault: (stage: String, fault: LoggeRythmCacheFault, cause: Throwable) -> Unit,
  ) : DataSource {
    private var openedSpec: DataSpec? = null
    private val fallback = LoggeRythmCacheFallback(RangeSource(cached), RangeSource(direct), onCacheFault)

    private inner class RangeSource(private val source: DataSource) : LoggeRythmRangeSource {
      override fun open(position: Long, length: Long): Long {
        val spec = checkNotNull(openedSpec) { "player-data-source-not-open" }
        return source.open(spec.buildUpon().setPosition(position).setLength(length).build())
      }

      override fun read(buffer: ByteArray, offset: Int, length: Int): Int = source.read(buffer, offset, length)

      override fun close() = source.close()
    }

    override fun addTransferListener(transferListener: TransferListener) {
      cached.addTransferListener(transferListener)
      direct.addTransferListener(transferListener)
    }

    override fun open(dataSpec: DataSpec): Long {
      openedSpec = dataSpec
      return fallback.open(dataSpec.position, dataSpec.length, cacheable = dataSpec.uri.scheme == "https")
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int = fallback.read(buffer, offset, length)

    override fun getUri(): Uri? = active()?.uri

    override fun getResponseHeaders(): Map<String, List<String>> = active()?.responseHeaders ?: emptyMap()

    override fun close() {
      try {
        fallback.close()
      } finally {
        openedSpec = null
      }
    }

    private fun active(): DataSource? = when {
      openedSpec == null -> null
      fallback.isDirect -> direct
      else -> cached
    }
  }
}
