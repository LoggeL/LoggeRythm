package top.logge.loggerythm.player

import android.content.Context
import android.os.Build
import android.util.Log
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONException
import org.json.JSONObject

/*
 * Transition and mixer diagnostics: a durable, bounded on-device outbox that the JS uploader
 * collects (POST /api/diagnostics/events, docs/CLIENT_DIAGNOSTICS.md). Nothing here is shown to the
 * user. Every record is Log.e'd (tag LoggeRythmDiag); only categories the account opted into are
 * written to the outbox, and track ids only with their own opt-in. No names, emails or titles are
 * ever recorded. The shape of every stored event already satisfies the server's upload schema
 * (api/app/schemas/diagnostics.py); record() enforces it, so a bad call site throws in JVM tests
 * instead of producing a 422 later.
 */

internal enum class LoggeRythmDiagnosticsKind(val wire: String) {
  SMART("smart"),
  DJ("dj"),
  MIXER("mixer"),
  /** Failures of background jobs (release notifications); shares the performance opt-in. */
  BACKGROUND("background"),
  /** Music alarm failures (source not playable, fallback used, ringtone failed). */
  ALARM("alarm"),
  ;

  companion object {
    fun parse(wire: String): LoggeRythmDiagnosticsKind =
      values().firstOrNull { it.wire == wire }
        ?: throw LoggeRythmDiagnosticsOutboxException("Unknown diagnostics kind '$wire'")
  }
}

/** The account's opt-in settings; everything is off until JS pushes them. */
internal data class LoggeRythmDiagnosticsConsent(
  /** Kinds smart and dj (privacy.diagnostics_transitions). */
  val transitions: Boolean = false,
  /** Kinds mixer and background (privacy.diagnostics_audio_performance). */
  val audioPerformance: Boolean = false,
  /** from_track_id / to_track_id (privacy.diagnostics_include_tracks); without it they are never written. */
  val includeTracks: Boolean = false,
) {
  fun allows(kind: LoggeRythmDiagnosticsKind): Boolean = when (kind) {
    LoggeRythmDiagnosticsKind.SMART, LoggeRythmDiagnosticsKind.DJ -> transitions
    LoggeRythmDiagnosticsKind.MIXER, LoggeRythmDiagnosticsKind.BACKGROUND, LoggeRythmDiagnosticsKind.ALARM -> audioPerformance
  }

  /** Only what both allow: the part of a change that withdraws something. */
  fun intersect(other: LoggeRythmDiagnosticsConsent) = LoggeRythmDiagnosticsConsent(
    transitions = transitions && other.transitions,
    audioPerformance = audioPerformance && other.audioPerformance,
    includeTracks = includeTracks && other.includeTracks,
  )

  val allowsAnything: Boolean get() = transitions || audioPerformance
}

internal class LoggeRythmDiagnosticsOutboxException(message: String, cause: Throwable? = null) :
  RuntimeException(message, cause)

/** The device fields every uploaded event carries. */
internal data class LoggeRythmDiagnosticsDevice(val model: String, val androidSdk: Int) {
  init {
    require(model.isNotEmpty() && model.length <= MAX_MODEL) {
      "Diagnostics device model must be 1..$MAX_MODEL characters, was ${model.length}"
    }
    require(androidSdk in 1..1000) { "Diagnostics android_sdk must be 1..1000, was $androidSdk" }
  }

  companion object {
    const val MAX_MODEL = 120

    /** Build.MODEL, trimmed and cut to the server's 120 characters. */
    fun current(): LoggeRythmDiagnosticsDevice {
      val model = (Build.MODEL ?: "").trim().take(MAX_MODEL)
      if (model.isEmpty()) {
        throw LoggeRythmDiagnosticsOutboxException("Build.MODEL is empty; diagnostics need a device model")
      }
      return LoggeRythmDiagnosticsDevice(model, Build.VERSION.SDK_INT)
    }
  }
}

/** One stored event. [detail] holds only Long, Boolean and short String values with snake_case keys. */
internal data class LoggeRythmDiagnosticEvent(
  /** Outbox order; monotonic across clears, so an uploader can acknowledge a prefix. */
  val seq: Long,
  val eventId: String,
  val createdAtMs: Long,
  val kind: LoggeRythmDiagnosticsKind,
  /** Stable kebab-case reason code. */
  val code: String,
  val detail: Map<String, Any>,
  val fromTrackId: String?,
  val toTrackId: String?,
  val appVersion: String,
) {
  fun toJson(): JSONObject = JSONObject().apply {
    put("type", LINE_EVENT)
    put("seq", seq)
    put("eventId", eventId)
    put("createdAtMs", createdAtMs)
    put("kind", kind.wire)
    put("code", code)
    put("detail", JSONObject().apply { detail.forEach { (key, value) -> put(key, value) } })
    fromTrackId?.let { put("fromTrackId", it) }
    toTrackId?.let { put("toTrackId", it) }
    put("appVersion", appVersion)
  }

  /** The server's upload shape (DiagnosticEventIn), snake_case keys in schema order. */
  fun toWire(device: LoggeRythmDiagnosticsDevice): Map<String, Any?> = wireEvent(
    eventId = eventId,
    createdAtMs = createdAtMs,
    kind = kind,
    code = code,
    detail = detail,
    fromTrackId = fromTrackId,
    toTrackId = toTrackId,
    appVersion = appVersion,
    device = device,
  )

  companion object {
    const val LINE_EVENT = "event"

    fun fromJson(json: JSONObject): LoggeRythmDiagnosticEvent {
      check(json.getString("type") == LINE_EVENT) { "Not an event line: ${json.optString("type")}" }
      val detailJson = json.getJSONObject("detail")
      val detail = LinkedHashMap<String, Any>()
      for (key in detailJson.keys()) {
        detail[key] = when (val value = detailJson.get(key)) {
          is Int -> value.toLong()
          is Long -> value
          is Boolean -> value
          is String -> value
          else -> throw LoggeRythmDiagnosticsOutboxException("Detail '$key' has unsupported type ${value.javaClass.name}")
        }
      }
      return LoggeRythmDiagnosticEvent(
        seq = json.getLong("seq"),
        eventId = json.getString("eventId"),
        createdAtMs = json.getLong("createdAtMs"),
        kind = LoggeRythmDiagnosticsKind.parse(json.getString("kind")),
        code = json.getString("code"),
        detail = detail,
        fromTrackId = if (json.has("fromTrackId")) json.getString("fromTrackId") else null,
        toTrackId = if (json.has("toTrackId")) json.getString("toTrackId") else null,
        appVersion = json.getString("appVersion"),
      )
    }

    fun wireEvent(
      eventId: String,
      createdAtMs: Long,
      kind: LoggeRythmDiagnosticsKind,
      code: String,
      detail: Map<String, Any>,
      fromTrackId: String?,
      toTrackId: String?,
      appVersion: String,
      device: LoggeRythmDiagnosticsDevice,
    ): Map<String, Any?> = linkedMapOf(
      "event_id" to eventId,
      "created_at_ms" to createdAtMs,
      "kind" to kind.wire,
      "code" to code,
      "detail" to LinkedHashMap(detail),
      "from_track_id" to fromTrackId,
      "to_track_id" to toTrackId,
      "app_version" to appVersion,
      "device_model" to device.model,
      "android_sdk" to device.androidSdk,
    )
  }
}

/** Events of one kind the cap dropped: how many, and the seq of the newest one dropped. */
/**
 * The detail of a background event JS reports (React Native hands numbers over as doubles): whole
 * numbers become Long, booleans and strings stay; anything else is rejected, never coerced.
 */
internal fun diagnosticDetailFromJs(detail: Map<String, Any?>): Map<String, Any?> =
  detail.mapValues { (key, value) ->
    when (value) {
      null, is Boolean, is String, is Long, is Int -> value
      is Double -> {
        require(value.isFinite() && value == Math.rint(value) && kotlin.math.abs(value) <= MAX_SAFE_JS_INTEGER) {
          "Diagnostics detail '$key' must be a whole number, got $value"
        }
        value.toLong()
      }
      else -> throw IllegalArgumentException(
        "Diagnostics detail '$key' has type ${value.javaClass.name}; use whole numbers, booleans or short strings",
      )
    }
  }

private const val MAX_SAFE_JS_INTEGER = 9_007_199_254_740_991.0

internal data class LoggeRythmDiagnosticsDropped(val count: Long, val lastSeq: Long)

/** What an uploader read; hand it back to [LoggeRythmDiagnosticsOutbox.clearUpTo] once delivered. */
internal data class LoggeRythmDiagnosticsSnapshot(
  val events: List<LoggeRythmDiagnosticEvent>,
  /** Events the cap dropped (oldest first) and not yet acknowledged, per kind. */
  val dropped: Map<LoggeRythmDiagnosticsKind, LoggeRythmDiagnosticsDropped>,
  /**
   * Random id of this outbox, kept across [LoggeRythmDiagnosticsOutbox.clearAll]. seq restarts at
   * 1 on a fresh install, on another device and after clearing an outbox that never loaded, so the
   * synthetic dropped-event ids include it to stay unique per account on the server.
   */
  val outboxId: String,
) {
  val droppedByKind: Map<LoggeRythmDiagnosticsKind, Long> get() = dropped.mapValues { it.value.count }
  val lastEventId: String? get() = events.lastOrNull()?.eventId
  val lastSeq: Long? get() = events.lastOrNull()?.seq
}

/**
 * JSON-lines file: one header line (format version, outbox id, next seq, dropped counts = the
 * "dropped" marker), then one line per event, oldest first. Every change rewrites the file to a temp file,
 * syncs it and renames it over the old one, so a crash leaves either the old or the new outbox.
 * All methods throw on I/O or format problems; callers must not swallow them.
 */
internal class LoggeRythmDiagnosticsOutbox(
  private val file: File,
  private val maxEvents: Int = DEFAULT_MAX_EVENTS,
  private val maxBytes: Int = DEFAULT_MAX_BYTES,
  private val newOutboxId: () -> String = { UUID.randomUUID().toString() },
) {
  init {
    require(maxEvents > 0) { "maxEvents must be positive, was $maxEvents" }
    require(maxBytes > 0) { "maxBytes must be positive, was $maxBytes" }
  }

  internal class Draft(
    val eventId: String,
    val createdAtMs: Long,
    val kind: LoggeRythmDiagnosticsKind,
    val code: String,
    val detail: Map<String, Any>,
    val fromTrackId: String?,
    val toTrackId: String?,
    val appVersion: String,
  )

  private class Line(val event: LoggeRythmDiagnosticEvent) {
    val text: String = event.toJson().toString()
    val bytes: Int = text.toByteArray(Charsets.UTF_8).size + 1
  }

  private class State(
    val outboxId: String,
    val nextSeq: Long,
    val dropped: Map<LoggeRythmDiagnosticsKind, LoggeRythmDiagnosticsDropped>,
    val lines: List<Line>,
  )

  private val lock = Any()
  private var state: State? = null

  fun append(draft: Draft): LoggeRythmDiagnosticEvent = synchronized(lock) {
    if (!UUID_PATTERN.matches(draft.eventId)) {
      throw LoggeRythmDiagnosticsOutboxException("Diagnostics event id '${draft.eventId}' is not a UUID")
    }
    if (draft.createdAtMs !in MIN_CREATED_AT_MS..MAX_CREATED_AT_MS) {
      throw LoggeRythmDiagnosticsOutboxException(
        "Diagnostics event ${draft.kind.wire}/${draft.code} has created_at_ms ${draft.createdAtMs}, outside " +
          "$MIN_CREATED_AT_MS..$MAX_CREATED_AT_MS (device clock broken?); the server would refuse it",
      )
    }
    val current = load()
    val event = LoggeRythmDiagnosticEvent(
      seq = current.nextSeq,
      eventId = draft.eventId,
      createdAtMs = draft.createdAtMs,
      kind = draft.kind,
      code = draft.code,
      detail = draft.detail,
      fromTrackId = draft.fromTrackId,
      toTrackId = draft.toTrackId,
      appVersion = draft.appVersion,
    )
    val line = Line(event)
    val nextSeq = current.nextSeq + 1
    val lines = ArrayList(current.lines).apply { add(line) }
    val dropped = LinkedHashMap(current.dropped)
    while (lines.size > maxEvents || fileBytes(current.outboxId, nextSeq, dropped, lines) > maxBytes) {
      if (lines.size == 1) {
        throw LoggeRythmDiagnosticsOutboxException(
          "Diagnostics event ${event.kind.wire}/${event.code} needs ${line.bytes} bytes; the outbox holds $maxBytes",
        )
      }
      val gone = lines.removeAt(0).event
      val before = dropped[gone.kind]
      dropped[gone.kind] = LoggeRythmDiagnosticsDropped((before?.count ?: 0L) + 1, gone.seq)
    }
    commit(State(current.outboxId, nextSeq, dropped, lines))
    event
  }

  fun snapshot(): LoggeRythmDiagnosticsSnapshot = synchronized(lock) {
    val current = load()
    LoggeRythmDiagnosticsSnapshot(current.lines.map { it.event }, LinkedHashMap(current.dropped), current.outboxId)
  }

  /**
   * Removes every event up to and including the snapshot's last one (by seq, so events purged or
   * dropped meanwhile do not matter) and subtracts the dropped counts the snapshot reported.
   */
  fun clearUpTo(snapshot: LoggeRythmDiagnosticsSnapshot) = synchronized(lock) {
    val current = load()
    val lastSeq = snapshot.lastSeq ?: Long.MIN_VALUE
    val lines = current.lines.filter { it.event.seq > lastSeq }
    val dropped = LinkedHashMap<LoggeRythmDiagnosticsKind, LoggeRythmDiagnosticsDropped>()
    current.dropped.forEach { (kind, entry) ->
      // a purge or clear after the snapshot may already have zeroed this kind
      val left = (entry.count - (snapshot.dropped[kind]?.count ?: 0L)).coerceAtLeast(0L)
      if (left > 0) dropped[kind] = entry.copy(count = left)
    }
    if (lines.size != current.lines.size || dropped != current.dropped) {
      commit(State(current.outboxId, current.nextSeq, dropped, lines))
    }
  }

  /** Deletes stored events (and their dropped counts) of [kinds]: consent for them was withdrawn. */
  fun purge(kinds: Set<LoggeRythmDiagnosticsKind>) = synchronized(lock) {
    val current = load()
    val lines = current.lines.filter { it.event.kind !in kinds }
    val dropped = current.dropped.filterKeys { it !in kinds }
    if (lines.size != current.lines.size || dropped != current.dropped) {
      commit(State(current.outboxId, current.nextSeq, dropped, lines))
    }
  }

  /** Removes fromTrackId / toTrackId from every stored event: the track opt-in was withdrawn. */
  fun stripTrackIds() = synchronized(lock) {
    val current = load()
    if (current.lines.none { it.event.fromTrackId != null || it.event.toTrackId != null }) return@synchronized
    val lines = current.lines.map { Line(it.event.copy(fromTrackId = null, toTrackId = null)) }
    commit(State(current.outboxId, current.nextSeq, current.dropped, lines))
  }

  /**
   * Deletes every event and dropped count ("Diagnosedaten löschen"). It does not parse the file
   * first, so it also removes an outbox that no longer loads; seq and the outbox id are kept when it
   * was loaded (otherwise the id is new and random, which keeps dropped-event ids unique as well).
   */
  fun clearAll() = synchronized(lock) {
    val nextSeq = state?.nextSeq ?: 1L
    val outboxId = state?.outboxId ?: newOutboxId()
    val tmp = File(file.absoluteFile.parentFile, "${file.name}.tmp")
    if (tmp.exists() && !tmp.delete()) throw IOException("Cannot delete ${tmp.path}")
    if (file.exists() && !file.delete()) throw IOException("Cannot delete diagnostics outbox ${file.path}")
    state = State(outboxId, nextSeq, emptyMap(), emptyList())
  }

  private fun load(): State {
    state?.let { return it }
    if (!file.exists()) return State(newOutboxId(), 1L, emptyMap(), emptyList()).also { state = it }
    val raw = file.readLines(Charsets.UTF_8).filter { it.isNotEmpty() }
    if (raw.isEmpty()) throw LoggeRythmDiagnosticsOutboxException("Diagnostics outbox ${file.path} is empty (no header)")
    val header = parseLine(raw[0], 1)
    if (header.optString("type") != LINE_HEADER || header.optInt("version") != FORMAT_VERSION) {
      throw LoggeRythmDiagnosticsOutboxException("Diagnostics outbox ${file.path} has no version-$FORMAT_VERSION header")
    }
    val dropped = LinkedHashMap<LoggeRythmDiagnosticsKind, LoggeRythmDiagnosticsDropped>()
    try {
      val droppedJson = header.getJSONObject("dropped")
      for (key in droppedJson.keys()) {
        val entry = droppedJson.getJSONObject(key)
        dropped[LoggeRythmDiagnosticsKind.parse(key)] =
          LoggeRythmDiagnosticsDropped(entry.getLong("count"), entry.getLong("lastSeq"))
      }
    } catch (error: JSONException) {
      throw LoggeRythmDiagnosticsOutboxException("Diagnostics outbox ${file.path} header is malformed", error)
    }
    val nextSeq = header.getLong("nextSeq")
    val outboxId = header.optString("outboxId")
    if (!UUID_PATTERN.matches(outboxId)) {
      throw LoggeRythmDiagnosticsOutboxException("Diagnostics outbox ${file.path} header has no outbox id UUID")
    }
    val lines = raw.drop(1).mapIndexed { index, text ->
      val event = try {
        LoggeRythmDiagnosticEvent.fromJson(parseLine(text, index + 2))
      } catch (error: JSONException) {
        throw LoggeRythmDiagnosticsOutboxException("Diagnostics outbox ${file.path} line ${index + 2} is malformed", error)
      }
      Line(event)
    }
    lines.zipWithNext().forEach { (a, b) ->
      if (b.event.seq <= a.event.seq) {
        throw LoggeRythmDiagnosticsOutboxException("Diagnostics outbox ${file.path} is out of order at seq ${b.event.seq}")
      }
    }
    if (lines.isNotEmpty() && lines.last().event.seq >= nextSeq) {
      throw LoggeRythmDiagnosticsOutboxException("Diagnostics outbox ${file.path} header nextSeq $nextSeq is behind its events")
    }
    return State(outboxId, nextSeq, dropped, lines).also { state = it }
  }

  private fun parseLine(text: String, lineNumber: Int): JSONObject = try {
    JSONObject(text)
  } catch (error: JSONException) {
    throw LoggeRythmDiagnosticsOutboxException("Diagnostics outbox ${file.path} line $lineNumber is not JSON", error)
  }

  private fun headerText(
    outboxId: String,
    nextSeq: Long,
    dropped: Map<LoggeRythmDiagnosticsKind, LoggeRythmDiagnosticsDropped>,
  ): String =
    JSONObject().apply {
      put("type", LINE_HEADER)
      put("version", FORMAT_VERSION)
      put("outboxId", outboxId)
      put("nextSeq", nextSeq)
      put(
        "dropped",
        JSONObject().apply {
          dropped.forEach { (kind, entry) ->
            put(kind.wire, JSONObject().put("count", entry.count).put("lastSeq", entry.lastSeq))
          }
        },
      )
    }.toString()

  private fun fileBytes(
    outboxId: String,
    nextSeq: Long,
    dropped: Map<LoggeRythmDiagnosticsKind, LoggeRythmDiagnosticsDropped>,
    lines: List<Line>,
  ): Int = headerText(outboxId, nextSeq, dropped).toByteArray(Charsets.UTF_8).size + 1 + lines.sumOf { it.bytes }

  private fun commit(next: State) {
    writeAtomically(file, buildString {
      append(headerText(next.outboxId, next.nextSeq, next.dropped)).append('\n')
      next.lines.forEach { append(it.text).append('\n') }
    })
    state = next
  }

  companion object {
    const val DEFAULT_MAX_EVENTS = 500
    const val DEFAULT_MAX_BYTES = 512 * 1024
    private const val LINE_HEADER = "header"
    /**
     * 2: snake_case detail keys with flattened mixer stats, dropped entries carry lastSeq.
     * 3: the header carries a random outboxId (unique synthetic dropped-event ids).
     */
    private const val FORMAT_VERSION = 3
    /** The server's created_at_ms bounds (2001-09-09 .. 2100-01-01). */
    const val MIN_CREATED_AT_MS = 1_000_000_000_000L
    const val MAX_CREATED_AT_MS = 4_102_444_800_000L
    val UUID_PATTERN = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

    /** Writes [text] to a temp file, syncs it and renames it over [target]. */
    fun writeAtomically(target: File, text: String) {
      val dir = target.absoluteFile.parentFile
        ?: throw IOException("Diagnostics file ${target.path} has no parent directory")
      if (!dir.isDirectory && !dir.mkdirs()) throw IOException("Cannot create diagnostics directory ${dir.path}")
      val tmp = File(dir, "${target.name}.tmp")
      FileOutputStream(tmp).use { out ->
        out.write(text.toByteArray(Charsets.UTF_8))
        out.fd.sync()
      }
      if (!tmp.renameTo(target)) throw IOException("Cannot move ${tmp.path} over ${target.path}")
    }
  }
}

/**
 * The account's consent, persisted next to the outbox so that a process the system restarts
 * without JS (media button, Android Auto resumption) records exactly what the account allowed.
 * A missing file means no consent was ever given on this install (all off). A file that does not
 * parse throws: guessing a consent state is not acceptable.
 */
internal class LoggeRythmDiagnosticsConsentStore(private val file: File) {
  fun load(): LoggeRythmDiagnosticsConsent {
    if (!file.exists()) return LoggeRythmDiagnosticsConsent()
    val text = file.readText(Charsets.UTF_8)
    val json = try {
      JSONObject(text)
    } catch (error: JSONException) {
      throw LoggeRythmDiagnosticsOutboxException("Diagnostics consent file ${file.path} is not JSON", error)
    }
    if (json.optInt("version") != FORMAT_VERSION) {
      throw LoggeRythmDiagnosticsOutboxException("Diagnostics consent file ${file.path} has no version-$FORMAT_VERSION marker")
    }
    return LoggeRythmDiagnosticsConsent(
      transitions = flag(json, "transitions"),
      audioPerformance = flag(json, "audioPerformance"),
      includeTracks = flag(json, "includeTracks"),
    )
  }

  fun save(consent: LoggeRythmDiagnosticsConsent) {
    LoggeRythmDiagnosticsOutbox.writeAtomically(
      file,
      JSONObject()
        .put("version", FORMAT_VERSION)
        .put("transitions", consent.transitions)
        .put("audioPerformance", consent.audioPerformance)
        .put("includeTracks", consent.includeTracks)
        .toString(),
    )
  }

  private fun flag(json: JSONObject, key: String): Boolean {
    val value = json.opt(key)
    if (value !is Boolean) {
      throw LoggeRythmDiagnosticsOutboxException("Diagnostics consent file ${file.path}: '$key' is ${value ?: "missing"}, not a boolean")
    }
    return value
  }

  companion object {
    private const val FORMAT_VERSION = 1
  }
}

internal fun interface LoggeRythmDiagnosticsLog {
  fun error(message: String, cause: Throwable?)
}

/** One upload batch in the server wire shape; [token] acknowledges exactly this batch. */
internal data class LoggeRythmDiagnosticsUploadBatch(
  /** Null when there is nothing to upload (then there is nothing to acknowledge either). */
  val token: String?,
  val events: List<Map<String, Any?>>,
)

/**
 * Records transition and mixer diagnostics. record() logs every event and validates its shape at
 * once (a malformed event is a programming error and throws); the outbox write runs on [executor].
 * Outbox failures are Log.e'd with their stack trace and rethrown by the next [snapshot] or
 * [readForUpload], so the uploader cannot miss them; they never stop playback.
 *
 * Construction cannot fail on diagnostics state: the media service creates the recorder in
 * onCreate, and a diagnostics problem must never stop playback. An unreadable consent file, an empty device
 * model or a missing app version are Log.e'd and confine the failure to diagnostics: nothing is
 * written, and the bridge calls that need them reject with the cause. [setConsent] overwrites an
 * unreadable consent file without parsing it, so the account's next settings sync repairs it.
 *
 * One instance per process ([process]), shared by the media service and the RN module, so the
 * outbox file is never opened twice.
 */
internal class LoggeRythmTransitionDiagnostics(
  private val outbox: LoggeRythmDiagnosticsOutbox,
  private val consentStore: LoggeRythmDiagnosticsConsentStore,
  appVersionSource: () -> String,
  deviceSource: () -> LoggeRythmDiagnosticsDevice,
  private val log: LoggeRythmDiagnosticsLog,
  private val executor: ExecutorService,
  private val clockMs: () -> Long = System::currentTimeMillis,
  private val newEventId: () -> String = { UUID.randomUUID().toString() },
  /** Runs on [executor] after an event reached the outbox (schedules the background upload). */
  private val onStored: () -> Unit = {},
) {
  private class PendingUpload(val token: String, val snapshot: LoggeRythmDiagnosticsSnapshot)

  /** The consent in force: known, or the persisted file could not be read (nothing is written). */
  private sealed class ConsentState {
    class Known(val consent: LoggeRythmDiagnosticsConsent) : ConsentState()
    class Unreadable(val error: Throwable) : ConsentState()
  }

  // lazy: a failure is not cached, so every use reports it again (Log.e / rejection) with its cause
  private val appVersion: String by lazy {
    appVersionSource().also {
      if (it.isEmpty() || it.length > MAX_APP_VERSION) {
        throw LoggeRythmDiagnosticsOutboxException("Diagnostics app version must be 1..$MAX_APP_VERSION characters: '$it'")
      }
    }
  }
  private val device: LoggeRythmDiagnosticsDevice by lazy { deviceSource() }

  private val consentLock = Any()
  @Volatile private var consentState: ConsentState = loadConsent()
  private val pendingFailure = AtomicReference<Throwable?>(null)
  private val failedWrites = AtomicLong(0)
  /** The last batch handed to the uploader; touched only on [executor]. */
  private var pendingUpload: PendingUpload? = null

  init {
    // A process that died between persisting a narrower consent and purging the outbox left
    // events of a withdrawn kind (or track ids) behind: apply the persisted consent first.
    (consentState as? ConsentState.Known)?.let { known -> queueApply("reconcile the outbox with the persisted consent", known.consent) }
  }

  /** The consent in force; throws (with the cause) when the persisted consent could not be read. */
  fun consent(): LoggeRythmDiagnosticsConsent = when (val state = consentState) {
    is ConsentState.Known -> state.consent
    is ConsentState.Unreadable -> throw LoggeRythmDiagnosticsOutboxException(
      "Diagnostics consent is unknown: ${state.error.message ?: state.error.javaClass.name}; " +
        "nothing is recorded until the account's consent is pushed again",
      state.error,
    )
  }

  /**
   * Applies and persists the account's opt-ins; every disabled category is purged from the outbox
   * right away. The withdrawn part of [next] takes effect in memory (and its purge is queued)
   * before the file is written, so a failed write never leaves a withdrawn consent in force. A
   * widening waits for the write. A write failure is rethrown; the consent then in force is the
   * old one restricted by [next] (all off when the old one was unreadable).
   */
  fun setConsent(next: LoggeRythmDiagnosticsConsent): LoggeRythmDiagnosticsConsent {
    synchronized(consentLock) {
      val restricted = when (val before = consentState) {
        is ConsentState.Known -> before.consent.intersect(next)
        is ConsentState.Unreadable -> LoggeRythmDiagnosticsConsent()
      }
      consentState = ConsentState.Known(restricted)
      queueApply("apply consent $next", restricted)
      try {
        consentStore.save(next)
      } catch (error: Exception) {
        throw LoggeRythmDiagnosticsOutboxException(
          "Cannot persist diagnostics consent $next (${error.message ?: error.javaClass.name}); " +
            "in force on this device: $restricted",
          error,
        )
      }
      consentState = ConsentState.Known(next)
    }
    return next
  }

  /** Sign-out / account switch: the next account pushes its own opt-ins; nothing of this one stays. */
  fun resetForAccountBoundary() {
    setConsent(LoggeRythmDiagnosticsConsent())
  }

  fun record(
    kind: LoggeRythmDiagnosticsKind,
    code: String,
    detail: Map<String, Any?> = emptyMap(),
    fromTrackId: String? = null,
    toTrackId: String? = null,
    mixerStats: Map<String, Long>? = null,
  ) {
    require(code.length <= MAX_CODE && CODE.matches(code)) { "Diagnostics code '$code' is not stable kebab-case (<= $MAX_CODE chars)" }
    val cleanDetail = normalizeDetail(detail)
    if (mixerStats != null) {
      require(mixerStats.keys == MIXER_STAT_KEYS) {
        "Mixer stats must have exactly the keys $MIXER_STAT_KEYS, got ${mixerStats.keys}"
      }
      mixerStats.forEach { (key, value) ->
        val flat = "$MIXER_STAT_PREFIX$key"
        require(flat !in cleanDetail) { "Diagnostics detail key '$flat' collides with a mixer stat" }
        cleanDetail[flat] = value
      }
    }
    require(cleanDetail.size <= MAX_DETAIL_KEYS) {
      "Diagnostics ${kind.wire}/$code has ${cleanDetail.size} detail keys; the server accepts at most $MAX_DETAIL_KEYS"
    }
    fromTrackId?.let { requireTrackId("fromTrackId", it) }
    toTrackId?.let { requireTrackId("toTrackId", it) }
    val eventId = newEventId()
    val createdAtMs = clockMs()
    log.error(
      "[${kind.wire}/$code] event=$eventId from=${fromTrackId ?: "-"} to=${toTrackId ?: "-"} detail=$cleanDetail",
      null,
    )
    execute("record ${kind.wire}/$code ($eventId)") {
      // consent is read at write time, so a withdrawal that raced this record still wins; an
      // unreadable consent throws here (Log.e'd and reported to the uploader), nothing is written
      val now = consent()
      if (!now.allows(kind)) return@execute
      outbox.append(
        LoggeRythmDiagnosticsOutbox.Draft(
          eventId = eventId,
          createdAtMs = createdAtMs,
          kind = kind,
          code = code,
          detail = cleanDetail,
          fromTrackId = fromTrackId.takeIf { now.includeTracks },
          toTrackId = toTrackId.takeIf { now.includeTracks },
          appVersion = appVersion,
        ),
      )
      onStored()
    }
  }

  /** For tests and the uploader: throws when an outbox write failed since the last snapshot. */
  fun snapshot(): LoggeRythmDiagnosticsSnapshot {
    rethrowPendingFailure()
    return outbox.snapshot()
  }

  fun clearUpTo(snapshot: LoggeRythmDiagnosticsSnapshot) = outbox.clearUpTo(snapshot)

  /**
   * The next upload batch of at most [maxEvents] events in the server wire shape: stored events
   * oldest first, then one synthetic "outbox-events-dropped" event per consented kind the cap
   * dropped events of. Runs after every queued write and consent change. Any event that the
   * current consent does not allow is an invariant violation (the consent change purges them) and
   * throws. A new read replaces the previous batch; only the newest token can be acknowledged.
   */
  fun readForUpload(maxEvents: Int): LoggeRythmDiagnosticsUploadBatch {
    require(maxEvents in 1..MAX_UPLOAD_EVENTS) { "maxEvents must be 1..$MAX_UPLOAD_EVENTS, was $maxEvents" }
    return onExecutor("read the outbox for upload") {
      rethrowPendingFailure()
      val now = consent()
      val snapshot = outbox.snapshot()
      snapshot.events.firstOrNull { !now.allows(it.kind) }?.let {
        throw LoggeRythmDiagnosticsOutboxException(
          "Diagnostics outbox holds ${it.kind.wire}/${it.code} (${it.eventId}) although its consent is off",
        )
      }
      if (!now.includeTracks) {
        snapshot.events.firstOrNull { it.fromTrackId != null || it.toTrackId != null }?.let {
          throw LoggeRythmDiagnosticsOutboxException(
            "Diagnostics outbox holds track ids in ${it.kind.wire}/${it.code} (${it.eventId}) without the track opt-in",
          )
        }
      }
      snapshot.dropped.keys.firstOrNull { !now.allows(it) }?.let {
        throw LoggeRythmDiagnosticsOutboxException("Diagnostics outbox holds dropped ${it.wire} counts although its consent is off")
      }
      val dropped = snapshot.dropped.entries.filter { it.value.count > 0 }.take(maxEvents)
      val events = snapshot.events.take(maxEvents - dropped.size)
      if (events.isEmpty() && dropped.isEmpty()) {
        pendingUpload = null
        return@onExecutor LoggeRythmDiagnosticsUploadBatch(null, emptyList())
      }
      val part = LoggeRythmDiagnosticsSnapshot(events, dropped.associate { it.key to it.value }, snapshot.outboxId)
      val createdAtMs = clockMs()
      val synthetic = dropped.map { (kind, entry) -> droppedWire(snapshot.outboxId, kind, entry, createdAtMs) }
      val token = UUID.randomUUID().toString()
      pendingUpload = PendingUpload(token, part)
      LoggeRythmDiagnosticsUploadBatch(token, events.map { it.toWire(device) } + synthetic)
    }
  }

  /**
   * Removes exactly the batch [token] identifies (the server stored it). Returns how many wire
   * events that batch had. A token that is not the newest read throws.
   */
  fun acknowledgeUpload(token: String): Int = onExecutor("acknowledge upload $token") {
    val pending = pendingUpload
      ?: throw LoggeRythmDiagnosticsOutboxException("Diagnostics upload token $token is unknown: no batch is pending")
    if (pending.token != token) {
      throw LoggeRythmDiagnosticsOutboxException(
        "Diagnostics upload token $token is stale: a newer batch (${pending.token}) was read since",
      )
    }
    outbox.clearUpTo(pending.snapshot)
    pendingUpload = null
    pending.snapshot.events.size + pending.snapshot.dropped.size
  }

  /**
   * "Diagnosedaten löschen": removes every stored event and dropped count from the outbox. The
   * batch an uploader read before can no longer be acknowledged (it throws instead of passing
   * silently against the empty outbox).
   */
  fun clearOutbox() = onExecutor("clear the outbox") {
    pendingUpload = null
    outbox.clearAll()
  }

  /** Blocks until every write queued so far has run. */
  fun awaitPendingWrites(timeoutMs: Long = 5_000) {
    executor.submit {}.get(timeoutMs, TimeUnit.MILLISECONDS)
  }

  /** Lets queued writes finish; later record() calls throw RejectedExecutionException. Tests only. */
  fun close(timeoutMs: Long = 2_000) {
    executor.shutdown()
    if (!executor.awaitTermination(timeoutMs, TimeUnit.MILLISECONDS)) {
      log.error("Diagnostics outbox did not finish its queued writes within $timeoutMs ms", null)
    }
  }

  private fun droppedWire(
    outboxId: String,
    kind: LoggeRythmDiagnosticsKind,
    entry: LoggeRythmDiagnosticsDropped,
    createdAtMs: Long,
  ): Map<String, Any?> {
    if (createdAtMs !in LoggeRythmDiagnosticsOutbox.MIN_CREATED_AT_MS..LoggeRythmDiagnosticsOutbox.MAX_CREATED_AT_MS) {
      throw LoggeRythmDiagnosticsOutboxException(
        "Device clock $createdAtMs is outside the server's created_at_ms range; cannot report dropped ${kind.wire} events",
      )
    }
    // Same dropped state of the same outbox, same id: a batch that is sent again after a lost
    // acknowledgement counts as a duplicate on the server instead of reporting the same drops
    // twice. The random outbox id keeps another device's or install's drops apart.
    val eventId = UUID.nameUUIDFromBytes(
      "loggerythm-diagnostics-dropped:$outboxId:${kind.wire}:${entry.count}:${entry.lastSeq}".toByteArray(Charsets.UTF_8),
    ).toString()
    return LoggeRythmDiagnosticEvent.wireEvent(
      eventId = eventId,
      createdAtMs = createdAtMs,
      kind = kind,
      code = DROPPED_CODE,
      detail = mapOf("dropped" to entry.count),
      fromTrackId = null,
      toTrackId = null,
      appVersion = appVersion,
      device = device,
    )
  }

  private fun loadConsent(): ConsentState = try {
    ConsentState.Known(consentStore.load())
  } catch (error: Exception) {
    // loud, and confined to diagnostics: consent() and every record() report it until a push repairs it
    log.error("Diagnostics consent file is unreadable; nothing is recorded until the account's consent is pushed again", error)
    ConsentState.Unreadable(error)
  }

  /** Purges what [consent] does not allow (kinds, track ids) on [executor]. */
  private fun queueApply(what: String, consent: LoggeRythmDiagnosticsConsent) {
    execute(what) {
      val disabled = LoggeRythmDiagnosticsKind.values().filterNot(consent::allows).toSet()
      if (disabled.isNotEmpty()) outbox.purge(disabled)
      if (!consent.includeTracks) outbox.stripTrackIds()
    }
  }

  private fun rethrowPendingFailure() {
    pendingFailure.getAndSet(null)?.let { failure ->
      throw LoggeRythmDiagnosticsOutboxException(
        "Diagnostics outbox had ${failedWrites.getAndSet(0)} failed operation(s); last: ${failure.message}",
        failure,
      )
    }
  }

  private fun <T> onExecutor(what: String, block: () -> T): T {
    val future = executor.submit(Callable { block() })
    return try {
      future.get(EXECUTOR_TIMEOUT_MS, TimeUnit.MILLISECONDS)
    } catch (error: ExecutionException) {
      val cause = error.cause ?: error
      log.error("Diagnostics outbox: $what failed: ${cause.message ?: cause.javaClass.name}", cause)
      throw cause
    }
  }

  private fun execute(what: String, block: () -> Unit) {
    executor.execute {
      try {
        block()
      } catch (error: Exception) {
        failedWrites.incrementAndGet()
        pendingFailure.set(error)
        log.error("Diagnostics outbox: $what failed: ${error.message ?: error.javaClass.name}", error)
      }
    }
  }

  companion object {
    const val TAG = "LoggeRythmDiag"
    const val DROPPED_CODE = "outbox-events-dropped"
    const val MAX_UPLOAD_EVENTS = 200
    const val MAX_DETAIL_KEYS = 32
    const val MIXER_STAT_PREFIX = "mixer_"
    /** The fixed mixer counters every smart and mixer event carries (flattened as mixer_<key>). */
    val MIXER_STAT_KEYS: Set<String> = linkedSetOf(
      "sample_rate",
      "clipped_frames",
      "output_starvations",
      "output_failures",
      "underrun_events",
      "underrun_frames",
      "track_underruns",
      "channels",
    )
    private val CODE = Regex("^[a-z0-9]+(-[a-z0-9]+)*$")
    /** The server's detail key pattern (DETAIL_KEY_PATTERN). */
    private val KEY = Regex("^[a-z][a-z0-9_]{0,39}$")
    private const val MAX_CODE = 80
    private const val MAX_STRING = 160
    private const val MAX_TRACK_ID = 64
    private const val MAX_APP_VERSION = 64
    private const val EXECUTOR_TIMEOUT_MS = 10_000L

    @Volatile private var processInstance: LoggeRythmTransitionDiagnostics? = null

    /** Only numbers, booleans and short single-line strings; null means unknown and is left out. */
    fun normalizeDetail(detail: Map<String, Any?>): LinkedHashMap<String, Any> {
      val out = LinkedHashMap<String, Any>()
      detail.forEach { (key, value) ->
        require(KEY.matches(key)) { "Diagnostics detail key '$key' does not match ${KEY.pattern}" }
        out[key] = when (value) {
          null -> return@forEach
          is Long -> value
          is Int -> value.toLong()
          is Short -> value.toLong()
          is Byte -> value.toLong()
          is Boolean -> value
          is String -> {
            require(value.length <= MAX_STRING && '\n' !in value) {
              "Diagnostics detail '$key' must be a short single-line string (${value.length} chars)"
            }
            value
          }
          else -> throw IllegalArgumentException(
            "Diagnostics detail '$key' has type ${value.javaClass.name}; use whole numbers, booleans or short strings",
          )
        }
      }
      return out
    }

    private fun requireTrackId(name: String, value: String) {
      require(value.isNotEmpty() && value.length <= MAX_TRACK_ID) {
        "Diagnostics $name must be 1..$MAX_TRACK_ID characters, was ${value.length}"
      }
    }

    /**
     * The process-wide recorder for the media service and the RN module. It is never closed: the
     * process owns it, so late mixer reports and module calls without a running service work.
     */
    fun process(context: Context): LoggeRythmTransitionDiagnostics =
      processInstance ?: synchronized(this) {
        processInstance ?: create(context.applicationContext).also { processInstance = it }
      }

    /** No I/O that can fail: app version and device are resolved on first use (see the class docs). */
    private fun create(app: Context): LoggeRythmTransitionDiagnostics {
      val dir = File(app.noBackupFilesDir, "loggerythm-diagnostics")
      val executor = Executors.newSingleThreadExecutor { task ->
        Thread(task, "LoggeRythmDiagnostics").apply { isDaemon = true }
      }
      return LoggeRythmTransitionDiagnostics(
        outbox = LoggeRythmDiagnosticsOutbox(File(dir, "transition-diagnostics.jsonl")),
        consentStore = LoggeRythmDiagnosticsConsentStore(File(dir, "consent.json")),
        appVersionSource = { appVersionOf(app) },
        deviceSource = LoggeRythmDiagnosticsDevice::current,
        log = { message, cause -> if (cause != null) Log.e(TAG, message, cause) else Log.e(TAG, message) },
        executor = executor,
        onStored = { LoggeRythmDiagnosticsUploadScheduler.enqueue(app) },
      )
    }

    private fun appVersionOf(app: Context): String {
      @Suppress("DEPRECATION")
      val info = app.packageManager.getPackageInfo(app.packageName, 0)
      val versionName = info.versionName
        ?: throw LoggeRythmDiagnosticsOutboxException("Package ${app.packageName} has no versionName; diagnostics need the app version")
      @Suppress("DEPRECATION")
      val versionCode = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
      return "$versionName ($versionCode)"
    }
  }
}
