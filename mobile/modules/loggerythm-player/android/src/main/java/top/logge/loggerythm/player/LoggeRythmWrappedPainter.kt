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
  /** Colour override (pigment text colour for the Pigment title). */
  val color: Int? = null,
)

/**
 * Copy of one exhibit (plan R1): eyebrow → one big numeral or title → one lead sentence → at most
 * two notes. [legend] is the one- or two-line key under the art; [material]/[masse] only feed the
 * optional Museumsschild.
 */
private class ExhibitText(
  val items: List<TItem>,
  val material: String,
  val masse: String,
  val footnotes: List<String>,
  val werkschildFrom: Double,
  val alt: String,
  val legend: String? = null,
) {
  init {
    val notes = items.count { it.kind == TKind.LINE }
    require(notes <= 3) { "wrapped.text: $notes notes (one lead and at most two notes plus the guess result)" }
  }
}

/**
 * Paints one Hörjahr frame (spec §4–§5) onto a software [Canvas]. The art, the type and the
 * chrome (passe-partout, header, plate or Museumsschild, pigment chips) are all drawn here so story
 * frames and posters are identical. Images that cannot be loaded are drawn as a visible grisaille
 * square with „KEIN COVER“/„KEIN BILD“ and named in a footnote (or the Finissage small print).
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

  /** Image URLs that were requested and could not be drawn during this paint, by kind (Finissage small print). */
  private val failedCoverUrls = LinkedHashSet<String>()
  private val failedPortraitUrls = LinkedHashSet<String>()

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
    if (layer != WrappedLayer.TEXT) {
      failedImageNames.clear()
      failedCoverUrls.clear()
      failedPortraitUrls.clear()
    }
    val pp = G.clamp01(p)
    val state = m.state(id)
    if (!state.available) {
      throw LoggeRythmWrappedException("wrapped-exhibit-unavailable", "wrapped.$id: exhibit is unavailable (${state.reason})")
    }
    if (id == "finissage") {
      paintFinissageFrame(canvas, pp, layer)
      return
    }
    val text = textFor(id)
    alt = text.alt
    val art = artBox(id, text)
    val legend = legendLines(text.legend, art)
    val artInner = WRect(art.x, art.y, art.w, art.h - legendHeight(legend.size))
    if (layer != WrappedLayer.TEXT) {
      canvas.drawColor(bg)
      paintArt(canvas, id, artInner, pp)
      paintLegend(canvas, legend, art, pp)
    }
    if (layer != WrappedLayer.ART) {
      paintChrome(canvas, id)
      paintTextBlock(canvas, text, art, pp)
      if (o.werkschild) paintWerkschild(canvas, id, text, pp) else paintPlate(canvas, id, text, pp)
    }
  }

  // ------------------------------------------------------------------ layout

  /** Footnote lines under the text block: the exhibit's own plus one naming failed images (max 2). */
  private fun footnoteLines(text: ExhibitText): List<String> = buildList {
    addAll(text.footnotes)
    if (failedImageNames.isNotEmpty()) {
      add(s.tn("werkschild.imagesFailed", failedImageNames.size, "n" to failedImageNames.size, "names" to failedImageNames.joinToString(", ").uppercase()))
    }
  }.take(2)

  /** Bottom of the text block T for [text] (plan R4: footnotes always drawn, plate or Museumsschild below). */
  private fun textBottom(text: ExhibitText): Double = G.textBottom(box, u, footnoteLines(text).size, o.werkschild)

  /** A per §4.1; shrunk on short formats so the text block keeps room for its numeral and lead. */
  private fun artBox(id: String, text: ExhibitText): WRect {
    val a = baseGrid.art
    val bottomLimit = G.textBottom(box, u, text.footnotes.size.coerceAtMost(2), o.werkschild)
    val needed = when (id) {
      "erster_ton", "ohrwurm" -> 260 * u
      else -> 320 * u
    }
    val available = bottomLimit - (a.bottom + 40 * u)
    if (available >= needed) return a
    val h = max(a.h * 0.55, a.h - (needed - available))
    return WRect(a.x, a.y, a.w, h)
  }

  private fun sz(base: Double): Float = max(base * u, o.minTextPx).toFloat()

  // ------------------------------------------------------------------ art legend (plan R5)

  private fun legendPaint(alpha: Double = 1.0) = tp(WrappedTypefaces.mono, sz(26.0), withAlpha(muted, alpha), 0.04f, tnum = true)

  /**
   * The legend wrapped into the art width at „ · “ boundaries (then words), at most two lines. A
   * legend that needs more throws: the copy is too long, it is never cut silently.
   */
  private fun legendLines(legend: String?, art: WRect): List<String> {
    if (legend == null) return emptyList()
    val paint = legendPaint()
    val width = art.w.toFloat()
    val lines = mutableListOf<String>()
    for (part in legend.split(" · ")) {
      val last = lines.lastOrNull()
      if (last != null && paint.measureText("$last · $part") <= width) {
        lines[lines.size - 1] = "$last · $part"
      } else if (paint.measureText(part) <= width) {
        lines += part
      } else {
        lines += wrapWords(part, paint, width)
      }
    }
    if (lines.size <= 2) return lines
    val words = wrapWords(legend, paint, width)
    if (words.size <= 2) return words
    throw LoggeRythmWrappedException("wrapped-legend-too-long", "wrapped.legend: „$legend“ needs ${words.size} lines (at most 2)")
  }

  private fun wrapWords(text: String, paint: TextPaint, width: Float): List<String> {
    val out = mutableListOf<String>()
    var line = ""
    for (word in G.wrapUnits(text)) {
      val next = if (line.isEmpty()) word else "$line $word"
      if (line.isNotEmpty() && paint.measureText(next) > width) {
        out += line
        line = word
      } else {
        line = next
      }
    }
    if (line.isNotEmpty()) out += line
    return out
  }

  /** Line pitch of the legend: 34u, more when the story minimum text size raises the font. */
  private fun legendPitch(): Double = max(34 * u, sz(26.0) * 1.3)

  /** Height the legend takes at the bottom of A (18u gap + lines); 0 without one. */
  private fun legendHeight(lines: Int): Double = if (lines == 0) 0.0 else G.legendHeight(lines, u) + lines * (legendPitch() - 34 * u)

  /** Draws the legend at the bottom of A; it fades in with the art over [0.5, 0.8]. */
  private fun paintLegend(canvas: Canvas, lines: List<String>, art: WRect, p: Double) {
    if (lines.isEmpty()) return
    val e = G.layer(p, 0.5, 0.8)
    if (e <= 0) return
    val paint = legendPaint(e)
    val pitch = legendPitch()
    lines.forEachIndexed { i, line ->
      val baseline = art.bottom - (lines.size - 1 - i) * pitch - 8 * u
      canvas.drawText(line, art.x.toFloat(), baseline.toFloat(), paint)
    }
  }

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

  /** A wrapped text block; a number never ends a line („34 Stunden“ stays together, see `G.wrapUnits`). */
  private fun layout(text: String, paint: TextPaint, width: Double, spacingMult: Float = 1.25f, maxLines: Int = Int.MAX_VALUE): StaticLayout =
    G.keepNumbersWithWords(text).let { glued -> StaticLayout.Builder.obtain(glued, 0, glued.length, paint, max(1, width.toInt())) }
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
      if (url != null) (if (kind == ImgKind.COVER) failedCoverUrls else failedPortraitUrls) += url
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

  private fun plateNumber(id: String): String = wrappedDisplayNumber(id).toString().padStart(2, '0')

  /** The optional Museumsschild (Druckstudio toggle, off by default): five mono lines under a rule. */
  private fun paintWerkschild(canvas: Canvas, id: String, text: ExhibitText, p: Double) {
    val e = G.settle(G.layer(p, text.werkschildFrom, 1.0))
    if (e <= 0.0) return
    val width = box.w * 0.62
    val top = werkschildTop
    canvas.drawLine(box.x.toFloat(), top.toFloat(), (box.x + width).toFloat(), top.toFloat(), stroke(withAlpha(muted, e), 2.0 * u))
    val paint = mono(28.0, withAlpha(ink, 0.9 * e))
    val material = if (o.zahlen) text.material else s.t("werkschild.materialHidden", "year" to m.year)
    val lines = listOf(
      s.t("werk.number", "nn" to plateNumber(id), "total" to WRAPPED_SHOWN_ORDER.size),
      s.t("title.$id").uppercase(),
      s.t("werkschild.material", "material" to material),
      s.t("werkschild.masse", "dimensions" to text.masse),
      s.t("werkschild.unikat", "unikat" to m.unikat, "year" to m.year),
    )
    lines.forEachIndexed { i, line ->
      canvas.drawText(ellipsize(line, paint, width), box.x.toFloat(), (top + 42 * u + i * 38 * u).toFloat(), paint)
    }
    paintFootnotes(canvas, text, e)
  }

  /** Story and plain posters: one muted line „04 · BOHRKERN“ on the wordmark baseline, footnotes above it. */
  private fun paintPlate(canvas: Canvas, id: String, text: ExhibitText, p: Double) {
    val e = G.settle(G.layer(p, 0.5, 0.9))
    if (e <= 0.0) return
    val paint = mono(24.0, withAlpha(muted, e))
    val plate = s.t("werk.plate", "nn" to plateNumber(id), "title" to s.t("title.$id").uppercase())
    canvas.drawText(ellipsize(plate, paint, box.w * 0.62), box.x.toFloat(), box.bottom.toFloat(), paint)
    paintFootnotes(canvas, text, e)
  }

  /** Footnotes (plan R4): always drawn when present, up to two lines above the plate or the Museumsschild rule. */
  private fun paintFootnotes(canvas: Canvas, text: ExhibitText, e: Double) {
    val notes = footnoteLines(text)
    if (notes.isEmpty()) return
    val width = box.w * 0.62
    val top = G.footnoteTop(box, u, notes.size, o.werkschild)
    val notePaint = mono(24.0, withAlpha(muted, e))
    notes.forEachIndexed { i, note ->
      canvas.drawText(ellipsize(note, notePaint, width), box.x.toFloat(), (top + (i + 1) * 32 * u - 8 * u).toFloat(), notePaint)
    }
  }

  // ------------------------------------------------------------------ text block T

  private fun paintTextBlock(canvas: Canvas, text: ExhibitText, art: WRect, p: Double) {
    if (text.items.isEmpty()) return
    val top = art.bottom + 40 * u
    val bottom = textBottom(text)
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

  private data class Placed(val first: TItem, val second: Double, val third: TextPaint)

  /** Title size: 104u fitted down to 64u until it takes at most two lines (longer stays ellipsised visibly). */
  private fun titleSize(text: String, width: Double, scale: Double): Float {
    var size = sz(104.0 * scale)
    val minPx = sz(64.0 * min(1.0, scale + 0.1))
    val paint = tp(WrappedTypefaces.title, size, Color.BLACK, -0.02f)
    while (size > minPx && layout(text, paint, width, 1.02f).lineCount > 2) {
      size -= max(1f, size * 0.04f)
      paint.textSize = size
    }
    return max(size, minPx)
  }

  private fun paintFor(item: TItem, width: Double, scale: Double): TextPaint = when (item.kind) {
    TKind.EYEBROW -> mono(32.0 * max(scale, 0.8), item.color ?: pigmentText(0))
    TKind.DISPLAY -> tp(WrappedTypefaces.display, fitSingle(item.text, WrappedTypefaces.display, 240.0 * scale, if (o.format == "story") 150.0 * scale else 110.0, width, -0.04f), item.color ?: ink, -0.04f, tnum = true)
    TKind.TITLE -> tp(WrappedTypefaces.title, titleSize(item.text, width, scale), item.color ?: ink, -0.02f)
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
      TKind.TITLE -> layout(item.text, paint, width, 1.02f, 2).height + 14 * u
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
      TKind.TITLE -> {
        val lines = layout(item.text, paint, width, 1.02f, 2)
        if (item.stagger && lines.lineCount == 1) {
          drawStaggered(canvas, item.text, x.toFloat(), (y + paint.textSize * 0.92 + rise).toFloat(), paint, e)
        } else {
          paint.alpha = (baseAlpha * e).roundToInt()
          canvas.save()
          canvas.translate(x.toFloat(), (y + rise).toFloat())
          lines.draw(canvas)
          canvas.restore()
        }
      }
      TKind.EYEBROW -> {
        val baseline = (y + paint.textSize + rise).toFloat()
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
  /** Short duration for mono labels („97 STD.“ after uppercasing). */
  private fun dur(sec: Int) = F.duration(sec, s)
  /** Duration in a sentence („97 Stunden“). */
  private fun durLong(sec: Int) = F.durationLong(sec, s)
  private fun month(m1: Int) = s.months[m1 - 1]
  private fun title(track: Int) = m.track(track).title
  private fun yearPhrase() = if (m.vorpremiere) s.t("yearPhrase.vorpremiere") else s.t("yearPhrase.jahresausgabe", "year" to m.year)
  private fun cutoffDate(): String = date(m.cutoffLocal.substring(0, 10)).uppercase()
  private fun altFor(id: String, vararg parts: String?): String = s.t(
    "chrome.alt",
    "nn" to plateNumber(id),
    "title" to s.t("title.$id"),
    "text" to parts.filterNotNull().joinToString(" "),
  )

  private fun dayIndexOf(iso: String): Int {
    // A moment from an earlier year (first ever play) pins to the start of the line.
    return G.dayIndexIn(iso, m.year) ?: 0
  }

  private fun textFor(id: String): ExhibitText = when (id) {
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
    else -> throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.exhibit: unknown exhibit $id")
  }

  // ================================================================== 01 Vernissage

  private fun vernissageStride(): Int = max(1, ceil(m.vernissage.pointCount / 1500.0).toInt())

  private fun vernissageText(): ExhibitText {
    val v = m.vernissage
    val stride = vernissageStride()
    val drawn = if (v.pointCount == 0) 0 else (v.pointCount + stride - 1) / stride
    val ppp = if (drawn > 0) m.totals.playCount.toDouble() / drawn else 0.0
    val eyebrow = if (m.vorpremiere) {
      s.t("vernissage.eyebrowPreview", "year" to m.year, "date" to cutoffDate())
    } else {
      s.t("vernissage.eyebrow", "year" to m.year)
    }
    val head = if (o.zahlen) {
      TItem(TKind.DISPLAY, n(m.totals.playCount), 0.60, 0.85, odometer = m.totals.playCount.toLong() to { v: Long -> n(v) })
    } else {
      TItem(TKind.TITLE, s.t("vernissage.titleNoNumbers", "year" to m.year), 0.60, 0.85, stagger = true)
    }
    val lead = if (o.zahlen) s.t("vernissage.lead", "year_phrase" to yearPhrase()) else null
    val howto = if (v.sampled || stride > 1) {
      s.t("vernissage.howtoSampled", "plays_per_point" to F.oneDecimal(ppp, o.locale))
    } else {
      s.t("vernissage.howto")
    }
    return ExhibitText(
      items = listOfNotNull(
        TItem(TKind.EYEBROW, eyebrow, 0.55, 0.80),
        head,
        lead?.let { TItem(TKind.LEAD, it, 0.70, 0.90) },
        TItem(TKind.LINE, howto, 0.80, 1.0),
      ),
      material = s.t(
        "vernissage.material",
        "plays" to s.tn("count.playsCaps", m.totals.playCount, "n" to n(m.totals.playCount)),
        "days" to s.tn("count.daysCaps", m.totals.activeDays, "n" to n(m.totals.activeDays)),
      ),
      masse = s.t("vernissage.masse", "days" to m.totals.daysInYear),
      footnotes = if (v.grisaillePct > 0) listOf(s.t("vernissage.footnote", "grisaille_pct" to v.grisaillePct)) else emptyList(),
      werkschildFrom = 0.85,
      alt = altFor("vernissage", "$eyebrow.", if (o.zahlen) "${n(m.totals.playCount)}." else null, lead, howto),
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
      // Clock face: „0 UHR“ at the top (midnight), 6/12/18 around; JAN at the centre, DEZ at the rim.
      val hourPaint = mono(26.0, withAlpha(muted, 0.85 * alpha)).apply { textAlign = Paint.Align.CENTER }
      listOf(0 to s.t("dial.hour0"), 6 to "6", 12 to "12", 18 to "18").forEach { (h, label) ->
        val a = -PI / 2 + 2 * PI * h / 24
        val r = radius + (if (h == 6 || h == 18) 14 else 22) * u + (if (h == 6 || h == 18) hourPaint.measureText(label) / 2 else 0f)
        canvas.drawText(label, (cx + r * cos(a)).toFloat(), (cy + r * sin(a) + 9 * u).toFloat(), hourPaint)
      }
      canvas.drawCircle(cx.toFloat(), cy.toFloat(), radius.toFloat(), stroke(withAlpha(muted, 0.12 * alpha), 1.0 * u))
      val axisPaint = mono(24.0, withAlpha(muted, 0.8 * alpha))
      canvas.drawLine(cx.toFloat(), cy.toFloat(), cx.toFloat(), (cy - radius).toFloat(), stroke(withAlpha(muted, 0.25 * alpha), 1.0 * u))
      canvas.drawText(s.monthsShort[0], (cx + 8 * u).toFloat(), (cy - 6 * u).toFloat(), axisPaint)
      canvas.drawText(s.monthsShort[11], (cx + 8 * u).toFloat(), (cy - radius + 30 * u).toFloat(), axisPaint)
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
    val head = if (o.abstrakt) null else TItem(TKind.TITLE, s.t("ersterTon.title", "title" to t.title), 0.4, 0.75)
    val lead = if (o.abstrakt) s.t("ersterTon.leadAbstract", "time" to time) else s.t("ersterTon.lead", "artist" to t.artist)
    val lines = buildList {
      val repeat = e.firstTrackPlaysInYear - 1
      if (o.zahlen) add(if (repeat > 0) s.tn("ersterTon.repeat", repeat, "n" to n(repeat)) else s.t("ersterTon.never"))
      e.firstLike?.let { like -> if (!o.abstrakt) add(s.t("ersterTon.like", "title" to like.title, "date" to date(like.date))) }
      if (e.firstIsLast) add(s.t("ersterTon.alsoLast"))
    }.take(2)
    val eyebrow = s.t("ersterTon.eyebrow", "date" to date(first.date).uppercase(), "time" to time)
    return ExhibitText(
      items = listOfNotNull(TItem(TKind.EYEBROW, eyebrow, 0.35, 0.7), head, TItem(TKind.LEAD, lead, 0.45, 0.8)) +
        lines.map { TItem(TKind.LINE, it, 0.7, 1.0) },
      material = s.t("ersterTon.material", "time" to time),
      masse = s.t("ersterTon.masse"),
      footnotes = emptyList(),
      werkschildFrom = 0.85,
      alt = altFor("erster_ton", "$eyebrow.", head?.text, lead, *lines.toTypedArray()),
    )
  }

  private fun paintErsterTon(canvas: Canvas, art: WRect, p: Double) {
    val first = m.ersterTon.first
    val side = 0.86 * min(art.w, art.h)
    val r = RectF((art.cx - side / 2).toFloat(), (art.cy - side / 2).toFloat(), (art.cx + side / 2).toFloat(), (art.cy + side / 2).toFloat())
    val e = G.layer(p, 0.0, 0.6)
    drawImage(canvas, trackCover(first.track), r, ImgKind.COVER, title(first.track), m.track(first.track).pigment)
    // Develops from white: overlay alpha (1 − e)^1.6.
    canvas.drawRect(r, fill(Color.argb(((1 - e).let { Math.pow(it, 1.6) } * 255).roundToInt(), 255, 255, 255)))
    canvas.drawRect(r, stroke(pigment(0), 3.0 * u))
  }

  // ================================================================== 03 Pigment

  private fun pigmentText(): ExhibitText {
    val p1 = m.palette.pigments[0]
    val failed = m.diagnostics.coversFailed
    // Name the failed covers by song title; a URL fragment is never printed.
    val titled = failed.mapNotNull { f -> f.track?.let { title(it).uppercase() } }
    val footnotes = when {
      failed.isEmpty() -> emptyList()
      titled.isEmpty() -> listOf(s.t("pigment.failuresUntitled", "failed" to failed.size, "attempted" to m.diagnostics.coversConsidered))
      else -> listOf(
        s.t("pigment.failures", "failed" to failed.size, "attempted" to m.diagnostics.coversConsidered, "titles" to titled.take(2).joinToString(", ")),
      )
    }
    val plain = plainName(0)
    val lead = s.t("pigment.lead", "share_pct" to p1.sharePct, "plain" to plain)
    val howto = s.t("pigment.howto")
    return ExhibitText(
      items = listOf(
        TItem(TKind.EYEBROW, s.t("pigment.eyebrow"), 0.7, 0.9),
        TItem(TKind.TITLE, s.t("pigment.title", "plain" to plain), 0.75, 0.95, color = pigmentText(0)),
        TItem(TKind.LEAD, lead, 0.8, 1.0),
        TItem(TKind.LINE, howto, 0.85, 1.0),
      ),
      material = if (o.zahlen) s.t("pigment.material", "covers" to n(m.palette.coversSampled), "pixels" to n(m.palette.coversSampled * 144)) else s.t("pigment.materialNoCount"),
      masse = s.t("pigment.masse"),
      footnotes = footnotes,
      werkschildFrom = 0.85,
      alt = altFor("pigment", "$plain.", lead, howto),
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
      if (labels > 0 && w >= 44 * u) {
        val inkColor = inkOn(pigmentHex(idx))
        val label = s.t("pigment.field", "plain" to plainName(idx).uppercase(), "share_pct" to pig.sharePct)
        val second = pig.dominantMonth?.let { s.t("pigment.fieldMonth", "month" to month(it).uppercase()) }
        val paint = mono(26.0, inkColor)
        canvas.save()
        canvas.translate((x + 36 * u).toFloat(), (art.bottom - 24 * u).toFloat())
        canvas.rotate(-90f)
        canvas.drawText(typeOn(ellipsize(label, paint, art.h * 0.8), labels), 0f, 0f, paint)
        if (second != null && w >= 80 * u) {
          canvas.drawText(typeOn(ellipsize(second, paint, art.h * 0.8), labels), 0f, (32 * u).toFloat(), paint.apply { alpha = 190 })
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
    val (amount, isHours) = F.listening(t.listeningSec)
    val displayKey = if (isHours) "bohrkern.display" else "bohrkern.displayMinutes"
    val displayVar = if (isHours) "hours" else "minutes"
    val pct = if (t.totalDays > 0) (t.activeDays * 100.0 / t.totalDays).roundToInt() else 0
    val head: TItem
    val lead: String
    if (o.zahlen) {
      head = TItem(
        TKind.DISPLAY, s.tn(displayKey, amount, displayVar to n(amount)), 0.0, 0.55,
        odometer = amount.toLong() to { v: Long -> s.tn(displayKey, amount, displayVar to n(v)) },
      )
      lead = s.t("bohrkern.lead", "year_phrase" to yearPhrase())
    } else {
      head = TItem(TKind.TITLE, s.t("bohrkern.titleNoNumbers"), 0.3, 0.6)
      lead = s.t("bohrkern.leadNoNumbers", "pct" to pct)
    }
    val lines = buildList {
      if (o.zahlen) {
        add(s.t("bohrkern.days", "active_days" to n(t.activeDays), "total_days" to n(t.totalDays), "avg" to durLong(t.avgActiveDaySec)))
        if (!o.abstrakt) {
          b.equivalents.firstOrNull { it.kind == "top_track_loops" && it.track != null }?.let { eq ->
            add(s.tn("bohrkern.eqTrack", eq.times, "title" to title(eq.track!!), "times" to n(eq.times)))
          }
        }
      }
    }
    return ExhibitText(
      items = listOf(TItem(TKind.EYEBROW, s.t("bohrkern.eyebrow"), 0.0, 0.3), head, TItem(TKind.LEAD, lead, 0.6, 0.85)) +
        lines.map { TItem(TKind.LINE, it, 0.8, 1.0) },
      material = s.t("bohrkern.material", "hours" to F.hours(t.listeningSec, o.locale)),
      masse = s.t("bohrkern.masse", "days" to n(t.activeDays)),
      footnotes = listOf(s.t("bohrkern.footnote")),
      werkschildFrom = 0.85,
      alt = altFor("bohrkern", "${head.text}.", lead, *lines.toTypedArray()),
      legend = s.t("bohrkern.legend"),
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

    // Callouts in date order, in the free right half of the art, each pointing at its stratum.
    val nx = art.x + 0.48 * art.w
    val labelWidth = art.right - nx
    val callouts = buildList {
      add(
        b.heaviestDay.dayIndex to if (o.zahlen) {
          s.t("bohrkern.calloutDay", "date" to date(b.heaviestDay.date).uppercase(), "dur" to dur(b.heaviestDay.sec).uppercase())
        } else {
          s.t("bohrkern.calloutDayPlain", "date" to date(b.heaviestDay.date).uppercase())
        },
      )
      m.streaks.longestGap?.let { g ->
        add(g.span.startIndex to s.tn("bohrkern.calloutGap", g.span.days, "start" to date(g.span.start).uppercase(), "end" to date(g.span.end).uppercase(), "days" to n(g.span.days)))
      }
      b.longestSession?.let { ses ->
        add(
          dayIndexOf(ses.date) to if (o.zahlen) {
            s.tn("bohrkern.calloutSession", ses.trackCount, "date" to date(ses.date).uppercase(), "dur" to dur(ses.durationSec).uppercase(), "n" to n(ses.trackCount))
          } else {
            s.t("bohrkern.calloutSessionPlain", "date" to date(ses.date).uppercase())
          },
        )
      }
    }.sortedBy { it.first }
    val c = G.layer(p, 0.55, 0.8)
    if (c <= 0) return
    val labelPaint = mono(26.0, withAlpha(ink, 0.9))
    val slot = (art.h - 0.12 * art.h) / max(1, callouts.size)
    callouts.forEachIndexed { i, (day, label) ->
      val st = strata.getOrNull(day) ?: throw IllegalStateException("wrapped.bohrkern: callout day $day outside the year")
      val local = G.clamp01((c - i * 0.2) / 0.5)
      if (local <= 0) return@forEachIndexed
      val y0 = st.y + st.h / 2
      val ly = art.y + 0.08 * art.h + (i + 0.5) * slot
      val x0 = left + width + 6 * u
      val x1 = nx - 12 * u
      val line = stroke(withAlpha(ink, 0.6), 1.2 * u)
      val grow = G.clamp01(local * 1.6)
      val path = Path().apply {
        moveTo(x0.toFloat(), y0.toFloat())
        lineTo((x0 + (x1 - x0) * grow).toFloat(), (y0 + (ly - y0) * grow).toFloat())
      }
      canvas.drawPath(path, line)
      canvas.drawCircle(x0.toFloat(), y0.toFloat(), (3 * u).toFloat(), fill(ink))
      if (local > 0.6) {
        labelPaint.alpha = (230 * G.clamp01((local - 0.6) / 0.4)).roundToInt()
        val lines = layout(label, labelPaint, labelWidth, 1.2f, 3)
        canvas.save()
        canvas.translate(nx.toFloat(), (ly - lines.height / 2.0).toFloat())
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
      add(s.t("jahresuhr.night", "night_share_pct" to j.nightSharePct))
      // Only a real contrast: the same song on weekdays and weekends says nothing.
      if (!o.abstrakt && j.weekdayTopTrack != null && j.weekendTopTrack != null && j.weekdayTopTrack != j.weekendTopTrack) {
        add(s.t("jahresuhr.split", "a" to title(j.weekdayTopTrack), "b" to title(j.weekendTopTrack)))
      }
    }
    return ExhibitText(
      items = listOf(
        TItem(TKind.EYEBROW, s.t("jahresuhr.eyebrow"), 0.75, 0.9),
        TItem(TKind.DISPLAY, display, 0.8, 0.95),
        TItem(TKind.LEAD, lead, 0.85, 1.0),
      ) + lines.map { TItem(TKind.LINE, it, 0.9, 1.0) },
      material = s.t("jahresuhr.material", "plays" to n(m.totals.playCount)),
      masse = s.t("jahresuhr.masse"),
      footnotes = emptyList(),
      werkschildFrom = 0.9,
      alt = altFor("jahresuhr", "$display.", lead, *lines.toTypedArray()),
      legend = s.t("jahresuhr.legend"),
    )
  }

  /** Corner notes of the Jahresuhr: latest song (top left) and earliest song (top right), 24u. */
  private fun jahresuhrCorners(j: WxJahresuhr): Pair<String?, String?> {
    val latest = j.latestNight?.let { l ->
      if (o.abstrakt) {
        s.t("jahresuhr.latestShort", "time" to F.time(l.atLocal), "date" to date(l.date).uppercase())
      } else {
        s.t("jahresuhr.latest", "time" to F.time(l.atLocal), "date" to date(l.date).uppercase(), "title" to title(l.track).uppercase())
      }
    }
    val earliest = j.earliestMorning?.let { e -> s.t("jahresuhr.earliest", "time" to F.time(e.atLocal), "date" to date(e.date).uppercase()) }
    return latest to earliest
  }

  private fun paintJahresuhr(canvas: Canvas, art: WRect, p: Double) {
    val j = m.jahresuhr ?: throw IllegalStateException("wrapped.jahresuhr: payload missing")
    val ro = 0.42 * min(art.w, art.h)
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
    val hourPaint = mono(26.0, muted).apply { textAlign = Paint.Align.CENTER }
    listOf(0 to s.t("dial.hour0"), 6 to "6", 12 to "12", 18 to "18").forEach { (h, label) ->
      val a = -PI / 2 + 2 * PI * h / 24
      val r = ro + 30 * u + (if (h == 6 || h == 18) hourPaint.measureText(label) / 2 else 12f * u.toFloat())
      canvas.drawText(label, (cx + r * cos(a)).toFloat(), (cy + r * sin(a) + 9 * u).toFloat(), hourPaint)
    }
    // Corner notes, top left and top right, clear of the dial.
    val (latestNote, earliestNote) = jahresuhrCorners(j)
    val cornerE = G.layer(p, 0.9, 1.0)
    if (cornerE > 0) {
      val cornerPaint = mono(24.0, withAlpha(muted, cornerE))
      val cornerW = 0.27 * art.w
      latestNote?.let { note ->
        canvas.save()
        canvas.translate(art.x.toFloat(), art.y.toFloat())
        layout(note, cornerPaint, cornerW, 1.2f, 3).draw(canvas)
        canvas.restore()
      }
      earliestNote?.let { note ->
        val glued = G.keepNumbersWithWords(note)
        val l = StaticLayout.Builder.obtain(glued, 0, glued.length, cornerPaint, cornerW.toInt())
          .setAlignment(Layout.Alignment.ALIGN_OPPOSITE).setLineSpacing(0f, 1.2f).setIncludePad(false).setMaxLines(3)
          .setEllipsize(TextUtils.TruncateAt.END).build()
        canvas.save()
        canvas.translate((art.right - cornerW).toFloat(), art.y.toFloat())
        l.draw(canvas)
        canvas.restore()
      }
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
    val longest = m.streaks.longest ?: throw IllegalStateException("wrapped.webteppich: on show without a longest streak")
    val display = s.tn("webteppich.display", longest.days, "days" to n(longest.days))
    val lead = s.tn("webteppich.lead", longest.days, "days" to n(longest.days), "start" to date(longest.start), "end" to date(longest.end))
    val lines = buildList {
      m.streaks.current?.let { c -> add(s.tn("webteppich.current", c.days, "days" to n(c.days))) }
      m.streaks.longestGap?.let { g ->
        add(
          if (o.abstrakt) s.tn("webteppich.gapAbstract", g.span.days, "days" to n(g.span.days), "date" to date(g.comeback.date))
          else s.tn("webteppich.gap", g.span.days, "days" to n(g.span.days), "title" to title(g.comeback.track), "date" to date(g.comeback.date)),
        )
      }
    }
    return ExhibitText(
      items = listOf(
        TItem(TKind.EYEBROW, s.t("webteppich.eyebrow"), 0.7, 0.9),
        TItem(TKind.DISPLAY, display, 0.75, 0.92),
        TItem(TKind.LEAD, lead, 0.8, 0.95),
      ) + lines.map { TItem(TKind.LINE, it, 0.88, 1.0) },
      material = s.t("webteppich.material", "days" to n(m.totals.activeDays)),
      masse = s.t("webteppich.masse", "weeks" to w.weeks),
      footnotes = emptyList(),
      werkschildFrom = 0.9,
      alt = altFor("webteppich", "$display.", lead, *lines.toTypedArray()),
      legend = s.t("webteppich.legend"),
    )
  }

  private fun paintWebteppich(canvas: Canvas, art: WRect, p: Double) {
    val w = m.webteppich ?: throw IllegalStateException("wrapped.webteppich: payload missing")
    val weeks = w.weeks
    val jan1 = m.totals.jan1Weekday
    val gridH = 0.62 * art.h
    // Room for the weekday labels on the left; the streak label sits above the month row.
    val labelPad = 56 * u
    val grid = WRect(art.x + labelPad, art.y + 0.08 * art.h + (art.h * 0.92 - gridH) / 2, art.w - labelPad, gridH)
    val cw = grid.w / weeks
    val ch = grid.h / 7
    // Warp threads.
    val warp = stroke(withAlpha(muted, 0.25), 1.0 * u)
    for (c in 0..weeks) {
      val x = (grid.x + c * cw).toFloat()
      canvas.drawLine(x, (grid.y - 6 * u).toFloat(), x, (grid.bottom + 6 * u).toFloat(), warp)
    }
    // Weekday labels MO … SO.
    val weekdays = s.t("webteppich.weekdays").split(' ')
    if (weekdays.size != 7) throw IllegalStateException("wrapped.strings.webteppich.weekdays: needs 7 labels (got ${weekdays.size})")
    val dayPaint = mono(24.0, muted)
    weekdays.forEachIndexed { r, label ->
      canvas.drawText(label, art.x.toFloat(), (grid.y + (r + 0.5) * ch + dayPaint.textSize * 0.35f).toFloat(), dayPaint)
    }
    // Month labels above the first day's column.
    val monthPaint = mono(24.0, muted)
    for (mo in 1..12) {
      val first = G.dayIndex(m.year, mo, 1)
      val cell = G.rugCell(first, jan1, grid, weeks)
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
        val rect = G.rugCell(cell.dayIndex, jan1, grid, weeks)
        val row = (cell.dayIndex + jan1) % 7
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
    // The longest streak: one outline around its cells and a plain label above.
    val mark = G.settle(G.layer(p, 0.75, 0.92))
    val longest = m.streaks.longest ?: throw IllegalStateException("wrapped.webteppich: on show without a longest streak")
    if (mark > 0) {
      val inStreak = { d: Int -> d in longest.startIndex..longest.endIndex }
      val outline = stroke(withAlpha(pigmentText(0), mark), 3.0 * u, Paint.Cap.SQUARE)
      for (d in longest.startIndex..longest.endIndex) {
        val c = G.rugCell(d, jan1, grid, weeks)
        val row = (d + jan1) % 7
        val l = c.x.toFloat()
        val t = c.y.toFloat()
        val rr = c.right.toFloat()
        val b = c.bottom.toFloat()
        if (row == 0 || !inStreak(d - 1)) canvas.drawLine(l, t, rr, t, outline)
        if (row == 6 || !inStreak(d + 1)) canvas.drawLine(l, b, rr, b, outline)
        if (!inStreak(d - 7)) canvas.drawLine(l, t, l, b, outline)
        if (!inStreak(d + 7)) canvas.drawLine(rr, t, rr, b, outline)
      }
      val label = s.tn("webteppich.streakLabel", longest.days, "days" to n(longest.days))
      val labelPaint = mono(26.0, withAlpha(pigmentText(0), mark))
      val start = G.rugCell(longest.startIndex, jan1, grid, weeks)
      val tw = labelPaint.measureText(label)
      val lx = start.x.coerceIn(grid.x, max(grid.x, grid.right - tw))
      canvas.drawText(label, lx.toFloat(), (grid.y - 56 * u).toFloat(), labelPaint)
    }
    val knot = G.layer(p, 0.9, 1.0)
    val comeback = m.streaks.longestGap?.comeback
    if (knot > 0 && comeback != null) {
      val c = G.rugCell(comeback.dayIndex, jan1, grid, weeks)
      canvas.drawCircle(c.cx.toFloat(), c.cy.toFloat(), (9 * u).toFloat(), stroke(withAlpha(ink, knot), 2.0 * u))
      val labelPaint = mono(24.0, withAlpha(ink, knot))
      val label = s.t("webteppich.comeback")
      val tw = labelPaint.measureText(label)
      val lx = (c.cx - tw / 2).coerceIn(grid.x, max(grid.x, grid.right - tw))
      canvas.drawLine(c.cx.toFloat(), (grid.bottom + 4 * u).toFloat(), c.cx.toFloat(), (grid.bottom + 14 * u).toFloat(), stroke(withAlpha(ink, 0.6 * knot), 1.2 * u))
      canvas.drawText(label, lx.toFloat(), (grid.bottom + 40 * u).toFloat(), labelPaint)
    }
  }

  // ================================================================== 07 Jahresfries

  private fun friesText(): ExhibitText {
    val f = m.fries ?: throw IllegalStateException("wrapped.fries: payload missing")
    val busiest = m.months[f.busiestMonth - 1]
    val monthName = month(f.busiestMonth)
    val lead = if (o.zahlen) s.t("fries.lead", "month" to monthName, "dur" to durLong(busiest.sec)) else s.t("fries.leadPlain", "month" to monthName)
    val lines = buildList {
      if (!o.abstrakt) {
        val seasonal = f.seasons.filter { it.topTrack != null }
        val titles = seasonal.map { title(it.topTrack!!) }.distinct()
        when {
          seasonal.isEmpty() -> Unit
          titles.size == 1 && seasonal.size > 1 -> add(s.t("fries.seasonsSame", "title" to titles[0]))
          else -> add(seasonal.joinToString(" · ") { s.t("fries.season.${it.season}", "title" to title(it.topTrack!!)) })
        }
      }
      if (f.discoveryMonth != null && f.discoveryNewArtists != null) {
        add(s.t("fries.discovery", "month" to month(f.discoveryMonth), "n" to n(f.discoveryNewArtists)))
      }
    }
    val elapsed = m.months.count { it.elapsed }
    return ExhibitText(
      items = listOf(
        TItem(TKind.EYEBROW, s.t("fries.eyebrow"), 0.75, 0.9),
        TItem(TKind.DISPLAY, s.t("fries.display", "month" to monthName), 0.78, 0.95),
        TItem(TKind.LEAD, lead, 0.8, 0.95),
      ) + lines.map { TItem(TKind.LINE, it, 0.85, 1.0) },
      material = s.t("fries.material"),
      masse = s.t("fries.masse", "n" to elapsed),
      footnotes = emptyList(),
      werkschildFrom = 0.85,
      alt = altFor("fries", "$monthName.", lead, *lines.toTypedArray()),
      legend = s.t("fries.legend"),
    )
  }

  private fun paintFries(canvas: Canvas, art: WRect, p: Double) {
    val cells = G.friesCells(o.format, art, u)
    val maxSec = m.months.maxOf { it.sec }.coerceAtLeast(1)
    val captionPaint = mono(24.0, withAlpha(ink, 0.85))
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
        val top = mo.top.firstOrNull()
        // A panel takes the colour of its song's own cover and shows that cover in its own
        // colours (web `fries.ts`): the colour reads as „that song“, not as a code.
        val pig = top?.let { m.track(it.track).pigment } ?: mo.pigment
        val light = pigmentHex(pig)
        val baseHex = if (pig == null || pig == 5) wall.grisaille else m.palette.pigments[pig].hex
        val dark = G.mix(baseHex, wall.bg, 0.7)
        val wash = G.clamp01(local * 2)
        canvas.drawRect(r, fill(col(light, wash)))
        val developed = G.clamp01(local * 2 - 1)
        if (developed > 0) {
          if (top == null) {
            canvas.drawRect(r, fill(col(dark, developed)))
          } else {
            drawImage(canvas, trackCover(top.track), r, ImgKind.COVER, title(top.track), pig ?: 5, developed)
          }
        }
      }
      if (captionE > 0) {
        val top = mo.top.firstOrNull()
        val caption = if (top == null || o.abstrakt) {
          s.t("fries.captionShort", "mon" to s.monthsShort[i])
        } else {
          s.t("fries.caption", "mon" to s.monthsShort[i], "title" to title(top.track))
        }
        captionPaint.alpha = (220 * captionE).roundToInt()
        canvas.drawText(ellipsize(caption, captionPaint, cell.w), cell.x.toFloat(), (cell.bottom - 12 * u).toFloat(), captionPaint)
        if (o.zahlen && mo.sec > 0) {
          val hoursPaint = mono(24.0, withAlpha(inkOn(pigmentHex(mo.top.firstOrNull()?.let { m.track(it.track).pigment } ?: mo.pigment)), captionE))
          val hours = s.t("fries.hours", "h" to n(Math.round(mo.sec / 3600.0).toInt()))
          if (panel.h >= 40 * u) canvas.drawText(hours, (panel.x + 10 * u).toFloat(), (panel.y + 32 * u).toFloat(), hoursPaint)
        }
      }
    }
  }

  // ================================================================== 08 Der Fluss

  private fun flussText(): ExhibitText {
    val f = m.fluss ?: throw IllegalStateException("wrapped.fluss: payload missing")
    val statement = when {
      o.abstrakt -> s.t("fluss.titleAbstract")
      f.loyalMonths == f.monthsElapsed -> s.t("fluss.leadAll", "artist" to m.artist(f.loyalArtist).name, "months" to f.loyalMonths)
      else -> s.t("fluss.lead", "artist" to m.artist(f.loyalArtist).name, "months" to f.loyalMonths, "months_elapsed" to f.monthsElapsed)
    }
    val callouts = buildList {
      if (!o.abstrakt) {
        f.riser?.let { add(s.t("fluss.riser", "artist" to m.artist(it.artist).name.uppercase(), "h1" to it.h1, "h2" to it.h2)) }
        f.fader?.let { add(s.t("fluss.fader", "artist" to m.artist(it.artist).name.uppercase(), "h1" to it.h1, "h2" to it.h2)) }
        f.strohfeuer?.let {
          add(s.t("fluss.strohfeuer", "artist" to m.artist(it.artist).name.uppercase(), "share" to it.sharePct, "start" to date(it.start).uppercase(), "end" to date(it.end).uppercase()))
        }
      }
    }.take(2)
    val note = if (!f.halvesComparable) s.t("fluss.halvesNote") else null
    val minutes = f.layers.sumOf { l -> l.values.sum() }
    // The number under the statement: how long the loyal artist ran (only when it is one of the bands; web `fluss.ts`).
    val loyalLayer = f.layers.firstOrNull { it.artist == f.loyalArtist }
    val lead = if (!o.abstrakt && o.zahlen && loyalLayer != null) {
      s.t("fluss.time", "dur" to durLong(60 * loyalLayer.values.sum()), "artist" to m.artist(f.loyalArtist).name)
    } else {
      null
    }
    return ExhibitText(
      items = listOf(
        TItem(TKind.EYEBROW, s.t("fluss.eyebrow"), 0.65, 0.85),
        TItem(TKind.TITLE, statement, 0.7, 0.9),
      ) + listOfNotNull(lead?.let { TItem(TKind.LEAD, it, 0.8, 1.0) }, note?.let { TItem(TKind.LINE, it, 0.85, 1.0) }) +
        callouts.map { TItem(TKind.MONO, it, 0.85, 1.0) },
      material = s.t("fluss.material", "k" to f.layers.size, "minutes" to n(minutes)),
      masse = s.t("fluss.masse"),
      footnotes = emptyList(),
      werkschildFrom = 0.88,
      alt = altFor("fluss", statement, lead, note, *callouts.toTypedArray()),
      legend = s.t("fluss.legend"),
    )
  }

  private fun paintFluss(canvas: Canvas, art: WRect, p: Double) {
    val f = m.fluss ?: throw IllegalStateException("wrapped.fluss: payload missing")
    val plot = WRect(art.x, art.y, art.w, art.h - 40 * u)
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
        if (size < 26 * u) continue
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
    val axis = mono(26.0, withAlpha(muted, G.layer(p, 0.0, 0.3)))
    axis.textAlign = Paint.Align.CENTER
    for (mo in 0 until 12) canvas.drawText(s.monthsShort[mo], G.flussX(mo, plot).toFloat().coerceIn((plot.x + 26 * u).toFloat(), (plot.right - 26 * u).toFloat()), (art.bottom - 6 * u).toFloat(), axis)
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
    val head: TItem
    val lead: String?
    if (!o.abstrakt) {
      head = TItem(TKind.TITLE, s.t("regal.title", "album" to top.title), 0.78, 0.95)
      lead = if (o.zahlen) {
        s.tn("regal.lead", top.plays, "artist" to top.artist, "plays" to n(top.plays))
      } else {
        s.t("regal.leadPlain", "artist" to top.artist)
      }
    } else if (o.zahlen) {
      head = TItem(TKind.DISPLAY, n(r.albumsCount), 0.78, 0.95)
      lead = s.t("regal.leadAbstract")
    } else {
      head = TItem(TKind.TITLE, s.t("regal.titleAbstract"), 0.78, 0.95)
      lead = null
    }
    val lines = buildList {
      if (o.zahlen) {
        add(
          if (r.completeCount > 0) s.t("regal.count", "albums_count" to n(r.albumsCount), "complete" to n(r.completeCount))
          else s.t("regal.countPlain", "albums_count" to n(r.albumsCount)),
        )
        if (!o.abstrakt && r.durchgehoertAlbum != null && r.durchgehoertRuns != null) {
          add(s.tn("regal.run", r.durchgehoertRuns, "album" to r.albums[r.durchgehoertAlbum].title, "runs" to n(r.durchgehoertRuns)))
        }
      }
    }
    val unknown = r.albums.filter { it.trackCount == null }
    val footnotes = when {
      unknown.isEmpty() -> emptyList()
      o.abstrakt -> listOf(s.tn("regal.footMetaCount", unknown.size, "n" to unknown.size))
      else -> listOf(s.t("regal.footMeta", "titles" to unknown.joinToString(", ") { it.title.uppercase() }))
    }
    return ExhibitText(
      items = listOfNotNull(TItem(TKind.EYEBROW, s.t("regal.eyebrow"), 0.75, 0.9), head, lead?.let { TItem(TKind.LEAD, it, 0.82, 1.0) }) +
        lines.map { TItem(TKind.LINE, it, 0.88, 1.0) },
      material = s.t("regal.material", "n" to n(r.albumsCount)),
      masse = s.t("regal.masse", "n" to r.albums.size),
      footnotes = footnotes,
      werkschildFrom = 0.88,
      alt = altFor("plattenregal", "${head.text}.", lead, *lines.toTypedArray()),
      legend = s.t("regal.legend"),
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
          if (!o.abstrakt && min(44 * u, 0.7 * w) >= 26 * u) {
            val size = min(44 * u, 0.7 * w)
            val paint = tp(WrappedTypefaces.title, size.toFloat(), withAlpha(inkColor, labelE), -0.02f)
            canvas.save()
            canvas.translate(rect.centerX() + paint.textSize * 0.35f, (plankTop - 46 * u).toFloat())
            canvas.rotate(-90f)
            canvas.drawText(ellipsize(album.title, paint, h - 90 * u), 0f, 0f, paint)
            canvas.restore()
          }
          val depth = album.trackCount?.let { s.t("regal.depth", "distinct" to album.distinctPlayed, "count" to it) }
            ?: s.t("regal.depthUnknown", "distinct" to album.distinctPlayed)
          val dp = mono(24.0, withAlpha(inkColor, labelE)).apply { textAlign = Paint.Align.CENTER }
          if (dp.measureText(depth) <= w - 4 * u) canvas.drawText(depth, rect.centerX(), (plankTop - 16 * u).toFloat(), dp)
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
    val name = if (o.abstrakt) null else m.artist(first.artist).name
    val lead = if (o.zahlen) s.t("salon.lead", "dur" to durLong(first.sec)) else s.t("salon.leadNoNumbers")
    val lines = buildList {
      if (o.zahlen) {
        add(
          s.t(
            "salon.count",
            "plays" to s.tn("count.times", first.plays, "n" to n(first.plays)),
            "distinct" to s.tn("salon.distinct", first.distinctTracks, "n" to n(first.distinctTracks)),
          ),
        )
      }
      if (!o.abstrakt) add(s.t("salon.top", "title" to title(first.topTrack)))
    }
    val missing = sl.artists.filter { it.picture == null }
    val footnotes = if (missing.isEmpty()) emptyList() else listOf(
      s.tn("salon.footnote", missing.size, "n" to missing.size, "names" to missing.joinToString(", ") { m.artist(it.artist).name.uppercase() }),
    )
    return ExhibitText(
      items = listOfNotNull(
        TItem(TKind.EYEBROW, s.t("salon.eyebrow"), 0.55, 0.6),
        name?.let { TItem(TKind.TITLE, it, 0.55, 0.65) },
        TItem(TKind.LEAD, lead, 0.8, 0.95),
      ) + lines.map { TItem(TKind.LINE, it, 0.85, 1.0) },
      material = s.t("salon.material", "n" to sl.artists.size),
      masse = s.t("salon.masse"),
      footnotes = footnotes,
      werkschildFrom = 0.88,
      alt = altFor("salon", name?.let { "$it." }, lead, *lines.toTypedArray()),
      legend = s.t("salon.legend"),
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
          o.zahlen -> s.t("salon.plaque", "rank" to portrait.rank, "name" to name.uppercase(), "dur" to dur(portrait.sec).uppercase())
          else -> s.t("salon.plaqueRank", "name" to name.uppercase(), "rank" to portrait.rank)
        }
        val paint = mono(26.0, withAlpha(ink, 0.85 * plaqueE)).apply { textAlign = Paint.Align.CENTER }
        val width = max(side * 1.3, 160 * u)
        // The name wins over the hours (web `plaqueLines`): drop „· 7 STD.“ before cutting the name.
        val nameOnly = if (o.zahlen && !o.abstrakt) s.t("salon.plaqueRank", "name" to name.uppercase(), "rank" to portrait.rank) else label
        val text = if (paint.measureText(label) <= width) label else nameOnly
        canvas.drawText(ellipsize(text, paint, width), outer.centerX(), outer.bottom + (10 * u).toFloat() + paint.textSize, paint)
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
    val eyebrow = s.t("fuenf.eyebrow", "rank" to entry.rank)
    val heading = if (o.abstrakt) s.t("fuenf.rank", "rank" to entry.rank) else track.title
    val since = date(entry.firstLocal.substring(0, 10))
    val lines = buildList {
      add(if (o.zahlen) s.tn("fuenf.stats", entry.plays, "plays" to n(entry.plays), "date" to since) else s.t("fuenf.statsNoNumbers", "date" to since))
      if (o.zahlen) add(s.t("fuenf.binge", "n" to n(entry.binge.plays), "date" to date(entry.binge.date)))
    }
    return ExhibitText(
      items = listOfNotNull(
        TItem(TKind.EYEBROW, eyebrow, 0.7, 0.85),
        TItem(TKind.TITLE, heading, 0.75, 0.9),
        if (o.abstrakt) null else TItem(TKind.LEAD, track.artist, 0.78, 0.95),
      ) + lines.map { TItem(TKind.LINE, it, 0.8, 1.0) },
      material = material, masse = masse, footnotes = emptyList(), werkschildFrom = 0.85,
      alt = altFor("die_fuenf", "$eyebrow.", if (o.abstrakt) null else "„${track.title}“, ${track.artist}.", *lines.toTypedArray()),
      legend = s.t("fuenf.legend"),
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
    val guessNote = when (o.guessResult ?: "none") {
      "correct" -> s.t("ohrwurm.guessCorrect")
      "wrong" -> {
        val guessedTrack = o.guessedTrack
          ?: throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.options.guessedTrack: required when guessResult is wrong")
        val f = m.dieFuenf ?: throw IllegalStateException("wrapped.die_fuenf: payload missing, but a guess was made")
        val entry = f.entries.firstOrNull { it.track == guessedTrack }
          ?: throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.options.guessedTrack: $guessedTrack is not in Die Fünf")
        val guessed = if (o.abstrakt) s.t("fuenf.rank", "rank" to entry.rank) else m.track(guessedTrack).title
        s.t("ohrwurm.guessWrong", "guessed" to guessed, "rank" to entry.rank)
      }
      else -> null
    }
    val heading = if (o.abstrakt) null else s.t("ohrwurm.title", "title" to track.title)
    val lead = when {
      o.abstrakt -> null
      o.zahlen -> s.t("ohrwurm.lead", "artist" to track.artist, "plays" to n(ow.plays))
      else -> s.t("ohrwurm.leadNoNumbers", "artist" to track.artist)
    }
    val facts = buildList {
      if (o.zahlen) add(s.tn("ohrwurm.factOpener", ow.sessionOpenerDays, "n" to n(ow.sessionOpenerDays)))
      add(s.t("ohrwurm.factHour", "h" to ow.topHour))
    }
    val notes = listOfNotNull(guessNote) + facts
    return ExhibitText(
      items = listOfNotNull(
        TItem(TKind.EYEBROW, s.t("ohrwurm.eyebrow"), 0.2, 0.4),
        heading?.let { TItem(TKind.TITLE, it, 0.25, 0.45) },
        lead?.let { TItem(TKind.LEAD, it, 0.3, 0.5) },
      ) + notes.mapIndexed { i, note -> TItem(TKind.LINE, note, if (i == 0 && guessNote != null) 0.35 else 0.85, if (i == 0 && guessNote != null) 0.55 else 1.0) },
      material = s.tn("ohrwurm.material", ow.daysPlayed, "plays" to n(ow.plays), "days" to n(ow.daysPlayed)),
      masse = s.t("ohrwurm.masse", "days" to m.totals.daysInYear),
      footnotes = emptyList(),
      werkschildFrom = 0.88,
      alt = altFor("ohrwurm", s.t("ohrwurm.eyebrow") + ".", heading, lead, *notes.toTypedArray()),
      legend = s.t("ohrwurm.legend"),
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
    if (o.zahlen) {
      val unit = mono(26.0, withAlpha(muted, min(1.0, e * 2)))
      canvas.drawText(s.t("ohrwurm.displayUnit"), nx, baseline + (40 * u).toFloat(), unit)
    }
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
      add(firstDay to s.t("ohrwurm.met", "date" to metDate))
      add(
        dayIndexOf(ow.peakWeekStart) to if (o.zahlen) {
          s.t("ohrwurm.peak", "date" to date(ow.peakWeekStart).uppercase(), "plays" to n(ow.peakWeekPlays))
        } else {
          s.t("ohrwurm.peakPlain", "date" to date(ow.peakWeekStart).uppercase())
        },
      )
      if (ow.longestPauseDays != null && ow.longestPauseStart != null && o.zahlen) add(dayIndexOf(ow.longestPauseStart) to s.tn("ohrwurm.pause", ow.longestPauseDays, "days" to n(ow.longestPauseDays)))
      add(dayIndexOf(ow.lastInYearLocal) to s.t("ohrwurm.last", "date" to date(ow.lastInYearLocal.substring(0, 10)).uppercase()))
    }.sortedBy { it.first }
    val labelPaint = mono(24.0, ink)
    val rowEnds = DoubleArray(4) { Double.NEGATIVE_INFINITY }
    anns.forEach { (day, label) ->
      val x = art.x + art.w * (day + 0.5) / diy
      if (x > penX) return@forEach
      val local = G.clamp01((penX - x) / (0.06 * art.w))
      val tw = labelPaint.measureText(label).toDouble()
      val lx = x.coerceAtMost(art.right - tw)
      val row = (0 until 4).firstOrNull { rowEnds[it] < lx - 10 * u } ?: 3
      rowEnds[row] = lx + tw
      val ly = y0 + 40 * u + row * 32 * u + (1 - G.settle(local)) * -12 * u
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
    val traits = sp.traits.take(2).map { if (de) it.textDe else it.textEn }
    return ExhibitText(
      items = listOf(
        TItem(TKind.EYEBROW, s.t("selbst.eyebrow"), 0.72, 0.85),
        TItem(TKind.TITLE, name, 0.75, 0.92, stagger = true),
        TItem(TKind.LEAD, meaning, 0.85, 0.97),
      ) + traits.map { TItem(TKind.LINE, it, 0.9, 1.0) },
      material = s.t("selbst.material"),
      masse = s.t("selbst.masse"),
      footnotes = emptyList(),
      werkschildFrom = 0.9,
      alt = altFor("selbstportraet", "$name.", meaning, *traits.toTypedArray()),
      legend = s.t("selbst.legend"),
    )
  }

  private fun paintSelbst(canvas: Canvas, art: WRect, p: Double) {
    val sp = m.selbstportraet ?: throw IllegalStateException("wrapped.selbstportraet: payload missing")
    val radius = 0.34 * min(art.w, art.h)
    val cx = art.cx
    val cy = art.cy
    val axisR = sp.axes.map { G.axisRadius(it.value, radius) }
    val labelPaint = mono(26.0, ink).apply { textAlign = Paint.Align.CENTER }
    val valuePaint = mono(24.0, muted).apply { textAlign = Paint.Align.CENTER }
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
      canvas.drawText(value, lx.toFloat(), (ly + 30 * u).toFloat(), valuePaint)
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

  // ================================================================== 14 Finissage — the year at a glance

  private class FinTile(val number: String, val label: String, val short: String?, val sub: String?, val accent: Boolean)

  private class FinRow(val rank: Int, val image: String?, val kind: ImgKind, val pigment: Int, val name: String?, val sub: String?, val label: String)

  private fun px(size: Double): Float = max(size, o.minTextPx).toFloat()

  /** Largest size in [minPx, maxPx] at which [text] fits [width] on one line (never below minPx). */
  private fun fitPx(text: String, face: Typeface, maxPx: Double, minPx: Double, width: Double, spacing: Float): Float {
    var size = px(maxPx)
    val floor = px(minPx)
    val paint = tp(face, size, Color.BLACK, spacing, tnum = true)
    while (size > floor && paint.measureText(text) > width) {
      size -= max(1f, size * 0.03f)
      paint.textSize = size
    }
    return max(size, floor)
  }

  private fun finTiles(streakDays: Int): List<FinTile> {
    val t = m.totals
    val sum = m.finissageSummary
    return buildList {
      if (o.zahlen) {
        val (amount, isHours) = F.listening(t.listeningSec)
        if (isHours) {
          add(FinTile(n(amount), s.tn("fin.statHours", amount), null, s.tn("fin.statMinutes", sum.listeningMin, "minutes" to n(sum.listeningMin)), true))
        } else {
          add(FinTile(n(amount), s.tn("fin.statMinutesMusic", amount), null, null, true))
        }
        add(FinTile(n(t.playCount), s.tn("fin.statPlays", t.playCount), null, null, false))
      }
      // Without numbers the streak leads (web `finissageTiles`).
      add(FinTile(n(streakDays), s.tn("fin.statStreak", streakDays), null, null, !o.zahlen))
      add(FinTile(s.t("jahresuhr.display", "peak_hour" to sum.peakHour), s.t("fin.statHour"), null, null, false))
      add(FinTile(n(t.newArtists), s.tn("fin.statNew", t.newArtists), s.tn("fin.statNewShort", t.newArtists), null, false))
      add(FinTile(n(t.activeDays), s.tn("fin.statDays", t.activeDays), null, s.t("fin.statDaysOf", "total_days" to n(t.totalDays)), false))
    }
  }

  private fun finArtistRows(): List<FinRow> = m.finissageSummary.topArtists.map { a ->
    val artist = m.artist(a.artist)
    FinRow(
      rank = a.rank, image = a.picture, kind = ImgKind.PORTRAIT, pigment = artist.pigment,
      name = if (o.abstrakt) null else artist.name,
      sub = if (o.zahlen) dur(a.sec).uppercase() else null,
      label = artist.name,
    )
  }

  private fun finSongRows(): List<FinRow> = m.finissageSummary.topTracks.map { t ->
    val track = m.track(t.track)
    FinRow(
      rank = t.rank, image = track.cover, kind = ImgKind.COVER, pigment = track.pigment,
      name = if (o.abstrakt) null else track.title,
      sub = when {
        o.abstrakt && o.zahlen -> s.tn("count.times", t.plays, "n" to n(t.plays))
        o.abstrakt -> null
        o.zahlen -> s.t("fin.songSub", "plays" to n(t.plays), "artist" to track.artist)
        else -> track.artist
      },
      label = track.title,
    )
  }

  /** Every image the summary card draws; fetched before the layout so both layers agree on failures. */
  private fun finImageUrls(): List<String> = buildList {
    m.finissageSummary.topArtists.forEach { a -> a.picture?.let(::add) }
    m.finissageSummary.topTracks.forEach { t -> m.track(t.track).cover?.let(::add) }
  }.distinct()

  private fun finShowTempo(): Boolean = m.relief != null && m.state("relief").available

  /**
   * Pictures on this card that could not be drawn (web `finissageImageFailures`): artist pictures
   * the server could not fetch or this paint could not load, and song covers the server could not
   * fetch or this paint could not load. Abstract mode draws no pictures.
   */
  private fun finImageFailures(): Pair<Int, Int> {
    if (o.abstrakt) return 0 to 0
    val sum = m.finissageSummary
    val serverCoverFailed = m.diagnostics.coversFailed.mapNotNull { it.track }.toSet()
    val portraits = sum.topArtists.count { a -> a.pictureError != null || (a.picture != null && a.picture in failedPortraitUrls) }
    val covers = sum.topTracks.count { t ->
      val cover = m.track(t.track).cover
      t.track in serverCoverFailed || (cover != null && cover in failedCoverUrls)
    }
    return covers to portraits
  }

  /**
   * Small print (web `smallPrint`): the cutoff of a running year and pictures on this card that
   * failed — nothing else. How things are counted stays on the picture it belongs to.
   */
  private fun finSmallPrint(): String {
    val parts = buildList {
      if (m.vorpremiere) add(s.t("fin.noteStand", "date" to cutoffDate(), "time" to F.time(m.cutoffLocal)))
      val (covers, portraits) = finImageFailures()
      val failed = listOf("count.coversCaps" to covers, "count.portraitsCaps" to portraits)
        .filter { it.second > 0 }.map { (key, count) -> s.tn(key, count, "n" to n(count)) }
      if (failed.isNotEmpty()) add(s.t("fin.noteFailures", "parts" to failed.joinToString(", ")))
    }
    return parts.joinToString(" · ")
  }

  private fun finAlt(tiles: Boolean, streakDays: Int): String {
    val sum = m.finissageSummary
    val artist = if (o.abstrakt) s.t("fuenf.rank", "rank" to 1) else m.artist(sum.topArtists[0].artist).name
    val songs = sum.topTracks.joinToString(", ") { t -> if (o.abstrakt) s.t("fuenf.rank", "rank" to t.rank) else "„${m.track(t.track).title}“" }
    val common = arrayOf(
      "year" to m.year,
      "streak" to "${n(streakDays)} ${s.tn("fin.statStreak", streakDays)}",
      "hour" to sum.peakHour,
      "new" to n(m.totals.newArtists),
      "artist" to artist,
      "songs" to songs,
    )
    return if (tiles && o.zahlen) {
      s.t("fin.alt", *common, "amount" to F.listeningLong(m.totals.listeningSec, s), "plays" to n(m.totals.playCount))
    } else {
      s.t("fin.altNoNumbers", *common)
    }
  }

  private fun paintFinissageFrame(canvas: Canvas, p: Double, layer: WrappedLayer) {
    val streak = m.streaks.longest ?: throw IllegalStateException("Hörjahr: Finissage ohne längste Serie.")
    if (!o.abstrakt) {
      for (url in finImageUrls()) {
        attemptedImages += url
        if (images.get(url) == null) {
          val isCover = m.finissageSummary.topTracks.any { m.track(it.track).cover == url }
          (if (isCover) failedCoverUrls else failedPortraitUrls) += url
        }
      }
    }
    val tiles = finTiles(streak.days)
    val artists = finArtistRows()
    val songs = finSongRows()
    val showTempo = finShowTempo()
    val quadrat = o.format == "quadrat"
    val small = finSmallPrint()
    // Quadrat: the small print sits in the right column under the lists (web `finissageLayout`).
    val smallWidth = if (quadrat) 0.5 * box.w - 16 * u else box.w
    val smallLayout = if (small.isEmpty()) null else layout(small, mono(24.0, muted), smallWidth, 1.2f)
    // A raised story minimum makes each line taller than the 30u the layout plans per line.
    val lines = smallLayout?.let { l -> ceil(l.height / (30 * u) - 1e-6).toInt().coerceAtLeast(l.lineCount) } ?: 0
    val fin = try {
      G.finissageLayout(o.format, box, u, G.chipsTop(box, u), WFinInput(tiles.size, artists.size, songs.size, lines, showEmblem = !quadrat, showTempo = showTempo))
    } catch (error: IllegalStateException) {
      throw LoggeRythmWrappedException("wrapped-finissage-overflow", error.message ?: "Hörjahr: Finissage passt nicht ins Format ${o.format}")
    }
    alt = finAlt(true, streak.days)
    if (layer != WrappedLayer.TEXT) {
      canvas.drawColor(bg)
      paintFinissageArt(canvas, fin, artists, songs, p)
    }
    if (layer != WrappedLayer.ART) {
      paintChrome(canvas, "finissage")
      paintFinissageSummaryText(canvas, fin, tiles, artists, songs, showTempo, smallLayout, p)
    }
  }

  private fun rectF(r: WRect) = RectF(r.x.toFloat(), r.y.toFloat(), r.right.toFloat(), r.bottom.toFloat())

  private fun finThumb(row: WRect, fin: WFinLayout): WRect {
    val side = fin.sizes.thumb
    return WRect(row.x + 40 * u, row.cy - side / 2, side, side)
  }

  /** ART layer: emblem, portrait, thumbnails, tile hairlines and the colour bar. */
  private fun paintFinissageArt(canvas: Canvas, fin: WFinLayout, artists: List<FinRow>, songs: List<FinRow>, p: Double) {
    val headE = G.settle(G.layer(p, 0.0, 0.3))
    fin.emblem?.let { emblem -> if (headE > 0) paintSignatur(canvas, emblem, 1.0, headE, labels = false) }
    val heroE = G.settle(G.layer(p, 0.15, 0.45))
    if (heroE > 0) {
      val top = m.finissageSummary.topArtists[0]
      val outer = rectF(fin.portrait)
      canvas.drawRect(outer, Paint(Paint.ANTI_ALIAS_FLAG).apply {
        shader = goldShader(outer)
        alpha = (255 * heroE).roundToInt()
      })
      val inner = rectF(fin.portrait.inset(6 * u))
      val filter = ColorMatrixColorFilter(ColorMatrix(G.developMatrix(G.layer(p, 0.15, 0.45))))
      drawImage(canvas, top.picture, inner, ImgKind.PORTRAIT, m.artist(top.artist).name, m.artist(top.artist).pigment, heroE, filter)
    }
    fin.tiles.forEachIndexed { i, tile ->
      val e = G.settle(G.layer(p, 0.35 + 0.05 * i, 0.55 + 0.05 * i))
      if (e <= 0) return@forEachIndexed
      canvas.drawRect(tile.x.toFloat(), tile.y.toFloat(), tile.right.toFloat(), (tile.y + 2 * u).toFloat(), fill(withAlpha(muted, 0.4 * e)))
    }
    fun thumbs(rows: List<FinRow>, rects: List<WRect>, offset: Int) = rows.forEachIndexed { i, row ->
      val e = G.settle(G.layer(p, 0.55 + 0.03 * (i + offset), 0.67 + 0.03 * (i + offset)))
      if (e <= 0) return@forEachIndexed
      drawImage(canvas, row.image, rectF(finThumb(rects[i], fin)), row.kind, row.label, row.pigment, e)
    }
    thumbs(artists, fin.artistRows, 0)
    thumbs(songs, fin.songRows, 0)
    val accentE = G.layer(p, 0.85, 1.0)
    if (accentE > 0) {
      val bar = fin.bar
      var x = bar.x
      m.palette.pigments.forEachIndexed { idx, pig ->
        val w = bar.w * pig.share
        canvas.drawRect(x.toFloat(), bar.y.toFloat(), (x + w).toFloat(), bar.bottom.toFloat(), fill(pigment(idx, accentE)))
        x += w
      }
    }
  }

  /** TEXT layer: every word of the summary card. */
  private fun paintFinissageSummaryText(
    canvas: Canvas,
    fin: WFinLayout,
    tiles: List<FinTile>,
    artists: List<FinRow>,
    songs: List<FinRow>,
    showTempo: Boolean,
    smallLayout: StaticLayout?,
    p: Double,
  ) {
    val z = fin.sizes
    val sum = m.finissageSummary
    // HEAD
    val headE = G.settle(G.layer(p, 0.0, 0.3))
    if (headE > 0) {
      val eyebrow = tp(WrappedTypefaces.mono, px(z.eyebrow), withAlpha(pigmentText(0), headE), 0.12f, tnum = true)
      canvas.drawText(s.t("fin.eyebrow"), fin.head.x.toFloat(), (fin.head.y + z.eyebrow).toFloat(), eyebrow)
      val title = s.t("fin.title", "year" to m.year)
      val titleW = fin.head.w - (fin.emblem?.let { it.w + 24 * u } ?: 0.0)
      val size = fitPx(title, WrappedTypefaces.title, z.title, z.titleMin, titleW, -0.02f)
      val titlePaint = tp(WrappedTypefaces.title, size, withAlpha(ink, headE), -0.02f)
      canvas.drawText(ellipsize(title, titlePaint, titleW), fin.head.x.toFloat(), (fin.head.y + z.eyebrow * 1.5 + size * 0.92).toFloat(), titlePaint)
    }
    // HERO
    val heroE = G.settle(G.layer(p, 0.15, 0.45))
    if (heroE > 0) {
      val top = sum.topArtists[0]
      val heroEyebrow = tp(WrappedTypefaces.mono, px(z.heroEyebrow), withAlpha(muted, heroE), 0.12f, tnum = true)
      val tx = fin.heroText
      var y = tx.y
      if (fin.heroEyebrowOnTop) {
        canvas.drawText(s.t("fin.heroEyebrow"), fin.hero.x.toFloat(), (fin.hero.y + z.heroEyebrow).toFloat(), heroEyebrow)
      } else {
        y += heroEyebrow.textSize * 1.1
        canvas.drawText(s.t("fin.heroEyebrow"), tx.x.toFloat(), y.toFloat(), heroEyebrow)
        y += 12 * u
      }
      val sub = if (o.zahlen) {
        s.tn("fin.heroSub", top.plays, "dur" to durLong(top.sec), "plays" to n(top.plays))
      } else {
        s.t("fin.heroSubPlain")
      }
      val song = if (o.abstrakt || !fin.heroSong) null else s.t("fin.heroSong", "title" to m.track(sum.topTracks[0].track).title)
      val subPaint = tp(WrappedTypefaces.lead, px(z.heroSub), withAlpha(ink, 0.85 * heroE))
      val songPaint = tp(WrappedTypefaces.lead, px(z.heroSub2), withAlpha(muted, heroE))
      val subLayout = layout(sub, subPaint, tx.w, 1.15f, 2)
      val songLayout = song?.let { layout(it, songPaint, tx.w, 1.15f, 2) }
      val below = subLayout.height + (songLayout?.height ?: 0) + 10 * u
      if (!o.abstrakt) {
        val name = m.artist(top.artist).name
        var size = px(z.heroName)
        val namePaint = tp(WrappedTypefaces.title, size, withAlpha(ink, heroE), -0.02f)
        var nameLayout = layout(name, namePaint, tx.w, 1.0f, 2)
        while (size > px(z.heroNameMin) && (nameLayout.lineCount > 2 || y - tx.y + nameLayout.height + below > tx.h)) {
          size -= max(1f, size * 0.05f)
          namePaint.textSize = size
          nameLayout = layout(name, namePaint, tx.w, 1.0f, 2)
        }
        canvas.save()
        canvas.translate(tx.x.toFloat(), y.toFloat())
        nameLayout.draw(canvas)
        canvas.restore()
        y += nameLayout.height + 6 * u
      }
      canvas.save()
      canvas.translate(tx.x.toFloat(), y.toFloat())
      subLayout.draw(canvas)
      canvas.restore()
      y += subLayout.height + 4 * u
      songLayout?.let {
        canvas.save()
        canvas.translate(tx.x.toFloat(), y.toFloat())
        it.draw(canvas)
        canvas.restore()
      }
    }
    // STATS
    fin.tiles.forEachIndexed { i, rect ->
      val e = G.settle(G.layer(p, 0.35 + 0.05 * i, 0.55 + 0.05 * i))
      if (e <= 0) return@forEachIndexed
      val tile = tiles[i]
      val rise = ((1 - e) * 12 * u).toFloat()
      val size = fitPx(tile.number, WrappedTypefaces.display, z.statNum, z.statNumMin, rect.w, -0.04f)
      val numPaint = tp(WrappedTypefaces.display, size, withAlpha(if (tile.accent) pigmentText(0) else ink, e), -0.04f, tnum = true)
      val numBase = rect.y + 6 * u + size * 0.78
      canvas.drawText(ellipsize(tile.number, numPaint, rect.w), rect.x.toFloat(), numBase.toFloat() + rise, numPaint)
      val labelPaint = tp(WrappedTypefaces.lead, px(z.statLabel), withAlpha(muted, e))
      val labelBase = numBase + labelPaint.textSize * 1.2
      val label = if (tile.short != null && labelPaint.measureText(tile.label) > rect.w) tile.short else tile.label
      canvas.drawText(ellipsize(label, labelPaint, rect.w), rect.x.toFloat(), labelBase.toFloat() + rise, labelPaint)
      if (tile.sub != null && fin.statSubLabel) {
        canvas.drawText(ellipsize(tile.sub, labelPaint, rect.w), rect.x.toFloat(), (labelBase + labelPaint.textSize * 1.2).toFloat() + rise, labelPaint)
      }
    }
    // LISTS
    val listE = G.layer(p, 0.5, 0.6)
    if (listE > 0) {
      val header = tp(WrappedTypefaces.mono, px(z.listHeader), withAlpha(muted, listE), 0.12f, tnum = true)
      canvas.drawText(ellipsize(s.t("fin.listArtists"), header, fin.artistsHeader.w), fin.artistsHeader.x.toFloat(), (fin.artistsHeader.y + z.listHeader).toFloat(), header)
      canvas.drawText(ellipsize(s.t("fin.listSongs"), header, fin.songsHeader.w), fin.songsHeader.x.toFloat(), (fin.songsHeader.y + z.listHeader).toFloat(), header)
    }
    fun rows(list: List<FinRow>, rects: List<WRect>) = list.forEachIndexed { i, row ->
      val e = G.layer(p, 0.55 + 0.03 * i, 0.67 + 0.03 * i)
      if (e <= 0) return@forEachIndexed
      val r = rects[i]
      val rankPaint = tp(WrappedTypefaces.mono, px(z.rank), withAlpha(muted, e), 0.04f, tnum = true)
      canvas.drawText(row.rank.toString(), r.x.toFloat(), (r.cy + rankPaint.textSize * 0.36).toFloat(), rankPaint)
      val thumb = finThumb(r, fin)
      val nx = thumb.right + 14 * u
      val width = r.right - nx
      val namePaint = tp(WrappedTypefaces.lead, px(z.name), withAlpha(ink, e))
      val subPaint = tp(WrappedTypefaces.lead, px(z.sub), withAlpha(muted, e))
      val name = row.name?.let { typeOn(it, e * 1.4) }
      when {
        name == null && row.sub != null ->
          canvas.drawText(ellipsize(row.sub, subPaint, width), nx.toFloat(), (r.cy + subPaint.textSize * 0.36).toFloat(), subPaint)
        name == null -> Unit
        row.sub == null ->
          canvas.drawText(ellipsize(name, namePaint, width), nx.toFloat(), (r.cy + namePaint.textSize * 0.36).toFloat(), namePaint)
        fin.subInline -> {
          subPaint.textAlign = Paint.Align.RIGHT
          val subText = ellipsize(row.sub, subPaint, width * 0.45)
          val subW = subPaint.measureText(subText)
          canvas.drawText(subText, r.right.toFloat(), (r.cy + subPaint.textSize * 0.36).toFloat(), subPaint)
          canvas.drawText(ellipsize(name, namePaint, width - subW - 12 * u), nx.toFloat(), (r.cy + namePaint.textSize * 0.36).toFloat(), namePaint)
        }
        else -> {
          val block = namePaint.textSize + subPaint.textSize * 1.15
          val nameBase = r.cy - block / 2 + namePaint.textSize * 0.82
          canvas.drawText(ellipsize(name, namePaint, width), nx.toFloat(), nameBase.toFloat(), namePaint)
          canvas.drawText(ellipsize(row.sub, subPaint, width), nx.toFloat(), (nameBase + subPaint.textSize * 1.15).toFloat(), subPaint)
        }
      }
    }
    rows(artists, fin.artistRows)
    rows(songs, fin.songRows)
    // ACCENT + SMALL PRINT
    val tail = G.layer(p, 0.85, 1.0)
    if (tail <= 0) return
    // Colour bar label 12u above the bar; tempo value on the accent's bottom line with its label above (web `finissage.ts`).
    val accentLabel = tp(WrappedTypefaces.mono, px(z.accentLabel), withAlpha(muted, tail), 0.12f, tnum = true)
    val colorsLabel = if (accentLabel.measureText(s.t("fin.colors")) > fin.bar.w) s.t("fin.colorsShort") else s.t("fin.colors")
    canvas.drawText(colorsLabel, fin.bar.x.toFloat(), (fin.bar.y - 12 * u).toFloat(), accentLabel)
    val tempoRect = fin.tempo
    if (showTempo && tempoRect != null) {
      val relief = m.relief ?: throw IllegalStateException("wrapped.relief: payload missing")
      val value = tp(WrappedTypefaces.display, px(z.accentValue), withAlpha(ink, tail), -0.02f, tnum = true).apply { textAlign = Paint.Align.RIGHT }
      val valueY = tempoRect.bottom
      canvas.drawText(s.t("fin.tempoValue", "bpm" to relief.medianBpm), tempoRect.right.toFloat(), valueY.toFloat(), value)
      accentLabel.textAlign = Paint.Align.RIGHT
      val tempoLabel = if (accentLabel.measureText(s.t("fin.tempo")) > tempoRect.w) s.t("fin.tempoShort") else s.t("fin.tempo")
      canvas.drawText(tempoLabel, tempoRect.right.toFloat(), (valueY - value.textSize * 0.86 - 8 * u).toFloat(), accentLabel)
    }
    smallLayout?.let { l ->
      l.paint.alpha = (255 * tail).roundToInt()
      canvas.save()
      canvas.translate(fin.smallPrint.x.toFloat(), fin.smallPrint.y.toFloat())
      l.draw(canvas)
      canvas.restore()
    }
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
      else -> throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.exhibit: unknown exhibit $id")
    }
  }
}
