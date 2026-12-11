package top.logge.loggerythm.player

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class LoggeRythmPlayerRuntimeBrowseTest {
  private val binding = LoggeRythmPersistedSessionBinding(
    accountScope = "user:42",
    origin = "https://music.example.test",
  )

  @Before
  fun setUp() {
    LoggeRythmPlayerRuntime.clearSessionAndAllData()
    LoggeRythmPlayerRuntime.bindSession(binding)
  }

  @After
  fun tearDown() {
    LoggeRythmPlayerRuntime.clearSessionAndAllData()
  }

  @Test
  fun stableRootAndEmptyContainersRemainBrowsable() {
    val emptyCategory = container("library:empty", "Empty")
    val sourceTree = tree(emptyCategory)
    val installed = LoggeRythmPlayerRuntime.installBrowseTree(sourceTree)

    assertEquals(LoggeRythmPlayerRuntime.BROWSE_ROOT_ID, installed.rootId)
    assertEquals(LoggeRythmPlayerRuntime.BROWSE_ROOT_ID, installed.nodes.keys.first())
    assertTrue(installed.nodes.getValue(installed.rootId).mediaItem.mediaMetadata.isBrowsable == true)
    assertTrue(installed.nodes.getValue(emptyCategory.id).mediaItem.mediaMetadata.isBrowsable == true)
    assertFalse(installed.nodes.getValue(emptyCategory.id).mediaItem.mediaMetadata.isPlayable == true)
    assertEquals(sourceTree, LoggeRythmPlayerRuntime.persistedBrowseTree())

    val wrongRoot = tree(emptyCategory).copy(
      root = tree(emptyCategory).root.copy(id = "unstable-root"),
    )
    val error = assertThrows(PlayerProtocolException::class.java) {
      LoggeRythmPlayerRuntime.installBrowseTree(wrongRoot)
    }
    assertEquals("browse-root-id-invalid", error.code)
  }

  @Test
  fun mixInvalidationDropsLoadedMixFoldersAndKeepsTheOtherLoadedFolders() {
    val catalog = BrowseCatalogSession(binding, "session=one")
    val weekly = container("catalog:mix:weekly", "Weekly")
    val chill = container("catalog:mix:chill", "Chill")
    val radar = container("catalog:radar", "Radar")
    fun index(invalidate: String? = null) = tree(container("library:home", "Home", listOf(weekly, chill, radar)))
      .copy(catalog = catalog, invalidate = invalidate)
    fun loaded(folder: BrowseNodeSpec) =
      folder.copy(children = listOf(playable("${folder.id}:1", "Loaded", "/${folder.title}", "session=one")))
    LoggeRythmPlayerRuntime.installBrowseTree(
      tree(container("library:home", "Home", listOf(loaded(weekly), loaded(chill), loaded(radar))))
        .copy(catalog = catalog),
    )
    fun childCounts(installed: RuntimeBrowseTree) =
      listOf(weekly, chill, radar).map { installed.nodes.getValue(it.id).childIds.size }

    // An unrelated index update keeps what the car already opened.
    assertEquals(listOf(1, 1, 1), childCounts(LoggeRythmPlayerRuntime.installBrowseIndex(index())))
    assertEquals(
      listOf(0, 0, 1),
      childCounts(LoggeRythmPlayerRuntime.installBrowseIndex(index("catalog:mix:"))),
    )
    assertNull(LoggeRythmPlayerRuntime.persistedBrowseTree()?.invalidate)
  }

  @Test
  fun playlistsInsidePlaylistFoldersKeepTheirLoadedTracksAcrossIndexUpdates() {
    val catalog = BrowseCatalogSession(binding, "session=one")
    val filed = container("catalog:playlist:5", "Filed")
    fun index(playlist: BrowseNodeSpec, invalidate: String? = null) = tree(
      container(
        "library:playlists", "Playlists",
        listOf(container("playlist-folder:1", "Folder", listOf(playlist))),
      ),
    ).copy(catalog = catalog, invalidate = invalidate)
    LoggeRythmPlayerRuntime.installBrowseTree(
      index(filed.copy(children = listOf(playable("catalog:playlist:5:1", "Loaded", "/loaded", "session=one")))),
    )
    fun loadedTracks(installed: RuntimeBrowseTree) = installed.nodes.getValue(filed.id).childIds.size

    assertEquals(1, loadedTracks(LoggeRythmPlayerRuntime.installBrowseIndex(index(filed))))
    assertEquals(
      0,
      loadedTracks(LoggeRythmPlayerRuntime.installBrowseIndex(index(filed, "catalog:playlist:"))),
    )
  }

  @Test
  fun aPagedLikesCategoryStillPlaysItsFirstRange() {
    val first = playable("liked:0:1", "First", "/first", "session=one")
    val inline = container("liked-page:first", "1 to 100", listOf(first))
    val next = container("catalog:likes:100:100", "101 to 200")
    LoggeRythmPlayerRuntime.installBrowseTree(tree(container("library:liked", "Liked", listOf(inline, next))))
    val selection = requireNotNull(LoggeRythmPlayerRuntime.playableBrowseChildren("library:liked"))
    assertEquals(listOf(first.id), selection.mediaItems.map { it.mediaId })
  }

  @Test
  fun openedPagesShareOneNativeAllowanceAndPersistOnlyTheirDescriptors() {
    val first = container("liked-page:first", "First", listOf(playable("liked:0:1", "First", "/first", "session=one")))
    val old = container("catalog:playlist:1", "Old")
    val next = container("catalog:likes:100:100", "Next")
    val index = tree(
      container("library:liked", "Liked", listOf(first, next)),
      container("library:playlists", "Playlists", listOf(container("page:playlists:0", "Page", listOf(old)))),
    ).copy(catalog = BrowseCatalogSession(binding, "session=one"))
    val loaded = old.copy(children = List(1_000) { playable("song:$it", "Song", "/song/$it", "session=one") })
    val page = next.copy(children = listOf(playable("liked:100:2", "Last", "/last", "session=one")))
    val browsed = index.withCatalogPage(loaded).withCatalogPage(page)
    assertEquals(page, browsed.root.children.first().children.last())
    assertEquals(old, browsed.root.children.last().children.single().children.single())
    assertEquals(index, browsed.withCatalogPage(null))
    assertThrows(PlayerProtocolException::class.java) {
      index.withCatalogPage(loaded.copy(children = loaded.children + page.children))
    }
  }

  @Test
  fun selectionBuildsOrderedPlayableDirectSiblingsAndExactIndex() {
    val first = playable("track:first", "First", "/first", "session=one")
    val nested = container(
      "folder:nested",
      "Nested",
      listOf(playable("track:nested", "Nested track", "/nested", "session=one")),
    )
    val selected = playable("track:selected", "Selected", "/selected", "session=one")
    LoggeRythmPlayerRuntime.installBrowseTree(
      tree(container("library:mix", "Mixed", listOf(first, nested, selected))),
    )

    val resolved = LoggeRythmPlayerRuntime.playableBrowseSiblings(selected.id)
    requireNotNull(resolved)
    assertEquals(listOf(first.id, selected.id), resolved.mediaItems.map { it.mediaId })
    assertEquals(1, resolved.startIndex)
    assertNull(LoggeRythmPlayerRuntime.playableBrowseSiblings(nested.id))
    assertNull(LoggeRythmPlayerRuntime.playableBrowseSiblings("track:unknown"))
  }

  @Test
  fun publicDiffIgnoresPrivateSourceReplacementButReportsMetadataAndClear() {
    val changes = mutableListOf<RuntimeBrowseTreeChange>()
    val observer = object : LoggeRythmBrowseTreeObserver {
      override fun onBrowseTreeChanged(change: RuntimeBrowseTreeChange) {
        changes += change
      }
    }
    LoggeRythmBrowseTreeServiceBridge.attach(observer)
    try {
      val first = playable("track:one", "Original", "/one", "session=one")
      val category = container("library:liked", "Liked", listOf(first))
      LoggeRythmPlayerRuntime.installBrowseTree(tree(category))
      changes.clear()

      val refreshedCookie = playable("track:one", "Original", "/one", "session=two")
      LoggeRythmPlayerRuntime.installBrowseTree(
        tree(container("library:liked", "Liked", listOf(refreshedCookie))),
      )
      assertTrue(changes.isEmpty())
      assertEquals("session=two", LoggeRythmPlayerRuntime.cookieFor(refreshedCookie.url!!))

      val refreshedUrl = playable("track:one", "Original", "/one?signature=refreshed", "session=two")
      LoggeRythmPlayerRuntime.installBrowseTree(
        tree(container("library:liked", "Liked", listOf(refreshedUrl))),
      )
      assertTrue(changes.isEmpty())
      assertEquals("session=two", LoggeRythmPlayerRuntime.cookieFor(refreshedUrl.url!!))

      val renamed = playable("track:one", "Renamed", "/one?signature=refreshed", "session=two")
      LoggeRythmPlayerRuntime.installBrowseTree(
        tree(container("library:liked", "Liked", listOf(renamed))),
      )
      assertEquals(mapOf("library:liked" to 1), changes.single().childCountByParentId)

      changes.clear()
      LoggeRythmPlayerRuntime.clearSessionAndAllData()
      assertNull(LoggeRythmPlayerRuntime.persistedBrowseTree())
      assertEquals(
        mapOf(
          LoggeRythmPlayerRuntime.BROWSE_ROOT_ID to 0,
          "library:liked" to 0,
        ),
        changes.single().childCountByParentId,
      )
    } finally {
      LoggeRythmBrowseTreeServiceBridge.detach(observer)
    }
  }

  @Test
  fun carSelectedLeafCarriesPrivateExtrasIntoQueueSidecarButNeverIntoMedia3Metadata() {
    val privateExtras = """{"track":{"id":"7","title":"Selected","artist":"Artist","artists":[]},""" +
      """"radio":false}"""
    val selected = playable("track:selected", "Selected", "/selected", "session=one")
      .copy(extrasJson = privateExtras)
    val legacyLeaf = playable("track:legacy", "Legacy", "/legacy", "session=one")
    val installed = LoggeRythmPlayerRuntime.installBrowseTree(
      tree(container("library:liked", "Liked", listOf(legacyLeaf, selected))),
    )

    val node = installed.nodes.getValue(selected.id)
    val source = requireNotNull(node.source)
    assertEquals(privateExtras, source.extrasJson)
    assertEquals("{}", requireNotNull(installed.nodes.getValue(legacyLeaf.id).source).extrasJson)
    assertNull(node.mediaItem.mediaMetadata.extras)
    assertNull(node.mediaItem.requestMetadata.extras)
    assertNull(LoggeRythmPlayerRuntime.browseItem(selected.id)?.mediaMetadata?.extras)
    assertFalse(node.toString().contains("Selected"))
    assertEquals(privateExtras, LoggeRythmPlayerRuntime.persistedBrowseTree()
      ?.root?.children?.single()?.children?.last()?.extrasJson)

    // The car selection installs these exact native sources; JS snapshots receive the Track.
    LoggeRythmPlayerRuntime.installQueue(listOf(source))
    assertEquals(privateExtras, LoggeRythmPlayerRuntime.extrasFor(selected.id))
  }

  @Test
  fun voiceSearchCacheIsAccountScopedBoundedLruAndClearedOnAccountSwitchOrLogout() {
    val cookie = "sf_session=voice-test"
    val validExtras = """{"track":{"id":"101","title":"One More Time","artist":"Daft Punk","artists":[{"id":27,"name":"Daft Punk"}]},"radio":false}"""
    LoggeRythmPlayerRuntime.installBrowseTree(
      tree(
        container(
          "library:liked",
          "Liked",
          listOf(playable("liked:101", "One More Time", "/api/tracks/101/stream", cookie).copy(extrasJson = validExtras)),
        ),
      ),
    )
    assertEquals(binding.origin to cookie, LoggeRythmPlayerRuntime.sessionCookieForCurrentOrigin())

    // Populate 9 distinct queries -> LRU cap (8) evicts the oldest query and its cookie/item.
    for (i in 1..9) {
      val spec = PlayerItemSpec(
        id = "voice:search:$i:0:${100 + i}",
        url = "https://music.example.test/api/tracks/${100 + i}/stream",
        title = "Track $i",
        artist = "Artist",
        album = "Album",
        artworkUrl = "https://music.example.test/art/$i.jpg",
        durationMs = 180_000L,
        cookie = cookie,
        extrasJson = validExtras,
      )
      LoggeRythmPlayerRuntime.installVoiceSearchResults("query-$i", listOf(spec))
    }

    assertNull(LoggeRythmPlayerRuntime.cachedVoiceSearchResults("query-1"))
    assertNull(LoggeRythmPlayerRuntime.voiceSearchItem("voice:search:1:0:101"))
    assertNull(LoggeRythmPlayerRuntime.cookieFor("https://music.example.test/api/tracks/1010/stream"))

    val latestId = "voice:search:9:0:109"
    assertEquals(1, LoggeRythmPlayerRuntime.cachedVoiceSearchResults("query-9")?.size)
    assertEquals(latestId, LoggeRythmPlayerRuntime.voiceSearchItem(latestId)?.mediaId)
    assertEquals(validExtras, LoggeRythmPlayerRuntime.extrasFor(latestId))
    assertEquals(cookie, LoggeRythmPlayerRuntime.cookieFor("https://music.example.test/api/tracks/109/stream"))

    val selected = requireNotNull(LoggeRythmPlayerRuntime.playableVoiceSearchSelection(latestId))
    assertEquals(0, selected.startIndex)
    assertEquals(listOf(latestId), selected.mediaItems.map { it.mediaId })
    val captured = LoggeRythmPlayerRuntime.captureQueueEntries(
      listOf(latestId to "https://music.example.test/api/tracks/109/stream"),
    )
    assertEquals(listOf(latestId), captured.map(PlayerItemSpec::id))

    // Account switch wipes cached voice search results and search cookies immediately.
    LoggeRythmPlayerRuntime.bindSession(
      LoggeRythmPersistedSessionBinding(accountScope = "user:99", origin = binding.origin),
    )
    assertNull(LoggeRythmPlayerRuntime.cachedVoiceSearchResults("query-9"))
    assertNull(LoggeRythmPlayerRuntime.voiceSearchItem(latestId))
    assertNull(LoggeRythmPlayerRuntime.cookieFor("https://music.example.test/api/tracks/109/stream"))
    assertNull(LoggeRythmPlayerRuntime.sessionCookieForCurrentOrigin())
  }

  private fun tree(vararg children: BrowseNodeSpec): BrowseTreeSpec = BrowseTreeSpec(
    root = container(
      LoggeRythmPlayerRuntime.BROWSE_ROOT_ID,
      "LoggeRythm",
      children.toList(),
    ),
  )

  private fun container(
    id: String,
    title: String,
    children: List<BrowseNodeSpec> = emptyList(),
  ): BrowseNodeSpec = BrowseNodeSpec(
    id = id,
    title = title,
    subtitle = null,
    artist = null,
    album = null,
    artworkUrl = null,
    durationMs = null,
    playable = false,
    url = null,
    cookie = null,
    children = children,
  )

  private fun playable(
    id: String,
    title: String,
    path: String,
    cookie: String,
  ): BrowseNodeSpec = BrowseNodeSpec(
    id = id,
    title = title,
    subtitle = null,
    artist = "Artist",
    album = "Album",
    artworkUrl = "https://music.example.test/art.jpg",
    durationMs = 120_000L,
    playable = true,
    url = "https://music.example.test$path",
    cookie = cookie,
    children = emptyList(),
  )
}
