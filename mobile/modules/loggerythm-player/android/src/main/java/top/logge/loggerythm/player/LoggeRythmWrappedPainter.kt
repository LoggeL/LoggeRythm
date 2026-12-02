package top.logge.loggerythm.player

import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.BlurMaskFilter
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.DashPathEffect
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PathMeasure
import android.graphics.RadialGradient
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import java.security.MessageDigest
import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt
import org.json.JSONObject
import top.logge.loggerythm.player.LoggeRythmWrappedFormat as F
import top.logge.loggerythm.player.LoggeRythmWrappedGeometry as G

internal class LoggeRythmWrappedException(val code: String, message: String) : IllegalStateException(message)

internal enum class WrappedLayer { ALL, ART, TEXT }

/** Render options shared with the web Druckstudio (§6.3) plus the story-only fields. */
internal data class WrappedRenderOptions(
  val wall: String,
  val werkschild: Boolean,
  val zahlen: Boolean,
  val name: Boolean,
  val abstrakt: Boolean,
  val locale: String,
  val mode: String,
  val format: String,
  val step: Int?,
  val guessResult: String?,
  val guessedTrack: Int?,
  val minTextPx: Double,
) {
  /** Stable key for frame-file reuse: different options never share files. */
  fun cacheKey(): String = sha256Hex(
    listOf(wall, werkschild, zahlen, name, abstrakt, locale, mode, format, step, guessResult, guessedTrack, minTextPx).joinToString("|"),
  ).substring(0, 10)

  companion object {
    private val KEYS = setOf(
      "wall", "werkschild", "zahlen", "name", "abstrakt", "locale", "mode", "format", "step", "guessResult",
      "guessedTrack", "minTextPx",
    )

    fun parse(json: String): WrappedRenderOptions {
      fun bad(problem: String): Nothing = throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.options: $problem")
      val o = try {
        JSONObject(json)
      } catch (error: org.json.JSONException) {
        bad("not a JSON object (${error.message})")
      }
      o.keys().forEach { key -> if (key !in KEYS) bad("unknown option $key") }
      fun str(key: String, allowed: Set<String>): String {
        val v = o.opt(key) as? String ?: bad("$key must be a string")
        if (v !in allowed) bad("$key must be one of ${allowed.joinToString()} (got $v)")
        return v
      }
      fun bool(key: String): Boolean = o.opt(key) as? Boolean ?: bad("$key must be a boolean")
      fun optInt(key: String, min: Int, max: Int): Int? {
        if (!o.has(key)) return null
        val raw = o.get(key)
        val v = (raw as? Number)?.toDouble() ?: bad("$key must be an integer")
        if (v % 1.0 != 0.0 || v < min || v > max) bad("$key must be an integer in $min..$max (got $raw)")
        return v.toInt()
      }
      val minText = if (o.has("minTextPx")) {
        val v = (o.get("minTextPx") as? Number)?.toDouble() ?: bad("minTextPx must be a number")
        if (!v.isFinite() || v < 0 || v > 200) bad("minTextPx out of range ($v)")
        v
      } else {
        0.0
      }
      val guess = if (o.has("guessResult")) str("guessResult", setOf("correct", "wrong", "none")) else null
      return WrappedRenderOptions(
        wall = str("wall", setOf("nacht", "tag", "pigment")),
        werkschild = bool("werkschild"),
        zahlen = bool("zahlen"),
        name = bool("name"),
        abstrakt = bool("abstrakt"),
        locale = str("locale", setOf("de", "en")),
        mode = str("mode", setOf("story_live", "poster")),
        format = str("format", setOf("story", "quadrat", "hochformat")),
        step = optInt("step", 0, 4),
        guessResult = guess,
        guessedTrack = optInt("guessedTrack", 0, Int.MAX_VALUE),
        minTextPx = minText,
      )
    }
  }
}

internal fun sha256Hex(text: String): String =
  MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

/** System faces standing in for Bricolage / Geist / Geist Mono (see module README). */
internal object WrappedTypefaces {
  val display: Typeface by lazy { Typeface.create("sans-serif-condensed-light", Typeface.NORMAL) }
  val title: Typeface by lazy { Typeface.create("sans-serif-condensed", Typeface.BOLD) }
  val lead: Typeface by lazy { Typeface.create("sans-serif", Typeface.NORMAL) }
  val mono: Typeface by lazy { Typeface.create("monospace", Typeface.NORMAL) }
  val monoBold: Typeface by lazy { Typeface.create("monospace", Typeface.BOLD) }
}

private enum class TKind { EYEBROW, DISPLAY, TITLE, LEAD, LINE, MONO }

/** One piece of the text block T with its reveal window. */
private class TItem(
  val kind: TKind,
  val text: String,
  val a: Double,
  val b: Double,
  val stagger: Boolean = false,
  val odometer: Pair<Long, (Long) -> String>? = null,
)

private class ExhibitText(
  val items: List<TItem>,
  val material: String,
  val masse: String,
  val footnotes: List<String>,
  val werkschildFrom: Double,
  val alt: String,
)

/**
 * Paints one Hörjahr frame (spec §4–§5) onto a software [Canvas]. The art, the type and the
 * chrome (passe-partout, header, Werkschild, pigment chips) are all drawn here so story frames and
 * posters are identical. Images that cannot be loaded are drawn as a visible grisaille square
 * with „COVER FEHLT“/„PORTRÄT FEHLT“ and named in the Werkschild footnote.
 */
internal class LoggeRythmWrappedPainter(
  private val m: WrappedExhibitionModel,
  private val s: WrappedStrings,
  private val images: LoggeRythmWrappedImages,
  private val o: WrappedRenderOptions,
  width: Int,
  height: Int,
) {
  private val W = width.toDouble()
  private val H = height.toDouble()
  private val baseGrid = G.frameGrid(o.format, W, H)
  private val u = baseGrid.u
  private val box = baseGrid.box
  private val wall = m.palette.walls.of(o.wall)
  private val ink = col(wall.ink)
  private val muted = col(wall.muted)
  private val bg = col(wall.bg)
  private val de = o.locale == "de"

  /** Image URLs this paint tried to draw (for `imageFailures`). */
  val attemptedImages = LinkedHashSet<String>()

  /** Names of items whose image failed during this paint (footnote). */
  private val failedImageNames = LinkedHashSet<String>()

  var alt: String = ""
    private set

  private val werkschildHeight = 196 * u
  private val werkschildTop = box.bottom - werkschildHeight

  // ------------------------------------------------------------------ public entry

  /**
   * Paints [id] at progress [p]. A [WrappedLayer.TEXT] paint reuses the image failures of the
   * preceding [WrappedLayer.ART] paint on this painter (the footnote must name them), so callers
   * paint ART before TEXT.
   */
  fun paint(canvas: Canvas, id: String, p: Double, layer: WrappedLayer) {
    if (layer != WrappedLayer.TEXT) failedImageNames.clear()
    val pp = G.clamp01(p)
    if (id.startsWith("saal_")) {
      paintSaal(canvas, id, pp, layer)
      return
    }
    val state = m.state(id)
    if (!state.available) {
      throw LoggeRythmWrappedException("wrapped-exhibit-unavailable", "wrapped.$id: exhibit is unavailable (${state.reason})")
    }
    val art = artBox(id)
    if (layer != WrappedLayer.TEXT) {
      canvas.drawColor(bg)
      paintArt(canvas, id, art, pp)
    }
    val text = textFor(id, art)
    alt = text.alt
    if (layer != WrappedLayer.ART) {
      paintChrome(canvas, id)
      paintTextBlock(canvas, text, art, pp)
      if (o.werkschild && id != "finissage") paintWerkschild(canvas, state.number, id, text, pp)
      if (id == "finissage") paintFinissageTail(canvas, pp, layer)
    }
  }

  // ------------------------------------------------------------------ layout

  /** A per §4.1; shrunk on short formats so the text block keeps room for its numeral and lead. */
  private fun artBox(id: String): WRect {
    val a = baseGrid.art
    val bottomLimit = if (o.werkschild && id != "finissage") werkschildTop - 32 * u else box.bottom - 96 * u
    val needed = when (id) {
      "finissage" -> if (o.format == "story") 0.62 * (bottomLimit - a.y) else 0.0
      "bohrkern", "ohrwurm", "erster_ton" -> 200 * u
      else -> 300 * u
    }
    if (id == "finissage") {
      val h = if (o.format == "story") (bottomLimit - a.y) - needed - 40 * u else a.h * 0.62
      return WRect(a.x, a.y, a.w, h)
    }
    val available = bottomLimit - (a.bottom + 40 * u)
    if (available >= needed) return a
    val h = max(a.h * 0.55, a.h - (needed - available))
    return WRect(a.x, a.y, a.w, h)
  }

  private fun sz(base: Double): Float = max(base * u, o.minTextPx).toFloat()

  // ------------------------------------------------------------------ colours

  private fun col(hex: String, alpha: Double = 1.0): Int {
    val c = G.rgb(hex)
    return Color.argb((alpha * 255).roundToInt().coerceIn(0, 255), c[0], c[1], c[2])
  }

  private fun withAlpha(color: Int, alpha: Double): Int =
    Color.argb((Color.alpha(color) * G.clamp01(alpha)).roundToInt(), Color.red(color), Color.green(color), Color.blue(color))

  private fun pigmentHex(idx: Int?): String = when (idx) {
    null, 5 -> wall.grisaille
    in 0..4 -> m.palette.pigments[idx].onWall.of(o.wall)
    else -> throw IllegalArgumentException("wrapped.pigment: index $idx out of range")
  }

  /** Art colour of a pigment index; Grisaille (5/null) is the wall's grisaille at 35 %. */
  private fun pigment(idx: Int?, alpha: Double = 1.0): Int =
    if (idx == null || idx == 5) col(wall.grisaille, 0.35 * alpha) else col(pigmentHex(idx), alpha)

  private fun pigmentText(idx: Int): Int = if (idx in 0..4) col(m.palette.pigments[idx].text.of(o.wall)) else ink

  private fun inkOn(hex: String): Int = col(G.inkOn(hex))

  private fun pigmentName(idx: Int): String = m.palette.pigments[idx].let { if (de) it.nameDe else it.nameEn }
  private fun plainName(idx: Int): String = m.palette.pigments[idx].let { if (de) it.plainDe else it.plainEn }

  private fun goldShader(r: RectF): Shader = LinearGradient(
    r.left, r.top, r.right, r.bottom,
    m.palette.gold.map { col(it) }.toIntArray(), floatArrayOf(0f, 0.5f, 1f), Shader.TileMode.CLAMP,
  )

  // ------------------------------------------------------------------ paints

  private fun fill(color: Int) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    this.color = color
    style = Paint.Style.FILL
  }

  private fun stroke(color: Int, width: Double, cap: Paint.Cap = Paint.Cap.BUTT) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    this.color = color
    style = Paint.Style.STROKE
    strokeWidth = width.toFloat()
    strokeCap = cap
  }

  private fun tp(face: Typeface, size: Float, color: Int, spacing: Float = 0f, tnum: Boolean = false) =
    TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
      typeface = face
      textSize = size
      this.color = color
      letterSpacing = spacing
      if (tnum) fontFeatureSettings = "tnum"
    }

  private fun mono(size: Double, color: Int) = tp(WrappedTypefaces.mono, sz(size), color, 0.12f, tnum = true)

  private fun fitSingle(text: String, face: Typeface, maxSize: Double, minSize: Double, width: Double, spacing: Float): Float {
    var size = sz(maxSize)
    val minPx = sz(minSize)
    val paint = tp(face, size, Color.BLACK, spacing, tnum = true)
    while (size > minPx && paint.measureText(text) > width) {
      size -= max(1f, size * 0.03f)
      paint.textSize = size
    }
    return max(size, minPx)
  }

  private fun ellipsize(text: String, paint: TextPaint, width: Double): String =
    TextUtils.ellipsize(text, paint, width.toFloat(), TextUtils.TruncateAt.END).toString()

  private fun layout(text: String, paint: TextPaint, width: Double, spacingMult: Float = 1.25f, maxLines: Int = Int.MAX_VALUE): StaticLayout =
    StaticLayout.Builder.obtain(text, 0, text.length, paint, max(1, width.toInt()))
      .setAlignment(Layout.Alignment.ALIGN_NORMAL)
      .setLineSpacing(0f, spacingMult)
      .setIncludePad(false)
      .setMaxLines(maxLines)
      .setEllipsize(if (maxLines == Int.MAX_VALUE) null else TextUtils.TruncateAt.END)
      .build()

  /** Letters fade in one after another (Android letter stagger: alpha by letter index). */
  private fun drawStaggered(canvas: Canvas, text: String, x: Float, baseline: Float, paint: TextPaint, e: Double) {
    val n = text.length
    val baseAlpha = Color.alpha(paint.color)
    var cursor = x
    for (i in 0 until n) {
      val a = G.clamp01(e * (n + 4) - i) .let { G.clamp01((e * (n + 4) - i) / 4.0) }
      val ch = text.substring(i, i + 1)
      paint.alpha = (baseAlpha * a).roundToInt()
      canvas.drawText(ch, cursor, baseline, paint)
      cursor += paint.measureText(text, i, i + 1)
    }
    paint.alpha = baseAlpha
  }

  private fun typeOn(text: String, e: Double): String = text.substring(0, (text.length * G.clamp01(e)).roundToInt())

  // ------------------------------------------------------------------ images

  private enum class ImgKind { COVER, PORTRAIT }

  /** Draws [url] center-cropped into [dst], or the visible missing/abstract state. */
  private fun drawImage(
    canvas: Canvas,
    url: String?,
    dst: RectF,
    kind: ImgKind,
    label: String,
    pigmentIdx: Int,
    alpha: Double = 1.0,
    filter: ColorMatrixColorFilter? = null,
  ) {
    if (o.abstrakt) {
      canvas.drawRect(dst, fill(pigment(pigmentIdx, alpha)))
      drawCentredMono(canvas, s.t("image.abstract"), dst, inkOn(pigmentHex(pigmentIdx)), alpha)
      return
    }
    val bitmap = url?.let {
      attemptedImages += it
      images.get(it)
    }
    if (bitmap == null) {
      failedImageNames += label
      canvas.drawRect(dst, fill(col(wall.grisaille, 0.35 * alpha)))
      canvas.drawRect(dst, stroke(withAlpha(muted, 0.5 * alpha), 1.0 * u))
      val missing = s.t(if (kind == ImgKind.COVER) "image.coverMissing" else "image.portraitMissing")
      drawCentredMono(canvas, missing, dst, withAlpha(ink, 0.8), alpha)
      return
    }
    val side = min(bitmap.width, bitmap.height)
    val src = Rect((bitmap.width - side) / 2, (bitmap.height - side) / 2, (bitmap.width + side) / 2, (bitmap.height + side) / 2)
    val dstAspect = dst.width() / dst.height()
    val srcRect = if (dstAspect >= 1f) {
      val h = (side / dstAspect).roundToInt()
      Rect(src.left, src.top + (side - h) / 2, src.right, src.top + (side - h) / 2 + h)
    } else {
      val w = (side * dstAspect).roundToInt()
      Rect(src.left + (side - w) / 2, src.top, src.left + (side - w) / 2 + w, src.bottom)
    }
    val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).apply {
      this.alpha = (255 * G.clamp01(alpha)).roundToInt()
      colorFilter = filter
    }
    canvas.drawBitmap(bitmap, srcRect, dst, paint)
  }

  private fun drawCentredMono(canvas: Canvas, text: String, r: RectF, color: Int, alpha: Double) {
    val paint = mono(min(24.0, r.width() / u / (text.length * 0.75 + 1)).coerceAtLeast(12.0), withAlpha(color, alpha))
    paint.textAlign = Paint.Align.CENTER
    canvas.drawText(text, r.centerX(), r.centerY() + paint.textSize * 0.35f, paint)
  }

  private fun trackCover(index: Int): String? = m.track(index).cover

  // ------------------------------------------------------------------ chrome (§4.1)

  private fun paintChrome(canvas: Canvas, id: String) {
    val mm = baseGrid.margin
    val frame = RectF(mm.toFloat(), mm.toFloat(), (W - mm).toFloat(), (H - mm).toFloat())
    if (id == "ohrwurm") {
      canvas.drawRect(frame, stroke(Color.WHITE, 4.0 * u).apply { shader = goldShader(frame) })
    } else {
      canvas.drawRect(frame, stroke(withAlpha(muted, 0.4), 2.0 * u))
    }
    val header = mono(32.0, muted)
    val left = if (m.vorpremiere) {
      s.t("header.vorpremiere", "year" to m.year, "date" to date(m.cutoffLocal.substring(0, 10)).uppercase())
    } else {
      s.t("header.title", "year" to m.year)
    }
    canvas.drawText(left, box.x.toFloat(), (box.y + 32 * u).toFloat(), header)
    if (o.name) {
      header.textAlign = Paint.Align.RIGHT
      val name = ellipsize(m.displayName.uppercase(), header, box.w * 0.4)
      canvas.drawText(name, box.right.toFloat(), (box.y + 32 * u).toFloat(), header)
    }
    // Pigment chips + wordmark, bottom right.
    val chip = 22 * u
    val gap = 6 * u
    val brand = mono(28.0, muted).apply { textAlign = Paint.Align.RIGHT }
    val chipsTop = box.bottom - 28 * u - 14 * u - chip
    for (i in 0 until 5) {
      val x = box.right - (5 - i) * chip - (4 - i) * gap
      canvas.drawRect(RectF(x.toFloat(), chipsTop.toFloat(), (x + chip).toFloat(), (chipsTop + chip).toFloat()), fill(pigment(i)))
    }
    canvas.drawText(s.t("brand"), box.right.toFloat(), box.bottom.toFloat(), brand)
  }

  private fun paintWerkschild(canvas: Canvas, number: Int, id: String, text: ExhibitText, p: Double) {
    val e = G.settle(G.layer(p, text.werkschildFrom, 1.0))
    if (e <= 0.0) return
    val width = box.w * 0.62
    val top = werkschildTop
    canvas.drawLine(box.x.toFloat(), top.toFloat(), (box.x + width).toFloat(), top.toFloat(), stroke(withAlpha(muted, e), 2.0 * u))
    val paint = mono(28.0, withAlpha(ink, 0.9 * e))
    val material = if (o.zahlen) text.material else s.t("werkschild.materialHidden", "year" to m.year)
    val lines = listOf(
      s.t("werkschild.exponat", "nn" to number.toString().padStart(2, '0')),
      s.t("title.$id").uppercase(),
      s.t("werkschild.material", "material" to material),
      s.t("werkschild.masse", "dimensions" to text.masse),
      s.t("werkschild.unikat", "unikat" to m.unikat, "year" to m.year),
    )
    lines.forEachIndexed { i, line ->
      canvas.drawText(ellipsize(line, paint, width), box.x.toFloat(), (top + 42 * u + i * 38 * u).toFloat(), paint)
    }
    val notes = buildList {
      addAll(text.footnotes)
      if (failedImageNames.isNotEmpty()) {
        add(s.tn("werkschild.imagesFailed", failedImageNames.size, "n" to failedImageNames.size, "names" to failedImageNames.joinToString(", ").uppercase()))
      }
    }.take(2)
    val notePaint = mono(24.0, withAlpha(muted, e))
    notes.reversed().forEachIndexed { i, note ->
      canvas.drawText(ellipsize(note, notePaint, width), box.x.toFloat(), (top - 14 * u - i * 32 * u).toFloat(), notePaint)
    }
  }

  // ------------------------------------------------------------------ text block T

  private fun paintTextBlock(canvas: Canvas, text: ExhibitText, art: WRect, p: Double) {
    if (text.items.isEmpty()) return
    val top = art.bottom + 40 * u
    val bottom = if (o.werkschild && text.werkschildFrom <= 1.0 && !isFinissageArt(art)) werkschildTop - 32 * u else box.bottom - 96 * u
    val width = box.w
    var scale = 1.0
    var placed = measureItems(text.items, width, scale)
    while (placed.sumOf { it.second } > bottom - top && scale > 0.62) {
      scale -= 0.04
      placed = measureItems(text.items, width, scale)
    }
    // Still too tall: drop trailing secondary lines (never the lead or the numeral).
    val kept = placed.toMutableList()
    while (kept.sumOf { it.second } > bottom - top) {
      val idx = kept.indexOfLast { it.first.kind == TKind.LINE || it.first.kind == TKind.MONO }
      if (idx < 0) break
      kept.removeAt(idx)
    }
    var y = top
    for ((item, h, paint) in kept) {
      val e = G.settle(G.layer(p, item.a, item.b))
      if (e > 0.0) drawItem(canvas, item, paint, box.x, y, width, e)
      y += h
    }
  }

  private fun isFinissageArt(art: WRect) = false

  private data class Placed(val first: TItem, val second: Double, val third: TextPaint)

  private fun paintFor(item: TItem, width: Double, scale: Double): TextPaint = when (item.kind) {
    TKind.EYEBROW -> mono(32.0 * max(scale, 0.8), muted)
    TKind.DISPLAY -> tp(WrappedTypefaces.display, fitSingle(item.text, WrappedTypefaces.display, 240.0 * scale, if (o.format == "story") 150.0 * scale else 110.0, width, -0.04f), ink, -0.04f, tnum = true)
    TKind.TITLE -> tp(WrappedTypefaces.title, fitSingle(item.text, WrappedTypefaces.title, 104.0 * scale, 64.0 * min(1.0, scale + 0.1), width, -0.02f), ink, -0.02f)
    TKind.LEAD -> {
      var size = 44.0 * max(scale, 0.82)
      val paint = tp(WrappedTypefaces.lead, sz(size), ink)
      while (size > 36.0 && layout(item.text, paint, width).lineCount > 2) {
        size -= 2.0
        paint.textSize = sz(size)
      }
      paint
    }
    TKind.LINE -> tp(WrappedTypefaces.lead, sz(32.0 * max(scale, 0.8)), withAlpha(ink, 0.82))
    TKind.MONO -> mono(24.0 * max(scale, 0.85), muted)
  }

  private fun measureItems(items: List<TItem>, width: Double, scale: Double): List<Placed> = items.map { item ->
    val paint = paintFor(item, width, scale)
    val h = when (item.kind) {
      TKind.DISPLAY -> paint.textSize * 0.98 + 8 * u
      TKind.TITLE -> paint.textSize * 1.12 + 10 * u
      TKind.EYEBROW -> paint.textSize * 1.6
      TKind.MONO -> layout(item.text, paint, width, 1.3f).height + 8 * u
      else -> layout(item.text, paint, width).height + 14 * u * scale
    }
    Placed(item, h.toDouble(), paint)
  }

  private fun drawItem(canvas: Canvas, item: TItem, paint: TextPaint, x: Double, y: Double, width: Double, e: Double) {
    val rise = (1 - e) * 16 * u
    val baseAlpha = Color.alpha(paint.color)
    when (item.kind) {
      TKind.DISPLAY -> {
        val text = item.odometer?.let { (target, format) -> format((target * e).roundToLong()) } ?: item.text
        paint.alpha = (baseAlpha * min(1.0, e * 1.6)).roundToInt()
        canvas.drawText(text, x.toFloat(), (y + paint.textSize * 0.82 + rise).toFloat(), paint)
      }
      TKind.TITLE, TKind.EYEBROW -> {
        val baseline = (y + paint.textSize * (if (item.kind == TKind.TITLE) 0.92 else 1.0) + rise).toFloat()
        val line = ellipsize(item.text, paint, width)
        if (item.stagger) {
          drawStaggered(canvas, line, x.toFloat(), baseline, paint, e)
        } else {
          paint.alpha = (baseAlpha * e).roundToInt()
          canvas.drawText(line, x.toFloat(), baseline, paint)
        }
      }
      else -> {
        paint.alpha = (baseAlpha * e).roundToInt()
        canvas.save()
        canvas.translate(x.toFloat(), (y + rise).toFloat())
        layout(item.text, paint, width, if (item.kind == TKind.MONO) 1.3f else 1.25f).draw(canvas)
        canvas.restore()
      }
    }
  }

  private fun Double.roundToLong(): Long = Math.round(this)

  // ------------------------------------------------------------------ copy helpers

  private fun n(v: Int) = F.int(v, o.locale)
  private fun n(v: Long) = F.int(v, o.locale)
  private fun date(iso: String) = F.date(iso, m.year, s)
  private fun dur(sec: Int) = F.duration(sec, s)
  private fun month(m1: Int) = s.months[m1 - 1]
  private fun title(track: Int) = m.track(track).title
  private fun artistOf(track: Int) = m.track(track).artist
  private fun yearPhrase() = if (m.vorpremiere) s.t("yearPhrase.vorpremiere") else s.t("yearPhrase.jahresausgabe", "year" to m.year)
  private fun edition(): String = if (m.vorpremiere) {
    s.t("edition.vorpremiere", "date" to date(m.cutoffLocal.substring(0, 10)).uppercase())
  } else {
    s.t("edition.jahresausgabe")
  }
  private fun altFor(id: String, vararg parts: String?): String = s.t(
    "chrome.alt",
    "nn" to m.state(id).number.toString().padStart(2, '0'),
    "title" to s.t("title.$id"),
    "text" to parts.filterNotNull().joinToString(" "),
  )

  private fun dayIndexOf(iso: String): Int {
    // A moment from an earlier year (first ever play) pins to the start of the line.
    return G.dayIndexIn(iso, m.year) ?: 0
  }

  private fun textFor(id: String, art: WRect): ExhibitText = when (id) {
    "vernissage" -> vernissageText()
    "erster_ton" -> ersterTonText()
    "pigment" -> pigmentText()
    "bohrkern" -> bohrkernText()
    "jahresuhr" -> jahresuhrText()
    "webteppich" -> webteppichText()
    "fries" -> friesText()
    "fluss" -> flussText()
    "sternbild" -> sternbildText()
    "plattenregal" -> regalText()
    "salon" -> salonText()
    "relief" -> reliefText()
    "die_fuenf" -> fuenfText()
    "ohrwurm" -> ohrwurmText()
    "selbstportraet" -> selbstText()
    "finissage" -> finissageText(art)
    else -> throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.exhibit: unknown exhibit $id")
  }

  // ================================================================== 01 Vernissage

  private fun vernissageStride(): Int = max(1, ceil(m.vernissage.pointCount / 1500.0).toInt())

  private fun vernissageText(): ExhibitText {
    val v = m.vernissage
    val stride = vernissageStride()
    val drawn = if (v.pointCount == 0) 0 else (v.pointCount + stride - 1) / stride
    val ppp = if (drawn > 0) m.totals.playCount.toDouble() / drawn else 0.0
    val title = if (o.name) m.displayName else s.t("vernissage.titleNoName", "year" to m.year)
    val lead = when {
      !o.zahlen -> s.t("vernissage.leadNoCount")
      v.sampled || stride > 1 -> s.t("vernissage.leadSampled", "plays" to n(m.totals.playCount), "yearPhrase" to yearPhrase(), "ppp" to F.oneDecimal(ppp, o.locale))
      else -> s.t("vernissage.lead", "year_phrase" to yearPhrase())
    }
    val subtitle = s.t("vernissage.subtitle", "count" to m.availableCount)
    return ExhibitText(
      items = listOf(
        TItem(TKind.EYEBROW, s.t("vernissage.eyebrow", "year" to m.year, "edition" to edition()), 0.70, 0.90),
        TItem(TKind.TITLE, title, 0.60, 0.85, stagger = true),
        TItem(TKind.LINE, subtitle, 0.66, 0.88),
        TItem(TKind.LEAD, lead, 0.70, 0.90),
      ),
      material = s.t(
        "vernissage.material",
        "plays" to s.tn("count.playsCaps", m.totals.playCount, "n" to n(m.totals.playCount)),
        "days" to s.tn("count.daysCaps", m.totals.activeDays, "n" to n(m.totals.activeDays)),
      ),
      masse = s.t("vernissage.masse", "days" to m.totals.daysInYear),
      footnotes = if (v.grisaillePct > 0) listOf(s.t("vernissage.footnote", "grisaille_pct" to v.grisaillePct)) else emptyList(),
      werkschildFrom = 0.85,
      alt = altFor("vernissage", "$title.", subtitle + ".", lead),
    )
  }

  /** The Signatur spiral; [reveal] = share of points visible, [alpha] scales their opacity. */
  private fun paintSignatur(canvas: Canvas, art: WRect, reveal: Double, alpha: Double, labels: Boolean) {
    val v = m.vernissage
    val stride = vernissageStride()
    val radius = 0.46 * min(art.w, art.h)
    val cx = art.cx
    val cy = art.cy
    if (labels) {
      val hourPaint = mono(22.0, withAlpha(muted, 0.6 * alpha)).apply { textAlign = Paint.Align.CENTER }
      listOf(0 to "00", 6 to "06", 12 to "12", 18 to "18").forEach { (h, label) ->
        val a = -PI / 2 + 2 * PI * h / 24
        val r = radius + 30 * u
        canvas.drawText(label, (cx + r * cos(a)).toFloat(), (cy + r * sin(a) + 8 * u).toFloat(), hourPaint)
      }
      canvas.drawCircle(cx.toFloat(), cy.toFloat(), radius.toFloat(), stroke(withAlpha(muted, 0.12 * alpha), 1.0 * u))
    }
    val indices = (0 until v.pointCount step stride).toList()
    val visible = floor(indices.size * G.clamp01(reveal)).toInt()
    val paint = fill(Color.WHITE)
    for (k in 0 until visible) {
      val j = indices[k]
      val day = v.points[j * 4]
      val minute = v.points[j * 4 + 1]
      val pig = v.points[j * 4 + 2]
      val weight = v.points[j * 4 + 3]
      val pt = G.spiralPoint(day, minute, m.totals.daysInYear, j, cx, cy, radius)
      paint.color = pigment(pig, 0.85 * alpha)
      canvas.drawCircle(pt.x.toFloat(), pt.y.toFloat(), ((1.2 + 0.9 * weight) * u).toFloat(), paint)
    }
    // The newest point glows while the spiral is being drawn.
    if (visible in 1 until indices.size) {
      val j = indices[visible - 1]
      val pt = G.spiralPoint(v.points[j * 4], v.points[j * 4 + 1], m.totals.daysInYear, j, cx, cy, radius)
      val glow = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        shader = RadialGradient(pt.x.toFloat(), pt.y.toFloat(), (18 * u).toFloat(), withAlpha(ink, 0.7 * alpha), Color.TRANSPARENT, Shader.TileMode.CLAMP)
      }
      canvas.drawCircle(pt.x.toFloat(), pt.y.toFloat(), (18 * u).toFloat(), glow)
    }
  }

  // ================================================================== 02 Der erste Ton

  private fun ersterTonText(): ExhibitText {
    val e = m.ersterTon
    val first = e.first
    val t = m.track(first.track)
    val time = F.time(first.atLocal)
    val lead = if (o.abstrakt) s.t("ersterTon.leadAbstract", "time" to time) else s.t("ersterTon.lead", "title" to t.title, "artist" to t.artist)
    val lines = buildList {
      val repeat = e.firstTrackPlaysInYear - 1
      if (o.zahlen) add(if (repeat > 0) s.tn("ersterTon.repeat", repeat, "n" to n(repeat)) else s.t("ersterTon.never"))
      e.firstLike?.let { like -> if (!o.abstrakt) add(s.t("ersterTon.like", "title" to like.title, "date" to date(like.date))) }
      if (e.firstIsLast) add(s.t("ersterTon.alsoLast"))
    }
    val eyebrow = s.t("ersterTon.eyebrow", "date" to date(first.date).uppercase(), "time" to time)
    return ExhibitText(
      items = listOf(TItem(TKind.EYEBROW, eyebrow, 0.35, 0.7), TItem(TKind.LEAD, lead, 0.4, 0.8)) +
        lines.map { TItem(TKind.LINE, it, 0.7, 1.0) },
      material = s.t("ersterTon.material", "time" to time),
      masse = s.t("ersterTon.masse"),
      footnotes = emptyList(),
      werkschildFrom = 0.85,
      alt = altFor("erster_ton", eyebrow + ".", lead, *lines.toTypedArray()),
    )
  }

  private fun paintErsterTon(canvas: Canvas, art: WRect, p: Double) {
    val first = m.ersterTon.first
    val side = 0.86 * min(art.w, art.h)
    val r = RectF((art.cx - side / 2).toFloat(), (art.cy - side / 2).toFloat(), (art.cx + side / 2).toFloat(), (art.cy + side / 2).toFloat())
    val e = G.layer(p, 0.0, 0.6)
    val stamp = s.t("ersterTon.stamp", "day" to (first.dayIndex + 1).toString().padStart(3, '0'), "time" to F.time(first.atLocal, withSeconds = true))
    canvas.drawText(stamp, r.left, r.top - (18 * u).toFloat(), mono(28.0, withAlpha(muted, min(1.0, e * 3))))
    drawImage(canvas, trackCover(first.track), r, ImgKind.COVER, title(first.track), m.track(first.track).pigment)
    // Develops from white: overlay alpha (1 − e)^1.6.
    canvas.drawRect(r, fill(Color.argb(((1 - e).let { Math.pow(it, 1.6) } * 255).roundToInt(), 255, 255, 255)))
    canvas.drawRect(r, stroke(pigment(0), 3.0 * u))
  }

  // ================================================================== 03 Pigment

  private fun pigmentText(): ExhibitText {
    val p1 = m.palette.pigments[0]
    val name = pigmentName(0)
    val failed = m.diagnostics.coversFailed
    val footnotes = if (failed.isEmpty()) emptyList() else listOf(
      s.t(
        "pigment.failures",
        "failed" to failed.size,
        "attempted" to m.diagnostics.coversConsidered,
        "titles" to failed.take(2).joinToString(", ") { f -> (f.track?.let { title(it) } ?: f.url).uppercase() },
      ),
    )
    val display = s.t("pigment.display", "pct" to p1.sharePct)
    val lead = s.t("pigment.lead", "share_pct" to p1.sharePct, "plain" to plainName(0))
    return ExhibitText(
      items = listOf(TItem(TKind.DISPLAY, display, 0.75, 0.95), TItem(TKind.LEAD, lead, 0.8, 1.0)),
      material = if (o.zahlen) s.t("pigment.material", "covers" to n(m.palette.coversSampled), "pixels" to n(m.palette.coversSampled * 144)) else s.t("pigment.materialNoCount"),
      masse = s.t("pigment.masse"),
      footnotes = footnotes,
      werkschildFrom = 0.85,
      alt = altFor("pigment", display, lead),
    )
  }

  private fun paintPigment(canvas: Canvas, art: WRect, p: Double) {
    val tiles = m.pigment ?: throw IllegalStateException("wrapped.pigment: payload missing")
    val rects = G.squarify(tiles.map { it.sec.toDouble() }, art)
    val mosaic = G.layer(p, 0.0, 0.25)
    val melt = G.layer(p, 0.25, 0.6)
    val rise = G.settle(G.layer(p, 0.6, 0.85))
    val labels = G.layer(p, 0.8, 1.0)
    val n = tiles.size
    val block = 8 * u
    val blockPaint = fill(Color.WHITE)
    tiles.forEachIndexed { i, tile ->
      val r = rects[i].inset(1 * u)
      if (r.w <= 0 || r.h <= 0) return@forEachIndexed
      val start = i.toDouble() / n * 0.75
      val a = G.clamp01((mosaic - start) / 0.25)
      if (a <= 0) return@forEachIndexed
      val dst = RectF(r.x.toFloat(), r.y.toFloat(), r.right.toFloat(), r.bottom.toFloat())
      drawImage(canvas, trackCover(tile.track), dst, ImgKind.COVER, title(tile.track), tile.pigment, a)
      if (melt > 0) {
        blockPaint.color = pigment(tile.pigment)
        val cols = ceil(r.w / block).toInt()
        val rows = ceil(r.h / block).toInt()
        for (by in 0 until rows) for (bx in 0 until cols) {
          val threshold = G.hash((i * 131 + by * cols + bx) * 12.9898 + m.seed)
          if (threshold < melt) {
            canvas.drawRect(
              (r.x + bx * block).toFloat(), (r.y + by * block).toFloat(),
              min(r.right, r.x + (bx + 1) * block).toFloat(), min(r.bottom, r.y + (by + 1) * block).toFloat(), blockPaint,
            )
          }
        }
      }
    }
    if (rise <= 0) return
    var x = art.x
    m.palette.pigments.forEachIndexed { idx, pig ->
      val w = art.w * pig.share
      val h = art.h * rise
      val field = RectF(x.toFloat(), (art.bottom - h).toFloat(), (x + w).toFloat(), art.bottom.toFloat())
      canvas.drawRect(field, fill(pigment(idx)))
      if (w >= 90 * u && pig.topCoverTrack != null) {
        val side = min(0.7 * w, 0.16 * art.h)
        val px = x + (w - side) / 2
        val py = art.bottom - h + 28 * u
        if (py + side < art.bottom) {
          val print = RectF(px.toFloat(), py.toFloat(), (px + side).toFloat(), (py + side).toFloat())
          drawImage(canvas, trackCover(pig.topCoverTrack), print, ImgKind.COVER, title(pig.topCoverTrack), idx)
          canvas.drawRect(print, stroke(inkOn(pigmentHex(idx)), 2.0 * u))
        }
      }
      if (labels > 0 && w >= 40 * u) {
        val inkColor = inkOn(pigmentHex(idx))
        val label = s.t("pigment.field", "plain" to plainName(idx).uppercase(), "share_pct" to pig.sharePct)
        val second = pig.dominantMonth?.let { s.t("pigment.fieldMonth", "month" to month(it).uppercase()) }
        val paint = mono(24.0, inkColor)
        canvas.save()
        canvas.translate((x + 34 * u).toFloat(), (art.bottom - 24 * u).toFloat())
        canvas.rotate(-90f)
        canvas.drawText(typeOn(ellipsize(label, paint, art.h * 0.8), labels), 0f, 0f, paint)
        if (second != null && w >= 76 * u) {
          canvas.drawText(typeOn(ellipsize(second, paint, art.h * 0.8), labels), 0f, (30 * u).toFloat(), paint.apply { alpha = 190 })
        }
        canvas.restore()
      }
      x += w
    }
  }

  // ================================================================== 04 Bohrkern

  private fun bohrkernText(): ExhibitText {
    val b = m.bohrkern ?: throw IllegalStateException("wrapped.bohrkern: payload missing")
    val t = m.totals
    val lead = if (o.zahlen) {
      s.t("bohrkern.lead", "year_phrase" to yearPhrase())
    } else {
      s.t("bohrkern.leadNoCount", "pct" to if (t.totalDays > 0) (t.activeDays * 100.0 / t.totalDays).roundToInt() else 0)
    }
    val lines = if (!o.zahlen) emptyList() else b.equivalents.mapNotNull { eq ->
      when (eq.kind) {
        "top_track_loops" -> if (o.abstrakt || eq.track == null) null else s.tn("bohrkern.eqTrack", eq.times, "title" to title(eq.track), "times" to n(eq.times))
        else -> if (o.abstrakt || eq.albumTitle == null) null else s.tn("bohrkern.eqAlbum", eq.times, "album" to eq.albumTitle, "times" to n(eq.times), "len" to dur(eq.unitSec))
      }
    }
    return ExhibitText(
      items = listOf(TItem(TKind.LEAD, lead, 0.75, 0.95)) + lines.map { TItem(TKind.LINE, it, 0.8, 1.0) },
      material = s.t("bohrkern.material", "hours" to F.hours(t.listeningSec, o.locale)),
      masse = s.t("bohrkern.masse", "days" to n(t.activeDays)),
      footnotes = listOf(s.t("bohrkern.footnote")),
      werkschildFrom = 0.85,
      alt = altFor("bohrkern", if (o.zahlen) s.t("bohrkern.display", "hours" to F.hours(t.listeningSec, o.locale)) else null, lead, *lines.toTypedArray()),
    )
  }

  private fun paintBohrkern(canvas: Canvas, art: WRect, p: Double) {
    val b = m.bohrkern ?: throw IllegalStateException("wrapped.bohrkern: payload missing")
    val width = 0.24 * art.w
    val cx = art.x + 0.30 * art.w
    val left = cx - width / 2
    val top = art.y + 0.06 * art.h
    val height = art.bottom - top
    val days = m.calendar.size
    val strata = G.coreStrata(IntArray(days) { m.calendar[it].plays }, IntArray(days) { m.calendar[it].sec }, m.totals.listeningSec, top, height, u)
    val e = G.settle(G.layer(p, 0.0, 0.55))
    val ry = 0.12 * width
    val clip = Path().apply {
      addRect(left.toFloat(), top.toFloat(), (left + width).toFloat(), (art.bottom - ry).toFloat(), Path.Direction.CW)
      addOval(RectF(left.toFloat(), (art.bottom - 2 * ry).toFloat(), (left + width).toFloat(), art.bottom.toFloat()), Path.Direction.CW)
    }
    canvas.save()
    canvas.clipPath(clip)
    val paint = fill(Color.WHITE)
    for (st in strata) {
      val local = G.clamp01((e - st.dayIndex.toDouble() / days) / 0.06 + 0.0)
      val shown = st.dayIndex.toDouble() / days <= e
      if (!shown) continue
      val slide = -12 * u * (1 - G.settle(local))
      paint.color = if (st.active) pigment(m.calendar[st.dayIndex].pigment) else col(wall.grisaille, 0.5)
      paint.alpha = (Color.alpha(paint.color) * G.clamp01(local + 0.2)).roundToInt()
      canvas.drawRect(left.toFloat(), (st.y + slide).toFloat(), (left + width).toFloat(), (st.y + st.h + slide + 0.6).toFloat(), paint)
    }
    // Cylinder shading.
    val shade = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      shader = LinearGradient(
        left.toFloat(), 0f, (left + width).toFloat(), 0f,
        intArrayOf(Color.argb(89, 0, 0, 0), Color.TRANSPARENT, Color.argb(31, 255, 255, 255), Color.argb(115, 0, 0, 0)),
        floatArrayOf(0f, 0.35f, 0.55f, 1f), Shader.TileMode.CLAMP,
      )
    }
    canvas.drawRect(left.toFloat(), top.toFloat(), (left + width).toFloat(), art.bottom.toFloat(), shade)
    canvas.restore()
    canvas.drawOval(RectF(left.toFloat(), (top - ry).toFloat(), (left + width).toFloat(), (top + ry).toFloat()), fill(pigment(4)))
    canvas.drawOval(RectF(left.toFloat(), (top - ry).toFloat(), (left + width).toFloat(), (top + ry).toFloat()), stroke(withAlpha(ink, 0.25), 1.0 * u))

    // Numeral + eyebrow in the right half; odometer in sync with the strata.
    val nx = art.x + 0.50 * art.w
    val numeralWidth = art.right - nx
    canvas.drawText(s.t("bohrkern.eyebrow"), nx.toFloat(), (art.y + 40 * u).toFloat(), mono(24.0, withAlpha(muted, min(1.0, e * 4))))
    val hours = m.totals.listeningSec / 3600
    val displayText = if (o.zahlen) s.t("bohrkern.display", "hours" to n((hours * e).roundToLong())) else s.t("title.bohrkern")
    val fullText = if (o.zahlen) s.t("bohrkern.display", "hours" to n(hours)) else displayText
    val face = if (o.zahlen) WrappedTypefaces.display else WrappedTypefaces.title
    val size = fitSingle(fullText, face, if (o.zahlen) 240.0 else 104.0, if (o.zahlen) 110.0 else 56.0, numeralWidth, -0.04f)
    val numeralPaint = tp(face, size, ink, -0.04f, tnum = true)
    val numeralBaseline = art.y + 60 * u + size * 0.82
    canvas.drawText(displayText, nx.toFloat(), numeralBaseline.toFloat(), numeralPaint)

    // Callouts, in date order, below the numeral.
    if (!o.zahlen) return
    val callouts = buildList {
      add(b.heaviestDay.dayIndex to s.t("bohrkern.calloutDay", "date" to date(b.heaviestDay.date).uppercase(), "dur" to dur(b.heaviestDay.sec)))
      m.streaks.longestGap?.let { g ->
        add(g.span.startIndex to s.tn("bohrkern.calloutGap", g.span.days, "start" to date(g.span.start).uppercase(), "end" to date(g.span.end).uppercase(), "days" to n(g.span.days)))
      }
      b.longestSession?.let { ses ->
        add(dayIndexOf(ses.date) to s.tn("bohrkern.calloutSession", ses.trackCount, "date" to date(ses.date).uppercase(), "dur" to dur(ses.durationSec), "n" to n(ses.trackCount)))
      }
    }.sortedBy { it.first }
    val c = G.layer(p, 0.55, 0.8)
    if (c <= 0) return
    val labelPaint = mono(22.0, withAlpha(ink, 0.9))
    callouts.forEachIndexed { i, (day, label) ->
      val st = strata.getOrNull(day) ?: return@forEachIndexed
      val local = G.clamp01((c - i * 0.2) / 0.5)
      if (local <= 0) return@forEachIndexed
      val y0 = st.y + st.h / 2
      val ly = numeralBaseline + 70 * u + i * 86 * u
      val x0 = left + width + 6 * u
      val x1 = nx - 12 * u
      val line = stroke(withAlpha(ink, 0.6), 1.2 * u)
      val grow = G.clamp01(local * 1.6)
      val path = Path().apply {
        moveTo(x0.toFloat(), y0.toFloat())
        lineTo((x0 + (x1 - x0) * grow).toFloat(), (y0 + (ly - 8 * u - y0) * grow).toFloat())
      }
      canvas.drawPath(path, line)
      canvas.drawCircle(x0.toFloat(), y0.toFloat(), (3 * u).toFloat(), fill(ink))
      if (local > 0.6) {
        labelPaint.alpha = (230 * G.clamp01((local - 0.6) / 0.4)).roundToInt()
        val lines = layout(label, labelPaint, numeralWidth, 1.25f, 2)
        canvas.save()
        canvas.translate(nx.toFloat(), (ly - 26 * u).toFloat())
        lines.draw(canvas)
        canvas.restore()
      }
    }
  }

  // ================================================================== 05 Jahresuhr

  private fun jahresuhrText(): ExhibitText {
    val j = m.jahresuhr ?: throw IllegalStateException("wrapped.jahresuhr: payload missing")
    val display = s.t("jahresuhr.display", "peak_hour" to j.peakHour)
    val lead = s.t("jahresuhr.lead", "peak_hour" to j.peakHour)
    val lines = buildList {
      j.latestNight?.let { l ->
        add(
          if (o.abstrakt) s.t("jahresuhr.latestAbstract", "time" to F.time(l.atLocal), "date" to date(l.date).uppercase())
          else s.t("jahresuhr.latest", "time" to F.time(l.atLocal), "date" to date(l.date).uppercase(), "title" to title(l.track).uppercase()),
        )
      }
      j.earliestMorning?.let { e -> add(s.t("jahresuhr.earliest", "time" to F.time(e.atLocal), "date" to date(e.date).uppercase())) }
    }
    val split = if (!o.abstrakt && j.weekdayTopTrack != null && j.weekendTopTrack != null) {
      s.t("jahresuhr.split", "a" to title(j.weekdayTopTrack), "b" to title(j.weekendTopTrack))
    } else {
      null
    }
    return ExhibitText(
      items = listOf(TItem(TKind.DISPLAY, display, 0.8, 0.95), TItem(TKind.LEAD, lead, 0.85, 1.0)) +
        listOfNotNull(split).map { TItem(TKind.LINE, it, 0.9, 1.0) } + lines.map { TItem(TKind.MONO, it, 0.9, 1.0) },
      material = s.t("jahresuhr.material", "plays" to n(m.totals.playCount)),
      masse = s.t("jahresuhr.masse"),
      footnotes = emptyList(),
      werkschildFrom = 0.9,
      alt = altFor("jahresuhr", display + ".", lead, split),
    )
  }

  private fun paintJahresuhr(canvas: Canvas, art: WRect, p: Double) {
    val j = m.jahresuhr ?: throw IllegalStateException("wrapped.jahresuhr: payload missing")
    val ro = 0.46 * min(art.w, art.h)
    val ri = 0.16 * ro
    val cx = art.cx
    val cy = art.cy
    val maxSec = j.matrix.maxOf { row -> row.maxOrNull() ?: 0 }.coerceAtLeast(1)
    val maxThick = G.ringMaxThickness(ri, ro)
    // Hour ticks + labels.
    val tick = stroke(withAlpha(muted, 0.5), 1.2 * u)
    for (h in 0 until 24) {
      val a = -PI / 2 + 2 * PI * h / 24
      val r0 = ro + 8 * u
      val r1 = ro + (if (h % 6 == 0) 22 else 14) * u
      canvas.drawLine((cx + r0 * cos(a)).toFloat(), (cy + r0 * sin(a)).toFloat(), (cx + r1 * cos(a)).toFloat(), (cy + r1 * sin(a)).toFloat(), tick)
    }
    val hourPaint = mono(24.0, muted).apply { textAlign = Paint.Align.CENTER }
    listOf(0, 6, 12, 18).forEach { h ->
      val a = -PI / 2 + 2 * PI * h / 24
      val r = ro + 46 * u
      canvas.drawText(h.toString().padStart(2, '0'), (cx + r * cos(a)).toFloat(), (cy + r * sin(a) + 8 * u).toFloat(), hourPaint)
    }
    val arcPaint = stroke(Color.WHITE, 1.0)
    for (mo in 0 until 12) {
      val local = G.layer(p, 0.05 * mo, 0.05 * mo + 0.2)
      if (local <= 0) continue
      val limit = -PI / 2 + 2 * PI * local
      val radius = G.ringRadius(mo, ri, ro)
      val oval = RectF((cx - radius).toFloat(), (cy - radius).toFloat(), (cx + radius).toFloat(), (cy + radius).toFloat())
      for (h in 0 until 24) {
        val sec = j.matrix[mo][h]
        if (sec <= 0) continue
        val (start, sweep) = G.hourArc(h)
        if (start >= limit) continue
        val visibleSweep = min(sweep, limit - start)
        val ratio = sqrt(sec.toDouble() / maxSec)
        arcPaint.strokeWidth = (maxThick * ratio).toFloat().coerceAtLeast((1.0 * u).toFloat())
        arcPaint.color = pigment(m.months[mo].pigment, 0.35 + 0.65 * ratio)
        canvas.drawArc(oval, Math.toDegrees(start).toFloat(), Math.toDegrees(visibleSweep).toFloat(), false, arcPaint)
      }
    }
    // Needle sweeps to the peak hour.
    val needle = G.settle(G.layer(p, 0.8, 0.95))
    if (needle > 0) {
      val (start, sweep) = G.hourArc(j.peakHour)
      val target = start + sweep / 2
      val angle = -PI / 2 + (target + PI / 2) * needle
      val r0 = 0.6 * ri
      val r1 = 1.04 * ro
      canvas.drawLine(
        (cx + r0 * cos(angle)).toFloat(), (cy + r0 * sin(angle)).toFloat(),
        (cx + r1 * cos(angle)).toFloat(), (cy + r1 * sin(angle)).toFloat(), stroke(ink, 2.0 * u, Paint.Cap.ROUND),
      )
      canvas.drawCircle(cx.toFloat(), cy.toFloat(), (5 * u).toFloat(), fill(ink))
    }
    // Star at the latest night.
    val star = G.layer(p, 0.9, 1.0)
    val latest = j.latestNight
    if (star > 0 && latest != null) {
      val monthIdx = latest.date.substring(5, 7).toInt() - 1
      val a = G.minuteAngle(latest.minuteOfDay)
      val r = G.ringRadius(monthIdx, ri, ro)
      drawStar(canvas, cx + r * cos(a), cy + r * sin(a), 14 * u, col(pigmentHex(4)), star)
    }
  }

  private fun drawStar(canvas: Canvas, x: Double, y: Double, size: Double, color: Int, alpha: Double) {
    val glow = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      shader = RadialGradient(x.toFloat(), y.toFloat(), (size + 10 * u).toFloat(), withAlpha(color, 0.55 * alpha), Color.TRANSPARENT, Shader.TileMode.CLAMP)
    }
    canvas.drawCircle(x.toFloat(), y.toFloat(), (size + 10 * u).toFloat(), glow)
    val path = Path()
    for (i in 0 until 8) {
      val a = -PI / 2 + i * PI / 4
      val r = if (i % 2 == 0) size else size * 0.28
      val px = (x + r * cos(a)).toFloat()
      val py = (y + r * sin(a)).toFloat()
      if (i == 0) path.moveTo(px, py) else path.lineTo(px, py)
    }
    path.close()
    canvas.drawPath(path, fill(withAlpha(color, alpha)))
  }

  // ================================================================== 06 Webteppich

  private fun webteppichText(): ExhibitText {
    val w = m.webteppich ?: throw IllegalStateException("wrapped.webteppich: payload missing")
    val longest = m.streaks.longest
    val items = mutableListOf<TItem>()
    var display: String? = null
    var lead: String? = null
    if (longest != null) {
      display = if (o.zahlen) s.tn("webteppich.display", longest.days, "days" to n(longest.days)) else null
      lead = s.tn("webteppich.lead", longest.days, "days" to n(longest.days), "start" to date(longest.start), "end" to date(longest.end))
    }
    if (display != null) items += TItem(TKind.DISPLAY, display, 0.75, 0.92) else items += TItem(TKind.TITLE, s.t("title.webteppich"), 0.75, 0.92)
    if (lead != null && o.zahlen) items += TItem(TKind.LEAD, lead, 0.8, 0.95)
    val lines = buildList {
      m.streaks.longestGap?.let { g ->
        if (o.zahlen) {
          add(
            if (o.abstrakt) s.tn("webteppich.gapAbstract", g.span.days, "days" to n(g.span.days), "date" to date(g.comeback.date))
            else s.tn("webteppich.gap", g.span.days, "days" to n(g.span.days), "title" to title(g.comeback.track), "date" to date(g.comeback.date)),
          )
        }
      }
      m.streaks.current?.let { c -> if (o.zahlen) add(s.tn("webteppich.current", c.days, "days" to n(c.days))) }
      add(s.tn("webteppich.month", w.busiestMonthActiveDays, "month" to month(w.busiestMonth), "n" to n(w.busiestMonthActiveDays)))
    }
    items += lines.map { TItem(TKind.LINE, it, 0.88, 1.0) }
    return ExhibitText(
      items = items,
      material = s.t("webteppich.material", "days" to n(m.totals.activeDays)),
      masse = s.t("webteppich.masse", "weeks" to w.weeks),
      footnotes = emptyList(),
      werkschildFrom = 0.9,
      alt = altFor("webteppich", display, lead, *lines.toTypedArray()),
    )
  }

  private fun paintWebteppich(canvas: Canvas, art: WRect, p: Double) {
    val w = m.webteppich ?: throw IllegalStateException("wrapped.webteppich: payload missing")
    val weeks = w.weeks
    val gridH = 0.62 * art.h
    val fringe = 30 * u
    val grid = WRect(art.x + fringe, art.y + (art.h - gridH) / 2, art.w - 2 * fringe, gridH)
    val cw = grid.w / weeks
    val ch = grid.h / 7
    // Warp threads.
    val warp = stroke(withAlpha(muted, 0.25), 1.0 * u)
    for (c in 0..weeks) {
      val x = (grid.x + c * cw).toFloat()
      canvas.drawLine(x, (grid.y - 6 * u).toFloat(), x, (grid.bottom + 6 * u).toFloat(), warp)
    }
    // Fringes left and right.
    val fringePaint = stroke(withAlpha(muted, 0.6), 1.2 * u)
    for (r in 0 until 7) {
      val y = grid.y + (r + 0.5) * ch
      for (side in 0..1) {
        val x0 = if (side == 0) grid.x - 6 * u else grid.right + 6 * u
        val dir = if (side == 0) -1 else 1
        val path = Path().apply {
          moveTo(x0.toFloat(), y.toFloat())
          for (k in 1..12) {
            val x = x0 + dir * 24 * u * k / 12
            lineTo(x.toFloat(), (y + sin(k / 12.0 * 2 * PI) * 3 * u).toFloat())
          }
        }
        canvas.drawPath(path, fringePaint)
      }
    }
    // Month labels above the first day's column.
    val monthPaint = mono(20.0, muted)
    for (mo in 1..12) {
      val first = G.dayIndex(m.year, mo, 1)
      val cell = G.rugCell(first, m.totals.jan1Weekday, grid, weeks)
      canvas.drawText(s.monthsShort[mo - 1], cell.x.toFloat(), (grid.y - 16 * u).toFloat(), monthPaint)
    }
    val maxSec = m.calendar.maxOfOrNull { it.sec }?.coerceAtLeast(1) ?: 1
    val weave = G.layer(p, 0.0, 0.75)
    val stitch = fill(Color.WHITE)
    for (r in 0 until 7) {
      val rowE = G.clamp01((weave - r / 7.0) * 7.0)
      if (rowE <= 0) continue
      val limitX = grid.x + rowE * grid.w
      for (cell in m.calendar) {
        val rect = G.rugCell(cell.dayIndex, m.totals.jan1Weekday, grid, weeks)
        val row = (cell.dayIndex + m.totals.jan1Weekday) % 7
        if (row != r || rect.x > limitX || cell.sec <= 0) continue
        val count = G.stitchCount(cell.sec, maxSec)
        val thick = 0.12 * ch
        stitch.color = pigment(cell.pigment)
        for (k in 0 until count) {
          val y = rect.y + 0.1 * ch + (k + 0.5) * (0.8 * ch / count) - thick / 2
          canvas.drawRect((rect.x + 0.1 * cw).toFloat(), y.toFloat(), (rect.right - 0.1 * cw).toFloat(), (y + thick).toFloat(), stitch)
        }
      }
      if (rowE < 1.0) {
        canvas.drawLine(limitX.toFloat(), (grid.y + r * ch).toFloat(), limitX.toFloat(), (grid.y + (r + 1) * ch).toFloat(), stroke(ink, 2.0 * u))
      }
    }
    // Gold thread through the longest streak.
    val gold = G.layer(p, 0.75, 0.92)
    val longest = m.streaks.longest
    if (gold > 0 && longest != null) {
      val path = Path()
      for (d in longest.startIndex..longest.endIndex) {
        val c = G.rugCell(d, m.totals.jan1Weekday, grid, weeks)
        if (d == longest.startIndex) path.moveTo(c.cx.toFloat(), c.cy.toFloat()) else path.lineTo(c.cx.toFloat(), c.cy.toFloat())
      }
      val measure = PathMeasure(path, false)
      val partial = Path()
      measure.getSegment(0f, measure.length * gold.toFloat(), partial, true)
      val bounds = RectF().also { path.computeBounds(it, true) }
      bounds.inset(-4f, -4f)
      canvas.drawPath(partial, stroke(Color.WHITE, 4.0 * u, Paint.Cap.ROUND).apply {
        strokeJoin = Paint.Join.ROUND
        shader = goldShader(bounds)
      })
    }
    val knot = G.layer(p, 0.9, 1.0)
    val comeback = m.streaks.longestGap?.comeback
    if (knot > 0 && comeback != null) {
      val c = G.rugCell(comeback.dayIndex, m.totals.jan1Weekday, grid, weeks)
      canvas.drawCircle(c.cx.toFloat(), c.cy.toFloat(), (9 * u).toFloat(), stroke(withAlpha(ink, knot), 2.0 * u))
    }
  }

  // ================================================================== 07 Jahresfries

  private fun friesText(): ExhibitText {
    val f = m.fries ?: throw IllegalStateException("wrapped.fries: payload missing")
    val busiest = m.months[f.busiestMonth - 1]
    val lead = if (o.zahlen) s.t("fries.lead", "month" to month(f.busiestMonth), "dur" to dur(busiest.sec)) else s.t("fries.leadNoCount", "month" to month(f.busiestMonth))
    val lines = buildList {
      if (f.discoveryMonth != null && f.discoveryNewArtists != null && o.zahlen) {
        add(TItem(TKind.LINE, s.t("fries.discovery", "month" to month(f.discoveryMonth), "n" to n(f.discoveryNewArtists)), 0.85, 1.0))
      }
      if (!o.abstrakt) {
        f.seasons.forEach { season ->
          season.topTrack?.let { add(TItem(TKind.MONO, s.t("fries.season.${season.season}", "title" to title(it)).uppercase(), 0.85, 1.0)) }
        }
        val first = m.ersterTon.first
        add(TItem(TKind.MONO, s.t("fries.firstStone", "date" to date(first.date).uppercase(), "title" to title(first.track).uppercase()), 0.88, 1.0))
        val last = m.ersterTon.last
        add(TItem(TKind.MONO, s.t(if (m.vorpremiere) "fries.lastStoneVorpremiere" else "fries.lastStone", "date" to date(last.date).uppercase(), "title" to title(last.track).uppercase()), 0.9, 1.0))
      }
    }
    val elapsed = m.months.count { it.elapsed }
    return ExhibitText(
      items = listOf(TItem(TKind.LEAD, lead, 0.8, 0.95)) + lines,
      material = s.t("fries.material"),
      masse = s.t("fries.masse", "n" to elapsed),
      footnotes = emptyList(),
      werkschildFrom = 0.85,
      alt = altFor("fries", lead, *lines.map { it.text }.toTypedArray()),
    )
  }

  private fun paintFries(canvas: Canvas, art: WRect, p: Double) {
    val cells = G.friesCells(o.format, art, u)
    val maxSec = m.months.maxOf { it.sec }.coerceAtLeast(1)
    val captionPaint = mono(20.0, withAlpha(ink, 0.85))
    m.months.forEachIndexed { i, mo ->
      val cell = cells[i]
      val a = i / 12.0 * 0.7
      val local = G.layer(p, a, a + 0.1)
      val captionE = G.layer(p, 0.8, 1.0)
      if (!mo.elapsed) {
        if (local <= 0) return@forEachIndexed
        val dash = stroke(withAlpha(muted, 0.6 * local), 1.5 * u).apply { pathEffect = DashPathEffect(floatArrayOf((8 * u).toFloat(), (8 * u).toFloat()), 0f) }
        val panel = RectF(cell.x.toFloat(), cell.y.toFloat(), cell.right.toFloat(), (cell.bottom - 40 * u).toFloat())
        canvas.drawRect(panel, dash)
        drawCentredMono(canvas, s.t("fries.notYet"), panel, muted, local)
        if (captionE > 0) canvas.drawText(s.monthsShort[i], cell.x.toFloat(), (cell.bottom - 12 * u).toFloat(), captionPaint.apply { alpha = (200 * captionE).roundToInt() })
        return@forEachIndexed
      }
      val panel = G.friesPanel(cell, u, mo.sec, maxSec)
      val r = RectF(panel.x.toFloat(), panel.y.toFloat(), panel.right.toFloat(), panel.bottom.toFloat())
      if (local > 0) {
        val pig = mo.pigment
        val light = pigmentHex(pig)
        val baseHex = if (pig == null || pig == 5) wall.grisaille else m.palette.pigments[pig].hex
        val dark = G.mix(baseHex, wall.bg, 0.7)
        val wash = G.clamp01(local * 2)
        canvas.drawRect(r, fill(col(light, wash)))
        val top = mo.top.firstOrNull()
        val developed = G.clamp01(local * 2 - 1)
        if (developed > 0) {
          if (top == null) {
            canvas.drawRect(r, fill(col(dark, developed)))
          } else {
            val filter = ColorMatrixColorFilter(ColorMatrix(G.duotoneMatrix(G.rgb(dark), G.rgb(light))))
            drawImage(canvas, trackCover(top.track), r, ImgKind.COVER, title(top.track), pig ?: 5, developed, filter)
          }
        }
      }
      if (captionE > 0) {
        val top = mo.top.firstOrNull()
        val caption = when {
          top == null || o.abstrakt -> s.t("fries.captionShort", "mon" to s.monthsShort[i])
          !o.zahlen -> "${s.monthsShort[i]} · ${s.t("ohrwurm.title", "title" to title(top.track))}"
          else -> s.t("fries.caption", "mon" to s.monthsShort[i], "title" to title(top.track), "plays" to n(top.plays))
        }
        captionPaint.alpha = (220 * captionE).roundToInt()
        canvas.drawText(ellipsize(caption, captionPaint, cell.w), cell.x.toFloat(), (cell.bottom - 12 * u).toFloat(), captionPaint)
      }
    }
  }

  // ================================================================== 08 Der Fluss

  private fun flussText(): ExhibitText {
    val f = m.fluss ?: throw IllegalStateException("wrapped.fluss: payload missing")
    val loyal = m.artist(f.loyalArtist).name
    val lead = if (o.abstrakt) {
      s.t("fluss.lead", "artist" to "#1", "months" to f.loyalMonths, "months_elapsed" to f.monthsElapsed)
    } else {
      s.t("fluss.lead", "artist" to loyal, "months" to f.loyalMonths, "months_elapsed" to f.monthsElapsed)
    }
    val lines = buildList {
      if (!o.abstrakt) {
        f.riser?.let { add(s.t("fluss.riser", "artist" to m.artist(it.artist).name.uppercase(), "h1" to it.h1, "h2" to it.h2)) }
        f.fader?.let { add(s.t("fluss.fader", "artist" to m.artist(it.artist).name.uppercase(), "h1" to it.h1, "h2" to it.h2)) }
        f.strohfeuer?.let {
          add(s.t("fluss.strohfeuer", "artist" to m.artist(it.artist).name.uppercase(), "share" to it.sharePct, "start" to date(it.start).uppercase(), "end" to date(it.end).uppercase()))
        }
      }
      if (!f.halvesComparable) add(s.t("fluss.halvesNote"))
    }
    val minutes = f.layers.sumOf { l -> l.values.sum() }
    return ExhibitText(
      items = listOf(TItem(TKind.LEAD, lead, 0.7, 0.9)) + lines.map { TItem(TKind.MONO, it, 0.85, 1.0) },
      material = s.t("fluss.material", "k" to f.layers.size, "minutes" to n(minutes)),
      masse = s.t("fluss.masse"),
      footnotes = emptyList(),
      werkschildFrom = 0.88,
      alt = altFor("fluss", lead, *lines.toTypedArray()),
    )
  }

  private fun paintFluss(canvas: Canvas, art: WRect, p: Double) {
    val f = m.fluss ?: throw IllegalStateException("wrapped.fluss: payload missing")
    val plot = WRect(art.x, art.y, art.w, art.h - 30 * u)
    val reveal = G.layer(p, 0.0, 0.8)
    canvas.save()
    canvas.clipRect(plot.x.toFloat(), (art.y - 10 * u).toFloat(), (plot.x + reveal * plot.w).toFloat(), art.bottom.toFloat())
    val flow = stroke(withAlpha(ink, 0.18), 1.2 * u).apply { pathEffect = DashPathEffect(floatArrayOf((2 * u).toFloat(), (10 * u).toFloat()), 0f) }
    for (layer in f.layers) {
      val top = (0 until 12).map { mo -> WPoint(G.flussX(mo, plot), G.flussY(layer.y0[mo] + layer.values[mo], f.yMin, f.yMax, plot)) }
      val bottom = (0 until 12).map { mo -> WPoint(G.flussX(mo, plot), G.flussY(layer.y0[mo], f.yMin, f.yMax, plot)) }
      val path = Path()
      path.moveTo(top[0].x.toFloat(), top[0].y.toFloat())
      G.catmullRom(top).forEach { c -> path.cubicTo(c.c1.x.toFloat(), c.c1.y.toFloat(), c.c2.x.toFloat(), c.c2.y.toFloat(), c.p1.x.toFloat(), c.p1.y.toFloat()) }
      val back = bottom.reversed()
      path.lineTo(back[0].x.toFloat(), back[0].y.toFloat())
      G.catmullRom(back).forEach { c -> path.cubicTo(c.c1.x.toFloat(), c.c1.y.toFloat(), c.c2.x.toFloat(), c.c2.y.toFloat(), c.p1.x.toFloat(), c.p1.y.toFloat()) }
      path.close()
      val pig = m.artist(layer.artist).pigment
      canvas.drawPath(path, fill(pigment(pig, if (pig == 5) 2.2 else 1.0)))
      for (frac in listOf(0.25, 0.5, 0.75)) {
        val line = (0 until 12).map { mo -> WPoint(G.flussX(mo, plot), G.flussY(layer.y0[mo] + frac * layer.values[mo], f.yMin, f.yMax, plot)) }
        val lp = Path().apply {
          moveTo(line[0].x.toFloat(), line[0].y.toFloat())
          G.catmullRom(line).forEach { c -> cubicTo(c.c1.x.toFloat(), c.c1.y.toFloat(), c.c2.x.toFloat(), c.c2.y.toFloat(), c.p1.x.toFloat(), c.p1.y.toFloat()) }
        }
        canvas.drawPath(lp, flow)
      }
    }
    canvas.restore()
    // Names at the month of maximum thickness.
    val labels = G.layer(p, 0.6, 0.9)
    if (labels > 0 && !o.abstrakt) {
      for (layer in f.layers) {
        val mo = layer.values.indices.maxByOrNull { layer.values[it] } ?: continue
        val yTop = G.flussY(layer.y0[mo] + layer.values[mo], f.yMin, f.yMax, plot)
        val yBot = G.flussY(layer.y0[mo], f.yMin, f.yMax, plot)
        val thickness = yBot - yTop
        val size = min(56 * u, thickness * 0.5)
        if (size < 18 * u) continue
        val pig = m.artist(layer.artist).pigment
        val paint = tp(WrappedTypefaces.title, size.toFloat(), withAlpha(inkOn(pigmentHex(pig)), labels), -0.02f)
        val name = m.artist(layer.artist).name
        val x = G.flussX(mo, plot)
        val tw = paint.measureText(name)
        val lx = (x - tw / 2).coerceIn(plot.x + 8 * u, plot.right - tw - 8 * u)
        canvas.drawText(name, lx.toFloat(), ((yTop + yBot) / 2 + size * 0.35).toFloat(), paint)
      }
    }
    // Month axis.
    val axis = mono(18.0, withAlpha(muted, G.layer(p, 0.0, 0.3)))
    axis.textAlign = Paint.Align.CENTER
    for (mo in 0 until 12) canvas.drawText(s.monthsShort[mo], G.flussX(mo, plot).toFloat().coerceIn((plot.x + 20 * u).toFloat(), (plot.right - 20 * u).toFloat()), (art.bottom - 4 * u).toFloat(), axis)
    // Riser / fader markers on the right edge.
    val ann = G.layer(p, 0.85, 1.0)
    if (ann > 0 && !o.abstrakt) {
      listOfNotNull(f.riser?.let { it to "↑" }, f.fader?.let { it to "↓" }).forEach { (shift, arrow) ->
        val layer = f.layers.firstOrNull { it.artist == shift.artist } ?: return@forEach
        val y = G.flussY(layer.y0[11] + layer.values[11] / 2.0, f.yMin, f.yMax, plot)
        val paint = mono(26.0, withAlpha(ink, ann)).apply { textAlign = Paint.Align.RIGHT }
        canvas.drawText(arrow, (plot.right - 4 * u).toFloat(), (y + 8 * u).toFloat(), paint)
      }
    }
  }

  // ================================================================== 09 Sternbild

  private fun sternbildText(): ExhibitText {
    val sb = m.sternbild ?: throw IllegalStateException("wrapped.sternbild: payload missing")
    val band = when {
      sb.klangvielfalt >= 75 -> "weit"
      sb.klangvielfalt >= 50 -> "mehrere"
      sb.klangvielfalt >= 25 -> "wenige"
      else -> "fixstern"
    }
    val lead = if (o.zahlen) s.t("sternbild.lead", "n" to n(sb.newArtists), "yearPhrase" to yearPhrase()) else s.t("sternbild.top10", "pct" to sb.top10SharePct)
    val lines = buildList {
      if (!o.abstrakt) {
        sb.breakout?.let { b ->
          val name = m.artist(b.artist).name
          add(TItem(TKind.LINE, s.tn("sternbild.breakout", b.daysToTop10, "date" to date(b.firstLocal.substring(0, 10)), "track" to title(b.firstTrack), "artist" to name, "days" to n(b.daysToTop10)), 0.88, 1.0))
        }
      }
      add(TItem(TKind.MONO, s.t("sternbild.vielfalt", "v" to sb.klangvielfalt, "band" to s.t("sternbild.band.$band").uppercase()), 0.9, 1.0))
      if (o.zahlen) add(TItem(TKind.MONO, s.t("sternbild.top10", "pct" to sb.top10SharePct).uppercase(), 0.9, 1.0))
      sb.collaborator?.let { c -> if (!o.abstrakt && o.zahlen) add(TItem(TKind.MONO, s.tn("sternbild.guest", c.plays, "name" to c.name, "plays" to n(c.plays)).uppercase(), 0.92, 1.0)) }
    }
    val head = if (o.zahlen) TItem(TKind.DISPLAY, n(sb.uniqueArtists), 0.82, 0.96) else TItem(TKind.TITLE, s.t("title.sternbild"), 0.82, 0.96)
    return ExhibitText(
      items = listOf(TItem(TKind.EYEBROW, s.t("sternbild.eyebrow"), 0.8, 0.95), head, TItem(TKind.LEAD, lead, 0.85, 1.0)) + lines,
      material = s.t("sternbild.material", "nodes" to sb.nodes.size, "edges" to sb.edges.size),
      masse = s.tn("sternbild.masse", sb.constellations.size, "n" to sb.constellations.size),
      footnotes = emptyList(),
      werkschildFrom = 0.9,
      alt = altFor("sternbild", if (o.zahlen) "${n(sb.uniqueArtists)} ${s.t("sternbild.eyebrow")}." else null, lead),
    )
  }

  private fun paintSternbild(canvas: Canvas, art: WRect, p: Double) {
    val sb = m.sternbild ?: throw IllegalStateException("wrapped.sternbild: payload missing")
    val ringR = 0.48 * min(art.w, art.h)
    val cx = art.cx
    val cy = art.cy
    canvas.drawCircle(cx.toFloat(), cy.toFloat(), ringR.toFloat(), stroke(withAlpha(muted, 0.14), 1.0 * u).apply {
      pathEffect = DashPathEffect(floatArrayOf((2 * u).toFloat(), (6 * u).toFloat()), 0f)
    })
    val monthPaint = mono(16.0, withAlpha(muted, 0.5)).apply { textAlign = Paint.Align.CENTER }
    for (mo in 0 until 12) {
      val a = mo / 12.0 * 2 * PI - PI / 2
      canvas.drawText(s.monthsShort[mo], (cx + (ringR + 18 * u) * cos(a)).toFloat(), (cy + (ringR + 18 * u) * sin(a) + 6 * u).toFloat(), monthPaint)
    }
    fun pos(node: WxStar) = WPoint(art.x + node.x * art.w, art.y + node.y * art.h)
    val maxW = sb.edges.maxOfOrNull { it.w }?.coerceAtLeast(1) ?: 1
    val edgeE = G.layer(p, 0.5, 0.85)
    if (edgeE > 0) {
      sb.edges.forEachIndexed { i, e ->
        val start = i.toDouble() / max(1, sb.edges.size) * 0.35 / 0.35
        val local = G.clamp01((edgeE - start * (1 - 0.15)) / 0.15)
        if (local <= 0) return@forEachIndexed
        val a = pos(sb.nodes[e.a])
        val b = pos(sb.nodes[e.b])
        canvas.drawLine(a.x.toFloat(), a.y.toFloat(), (a.x + (b.x - a.x) * local).toFloat(), (a.y + (b.y - a.y) * local).toFloat(), stroke(withAlpha(muted, 0.45), (0.6 + 1.6 * e.w / maxW) * u, Paint.Cap.ROUND))
      }
    }
    val maxPlays = sb.nodes.maxOfOrNull { it.plays }?.coerceAtLeast(1) ?: 1
    val newOnes = sb.nodes.withIndex().filter { it.value.isNew }.sortedWith(compareBy({ it.value.discoveryMonth ?: 13 }, { it.index }))
    val igniteAt = newOnes.mapIndexed { k, iv -> iv.index to 0.15 + 0.35 * k / max(1, newOnes.size) }.toMap()
    sb.nodes.forEachIndexed { i, node ->
      val appear = if (node.isNew) G.clamp01((p - (igniteAt[i] ?: 0.5)) / 0.05) else G.layer(p, 0.0, 0.15)
      if (appear <= 0) return@forEachIndexed
      val pt = pos(node)
      val radius = (2 + 10 * sqrt(node.plays.toDouble() / maxPlays)) * u
      val color = col(pigmentHex(m.artist(node.artist).pigment))
      val alpha = (0.35 + 0.65 * node.recency) * appear
      if (node.isNew && node.discoveryMonth != null) {
        val a = (node.discoveryMonth - 1) / 12.0 * 2 * PI - PI / 2
        val tx = cx + ringR * cos(a) - pt.x
        val ty = cy + ringR * sin(a) - pt.y
        val len = sqrt(tx * tx + ty * ty).coerceAtLeast(1e-6)
        val ex = pt.x + tx / len * 40 * u
        val ey = pt.y + ty / len * 40 * u
        val tail = Paint(Paint.ANTI_ALIAS_FLAG).apply {
          strokeWidth = (1.6 * u).toFloat()
          shader = LinearGradient(pt.x.toFloat(), pt.y.toFloat(), ex.toFloat(), ey.toFloat(), withAlpha(color, 0.8 * appear), Color.TRANSPARENT, Shader.TileMode.CLAMP)
        }
        canvas.drawLine(pt.x.toFloat(), pt.y.toFloat(), ex.toFloat(), ey.toFloat(), tail)
      }
      // Ignition flash for new artists.
      val flash = if (node.isNew) (1 - appear) * 0.0 + max(0.0, 1 - abs1((p - (igniteAt[i] ?: 0.0)) / 0.06)) else 0.0
      val glowR = radius * (2.4 + 2 * flash)
      canvas.drawCircle(pt.x.toFloat(), pt.y.toFloat(), glowR.toFloat(), Paint(Paint.ANTI_ALIAS_FLAG).apply {
        shader = RadialGradient(pt.x.toFloat(), pt.y.toFloat(), glowR.toFloat(), withAlpha(color, 0.35 * alpha), Color.TRANSPARENT, Shader.TileMode.CLAMP)
      })
      canvas.drawCircle(pt.x.toFloat(), pt.y.toFloat(), radius.toFloat(), fill(withAlpha(color, alpha)))
      if (sb.breakout?.artist == node.artist) {
        canvas.drawCircle(pt.x.toFloat(), pt.y.toFloat(), (radius + 6 * u).toFloat(), stroke(withAlpha(ink, appear), 1.2 * u))
        canvas.drawCircle(pt.x.toFloat(), pt.y.toFloat(), (radius + 11 * u).toFloat(), stroke(withAlpha(ink, 0.6 * appear), 1.0 * u))
      }
    }
    val labels = G.layer(p, 0.85, 1.0)
    if (labels > 0 && !o.abstrakt) {
      val paint = mono(20.0, withAlpha(ink, 0.85 * labels)).apply { textAlign = Paint.Align.CENTER }
      sb.constellations.forEach { c ->
        val pts = c.members.map { pos(sb.nodes[it]) }
        val x = pts.sumOf { it.x } / pts.size
        val y = pts.maxOf { it.y } + 34 * u
        val label = s.t("sternbild.constellation", "name" to m.artist(c.nameArtist).name.uppercase())
        canvas.drawText(ellipsize(label, paint, art.w * 0.5), x.toFloat().coerceIn((art.x + art.w * 0.25).toFloat(), (art.right - art.w * 0.25).toFloat()), min(y, art.bottom).toFloat(), paint)
      }
    }
  }

  private fun abs1(v: Double) = if (v < 0) -v else v

  // ================================================================== 10 Plattenregal

  private fun regalText(): ExhibitText {
    val r = m.plattenregal ?: throw IllegalStateException("wrapped.plattenregal: payload missing")
    val top = r.albums[0]
    val lead = when {
      o.abstrakt -> null
      o.zahlen -> s.tn("regal.lead", top.plays, "album" to top.title, "artist" to top.artist, "plays" to n(top.plays))
      else -> s.t("regal.leadNoCount", "album" to top.title, "artist" to top.artist)
    }
    val lines = buildList {
      if (o.zahlen) add(s.tn("regal.complete", r.completeCount, "n" to n(r.completeCount)))
      if (!o.abstrakt && r.durchgehoertAlbum != null && r.durchgehoertRuns != null && o.zahlen) {
        add(s.tn("regal.run", r.durchgehoertRuns, "album" to r.albums[r.durchgehoertAlbum].title, "runs" to n(r.durchgehoertRuns)))
      }
      if (!o.abstrakt && r.eraOldest != null) {
        r.albums.firstOrNull { it.releaseYear == r.eraOldest }?.let { add(s.t("regal.era", "album" to it.title, "year" to r.eraOldest)) }
      }
    }
    val head = if (o.zahlen) TItem(TKind.DISPLAY, n(r.albumsCount), 0.78, 0.95) else TItem(TKind.TITLE, s.t("title.plattenregal"), 0.78, 0.95)
    return ExhibitText(
      items = listOf(TItem(TKind.EYEBROW, s.t("regal.eyebrow"), 0.75, 0.9), head) +
        listOfNotNull(lead?.let { TItem(TKind.LEAD, it, 0.82, 1.0) }) + lines.map { TItem(TKind.LINE, it, 0.88, 1.0) },
      material = s.t("regal.material", "n" to n(r.albumsCount)),
      masse = s.t("regal.masse", "n" to r.albums.size),
      footnotes = emptyList(),
      werkschildFrom = 0.88,
      alt = altFor("plattenregal", if (o.zahlen) "${n(r.albumsCount)} ${s.t("regal.eyebrow")}." else null, lead, *lines.toTypedArray()),
    )
  }

  private fun paintRegal(canvas: Canvas, art: WRect, p: Double) {
    val r = m.plattenregal ?: throw IllegalStateException("wrapped.plattenregal: payload missing")
    val plankTop = art.bottom - 18 * u
    canvas.drawRect(art.x.toFloat(), plankTop.toFloat(), art.right.toFloat(), art.bottom.toFloat(), fill(withAlpha(muted, 0.55)))
    canvas.drawRect(art.x.toFloat(), art.bottom.toFloat(), art.right.toFloat(), (art.bottom + 10 * u).toFloat(), fill(Color.argb(60, 0, 0, 0)))
    val n = r.albums.size
    val gap = 4 * u
    val available = 0.92 * art.w - gap * (n - 1)
    val totalPlays = r.albums.sumOf { it.plays }.coerceAtLeast(1)
    val raw = r.albums.map { max(28 * u, it.plays.toDouble() / totalPlays * available) }
    val k = min(1.0, available / raw.sum())
    val widths = raw.map { it * k }
    var x = art.x + 0.04 * art.w
    r.albums.forEachIndexed { i, album ->
      val w = widths[i]
      val local = G.settle(G.layer(p, i.toDouble() / n * 0.5, i.toDouble() / n * 0.5 + 0.1))
      if (local > 0) {
        val hFrac = 0.55 + 0.2 * (sha256Hex(album.albumId).substring(0, 8).toLong(16).toDouble() / 4294967296.0)
        val h = art.h * hFrac
        val sx = x + (1 - local) * art.w * 0.6
        val rect = RectF(sx.toFloat(), (plankTop - h).toFloat(), (sx + w).toFloat(), plankTop.toFloat())
        val hex = pigmentHex(album.pigment)
        val spineColor = if (album.pigment == 5) col(wall.grisaille, 0.7 * local) else col(hex, local)
        canvas.drawRect(rect, fill(spineColor))
        canvas.drawRect(rect, Paint(Paint.ANTI_ALIAS_FLAG).apply {
          shader = LinearGradient(rect.left, 0f, rect.right, 0f, intArrayOf(Color.argb(50, 255, 255, 255), Color.TRANSPARENT, Color.argb(70, 0, 0, 0)), floatArrayOf(0f, 0.4f, 1f), Shader.TileMode.CLAMP)
        })
        val inkColor = withAlpha(inkOn(if (album.pigment == 5) wall.grisaille else hex), local)
        // Depth bar along the inner left edge.
        val barX = rect.left + (4 * u).toFloat()
        val barLen = h - 24 * u
        if (album.trackCount != null && album.trackCount > 0) {
          val len = barLen * min(1.0, album.distinctPlayed.toDouble() / album.trackCount)
          canvas.drawRect(barX, (plankTop - 8 * u - len).toFloat(), barX + (6 * u).toFloat(), (plankTop - 8 * u).toFloat(), fill(withAlpha(inkColor, 0.7)))
        } else {
          canvas.save()
          canvas.clipRect(barX, (plankTop - 8 * u - barLen).toFloat(), barX + (6 * u).toFloat(), (plankTop - 8 * u).toFloat())
          val hatch = stroke(withAlpha(inkColor, 0.6), 1.0 * u)
          var yy = plankTop - 8 * u - barLen - 6 * u
          while (yy < plankTop) {
            canvas.drawLine(barX, yy.toFloat(), barX + (6 * u).toFloat(), (yy + 6 * u).toFloat(), hatch)
            yy += 5 * u
          }
          canvas.restore()
        }
        if (album.complete == true) {
          val cxs = rect.centerX()
          val cys = rect.top + (22 * u).toFloat()
          canvas.drawCircle(cxs, cys, (9 * u).toFloat(), stroke(inkColor, 1.6 * u))
          canvas.drawPath(Path().apply {
            moveTo(cxs - (4 * u).toFloat(), cys)
            lineTo(cxs - (1 * u).toFloat(), cys + (3 * u).toFloat())
            lineTo(cxs + (5 * u).toFloat(), cys - (4 * u).toFloat())
          }, stroke(inkColor, 1.6 * u, Paint.Cap.ROUND))
        }
        val labelE = G.layer(p, 0.8, 1.0)
        if (labelE > 0) {
          if (!o.abstrakt) {
            val size = min(44 * u, 0.7 * w)
            val paint = tp(WrappedTypefaces.title, size.toFloat(), withAlpha(inkColor, labelE), -0.02f)
            canvas.save()
            canvas.translate(rect.centerX() + paint.textSize * 0.35f, (plankTop - 46 * u).toFloat())
            canvas.rotate(-90f)
            canvas.drawText(ellipsize(album.title, paint, h - 90 * u), 0f, 0f, paint)
            canvas.restore()
          }
          if (o.zahlen && w >= 34 * u) {
            val depth = album.trackCount?.let { s.t("regal.depth", "distinct" to album.distinctPlayed, "count" to it) }
              ?: s.t("regal.depthUnknown", "distinct" to album.distinctPlayed)
            val dp = mono(16.0, withAlpha(inkColor, labelE)).apply { textAlign = Paint.Align.CENTER }
            canvas.drawText(depth, rect.centerX(), (plankTop - 16 * u).toFloat(), dp)
          }
        }
      }
      x += w + gap
    }
    // Top album leans in front of the shelf.
    val coverE = G.settle(G.layer(p, 0.6, 0.85))
    if (coverE > 0) {
      val side = 0.42 * art.w
      val left = art.x + 0.04 * art.w
      val top = art.y + 0.02 * art.h + (1 - coverE) * 60 * u
      canvas.save()
      canvas.rotate((-6 * coverE).toFloat(), (left + side / 2).toFloat(), (top + side / 2).toFloat())
      val rect = RectF(left.toFloat(), top.toFloat(), (left + side).toFloat(), (top + side).toFloat())
      val shadow = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb((110 * coverE).roundToInt(), 0, 0, 0)
        maskFilter = BlurMaskFilter((20 * u).toFloat(), BlurMaskFilter.Blur.NORMAL)
      }
      canvas.drawRect(RectF(rect.left + (8 * u).toFloat(), rect.top + (14 * u).toFloat(), rect.right + (8 * u).toFloat(), rect.bottom + (14 * u).toFloat()), shadow)
      val album = r.albums[0]
      drawImage(canvas, album.cover, rect, ImgKind.COVER, album.title, album.pigment, coverE)
      canvas.restore()
    }
  }

  // ================================================================== 11 Salonhängung

  private fun salonText(): ExhibitText {
    val sl = m.salon ?: throw IllegalStateException("wrapped.salon: payload missing")
    val first = sl.artists[0]
    val name = if (o.abstrakt) s.t("title.salon") else m.artist(first.artist).name
    val lead = if (o.zahlen) {
      s.t(
        "salon.lead",
        "plays" to s.tn("count.plays", first.plays, "n" to n(first.plays)),
        "dur" to dur(first.sec),
        "distinct" to s.tn("salon.distinct", first.distinctTracks, "n" to n(first.distinctTracks)),
      )
    } else {
      s.t("salon.leadNoCount", "share" to first.sharePct)
    }
    val lines = buildList {
      if (!o.abstrakt) add(s.t("salon.top", "title" to title(first.topTrack)))
      add(s.t("salon.first", "date" to date(first.firstLocal.substring(0, 10))))
      if (sl.deepest != 0 && !o.abstrakt) {
        val d = sl.artists[sl.deepest]
        add(s.t("salon.deepest", "distinct" to n(d.distinctTracks), "artist" to m.artist(d.artist).name))
      }
    }
    val missing = sl.artists.filter { it.picture == null }
    val footnotes = if (missing.isEmpty()) emptyList() else listOf(
      s.tn("salon.footnote", missing.size, "n" to missing.size, "names" to missing.joinToString(", ") { m.artist(it.artist).name.uppercase() }),
    )
    return ExhibitText(
      items = listOf(
        TItem(TKind.EYEBROW, s.t("salon.eyebrow"), 0.55, 0.56),
        TItem(TKind.TITLE, name, 0.55, 0.551),
        TItem(TKind.LEAD, lead, 0.8, 0.95),
      ) + lines.map { TItem(TKind.LINE, it, 0.85, 1.0) },
      material = s.t("salon.material", "n" to sl.artists.size),
      masse = s.t("salon.masse"),
      footnotes = footnotes,
      werkschildFrom = 0.88,
      alt = altFor("salon", "$name.", lead, *lines.toTypedArray()),
    )
  }

  private fun paintSalon(canvas: Canvas, art: WRect, p: Double) {
    val sl = m.salon ?: throw IllegalStateException("wrapped.salon: payload missing")
    val maxSec = sl.artists.maxOf { it.sec }.coerceAtLeast(1)
    val slot0 = G.salonSlot(0, art)
    val cam = 2.4 + (1.0 - 2.4) * G.settle(G.layer(p, 0.0, 0.5))
    canvas.save()
    canvas.clipRect(art.x.toFloat(), (art.y - 20 * u).toFloat(), art.right.toFloat(), (art.bottom + 30 * u).toFloat())
    canvas.scale(cam.toFloat(), cam.toFloat(), slot0.cx.toFloat(), slot0.cy.toFloat())
    sl.artists.forEachIndexed { i, portrait ->
      val slot = G.salonSlot(i, art)
      val side = G.salonFrameSide(slot.w, portrait.sec, maxSec, portrait.rank)
      val appear = if (i == 0) 1.0 else G.settle(G.layer(p, 0.5 + 0.04 * i, 0.5 + 0.04 * i + 0.1))
      if (appear <= 0) return@forEachIndexed
      val drop = (1 - appear) * -12 * u
      val outer = RectF((slot.cx - side / 2).toFloat(), (slot.cy - side / 2 + drop).toFloat(), (slot.cx + side / 2).toFloat(), (slot.cy + side / 2 + drop).toFloat())
      val border = (0.06 * side).toFloat()
      // Shadow on the wall.
      canvas.drawRect(RectF(outer.left + border / 2, outer.top + border, outer.right + border / 2, outer.bottom + border * 1.4f), Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb((90 * appear).roundToInt(), 0, 0, 0)
        maskFilter = BlurMaskFilter(max(1f, (12 * u).toFloat()), BlurMaskFilter.Blur.NORMAL)
      })
      val framePaint = Paint(Paint.ANTI_ALIAS_FLAG)
      when (portrait.frame) {
        "gold" -> framePaint.shader = goldShader(outer)
        "lack" -> framePaint.color = Color.parseColor("#121110")
        "eiche" -> framePaint.shader = LinearGradient(outer.left, outer.top, outer.right, outer.bottom, Color.parseColor("#8B6A43"), Color.parseColor("#6E5333"), Shader.TileMode.CLAMP)
        "zinn" -> framePaint.shader = LinearGradient(outer.left, outer.top, outer.right, outer.bottom, Color.parseColor("#9A9B97"), Color.parseColor("#6E6F6B"), Shader.TileMode.CLAMP)
      }
      framePaint.alpha = (255 * appear).roundToInt()
      canvas.drawRect(outer, framePaint)
      if (portrait.frame == "lack") canvas.drawRect(outer, stroke(Color.parseColor("#3A3733"), 1.0 * u))
      val inner = RectF(outer.left + border, outer.top + border, outer.right - border, outer.bottom - border)
      val name = m.artist(portrait.artist).name
      val filter = if (i == 0) ColorMatrixColorFilter(ColorMatrix(G.developMatrix(G.layer(p, 0.0, 0.45)))) else null
      drawImage(canvas, portrait.picture, inner, ImgKind.PORTRAIT, name, m.artist(portrait.artist).pigment, appear, filter)
      // Plaque.
      val plaqueE = if (i == 0) G.layer(p, 0.45, 0.6) else appear
      if (plaqueE > 0) {
        val label = when {
          o.abstrakt -> "#${portrait.rank}"
          portrait.picture == null -> "${name.uppercase()} · ${s.t("image.portraitMissing")}"
          o.zahlen -> s.t("salon.plaque", "rank" to portrait.rank, "name" to name.uppercase(), "dur" to dur(portrait.sec))
          else -> s.t("salon.plaqueRank", "name" to name.uppercase(), "rank" to portrait.rank)
        }
        val paint = mono(if (i == 0) 24.0 else 18.0, withAlpha(ink, 0.85 * plaqueE)).apply { textAlign = Paint.Align.CENTER }
        canvas.drawText(ellipsize(label, paint, max(side * 1.3, 160 * u)), outer.centerX(), outer.bottom + (10 * u).toFloat() + paint.textSize, paint)
      }
    }
    canvas.restore()
  }

  // ================================================================== 12 Tempo-Relief

  private fun reliefText(): ExhibitText {
    val r = m.relief ?: throw IllegalStateException("wrapped.relief: payload missing")
    // The catalog's later dayparts are lowercase; whichever daypart opens the sentence is capitalised.
    val dayparts = r.dayparts.filterValues { it != null }.map { (k, v) -> s.t("relief.daypart.$k", "bpm" to v!!) }
      .mapIndexed { i, part -> if (i == 0) part.replaceFirstChar { it.uppercaseChar() } else part }
    val lead = s.t("relief.lead", "bpm" to r.medianBpm) + if (dayparts.isEmpty()) "" else " " + dayparts.joinToString(", ") + "."
    val lines = buildList {
      if (!o.abstrakt) {
        add(TItem(TKind.LINE, s.t("relief.extremes", "t" to title(r.slowest.track), "a" to r.slowest.bpm, "t2" to title(r.fastest.track), "b" to r.fastest.bpm), 0.88, 1.0))
      }
      add(TItem(TKind.MONO, s.t("relief.coverage", "pct" to r.coveragePct), 0.88, 1.0))
    }
    val display = s.t("relief.display", "bpm" to r.medianBpm)
    return ExhibitText(
      items = listOf(TItem(TKind.DISPLAY, display, 0.8, 0.95), TItem(TKind.LEAD, lead, 0.85, 1.0)) + lines,
      material = if (o.zahlen) s.t("relief.material", "measured" to n(r.measuredPlays), "pct" to r.coveragePct) else s.t("relief.materialNoCount", "pct" to r.coveragePct),
      masse = s.t("relief.masse"),
      footnotes = emptyList(),
      werkschildFrom = 0.88,
      alt = altFor("relief", "$display.", lead, *lines.map { it.text }.toTypedArray()),
    )
  }

  private fun paintRelief(canvas: Canvas, art: WRect, p: Double) {
    val r = m.relief ?: throw IllegalStateException("wrapped.relief: payload missing")
    val plot = WRect(art.x + 44 * u, art.y, art.w - 44 * u, art.h - 30 * u)
    val cw = plot.w / 24
    val ch = plot.h / 12
    val fillE = G.layer(p, 0.0, 0.3)
    val low = pigmentHex(3)
    val high = pigmentHex(2)
    val span = (r.maxBpm - r.minBpm).coerceAtLeast(1)
    val hatch = stroke(withAlpha(muted, 0.3 * fillE), 1.0 * u)
    for (mo in 0 until 12) for (h in 0 until 24) {
      val rect = RectF((plot.x + h * cw).toFloat(), (plot.y + mo * ch).toFloat(), (plot.x + (h + 1) * cw).toFloat(), (plot.y + (mo + 1) * ch).toFloat())
      val v = r.grid[mo][h]
      if (v == null) {
        canvas.save()
        canvas.clipRect(rect)
        var d = -rect.height().toDouble()
        while (d < rect.width()) {
          canvas.drawLine((rect.left + d).toFloat(), rect.bottom, (rect.left + d + rect.height()).toFloat(), rect.top, hatch)
          d += 8 * u
        }
        canvas.restore()
      } else {
        canvas.drawRect(rect, fill(col(G.mix(low, high, (v - r.minBpm) / span), fillE)))
      }
    }
    val levels = G.contourLevels(r.minBpm, r.maxBpm)
    val contour = stroke(withAlpha(ink, 0.55), 1.2 * u, Paint.Cap.ROUND)
    levels.forEachIndexed { i, level ->
      val at = 0.2 + 0.65 * i / max(1, levels.size)
      val e = G.clamp01((p - at) / 0.05)
      if (e <= 0) return@forEachIndexed
      contour.alpha = (140 * e).roundToInt()
      G.marchingSquares(r.grid, level, { c -> plot.x + (c + 0.5) * cw }, { row -> plot.y + (row + 0.5) * ch }).forEach { seg ->
        canvas.drawLine(seg.a.x.toFloat(), seg.a.y.toFloat(), seg.b.x.toFloat(), seg.b.y.toFloat(), contour)
      }
    }
    val labelE = G.layer(p, 0.85, 1.0)
    val axisPaint = mono(16.0, withAlpha(muted, max(fillE, 0.0)))
    for (mo in 0 until 12) canvas.drawText(s.monthsShort[mo], art.x.toFloat(), (plot.y + (mo + 0.5) * ch + 6 * u).toFloat(), axisPaint)
    axisPaint.textAlign = Paint.Align.CENTER
    listOf(0, 6, 12, 18).forEach { h -> canvas.drawText(h.toString().padStart(2, '0'), (plot.x + (h + 0.5) * cw).toFloat(), (art.bottom - 4 * u).toFloat(), axisPaint) }
    if (labelE > 0) {
      val px = plot.x + (r.peakHour + 0.5) * cw
      val py = plot.y + (r.peakMonth - 1 + 0.5) * ch
      val tri = Path().apply {
        moveTo(px.toFloat(), (py - 9 * u).toFloat())
        lineTo((px + 8 * u).toFloat(), (py + 6 * u).toFloat())
        lineTo((px - 8 * u).toFloat(), (py + 6 * u).toFloat())
        close()
      }
      canvas.drawPath(tri, fill(withAlpha(ink, labelE)))
      val label = s.t("relief.peak", "bpm" to r.peakBpm, "month" to month(r.peakMonth).uppercase(), "hour" to r.peakHour)
      val paint = mono(20.0, withAlpha(ink, labelE))
      val tw = paint.measureText(label)
      val lx = (px - tw / 2).coerceIn(plot.x, plot.right - tw)
      val ly = if (py - 40 * u > plot.y) py - 30 * u else py + 40 * u
      canvas.drawLine(px.toFloat(), (py - 10 * u).toFloat(), px.toFloat(), (ly + 6 * u).toFloat(), stroke(withAlpha(ink, 0.7 * labelE), 1.0 * u))
      val bgRect = RectF((lx - 6 * u).toFloat(), (ly - 20 * u).toFloat(), (lx + tw + 6 * u).toFloat(), (ly + 8 * u).toFloat())
      canvas.drawRect(bgRect, fill(withAlpha(bg, 0.8 * labelE)))
      canvas.drawText(label, lx.toFloat(), ly.toFloat(), paint)
    }
  }

  // ================================================================== 13 Die Fünf

  /**
   * Die Fünf opens with the guess, before anything is revealed: when the Ohrwurm (which reveals #1
   * with the result) is on show, step 0 is the guess board and steps 1..n−1 count down #n … #2.
   * Without it nothing could answer the guess, so steps 0..n−1 simply count down #n … #1.
   */
  private fun fuenfHasGuess(): Boolean = m.ohrwurm != null

  private fun fuenfGuessBoard(step: Int): Boolean = G.fuenfIsGuessBoard(fuenfHasGuess(), step)

  /** Entry shown at countdown step [step] (never the guess board). */
  private fun fuenfEntryAt(f: WxDieFuenf, step: Int): WxFiveEntry {
    val rank = try {
      G.fuenfRankAtStep(f.entries.size, fuenfHasGuess(), step)
    } catch (e: IllegalArgumentException) {
      throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.options.step: ${e.message}")
    }
    return f.entries[rank - 1]
  }

  private fun fuenfStep(): Int {
    val f = m.dieFuenf ?: throw IllegalStateException("wrapped.die_fuenf: payload missing")
    val step = o.step ?: throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.options.step: required for die_fuenf")
    if (step > f.entries.size - 1) throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.options.step: $step exceeds ${f.entries.size - 1}")
    return step
  }

  private fun fuenfText(): ExhibitText {
    val f = m.dieFuenf ?: throw IllegalStateException("wrapped.die_fuenf: payload missing")
    val step = fuenfStep()
    val count = f.entries.size
    val material = s.t("fuenf.material", "n" to count, "plays" to n(f.entries.sumOf { it.plays }))
    val masse = s.t("fuenf.masse", "n" to count)
    if (fuenfGuessBoard(step)) {
      val t1 = s.t("fuenf.guessTitle")
      val t2 = s.t("fuenf.guessSub")
      return ExhibitText(
        items = listOf(TItem(TKind.TITLE, t1, 0.3, 0.6, stagger = true), TItem(TKind.LEAD, t2, 0.5, 0.8)),
        material = material, masse = masse, footnotes = emptyList(), werkschildFrom = 0.8,
        alt = altFor("die_fuenf", t1, t2),
      )
    }
    val entry = fuenfEntryAt(f, step)
    val track = m.track(entry.track)
    val heading = if (o.abstrakt) s.t("title.die_fuenf") else track.title
    val since = date(entry.firstLocal.substring(0, 10))
    val stats = if (o.zahlen) s.tn("fuenf.stats", entry.plays, "plays" to n(entry.plays), "dur" to dur(entry.sec), "date" to since) else s.t("fuenf.statsNoCount", "date" to since)
    val lines = buildList {
      add(TItem(TKind.LINE, stats, 0.8, 1.0))
      if (o.zahlen) add(TItem(TKind.MONO, s.t("fuenf.binge", "n" to entry.binge.plays, "date" to date(entry.binge.date)).uppercase(), 0.85, 1.0))
    }
    return ExhibitText(
      items = listOf(TItem(TKind.TITLE, heading, 0.75, 0.9)) + listOfNotNull(if (o.abstrakt) null else TItem(TKind.LEAD, track.artist, 0.78, 0.95)) + lines,
      material = material, masse = masse, footnotes = emptyList(), werkschildFrom = 0.85,
      alt = altFor("die_fuenf", s.t("fuenf.rank", "rank" to entry.rank), if (o.abstrakt) null else "„${track.title}“, ${track.artist}.", stats),
    )
  }

  private fun paintFuenf(canvas: Canvas, art: WRect, p: Double) {
    val f = m.dieFuenf ?: throw IllegalStateException("wrapped.die_fuenf: payload missing")
    val step = fuenfStep()
    if (fuenfGuessBoard(step)) {
      paintGuessBoard(canvas, art, p, f)
      return
    }
    val entry = fuenfEntryAt(f, step)
    val track = m.track(entry.track)
    val rd = 0.40 * min(art.w, art.h)
    val cx = art.cx
    val cy = art.cy
    canvas.drawCircle(cx.toFloat(), cy.toFloat(), rd.toFloat(), fill(withAlpha(ink, 0.06)))
    val diy = m.totals.daysInYear
    val groove = G.layer(p, 0.0, 0.5)
    val path = Path()
    val steps = (diy * 2 * groove).toInt()
    for (k in 0..steps) {
      val d = k / 2.0
      val r = G.grooveRadius(d, diy, rd)
      val a = G.grooveAngle(d, diy)
      val x = (cx + r * cos(a)).toFloat()
      val y = (cy + r * sin(a)).toFloat()
      if (k == 0) path.moveTo(x, y) else path.lineTo(x, y)
    }
    canvas.drawPath(path, stroke(withAlpha(muted, 0.4), 1.0 * u))
    val notch = stroke(col(pigmentHex(track.pigment)), 2.0 * u, Paint.Cap.ROUND)
    for (i in entry.daily.indices step 2) {
      val day = entry.daily[i]
      if (day > groove * diy) break
      val plays = entry.daily[i + 1]
      val r = G.grooveRadius(day.toDouble(), diy, rd)
      val a = G.grooveAngle(day.toDouble(), diy)
      val len = G.notchLength(plays, rd)
      canvas.drawLine((cx + (r - len / 2) * cos(a)).toFloat(), (cy + (r - len / 2) * sin(a)).toFloat(), (cx + (r + len / 2) * cos(a)).toFloat(), (cy + (r + len / 2) * sin(a)).toFloat(), notch)
    }
    val develop = G.layer(p, 0.3, 0.7)
    if (develop > 0) {
      val c = RectF((cx - rd / 2).toFloat(), (cy - rd / 2).toFloat(), (cx + rd / 2).toFloat(), (cy + rd / 2).toFloat())
      drawImage(canvas, track.cover, c, ImgKind.COVER, track.title, track.pigment, min(1.0, develop * 2))
      canvas.drawRect(c, fill(Color.argb((Math.pow(1 - develop, 1.6) * 255).roundToInt(), 255, 255, 255)))
    }
    val land = G.layer(p, 0.7, 0.8)
    if (land > 0) {
      val scale = 1.15 - 0.15 * G.settle(land)
      val numeral = s.t("fuenf.rank", "rank" to entry.rank)
      val paint = tp(WrappedTypefaces.display, sz(240.0), withAlpha(ink, min(1.0, land * 2)), -0.04f, tnum = true)
      canvas.save()
      canvas.scale(scale.toFloat(), scale.toFloat(), art.x.toFloat(), art.y.toFloat())
      canvas.drawText(numeral, art.x.toFloat(), (art.y + paint.textSize * 0.8).toFloat(), paint)
      canvas.restore()
    }
  }

  private fun paintGuessBoard(canvas: Canvas, art: WRect, p: Double, f: WxDieFuenf) {
    val rects = G.guessCandidateRects(art, u)
    val labels = listOf("A", "B", "C")
    f.guessRanks.forEachIndexed { i, rank ->
      val entry = f.entries[rank - 1]
      val track = m.track(entry.track)
      val r = rects[i]
      val appear = G.settle(G.layer(p, i * 0.12, i * 0.12 + 0.35))
      if (appear <= 0) return@forEachIndexed
      val dst = RectF(r.x.toFloat(), (r.y + (1 - appear) * 24 * u).toFloat(), r.right.toFloat(), (r.bottom + (1 - appear) * 24 * u).toFloat())
      val bitmap = if (o.abstrakt) null else track.cover?.let { attemptedImages += it; images.get(it) }
      if (bitmap != null) {
        val side = min(bitmap.width, bitmap.height)
        val crop = Bitmap.createBitmap(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side)
        val tiny = Bitmap.createScaledBitmap(crop, 16, 16, true)
        canvas.drawBitmap(tiny, null, dst, Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).apply { alpha = (255 * appear).roundToInt() })
        if (crop !== bitmap) crop.recycle()
        tiny.recycle()
      } else {
        drawImage(canvas, if (o.abstrakt) null else track.cover, dst, ImgKind.COVER, track.title, track.pigment, appear)
      }
      canvas.drawRect(dst, stroke(withAlpha(ink, 0.5 * appear), 2.0 * u))
      val q = tp(WrappedTypefaces.display, (dst.height() * 0.5f), withAlpha(Color.WHITE, 0.9 * appear)).apply { textAlign = Paint.Align.CENTER }
      canvas.drawText("?", dst.centerX(), dst.centerY() + q.textSize * 0.35f, q)
      val lp = mono(32.0, withAlpha(ink, appear)).apply { textAlign = Paint.Align.CENTER }
      canvas.drawText(labels[i], dst.centerX(), dst.bottom + (48 * u).toFloat(), lp)
    }
  }

  // ================================================================== 14 Ohrwurm

  private fun ohrwurmText(): ExhibitText {
    val ow = m.ohrwurm ?: throw IllegalStateException("wrapped.ohrwurm: payload missing")
    val track = m.track(ow.track)
    val eyebrow = when (o.guessResult ?: "none") {
      "correct" -> s.t("ohrwurm.eyebrowCorrect")
      "wrong" -> {
        val guessedTrack = o.guessedTrack
          ?: throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.options.guessedTrack: required when guessResult is wrong")
        if (o.abstrakt) {
          s.t("ohrwurm.eyebrowNone")
        } else {
          val f = m.dieFuenf ?: throw IllegalStateException("wrapped.die_fuenf: payload missing, but a guess was made")
          val entry = f.entries.firstOrNull { it.track == guessedTrack }
            ?: throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.options.guessedTrack: $guessedTrack is not in Die Fünf")
          s.t("ohrwurm.eyebrowWrong", "guessed" to m.track(guessedTrack).title.uppercase(), "rank" to entry.rank)
        }
      }
      else -> s.t("ohrwurm.eyebrowNone")
    }
    val heading = if (o.abstrakt) s.t("title.ohrwurm") else s.t("ohrwurm.title", "title" to track.title)
    val lead = if (o.abstrakt) null else s.t("ohrwurm.lead", "artist" to track.artist, "plays" to n(ow.plays))
    val facts = buildList {
      if (o.zahlen) add(s.tn("ohrwurm.factOpener", ow.sessionOpenerDays, "n" to n(ow.sessionOpenerDays)))
      add(s.t("ohrwurm.factHour", "h" to ow.topHour))
      if (o.zahlen) add(s.t("ohrwurm.factOutplayed", "k" to n(ow.outplayedArtists)))
    }
    return ExhibitText(
      items = listOf(TItem(TKind.EYEBROW, eyebrow, 0.2, 0.4), TItem(TKind.TITLE, heading, 0.25, 0.45)) +
        listOfNotNull(lead?.let { TItem(TKind.LEAD, it, 0.3, 0.5) }) + facts.map { TItem(TKind.LINE, it, 0.85, 1.0) },
      material = s.tn("ohrwurm.material", ow.daysPlayed, "plays" to n(ow.plays), "days" to n(ow.daysPlayed)),
      masse = s.t("ohrwurm.masse", "days" to m.totals.daysInYear),
      footnotes = emptyList(),
      werkschildFrom = 0.88,
      alt = altFor("ohrwurm", eyebrow + ".", if (o.zahlen) "${n(ow.plays)} Plays." else null, heading, lead, *facts.toTypedArray()),
    )
  }

  private fun paintOhrwurm(canvas: Canvas, art: WRect, p: Double) {
    val ow = m.ohrwurm ?: throw IllegalStateException("wrapped.ohrwurm: payload missing")
    val track = m.track(ow.track)
    val side = 0.36 * min(art.w, art.h)
    val e = G.layer(p, 0.0, 0.35)
    val coverRect = RectF(art.x.toFloat(), art.y.toFloat(), (art.x + side).toFloat(), (art.y + side).toFloat())
    drawImage(canvas, track.cover, coverRect, ImgKind.COVER, track.title, track.pigment, min(1.0, e * 2))
    canvas.drawRect(coverRect, stroke(withAlpha(ink, 0.4 * e), 1.5 * u))
    // Knockout numeral filled with the cover.
    val numeralWidth = art.w - side - 28 * u
    val full = if (o.zahlen) n(ow.plays) else s.t("title.ohrwurm")
    val shown = if (o.zahlen) n((ow.plays * G.settle(e)).roundToLong()) else full
    val face = if (o.zahlen) WrappedTypefaces.display else WrappedTypefaces.title
    val size = fitSingle(full, face, if (o.zahlen) 300.0 else 104.0, if (o.zahlen) 120.0 else 40.0, numeralWidth, -0.04f)
    val paint = tp(face, size, ink, -0.04f, tnum = true)
    val bitmap = if (o.abstrakt) null else track.cover?.let { attemptedImages += it; images.get(it) }
    val nx = (art.x + side + 28 * u).toFloat()
    val baseline = (art.y + side * 0.5 + size * 0.36).toFloat()
    if (bitmap != null) {
      val shader = BitmapShader(bitmap, Shader.TileMode.MIRROR, Shader.TileMode.MIRROR)
      val textW = paint.measureText(full)
      val scale = max(textW / bitmap.width, size / bitmap.height)
      shader.setLocalMatrix(Matrix().apply {
        setScale(scale, scale)
        postTranslate(nx, baseline - size)
      })
      paint.shader = shader
    } else {
      paint.color = pigmentText(track.pigment.coerceAtMost(4).takeIf { track.pigment != 5 } ?: 0)
    }
    paint.alpha = (255 * min(1.0, e * 2)).roundToInt()
    canvas.drawText(shown, nx, baseline, paint)
    // Lebenslinie.
    val y0 = art.y + 0.72 * art.h
    val diy = m.totals.daysInYear
    val dx = art.w / diy
    val maxPlays = (1 until ow.daily.size step 2).maxOfOrNull { ow.daily[it] }?.coerceAtLeast(1) ?: 1
    val pen = G.layer(p, 0.3, 0.85)
    val penX = art.x + pen * art.w
    val linePath = Path().apply { moveTo(art.x.toFloat(), y0.toFloat()) }
    for (i in ow.daily.indices step 2) {
      val d = ow.daily[i]
      val x = art.x + art.w * (d + 0.5) / diy
      val amp = ow.daily[i + 1].toDouble() / maxPlays * 0.22 * art.h
      linePath.lineTo((x - 0.4 * dx).toFloat(), y0.toFloat())
      linePath.lineTo(x.toFloat(), (y0 - amp).toFloat())
      linePath.lineTo((x + 0.4 * dx).toFloat(), y0.toFloat())
    }
    linePath.lineTo(art.right.toFloat(), y0.toFloat())
    val lineColor = if (track.pigment in 0..4) pigmentText(track.pigment) else ink
    if (pen > 0) {
      canvas.save()
      canvas.clipRect(art.x.toFloat(), art.y.toFloat(), penX.toFloat(), art.bottom.toFloat())
      canvas.drawPath(linePath, stroke(lineColor, 3.0 * u, Paint.Cap.ROUND).apply { strokeJoin = Paint.Join.ROUND })
      canvas.restore()
      if (pen < 1) canvas.drawCircle(penX.toFloat(), y0.toFloat(), (5 * u).toFloat(), fill(lineColor))
    }
    // Annotations drop as the pen passes.
    if (pen <= 0) return
    val anns = buildList {
      val firstDay = dayIndexOf(ow.firstInYearLocal)
      val metDate = date(ow.firstEverLocal.substring(0, 10)).uppercase()
      add(firstDay to s.t("ohrwurm.met", "date" to metDate, "time" to F.time(ow.firstEverLocal)))
      add(dayIndexOf(ow.peakWeekStart) to if (o.zahlen) s.t("ohrwurm.peak", "date" to date(ow.peakWeekStart).uppercase(), "plays" to n(ow.peakWeekPlays)) else s.t("ohrwurm.peak", "date" to date(ow.peakWeekStart).uppercase(), "plays" to "—"))
      if (ow.longestPauseDays != null && ow.longestPauseStart != null && o.zahlen) add(dayIndexOf(ow.longestPauseStart) to s.tn("ohrwurm.pause", ow.longestPauseDays, "days" to n(ow.longestPauseDays)))
      add(dayIndexOf(ow.lastInYearLocal) to s.t("ohrwurm.last", "date" to date(ow.lastInYearLocal.substring(0, 10)).uppercase()))
    }.sortedBy { it.first }
    val labelPaint = mono(20.0, ink)
    val rowEnds = DoubleArray(4) { Double.NEGATIVE_INFINITY }
    anns.forEach { (day, label) ->
      val x = art.x + art.w * (day + 0.5) / diy
      if (x > penX) return@forEach
      val local = G.clamp01((penX - x) / (0.06 * art.w))
      val tw = labelPaint.measureText(label).toDouble()
      val lx = x.coerceAtMost(art.right - tw)
      val row = (0 until 4).firstOrNull { rowEnds[it] < lx - 10 * u } ?: 3
      rowEnds[row] = lx + tw
      val ly = y0 + 40 * u + row * 30 * u + (1 - G.settle(local)) * -12 * u
      canvas.drawLine(x.toFloat(), (y0 + 4 * u).toFloat(), x.toFloat(), (ly - 20 * u).toFloat(), stroke(withAlpha(ink, 0.5 * local), 1.0 * u))
      labelPaint.alpha = (230 * local).roundToInt()
      canvas.drawText(label, lx.toFloat(), ly.toFloat(), labelPaint)
    }
  }

  // ================================================================== 15 Selbstporträt

  private fun selbstText(): ExhibitText {
    val sp = m.selbstportraet ?: throw IllegalStateException("wrapped.selbstportraet: payload missing")
    val name = if (de) sp.archetype.nameDe else sp.archetype.nameEn
    val meaning = if (de) sp.archetype.meaningDe else sp.archetype.meaningEn
    val between = s.t("selbst.between", "a" to name.uppercase(), "b" to (if (de) sp.neighbourDe else sp.neighbourEn).uppercase())
    val traits = sp.traits.map { if (de) it.textDe else it.textEn }
    return ExhibitText(
      items = listOf(
        TItem(TKind.EYEBROW, s.t("selbst.eyebrow", "year" to m.year), 0.72, 0.85),
        TItem(TKind.TITLE, name, 0.75, 0.92, stagger = true),
        TItem(TKind.LEAD, meaning, 0.85, 0.97),
        TItem(TKind.MONO, between, 0.88, 1.0),
      ) + traits.map { TItem(TKind.LINE, it, 0.9, 1.0) },
      material = s.t("selbst.material"),
      masse = s.t("selbst.masse"),
      footnotes = emptyList(),
      werkschildFrom = 0.9,
      alt = altFor("selbstportraet", "$name.", meaning, *traits.toTypedArray()),
    )
  }

  private fun paintSelbst(canvas: Canvas, art: WRect, p: Double) {
    val sp = m.selbstportraet ?: throw IllegalStateException("wrapped.selbstportraet: payload missing")
    val radius = 0.40 * min(art.w, art.h)
    val cx = art.cx
    val cy = art.cy
    val axisR = sp.axes.map { G.axisRadius(it.value, radius) }
    val labelPaint = mono(20.0, ink).apply { textAlign = Paint.Align.CENTER }
    val valuePaint = mono(18.0, muted).apply { textAlign = Paint.Align.CENTER }
    sp.axes.forEachIndexed { k, axis ->
      val e = G.settle(G.layer(p, 0.1 + 0.08 * k, 0.18 + 0.08 * k))
      if (e <= 0) return@forEachIndexed
      val a = G.axisAngle(k)
      val spoke = stroke(withAlpha(muted, 0.45), 1.0 * u).apply {
        if (axis.value == null) pathEffect = DashPathEffect(floatArrayOf((6 * u).toFloat(), (6 * u).toFloat()), 0f)
      }
      canvas.drawLine(cx.toFloat(), cy.toFloat(), (cx + radius * e * cos(a)).toFloat(), (cy + radius * e * sin(a)).toFloat(), spoke)
      val r = axisR[k] * e
      canvas.drawCircle((cx + r * cos(a)).toFloat(), (cy + r * sin(a)).toFloat(), (4 * u).toFloat(), fill(withAlpha(ink, e)))
      val lx = cx + 1.12 * radius * cos(a)
      val ly = cy + 1.12 * radius * sin(a)
      labelPaint.alpha = (255 * e).roundToInt()
      valuePaint.alpha = (255 * e).roundToInt()
      canvas.drawText(s.t("selbst.axis.${axis.axis}"), lx.toFloat(), ly.toFloat(), labelPaint)
      val value = if (axis.value == null) s.t("selbst.notMeasured") else (if (de) axis.rawLabelDe else axis.rawLabelEn).uppercase()
      canvas.drawText(value, lx.toFloat(), (ly + 24 * u).toFloat(), valuePaint)
    }
    val contour = stroke(Color.WHITE, 1.6 * u)
    for (j in 0 until 40) {
      val e = G.clamp01((p - (0.45 + 0.01 * j)) / 0.04)
      if (e <= 0) continue
      val pts = (0 until 6).map { k ->
        val r = G.contourRadius(axisR[k], j, k, m.seed, radius)
        val a = G.axisAngle(k)
        WPoint(cx + r * cos(a), cy + r * sin(a))
      }
      val closed = pts + pts.take(3)
      val path = Path()
      val pieces = G.catmullRom(listOf(pts.last()) + closed).drop(1).take(6)
      path.moveTo(pieces[0].p0.x.toFloat(), pieces[0].p0.y.toFloat())
      pieces.forEach { c -> path.cubicTo(c.c1.x.toFloat(), c.c1.y.toFloat(), c.c2.x.toFloat(), c.c2.y.toFloat(), c.p1.x.toFloat(), c.p1.y.toFloat()) }
      path.close()
      contour.color = pigment(j / 8, 0.85 * e)
      canvas.drawPath(path, contour)
    }
  }

  // ================================================================== 16 Finissage

  private fun catalogValue(id: String): String {
    if (o.abstrakt && id in setOf("erster_ton", "fluss", "plattenregal", "salon", "ohrwurm")) return s.t("cat.abstract")
    return when (id) {
      "vernissage" -> if (o.zahlen) s.tn("cat.vernissage", m.totals.playCount, "plays" to n(m.totals.playCount)) else s.t("cat.vernissageNoCount")
      "erster_ton" -> s.t("cat.erster_ton", "title" to title(m.ersterTon.first.track).uppercase())
      "pigment" -> s.t("cat.pigment", "name" to pigmentName(0).uppercase())
      "bohrkern" -> if (o.zahlen) s.t("cat.bohrkern", "hours" to F.hours(m.totals.listeningSec, o.locale)) else s.t("cat.bohrkernNoCount", "pct" to if (m.totals.totalDays > 0) m.totals.activeDays * 100 / m.totals.totalDays else 0)
      "jahresuhr" -> s.t("cat.jahresuhr", "hour" to m.jahresuhr!!.peakHour)
      "webteppich" -> m.streaks.longest?.let { s.tn("cat.webteppich", it.days, "days" to n(it.days)) }
        ?: throw IllegalStateException("wrapped.webteppich: on show without a longest streak")
      "fries" -> s.t("cat.fries", "month" to month(m.fries!!.busiestMonth).uppercase())
      "fluss" -> s.t("cat.fluss", "artist" to m.artist(m.fluss!!.loyalArtist).name.uppercase())
      "sternbild" -> s.t("cat.sternbild", "n" to n(m.sternbild!!.uniqueArtists))
      "plattenregal" -> s.t("cat.plattenregal", "album" to m.plattenregal!!.albums[0].title.uppercase())
      "salon" -> s.t("cat.salon", "artist" to m.artist(m.salon!!.artists[0].artist).name.uppercase())
      "relief" -> s.t("cat.relief", "bpm" to m.relief!!.medianBpm)
      "die_fuenf" -> s.t("cat.die_fuenf", "n" to m.dieFuenf!!.entries.size)
      "ohrwurm" -> s.t("cat.ohrwurm", "title" to title(m.ohrwurm!!.track).uppercase())
      "selbstportraet" -> s.t("cat.selbstportraet", "name" to m.selbstportraet!!.archetype.let { if (de) it.nameDe else it.nameEn }.uppercase())
      else -> throw IllegalArgumentException("wrapped.finissage: no catalog line for $id")
    }
  }

  private fun finissageText(art: WRect): ExhibitText {
    val last = m.finissageLast
    val lastDate = date(last.date).uppercase()
    val time = F.time(last.atLocal)
    val lastLine = when {
      o.abstrakt && m.vorpremiere -> s.t("finissage.lastAbstract", "date" to lastDate, "time" to time)
      o.abstrakt -> s.t("finissage.lastPastAbstract", "date" to lastDate, "time" to time)
      m.vorpremiere -> s.t("finissage.last", "date" to lastDate, "time" to time, "title" to title(last.track).uppercase())
      else -> s.t("finissage.lastPast", "date" to lastDate, "time" to time, "title" to title(last.track).uppercase())
    }
    val d = m.diagnostics
    val note = buildList {
      add(s.t("finissage.noteStand", "cutoff" to "${date(d.cutoffLocal.substring(0, 10)).uppercase()} ${F.time(d.cutoffLocal)}", "tz" to d.tz))
      val stride = vernissageStride()
      if (m.vernissage.sampled || stride > 1) {
        val drawn = (m.vernissage.pointCount + stride - 1) / stride
        add(s.t("finissage.noteSampling", "ppp" to F.oneDecimal(m.totals.playCount.toDouble() / max(1, drawn), o.locale)))
      }
      add(s.t("finissage.noteTempo", "pct" to d.bpmCoveragePct))
      if (m.tempo.source == "default") add(s.t("finissage.noteTaktDefault"))
      val failed = listOf(
        "count.coversCaps" to d.coversFailed.size,
        "count.portraitsCaps" to d.artistPicturesFailed.size,
        "count.albumsCaps" to d.albumMetaFailed.size,
      ).filter { it.second > 0 }.map { (key, count) -> s.tn(key, count, "n" to n(count)) }
      if (failed.isNotEmpty()) add(s.t("finissage.noteFailures", "parts" to failed.joinToString(", ")))
      add(s.t("finissage.noteDuration"))
    }.joinToString(" ")
    return ExhibitText(
      items = listOf(
        TItem(TKind.EYEBROW, s.t("finissage.eyebrow"), 0.3, 0.5),
        TItem(TKind.TITLE, s.t("finissage.title", "year" to m.year), 0.3, 0.55, stagger = true),
        TItem(TKind.MONO, edition(), 0.35, 0.55),
      ),
      material = s.t("finissage.material", "n" to m.availableCount),
      masse = s.t("finissage.masse"),
      footnotes = emptyList(),
      werkschildFrom = 2.0,
      alt = altFor("finissage", s.t("finissage.title", "year" to m.year) + ".", edition() + ".", lastLine),
    ).also { finissageExtras = Triple(lastLine, note, art) }
  }

  private var finissageExtras: Triple<String, String, WRect>? = null

  private fun paintFinissage(canvas: Canvas, art: WRect, p: Double) {
    val e = G.layer(p, 0.0, 0.4)
    val spiralBox = WRect(art.x, art.y, art.w, art.h - 44 * u)
    paintSignatur(canvas, spiralBox, 1.0, e, labels = false)
    // Pigment legend under the spiral.
    val legendPaint = mono(18.0, withAlpha(ink, 0.8 * e))
    val chip = 16 * u
    var x = art.x
    m.palette.pigments.forEachIndexed { idx, pig ->
      canvas.drawRect(x.toFloat(), (art.bottom - chip - 8 * u).toFloat(), (x + chip).toFloat(), (art.bottom - 8 * u).toFloat(), fill(pigment(idx, e)))
      val label = "${pigmentName(idx).uppercase()} ${pig.sharePct}%"
      canvas.drawText(label, (x + chip + 8 * u).toFloat(), (art.bottom - 10 * u).toFloat(), legendPaint)
      x += chip + 8 * u + legendPaint.measureText(label) + 22 * u
    }
  }

  /** Catalog, post-credit line and honesty note below the title (drawn on the text layer). */
  private fun paintFinissageCatalog(canvas: Canvas, art: WRect, p: Double, titleBottom: Double) {
    val (lastLine, note, _) = finissageExtras ?: return
    val ids = WRAPPED_EXHIBIT_IDS.filter { it != "finissage" }
    val width = box.w
    val lineH = 30 * u
    val paint = mono(21.0, ink)
    val dots = mono(21.0, withAlpha(muted, 0.6))
    var y = titleBottom + 30 * u
    ids.forEachIndexed { i, id ->
      val local = G.layer(p, 0.35 + 0.035 * i, 0.35 + 0.035 * i + 0.06)
      if (local <= 0) {
        y += lineH
        return@forEachIndexed
      }
      val state = m.state(id)
      val label = "${state.number.toString().padStart(2, '0')} ${s.t("catLabel.$id")}"
      val value = if (state.available) {
        catalogValue(id)
      } else {
        val detail = checkNotNull(if (de) state.detailDe else state.detailEn) { "wrapped.exhibits.$id: unavailable without detail" }
        s.t("finissage.restoration", "detail" to detail.uppercase())
      }
      paint.alpha = (255 * local).roundToInt()
      dots.alpha = (150 * local).roundToInt()
      val labelW = paint.measureText(label)
      val maxValueW = width - labelW - 40 * u
      val valueText = ellipsize(value, paint, maxValueW)
      val valueW = paint.measureText(valueText)
      canvas.drawText(typeOn(label, local * 1.5), box.x.toFloat(), y.toFloat(), paint)
      val dotStart = box.x + labelW + 10 * u
      val dotEnd = box.right - valueW - 10 * u
      if (dotEnd > dotStart) {
        val dotCount = ((dotEnd - dotStart) / (paint.measureText(".") + 0.5)).toInt()
        canvas.drawText(".".repeat(max(0, dotCount)), dotStart.toFloat(), y.toFloat(), dots)
      }
      paint.textAlign = Paint.Align.RIGHT
      paint.color = if (state.available) ink else muted
      paint.alpha = (255 * local).roundToInt()
      canvas.drawText(valueText, box.right.toFloat(), y.toFloat(), paint)
      paint.textAlign = Paint.Align.LEFT
      paint.color = ink
      y += lineH
    }
    val tail = G.layer(p, 0.85, 1.0)
    if (tail <= 0) return
    y += 18 * u
    val lastPaint = mono(22.0, withAlpha(ink, tail))
    val lastLayout = layout(lastLine, lastPaint, width, 1.25f, 2)
    canvas.save()
    canvas.translate(box.x.toFloat(), (y - 20 * u).toFloat())
    lastLayout.draw(canvas)
    canvas.restore()
    y += lastLayout.height + 18 * u
    val notePaint = mono(18.0, withAlpha(muted, tail))
    val noteLayout = layout(note, notePaint, width * 0.78, 1.3f, 4)
    canvas.save()
    canvas.translate(box.x.toFloat(), (y - 16 * u).toFloat())
    noteLayout.draw(canvas)
    canvas.restore()
  }

  // ================================================================== Hall interstitials

  private fun paintSaal(canvas: Canvas, id: String, p: Double, layer: WrappedLayer) {
    val numbers = m.exhibits.filter { it.available && it.hall == id }.map { it.number }
    if (numbers.isEmpty()) throw LoggeRythmWrappedException("wrapped-exhibit-unavailable", "wrapped.$id: hall has no available exhibit")
    if (layer != WrappedLayer.TEXT) canvas.drawColor(bg)
    if (layer == WrappedLayer.ART) return
    paintChrome(canvas, id)
    val full = s.t("saal.$id")
    val parts = full.split(" · ")
    val letters = G.layer(p, 0.0, 0.6)
    var y = H / 2 - (parts.size - 1) * 80 * u
    parts.forEach { part ->
      val size = fitSingle(part, WrappedTypefaces.display, 160.0, 72.0, box.w, -0.04f)
      val paint = tp(WrappedTypefaces.display, size, ink, -0.04f)
      val w = paint.measureText(part)
      drawStaggered(canvas, part, ((W - w) / 2).toFloat(), (y + size * 0.35).toFloat(), paint, letters)
      y += size * 1.05
    }
    val range = if (numbers.size == 1) {
      s.t("saal.single", "a" to numbers[0].toString().padStart(2, '0'))
    } else {
      s.t("saal.range", "a" to numbers.first().toString().padStart(2, '0'), "b" to numbers.last().toString().padStart(2, '0'))
    }
    val monoE = G.settle(G.layer(p, 0.5, 1.0))
    val paint = mono(32.0, withAlpha(muted, monoE)).apply { textAlign = Paint.Align.CENTER }
    canvas.drawText(range, (W / 2).toFloat(), (y + 30 * u + (1 - monoE) * 12 * u).toFloat(), paint)
    alt = s.t("chrome.altSaal", "hall" to full, "range" to range)
  }

  // ================================================================== dispatch

  private fun paintArt(canvas: Canvas, id: String, art: WRect, p: Double) {
    when (id) {
      "vernissage" -> paintSignatur(canvas, art, G.layer(p, 0.0, 0.7), 1.0, labels = true)
      "erster_ton" -> paintErsterTon(canvas, art, p)
      "pigment" -> paintPigment(canvas, art, p)
      "bohrkern" -> paintBohrkern(canvas, art, p)
      "jahresuhr" -> paintJahresuhr(canvas, art, p)
      "webteppich" -> paintWebteppich(canvas, art, p)
      "fries" -> paintFries(canvas, art, p)
      "fluss" -> paintFluss(canvas, art, p)
      "sternbild" -> paintSternbild(canvas, art, p)
      "plattenregal" -> paintRegal(canvas, art, p)
      "salon" -> paintSalon(canvas, art, p)
      "relief" -> paintRelief(canvas, art, p)
      "die_fuenf" -> paintFuenf(canvas, art, p)
      "ohrwurm" -> paintOhrwurm(canvas, art, p)
      "selbstportraet" -> paintSelbst(canvas, art, p)
      "finissage" -> paintFinissage(canvas, art, p)
      else -> throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.exhibit: unknown exhibit $id")
    }
  }

  /** Finissage draws its catalog under the title block; called after [paintTextBlock]. */
  private fun paintFinissageTail(canvas: Canvas, p: Double, layer: WrappedLayer) {
    if (layer == WrappedLayer.ART) return
    val art = artBox("finissage")
    val items = textFor("finissage", art).items
    val heights = measureItems(items, box.w, 1.0)
    val titleBottom = art.bottom + 40 * u + heights.sumOf { it.second }
    paintFinissageCatalog(canvas, art, p, titleBottom)
  }
}
