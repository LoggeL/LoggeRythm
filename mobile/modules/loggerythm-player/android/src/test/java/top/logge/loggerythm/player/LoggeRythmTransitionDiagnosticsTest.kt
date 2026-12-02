package top.logge.loggerythm.player

import java.io.File
import java.nio.file.Files
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

class LoggeRythmTransitionDiagnosticsTest {
  private lateinit var dir: File
  private lateinit var file: File
  private lateinit var consentFile: File
  private val logged = Collections.synchronizedList(ArrayList<Pair<String, Throwable?>>())
  private val recorders = ArrayList<LoggeRythmTransitionDiagnostics>()
  private val device = LoggeRythmDiagnosticsDevice("Test Phone", 35)

  @Before
  fun setUp() {
    dir = Files.createTempDirectory("loggerythm-diag").toFile()
    file = File(File(dir, "diag"), "outbox.jsonl")
    consentFile = File(File(dir, "diag"), "consent.json")
  }

  @After
  fun tearDown() {
    recorders.forEach { it.close() }
    dir.deleteRecursively()
  }

  // ---- JSON shape ---------------------------------------------------------------------------

  @Test
  fun eventRoundTripsThroughTheFileWithTheDocumentedShape() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file), ids = listOf(uuid(1)), clock = { 1_700_000_000_123L })
    diag.setConsent(allOn())
    diag.record(
      LoggeRythmDiagnosticsKind.SMART,
      "smart-rate-mismatch",
      mapOf("channel_rate" to 48_000, "mix_rate" to 44_100L, "phase" to "prepare", "aligned" to false, "unknown" to null),
      fromTrackId = "111",
      toTrackId = "222",
      mixerStats = mixerStats(underrunEvents = 2L),
    )
    diag.awaitPendingWrites()

    val lines = file.readLines().filter { it.isNotEmpty() }
    assertEquals(2, lines.size)
    val header = JSONObject(lines[0])
    assertEquals("header", header.getString("type"))
    assertEquals(3, header.getInt("version"))
    assertTrue(LoggeRythmDiagnosticsOutbox.UUID_PATTERN.matches(header.getString("outboxId")))
    assertEquals(2L, header.getLong("nextSeq"))
    assertEquals(0, header.getJSONObject("dropped").length())

    val json = JSONObject(lines[1])
    assertEquals(
      setOf("type", "seq", "eventId", "createdAtMs", "kind", "code", "detail", "fromTrackId", "toTrackId", "appVersion"),
      json.keyNames(),
    )
    assertEquals(uuid(1), json.getString("eventId"))
    assertEquals("111", json.getString("fromTrackId"))
    val detail = json.getJSONObject("detail")
    // mixer stats are flattened into the detail under mixer_<key>
    assertEquals(
      setOf("channel_rate", "mix_rate", "phase", "aligned") + LoggeRythmTransitionDiagnostics.MIXER_STAT_KEYS.map { "mixer_$it" },
      detail.keyNames(),
    )
    assertEquals(2L, detail.getLong("mixer_underrun_events"))

    // a fresh outbox on the same file reads back exactly what was recorded
    val reread = LoggeRythmDiagnosticsOutbox(file).snapshot()
    assertEquals(diag.snapshot(), reread)
    val event = reread.events.single()
    assertEquals(event, LoggeRythmDiagnosticEvent.fromJson(event.toJson()))
  }

  @Test
  fun uploadBatchesAreInTheServerWireShape() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file), ids = listOf(uuid(1)), clock = { 1_790_000_000_000L })
    diag.setConsent(allOn())
    diag.record(
      LoggeRythmDiagnosticsKind.SMART,
      "smart-align-no-match",
      mapOf("max_lag_frames" to 800, "stage" to "align"),
      fromTrackId = "111",
      toTrackId = "222",
    )
    diag.awaitPendingWrites()

    val batch = diag.readForUpload(200)
    assertTrue(batch.token != null)
    val wire = batch.events.single()
    assertEquals(
      listOf(
        "event_id", "created_at_ms", "kind", "code", "detail", "from_track_id", "to_track_id",
        "app_version", "device_model", "android_sdk",
      ),
      wire.keys.toList(),
    )
    assertEquals(uuid(1), wire["event_id"])
    assertEquals(1_790_000_000_000L, wire["created_at_ms"])
    assertEquals("smart", wire["kind"])
    assertEquals("smart-align-no-match", wire["code"])
    assertEquals(mapOf("max_lag_frames" to 800L, "stage" to "align"), wire["detail"])
    assertEquals("111", wire["from_track_id"])
    assertEquals("222", wire["to_track_id"])
    assertEquals("1.2.3 (45)", wire["app_version"])
    assertEquals("Test Phone", wire["device_model"])
    assertEquals(35, wire["android_sdk"])
  }

  @Test
  fun trackIdsAreNullKeysWithoutTheTrackOptIn() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file))
    diag.setConsent(LoggeRythmDiagnosticsConsent(transitions = true))
    diag.record(LoggeRythmDiagnosticsKind.DJ, "dj-join-in-too-late", fromTrackId = "1", toTrackId = "2")
    diag.awaitPendingWrites()
    val wire = diag.readForUpload(10).events.single()
    assertTrue(wire.containsKey("from_track_id") && wire.containsKey("to_track_id"))
    assertNull(wire["from_track_id"])
    assertNull(wire["to_track_id"])
  }

  @Test
  fun everyRecordIsLoggedWithItsCodeEvenWhenNothingIsStored() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file))
    diag.record(LoggeRythmDiagnosticsKind.DJ, "dj-join-in-too-late", fromTrackId = "1", toTrackId = "2")
    diag.awaitPendingWrites()
    assertTrue(logged.single().first.contains("[dj/dj-join-in-too-late]"))
    assertFalse("no consent: nothing may reach the outbox file", file.exists())
    assertTrue(diag.snapshot().events.isEmpty())
    assertEquals(LoggeRythmDiagnosticsUploadBatch(null, emptyList()), diag.readForUpload(200))
  }

  @Test
  fun storingAnEventSchedulesTheUploadOnlyWithConsent() {
    val scheduled = AtomicInteger(0)
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file), onStored = { scheduled.incrementAndGet() })
    diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-clipping")
    diag.awaitPendingWrites()
    assertEquals(0, scheduled.get())
    diag.setConsent(LoggeRythmDiagnosticsConsent(audioPerformance = true))
    diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-clipping")
    diag.awaitPendingWrites()
    assertEquals(1, scheduled.get())
  }

  // ---- upload read / acknowledge ------------------------------------------------------------

  @Test
  fun acknowledgingRemovesExactlyTheBatchThatWasRead() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file))
    diag.setConsent(allOn())
    repeat(5) { diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-test", mapOf("n" to it)) }
    diag.awaitPendingWrites()

    val first = diag.readForUpload(2)
    assertEquals(listOf(0L, 1L), first.events.map { (it["detail"] as Map<*, *>)["n"] })
    // an event recorded between read and acknowledge stays
    diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-test", mapOf("n" to 5))
    diag.awaitPendingWrites()
    assertEquals(2, diag.acknowledgeUpload(first.token!!))
    assertEquals(listOf(2L, 3L, 4L, 5L), diag.snapshot().events.map { it.detail["n"] })

    // the same token cannot be used twice
    expectOutboxError("unknown") { diag.acknowledgeUpload(first.token!!) }
  }

  @Test
  fun aStaleTokenThrowsAndLeavesTheOutboxAlone() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file))
    diag.setConsent(allOn())
    repeat(3) { diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-test", mapOf("n" to it)) }
    diag.awaitPendingWrites()
    val old = diag.readForUpload(1)
    val newer = diag.readForUpload(2)
    assertNotEquals(old.token, newer.token)
    expectOutboxError("stale") { diag.acknowledgeUpload(old.token!!) }
    assertEquals(listOf(0L, 1L, 2L), diag.snapshot().events.map { it.detail["n"] })
    assertEquals(2, diag.acknowledgeUpload(newer.token!!))
    expectOutboxError("unknown") { diag.acknowledgeUpload(newer.token!!) }
    assertEquals(listOf(2L), diag.snapshot().events.map { it.detail["n"] })
  }

  @Test
  fun droppedCountersBecomeSyntheticEventsOfTheirKindAndAreClearedByAck() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file, maxEvents = 2), clock = { 1_790_000_000_000L })
    diag.setConsent(allOn())
    listOf(
      LoggeRythmDiagnosticsKind.MIXER,
      LoggeRythmDiagnosticsKind.SMART,
      LoggeRythmDiagnosticsKind.MIXER,
      LoggeRythmDiagnosticsKind.DJ,
    ).forEachIndexed { i, kind -> diag.record(kind, "code-$i") }
    diag.awaitPendingWrites()

    val batch = diag.readForUpload(200)
    assertEquals(listOf("code-2", "code-3", "outbox-events-dropped", "outbox-events-dropped"), batch.events.map { it["code"] })
    val synthetic = batch.events.filter { it["code"] == "outbox-events-dropped" }
    assertEquals(setOf("mixer", "smart"), synthetic.map { it["kind"] }.toSet())
    synthetic.forEach {
      assertEquals(mapOf("dropped" to 1L), it["detail"])
      assertTrue(LoggeRythmDiagnosticsOutbox.UUID_PATTERN.matches(it["event_id"] as String))
      assertNull(it["from_track_id"])
    }
    // reading the same state again yields the same synthetic ids (server-side idempotency)
    val again = diag.readForUpload(200)
    assertEquals(synthetic.map { it["event_id"] }, again.events.filter { it["code"] == "outbox-events-dropped" }.map { it["event_id"] })

    assertEquals(4, diag.acknowledgeUpload(again.token!!))
    val rest = diag.snapshot()
    assertTrue(rest.events.isEmpty())
    assertTrue(rest.droppedByKind.isEmpty())
    assertEquals(LoggeRythmDiagnosticsUploadBatch(null, emptyList()), diag.readForUpload(200))
  }

  @Test
  fun syntheticEventsCountTowardsTheBatchLimit() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file, maxEvents = 2))
    diag.setConsent(allOn())
    repeat(4) { diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-test", mapOf("n" to it)) }
    diag.awaitPendingWrites()
    val batch = diag.readForUpload(2)
    assertEquals(listOf("mixer-test", "outbox-events-dropped"), batch.events.map { it["code"] })
    diag.acknowledgeUpload(batch.token!!)
    assertEquals(listOf(3L), diag.snapshot().events.map { it.detail["n"] })
    assertTrue(diag.snapshot().droppedByKind.isEmpty())
  }

  @Test
  fun clearOutboxRemovesEverythingAndKeepsCounting() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file, maxEvents = 1))
    diag.setConsent(allOn())
    diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-a")
    diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-b")
    diag.awaitPendingWrites()
    diag.clearOutbox()
    assertFalse(file.exists())
    assertEquals(LoggeRythmDiagnosticsUploadBatch(null, emptyList()), diag.readForUpload(200))
    diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-c")
    diag.awaitPendingWrites()
    assertEquals(3L, diag.snapshot().events.single().seq)
  }

  @Test
  fun clearOutboxInvalidatesTheBatchAnUploaderAlreadyRead() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file))
    diag.setConsent(allOn())
    diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-a")
    diag.awaitPendingWrites()
    val batch = diag.readForUpload(200)
    diag.clearOutbox()
    // a late acknowledgement of a batch read before "Diagnosedaten löschen" fails loudly
    expectOutboxError("no batch is pending") { diag.acknowledgeUpload(batch.token!!) }
  }

  @Test
  fun droppedEventIdsAreUniquePerOutboxAndStableWithinOne() {
    fun droppedIds(target: File): List<Any?> {
      val diag = recorder(LoggeRythmDiagnosticsOutbox(target, maxEvents = 1))
      diag.setConsent(allOn())
      diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-a")
      diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-b")
      diag.awaitPendingWrites()
      val ids = diag.readForUpload(200).events.filter { it["code"] == "outbox-events-dropped" }.map { it["event_id"] }
      assertEquals(1, ids.size)
      // the same state of the same outbox (also re-read from disk) keeps its id
      assertEquals(ids, diag.readForUpload(200).events.filter { it["code"] == "outbox-events-dropped" }.map { it["event_id"] })
      return ids
    }
    // another device or a reinstall: same kind, count and seq, but a different outbox
    val phone = droppedIds(File(File(dir, "phone"), "outbox.jsonl"))
    val tablet = droppedIds(File(File(dir, "tablet"), "outbox.jsonl"))
    assertNotEquals(phone, tablet)
  }

  @Test
  fun theOutboxIdSurvivesClearAllAndARestart() {
    val outbox = LoggeRythmDiagnosticsOutbox(file)
    outbox.append(draft("mixer-a", emptyMap()))
    val id = outbox.snapshot().outboxId
    outbox.clearAll()
    outbox.append(draft("mixer-b", emptyMap(), eventId = uuid(2)))
    assertEquals(id, outbox.snapshot().outboxId)
    assertEquals(id, LoggeRythmDiagnosticsOutbox(file).snapshot().outboxId)
  }

  @Test
  fun clearOutboxAlsoRemovesAnOutboxThatNoLongerLoads() {
    file.parentFile!!.mkdirs()
    file.writeText("{\"type\":\"header\",\"version\":1,\"nextSeq\":2,\"dropped\":{}}\n")
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file))
    diag.setConsent(allOn())
    // the constructor's reconcile and the consent's purge both fail on the executor; without
    // waiting, one of them could land after the first snapshot and fail the second one
    diag.awaitPendingWrites()
    expectOutboxError("version-3") { diag.snapshot() }
    diag.clearOutbox()
    assertTrue(diag.snapshot().events.isEmpty())
  }

  // ---- cap and dropped marker ---------------------------------------------------------------

  @Test
  fun eventCapDropsOldestAndCountsThemPerKind() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file, maxEvents = 3))
    diag.setConsent(allOn())
    val kinds = listOf(
      LoggeRythmDiagnosticsKind.MIXER,
      LoggeRythmDiagnosticsKind.SMART,
      LoggeRythmDiagnosticsKind.MIXER,
      LoggeRythmDiagnosticsKind.DJ,
      LoggeRythmDiagnosticsKind.SMART,
    )
    kinds.forEachIndexed { i, kind -> diag.record(kind, "code-$i") }
    diag.awaitPendingWrites()

    val snapshot = diag.snapshot()
    assertEquals(listOf("code-2", "code-3", "code-4"), snapshot.events.map { it.code })
    assertEquals(listOf(3L, 4L, 5L), snapshot.events.map { it.seq })
    assertEquals(
      mapOf(LoggeRythmDiagnosticsKind.MIXER to 1L, LoggeRythmDiagnosticsKind.SMART to 1L),
      snapshot.droppedByKind,
    )
    val header = JSONObject(file.readLines().first())
    assertEquals(1L, header.getJSONObject("dropped").getJSONObject("mixer").getLong("count"))
    assertEquals(2L, header.getJSONObject("dropped").getJSONObject("smart").getLong("lastSeq"))

    // acknowledging the snapshot clears exactly what it reported; seq keeps counting
    diag.record(LoggeRythmDiagnosticsKind.DJ, "after-snapshot")
    diag.awaitPendingWrites()
    diag.clearUpTo(snapshot)
    val rest = diag.snapshot()
    assertEquals(listOf("after-snapshot"), rest.events.map { it.code })
    assertEquals(6L, rest.events.single().seq)
    // the record after the snapshot dropped code-2 (a mixer event): that drop is not acknowledged yet
    assertEquals(mapOf(LoggeRythmDiagnosticsKind.MIXER to 1L), rest.droppedByKind)
  }

  @Test
  fun byteCapKeepsTheFileWithinItsLimit() {
    val maxBytes = 2_000
    val outbox = LoggeRythmDiagnosticsOutbox(file, maxEvents = 500, maxBytes = maxBytes)
    val diag = recorder(outbox)
    diag.setConsent(allOn())
    repeat(40) { diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-underrun-burst", mapOf("note" to "x".repeat(100), "n" to it)) }
    diag.awaitPendingWrites()
    assertTrue("file ${file.length()} bytes > $maxBytes", file.length() <= maxBytes)
    val snapshot = diag.snapshot()
    assertEquals(39L, snapshot.events.last().detail["n"])
    assertEquals(40L, snapshot.events.size + snapshot.droppedByKind.getValue(LoggeRythmDiagnosticsKind.MIXER))
  }

  @Test
  fun anEventLargerThanTheWholeOutboxFailsLoudly() {
    val outbox = LoggeRythmDiagnosticsOutbox(file, maxBytes = 200)
    expectOutboxError("outbox holds 200") { outbox.append(draft("big", mapOf("note" to "y".repeat(150)))) }
  }

  @Test
  fun eventsTheServerWouldRefuseNeverReachTheOutbox() {
    val outbox = LoggeRythmDiagnosticsOutbox(file)
    expectOutboxError("not a UUID") { outbox.append(draft("x", emptyMap(), eventId = "e-1")) }
    expectOutboxError("created_at_ms") { outbox.append(draft("x", emptyMap(), createdAtMs = 1_000L)) }
    assertFalse(file.exists())
  }

  // ---- consent ------------------------------------------------------------------------------

  @Test
  fun categoriesAreStoredOnlyWithTheirOwnConsentAndTracksOnlyWithTrackConsent() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file))
    diag.setConsent(LoggeRythmDiagnosticsConsent(transitions = true))
    diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-deck-error", fromTrackId = "1", toTrackId = "2")
    diag.record(LoggeRythmDiagnosticsKind.DJ, "dj-join-in-too-late", fromTrackId = "1", toTrackId = "2")
    diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-clipping")
    diag.awaitPendingWrites()

    val events = diag.snapshot().events
    assertEquals(listOf("smart-deck-error", "dj-join-in-too-late"), events.map { it.code })
    events.forEach {
      assertNull(it.fromTrackId)
      assertNull(it.toTrackId)
    }
    assertFalse("track ids must not reach the file without their opt-in", file.readText().contains("TrackId"))
    assertEquals(3, logged.size)

    diag.setConsent(LoggeRythmDiagnosticsConsent(audioPerformance = true, includeTracks = true))
    diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-clipping", fromTrackId = "7")
    diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-deck-error")
    diag.awaitPendingWrites()
    val after = diag.snapshot().events
    assertEquals(listOf("mixer-clipping"), after.map { it.code })
    assertEquals("7", after.single().fromTrackId)
  }

  @Test
  fun withdrawingConsentPurgesStoredEventsAndTrackIdsAtOnce() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file, maxEvents = 4))
    diag.setConsent(allOn())
    diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-a", fromTrackId = "1", toTrackId = "2")
    diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-b", fromTrackId = "1", toTrackId = "2")
    diag.record(LoggeRythmDiagnosticsKind.DJ, "dj-a", fromTrackId = "3", toTrackId = "4")
    diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-a", fromTrackId = "5")
    diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-b")
    diag.awaitPendingWrites()
    assertEquals(mapOf(LoggeRythmDiagnosticsKind.SMART to 1L), diag.snapshot().droppedByKind)

    diag.setConsent(LoggeRythmDiagnosticsConsent(transitions = false, audioPerformance = true, includeTracks = true))
    // the upload read runs after the purge, so it never sees a withdrawn kind
    val batch = diag.readForUpload(200)
    assertEquals(listOf("mixer-a", "mixer-b"), batch.events.map { it["code"] })
    var snapshot = diag.snapshot()
    assertTrue("dropped counts of a withdrawn kind go too", snapshot.droppedByKind.isEmpty())
    assertEquals("5", snapshot.events.first().fromTrackId)

    diag.setConsent(LoggeRythmDiagnosticsConsent(transitions = false, audioPerformance = true, includeTracks = false))
    diag.awaitPendingWrites()
    snapshot = diag.snapshot()
    assertEquals(listOf("mixer-a", "mixer-b"), snapshot.events.map { it.code })
    assertNull(snapshot.events.first().fromTrackId)
    assertFalse(file.readText().contains("TrackId"))

    diag.setConsent(LoggeRythmDiagnosticsConsent())
    diag.awaitPendingWrites()
    assertTrue(diag.snapshot().events.isEmpty())
  }

  @Test
  fun consentWithdrawnWhileAWriteIsQueuedStillWins() {
    val gate = CountDownLatch(1)
    val executor = Executors.newSingleThreadExecutor()
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file), executor = executor)
    diag.setConsent(allOn())
    executor.execute { gate.await(5, TimeUnit.SECONDS) }
    diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-raced")
    diag.setConsent(LoggeRythmDiagnosticsConsent(audioPerformance = true))
    gate.countDown()
    diag.awaitPendingWrites()
    assertTrue(diag.snapshot().events.isEmpty())
  }

  @Test
  fun consentIsPersistedAndLoadedByTheNextProcess() {
    val first = recorder(LoggeRythmDiagnosticsOutbox(file))
    assertEquals(LoggeRythmDiagnosticsConsent(), first.consent())
    first.setConsent(LoggeRythmDiagnosticsConsent(audioPerformance = true, includeTracks = true))
    first.close()
    recorders.remove(first)

    // a restart without JS (media button, Android Auto) records with the account's consent
    val restarted = recorder(LoggeRythmDiagnosticsOutbox(file))
    assertEquals(LoggeRythmDiagnosticsConsent(audioPerformance = true, includeTracks = true), restarted.consent())
    restarted.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-clipping", fromTrackId = "9")
    restarted.awaitPendingWrites()
    assertEquals("9", restarted.snapshot().events.single().fromTrackId)
  }

  @Test
  fun theAccountBoundaryResetPersistsAllOffAndPurges() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file))
    diag.setConsent(allOn())
    diag.record(LoggeRythmDiagnosticsKind.DJ, "dj-a")
    diag.awaitPendingWrites()
    diag.resetForAccountBoundary()
    diag.awaitPendingWrites()
    assertTrue(diag.snapshot().events.isEmpty())
    assertEquals(LoggeRythmDiagnosticsConsent(), LoggeRythmDiagnosticsConsentStore(consentFile).load())
  }

  @Test
  fun aCorruptConsentFileFailsLoudly() {
    consentFile.parentFile!!.mkdirs()
    consentFile.writeText("{\"version\":1,\"transitions\":\"yes\",\"audioPerformance\":false,\"includeTracks\":false}")
    expectOutboxError("'transitions'") { LoggeRythmDiagnosticsConsentStore(consentFile).load() }
  }

  @Test
  fun aCorruptConsentFileIsConfinedToDiagnosticsAndRepairedByTheNextPush() {
    consentFile.parentFile!!.mkdirs()
    consentFile.writeText("not json")
    // the media service builds the recorder in onCreate: it must not throw, but it logs the cause
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file))
    assertTrue(logged.any { it.first.contains("consent file is unreadable") && it.second?.message?.contains("not JSON") == true })
    expectOutboxError("consent is unknown") { diag.consent() }
    expectOutboxError("consent is unknown") { diag.readForUpload(200) }

    // nothing is written while the consent is unknown; the failure reaches the uploader
    diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-clipping")
    diag.awaitPendingWrites()
    assertFalse(file.exists())
    expectOutboxError("failed operation") { diag.readForUpload(200) }

    // the account's next settings sync overwrites the unreadable file without parsing it
    diag.setConsent(allOn())
    assertEquals(allOn(), LoggeRythmDiagnosticsConsentStore(consentFile).load())
    diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-clipping")
    diag.awaitPendingWrites()
    assertEquals(1, diag.readForUpload(200).events.size)
  }

  @Test
  fun aMissingDeviceModelOrAppVersionDoesNotStopTheRecorderFromBeingBuilt() {
    val noDevice = LoggeRythmTransitionDiagnostics(
      outbox = LoggeRythmDiagnosticsOutbox(file),
      consentStore = LoggeRythmDiagnosticsConsentStore(consentFile),
      appVersionSource = { "1.2.3 (45)" },
      deviceSource = { throw LoggeRythmDiagnosticsOutboxException("Build.MODEL is empty; diagnostics need a device model") },
      log = { message, cause -> logged += message to cause },
      executor = Executors.newSingleThreadExecutor(),
    ).also { recorders += it }
    noDevice.setConsent(allOn())
    noDevice.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-clipping")
    noDevice.awaitPendingWrites()
    expectOutboxError("Build.MODEL is empty") { noDevice.readForUpload(200) }
    noDevice.close()
    recorders.remove(noDevice)

    val noVersion = LoggeRythmTransitionDiagnostics(
      outbox = LoggeRythmDiagnosticsOutbox(File(dir, "other.jsonl")),
      consentStore = LoggeRythmDiagnosticsConsentStore(consentFile),
      appVersionSource = { throw LoggeRythmDiagnosticsOutboxException("Package test has no versionName") },
      deviceSource = { device },
      log = { message, cause -> logged += message to cause },
      executor = Executors.newSingleThreadExecutor(),
    ).also { recorders += it }
    noVersion.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-clipping")
    noVersion.awaitPendingWrites()
    expectOutboxError("versionName") { noVersion.readForUpload(200) }
  }

  @Test
  fun aWithdrawalTakesEffectEvenWhenTheConsentFileCannotBeWritten() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file))
    diag.setConsent(allOn())
    diag.record(LoggeRythmDiagnosticsKind.DJ, "dj-a", fromTrackId = "1", toTrackId = "2")
    diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-b", fromTrackId = "3")
    diag.awaitPendingWrites()
    // a directory where the temp file goes makes every consent write fail
    File(consentFile.parentFile, "${consentFile.name}.tmp").mkdirs()

    val narrower = LoggeRythmDiagnosticsConsent(audioPerformance = true)
    expectOutboxError("Cannot persist diagnostics consent") { diag.setConsent(narrower) }
    assertEquals(narrower, diag.consent())
    diag.awaitPendingWrites()
    val left = diag.snapshot().events.single()
    assertEquals("mixer-b", left.code)
    assertNull(left.fromTrackId)

    // a widening waits for the write: the restriction stays in force
    expectOutboxError("Cannot persist diagnostics consent") { diag.setConsent(allOn()) }
    assertEquals(narrower, diag.consent())
    diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-x")
    diag.awaitPendingWrites()
    assertEquals(listOf("mixer-b"), diag.snapshot().events.map { it.code })

    // the account boundary still ends recording and purges even though it cannot persist
    expectOutboxError("Cannot persist diagnostics consent") { diag.resetForAccountBoundary() }
    assertEquals(LoggeRythmDiagnosticsConsent(), diag.consent())
    diag.awaitPendingWrites()
    assertTrue(diag.snapshot().events.isEmpty())
  }

  @Test
  fun aNewProcessAppliesThePersistedConsentToWhatACrashLeftBehind() {
    val first = recorder(LoggeRythmDiagnosticsOutbox(file))
    first.setConsent(allOn())
    first.record(LoggeRythmDiagnosticsKind.DJ, "dj-a", fromTrackId = "1")
    first.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-b", fromTrackId = "2")
    first.awaitPendingWrites()
    first.close()
    recorders.remove(first)
    // the narrower consent was persisted, then the process died before the queued purge ran
    LoggeRythmDiagnosticsConsentStore(consentFile).save(LoggeRythmDiagnosticsConsent(audioPerformance = true))

    val restarted = recorder(LoggeRythmDiagnosticsOutbox(file))
    val batch = restarted.readForUpload(200)
    assertEquals(listOf("mixer-b"), batch.events.map { it["code"] })
    assertNull(batch.events.single()["from_track_id"])
  }

  // ---- concurrency and failures -------------------------------------------------------------

  @Test
  fun concurrentRecordCallsAllLandInOrderWithUniqueIds() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file), randomIds = true)
    diag.setConsent(allOn())
    val threads = 8
    val perThread = 40
    val start = CountDownLatch(1)
    val errors = AtomicInteger(0)
    val workers = (0 until threads).map { t ->
      Thread {
        start.await()
        repeat(perThread) { i ->
          try {
            diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-test", mapOf("thread" to t, "i" to i))
          } catch (_: Throwable) {
            errors.incrementAndGet()
          }
        }
      }.also { it.start() }
    }
    start.countDown()
    workers.forEach { it.join(10_000) }
    diag.awaitPendingWrites()
    assertEquals(0, errors.get())

    val events = diag.snapshot().events
    assertEquals(threads * perThread, events.size)
    assertEquals(events.size, events.map { it.eventId }.toSet().size)
    assertEquals((1L..events.size).toList(), events.map { it.seq })
    for (t in 0 until threads) {
      val mine = events.filter { it.detail["thread"] == t.toLong() }.map { it.detail["i"] }
      assertEquals("thread $t kept its order", (0L until perThread).toList(), mine)
    }
    assertEquals(events, LoggeRythmDiagnosticsOutbox(file).snapshot().events)
  }

  @Test
  fun outboxWriteFailuresAreLoggedAndRethrownToTheUploader() {
    val blocker = File(dir, "not-a-dir").apply { writeText("x") }
    val diag = recorder(LoggeRythmDiagnosticsOutbox(File(blocker, "outbox.jsonl")))
    diag.setConsent(allOn())
    diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-clipping")
    diag.awaitPendingWrites()
    val failure = logged.firstOrNull { it.second != null }
    assertTrue("the failure must be logged with its cause: $logged", failure != null && failure.first.contains("mixer/mixer-clipping"))
    expectOutboxError("failed operation") { diag.readForUpload(200) }
    // reported once; the outbox itself is still readable
    assertTrue(diag.snapshot().events.isEmpty())
  }

  @Test
  fun aCorruptOutboxFailsLoudlyInsteadOfStartingOver() {
    file.parentFile!!.mkdirs()
    file.writeText(
      "{\"type\":\"header\",\"version\":3,\"outboxId\":\"${uuid(9)}\",\"nextSeq\":2,\"dropped\":{}}\nnot json\n",
    )
    expectOutboxError("line 2") { LoggeRythmDiagnosticsOutbox(file).snapshot() }
  }

  @Test
  fun malformedEventsAreRejectedAtTheCallSite() {
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file))
    expectIllegal { diag.record(LoggeRythmDiagnosticsKind.SMART, "Smart Failed") }
    expectIllegal { diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-" + "x".repeat(80)) }
    expectIllegal { diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-x", mapOf("ratio" to 0.5)) }
    expectIllegal { diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-x", mapOf("note" to "a\nb")) }
    expectIllegal { diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-x", mapOf("bad key" to 1)) }
    // the server's key pattern is snake_case: camelCase call sites fail here, not as a 422 later
    expectIllegal { diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-x", mapOf("sampleRate" to 1)) }
    expectIllegal { diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-x", mapOf("_x" to 1)) }
    expectIllegal { diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-x", mapOf("k" + "x".repeat(40) to 1)) }
    expectIllegal { diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-x", mapOf("note" to "z".repeat(161))) }
    expectIllegal { diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-x", (0..32).associate { "k$it" to it }) }
    expectIllegal { diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-x", fromTrackId = "") }
    expectIllegal { diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-x", toTrackId = "9".repeat(65)) }
    // mixer stats: exactly the fixed set, no collision with detail, and within the key limit
    expectIllegal { diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-x", mixerStats = mapOf("mixedFrames" to 1L)) }
    expectIllegal {
      diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-x", mapOf("mixer_channels" to 1), mixerStats = mixerStats())
    }
    expectIllegal {
      diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-x", (0..24).associate { "k$it" to it }, mixerStats = mixerStats())
    }
    // 24 own keys + 8 mixer stats = 32 is the limit and fine
    diag.record(LoggeRythmDiagnosticsKind.MIXER, "mixer-x", (0..23).associate { "k$it" to it }, mixerStats = mixerStats())
  }

  @Test
  fun theSmartSummaryWithItsLargestExtrasFitsTheServerSchema() {
    // LoggeRythmSmartHandoff.summary() (12) + stage + up to three extras + 8 mixer stats
    val summary = listOf(
      "sample_rate", "entry_frame", "fade_end_frame", "splice_frame", "prior_offset_frames",
      "content_offset_frames", "last_lag_frames", "corrections", "dropped_frames", "held_frames",
      "measurements", "splice_attempts",
    ).associateWith { 1L } + mapOf("stage" to "prepare", "error_code" to 1, "error_name" to "x", "mixer_failure" to "y")
    val diag = recorder(LoggeRythmDiagnosticsOutbox(file))
    diag.record(LoggeRythmDiagnosticsKind.SMART, "smart-deck-error", summary, mixerStats = mixerStats())
  }

  // ---- helpers ------------------------------------------------------------------------------

  private fun allOn() = LoggeRythmDiagnosticsConsent(transitions = true, audioPerformance = true, includeTracks = true)

  private fun mixerStats(underrunEvents: Long = 0L): Map<String, Long> =
    LoggeRythmTransitionDiagnostics.MIXER_STAT_KEYS.associateWith { if (it == "underrun_events") underrunEvents else 0L }

  private fun uuid(n: Int) = "00000000-0000-4000-8000-%012d".format(n)

  private fun recorder(
    outbox: LoggeRythmDiagnosticsOutbox,
    ids: List<String>? = null,
    clock: () -> Long = { 1_700_000_000_000L },
    executor: java.util.concurrent.ExecutorService = Executors.newSingleThreadExecutor(),
    randomIds: Boolean = false,
    onStored: () -> Unit = {},
  ): LoggeRythmTransitionDiagnostics {
    val next = AtomicInteger(0)
    return LoggeRythmTransitionDiagnostics(
      outbox = outbox,
      consentStore = LoggeRythmDiagnosticsConsentStore(consentFile),
      appVersionSource = { "1.2.3 (45)" },
      deviceSource = { device },
      log = { message, cause -> logged += message to cause },
      executor = executor,
      clockMs = clock,
      newEventId = {
        when {
          randomIds -> java.util.UUID.randomUUID().toString()
          ids != null -> ids[next.getAndIncrement()]
          else -> uuid(next.incrementAndGet())
        }
      },
      onStored = onStored,
    ).also { recorders += it }
  }

  private fun draft(
    code: String,
    detail: Map<String, Any>,
    eventId: String = "00000000-0000-4000-8000-000000000001",
    createdAtMs: Long = 1_700_000_000_000L,
  ) = LoggeRythmDiagnosticsOutbox.Draft(
    eventId = eventId,
    createdAtMs = createdAtMs,
    kind = LoggeRythmDiagnosticsKind.MIXER,
    code = code,
    detail = detail,
    fromTrackId = null,
    toTrackId = null,
    appVersion = "v",
  )

  private fun expectIllegal(block: () -> Unit) {
    try {
      block()
      fail("expected IllegalArgumentException")
    } catch (_: IllegalArgumentException) {
    }
  }

  private fun expectOutboxError(fragment: String, block: () -> Unit) {
    try {
      block()
      fail("expected LoggeRythmDiagnosticsOutboxException containing '$fragment'")
    } catch (expected: LoggeRythmDiagnosticsOutboxException) {
      assertTrue("'${expected.message}' should contain '$fragment'", expected.message!!.contains(fragment))
    }
  }
}

private fun JSONObject.keyNames(): Set<String> = keys().asSequence().toSet()

class LoggeRythmDiagnosticsUploadDecisionTest {
  @Test
  fun aDoneRunSucceedsAndRunsOnceMoreOnlyWhenAnUploadWasRequestedDuringIt() {
    assertEquals(
      LoggeRythmDiagnosticsUploadDecision.SUCCEED,
      LoggeRythmDiagnosticsUploadDecision.of(LoggeRythmDiagnosticsUploadOutcome.DONE, requestedDuringRun = false),
    )
    assertEquals(
      LoggeRythmDiagnosticsUploadDecision.SUCCEED_WITH_FOLLOW_UP,
      LoggeRythmDiagnosticsUploadDecision.of(LoggeRythmDiagnosticsUploadOutcome.DONE, requestedDuringRun = true),
    )
  }

  @Test
  fun retryOrNoReportRetriesWithBackoff() {
    for (requested in listOf(false, true)) {
      assertEquals(
        LoggeRythmDiagnosticsUploadDecision.RETRY,
        LoggeRythmDiagnosticsUploadDecision.of(LoggeRythmDiagnosticsUploadOutcome.RETRY, requested),
      )
      assertEquals(LoggeRythmDiagnosticsUploadDecision.RETRY, LoggeRythmDiagnosticsUploadDecision.of(null, requested))
    }
  }
}
