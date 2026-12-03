package top.logge.loggerythm.player

import org.json.JSONArray
import org.json.JSONObject

/**
 * Strict parser for the Hörjahr exhibition payload (API schema `WrappedExhibition` v1, spec §3.7).
 *
 * Pure Kotlin + org.json (no android.graphics), so it runs in JVM unit tests. Every required field
 * must be present with the right JSON type; `null` is accepted only where the schema says
 * `| None`. A violation throws `IllegalArgumentException("wrapped.<path>: <problem>")`. Unknown
 * keys are ignored. Cross-field invariants (exhibit order, available ⇔ payload, reference ranges,
 * matrix shapes) are checked after the structural parse.
 */

internal val WRAPPED_EXHIBIT_IDS = listOf(
  "vernissage", "erster_ton", "pigment", "bohrkern", "jahresuhr", "webteppich", "fries",
  "fluss", "sternbild", "plattenregal", "salon", "relief", "die_fuenf", "ohrwurm", "selbstportraet", "finissage",
)

internal val WRAPPED_EXHIBIT_HALLS = mapOf(
  "vernissage" to null, "erster_ton" to "saal_1", "pigment" to "saal_1", "bohrkern" to "saal_1",
  "jahresuhr" to "saal_1", "webteppich" to "saal_1", "fries" to "saal_1", "fluss" to "saal_2",
  "sternbild" to "saal_2", "plattenregal" to "saal_2", "salon" to "saal_2", "relief" to "saal_3",
  "die_fuenf" to "saal_3", "ohrwurm" to "saal_3", "selbstportraet" to "saal_3", "finissage" to null,
)

/**
 * The walk through the Hörjahr (plan R6): 14 pictures, the artist of the year (Salon) before the
 * river. Sternbild and Tempo-Relief stay on the wire but are never shown; there are no hall
 * interstitials. Mirrors `SHOWN_ORDER` in `exhibitionModel.ts` and the web `timeline.ts`.
 */
internal val WRAPPED_SHOWN_ORDER = listOf(
  "vernissage", "erster_ton", "pigment", "bohrkern", "jahresuhr", "webteppich", "fries",
  "salon", "fluss", "plattenregal", "die_fuenf", "ohrwurm", "selbstportraet", "finissage",
)

/** Display number of a shown exhibit: 1-based place in [WRAPPED_SHOWN_ORDER]; a retired one throws. */
internal fun wrappedDisplayNumber(id: String): Int {
  val index = WRAPPED_SHOWN_ORDER.indexOf(id)
  require(index >= 0) { "wrapped.exhibits: $id is not shown in the walk and has no picture number" }
  return index + 1
}

/** Minimum payload revision this client draws (additive fields such as `finissage.summary`). */
internal const val WRAPPED_MIN_REVISION = 2

private val UNAVAILABLE_REASONS = setOf(
  "too_few_plays", "too_few_active_days", "too_few_months", "too_few_artists", "too_few_albums",
  "too_few_tracks", "too_few_edges", "tempo_coverage_low", "no_covers",
)
internal val WRAPPED_PIGMENT_ROLES = listOf("leit", "gegen", "akzent", "tiefe", "licht")
internal val WRAPPED_AXIS_IDS = listOf("nacht", "treue", "entdeckung", "vielfalt", "tempo", "wochenende")
private val HEX_RE = Regex("^#[0-9A-F]{6}$")
private val DATE_RE = Regex("^\\d{4}-\\d{2}-\\d{2}$")
private val LOCAL_DT_RE = Regex("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?:Z|[+-]\\d{2}:\\d{2})$")

internal data class WxTrack(
  val key: String, val deezerId: String, val deezerIds: List<String>, val title: String, val artist: String,
  val artistId: String, val album: String, val albumId: String, val cover: String?, val durationSec: Int, val pigment: Int,
)
internal data class WxArtist(val key: String, val artistId: String, val name: String, val pigment: Int)
internal data class WxMoment(val atLocal: String, val date: String, val dayIndex: Int, val minuteOfDay: Int, val track: Int)
internal data class WxDayCell(val dayIndex: Int, val sec: Int, val plays: Int, val pigment: Int?, val topTrack: Int?)
internal data class WxRankedPlays(val track: Int, val plays: Int)
internal data class WxMonth(
  val month: Int, val elapsed: Boolean, val sec: Int, val plays: Int, val activeDays: Int,
  val pigment: Int?, val top: List<WxRankedPlays>, val newArtists: Int,
)
internal data class WxPerWall(val nacht: String, val tag: String, val pigment: String) {
  fun of(wall: String): String = when (wall) {
    "nacht" -> nacht
    "tag" -> tag
    "pigment" -> pigment
    else -> throw IllegalArgumentException("wrapped.options.wall: unknown wall $wall")
  }
}
internal data class WxWallColors(val bg: String, val ink: String, val muted: String, val grisaille: String)
internal data class WxWalls(val nacht: WxWallColors, val tag: WxWallColors, val pigment: WxWallColors) {
  fun of(wall: String): WxWallColors = when (wall) {
    "nacht" -> nacht
    "tag" -> tag
    "pigment" -> pigment
    else -> throw IllegalArgumentException("wrapped.options.wall: unknown wall $wall")
  }
}
internal data class WxPigment(
  val idx: Int, val role: String, val pigmentId: String, val nameDe: String, val nameEn: String,
  /** Everyday colour word („Blau“, „Hellblau“), unique across the five pigments (revision 2). */
  val plainDe: String, val plainEn: String, val hex: String,
  val oklch: List<Double>, val onWall: WxPerWall, val text: WxPerWall, val clamped: Boolean, val share: Double,
  val sharePct: Int, val dominantMonth: Int?, val topCoverTrack: Int?,
)
internal data class WxPalette(
  val source: String, val defaultWall: String, val walls: WxWalls, val gold: List<String>,
  val pigments: List<WxPigment>, val coversSampled: Int,
)
internal data class WxTempoClock(val bpm: Double, val source: String, val coveragePct: Int)
internal data class WxTotals(
  val playCount: Int, val listeningSec: Int, val uniqueRecordings: Int, val uniqueArtists: Int, val uniqueAlbums: Int,
  val newArtists: Int, val activeDays: Int, val totalDays: Int, val daysInYear: Int, val avgActiveDaySec: Int,
  val sessions: Int, val avgSessionSec: Int, val sessionsOver3h: Int, val jan1Weekday: Int,
)
internal data class WxSpan(val days: Int, val start: String, val end: String, val startIndex: Int, val endIndex: Int)
internal data class WxGap(val span: WxSpan, val comeback: WxMoment)
internal data class WxStreaks(val longest: WxSpan?, val current: WxSpan?, val longestGap: WxGap?)
internal data class WxExhibitState(
  val id: String, val number: Int, val hall: String?, val available: Boolean, val reason: String?,
  val detailDe: String?, val detailEn: String?,
)
internal data class WxVernissage(
  val points: IntArray, val pointCount: Int, val sampled: Boolean, val playsPerPoint: Double, val grisaillePct: Int,
)
internal data class WxLike(val atLocal: String, val date: String, val deezerId: String, val title: String, val artist: String, val cover: String?)
internal data class WxErsterTon(
  val first: WxMoment, val firstTrackPlaysInYear: Int, val last: WxMoment, val firstIsLast: Boolean, val firstLike: WxLike?,
)
internal data class WxTile(val track: Int, val sec: Int, val pigment: Int)
internal data class WxDay(val date: String, val dayIndex: Int, val sec: Int, val plays: Int, val topTrack: Int)
internal data class WxSession(
  val startLocal: String, val endLocal: String, val date: String, val durationSec: Int, val trackCount: Int, val tracks: List<Int>,
)
internal data class WxEquivalent(
  val kind: String, val times: Int, val unitSec: Int, val track: Int?, val albumTitle: String?, val albumArtist: String?,
)
internal data class WxBohrkern(val heaviestDay: WxDay, val longestSession: WxSession?, val equivalents: List<WxEquivalent>)
internal data class WxJahresuhr(
  val matrix: List<IntArray>, val hourTopTrack: List<Int?>, val peakHour: Int, val nightSharePct: Int,
  val weekendSharePct: Int, val latestNight: WxMoment?, val earliestMorning: WxMoment?,
  val weekdayTopTrack: Int?, val weekendTopTrack: Int?,
)
internal data class WxWebteppich(val busiestMonth: Int, val busiestMonthActiveDays: Int, val weeks: Int)
internal data class WxSeason(val season: String, val months: List<Int>, val topTrack: Int?, val sec: Int)
internal data class WxFries(val seasons: List<WxSeason>, val busiestMonth: Int, val discoveryMonth: Int?, val discoveryNewArtists: Int?)
internal data class WxLayer(val artist: Int, val values: IntArray, val y0: DoubleArray)
internal data class WxShift(val artist: Int, val h1: Int, val h2: Int)
internal data class WxStrohfeuer(val artist: Int, val plays: Int, val windowPlays: Int, val sharePct: Int, val start: String, val end: String)
internal data class WxFluss(
  val layers: List<WxLayer>, val yMin: Double, val yMax: Double, val monthsElapsed: Int, val loyalArtist: Int,
  val loyalMonths: Int, val riser: WxShift?, val fader: WxShift?, val halvesComparable: Boolean, val strohfeuer: WxStrohfeuer?,
)
internal data class WxStar(
  val artist: Int, val x: Double, val y: Double, val plays: Int, val sec: Int, val firstEver: String, val isNew: Boolean,
  val discoveryMonth: Int?, val recency: Double, val constellation: Int?,
)
internal data class WxEdge(val a: Int, val b: Int, val w: Int)
internal data class WxConstellation(val id: Int, val nameArtist: Int, val members: List<Int>)
internal data class WxBreakout(val artist: Int, val firstLocal: String, val firstTrack: Int, val rank: Int, val daysToTop10: Int)
internal data class WxCollaborator(val name: String, val artistId: String, val plays: Int)
internal data class WxSternbild(
  val nodes: List<WxStar>, val edges: List<WxEdge>, val constellations: List<WxConstellation>, val uniqueArtists: Int,
  val newArtists: Int, val newPerMonth: List<Int>, val klangvielfalt: Int, val top10SharePct: Int,
  val breakout: WxBreakout?, val collaborator: WxCollaborator?,
)
internal data class WxAlbum(
  val albumId: String, val title: String, val artist: String, val cover: String?, val plays: Int, val sec: Int,
  val distinctPlayed: Int, val trackCount: Int?, val trackCountSource: String?, val complete: Boolean?,
  val releaseYear: Int?, val pigment: Int, val topTrack: Int,
)
internal data class WxPlattenregal(
  val albums: List<WxAlbum>, val albumsCount: Int, val completeCount: Int, val durchgehoertAlbum: Int?,
  val durchgehoertRuns: Int?, val eraOldest: Int?,
)
internal data class WxPortrait(
  val artist: Int, val rank: Int, val plays: Int, val sec: Int, val sharePct: Int, val distinctTracks: Int,
  val topTrack: Int, val firstLocal: String, val picture: String?, val pictureError: String?, val frame: String,
)
internal data class WxSalon(val artists: List<WxPortrait>, val deepest: Int)
internal data class WxBpmTrack(val track: Int, val bpm: Int)
internal data class WxRelief(
  val coveragePct: Int, val measuredPlays: Int, val medianBpm: Int, val minBpm: Int, val maxBpm: Int,
  val slowest: WxBpmTrack, val fastest: WxBpmTrack, val grid: List<Array<Double?>>, val counts: List<IntArray>,
  val dayparts: Map<String, Int?>, val fastestMonth: Int?, val peakMonth: Int, val peakHour: Int, val peakBpm: Int,
)
internal data class WxBinge(val date: String, val plays: Int)
internal data class WxFiveEntry(
  val track: Int, val rank: Int, val plays: Int, val sec: Int, val sharePct: Int, val firstLocal: String,
  val binge: WxBinge, val daily: IntArray,
)
internal data class WxDieFuenf(val entries: List<WxFiveEntry>, val guessRanks: List<Int>)
internal data class WxOhrwurm(
  val track: Int, val plays: Int, val sec: Int, val sharePct: Int, val daysPlayed: Int, val firstEverLocal: String,
  val firstInYearLocal: String, val lastInYearLocal: String, val peakWeekStart: String, val peakWeekPlays: Int,
  val longestPauseDays: Int?, val longestPauseStart: String?, val topHour: Int, val sessionOpenerDays: Int,
  val binge: WxBinge, val outplayedArtists: Int, val loops: Int, val daily: IntArray,
)
internal data class WxAxis(val axis: String, val value: Int?, val raw: Double?, val rawLabelDe: String, val rawLabelEn: String)
internal data class WxArchetype(val id: String, val nameDe: String, val nameEn: String, val meaningDe: String, val meaningEn: String)
internal data class WxTrait(val axis: String, val textDe: String, val textEn: String)
internal data class WxSelbstportraet(
  val axes: List<WxAxis>, val archetype: WxArchetype, val neighbourDe: String, val neighbourEn: String, val traits: List<WxTrait>,
)
internal data class WxSummaryArtist(
  val artist: Int, val rank: Int, val sec: Int, val plays: Int, val picture: String?, val pictureError: String?,
)
internal data class WxSummaryTrack(val track: Int, val rank: Int, val plays: Int, val sec: Int)
/** The Finissage's at-a-glance year card (revision 2), present for every user. */
internal data class WxSummary(
  val listeningMin: Int, val peakHour: Int, val topArtists: List<WxSummaryArtist>, val topTracks: List<WxSummaryTrack>,
)
internal data class WxCoverFailure(val url: String, val track: Int?, val error: String)
internal data class WxNamedFailure(val id: String, val name: String, val error: String)
internal data class WxDiagnostics(
  val tz: String, val cutoffLocal: String, val signaturSampled: Boolean, val playsPerPoint: Double, val grisaillePct: Int,
  val coversConsidered: Int, val coversFailed: List<WxCoverFailure>, val playsWithoutCover: Int,
  val artistPicturesFailed: List<WxNamedFailure>, val albumMetaFailed: List<WxNamedFailure>, val bpmCoveragePct: Int,
)

internal data class WrappedExhibitionModel(
  val revision: Int,
  val snapshotId: String,
  val year: Int,
  val tz: String,
  val edition: String,
  val cutoffLocal: String,
  val unikat: String,
  val seed: Long,
  val displayName: String,
  val palette: WxPalette,
  val tempo: WxTempoClock,
  val totals: WxTotals,
  val streaks: WxStreaks,
  val tracks: List<WxTrack>,
  val artists: List<WxArtist>,
  val calendar: List<WxDayCell>,
  val months: List<WxMonth>,
  val exhibits: List<WxExhibitState>,
  val vernissage: WxVernissage,
  val ersterTon: WxErsterTon,
  val pigment: List<WxTile>?,
  val bohrkern: WxBohrkern?,
  val jahresuhr: WxJahresuhr?,
  val webteppich: WxWebteppich?,
  val fries: WxFries?,
  val fluss: WxFluss?,
  val sternbild: WxSternbild?,
  val plattenregal: WxPlattenregal?,
  val salon: WxSalon?,
  val relief: WxRelief?,
  val dieFuenf: WxDieFuenf?,
  val ohrwurm: WxOhrwurm?,
  val selbstportraet: WxSelbstportraet?,
  val finissageLast: WxMoment,
  val finissageSummary: WxSummary,
  val diagnostics: WxDiagnostics,
) {
  val vorpremiere: Boolean get() = edition == "vorpremiere"

  fun state(id: String): WxExhibitState =
    exhibits.firstOrNull { it.id == id } ?: throw IllegalArgumentException("wrapped.exhibits: no exhibit $id")

  fun track(index: Int): WxTrack =
    tracks.getOrNull(index) ?: throw IllegalArgumentException("wrapped.tracks: reference $index out of range")

  fun artist(index: Int): WxArtist =
    artists.getOrNull(index) ?: throw IllegalArgumentException("wrapped.artists: reference $index out of range")

  val availableCount: Int get() = exhibits.count { it.available }
}

/** Path-tracking reader over one JSON object. */
private class WReader(private val obj: JSONObject, private val path: String) {
  private fun at(key: String) = "$path.$key"

  private fun raw(key: String): Any {
    if (!obj.has(key)) fail(at(key), "is missing")
    return obj.get(key)
  }

  fun isNull(key: String): Boolean = raw(key) == JSONObject.NULL

  fun str(key: String): String = wStr(raw(key), at(key))
  fun nstr(key: String): String? = if (isNull(key)) null else str(key)
  fun bool(key: String): Boolean = raw(key) as? Boolean ?: fail(at(key), "must be a boolean")
  fun int(key: String, min: Long = Int.MIN_VALUE.toLong(), max: Long = Int.MAX_VALUE.toLong()): Int =
    wInt(raw(key), at(key), min, max)
  fun long(key: String, min: Long, max: Long): Long = wLong(raw(key), at(key), min, max)
  fun nint(key: String, min: Long = Int.MIN_VALUE.toLong(), max: Long = Int.MAX_VALUE.toLong()): Int? =
    if (isNull(key)) null else int(key, min, max)
  fun num(key: String, min: Double = Double.NEGATIVE_INFINITY, max: Double = Double.POSITIVE_INFINITY): Double =
    wNum(raw(key), at(key), min, max)
  fun nnum(key: String): Double? = if (isNull(key)) null else num(key)
  fun hex(key: String): String = str(key).also { if (!HEX_RE.matches(it)) fail(at(key), "must be an uppercase #RRGGBB colour (got $it)") }
  fun date(key: String): String = str(key).also { if (!DATE_RE.matches(it)) fail(at(key), "must be a YYYY-MM-DD date (got $it)") }
  fun ldt(key: String): String = str(key).also { if (!LOCAL_DT_RE.matches(it)) fail(at(key), "must be an ISO 8601 datetime with offset (got $it)") }
  fun one(key: String, allowed: Collection<String>): String =
    str(key).also { if (it !in allowed) fail(at(key), "must be one of ${allowed.joinToString(", ")} (got $it)") }
  fun obj(key: String): WReader = WReader(raw(key) as? JSONObject ?: fail(at(key), "must be an object"), at(key))
  fun nobj(key: String): WReader? = if (isNull(key)) null else obj(key)
  fun arr(key: String, minLen: Int = 0, maxLen: Int = Int.MAX_VALUE): WArray {
    val array = raw(key) as? JSONArray ?: fail(at(key), "must be an array")
    if (array.length() < minLen || array.length() > maxLen) {
      fail(at(key), "must have between $minLen and $maxLen items (got ${array.length()})")
    }
    return WArray(array, at(key))
  }
}

private class WArray(val array: JSONArray, val path: String) {
  val size: Int get() = array.length()
  fun itemPath(i: Int) = "$path[$i]"
  fun <T> objects(decode: (WReader) -> T): List<T> = (0 until size).map { i ->
    decode(WReader(array.get(i) as? JSONObject ?: fail(itemPath(i), "must be an object"), itemPath(i)))
  }
  fun ints(min: Long = Int.MIN_VALUE.toLong(), max: Long = Int.MAX_VALUE.toLong()): IntArray =
    IntArray(size) { i -> wInt(array.get(i), itemPath(i), min, max) }
  fun nints(min: Long = Int.MIN_VALUE.toLong(), max: Long = Int.MAX_VALUE.toLong()): List<Int?> =
    (0 until size).map { i -> if (array.get(i) == JSONObject.NULL) null else wInt(array.get(i), itemPath(i), min, max) }
  fun nums(): DoubleArray = DoubleArray(size) { i -> wNum(array.get(i), itemPath(i), Double.NEGATIVE_INFINITY, Double.POSITIVE_INFINITY) }
  fun strings(): List<String> = (0 until size).map { i -> wStr(array.get(i), itemPath(i)) }
  fun arrays(minLen: Int, maxLen: Int): List<WArray> = (0 until size).map { i ->
    val inner = array.get(i) as? JSONArray ?: fail(itemPath(i), "must be an array")
    if (inner.length() < minLen || inner.length() > maxLen) {
      fail(itemPath(i), "must have between $minLen and $maxLen items (got ${inner.length()})")
    }
    WArray(inner, itemPath(i))
  }
}

private fun fail(path: String, problem: String): Nothing =
  throw IllegalArgumentException("wrapped.$path: $problem")

private fun wStr(value: Any, path: String): String = value as? String ?: fail(path, "must be a string")

private fun wLong(value: Any, path: String, min: Long, max: Long): Long {
  // Android's org.json yields Integer/Long/Double; the desktop artifact used in JVM tests may also
  // yield BigInteger/BigDecimal. Accept every integral Number, reject fractions and non-numbers.
  val result = when (value) {
    is Int -> value.toLong()
    is Long -> value
    is Number -> {
      val decimal = try {
        java.math.BigDecimal(value.toString())
      } catch (_: NumberFormatException) {
        fail(path, "must be an integer")
      }
      if (decimal.stripTrailingZeros().scale() > 0) fail(path, "must be an integer")
      try {
        decimal.longValueExact()
      } catch (_: ArithmeticException) {
        fail(path, "must be an integer within 64 bits")
      }
    }
    else -> fail(path, "must be an integer")
  }
  if (result < min || result > max) fail(path, "must be between $min and $max (got $result)")
  return result
}

private fun wInt(value: Any, path: String, min: Long, max: Long): Int = wLong(value, path, min, max).toInt()

private fun wNum(value: Any, path: String, min: Double, max: Double): Double {
  val result = (value as? Number)?.toDouble() ?: fail(path, "must be a number")
  if (!result.isFinite()) fail(path, "must be finite")
  if (result < min || result > max) fail(path, "must be between $min and $max (got $result)")
  return result
}

private fun moment(r: WReader) = WxMoment(
  atLocal = r.ldt("at_local"), date = r.date("date"), dayIndex = r.int("day_index", 0, 365),
  minuteOfDay = r.int("minute_of_day", 0, 1439), track = r.int("track", 0),
)

private fun span(r: WReader) = WxSpan(
  days = r.int("days", 0), start = r.date("start"), end = r.date("end"),
  startIndex = r.int("start_index", 0, 365), endIndex = r.int("end_index", 0, 365),
)

private fun perWall(r: WReader) = WxPerWall(r.hex("nacht"), r.hex("tag"), r.hex("pigment"))
private fun wallColors(r: WReader) = WxWallColors(r.hex("bg"), r.hex("ink"), r.hex("muted"), r.hex("grisaille"))

private fun sparseDaily(a: WArray): IntArray {
  val flat = a.ints(0)
  if (flat.size % 2 != 0) fail(a.path, "must be a flat [day_index, plays, …] list of even length")
  var previous = -1
  for (i in flat.indices step 2) {
    if (flat[i] > 365 || flat[i] <= previous) fail(a.itemPath(i), "day indices must ascend within 0..365")
    previous = flat[i]
  }
  return flat
}

private fun binge(r: WReader) = WxBinge(r.date("date"), r.int("plays", 0))

internal object LoggeRythmWrappedModel {
  fun parse(json: String): WrappedExhibitionModel {
    val root = try {
      JSONObject(json)
    } catch (error: org.json.JSONException) {
      throw IllegalArgumentException("wrapped.root: payload is not a JSON object (${error.message})")
    }
    return parse(root)
  }

  fun parse(rootObject: JSONObject): WrappedExhibitionModel {
    val r = WReader(rootObject, "root")
    val schemaVersion = r.int("schema_version")
    if (schemaVersion != 1) fail("root.schema_version", "must be 1 (got $schemaVersion)")
    val revision = if (rootObject.has("revision")) r.int("revision", 0) else null
    if (revision == null || revision < WRAPPED_MIN_REVISION) {
      throw IllegalArgumentException(
        "Hörjahr: Der Server liefert eine ältere Ausstellung (Revision ${revision ?: "fehlt"}); bitte später erneut laden.",
      )
    }
    val unikat = r.str("unikat")
    if (!Regex("^[0-9A-F]{4}$").matches(unikat)) fail("root.unikat", "must be 4 uppercase hex digits (got $unikat)")

    val paletteR = r.obj("palette")
    val pigments = paletteR.arr("pigments", 5, 5).objects { p ->
      WxPigment(
        idx = p.int("idx", 0, 4), role = p.one("role", WRAPPED_PIGMENT_ROLES), pigmentId = p.str("pigment_id"),
        nameDe = p.str("name_de"), nameEn = p.str("name_en"), plainDe = p.str("plain_de"), plainEn = p.str("plain_en"),
        hex = p.hex("hex"),
        oklch = p.arr("oklch", 3, 3).nums().toList(), onWall = perWall(p.obj("on_wall")), text = perWall(p.obj("text")),
        clamped = p.bool("clamped"), share = p.num("share", 0.0, 1.0), sharePct = p.int("share_pct", 0, 100),
        dominantMonth = p.nint("dominant_month", 1, 12), topCoverTrack = p.nint("top_cover_track", 0),
      )
    }
    pigments.forEachIndexed { i, p ->
      if (p.idx != i) fail("root.palette.pigments[$i].idx", "must equal its position $i")
      if (p.role != WRAPPED_PIGMENT_ROLES[i]) fail("root.palette.pigments[$i].role", "must be ${WRAPPED_PIGMENT_ROLES[i]}")
    }
    val wallsR = paletteR.obj("walls")
    val palette = WxPalette(
      source = paletteR.one("source", listOf("covers", "monochrome")),
      defaultWall = paletteR.one("default_wall", listOf("nacht", "tag")),
      walls = WxWalls(wallColors(wallsR.obj("nacht")), wallColors(wallsR.obj("tag")), wallColors(wallsR.obj("pigment"))),
      gold = paletteR.arr("gold", 3, 3).strings().onEachIndexed { i, g ->
        if (!HEX_RE.matches(g)) fail("root.palette.gold[$i]", "must be an uppercase #RRGGBB colour (got $g)")
      },
      pigments = pigments,
      coversSampled = paletteR.int("covers_sampled", 0),
    )

    val tc = r.obj("tempo_clock")
    val tempo = WxTempoClock(tc.num("bpm", 40.0, 220.0), tc.one("source", listOf("measured", "default")), tc.int("coverage_pct", 0, 100))

    val t = r.obj("totals")
    val totals = WxTotals(
      playCount = t.int("play_count", 0), listeningSec = t.int("listening_sec", 0),
      uniqueRecordings = t.int("unique_recordings", 0), uniqueArtists = t.int("unique_artists", 0),
      uniqueAlbums = t.int("unique_albums", 0), newArtists = t.int("new_artists", 0), activeDays = t.int("active_days", 0),
      totalDays = t.int("total_days", 0), daysInYear = t.int("days_in_year", 365, 366),
      avgActiveDaySec = t.int("avg_active_day_sec", 0), sessions = t.int("sessions", 0),
      avgSessionSec = t.int("avg_session_sec", 0), sessionsOver3h = t.int("sessions_over_3h", 0),
      jan1Weekday = t.int("jan1_weekday", 0, 6),
    )

    val st = r.obj("streaks")
    val streaks = WxStreaks(
      longest = st.nobj("longest")?.let(::span),
      current = st.nobj("current")?.let(::span),
      longestGap = st.nobj("longest_gap")?.let { WxGap(span(it), moment(it.obj("comeback"))) },
    )

    val tracks = r.arr("tracks").objects { x ->
      WxTrack(
        key = x.str("key"), deezerId = x.str("deezer_id"), deezerIds = x.arr("deezer_ids", 1).strings(),
        title = x.str("title"), artist = x.str("artist"), artistId = x.str("artist_id"), album = x.str("album"),
        albumId = x.str("album_id"), cover = x.nstr("cover"), durationSec = x.int("duration_sec", 0), pigment = x.int("pigment", 0, 5),
      )
    }
    val artists = r.arr("artists").objects { x -> WxArtist(x.str("key"), x.str("artist_id"), x.str("name"), x.int("pigment", 0, 5)) }
    val calendar = r.arr("calendar").objects { x ->
      WxDayCell(x.int("day_index", 0, 365), x.int("sec", 0), x.int("plays", 0), x.nint("pigment", 0, 5), x.nint("top_track", 0))
    }
    val months = r.arr("months", 12, 12).objects { x ->
      WxMonth(
        month = x.int("month", 1, 12), elapsed = x.bool("elapsed"), sec = x.int("sec", 0), plays = x.int("plays", 0),
        activeDays = x.int("active_days", 0), pigment = x.nint("pigment", 0, 5),
        top = x.arr("top", 0, 3).objects { e -> WxRankedPlays(e.int("track", 0), e.int("plays", 1)) },
        newArtists = x.int("new_artists", 0),
      )
    }
    val exhibits = r.arr("exhibits", 16, 16).objects { x ->
      WxExhibitState(
        id = x.one("id", WRAPPED_EXHIBIT_IDS), number = x.int("number", 1, 16),
        hall = if (x.isNull("hall")) null else x.one("hall", listOf("saal_1", "saal_2", "saal_3")),
        available = x.bool("available"),
        reason = if (x.isNull("reason")) null else x.one("reason", UNAVAILABLE_REASONS),
        detailDe = x.nstr("detail_de"), detailEn = x.nstr("detail_en"),
      )
    }

    val v = r.obj("vernissage")
    val pointCount = v.int("point_count", 0, 6000)
    val points = v.arr("points").ints()
    if (points.size != pointCount * 4) fail("root.vernissage.points", "must hold 4 ints per point (${pointCount * 4}, got ${points.size})")
    for (i in 0 until pointCount) {
      if (points[i * 4] !in 0..365) fail("root.vernissage.points[${i * 4}]", "day_index out of range")
      if (points[i * 4 + 1] !in 0..1439) fail("root.vernissage.points[${i * 4 + 1}]", "minute_of_day out of range")
      if (points[i * 4 + 2] !in 0..5) fail("root.vernissage.points[${i * 4 + 2}]", "pigment out of range")
      if (points[i * 4 + 3] !in 0..3) fail("root.vernissage.points[${i * 4 + 3}]", "weight out of range")
    }
    val vernissage = WxVernissage(points, pointCount, v.bool("sampled"), v.num("plays_per_point", 0.0), v.int("grisaille_pct", 0, 100))

    val et = r.obj("erster_ton")
    val ersterTon = WxErsterTon(
      first = moment(et.obj("first")), firstTrackPlaysInYear = et.int("first_track_plays_in_year", 1),
      last = moment(et.obj("last")), firstIsLast = et.bool("first_is_last"),
      firstLike = et.nobj("first_like")?.let { l ->
        WxLike(l.ldt("at_local"), l.date("date"), l.str("deezer_id"), l.str("title"), l.str("artist"), l.nstr("cover"))
      },
    )

    val pigmentEx = r.nobj("pigment")?.arr("tiles", 1, 50)?.objects { x -> WxTile(x.int("track", 0), x.int("sec", 0), x.int("pigment", 0, 4)) }

    val bohrkern = r.nobj("bohrkern")?.let { b ->
      val d = b.obj("heaviest_day")
      WxBohrkern(
        heaviestDay = WxDay(d.date("date"), d.int("day_index", 0, 365), d.int("sec", 0), d.int("plays", 0), d.int("top_track", 0)),
        longestSession = b.nobj("longest_session")?.let { s ->
          WxSession(
            s.ldt("start_local"), s.ldt("end_local"), s.date("date"), s.int("duration_sec", 0), s.int("track_count", 0),
            s.arr("tracks", 0, 60).ints(0).toList(),
          )
        },
        equivalents = b.arr("equivalents", 0, 2).objects { e ->
          WxEquivalent(
            e.one("kind", listOf("top_track_loops", "top_album_runs")), e.int("times", 1), e.int("unit_sec", 0),
            e.nint("track", 0), e.nstr("album_title"), e.nstr("album_artist"),
          )
        },
      )
    }

    val jahresuhr = r.nobj("jahresuhr")?.let { j ->
      WxJahresuhr(
        matrix = j.arr("matrix", 12, 12).arrays(24, 24).map { it.ints(0) },
        hourTopTrack = j.arr("hour_top_track", 24, 24).nints(0),
        peakHour = j.int("peak_hour", 0, 23), nightSharePct = j.int("night_share_pct", 0, 100),
        weekendSharePct = j.int("weekend_share_pct", 0, 100),
        latestNight = j.nobj("latest_night")?.let(::moment), earliestMorning = j.nobj("earliest_morning")?.let(::moment),
        weekdayTopTrack = j.nint("weekday_top_track", 0), weekendTopTrack = j.nint("weekend_top_track", 0),
      )
    }

    val webteppich = r.nobj("webteppich")?.let { w ->
      val b = w.obj("busiest_month")
      WxWebteppich(b.int("month", 1, 12), b.int("active_days", 0), w.int("weeks", 1, 54))
    }

    val fries = r.nobj("fries")?.let { f ->
      val d = f.nobj("discovery_month")
      WxFries(
        seasons = f.arr("seasons", 0, 4).objects { s ->
          WxSeason(
            s.one("season", listOf("winter", "fruehling", "sommer", "herbst")), s.arr("months").ints(1, 12).toList(),
            s.nint("top_track", 0), s.int("sec", 0),
          )
        },
        busiestMonth = f.int("busiest_month", 1, 12),
        discoveryMonth = d?.int("month", 1, 12), discoveryNewArtists = d?.int("new_artists", 0),
      )
    }

    val shift = { s: WReader -> WxShift(s.int("artist", 0), s.int("h1_share_pct", 0, 100), s.int("h2_share_pct", 0, 100)) }
    val fluss = r.nobj("fluss")?.let { f ->
      val loyal = f.obj("loyal")
      WxFluss(
        layers = f.arr("layers", 3, 8).objects { l ->
          WxLayer(l.int("artist", 0), l.arr("values", 12, 12).ints(0), l.arr("y0", 12, 12).nums())
        },
        yMin = f.num("y_min"), yMax = f.num("y_max"), monthsElapsed = f.int("months_elapsed", 0, 12),
        loyalArtist = loyal.int("artist", 0), loyalMonths = loyal.int("months", 0, 12),
        riser = f.nobj("riser")?.let(shift), fader = f.nobj("fader")?.let(shift),
        halvesComparable = f.bool("halves_comparable"),
        strohfeuer = f.nobj("strohfeuer")?.let { s ->
          WxStrohfeuer(s.int("artist", 0), s.int("plays", 0), s.int("window_plays", 0), s.int("share_pct", 0, 100), s.date("start"), s.date("end"))
        },
      )
    }

    val sternbild = r.nobj("sternbild")?.let { s ->
      WxSternbild(
        nodes = s.arr("nodes", 0, 60).objects { n ->
          WxStar(
            n.int("artist", 0), n.num("x"), n.num("y"), n.int("plays", 0), n.int("sec", 0), n.date("first_ever"),
            n.bool("is_new"), n.nint("discovery_month", 1, 12), n.num("recency", 0.0, 1.0), n.nint("constellation", 0),
          )
        },
        edges = s.arr("edges", 0, 150).objects { e -> WxEdge(e.int("a", 0), e.int("b", 0), e.int("w", 1)) },
        constellations = s.arr("constellations", 0, 6).objects { c ->
          WxConstellation(c.int("id", 0), c.int("name_artist", 0), c.arr("members").ints(0).toList())
        },
        uniqueArtists = s.int("unique_artists", 0), newArtists = s.int("new_artists", 0),
        newPerMonth = s.arr("new_per_month", 12, 12).ints(0).toList(), klangvielfalt = s.int("klangvielfalt", 0, 100),
        top10SharePct = s.int("top10_share_pct", 0, 100),
        breakout = s.nobj("breakout")?.let { b ->
          WxBreakout(b.int("artist", 0), b.ldt("first_local"), b.int("first_track", 0), b.int("rank", 1), b.int("days_to_top10", 0))
        },
        collaborator = s.nobj("collaborator")?.let { c -> WxCollaborator(c.str("name"), c.str("artist_id"), c.int("plays", 0)) },
      )
    }

    val plattenregal = r.nobj("plattenregal")?.let { p ->
      val d = p.nobj("durchgehoert")
      val era = p.nobj("era")
      era?.arr("decades")?.objects { x -> x.int("decade") to x.int("albums", 0) }
      WxPlattenregal(
        albums = p.arr("albums", 3, 12).objects { a ->
          WxAlbum(
            a.str("album_id"), a.str("title"), a.str("artist"), a.nstr("cover"), a.int("plays", 0), a.int("sec", 0),
            a.int("distinct_played", 0), a.nint("track_count", 0),
            if (a.isNull("track_count_source")) null else a.one("track_count_source", listOf("saved", "deezer")),
            if (a.isNull("complete")) null else a.bool("complete"), a.nint("release_year"), a.int("pigment", 0, 5), a.int("top_track", 0),
          )
        },
        albumsCount = p.int("albums_count", 0), completeCount = p.int("complete_count", 0),
        durchgehoertAlbum = d?.int("album", 0), durchgehoertRuns = d?.int("runs", 1), eraOldest = era?.int("oldest"),
      )
    }

    val salon = r.nobj("salon")?.let { s ->
      val portraits = s.arr("artists", 3, 9).objects { a ->
        WxPortrait(
          a.int("artist", 0), a.int("rank", 1, 9), a.int("plays", 0), a.int("sec", 0), a.int("share_pct", 0, 100),
          a.int("distinct_tracks", 0), a.int("top_track", 0), a.ldt("first_local"), a.nstr("picture"), a.nstr("picture_error"),
          a.one("frame", listOf("gold", "lack", "eiche", "zinn")),
        )
      }
      WxSalon(portraits, s.int("deepest", 0, (portraits.size - 1).toLong()))
    }

    val relief = r.nobj("relief")?.let { x ->
      val bpmTrack = { b: WReader -> WxBpmTrack(b.int("track", 0), b.int("bpm", 0)) }
      val dp = x.obj("dayparts")
      val peak = x.obj("peak")
      WxRelief(
        coveragePct = x.int("coverage_pct", 0, 100), measuredPlays = x.int("measured_plays", 0), medianBpm = x.int("median_bpm", 0),
        minBpm = x.int("min_bpm", 0), maxBpm = x.int("max_bpm", 0), slowest = bpmTrack(x.obj("slowest")), fastest = bpmTrack(x.obj("fastest")),
        grid = x.arr("grid", 12, 12).arrays(24, 24).map { row ->
          Array(24) { i -> if (row.array.get(i) == JSONObject.NULL) null else wNum(row.array.get(i), row.itemPath(i), 0.0, 1000.0) }
        },
        counts = x.arr("counts", 12, 12).arrays(24, 24).map { it.ints(0) },
        dayparts = linkedMapOf(
          "morgens" to dp.nint("morgens"), "tags" to dp.nint("tags"), "abends" to dp.nint("abends"), "nachts" to dp.nint("nachts"),
        ),
        fastestMonth = x.nint("fastest_month", 1, 12),
        peakMonth = peak.int("month", 1, 12), peakHour = peak.int("hour", 0, 23), peakBpm = peak.int("bpm", 0),
      )
    }

    val dieFuenf = r.nobj("die_fuenf")?.let { f ->
      val entries = f.arr("entries", 3, 5).objects { e ->
        WxFiveEntry(
          e.int("track", 0), e.int("rank", 1, 5), e.int("plays", 0), e.int("sec", 0), e.int("share_pct", 0, 100),
          e.ldt("first_local"), binge(e.obj("binge")), sparseDaily(e.arr("daily")),
        )
      }
      entries.forEachIndexed { i, e -> if (e.rank != i + 1) fail("root.die_fuenf.entries[$i].rank", "must be ${i + 1}") }
      val guess = f.arr("guess_ranks", 3, 3).ints(1, entries.size.toLong()).toList()
      if (1 !in guess) fail("root.die_fuenf.guess_ranks", "must contain rank 1")
      WxDieFuenf(entries, guess)
    }

    val ohrwurm = r.nobj("ohrwurm")?.let { o ->
      val week = o.obj("peak_week")
      val pause = o.nobj("longest_pause")
      pause?.date("end")
      WxOhrwurm(
        track = o.int("track", 0), plays = o.int("plays", 0), sec = o.int("sec", 0), sharePct = o.int("share_pct", 0, 100),
        daysPlayed = o.int("days_played", 0), firstEverLocal = o.ldt("first_ever_local"),
        firstInYearLocal = o.ldt("first_in_year_local"), lastInYearLocal = o.ldt("last_in_year_local"),
        peakWeekStart = week.date("start"), peakWeekPlays = week.int("plays", 0),
        longestPauseDays = pause?.int("days", 1), longestPauseStart = pause?.date("start"),
        topHour = o.int("top_hour", 0, 23), sessionOpenerDays = o.int("session_opener_days", 0), binge = binge(o.obj("binge")),
        outplayedArtists = o.int("outplayed_artists", 0), loops = o.int("loops", 0), daily = sparseDaily(o.arr("daily")),
      )
    }

    val selbst = r.nobj("selbstportraet")?.let { s ->
      val axes = s.arr("axes", 6, 6).objects { a ->
        WxAxis(a.one("axis", WRAPPED_AXIS_IDS), a.nint("value", 0, 100), a.nnum("raw"), a.str("raw_label_de"), a.str("raw_label_en"))
      }
      axes.forEachIndexed { i, a -> if (a.axis != WRAPPED_AXIS_IDS[i]) fail("root.selbstportraet.axes[$i].axis", "must be ${WRAPPED_AXIS_IDS[i]}") }
      val arch = s.obj("archetype")
      arch.num("distance", 0.0)
      val nb = s.obj("neighbour")
      nb.str("id")
      nb.num("distance", 0.0)
      WxSelbstportraet(
        axes = axes,
        archetype = WxArchetype(arch.str("id"), arch.str("name_de"), arch.str("name_en"), arch.str("meaning_de"), arch.str("meaning_en")),
        neighbourDe = nb.str("name_de"), neighbourEn = nb.str("name_en"),
        traits = s.arr("traits", 3, 3).objects { x -> WxTrait(x.one("axis", WRAPPED_AXIS_IDS), x.str("text_de"), x.str("text_en")) },
      )
    }

    val dg = r.obj("diagnostics")
    val snap = dg.obj("snapshot")
    snap.bool("cache_hit")
    snap.str("built_at")
    val diagnostics = WxDiagnostics(
      tz = dg.str("tz"), cutoffLocal = dg.ldt("cutoff_local"), signaturSampled = dg.bool("signatur_sampled"),
      playsPerPoint = dg.num("plays_per_point", 0.0), grisaillePct = dg.int("grisaille_pct", 0, 100),
      coversConsidered = dg.int("covers_considered", 0),
      coversFailed = dg.arr("covers_failed").objects { c -> WxCoverFailure(c.str("url"), c.nint("track", 0), c.str("error")) },
      playsWithoutCover = dg.int("plays_without_cover", 0),
      artistPicturesFailed = dg.arr("artist_pictures_failed").objects { a -> WxNamedFailure(a.str("artist_id"), a.str("name"), a.str("error")) },
      albumMetaFailed = dg.arr("album_meta_failed").objects { a -> WxNamedFailure(a.str("album_id"), a.str("title"), a.str("error")) },
      bpmCoveragePct = dg.int("bpm_coverage_pct", 0, 100),
    )

    r.str("period_start")
    r.str("period_end")
    r.str("generated_at")
    val user = r.obj("user")
    user.str("avatar_url")

    val fin = r.obj("finissage")
    val sum = fin.obj("summary")
    val summary = WxSummary(
      listeningMin = sum.int("listening_min", 0), peakHour = sum.int("peak_hour", 0, 23),
      topArtists = sum.arr("top_artists", 1, 5).objects { a ->
        WxSummaryArtist(
          a.int("artist", 0), a.int("rank", 1, 5), a.int("sec", 0), a.int("plays", 1), a.nstr("picture"), a.nstr("picture_error"),
        )
      },
      topTracks = sum.arr("top_tracks", 1, 5).objects { x ->
        WxSummaryTrack(x.int("track", 0), x.int("rank", 1, 5), x.int("plays", 1), x.int("sec", 0))
      },
    )

    val model = WrappedExhibitionModel(
      revision = revision,
      snapshotId = r.str("snapshot_id"), year = r.int("year", 2000, 9999), tz = r.str("tz"),
      edition = r.one("edition", listOf("vorpremiere", "jahresausgabe")), cutoffLocal = r.ldt("cutoff_local"),
      unikat = unikat, seed = r.long("seed", 0, 4294967295L), displayName = user.str("display_name"),
      palette = palette, tempo = tempo, totals = totals, streaks = streaks, tracks = tracks, artists = artists,
      calendar = calendar, months = months, exhibits = exhibits, vernissage = vernissage, ersterTon = ersterTon,
      pigment = pigmentEx, bohrkern = bohrkern, jahresuhr = jahresuhr, webteppich = webteppich, fries = fries,
      fluss = fluss, sternbild = sternbild, plattenregal = plattenregal, salon = salon, relief = relief,
      dieFuenf = dieFuenf, ohrwurm = ohrwurm, selbstportraet = selbst,
      finissageLast = moment(fin.obj("last")), finissageSummary = summary, diagnostics = diagnostics,
    )
    validate(model)
    return model
  }

  private fun validate(m: WrappedExhibitionModel) {
    val payloads = mapOf(
      "pigment" to m.pigment, "bohrkern" to m.bohrkern, "jahresuhr" to m.jahresuhr, "webteppich" to m.webteppich,
      "fries" to m.fries, "fluss" to m.fluss, "sternbild" to m.sternbild, "plattenregal" to m.plattenregal,
      "salon" to m.salon, "relief" to m.relief, "die_fuenf" to m.dieFuenf, "ohrwurm" to m.ohrwurm,
      "selbstportraet" to m.selbstportraet,
    )
    m.exhibits.forEachIndexed { i, s ->
      val path = "exhibits[$i]"
      if (s.id != WRAPPED_EXHIBIT_IDS[i]) fail("$path.id", "must be ${WRAPPED_EXHIBIT_IDS[i]} at position $i")
      if (s.number != i + 1) fail("$path.number", "must be ${i + 1}")
      if (s.hall != WRAPPED_EXHIBIT_HALLS[s.id]) fail("$path.hall", "must be ${WRAPPED_EXHIBIT_HALLS[s.id]}")
      val allNull = s.reason == null && s.detailDe == null && s.detailEn == null
      val allSet = s.reason != null && s.detailDe != null && s.detailEn != null
      if (s.available && !allNull) fail("$path.reason", "reason/detail must be null when available")
      if (!s.available && !allSet) fail("$path.reason", "reason/detail_de/detail_en are required when unavailable")
      if (s.id in setOf("vernissage", "erster_ton", "finissage")) {
        if (!s.available) fail("$path.available", "${s.id} is always available")
      } else {
        val payload = payloads.getValue(s.id)
        if (s.available && payload == null) fail(s.id, "payload is null although the exhibit is available")
        if (!s.available && payload != null) fail(s.id, "payload must be null when the exhibit is unavailable")
      }
    }
    val nt = m.tracks.size
    val na = m.artists.size
    fun track(ref: Int?, path: String) { if (ref != null && ref !in 0 until nt) fail(path, "reference $ref is out of range (0..${nt - 1})") }
    fun artist(ref: Int?, path: String) { if (ref != null && ref !in 0 until na) fail(path, "reference $ref is out of range (0..${na - 1})") }
    fun ref(value: Int?, size: Int, path: String) { if (value != null && value !in 0 until size) fail(path, "reference $value is out of range (0..${size - 1})") }

    m.calendar.forEachIndexed { i, c ->
      if (c.dayIndex != i) fail("calendar[$i].day_index", "must be $i")
      track(c.topTrack, "calendar[$i].top_track")
    }
    m.months.forEachIndexed { i, mo ->
      if (mo.month != i + 1) fail("months[$i].month", "must be ${i + 1}")
      mo.top.forEachIndexed { j, e -> track(e.track, "months[$i].top[$j].track") }
    }
    m.palette.pigments.forEachIndexed { i, p -> track(p.topCoverTrack, "palette.pigments[$i].top_cover_track") }
    m.streaks.longestGap?.let { track(it.comeback.track, "streaks.longest_gap.comeback.track") }
    track(m.ersterTon.first.track, "erster_ton.first.track")
    track(m.ersterTon.last.track, "erster_ton.last.track")
    track(m.finissageLast.track, "finissage.last.track")
    val summary = m.finissageSummary
    summary.topArtists.forEachIndexed { i, a ->
      artist(a.artist, "finissage.summary.top_artists[$i].artist")
      if (a.rank != i + 1) fail("finissage.summary.top_artists[$i].rank", "must be ${i + 1}")
      if ((a.picture == null) == (a.pictureError == null)) {
        fail("finissage.summary.top_artists[$i]", "exactly one of picture and picture_error must be set")
      }
    }
    summary.topTracks.forEachIndexed { i, x ->
      track(x.track, "finissage.summary.top_tracks[$i].track")
      if (x.rank != i + 1) fail("finissage.summary.top_tracks[$i].rank", "must be ${i + 1}")
    }
    if (summary.listeningMin != m.totals.listeningSec / 60) {
      fail("finissage.summary.listening_min", "must be ${m.totals.listeningSec / 60} (totals.listening_sec / 60)")
    }
    if (m.palette.pigments.map { it.plainDe }.toSet().size != m.palette.pigments.size) {
      fail("palette.pigments", "plain_de must be unique")
    }
    if (m.streaks.longest == null) fail("streaks.longest", "missing although the year has plays")
    m.pigment?.forEachIndexed { i, tile -> track(tile.track, "pigment.tiles[$i].track") }
    m.bohrkern?.let { b ->
      track(b.heaviestDay.topTrack, "bohrkern.heaviest_day.top_track")
      b.longestSession?.tracks?.forEachIndexed { i, x -> track(x, "bohrkern.longest_session.tracks[$i]") }
      b.equivalents.forEachIndexed { i, e -> track(e.track, "bohrkern.equivalents[$i].track") }
    }
    m.jahresuhr?.let { j ->
      j.hourTopTrack.forEachIndexed { i, x -> track(x, "jahresuhr.hour_top_track[$i]") }
      track(j.latestNight?.track, "jahresuhr.latest_night.track")
      track(j.earliestMorning?.track, "jahresuhr.earliest_morning.track")
      track(j.weekdayTopTrack, "jahresuhr.weekday_top_track")
      track(j.weekendTopTrack, "jahresuhr.weekend_top_track")
    }
    m.fries?.seasons?.forEachIndexed { i, s -> track(s.topTrack, "fries.seasons[$i].top_track") }
    m.fluss?.let { f ->
      f.layers.forEachIndexed { i, l -> artist(l.artist, "fluss.layers[$i].artist") }
      artist(f.loyalArtist, "fluss.loyal.artist")
      artist(f.riser?.artist, "fluss.riser.artist")
      artist(f.fader?.artist, "fluss.fader.artist")
      artist(f.strohfeuer?.artist, "fluss.strohfeuer.artist")
    }
    m.sternbild?.let { s ->
      s.nodes.forEachIndexed { i, n ->
        artist(n.artist, "sternbild.nodes[$i].artist")
        ref(n.constellation, s.constellations.size, "sternbild.nodes[$i].constellation")
      }
      s.edges.forEachIndexed { i, e ->
        ref(e.a, s.nodes.size, "sternbild.edges[$i].a")
        ref(e.b, s.nodes.size, "sternbild.edges[$i].b")
      }
      s.constellations.forEachIndexed { i, c ->
        artist(c.nameArtist, "sternbild.constellations[$i].name_artist")
        c.members.forEachIndexed { j, x -> ref(x, s.nodes.size, "sternbild.constellations[$i].members[$j]") }
      }
      s.breakout?.let { b ->
        artist(b.artist, "sternbild.breakout.artist")
        track(b.firstTrack, "sternbild.breakout.first_track")
      }
    }
    m.plattenregal?.let { p ->
      p.albums.forEachIndexed { i, a -> track(a.topTrack, "plattenregal.albums[$i].top_track") }
      ref(p.durchgehoertAlbum, p.albums.size, "plattenregal.durchgehoert.album")
    }
    m.salon?.artists?.forEachIndexed { i, a ->
      artist(a.artist, "salon.artists[$i].artist")
      track(a.topTrack, "salon.artists[$i].top_track")
      if (a.rank != i + 1) fail("salon.artists[$i].rank", "must be ${i + 1}")
    }
    m.relief?.let { r ->
      track(r.slowest.track, "relief.slowest.track")
      track(r.fastest.track, "relief.fastest.track")
    }
    m.dieFuenf?.entries?.forEachIndexed { i, e -> track(e.track, "die_fuenf.entries[$i].track") }
    m.ohrwurm?.let { track(it.track, "ohrwurm.track") }
    m.diagnostics.coversFailed.forEachIndexed { i, c -> track(c.track, "diagnostics.covers_failed[$i].track") }
  }
}

/** Strings catalog handed over from JS (`exhibitionStringsJson`), both locales. */
internal class WrappedStrings private constructor(
  private val templates: Map<String, String>,
  private val singular: Map<String, String>,
  val months: List<String>,
  val monthsShort: List<String>,
  val locale: String,
) {
  fun has(key: String): Boolean = templates.containsKey(key)

  fun t(key: String, vararg values: Pair<String, Any>): String {
    val template = templates[key] ?: throw IllegalArgumentException("wrapped.strings: unknown key $key")
    return fill(key, template, values)
  }

  /**
   * [t] for a count template: the singular form („1 Tag“, „1 Album“ …) when [count] is exactly 1.
   * A key without a singular form throws, so a count string never silently stays plural-only.
   */
  fun tn(key: String, count: Long, vararg values: Pair<String, Any>): String {
    val one = singular[key] ?: throw IllegalArgumentException("wrapped.strings: $key has no singular form (not a count key)")
    return if (count == 1L) fill(key, one, values) else t(key, *values)
  }

  fun tn(key: String, count: Int, vararg values: Pair<String, Any>): String = tn(key, count.toLong(), *values)

  private fun fill(key: String, template: String, values: Array<out Pair<String, Any>>): String {
    val map = values.toMap()
    return PLACEHOLDER.replace(template) { match ->
      val name = match.groupValues[1]
      val value = map[name] ?: throw IllegalArgumentException("wrapped.strings.$key: placeholder {$name} has no value")
      value.toString()
    }
  }

  companion object {
    private val PLACEHOLDER = Regex("\\{([a-zA-Z0-9_]+)\\}")

    /** Parses `{"de": {templates, singular, months, monthsShort}, "en": …}` and selects [locale]. */
    fun parse(json: String, locale: String): WrappedStrings {
      if (locale != "de" && locale != "en") throw IllegalArgumentException("wrapped.options.locale: must be de or en (got $locale)")
      val root = try {
        JSONObject(json)
      } catch (error: org.json.JSONException) {
        throw IllegalArgumentException("wrapped.strings: not a JSON object (${error.message})")
      }
      val catalog = root.optJSONObject(locale) ?: throw IllegalArgumentException("wrapped.strings.$locale: is missing")
      val templatesJson = catalog.optJSONObject("templates") ?: throw IllegalArgumentException("wrapped.strings.$locale.templates: is missing")
      val templates = templatesJson.keys().asSequence().associateWith { key ->
        templatesJson.get(key) as? String ?: throw IllegalArgumentException("wrapped.strings.$locale.templates.$key: must be a string")
      }
      val singularJson = catalog.optJSONObject("singular") ?: throw IllegalArgumentException("wrapped.strings.$locale.singular: is missing")
      val singular = singularJson.keys().asSequence().associateWith { key ->
        if (!templates.containsKey(key)) throw IllegalArgumentException("wrapped.strings.$locale.singular.$key: has no plural template")
        singularJson.get(key) as? String ?: throw IllegalArgumentException("wrapped.strings.$locale.singular.$key: must be a string")
      }
      fun list(key: String): List<String> {
        val array = catalog.optJSONArray(key) ?: throw IllegalArgumentException("wrapped.strings.$locale.$key: is missing")
        if (array.length() != 12) throw IllegalArgumentException("wrapped.strings.$locale.$key: must have 12 entries")
        return (0 until 12).map { i -> array.get(i) as? String ?: throw IllegalArgumentException("wrapped.strings.$locale.$key[$i]: must be a string") }
      }
      return WrappedStrings(templates, singular, list("months"), list("monthsShort"), locale)
    }
  }
}
