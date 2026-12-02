package top.logge.loggerythm.player

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Log
import android.util.LruCache

internal data class WrappedImageFailure(val url: String, val error: String)

/**
 * Decoded bitmaps for the Hörjahr renderer (covers, artist portraits).
 *
 * Bytes come through [LoggeRythmArtworkPaletteExtractor.fetchBytes] (https only, redirects
 * rejected, session cookie only for the API origin, 10 MB cap). Decoded bitmaps live in a 48 MB
 * LRU. A failed URL is remembered with its error and never retried within this process run, so
 * every frame of an exhibit shows the same visible „COVER FEHLT“ state; failures are reported back
 * to JS in `imageFailures` (they are never swallowed).
 */
internal class LoggeRythmWrappedImages(private val fetcher: LoggeRythmArtworkPaletteExtractor) {
  private val cache = object : LruCache<String, Bitmap>(MAX_BYTES) {
    override fun sizeOf(key: String, value: Bitmap): Int = value.byteCount
  }
  private val failures = LinkedHashMap<String, String>()
  private val lock = Any()

  /** The bitmap for [url], or null when it failed (the failure is recorded). */
  fun get(url: String): Bitmap? {
    synchronized(lock) {
      cache.get(url)?.let { return it }
      if (failures.containsKey(url)) return null
    }
    val result = runCatching { decode(fetcher.fetchBytes(url)) }
    synchronized(lock) {
      return result.fold(
        onSuccess = { bitmap ->
          cache.put(url, bitmap)
          bitmap
        },
        onFailure = { error ->
          val message = when (error) {
            is LoggeRythmArtworkPaletteException -> error.code
            else -> "${error.javaClass.simpleName}: ${error.message}"
          }
          Log.e(TAG, "Hörjahr image failed: $url → $message")
          failures[url] = message
          null
        },
      )
    }
  }

  fun failureFor(url: String): String? = synchronized(lock) { failures[url] }

  fun failuresAmong(urls: Collection<String>): List<WrappedImageFailure> = synchronized(lock) {
    urls.distinct().mapNotNull { url -> failures[url]?.let { WrappedImageFailure(url, it) } }
  }

  fun clear() = synchronized(lock) {
    cache.evictAll()
    failures.clear()
  }

  private fun decode(bytes: ByteArray): Bitmap {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw LoggeRythmArtworkPaletteException("artwork-decode-failed")
    val options = BitmapFactory.Options().apply {
      inSampleSize = LoggeRythmArtworkPaletteExtractor.computeSampleSize(bounds.outWidth, bounds.outHeight, MAX_DIM)
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
      ?: throw LoggeRythmArtworkPaletteException("artwork-decode-failed")
  }

  companion object {
    private const val TAG = "LoggeRythmWrapped"
    private const val MAX_BYTES = 48 * 1024 * 1024
    private const val MAX_DIM = 900
  }
}
