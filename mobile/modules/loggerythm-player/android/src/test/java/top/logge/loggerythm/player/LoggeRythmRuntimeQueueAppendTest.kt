package top.logge.loggerythm.player

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmRuntimeQueueAppendTest {
  private val binding = LoggeRythmPersistedSessionBinding(
    accountScope = "user:441",
    origin = "https://loggerythm.logge.top",
  )

  @After
  fun clearRuntime() {
    LoggeRythmPlayerRuntime.clearSessionAndAllData()
  }

  @Test
  fun appendVaultsCookiesAndAdvancesGenerationInOneRuntimeMutation() {
    LoggeRythmPlayerRuntime.bindSession(binding)
    LoggeRythmPlayerRuntime.installQueue(listOf(item("one", "session=old")))
    val before = LoggeRythmPlayerRuntime.currentQueueGeneration()

    val mediaItems = LoggeRythmPlayerRuntime.appendQueue(listOf(item("two", "session=new")))

    assertEquals(before + 1L, LoggeRythmPlayerRuntime.currentQueueGeneration())
    assertEquals(listOf("one", "two"), LoggeRythmPlayerRuntime.queueSources().map { it.id })
    assertEquals("two", mediaItems.single().mediaId)
    assertEquals(
      "session=new",
      LoggeRythmPlayerRuntime.cookieFor("https://loggerythm.logge.top/api/tracks/two/stream"),
    )
  }

  @Test
  fun duplicateAppendFailsBeforePublishingSidecarsOrCookie() {
    LoggeRythmPlayerRuntime.bindSession(binding)
    LoggeRythmPlayerRuntime.installQueue(listOf(item("one", "session=old")))
    val before = LoggeRythmPlayerRuntime.currentQueueGeneration()

    assertThrows(PlayerProtocolException::class.java) {
      LoggeRythmPlayerRuntime.appendQueue(listOf(item("one", "session=private-new")))
    }

    assertEquals(before, LoggeRythmPlayerRuntime.currentQueueGeneration())
    assertEquals(listOf("one"), LoggeRythmPlayerRuntime.queueSources().map { it.id })
    assertNull(
      LoggeRythmPlayerRuntime.cookieFor(
        "https://loggerythm.logge.top/api/tracks/not-published/stream",
      ),
    )
  }

  @Test
  fun rotatedSessionCookieReachesQueueStagedBrowseAndVaultWithoutTouchingTheTimeline() {
    LoggeRythmPlayerRuntime.bindSession(binding)
    LoggeRythmPlayerRuntime.installQueue(listOf(item("one", OLD), item("two", OLD), local("file")))
    LoggeRythmPlayerRuntime.stageAddedQueueItems(setOf("one", "two", "file"), listOf(item("staged", OLD)))
    LoggeRythmPlayerRuntime.installBrowseTree(browseTree(OLD))
    val generation = LoggeRythmPlayerRuntime.currentQueueGeneration()
    val tree = LoggeRythmPlayerRuntime.browseTree()

    assertTrue(LoggeRythmPlayerRuntime.rotateSessionCookie(binding, NEW))

    assertEquals(listOf(NEW, NEW, null), LoggeRythmPlayerRuntime.queueSources().map { it.cookie })
    listOf("one", "two", "staged", "leaf").forEach { assertEquals(NEW, LoggeRythmPlayerRuntime.cookieFor(url(it))) }
    val spec = checkNotNull(LoggeRythmPlayerRuntime.currentBrowseTreeSpec())
    assertEquals(NEW, spec.catalog?.cookie)
    assertEquals(NEW, spec.root.children.single().children.single().cookie)
    assertEquals(binding.origin to NEW, LoggeRythmPlayerRuntime.sessionCookieForCurrentOrigin())
    assertEquals(generation, LoggeRythmPlayerRuntime.currentQueueGeneration())
    assertEquals(tree.revision, LoggeRythmPlayerRuntime.browseTree().revision)
    assertSame(tree.nodes["leaf"]?.mediaItem, LoggeRythmPlayerRuntime.browseTree().nodes["leaf"]?.mediaItem)

    // The staged edit arrives after the rotation, and a queued song can be added a second time.
    val captured = LoggeRythmPlayerRuntime.captureQueueEntries(
      listOf("one" to url("one"), "two" to url("two"), "staged" to url("staged")),
    )
    assertEquals(listOf(NEW, NEW, NEW), captured.map { it.cookie })
    LoggeRythmPlayerRuntime.stageAddedQueueItems(
      setOf("one", "two", "staged"),
      listOf(item("again", NEW).copy(url = url("one"))),
    )

    assertFalse(LoggeRythmPlayerRuntime.rotateSessionCookie(binding, NEW))
  }

  @Test
  fun refusedRotationKeepsTheOldCookieEverywhere() {
    LoggeRythmPlayerRuntime.bindSession(binding)
    LoggeRythmPlayerRuntime.installQueue(listOf(item("one", OLD)))
    LoggeRythmPlayerRuntime.installBrowseTree(browseTree(OLD))

    listOf(
      Triple(binding.copy(accountScope = "user:9"), NEW, "session-cookie-binding-mismatch"),
      Triple(binding.copy(origin = "https://other.example"), NEW, "session-cookie-binding-mismatch"),
      Triple(binding, "sf_session=a\r\nX: y", "header-value-invalid"),
      Triple(binding, " ", "header-value-invalid"),
    ).forEach { (target, cookie, code) ->
      val error = assertThrows(PlayerProtocolException::class.java) {
        LoggeRythmPlayerRuntime.rotateSessionCookie(target, cookie)
      }
      assertEquals(code, error.code)
      assertFalse(error.toString().contains("sf_session"))
      assertEquals(OLD, LoggeRythmPlayerRuntime.queueSources().single().cookie)
      assertEquals(OLD, LoggeRythmPlayerRuntime.cookieFor(url("one")))
      assertEquals(OLD, LoggeRythmPlayerRuntime.currentBrowseTreeSpec()?.catalog?.cookie)
    }
    LoggeRythmPlayerRuntime.clearSessionAndAllData()
    assertEquals(
      "player-session-unbound",
      assertThrows(PlayerProtocolException::class.java) {
        LoggeRythmPlayerRuntime.rotateSessionCookie(binding, NEW)
      }.code,
    )
  }

  private fun url(id: String) = "https://loggerythm.logge.top/api/tracks/$id/stream"

  private fun local(id: String) = item(id, OLD).copy(url = "file:///private/$id.mp3", cookie = null)

  private fun browseTree(cookie: String): BrowseTreeSpec {
    fun node(id: String, url: String?, children: List<BrowseNodeSpec>) = BrowseNodeSpec(
      id = id,
      title = id,
      subtitle = null,
      artist = null,
      album = null,
      artworkUrl = null,
      durationMs = null,
      playable = url != null,
      url = url,
      cookie = cookie.takeIf { url != null },
      children = children,
    )
    val folder = node("library:liked", null, listOf(node("leaf", url("leaf"), emptyList())))
    return BrowseTreeSpec(
      root = node(LoggeRythmPlayerRuntime.BROWSE_ROOT_ID, null, listOf(folder)),
      catalog = BrowseCatalogSession(binding, cookie),
    )
  }

  private companion object {
    const val OLD = "sf_session=old"
    const val NEW = "sf_session=new"
  }

  private fun item(id: String, cookie: String) = PlayerItemSpec(
    id = id,
    url = "https://loggerythm.logge.top/api/tracks/$id/stream",
    title = "Track $id",
    artist = "Artist",
    album = "Album",
    artworkUrl = null,
    durationMs = 180_000L,
    cookie = cookie,
    extrasJson = """{"track":{"id":"$id"},"radio":true}""",
  )
}
