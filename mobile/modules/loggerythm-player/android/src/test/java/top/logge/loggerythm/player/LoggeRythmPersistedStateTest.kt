package top.logge.loggerythm.player

import java.nio.charset.StandardCharsets
import java.nio.file.Files
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmPersistedStateTest {
  private val privateRoot = Files.createTempDirectory("loggerythm-persisted-state").toFile()
  private val codec = LoggeRythmPersistedStateCodec(LoggeRythmPlayerProtocol(listOf(privateRoot)))
  private val binding = LoggeRythmPersistedSessionBinding(
    accountScope = "user:441",
    origin = "https://loggerythm.logge.top",
  )

  @Test
  fun roundTripPreservesExactUrisQueueProductStateAndSleep() {
    val state = sampleState(
      sleep = LoggeRythmPersistedSleepState.Time(
        triggerAtEpochMs = 1_800_000_000_000L,
        fadeOutMs = 5_000L,
      ),
    )

    val restored = codec.decode(codec.encode(state), binding)

    assertEquals(state, restored)
    assertEquals(
      "https://loggerythm.logge.top/api/tracks/one/stream?nonce=a%2Fb&part=1",
      restored.queue.first().url,
    )
    assertEquals("all", restored.repeatMode)
    assertEquals(listOf("stable:one", "stable:two"), restored.contextShuffle.restoreOrder)
    assertEquals(setOf(RemotePlayerCapability.PLAY_PAUSE, RemotePlayerCapability.NEXT), restored.remoteCapabilities)
    assertEquals("track:auto-one", restored.browseTree?.root?.children?.single()?.children?.single()?.id)
    assertFalse(restored.queue.first().toString().contains("sf_session"))
    assertFalse(restored.toString().contains(binding.accountScope))
    assertFalse(restored.toString().contains(binding.origin))
    assertFalse(restored.toString().contains("browse-session"))
    assertFalse(restored.browseTree.toString().contains("browse-session"))
    assertFalse(restored.queue.first().toPlayerItemSpec().toString().contains("sf_session"))
    assertEquals(restored.queue.first(), restored.queue.first().toPlayerItemSpec().toPersistedQueueItem())
  }

  @Test
  fun authenticatedServiceOnlyDecodeUsesEncryptedBindingButExactDecodeStillRejectsOtherAccount() {
    val encoded = codec.encode(sampleState())

    assertEquals(sampleState(), codec.decodeAuthenticatedSelfBound(encoded))
    assertCode("session-binding-mismatch") {
      codec.decode(encoded, binding.copy(accountScope = "user:442"))
    }
  }

  @Test
  fun migratesSchemaV1QueueBindingAndPlaybackStateWithoutInventingBrowseOrCommandPolicy() {
    val state = sampleState()
    val legacy = JSONObject(String(codec.encode(state), StandardCharsets.UTF_8))
      .put("version", 1)
      .apply {
        remove("browseTree")
        remove("remoteCapabilities")
        remove("playbackEventJournal")
        remove("lastPlayMediaId")
        remove("playbackJournalQueueGeneration")
        remove("likedTrackIds")
      }
      .toString()
      .toByteArray(StandardCharsets.UTF_8)
    val expected = state.copy(browseTree = null, remoteCapabilities = null, likedTrackIds = null)

    assertEquals(expected, codec.decode(legacy, binding))
    assertEquals(expected, codec.decodeAuthenticatedSelfBound(legacy))
  }

  @Test
  fun migratesSchemaV2WithoutInventingPlaybackEventsOrLastTrack() {
    val state = sampleState()
    val previous = JSONObject(String(codec.encode(state), StandardCharsets.UTF_8))
      .put("version", 2)
      .apply {
        remove("playbackEventJournal")
        remove("lastPlayMediaId")
        remove("playbackJournalQueueGeneration")
        remove("likedTrackIds")
      }
      .toString()
      .toByteArray(StandardCharsets.UTF_8)

    val restored = codec.decode(previous, binding)

    assertEquals(emptyList<LoggeRythmPlaybackEvent>(), restored.playbackEventJournal)
    assertEquals(null, restored.lastPlayMediaId)
    assertEquals(null, restored.likedTrackIds)
    assertEquals(
      state.copy(
        playbackEventJournal = emptyList(),
        lastPlayMediaId = null,
        likedTrackIds = null,
      ),
      restored,
    )
  }

  @Test
  fun migratesSchemaV3WithoutInventingLikedTrackIds() {
    val state = sampleState().copy(likedTrackIds = setOf("100", "200"))
    val v3 = JSONObject(String(codec.encode(state), StandardCharsets.UTF_8))
      .put("version", 3)
      .apply { remove("likedTrackIds") }
      .toString()
      .toByteArray(StandardCharsets.UTF_8)

    val restored = codec.decode(v3, binding)

    assertEquals(null, restored.likedTrackIds)
    assertEquals(state.copy(likedTrackIds = null), restored)
  }

  @Test
  fun migratesSchemaV4DropsPreFixLoudnessFromQueueAndBrowseExtras() {
    // Raw Deezer loudness stored as a gain: the quiet track would be attenuated by 13.5 dB.
    val preFix = loudnessExtras("one", 0, gainDb = -13.5, lufs = null, peak = 0.9)
    val trusted = loudnessExtras("two", 1, gainDb = -4.5, lufs = -9.5, peak = 0.98)
    val state = sampleState().copy(
      queue = listOf(
        sampleItem("one", 0).copy(extrasJson = preFix),
        sampleItem("two", 1).copy(extrasJson = trusted),
      ),
      browseTree = sampleBrowseTree(
        leafExtrasJson = JSONObject()
          .put("track", loudnessTrack("auto-one", gainDb = -8.0, lufs = -9.0, peak = null))
          .put("radio", false)
          .toString(),
      ),
    )
    val v4 = JSONObject(String(codec.encode(state), StandardCharsets.UTF_8))
      .put("version", 4)
      .toString()
      .toByteArray(StandardCharsets.UTF_8)

    val restored = codec.decode(v4, binding)

    val cleaned = JSONObject(restored.queue[0].extrasJson)
    val cleanedTrack = cleaned.getJSONObject("track")
    assertTrue(cleanedTrack.isNull("loudness_gain_db"))
    assertTrue(cleanedTrack.isNull("loudness_peak"))
    assertFalse(cleanedTrack.has("loudness_lufs"))
    assertEquals("Track one", cleanedTrack.getString("title"))
    assertEquals("none", cleaned.getJSONObject("loudnessNormalization").getString("source"))
    assertEquals(
      1f,
      LoggeRythmLoudnessNormalization.gainLinearFromExtras(restored.queue[0].extrasJson),
      0f,
    )
    assertEquals("context", cleaned.getString("queueOrigin"))
    assertEquals(trusted, restored.queue[1].extrasJson)
    val leafTrack = JSONObject(
      requireNotNull(restored.browseTree).root.children.single().children.single().extrasJson,
    ).getJSONObject("track")
    assertTrue(leafTrack.isNull("loudness_gain_db"))
    assertTrue(leafTrack.isNull("loudness_lufs"))
    assertEquals(restored, codec.decodeAuthenticatedSelfBound(v4))

    // Re-encoded as the current schema, the cleaned state round-trips unchanged.
    val upgraded = codec.encode(restored)
    assertEquals(
      LoggeRythmPersistedStateCodec.SCHEMA_VERSION,
      JSONObject(String(upgraded, StandardCharsets.UTF_8)).getInt("version"),
    )
    assertEquals(restored, codec.decode(upgraded, binding))
  }

  @Test
  fun currentSchemaNeverRewritesLoudnessIncludingGainOnlyValues() {
    val gainOnly = loudnessExtras("one", 0, gainDb = -3.0, lufs = null, peak = null)
    val state = sampleState().copy(
      queue = listOf(sampleItem("one", 0).copy(extrasJson = gainOnly), sampleItem("two", 1)),
    )

    val restored = codec.decode(codec.encode(state), binding)

    assertEquals(state, restored)
    assertEquals(gainOnly, restored.queue[0].extrasJson)
  }

  @Test
  fun migratesSchemaV4WithNullSentinelLoudnessAndKeepsTheRestOfTheState() {
    // Restored native snapshots carry Android's JSON-null sentinel string for absent loudness.
    val sentinel = JSONObject(loudnessExtras("one", 0, gainDb = -3.0, lufs = null, peak = null))
    sentinel.getJSONObject("track")
      .put("loudness_gain_db", "null")
      .put("loudness_lufs", "null")
      .put("loudness_peak", "null")
    val nonNumeric = JSONObject(loudnessExtras("two", 1, gainDb = -4.5, lufs = -9.5, peak = null))
    nonNumeric.getJSONObject("track").put("loudness_lufs", "loud")
    val state = sampleState().copy(
      queue = listOf(
        sampleItem("one", 0).copy(extrasJson = sentinel.toString()),
        sampleItem("two", 1).copy(extrasJson = nonNumeric.toString()),
      ),
      likedTrackIds = setOf("100", "42"),
    )
    val v4 = JSONObject(String(codec.encode(state), StandardCharsets.UTF_8))
      .put("version", 4)
      .toString()
      .toByteArray(StandardCharsets.UTF_8)

    val restored = codec.decode(v4, binding)

    assertEquals(listOf("one", "two"), restored.queue.map { it.id })
    assertEquals(state.activeIndex, restored.activeIndex)
    assertEquals(state.positionMs, restored.positionMs)
    assertEquals(setOf("100", "42"), restored.likedTrackIds)
    restored.queue.forEach { item ->
      val extras = JSONObject(item.extrasJson)
      val track = extras.getJSONObject("track")
      LoggeRythmLoudnessNormalization.TRACK_LOUDNESS_KEYS.forEach { key ->
        assertTrue(track.isNull(key))
      }
      assertEquals("none", extras.getJSONObject("loudnessNormalization").getString("source"))
      assertEquals(1f, LoggeRythmLoudnessNormalization.gainLinearFromExtras(item.extrasJson), 0f)
    }
  }

  @Test
  fun migratesSchemaV4WithNonObjectTrackExtraByNeutralizingNormalization() {
    val extras = JSONObject(loudnessExtras("one", 0, gainDb = -13.5, lufs = null, peak = null))
      .put("track", "one")
    val state = sampleState().copy(
      queue = listOf(sampleItem("one", 0).copy(extrasJson = extras.toString()), sampleItem("two", 1)),
    )
    val v4 = JSONObject(String(codec.encode(state), StandardCharsets.UTF_8))
      .put("version", 4)
      .toString()
      .toByteArray(StandardCharsets.UTF_8)

    val restored = codec.decode(v4, binding)

    val cleaned = JSONObject(restored.queue[0].extrasJson)
    assertEquals("one", cleaned.getString("track"))
    assertEquals("none", cleaned.getJSONObject("loudnessNormalization").getString("source"))
    assertEquals(state.queue[1], restored.queue[1])
  }

  @Test
  fun roundTripsLikedTrackIdsIncludingEmptyDistinctionAndRejectsInvalidOrDuplicateIds() {
    val populated = sampleState().copy(likedTrackIds = setOf("900", "42"))
    val restoredPopulated = codec.decode(codec.encode(populated), binding)
    assertEquals(setOf("42", "900"), restoredPopulated.likedTrackIds)
    assertFalse(restoredPopulated.toString().contains("900"))

    val syncedEmpty = sampleState().copy(likedTrackIds = emptySet())
    assertEquals(emptySet<String>(), codec.decode(codec.encode(syncedEmpty), binding).likedTrackIds)

    val unsynced = sampleState().copy(likedTrackIds = null)
    assertEquals(null, codec.decode(codec.encode(unsynced), binding).likedTrackIds)

    assertCode("liked-track-id-invalid") {
      codec.encode(sampleState().copy(likedTrackIds = setOf("not-numeric")))
    }

    val duplicate = JSONObject(String(codec.encode(populated), StandardCharsets.UTF_8))
      .put("likedTrackIds", JSONArray().put("42").put("42"))
      .toString()
      .toByteArray(StandardCharsets.UTF_8)
    assertCode("liked-track-id-duplicate") {
      codec.decode(duplicate, binding)
    }
  }

  @Test
  fun rejectsCrossOriginBrowseCookiesAndNonCanonicalBrowseRoot() {
    val crossOrigin = sampleState().copy(
      browseTree = sampleBrowseTree(
        url = "https://cdn.example/auto-one",
        cookie = "browse-session=opaque",
      ),
    )
    assertCode("cookie-origin-mismatch") { codec.encode(crossOrigin) }
    assertCode("browse-root-id-invalid") {
      codec.encode(sampleState().copy(
        browseTree = BrowseTreeSpec(sampleBrowseTree().root.copy(id = "other:root")),
      ))
    }
  }

  @Test
  fun browseLeafPrivateExtrasSurviveCodecAndCarCreatedQueueRestore() {
    val trackExtras = JSONObject()
      .put(
        "track",
        JSONObject()
          .put("id", "auto-one")
          .put("title", "Auto One")
          .put("artist", "Artist")
          .put("artists", JSONArray()),
      )
      .put("radio", false)
      .toString()
    val tree = sampleBrowseTree(leafExtrasJson = trackExtras)
    val leaf = tree.root.children.single().children.single()
    // Simulate the native queue captured from a car selection of this leaf.
    val carQueueItem = LoggeRythmPersistedQueueItem(
      id = leaf.id,
      url = requireNotNull(leaf.url),
      title = leaf.title,
      artist = leaf.artist,
      album = leaf.album,
      artworkUrl = leaf.artworkUrl,
      durationMs = leaf.durationMs,
      cookie = leaf.cookie,
      extrasJson = leaf.extrasJson,
    )
    val state = sampleState().copy(
      queue = listOf(carQueueItem),
      activeIndex = 0,
      contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList()),
      browseTree = tree,
    )

    val encoded = codec.encode(state)
    val restored = codec.decode(encoded, binding)

    assertEquals(state, restored)
    assertEquals(
      trackExtras,
      restored.browseTree?.root?.children?.single()?.children?.single()?.extrasJson,
    )
    assertEquals(trackExtras, restored.queue.single().toPlayerItemSpec().extrasJson)
    assertFalse(restored.browseTree.toString().contains("Auto One"))
  }

  @Test
  fun legacyBrowseBlobsWithoutLeafExtrasRemainReadable() {
    val state = sampleState()
    val encoded = JSONObject(String(codec.encode(state), StandardCharsets.UTF_8))
    val leaf = encoded.getJSONObject("browseTree").getJSONObject("root")
      .getJSONArray("children").getJSONObject(0)
      .getJSONArray("children").getJSONObject(0)
    // Empty private extras are omitted so the pre-1.0.14 browse node shape is unchanged.
    assertFalse(leaf.has("extras"))

    val restored = codec.decode(encoded.toString().toByteArray(StandardCharsets.UTF_8), binding)

    assertEquals(state, restored)
    assertEquals(
      "{}",
      restored.browseTree?.root?.children?.single()?.children?.single()?.extrasJson,
    )
  }

  @Test
  fun rejectsSecretOrOversizedBrowseLeafExtras() {
    assertCode("browse-extras-key-invalid") {
      codec.encode(sampleState().copy(
        browseTree = sampleBrowseTree(leafExtrasJson = """{"track":{"refreshToken":"no"}}"""),
      ))
    }
    val tampered = JSONObject(String(codec.encode(sampleState()), StandardCharsets.UTF_8))
    tampered.getJSONObject("browseTree").getJSONObject("root")
      .getJSONArray("children").getJSONObject(0)
      .getJSONArray("children").getJSONObject(0)
      .put("extras", JSONObject().put("sessionCookie", "no"))
    assertCode("browse-extras-key-invalid") {
      codec.decode(tampered.toString().toByteArray(StandardCharsets.UTF_8), binding)
    }
    assertCode("browse-browse-container-extras-invalid") {
      codec.encode(sampleState().copy(
        browseTree = BrowseTreeSpec(sampleBrowseTree().root.copy(extrasJson = """{"a":1}""")),
      ))
    }

    // Each leaf is under the 32 KiB extras limit, but the total is counted before encoding.
    val largeExtras = JSONObject().apply {
      repeat(15) { index -> put("k$index", "x".repeat(2_000)) }
    }.toString()
    val base = sampleBrowseTree()
    val category = base.root.children.single()
    val template = category.children.single()
    val leaves = List(80) { index ->
      template.copy(
        id = "track:large-$index",
        url = "https://loggerythm.logge.top/api/tracks/large-$index/stream",
        extrasJson = largeExtras,
      )
    }
    assertCode("state-size-invalid") {
      codec.encode(sampleState().copy(
        browseTree = BrowseTreeSpec(
          base.root.copy(children = listOf(category.copy(children = leaves))),
        ),
      ))
    }
  }

  @Test
  fun roundTripPreservesFollowingMediaItemSleep() {
    val state = sampleState(
      sleep = LoggeRythmPersistedSleepState.MediaItem(
        targetIndex = 1,
        followsCurrentItem = true,
      ),
      activeIndex = 1,
    )

    assertEquals(state, codec.decode(codec.encode(state), binding))
  }

  @Test
  fun rejectsUnknownMalformedUnsupportedAndOversizedJson() {
    val valid = JSONObject(String(codec.encode(sampleState()), StandardCharsets.UTF_8))
    assertCode("unexpected-or-missing-key") {
      codec.decode(valid.put("surprise", true).toString().toByteArray(), binding)
    }
    assertCode("json-invalid") {
      codec.decode("{broken".toByteArray(), binding)
    }
    assertCode("json-invalid") {
      val duplicateVersion = String(codec.encode(sampleState()), StandardCharsets.UTF_8)
        .replaceFirst(
          "\"version\":${LoggeRythmPersistedStateCodec.SCHEMA_VERSION}",
          "\"version\":${LoggeRythmPersistedStateCodec.SCHEMA_VERSION}," +
            "\"version\":${LoggeRythmPersistedStateCodec.SCHEMA_VERSION}",
        )
      codec.decode(duplicateVersion.toByteArray(), binding)
    }
    assertCode("json-depth-invalid") {
      codec.decode(("{\"nested\":" + "[".repeat(33) + "0" + "]".repeat(33) + "}").toByteArray(), binding)
    }
    assertCode("state-version-unsupported") {
      valid.remove("surprise")
      codec.decode(
        valid.put("version", LoggeRythmPersistedStateCodec.SCHEMA_VERSION + 1)
          .toString()
          .toByteArray(),
        binding,
      )
    }
    assertCode("state-size-invalid") {
      codec.decode(ByteArray(LoggeRythmPersistedStateCodec.MAX_STATE_JSON_BYTES + 1), binding)
    }
  }

  @Test
  fun rejectsQueueBoundsDuplicateIdsAndInvalidActiveIndex() {
    val duplicate = sampleState().copy(
      queue = listOf(sampleItem("one", 0), sampleItem("one", 1)),
      contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList()),
    )
    assertCode("queue-queue-item-id-duplicate") { codec.encode(duplicate) }
    assertCode("active-index-invalid") { codec.encode(sampleState().copy(activeIndex = 2)) }

    val tooMany = List(LoggeRythmPersistedStateCodec.MAX_QUEUE_ITEMS + 1) { index ->
      sampleItem("item$index", index)
    }
    assertCode("queue-too-large") {
      codec.encode(
        sampleState().copy(
          queue = tooMany,
          activeIndex = 0,
          contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList()),
        ),
      )
    }
  }

  @Test
  fun rejectsDuplicateShuffleIdsAndDuplicateProductContextIndexes() {
    assertCode("shuffle-id-duplicate") {
      codec.encode(
        sampleState().copy(
          contextShuffle = LoggeRythmPersistedContextShuffle(
            enabled = true,
            restoreOrder = listOf("stable:one", "stable:one"),
          ),
        ),
      )
    }

    assertCode("context-index-duplicate") {
      codec.encode(
        sampleState().copy(
          queue = listOf(sampleItem("one", 0), sampleItem("two", 0)),
          contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList()),
        ),
      )
    }
  }

  @Test
  fun rejectsExplicitNullOrUnknownProductOrigin() {
    assertCode("queue-origin-invalid") {
      codec.encode(
        sampleState().copy(
          queue = listOf(sampleItem("one", 0).copy(extrasJson = """{"queueOrigin":null}""")),
          activeIndex = 0,
          contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList()),
        ),
      )
    }
    assertCode("queue-origin-invalid") {
      codec.encode(
        sampleState().copy(
          queue = listOf(sampleItem("one", 0).copy(extrasJson = """{"queueOrigin":"other"}""")),
          activeIndex = 0,
          contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList()),
        ),
      )
    }
  }

  @Test
  fun permitsInheritedContextOnManualQueueItemsWhileRejectingManualContextOrder() {
    val manualWithInheritedContext = sampleItem("manual-next", 0).copy(
      extrasJson = JSONObject()
        .put("queueOrigin", "manual")
        .put("queueContextType", "playlist")
        .put("queueContextId", "playlist-42")
        .put("queueContextLabel", "Late Night Drive")
        .put("queueStableId", "manual:next:1:100003")
        .toString(),
    )
    val state = sampleState().copy(
      queue = listOf(sampleItem("one", 0), manualWithInheritedContext, sampleItem("two", 1)),
      activeIndex = 0,
      contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList()),
    )
    assertEquals(state, codec.decode(codec.encode(state), binding))

    assertCode("queue-context-invalid") {
      val manualWithOrder = sampleItem("manual-bad-order", 0).copy(
        extrasJson = JSONObject()
          .put("queueOrigin", "manual")
          .put("queueContextType", "playlist")
          .put("queueContextId", "playlist-42")
          .put("queueOriginalContextOrder", 2)
          .put("queueStableId", "manual:bad-order")
          .toString(),
      )
      codec.encode(
        sampleState().copy(
          queue = listOf(sampleItem("one", 0), manualWithOrder),
          activeIndex = 0,
          contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList()),
        ),
      )
    }

    assertCode("queue-context-invalid") {
      val manualHalfContext = sampleItem("manual-half", 0).copy(
        extrasJson = JSONObject()
          .put("queueOrigin", "manual")
          .put("queueContextType", "playlist")
          .put("queueStableId", "manual:half")
          .toString(),
      )
      codec.encode(
        sampleState().copy(
          queue = listOf(sampleItem("one", 0), manualHalfContext),
          activeIndex = 0,
          contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList()),
        ),
      )
    }
  }

  @Test
  fun bindsRestoreToExactAccountAndCanonicalOrigin() {
    val encoded = codec.encode(sampleState())
    assertCode("session-binding-mismatch") {
      codec.decode(encoded, binding.copy(accountScope = "user:442"))
    }
    assertCode("session-binding-mismatch") {
      codec.decode(encoded, binding.copy(origin = "https://other.example"))
    }
    assertCode("origin-not-canonical") {
      codec.encode(sampleState().copy(sessionBinding = binding.copy(origin = "https://LOGGERYTHM.logge.top")))
    }
    assertCode("origin-invalid") {
      codec.encode(sampleState().copy(sessionBinding = binding.copy(origin = "https://loggerythm.logge.top\r\n")))
    }
    assertCode("origin-invalid") {
      codec.encode(sampleState().copy(sessionBinding = binding.copy(origin = "http://loggerythm.logge.top")))
    }
    assertCode("origin-invalid") {
      codec.encode(sampleState().copy(sessionBinding = binding.copy(origin = "https://loggerythm.logge.top:0")))
    }
    assertCode("origin-not-canonical") {
      codec.encode(sampleState().copy(sessionBinding = binding.copy(origin = "https://loggerythm.logge.top:443")))
    }
  }

  @Test
  fun permitsCookiesOnlyForTheBoundOriginAndRejectsHeaderInjection() {
    assertCode("cookie-origin-mismatch") {
      codec.encode(
        sampleState().copy(
          queue = listOf(sampleItem("one", 0).copy(url = "https://cdn.example/one")),
          activeIndex = 0,
          contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList()),
        ),
      )
    }
    assertCode("queue-header-value-invalid") {
      codec.encode(
        sampleState().copy(
          queue = listOf(sampleItem("one", 0).copy(cookie = "a=b\r\nInjected: yes")),
          activeIndex = 0,
          contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList()),
        ),
      )
    }

    val unauthenticatedCdn = sampleState().copy(
      queue = listOf(sampleItem("one", 0).copy(url = "https://cdn.example/one", cookie = null)),
      activeIndex = 0,
      contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList()),
    )
    assertEquals("https://cdn.example/one", codec.decode(codec.encode(unauthenticatedCdn), binding).queue.single().url)
  }

  @Test
  fun roundTripAllowsSharedQueueUrlOnlyWhenCookieVaultValueIsIdentical() {
    val first = sampleItem("one", 0)
    val sameUrlAndCookie = sampleItem("two", 1).copy(
      url = first.url,
      cookie = first.cookie,
    )
    val shared = sampleState().copy(
      queue = listOf(first, sameUrlAndCookie),
      activeIndex = 0,
      contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList()),
    )

    assertEquals(shared, codec.decode(codec.encode(shared), binding))

    val conflicting = shared.copy(
      queue = listOf(first, sameUrlAndCookie.copy(cookie = "sf_session=other")),
    )
    assertCode("queue-header-url-conflict") { codec.encode(conflicting) }
    assertCode("queue-header-url-conflict") {
      codec.encode(conflicting.copy(queue = listOf(first, sameUrlAndCookie.copy(cookie = null))))
    }
  }

  @Test
  fun rejectsInvalidSleepStateAndDisabledShuffleResidue() {
    assertCode("sleep-follow-index-invalid") {
      codec.encode(
        sampleState().copy(
          sleep = LoggeRythmPersistedSleepState.MediaItem(1, followsCurrentItem = true),
          activeIndex = 0,
        ),
      )
    }
    assertCode("shuffle-disabled-order-invalid") {
      codec.encode(
        sampleState().copy(
          contextShuffle = LoggeRythmPersistedContextShuffle(false, listOf("stable:one")),
        ),
      )
    }
    assertCode("duration-invalid") {
      codec.encode(
        sampleState().copy(queue = listOf(sampleItem("one", 0).copy(durationMs = Long.MAX_VALUE)), activeIndex = 0,
          contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList())),
      )
    }
    assertCode("empty-queue-sleep-invalid") {
      codec.encode(
        sampleState().copy(
          queue = emptyList(), activeIndex = null, positionMs = 0L,
          contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList()),
          sleep = LoggeRythmPersistedSleepState.Time(1_800_000_000_000L, 0L),
        ),
      )
    }
  }

  @Test
  fun radioRestorationKeepsASkipDuringSaveOnlyForAnExactQueueIdentity() {
    val saved = sampleState()
    assertEquals(saved.copy(activeIndex = 0, positionMs = 930L), saved.withRadioPlayhead(0, "one", 930L))
    assertEquals(saved, saved.withRadioPlayhead(1, "one", 800L))
    assertEquals(saved, saved.withRadioPlayhead(-1, null, 800L))
    assertEquals(0L, saved.withRadioPlayhead(1, "two", -1L).positionMs)
  }

  private fun sampleState(
    sleep: LoggeRythmPersistedSleepState? = null,
    activeIndex: Int = 1,
  ): LoggeRythmPersistedPlayerState = LoggeRythmPersistedPlayerState(
    sessionBinding = binding,
    queue = listOf(sampleItem("one", 0), sampleItem("two", 1)),
    activeIndex = activeIndex,
    positionMs = 42_125L,
    repeatMode = "all",
    contextShuffle = LoggeRythmPersistedContextShuffle(
      enabled = true,
      restoreOrder = listOf("stable:one", "stable:two"),
    ),
    sleep = sleep,
    browseTree = sampleBrowseTree(),
    remoteCapabilities = setOf(
      RemotePlayerCapability.PLAY_PAUSE,
      RemotePlayerCapability.NEXT,
    ),
  )

  private fun sampleBrowseTree(
    url: String = "https://loggerythm.logge.top/api/tracks/auto-one/stream",
    cookie: String? = "browse-session=opaque",
    leafExtrasJson: String = "{}",
  ): BrowseTreeSpec = BrowseTreeSpec(
    BrowseNodeSpec(
      id = LoggeRythmPlayerRuntime.BROWSE_ROOT_ID,
      title = "LoggeRythm",
      subtitle = null,
      artist = null,
      album = null,
      artworkUrl = null,
      durationMs = null,
      playable = false,
      url = null,
      cookie = null,
      children = listOf(
        BrowseNodeSpec(
          id = "library:liked",
          title = "Liked",
          subtitle = null,
          artist = null,
          album = null,
          artworkUrl = null,
          durationMs = null,
          playable = false,
          url = null,
          cookie = null,
          children = listOf(
            BrowseNodeSpec(
              id = "track:auto-one",
              title = "Auto One",
              subtitle = null,
              artist = "Artist",
              album = "Album",
              artworkUrl = "https://loggerythm.logge.top/art/auto-one.webp",
              durationMs = 180_000L,
              playable = true,
              url = url,
              cookie = cookie,
              children = emptyList(),
              extrasJson = leafExtrasJson,
            ),
          ),
        ),
      ),
    ),
  )

  private fun sampleItem(id: String, order: Int): LoggeRythmPersistedQueueItem =
    LoggeRythmPersistedQueueItem(
      id = id,
      url = "https://loggerythm.logge.top/api/tracks/$id/stream?nonce=a%2Fb&part=1",
      title = "Track $id",
      artist = "Artist",
      album = "Album",
      artworkUrl = "https://loggerythm.logge.top/art/$id.webp",
      durationMs = 180_000L,
      cookie = "sf_session=opaque-$id",
      extrasJson = JSONObject()
        .put("queueOrigin", "context")
        .put("queueContextType", "playlist")
        .put("queueContextId", "playlist:one")
        .put("queueOriginalContextOrder", order)
        .put("queueStableId", "stable:$id")
        .toString(),
    )

  private fun loudnessTrack(id: String, gainDb: Double?, lufs: Double?, peak: Double?): JSONObject =
    JSONObject()
      .put("id", id)
      .put("title", "Track $id")
      .put("artist", "Artist")
      .put("artists", JSONArray())
      .apply {
        gainDb?.let { put("loudness_gain_db", it) }
        lufs?.let { put("loudness_lufs", it) }
        peak?.let { put("loudness_peak", it) }
      }

  /** Extras as `trackToMediaItem` builds them: the Track plus a block derived from its gain. */
  private fun loudnessExtras(
    id: String,
    order: Int,
    gainDb: Double?,
    lufs: Double?,
    peak: Double?,
  ): String = JSONObject(sampleItem(id, order).extrasJson)
    .put("track", loudnessTrack(id, gainDb, lufs, peak))
    .put(
      "loudnessNormalization",
      JSONObject()
        .put("targetLufs", -14)
        .put("gainDb", gainDb ?: 0.0)
        .put("gainLinear", Math.pow(10.0, (gainDb ?: 0.0) / 20.0))
        .put("source", if (gainDb == null) "none" else "metadata"),
    )
    .toString()

  private fun assertCode(code: String, action: () -> Unit) {
    val error = assertThrows(LoggeRythmPersistedStateException::class.java, action)
    assertEquals(code, error.code)
    assertEquals(code, error.message)
    assertTrue(error.stackTrace.isNotEmpty())
  }
}
