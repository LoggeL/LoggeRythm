package top.logge.loggerythm.player

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** Strict Hörjahr payload/strings/options parsing on the JVM (fixture shared with the TS tests). */
class LoggeRythmWrappedModelTest {
  private fun resource(name: String): String =
    requireNotNull(javaClass.classLoader?.getResource(name)) { "test resource $name missing" }.readText()

  private val fixture by lazy { resource("wrappedExhibition.json") }
  private val stringsJson by lazy { resource("wrappedStrings.json") }

  private fun mutated(edit: (JSONObject) -> Unit): String = JSONObject(fixture).also(edit).toString()

  private fun parseError(json: String): String =
    assertThrows(IllegalArgumentException::class.java) { LoggeRythmWrappedModel.parse(json) }.message ?: ""

  @Test
  fun parsesTheFixture() {
    val model = LoggeRythmWrappedModel.parse(fixture)
    assertEquals(2026, model.year)
    assertTrue(model.vorpremiere)
    assertEquals(24, model.tracks.size)
    assertEquals(14, model.artists.size)
    assertEquals(16, model.availableCount)
    assertEquals(1949, model.totals.playCount)
    assertEquals(13, model.state("die_fuenf").number)
    assertEquals(listOf(3, 1, 2), model.dieFuenf!!.guessRanks)
    assertEquals(5, model.palette.pigments.size)
    // Track 23 has no cover and the grisaille pigment.
    assertNull(model.track(23).cover)
    assertEquals(5, model.track(23).pigment)
  }

  /**
   * The API's generated fixtures (api/tests/fixtures/wrapped_exhibition_{example,sparse}.json), copied
   * byte-for-byte into test resources; api/tests/test_wrapped_exhibition.py fails when a copy drifts.
   */
  @Test
  fun parsesTheApiFixture() {
    val model = LoggeRythmWrappedModel.parse(resource("wrappedExhibitionApi.json"))
    assertEquals(2026, model.year)
    assertTrue(model.vorpremiere)
    assertEquals(125, model.tracks.size)
    assertEquals(24, model.artists.size)
    assertEquals(2733, model.totals.playCount)
    assertEquals(16, model.availableCount)
    assertEquals(listOf(5, 1, 2), model.dieFuenf!!.guessRanks)
    assertEquals("covers", model.palette.source)
    assertEquals("measured", model.tempo.source)
    assertEquals(336, model.calendar.size)
    assertEquals("Lena Ö.", model.displayName)
  }

  @Test
  fun parsesTheApiSparseFixtureWithUnavailableExhibits() {
    val model = LoggeRythmWrappedModel.parse(resource("wrappedExhibitionApiSparse.json"))
    assertEquals(6, model.totals.playCount)
    assertEquals("monochrome", model.palette.source)
    assertEquals("default", model.tempo.source)
    assertEquals(60.0, model.tempo.bpm, 0.0)
    val available = model.exhibits.filter { it.available }.map { it.id }
    assertEquals(listOf("vernissage", "erster_ton", "bohrkern", "fries", "finissage"), available)
    assertEquals(5, model.availableCount)
    assertNull(model.pigment)
    assertNull(model.dieFuenf)
    assertNull(model.salon)
    val pigment = model.state("pigment")
    assertEquals("no_covers", pigment.reason)
    assertEquals("Keines deiner Plays hat ein Cover – ohne Cover gibt es keine Pigmente.", pigment.detailDe)
    assertEquals(
      "Erst 4 aktive Tage – dieses Exponat braucht mindestens 7.",
      model.state("webteppich").detailDe,
    )
    for (state in model.exhibits.filter { !it.available }) {
      assertTrue(state.id, state.reason != null && state.detailDe != null && state.detailEn != null)
    }
    assertTrue(model.tracks.all { it.cover == null && it.pigment == 5 })
  }

  @Test
  fun rejectsMissingFieldsWithTheirPath() {
    val message = parseError(mutated { it.remove("year") })
    assertTrue(message, message.contains("year"))
    assertTrue(message, message.contains("missing"))
  }

  @Test
  fun rejectsNonJson() {
    assertTrue(parseError("not json").contains("not a JSON object"))
  }

  @Test
  fun parsesTheRevision2Summary() {
    val model = LoggeRythmWrappedModel.parse(fixture)
    assertEquals(2, model.revision)
    val summary = model.finissageSummary
    assertEquals(model.totals.listeningSec / 60, summary.listeningMin)
    assertEquals(model.jahresuhr!!.peakHour, summary.peakHour)
    assertEquals(model.salon!!.artists.take(5).map { it.artist }, summary.topArtists.map { it.artist })
    assertEquals(model.dieFuenf!!.entries.map { it.track }, summary.topTracks.map { it.track })
    assertEquals(listOf("Blau", "Dunkeltürkis", "Helltürkis", "Grün", "Gelb"), model.palette.pigments.map { it.plainDe })
    val sparse = LoggeRythmWrappedModel.parse(resource("wrappedExhibitionApiSparse.json"))
    assertEquals(2, sparse.finissageSummary.topArtists.size)
    assertEquals(listOf("Grau", "Dunkelgrau", "Hellgrau", "Schwarz", "Weiß"), sparse.palette.pigments.map { it.plainDe })
  }

  @Test
  fun rejectsAnOlderRevisionLoudly() {
    assertEquals(
      "Hörjahr: Der Server liefert eine ältere Ausstellung (Revision fehlt); bitte später erneut laden.",
      parseError(mutated { it.remove("revision") }),
    )
    assertTrue(parseError(mutated { it.put("revision", 1) }).contains("(Revision 1)"))
    val noSummary = parseError(mutated { it.getJSONObject("finissage").remove("summary") })
    assertTrue(noSummary, noSummary.contains("finissage.summary"))
    val both = parseError(
      mutated { root ->
        root.getJSONObject("finissage").getJSONObject("summary").getJSONArray("top_artists").getJSONObject(0)
          .put("picture_error", "kaputt")
      },
    )
    assertTrue(both, both.contains("exactly one of picture and picture_error"))
  }

  @Test
  fun rejectsWrongSchemaVersion() {
    assertTrue(parseError(mutated { it.put("schema_version", 2) }).contains("schema_version"))
  }

  @Test
  fun rejectsExhibitsOutOfOrder() {
    val message = parseError(
      mutated { root ->
        val exhibits = root.getJSONArray("exhibits")
        val first = exhibits.getJSONObject(1)
        exhibits.put(1, exhibits.getJSONObject(2))
        exhibits.put(2, first)
      },
    )
    assertTrue(message, message.contains("exhibits"))
  }

  @Test
  fun rejectsGuessRanksWithoutTheWinner() {
    val message = parseError(
      mutated { root -> root.getJSONObject("die_fuenf").put("guess_ranks", JSONArray(listOf(2, 3, 4))) },
    )
    assertTrue(message, message.contains("guess_ranks"))
  }

  @Test
  fun rejectsAnAvailableExhibitWithoutPayload() {
    val message = parseError(mutated { root -> root.put("relief", JSONObject.NULL) })
    assertTrue(message, message.contains("relief"))
  }

  @Test
  fun rejectsOutOfRangeTrackReferences() {
    val message = parseError(
      mutated { root -> root.getJSONObject("ohrwurm").put("track", 999) },
    )
    assertTrue(message, message.contains("ohrwurm"))
  }

  @Test
  fun stringsResolveBothLocalesAndFailLoudly() {
    val de = WrappedStrings.parse(stringsJson, "de")
    val en = WrappedStrings.parse(stringsJson, "en")
    assertEquals("HÖRJAHR 2026", de.t("header.title", "year" to 2026))
    assertEquals("Januar", de.months[0])
    assertNotEquals(de.t("chrome.option.werkschild"), en.t("chrome.option.werkschild"))
    assertTrue(
      assertThrows(IllegalArgumentException::class.java) { de.t("header.title") }.message!!.contains("{year}"),
    )
    assertTrue(
      assertThrows(IllegalArgumentException::class.java) { de.t("no.such.key") }.message!!.contains("no.such.key"),
    )
    assertThrows(IllegalArgumentException::class.java) { WrappedStrings.parse(stringsJson, "fr") }
  }

  @Test
  fun countStringsUseTheSingularForExactlyOne() {
    val de = WrappedStrings.parse(stringsJson, "de")
    val en = WrappedStrings.parse(stringsJson, "en")
    assertEquals("1 Stunde", de.tn("fmt.long.hours", 1, "h" to "1"))
    assertEquals("2 Stunden", de.tn("fmt.long.hours", 2, "h" to "2"))
    assertEquals("0 Stunden", de.tn("fmt.long.hours", 0, "h" to "0"))
    assertEquals("1 Tag", de.tn("webteppich.display", 1, "days" to "1"))
    assertEquals("Gerade läuft eine neue Serie: 1 Tag.", de.tn("webteppich.current", 1, "days" to "1"))
    assertEquals("Deine längste Serie war ein einzelner Tag: 3. Mai.", de.tn("webteppich.lead", 1, "start" to "3. Mai", "end" to "3. Mai"))
    assertEquals("Die meisten neuen Künstler kamen im Mai dazu: 1.", de.t("fries.discovery", "month" to "Mai", "n" to "1"))
    assertEquals("Häufigster Gast: Ava (1 Play als Feature).", de.tn("sternbild.guest", 1, "name" to "Ava", "plays" to "1"))
    assertEquals("1 WIEDERGABE · 1 TAG", de.t("vernissage.material", "plays" to de.tn("count.playsCaps", 1, "n" to "1"), "days" to de.tn("count.daysCaps", 1, "n" to "1")))
    assertEquals("2 WIEDERGABEN · 1 TAG", de.t("vernissage.material", "plays" to de.tn("count.playsCaps", 2, "n" to "2"), "days" to de.tn("count.daysCaps", 1, "n" to "1")))
    assertEquals("12 WIEDERGABEN · 1 TAG", de.tn("ohrwurm.material", 1, "plays" to "12", "days" to "1"))
    assertEquals(
      "3-mal gehört, 1 Song.",
      de.t("salon.count", "plays" to de.tn("count.times", 3, "n" to "3"), "distinct" to de.tn("salon.distinct", 1, "n" to "1")),
    )
    assertEquals("einmal gehört, 2 verschiedene Songs.", de.t("salon.count", "plays" to de.tn("count.times", 1, "n" to "1"), "distinct" to de.tn("salon.distinct", 2, "n" to "2")))
    assertEquals("Tag am Stück", de.tn("fin.statStreak", 1))
    assertEquals("1 ARTIST IMAGE, 2 ALBUMS NOT LOADED", en.t("fin.noteFailures", "parts" to listOf(en.tn("count.portraitsCaps", 1, "n" to "1"), en.tn("count.albumsCaps", 2, "n" to "2")).joinToString(", ")))
    assertEquals("1 minute", en.tn("fmt.long.minutes", 1, "m" to "1"))
    assertEquals("You played it once more.", en.tn("ersterTon.repeat", 1, "n" to "1"))
    assertEquals("You played it 4 more times.", en.tn("ersterTon.repeat", 4L, "n" to "4"))
    assertTrue(
      assertThrows(IllegalArgumentException::class.java) { de.tn("header.title", 1, "year" to 2026) }.message!!.contains("header.title"),
    )
  }

  @Test
  fun stringsWithoutSingularFormsAreRejected() {
    val noSingular = JSONObject(stringsJson).also { it.getJSONObject("de").remove("singular") }.toString()
    assertTrue(
      assertThrows(IllegalArgumentException::class.java) { WrappedStrings.parse(noSingular, "de") }.message!!.contains("singular"),
    )
    val orphan = JSONObject(stringsJson).also { it.getJSONObject("de").getJSONObject("singular").put("no.such.key", "x") }.toString()
    assertTrue(
      assertThrows(IllegalArgumentException::class.java) { WrappedStrings.parse(orphan, "de") }.message!!.contains("no.such.key"),
    )
  }

  @Test
  fun formatsLikeTheTsSide() {
    val de = WrappedStrings.parse(stringsJson, "de")
    val en = WrappedStrings.parse(stringsJson, "en")
    assertEquals("1.949", LoggeRythmWrappedFormat.int(1949, "de"))
    assertEquals("1,949", LoggeRythmWrappedFormat.int(1949, "en"))
    // Short (labels) and long (sentences) durations round like web `fmtDuration`/`fmtDurationLong`.
    assertEquals("912 Std.", LoggeRythmWrappedFormat.duration(912 * 3600 + 59, de))
    assertEquals("6 Std. 12 Min.", LoggeRythmWrappedFormat.duration(6 * 3600 + 12 * 60, de))
    assertEquals("48 Min.", LoggeRythmWrappedFormat.duration(47 * 60 + 30, de))
    assertEquals("6 h 12 min", LoggeRythmWrappedFormat.duration(6 * 3600 + 12 * 60, en))
    assertEquals("97 Stunden", LoggeRythmWrappedFormat.durationLong(97 * 3600 + 1200, de))
    assertEquals("1 Stunde", LoggeRythmWrappedFormat.durationLong(3600, de))
    assertEquals("4 Std. 14 Min.", LoggeRythmWrappedFormat.durationLong(4 * 3600 + 14 * 60, de))
    assertEquals("1 Minute", LoggeRythmWrappedFormat.durationLong(70, de))
    assertEquals("58 minutes", LoggeRythmWrappedFormat.durationLong(58 * 60, en))
    assertThrows(IllegalArgumentException::class.java) { LoggeRythmWrappedFormat.duration(-1, de) }
    assertEquals("3. März", LoggeRythmWrappedFormat.date("2026-03-03", 2026, de))
    assertEquals("3 March 2025", LoggeRythmWrappedFormat.date("2025-03-03T10:00:00", 2026, en))
    assertEquals("07:05", LoggeRythmWrappedFormat.time(425))
    assertEquals("23:59:58", LoggeRythmWrappedFormat.time("2026-11-30T23:59:58", withSeconds = true))
    assertEquals("1,5", LoggeRythmWrappedFormat.oneDecimal(1.46, "de"))
    assertEquals("2", LoggeRythmWrappedFormat.oneDecimal(2.0, "en"))
  }

  @Test
  fun walksFourteenPicturesWithFixedNumbers() {
    assertEquals(14, WRAPPED_SHOWN_ORDER.size)
    assertTrue(WRAPPED_EXHIBIT_IDS.containsAll(WRAPPED_SHOWN_ORDER))
    assertFalse("sternbild" in WRAPPED_SHOWN_ORDER || "relief" in WRAPPED_SHOWN_ORDER)
    // The artist of the year comes before the river of artists around them.
    assertTrue(WRAPPED_SHOWN_ORDER.indexOf("salon") < WRAPPED_SHOWN_ORDER.indexOf("fluss"))
    assertEquals(1, wrappedDisplayNumber("vernissage"))
    assertEquals(8, wrappedDisplayNumber("salon"))
    assertEquals(14, wrappedDisplayNumber("finissage"))
    assertTrue(assertThrows(IllegalArgumentException::class.java) { wrappedDisplayNumber("sternbild") }.message!!.contains("sternbild"))
  }

  private val baseOptions =
    """{"wall":"nacht","werkschild":true,"zahlen":true,"name":true,"abstrakt":false,"locale":"de","mode":"story_live","format":"story"}"""

  @Test
  fun parsesRenderOptionsStrictly() {
    val options = WrappedRenderOptions.parse(baseOptions)
    assertEquals("nacht", options.wall)
    assertNull(options.step)
    assertEquals(0.0, options.minTextPx, 0.0)
    val withStep = WrappedRenderOptions.parse(baseOptions.replace("}", ""","step":2,"guessResult":"wrong","guessedTrack":4}"""))
    assertEquals(2, withStep.step)
    assertEquals("wrong", withStep.guessResult)
    assertNotEquals(options.cacheKey(), withStep.cacheKey())
    assertEquals(options.cacheKey(), WrappedRenderOptions.parse(baseOptions).cacheKey())

    fun code(json: String) = assertThrows(LoggeRythmWrappedException::class.java) { WrappedRenderOptions.parse(json) }
    assertEquals("wrapped-options-invalid", code(baseOptions.replace("nacht", "neon")).code)
    assertTrue(code(baseOptions.replace("}", ""","extra":1}""")).message!!.contains("unknown option extra"))
    assertTrue(code(baseOptions.replace(""""zahlen":true,""", "")).message!!.contains("zahlen"))
    assertTrue(code(baseOptions.replace("}", ""","step":7}""")).message!!.contains("step"))
    assertTrue(code(baseOptions.replace("}", ""","step":1.5}""")).message!!.contains("step"))
    assertFalse(code("[]").message.isNullOrBlank())
  }

  @Test
  fun parsesPosterRequestsStrictly() {
    val requests = LoggeRythmWrappedExport.parsePosterRequests("""[{"id":"vernissage"},{"id":"die_fuenf","step":4}]""")
    assertEquals(listOf(WrappedPosterRequest("vernissage", null), WrappedPosterRequest("die_fuenf", 4)), requests)
    assertThrows(LoggeRythmWrappedException::class.java) { LoggeRythmWrappedExport.parsePosterRequests("""[{"id":1}]""") }
    assertThrows(LoggeRythmWrappedException::class.java) {
      LoggeRythmWrappedExport.parsePosterRequests("""[{"id":"pigment","size":3}]""")
    }
    assertThrows(LoggeRythmWrappedException::class.java) { LoggeRythmWrappedExport.parsePosterRequests("{}") }
  }
}
