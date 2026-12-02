package top.logge.loggerythm.player

import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.net.Uri
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

internal class LoggeRythmShareCardException(val code: String) : IllegalStateException(code)

/** Dedicated subclass so the merged manifest never collides with another library's FileProvider. */
class LoggeRythmShareCardProvider : FileProvider()

internal data class LyricsShareCardSpec(
  val lines: List<String>,
  val title: String,
  val artist: String,
  val backgroundColor: Int,
  val shareText: String,
  val chooserTitle: String,
) {
  companion object {
    const val MAX_LINES = 5
    private const val MAX_LINE_CHARS = 240
    private const val MAX_META_CHARS = 300
    private val HEX_RGB = Regex("#[0-9a-fA-F]{6}")

    /** Strict validation: every malformed input is a named failure, never a quiet default. */
    fun parse(
      lines: List<String?>,
      title: String?,
      artist: String?,
      backgroundColor: String?,
      shareText: String?,
      chooserTitle: String?,
    ): LyricsShareCardSpec {
      if (lines.isEmpty()) throw LoggeRythmShareCardException("share-card-lines-empty")
      if (lines.size > MAX_LINES) throw LoggeRythmShareCardException("share-card-too-many-lines")
      val normalizedLines = lines.map { line ->
        val trimmed = line?.trim() ?: throw LoggeRythmShareCardException("share-card-line-invalid")
        if (trimmed.isEmpty() || trimmed.length > MAX_LINE_CHARS) {
          throw LoggeRythmShareCardException("share-card-line-invalid")
        }
        trimmed
      }
      val normalizedTitle = requireText(title, "share-card-title-invalid")
      val normalizedArtist = requireText(artist, "share-card-artist-invalid")
      val color = backgroundColor?.trim()
      if (color == null || !HEX_RGB.matches(color)) {
        throw LoggeRythmShareCardException("share-card-color-invalid")
      }
      val text = shareText?.trim()
      if (text.isNullOrEmpty() || text.length > 2_000) {
        throw LoggeRythmShareCardException("share-card-text-invalid")
      }
      return LyricsShareCardSpec(
        lines = normalizedLines,
        title = normalizedTitle,
        artist = normalizedArtist,
        backgroundColor = Color.parseColor(color),
        shareText = text,
        chooserTitle = requireText(chooserTitle, "share-card-chooser-title-invalid"),
      )
    }

    private fun requireText(value: String?, code: String): String {
      val trimmed = value?.trim()
      if (trimmed.isNullOrEmpty() || trimmed.length > MAX_META_CHARS) {
        throw LoggeRythmShareCardException(code)
      }
      return trimmed
    }
  }
}

/**
 * Renders the "Songtext-Karte" (4:5 PNG) and hands it to the Android share sheet through a
 * private [LoggeRythmShareCardProvider] URI with a one-shot read grant.
 */
internal object LoggeRythmLyricsShareCard {
  private const val WIDTH = 1080
  private const val HEIGHT = 1350
  private const val PADDING = 96f
  private const val CARD_DIR = "share-cards"
  private const val BRAND = 0xFFD6FF4B.toInt()
  private const val INK = 0xFF0F0E11.toInt()
  private const val PAPER = 0xFFF4F0E6.toInt()

  fun authority(context: Context): String = "${context.packageName}.loggerythm.sharecards"

  /** Render and persist on a background thread; returns the content URI to share. */
  fun renderToUri(context: Context, spec: LyricsShareCardSpec): Uri {
    val bitmap = render(spec)
    val dir = File(context.cacheDir, CARD_DIR)
    if (!dir.isDirectory && !dir.mkdirs()) throw LoggeRythmShareCardException("share-card-dir-failed")
    // Only the most recent card is ever needed; older ones are stale cache. Subdirectories (the
    // Hörjahr posters live in share-cards/wrapped/) belong to other features and stay.
    dir.listFiles()?.forEach { stale ->
      if (stale.isFile && !stale.delete()) throw LoggeRythmShareCardException("share-card-cleanup-failed")
    }
    val file = File(dir, "lyrics-${System.currentTimeMillis()}.png")
    try {
      FileOutputStream(file).use { out ->
        if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)) {
          throw LoggeRythmShareCardException("share-card-encode-failed")
        }
      }
    } catch (error: IOException) {
      throw LoggeRythmShareCardException("share-card-write-failed")
    } finally {
      bitmap.recycle()
    }
    return FileProvider.getUriForFile(context, authority(context), file)
  }

  /** Must run on the main thread. */
  fun openShareSheet(activity: Activity, uri: Uri, spec: LyricsShareCardSpec) {
    val send = Intent(Intent.ACTION_SEND).apply {
      type = "image/png"
      putExtra(Intent.EXTRA_STREAM, uri)
      putExtra(Intent.EXTRA_TEXT, spec.shareText)
      putExtra(Intent.EXTRA_TITLE, spec.title)
      clipData = ClipData.newRawUri(spec.title, uri)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    val chooser = Intent.createChooser(send, spec.chooserTitle).apply {
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    activity.startActivity(chooser)
  }

  internal fun render(spec: LyricsShareCardSpec): Bitmap {
    val bitmap = Bitmap.createBitmap(WIDTH, HEIGHT, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    val base = spec.backgroundColor or 0xFF000000.toInt()
    val light = luminance(base) > 0.45
    val ink = if (light) INK else PAPER
    val markColor = if (light) INK else BRAND

    val background = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      shader = LinearGradient(
        0f, 0f, 0f, HEIGHT.toFloat(),
        base, darken(base, 0.38f),
        Shader.TileMode.CLAMP,
      )
    }
    canvas.drawRect(0f, 0f, WIDTH.toFloat(), HEIGHT.toFloat(), background)

    val contentWidth = (WIDTH - PADDING * 2).toInt()

    // Footer metrics first so the lyric block can be centred in the remaining space.
    val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = ink
      textSize = 44f
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    val artistPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = withAlpha(ink, 0.72f)
      textSize = 36f
      typeface = Typeface.DEFAULT
    }
    val footerTop = HEIGHT - PADDING - 200f

    // Opening quote glyph.
    val quotePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = withAlpha(markColor, 0.9f)
      textSize = 200f
      typeface = Typeface.create(Typeface.SERIF, Typeface.BOLD)
    }
    canvas.drawText("“", PADDING - 8f, PADDING + 150f, quotePaint)

    val lyricTop = PADDING + 190f
    val lyricBottom = footerTop - 48f
    val lyricLayout = fitLyrics(spec.lines.joinToString("\n"), ink, contentWidth, lyricBottom - lyricTop)
    canvas.save()
    canvas.translate(PADDING, lyricTop + ((lyricBottom - lyricTop) - lyricLayout.height) / 2f)
    lyricLayout.draw(canvas)
    canvas.restore()

    val divider = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = withAlpha(ink, 0.24f)
      strokeWidth = 3f
    }
    canvas.drawLine(PADDING, footerTop, WIDTH - PADDING, footerTop, divider)

    val markSize = 96f
    val metaWidth = contentWidth - markSize - 32f
    val title = TextUtils.ellipsize(spec.title, titlePaint, metaWidth, TextUtils.TruncateAt.END)
    val artist = TextUtils.ellipsize(spec.artist, artistPaint, metaWidth, TextUtils.TruncateAt.END)
    canvas.drawText(title, 0, title.length, PADDING, footerTop + 88f, titlePaint)
    canvas.drawText(artist, 0, artist.length, PADDING, footerTop + 140f, artistPaint)

    drawMark(canvas, WIDTH - PADDING - markSize, footerTop + 44f, markSize, markColor)
    val wordmarkPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = withAlpha(ink, 0.72f)
      textSize = 26f
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      textAlign = Paint.Align.RIGHT
      letterSpacing = 0.04f
    }
    canvas.drawText("LoggeRythm", WIDTH - PADDING, footerTop + 176f, wordmarkPaint)
    return bitmap
  }

  /** Largest type size (72 → 40px) at which the selected lines fit the lyric block. */
  private fun fitLyrics(text: String, color: Int, width: Int, maxHeight: Float): StaticLayout {
    var size = 72f
    while (true) {
      val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        this.color = color
        textSize = size
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      }
      val layout = StaticLayout.Builder.obtain(text, 0, text.length, paint, width)
        .setAlignment(Layout.Alignment.ALIGN_NORMAL)
        .setLineSpacing(0f, 1.15f)
        .setIncludePad(false)
        .build()
      if (layout.height <= maxHeight || size <= 40f) {
        if (layout.height <= maxHeight) return layout
        // At minimum size, keep the whole lines that fit and end with a visible ellipsis.
        val visibleLines = (0 until layout.lineCount).takeWhile { layout.getLineBottom(it) <= maxHeight }.count()
        if (visibleLines == 0) throw LoggeRythmShareCardException("share-card-lyrics-overflow")
        return StaticLayout.Builder.obtain(text, 0, text.length, paint, width)
          .setAlignment(Layout.Alignment.ALIGN_NORMAL)
          .setLineSpacing(0f, 1.15f)
          .setIncludePad(false)
          .setMaxLines(visibleLines)
          .setEllipsize(TextUtils.TruncateAt.END)
          .build()
      }
      size -= 4f
    }
  }

  /** LoggeRythm step-sequencer mark (web/public/Logo.svg), 256-unit grid scaled to [size]. */
  private fun drawMark(canvas: Canvas, left: Float, top: Float, size: Float, color: Int) {
    val scale = size / 256f
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color }
    val steps = listOf(38 to 38, 38 to 86, 38 to 134, 38 to 182, 86 to 182, 134 to 182, 182 to 182, 134 to 86)
    for ((x, y) in steps) {
      val rect = RectF(
        left + x * scale,
        top + y * scale,
        left + (x + 36) * scale,
        top + (y + 36) * scale,
      )
      canvas.drawRoundRect(rect, 10 * scale, 10 * scale, paint)
    }
    val dots = listOf(104 to 56, 152 to 56, 200 to 56, 104 to 104, 200 to 104, 104 to 152, 152 to 152, 200 to 152)
    for ((cx, cy) in dots) {
      canvas.drawCircle(left + cx * scale, top + cy * scale, 6 * scale, paint)
    }
  }

  private fun luminance(color: Int): Double {
    fun channel(value: Int): Double {
      val c = value / 255.0
      return if (c <= 0.03928) c / 12.92 else Math.pow((c + 0.055) / 1.055, 2.4)
    }
    return 0.2126 * channel(Color.red(color)) +
      0.7152 * channel(Color.green(color)) +
      0.0722 * channel(Color.blue(color))
  }

  private fun darken(color: Int, amount: Float): Int {
    val keep = 1f - amount
    return Color.rgb(
      (Color.red(color) * keep).toInt(),
      (Color.green(color) * keep).toInt(),
      (Color.blue(color) * keep).toInt(),
    )
  }

  private fun withAlpha(color: Int, alpha: Float): Int =
    Color.argb((alpha * 255).toInt(), Color.red(color), Color.green(color), Color.blue(color))
}
