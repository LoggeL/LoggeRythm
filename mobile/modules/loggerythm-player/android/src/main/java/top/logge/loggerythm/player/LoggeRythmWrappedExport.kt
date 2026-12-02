package top.logge.loggerythm.player

import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.net.Uri
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.UUID
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import top.logge.loggerythm.player.LoggeRythmWrappedGeometry as G

/** One rendered exhibit: frame files plus what JS must surface (alt text, image failures). */
internal data class WrappedFramesResult(
  val frames: List<File>,
  val imageFailures: List<WrappedImageFailure>,
  val alt: String,
  val finalArt: File?,
  val finalText: File?,
)

/** One poster requested for sharing (the Druckstudio's selection). */
internal data class WrappedPosterRequest(val id: String, val step: Int?)

/**
 * Renders Hörjahr frames and posters to app-private files (spec §5/§6).
 *
 * - Payload + strings are parsed strictly once per snapshot and kept for the last two snapshots.
 * - Story frames are JPEG 90 under `cache/wrapped/<snapshot>/`; a frame set is reused only when id,
 *   step, size, every render option and the app build match (all part of the name) and the set was
 *   completed with every image present (a `.complete` marker naming the set's token). A set painted
 *   with a „COVER FEHLT“ is repainted under a new token on the next request, so a transient image
 *   failure never sticks on disk and a file URI never changes its content.
 * - Posters are PNG under `cache/share-cards/wrapped/` (FileProvider path `share-cards/`).
 *
 * Every failure throws [LoggeRythmWrappedException] with a specific message; a missing image is
 * not a failure of the render (it is drawn as „COVER FEHLT“) but is reported in `imageFailures`.
 */
internal class LoggeRythmWrappedExport(
  private val cacheDir: File,
  private val images: LoggeRythmWrappedImages,
  /** Identifies the installed build; frames painted by another build are never reused. */
  private val buildStamp: String,
) {
  init {
    require(buildStamp.matches(Regex("[A-Za-z0-9_.-]{1,64}"))) { "wrapped: invalid build stamp '$buildStamp'" }
  }

  private class Loaded(val model: WrappedExhibitionModel, val stringsJson: String) {
    val strings = HashMap<String, WrappedStrings>()
    fun strings(locale: String): WrappedStrings = strings.getOrPut(locale) { WrappedStrings.parse(stringsJson, locale) }
  }

  private val lock = Any()
  private val loaded = LinkedHashMap<String, Loaded>()

  fun load(payloadJson: String, stringsJson: String): WrappedExhibitionModel {
    val model = try {
      LoggeRythmWrappedModel.parse(payloadJson)
    } catch (error: IllegalArgumentException) {
      throw LoggeRythmWrappedException("wrapped-payload-invalid", error.message ?: "wrapped: payload invalid")
    } catch (error: JSONException) {
      throw LoggeRythmWrappedException("wrapped-payload-invalid", "wrapped: payload is not JSON (${error.message})")
    }
    val entry = Loaded(model, stringsJson)
    // Parse both locales now so a broken catalog fails at load, not mid-story.
    try {
      entry.strings("de")
      entry.strings("en")
    } catch (error: IllegalArgumentException) {
      throw LoggeRythmWrappedException("wrapped-strings-invalid", error.message ?: "wrapped.strings: invalid")
    } catch (error: JSONException) {
      throw LoggeRythmWrappedException("wrapped-strings-invalid", "wrapped.strings: not JSON (${error.message})")
    }
    val stale = synchronized(lock) {
      loaded.remove(model.snapshotId)
      loaded[model.snapshotId] = entry
      val drop = loaded.keys.toList().dropLast(KEEP_SNAPSHOTS)
      drop.forEach { loaded.remove(it) }
      loaded.keys.toSet()
    }
    pruneFrameDirs(keep = stale)
    return model
  }

  private fun entry(snapshotId: String): Loaded = synchronized(lock) {
    loaded[snapshotId]
  } ?: throw LoggeRythmWrappedException(
    "wrapped-snapshot-unknown",
    "wrapped: snapshot $snapshotId is not loaded (call wrappedLoadExhibition first)",
  )

  fun renderFrames(
    snapshotId: String,
    exhibitId: String,
    width: Int,
    height: Int,
    frameCount: Int,
    options: WrappedRenderOptions,
  ): WrappedFramesResult {
    if (width !in MIN_SIDE..MAX_SIDE || height !in MIN_SIDE..MAX_SIDE) {
      throw LoggeRythmWrappedException("wrapped-size-invalid", "wrapped: frame size ${width}x$height outside $MIN_SIDE..$MAX_SIDE")
    }
    if (frameCount !in 1..MAX_FRAMES) {
      throw LoggeRythmWrappedException("wrapped-frames-invalid", "wrapped: frameCount $frameCount outside 1..$MAX_FRAMES")
    }
    checkExhibitId(exhibitId)
    val loaded = entry(snapshotId)
    val strings = loaded.strings(options.locale)
    val dir = File(File(cacheDir, FRAME_DIR), safeName(snapshotId))
    ensureDir(dir)
    val stem = "${exhibitId}-${options.step ?: "x"}-${width}x$height-${options.cacheKey()}-$buildStamp"
    val setPrefix = "$stem-$frameCount-"
    val marker = File(dir, "$stem-$frameCount.complete")
    val storyLive = options.mode == "story_live"
    try {
      // A completed set (all images present) is reused; anything else is repainted under a fresh
      // token, so file URIs never change content (image caches key by URI) and no stale
      // „COVER FEHLT“ frame survives a later, successful render.
      val reusedToken = completedToken(dir, marker, setPrefix, frameCount, storyLive)
      val token = reusedToken ?: newToken().also { clearSet(dir, marker, setPrefix) }
      val reuse = reusedToken != null
      val painter = LoggeRythmWrappedPainter(loaded.model, strings, images, options, width, height)
      val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
      try {
        val canvas = Canvas(bitmap)
        val frames = (0 until frameCount).map { i ->
          val file = File(dir, "$setPrefix$token-$i.jpg")
          // A reused set still paints its last frame once so alt text and image failures are current.
          if (!reuse || i == frameCount - 1) {
            bitmap.eraseColor(Color.TRANSPARENT)
            painter.paint(canvas, exhibitId, G.frameProgress(i, frameCount), WrappedLayer.ALL)
            if (!reuse) writeBitmap(bitmap, file, Bitmap.CompressFormat.JPEG, 90)
          }
          file
        }
        val alt = painter.alt
        var finalArt: File? = null
        var finalText: File? = null
        if (storyLive) {
          // Separate art and type layers of the last frame let JS breathe the art under still type.
          finalArt = File(dir, "$setPrefix$token-art.png")
          finalText = File(dir, "$setPrefix$token-text.png")
          if (!reuse) {
            bitmap.eraseColor(Color.TRANSPARENT)
            painter.paint(canvas, exhibitId, 1.0, WrappedLayer.ART)
            writeBitmap(bitmap, finalArt, Bitmap.CompressFormat.PNG, 100)
            bitmap.eraseColor(Color.TRANSPARENT)
            painter.paint(canvas, exhibitId, 1.0, WrappedLayer.TEXT)
            writeBitmap(bitmap, finalText, Bitmap.CompressFormat.PNG, 100)
          }
        }
        val imageFailures = images.failuresAmong(painter.attemptedImages)
        if (!reuse && imageFailures.isEmpty()) writeMarker(marker, token)
        return WrappedFramesResult(
          frames = frames,
          imageFailures = imageFailures,
          alt = alt,
          finalArt = finalArt,
          finalText = finalText,
        )
      } finally {
        bitmap.recycle()
      }
    } catch (error: LoggeRythmWrappedException) {
      throw error
    } catch (error: Throwable) {
      // Painter/geometry checks (require, payload-missing, unknown string key, OOM …) keep their
      // specific message and name the exhibit instead of collapsing into a generic module error.
      throw LoggeRythmWrappedException(
        "wrapped-render-failed",
        "wrapped.$exhibitId: ${error.javaClass.simpleName}: ${error.message ?: "(no message)"}",
      )
    }
  }

  /** Renders every requested poster; collects all failures and throws them together. */
  fun renderPosters(
    context: Context,
    snapshotId: String,
    requests: List<WrappedPosterRequest>,
    options: WrappedRenderOptions,
  ): Pair<List<Uri>, List<WrappedImageFailure>> {
    if (requests.isEmpty()) throw LoggeRythmWrappedException("wrapped-posters-empty", "wrapped: no poster selected")
    if (options.mode != "poster") {
      throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.options.mode: posters need mode=poster")
    }
    val loaded = entry(snapshotId)
    val strings = loaded.strings(options.locale)
    val (w, h) = POSTER_SIZE[options.format]
      ?: throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.options.format: no poster size for ${options.format}")
    val dir = File(File(cacheDir, SHARE_DIR), "wrapped")
    ensureDir(dir)
    dir.listFiles()?.forEach { stale ->
      if (stale.isFile && !stale.delete()) {
        throw LoggeRythmWrappedException("wrapped-share-cleanup-failed", "wrapped: could not delete stale poster ${stale.name}")
      }
    }
    val failures = mutableListOf<String>()
    val uris = mutableListOf<Uri>()
    val attempted = LinkedHashSet<String>()
    val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    try {
      val canvas = Canvas(bitmap)
      requests.forEach { req ->
        try {
          checkExhibitId(req.id)
          val painter = LoggeRythmWrappedPainter(loaded.model, strings, images, options.copy(step = req.step), w, h)
          bitmap.eraseColor(Color.TRANSPARENT)
          painter.paint(canvas, req.id, 1.0, WrappedLayer.ALL)
          attempted += painter.attemptedImages
          val name = "loggerythm-${loaded.model.year}-${wrappedDisplayNumber(req.id).toString().padStart(2, '0')}-${req.id}-${options.format}.png"
          val file = File(dir, name)
          writeBitmap(bitmap, file, Bitmap.CompressFormat.PNG, 100)
          uris += FileProvider.getUriForFile(context, LoggeRythmLyricsShareCard.authority(context), file)
        } catch (error: Exception) {
          failures += "${req.id}: ${error.message ?: error.javaClass.simpleName}"
        }
      }
    } finally {
      bitmap.recycle()
    }
    if (failures.isNotEmpty()) {
      throw LoggeRythmWrappedException(
        "wrapped-poster-failed",
        "wrapped: ${failures.size} of ${requests.size} posters failed — ${failures.joinToString("; ")}",
      )
    }
    return uris to images.failuresAmong(attempted)
  }

  fun clear() {
    synchronized(lock) { loaded.clear() }
    images.clear()
  }

  private fun checkExhibitId(id: String) {
    // Only the 14 shown pictures are drawn; Sternbild, Tempo-Relief and the old hall
    // interstitials have no entry point any more (plan R6) and fail loudly if asked for.
    if (id !in WRAPPED_SHOWN_ORDER) {
      throw LoggeRythmWrappedException("wrapped-exhibit-unknown", "wrapped: $id is not a shown exhibit")
    }
  }

  private fun pruneFrameDirs(keep: Set<String>) {
    val root = File(cacheDir, FRAME_DIR)
    if (!root.isDirectory) return
    val keepNames = keep.map(::safeName).toSet()
    root.listFiles()?.forEach { dir ->
      if (dir.name !in keepNames && !dir.deleteRecursively()) {
        throw LoggeRythmWrappedException("wrapped-cache-cleanup-failed", "wrapped: could not delete stale frames ${dir.name}")
      }
    }
  }

  private fun ensureDir(dir: File) {
    if (!dir.isDirectory && !dir.mkdirs()) {
      throw LoggeRythmWrappedException("wrapped-cache-dir-failed", "wrapped: could not create ${dir.name}")
    }
  }

  /**
   * The token of a completed frame set, or null when it has to be painted: no marker yet, or the OS
   * trimmed one of its files from the cache (a cache miss, not an error).
   */
  private fun completedToken(dir: File, marker: File, setPrefix: String, frameCount: Int, storyLive: Boolean): String? {
    if (!marker.exists()) return null
    if (!marker.isFile) throw LoggeRythmWrappedException("wrapped-cache-invalid", "wrapped: ${marker.name} is not a file")
    val token = try {
      marker.readText().trim()
    } catch (error: IOException) {
      throw LoggeRythmWrappedException("wrapped-cache-invalid", "wrapped: could not read ${marker.name} (${error.message})")
    }
    if (!TOKEN.matches(token)) throw LoggeRythmWrappedException("wrapped-cache-invalid", "wrapped: ${marker.name} holds no valid token")
    val names = (0 until frameCount).map { "$setPrefix$token-$it.jpg" } +
      if (storyLive) listOf("$setPrefix$token-art.png", "$setPrefix$token-text.png") else emptyList()
    return token.takeIf { names.all { File(dir, it).isFile } }
  }

  /** Deletes the marker and every file of earlier paints of this set. */
  private fun clearSet(dir: File, marker: File, setPrefix: String) {
    if (marker.exists() && !marker.delete()) {
      throw LoggeRythmWrappedException("wrapped-cache-cleanup-failed", "wrapped: could not delete ${marker.name}")
    }
    dir.listFiles()?.forEach { file ->
      if (file.name.startsWith(setPrefix) && !file.delete()) {
        throw LoggeRythmWrappedException("wrapped-cache-cleanup-failed", "wrapped: could not delete stale frame ${file.name}")
      }
    }
  }

  private fun newToken(): String = UUID.randomUUID().toString().replace("-", "").substring(0, 12)

  private fun writeMarker(file: File, token: String) {
    val tmp = File(file.parentFile, "${file.name}.tmp")
    try {
      tmp.writeText(token)
    } catch (error: IOException) {
      throw LoggeRythmWrappedException("wrapped-write-failed", "wrapped: could not write ${file.name} (${error.message})")
    }
    if (!tmp.renameTo(file)) {
      throw LoggeRythmWrappedException("wrapped-write-failed", "wrapped: could not move ${file.name} into place")
    }
  }

  private fun writeBitmap(bitmap: Bitmap, file: File, format: Bitmap.CompressFormat, quality: Int) {
    val tmp = File(file.parentFile, "${file.name}.tmp")
    try {
      FileOutputStream(tmp).use { out ->
        if (!bitmap.compress(format, quality, out)) {
          throw LoggeRythmWrappedException("wrapped-encode-failed", "wrapped: could not encode ${file.name}")
        }
      }
    } catch (error: IOException) {
      throw LoggeRythmWrappedException("wrapped-write-failed", "wrapped: could not write ${file.name} (${error.message})")
    }
    if (!tmp.renameTo(file)) {
      throw LoggeRythmWrappedException("wrapped-write-failed", "wrapped: could not move ${file.name} into place")
    }
  }

  companion object {
    private const val FRAME_DIR = "wrapped"
    private const val SHARE_DIR = "share-cards"
    private const val KEEP_SNAPSHOTS = 2
    private const val MIN_SIDE = 64
    private const val MAX_SIDE = 2160
    private const val MAX_FRAMES = 48
    private val TOKEN = Regex("[0-9a-f]{12}")
    internal val POSTER_SIZE = mapOf("story" to (1080 to 1920), "quadrat" to (1080 to 1080), "hochformat" to (1080 to 1350))

    internal fun safeName(raw: String): String = sha256Hex(raw).substring(0, 16)

    internal fun parsePosterRequests(json: String): List<WrappedPosterRequest> {
      val array = try {
        JSONArray(json)
      } catch (error: JSONException) {
        throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.posters: not a JSON array (${error.message})")
      }
      return (0 until array.length()).map { i ->
        val o = array.optJSONObject(i)
          ?: throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.posters[$i]: not an object")
        o.keys().forEach { key ->
          if (key != "id" && key != "step") {
            throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.posters[$i]: unknown key $key")
          }
        }
        val id = o.opt("id") as? String
          ?: throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.posters[$i].id: must be a string")
        val step = if (o.has("step") && !o.isNull("step")) {
          val raw = o.get("step") as? Number
            ?: throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.posters[$i].step: must be an integer")
          if (raw.toDouble() % 1.0 != 0.0 || raw.toInt() !in 0..4) {
            throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.posters[$i].step: out of range ($raw)")
          }
          raw.toInt()
        } else {
          null
        }
        WrappedPosterRequest(id, step)
      }
    }

    /** Must run on the main thread. */
    fun openShareSheet(activity: Activity, uris: List<Uri>, shareText: String, chooserTitle: String) {
      require(uris.isNotEmpty()) { "wrapped: nothing to share" }
      val send = if (uris.size == 1) {
        Intent(Intent.ACTION_SEND).apply { putExtra(Intent.EXTRA_STREAM, uris[0]) }
      } else {
        Intent(Intent.ACTION_SEND_MULTIPLE).apply { putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris)) }
      }
      send.type = "image/png"
      send.putExtra(Intent.EXTRA_TEXT, shareText)
      val clip = ClipData.newRawUri(chooserTitle, uris[0])
      uris.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
      send.clipData = clip
      send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      val chooser = Intent.createChooser(send, chooserTitle).apply { addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION) }
      activity.startActivity(chooser)
    }

    internal fun framesToJson(result: WrappedFramesResult): JSONObject = JSONObject().apply {
      put("frames", JSONArray(result.frames.map { Uri.fromFile(it).toString() }))
      put("imageFailures", failuresToJson(result.imageFailures))
      put("alt", result.alt)
      put("finalArt", result.finalArt?.let { Uri.fromFile(it).toString() } ?: JSONObject.NULL)
      put("finalText", result.finalText?.let { Uri.fromFile(it).toString() } ?: JSONObject.NULL)
    }

    internal fun failuresToJson(failures: List<WrappedImageFailure>): JSONArray =
      JSONArray(failures.map { JSONObject().put("url", it.url).put("error", it.error) })
  }
}
