package top.logge.loggerythm.player

import java.io.File
import java.nio.file.Files
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmPlayerProtocolTest {
  private val privateRoot = Files.createTempDirectory("loggerythm-player-test").toFile()
  private val protocol = LoggeRythmPlayerProtocol(listOf(privateRoot))

  @Test
  fun setupRequiresExactAccountAndCanonicalOriginBinding() {
    val setup = protocol.parseSetup(
      """{"accountScope":"user:42","origin":"https://loggerythm.logge.top"}""",
    )
    assertEquals("user:42", setup.sessionBinding.accountScope)
    assertEquals("https://loggerythm.logge.top", setup.sessionBinding.origin)

    assertCode("required-key-missing") {
      protocol.parseSetup("""{"accountScope":"user:42"}""")
    }
    assertCode("unexpected-key") {
      protocol.parseSetup(
        """{"accountScope":"user:42","origin":"https://loggerythm.logge.top","extra":true}""",
      )
    }
    assertCode("account-scope-invalid") {
      protocol.parseSetup("""{"accountScope":"user:0","origin":"https://loggerythm.logge.top"}""")
    }
    assertCode("origin-not-canonical") {
      protocol.parseSetup(
        """{"accountScope":"user:42","origin":"https://loggerythm.logge.top:443"}""",
      )
    }
  }

  @Test
  fun parsesBoundedQueueAndPreservesSafeExtras() {
    val command = protocol.parseCommand(
      "setQueue",
      """{
        "items":[{
          "id":"entry:1",
          "url":"https://loggerythm.logge.top/api/tracks/1/stream?nonce=one",
          "title":"Track",
          "headers":{"Cookie":"sf_session=opaque"},
          "extras":{"stableId":"entry:1","queueOrigin":"playlist","order":0}
        }],
        "startIndex":0,
        "startPositionMs":42
      }""".trimIndent(),
    ) as PlayerCommand.SetQueue

    assertEquals(1, command.items.size)
    assertEquals(42L, command.startPositionMs)
    assertTrue(command.items.single().extrasJson.contains("queueOrigin"))
  }

  @Test
  fun rejectsUnknownKeysAndSensitiveExtras() {
    assertCode("unexpected-key") {
      protocol.parseCommand("play", """{"surprise":true}""")
    }
    assertCode("extras-key-invalid") {
      protocol.parseCommand(
        "setQueue",
        """{"items":[{"id":"one","url":"https://example.test/one","extras":{"accessToken":"no"}}]}""",
      )
    }
  }

  @Test
  fun permitsOnlyHttpsOrExistingAppPrivateFiles() {
    assertCode("media-url-scheme-invalid") {
      protocol.parseCommand(
        "setQueue",
        """{"items":[{"id":"one","url":"http://example.test/one"}]}""",
      )
    }
    val privateFile = File(privateRoot, "one.mp3").apply { writeBytes(byteArrayOf(1, 2, 3)) }
    val local = protocol.parseCommand(
      "setQueue",
      """{"items":[{"id":"one","url":"${privateFile.toURI()}"}]}""",
    ) as PlayerCommand.SetQueue
    assertEquals(privateFile.canonicalFile.toURI().toASCIIString(), local.items.single().url)

    val outside = Files.createTempFile("loggerythm-outside", ".mp3").toFile()
    assertCode("media-file-outside-private-storage") {
      protocol.parseCommand(
        "setQueue",
        """{"items":[{"id":"one","url":"${outside.toURI()}"}]}""",
      )
    }
  }

  @Test
  fun cookieHeadersAreHttpsOnlyAndRejectInjection() {
    assertCode("header-value-invalid") {
      protocol.parseCommand(
        "setQueue",
        """{"items":[{"id":"one","url":"https://example.test/one","headers":{"Cookie":"a\nb"}}]}""",
      )
    }
    val privateFile = File(privateRoot, "two.mp3").apply { writeBytes(byteArrayOf(1)) }
    assertCode("header-url-invalid") {
      protocol.parseCommand(
        "setQueue",
        """{"items":[{"id":"one","url":"${privateFile.toURI()}","headers":{"Cookie":"a=b"}}]}""",
      )
    }
  }

  @Test
  fun rejectsDuplicateQueueAndBrowseIds() {
    assertCode("queue-item-id-duplicate") {
      protocol.parseCommand(
        "setQueue",
        """{"items":[{"id":"one","url":"https://example.test/1"},{"id":"one","url":"https://example.test/2"}]}""",
      )
    }
    assertCode("browse-id-duplicate") {
      protocol.parseBrowseTree(
        """{"root":{"id":"root","title":"Root","children":[{"id":"root","title":"Again"}]}}""",
      )
    }
  }

  @Test
  fun acceptsExactlyTheBrowseInvalidationPrefixesJsSends() {
    fun tree(invalidate: String) = """{"root":{"id":"root","title":"Root"},"invalidate":"$invalidate"}"""
    listOf("catalog:", "catalog:playlist:", "catalog:radar", "catalog:mix:").forEach { prefix ->
      assertEquals(prefix, protocol.parseBrowseTree(tree(prefix)).invalidate)
    }
    listOf("", "catalog:mix:weekly", "catalog:mood:", "library:").forEach { prefix ->
      assertCode("browse-invalidation-invalid") { protocol.parseBrowseTree(tree(prefix)) }
    }
  }

  @Test
  fun parsesBrowseMetadataButRejectsSameAppQueueExtras() {
    val tree = protocol.parseBrowseTree(
      """{
        "root":{
          "id":"root",
          "title":"Library",
          "children":[{
            "id":"track:1",
            "title":"Track",
            "subtitle":"Subtitle",
            "artist":"Artist",
            "album":"Album",
            "artworkUrl":"https://example.test/art.jpg",
            "durationMs":1234,
            "playable":true,
            "url":"https://example.test/track.mp3"
          }]
        }
      }""".trimIndent(),
    )
    val track = tree.root.children.single()
    assertEquals("Artist", track.artist)
    assertEquals("Album", track.album)
    assertEquals(1234L, track.durationMs)
    // Old producers omit extras; the leaf keeps the empty private sidecar.
    assertEquals("{}", track.extrasJson)

    assertCode("browse-container-extras-invalid") {
      protocol.parseBrowseTree(
        """{"root":{"id":"root","title":"Library","extras":{"stableId":"root"}}}""",
      )
    }
  }

  @Test
  fun browseLeafPrivateExtrasReuseStrictQueueExtrasPolicy() {
    fun leaf(extras: String) =
      """{"root":{"id":"root","title":"Library","children":[{"id":"track:1","title":"Track",""" +
        """"playable":true,"url":"https://example.test/track.mp3","extras":$extras}]}}"""

    val parsed = protocol.parseBrowseTree(
      leaf("""{"track":{"id":"1","title":"Track","artist":"Artist","artists":[]},"radio":false}"""),
    ).root.children.single()
    val extras = JSONObject(parsed.extrasJson)
    assertEquals("1", extras.getJSONObject("track").getString("id"))
    assertEquals(false, extras.getBoolean("radio"))
    assertEquals(
      "{}",
      protocol.parseBrowseTree(leaf("null")).root.children.single().extrasJson,
    )

    assertCode("extras-key-invalid") { protocol.parseBrowseTree(leaf("""{"accessToken":"no"}""")) }
    assertCode("extras-key-invalid") {
      protocol.parseBrowseTree(leaf("""{"track":{"id":"1","sessionCookie":"no"}}"""))
    }
    assertCode("extras-key-invalid") { protocol.parseBrowseTree(leaf("""{"Authorization":"no"}""")) }
    assertCode("extras-string-invalid") {
      protocol.parseBrowseTree(leaf("""{"track":"${"x".repeat(2_049)}"}"""))
    }
    assertCode("extras-size-invalid") {
      val values = (0 until 20).joinToString(",") { """"k$it":"${"x".repeat(2_000)}"""" }
      protocol.parseBrowseTree(leaf("{$values}"))
    }
    assertCode("object-value-invalid") { protocol.parseBrowseTree(leaf("[]")) }
    assertTrue(parsed.toString().contains("extrasJson=<redacted>"))
    assertFalse(parsed.toString().contains("Artist"))
  }

  @Test
  fun parsesBoundedProductShuffleAndSleepCommands() {
    val shuffle = protocol.parseCommand(
      "setQueuePersistenceState",
      """{"contextShuffleEnabled":true,"contextShuffleRestoreOrder":["stable:one"]}""",
    ) as PlayerCommand.SetQueuePersistenceState
    assertTrue(shuffle.contextShuffleEnabled)
    assertEquals(listOf("stable:one"), shuffle.contextShuffleRestoreOrder)

    val time = protocol.parseCommand(
      "sleepAfterTime",
      """{"seconds":60.25,"fadeOutSeconds":5}""",
    ) as PlayerCommand.SleepAfterTime
    assertEquals(60_250L, time.durationMs)
    assertEquals(5_000L, time.fadeOutMs)

    val item = protocol.parseCommand(
      "sleepAfterMediaItemAtIndex",
      """{"index":2}""",
    ) as PlayerCommand.SleepAfterMediaItemAtIndex
    assertEquals(2, item.index)
    assertEquals(PlayerCommand.CancelSleepTimer, protocol.parseCommand("cancelSleepTimer", "{}"))

    assertCode("shuffle-id-duplicate") {
      protocol.parseCommand(
        "setQueuePersistenceState",
        """{"contextShuffleEnabled":true,"contextShuffleRestoreOrder":["same","same"]}""",
      )
    }
    assertCode("sleep-fade-invalid") {
      protocol.parseCommand(
        "sleepAfterTime",
        """{"seconds":5,"fadeOutSeconds":6}""",
      )
    }
  }

  @Test
  fun parsesOnlyNativeRemoteCommandsAndGlobalShuffleDisable() {
    val commands = protocol.parseCommand(
      "setCommands",
      """{"capabilities":["playPause","next","seek"],"handling":"native"}""",
    ) as PlayerCommand.SetCommands
    assertEquals(
      setOf(
        RemotePlayerCapability.PLAY_PAUSE,
        RemotePlayerCapability.NEXT,
        RemotePlayerCapability.SEEK,
      ),
      commands.capabilities,
    )
    assertEquals(
      PlayerCommand.DisableGlobalShuffle,
      protocol.parseCommand("setShuffleEnabled", """{"enabled":false}"""),
    )

    assertCode("remote-capability-duplicate") {
      protocol.parseCommand(
        "setCommands",
        """{"capabilities":["next","next"],"handling":"native"}""",
      )
    }
    assertCode("remote-capability-invalid") {
      protocol.parseCommand(
        "setCommands",
        """{"capabilities":["shuffle"],"handling":"native"}""",
      )
    }
    assertCode("remote-command-handling-unsupported") {
      protocol.parseCommand(
        "setCommands",
        """{"capabilities":["playPause"],"handling":"hybrid"}""",
      )
    }
    assertCode("unexpected-key") {
      protocol.parseCommand(
        "setCommands",
        """{"capabilities":[],"handling":"native","forwardInterval":15}""",
      )
    }
    assertCode("global-shuffle-enable-forbidden") {
      protocol.parseCommand("setShuffleEnabled", """{"enabled":true}""")
    }
  }

  @Test
  fun parsesOnlyStrictBoundedRadioCompletionQueueItems() {
    val completion = protocol.parseRadioPlaybackCompletion(
      """{
        "schemaVersion":1,
        "expectedQueueGeneration":33,
        "expectedActiveMediaId":"radio:9:84",
        "items":[{
          "id":"radio:completion:101",
          "url":"https://loggerythm.logge.top/api/tracks/101/stream",
          "headers":{"Cookie":"sf_session=opaque"},
          "extras":{"track":{"id":"101"},"radio":true}
        }]
      }""".trimIndent(),
    )

    assertEquals(33L, completion.expectedQueueGeneration)
    assertEquals("radio:9:84", completion.expectedActiveMediaId)
    assertEquals("radio:completion:101", completion.items.single().id)
    assertTrue(completion.toString().contains("items=<redacted:1>"))
    assertTrue(!completion.toString().contains("sf_session"))

    assertCode("unexpected-key") {
      protocol.parseRadioPlaybackCompletion(
        """{"schemaVersion":1,"expectedQueueGeneration":33,"expectedActiveMediaId":"x","items":[],"error":"secret"}""",
      )
    }
    assertCode("radio-completion-version-unsupported") {
      protocol.parseRadioPlaybackCompletion(
        """{"schemaVersion":2,"expectedQueueGeneration":33,"expectedActiveMediaId":"x","items":[]}""",
      )
    }
    assertCode("radio-completion-items-too-large") {
      val item = """{"id":"x","url":"https://example.test/x"}"""
      protocol.parseRadioPlaybackCompletion(
        """{"schemaVersion":1,"expectedQueueGeneration":33,"expectedActiveMediaId":"x","items":[${List(6) { item }.joinToString()}]}""",
      )
    }
  }

  @Test
  fun parsesStrictLikedTrackIdSnapshotsAndRejectsInvalidPayloads() {
    assertEquals(null, protocol.parseLikedTrackIds(null))
    assertEquals(null, protocol.parseLikedTrackIds("""{"schemaVersion":1,"trackIds":null}"""))
    assertEquals(emptySet<String>(), protocol.parseLikedTrackIds("""{"schemaVersion":1,"trackIds":[]}"""))
    assertEquals(
      setOf("1001", "2002"),
      protocol.parseLikedTrackIds("""{"schemaVersion":1,"trackIds":["1001","2002"]}"""),
    )

    assertCode("liked-track-ids-version-unsupported") {
      protocol.parseLikedTrackIds("""{"schemaVersion":2,"trackIds":[]}""")
    }
    assertCode("liked-track-id-invalid") {
      protocol.parseLikedTrackIds("""{"schemaVersion":1,"trackIds":["not-numeric"]}""")
    }
    assertCode("liked-track-id-duplicate") {
      protocol.parseLikedTrackIds("""{"schemaVersion":1,"trackIds":["1001","1001"]}""")
    }
    assertCode("unexpected-key") {
      protocol.parseLikedTrackIds("""{"schemaVersion":1,"trackIds":[],"extra":1}""")
    }
  }

  @Test
  fun parsesGranularQueueEditCommandsAndRejectsMalformedPayloads() {
    val add = protocol.parseCommand(
      "addQueueItems",
      """{"index":2,"items":[{"id":"next:1","url":"https://loggerythm.logge.top/api/tracks/1/stream","headers":{"Cookie":"sf_session=ok"}}]}""",
    ) as PlayerCommand.AddQueueItems
    assertEquals(2, add.index)
    assertEquals(listOf("next:1"), add.items.map(PlayerItemSpec::id))
    assertTrue(add.mutatesQueueStructure())

    val move = protocol.parseCommand(
      "moveQueueItem",
      """{"fromIndex":3,"toIndex":1}""",
    ) as PlayerCommand.MoveQueueItem
    assertEquals(3, move.fromIndex)
    assertEquals(1, move.toIndex)
    assertTrue(move.mutatesQueueStructure())

    val reorder = protocol.parseCommand(
      "reorderUpcomingItems",
      """{"activeId":"q:1","expectedUpcomingIds":["q:2","q:3"],"upcomingIds":["q:3","q:2"]}""",
    ) as PlayerCommand.ReorderUpcomingItems
    assertEquals("q:1", reorder.activeId)
    assertEquals(listOf("q:2", "q:3"), reorder.expectedUpcomingIds)
    assertEquals(listOf("q:3", "q:2"), reorder.upcomingIds)
    assertTrue(reorder.mutatesQueueStructure())
    for ((code, payload) in listOf(
      "queue-reorder-membership-invalid" to
        """{"activeId":"q:1","expectedUpcomingIds":["q:2","q:3"],"upcomingIds":["q:3"]}""",
      "queue-reorder-membership-invalid" to
        """{"activeId":"q:1","expectedUpcomingIds":["q:2","q:3"],"upcomingIds":["q:3","q:4"]}""",
      "queue-item-id-duplicate" to
        """{"activeId":"q:1","expectedUpcomingIds":["q:2","q:3"],"upcomingIds":["q:3","q:3"]}""",
      "queue-item-id-duplicate" to
        """{"activeId":"q:2","expectedUpcomingIds":["q:2"],"upcomingIds":["q:2"]}""",
      "media-id-invalid" to
        """{"activeId":"q:1","expectedUpcomingIds":[2],"upcomingIds":[2]}""",
      "unexpected-key" to
        """{"activeId":"q:1","expectedUpcomingIds":[],"upcomingIds":[],"extra":1}""",
    )) {
      assertCode(code) { protocol.parseCommand("reorderUpcomingItems", payload) }
    }

    val remove = protocol.parseCommand(
      "removeQueueItems",
      """{"fromIndex":1,"toIndex":3}""",
    ) as PlayerCommand.RemoveQueueItems
    assertEquals(1, remove.fromIndex)
    assertEquals(3, remove.toIndex)
    assertTrue(remove.mutatesQueueStructure())

    val replace = protocol.parseCommand(
      "replaceQueueItem",
      """{"index":0,"item":{"id":"queue:0","url":"https://loggerythm.logge.top/api/tracks/2/stream?lr_recovery=1"}}""",
    ) as PlayerCommand.ReplaceQueueItem
    assertEquals(0, replace.index)
    assertEquals("queue:0", replace.item.id)
    assertTrue(replace.mutatesQueueStructure())

    val skip = protocol.parseCommand("skipToIndex", """{"index":4}""") as PlayerCommand.SkipToIndex
    assertEquals(4, skip.index)
    assertFalse(skip.mutatesQueueStructure())

    val replaceQueue = protocol.parseCommand(
      "replaceQueue",
      """{"items":[{"id":"p:1","url":"https://loggerythm.logge.top/api/tracks/1/stream"}],"startIndex":0,"startPositionMs":4200,"resume":true}""",
    ) as PlayerCommand.ReplaceQueue
    assertEquals(0, replaceQueue.startIndex)
    assertEquals(4200L, replaceQueue.startPositionMs)
    assertTrue(replaceQueue.resume)
    assertTrue(replaceQueue.mutatesQueueStructure())

    assertCode("queue-items-empty") {
      protocol.parseCommand("addQueueItems", """{"index":0,"items":[]}""")
    }
    assertCode("queue-item-id-duplicate") {
      protocol.parseCommand(
        "addQueueItems",
        """{"index":0,"items":[{"id":"dup","url":"https://example.test/1"},{"id":"dup","url":"https://example.test/2"}]}""",
      )
    }
    assertCode("remove-range-invalid") {
      protocol.parseCommand("removeQueueItems", """{"fromIndex":2,"toIndex":2}""")
    }
    assertCode("remove-range-invalid") {
      protocol.parseCommand("removeQueueItems", """{"fromIndex":3,"toIndex":1}""")
    }
    assertCode("empty-queue-replace-invalid") {
      protocol.parseCommand(
        "replaceQueue",
        """{"items":[],"startIndex":0,"startPositionMs":0,"resume":false}""",
      )
    }
    assertCode("boolean-value-invalid") {
      protocol.parseCommand(
        "replaceQueue",
        """{"items":[{"id":"p:1","url":"https://example.test/1"}],"startIndex":0,"startPositionMs":0,"resume":"yes"}""",
      )
    }
    assertCode("replace-resume-invalid") {
      protocol.parseCommand(
        "replaceQueue",
        """{"items":[{"id":"p:1","url":"https://example.test/1"}],"startIndex":0,"startPositionMs":0,"resume":null}""",
      )
    }
    assertCode("unexpected-key") {
      protocol.parseCommand("moveQueueItem", """{"fromIndex":1,"toIndex":2,"extra":true}""")
    }
  }

  @Test
  fun parsesTheReplacementSessionCookieStrictlyAndKeepsItOutOfText() {
    fun json(scope: String = "user:7", origin: String = "https://music.example", headers: String) =
      """{"accountScope":"$scope","origin":"$origin","headers":$headers}"""

    val parsed = protocol.parseSessionCookie(json(headers = """{"Cookie":"sf_session=new"}"""))

    assertEquals(LoggeRythmPersistedSessionBinding("user:7", "https://music.example"), parsed.binding)
    assertEquals("sf_session=new", parsed.cookie)
    assertFalse(parsed.toString().contains("sf_session"))
    assertCode("session-cookie-missing") { protocol.parseSessionCookie(json(headers = "{}")) }
    assertCode("header-value-invalid") {
      protocol.parseSessionCookie(json(headers = """{"Cookie":"a\r\nb"}"""))
    }
    assertCode("account-scope-invalid") {
      protocol.parseSessionCookie(json(scope = "7", headers = """{"Cookie":"sf_session=new"}"""))
    }
    assertCode("origin-invalid") {
      protocol.parseSessionCookie(json(origin = "http://music.example", headers = """{"Cookie":"x"}"""))
    }
  }

  private fun assertCode(code: String, action: () -> Unit) {
    val error = assertThrows(PlayerProtocolException::class.java, action)
    assertEquals(code, error.code)
  }
}
