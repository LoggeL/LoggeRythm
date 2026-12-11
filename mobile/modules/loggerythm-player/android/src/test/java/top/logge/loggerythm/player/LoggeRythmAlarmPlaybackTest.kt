package top.logge.loggerythm.player

import android.content.Intent
import androidx.media3.common.MediaItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmAlarmPlaybackTest {
  private class FakeHost(var mediaId: String?, var playing: Boolean = true) : LoggeRythmAlarmPlaybackHost {
    val calls = mutableListOf<String>()

    override fun currentMediaId(): String? = mediaId

    override fun wantsToPlay(): Boolean = playing

    override fun pause() {
      calls += "pause"
      playing = false
    }

    override fun cancelOutputFade() {
      calls += "cancelFade"
    }

    override fun cancelAutoResume(reason: String) {
      calls += "cancelAutoResume:$reason"
    }
  }

  @Test
  fun stopPausesTheAlarmQueueWhileItOwnsPlayback() {
    val host = FakeHost("alarm:source:1:0:42")
    val alarm = LoggeRythmAlarmPlayback(host)
    alarm.queueStarted()
    assertTrue(alarm.ownsPlayback())

    assertTrue(alarm.stop())
    assertEquals(listOf("cancelFade", "cancelAutoResume:alarm-stopped", "pause"), host.calls)
    assertFalse(alarm.ownsPlayback())
  }

  @Test
  fun stopLeavesMusicTheListenerStartedAfterTheAlarmAlone() {
    // Regression: Aus / Schlummern paused (and cancelled auto-resume for) the user's own playlist.
    val host = FakeHost("alarm:source:1:0:42")
    val alarm = LoggeRythmAlarmPlayback(host)
    alarm.queueStarted()
    host.mediaId = "catalog:playlist:abc:3"

    assertFalse(alarm.stop())
    assertEquals(listOf("cancelFade"), host.calls)
    assertTrue(host.playing)
  }

  @Test
  fun stopAfterAFailedStartDoesNotTouchLaterPlayback() {
    val host = FakeHost("alarm:source:1:0:42")
    val alarm = LoggeRythmAlarmPlayback(host)
    alarm.queueStarted()
    alarm.startFailed()
    host.calls.clear()
    host.playing = true // the listener pressed play on the paused alarm queue themselves

    assertFalse(alarm.stop())
    assertEquals(listOf("cancelFade"), host.calls)
    assertTrue(host.playing)
  }

  @Test
  fun failedStartSilencesTheStillBufferingAlarmQueue() {
    // Regression: after alarm-start-timeout the queue kept playWhenReady and started over the ringtone.
    val host = FakeHost("alarm:source:1:0:42", playing = true)
    val alarm = LoggeRythmAlarmPlayback(host)
    alarm.queueStarted()

    assertTrue(alarm.startFailed())
    assertEquals(listOf("cancelFade", "cancelAutoResume:alarm-start-failed", "pause"), host.calls)
    assertFalse(host.playing)
    assertFalse(alarm.ownsPlayback())
  }

  @Test
  fun failedResolutionBeforeAnyQueueLeavesCurrentMusicAlone() {
    val host = FakeHost("catalog:playlist:abc:3", playing = true)
    val alarm = LoggeRythmAlarmPlayback(host)

    assertFalse(alarm.startFailed())
    assertTrue(host.playing)
    assertEquals(listOf("cancelFade"), host.calls)
  }

  // ---- locked boot ----------------------------------------------------------------------------

  @Test
  fun lockedBootWithANeverMigratedStoreHasNothingToArm() {
    // Regression: a fresh install's first locked boot threw alarm-store-not-migrated-while-locked.
    assertEquals(
      LoggeRythmAlarmBootPolicy.Resync.NOTHING_ARMED_BEFORE_MIGRATION,
      LoggeRythmAlarmBootPolicy.resync(unlocked = false, storeMigrated = false),
    )
    assertEquals(LoggeRythmAlarmBootPolicy.Resync.SYNC, LoggeRythmAlarmBootPolicy.resync(unlocked = false, storeMigrated = true))
    assertEquals(LoggeRythmAlarmBootPolicy.Resync.SYNC, LoggeRythmAlarmBootPolicy.resync(unlocked = true, storeMigrated = false))
    assertEquals(LoggeRythmAlarmBootPolicy.Resync.SYNC, LoggeRythmAlarmBootPolicy.resync(unlocked = true, storeMigrated = true))
  }

  @Test
  fun onlyTheLockedBootResyncDoesNotRethrow() {
    assertFalse(LoggeRythmAlarmBootPolicy.rethrowsResyncFailure(Intent.ACTION_LOCKED_BOOT_COMPLETED))
    assertTrue(LoggeRythmAlarmBootPolicy.rethrowsResyncFailure(Intent.ACTION_BOOT_COMPLETED))
    assertTrue(LoggeRythmAlarmBootPolicy.rethrowsResyncFailure(Intent.ACTION_MY_PACKAGE_REPLACED))
  }

  // ---- offline fallback -----------------------------------------------------------------------

  private fun container(id: String, vararg children: String) =
    id to RuntimeBrowseNode(MediaItem.Builder().setMediaId(id).build(), children.toList())

  private fun leaf(id: String, url: String, trackId: String) = id to RuntimeBrowseNode(
    MediaItem.Builder().setMediaId(id).build(),
    emptyList(),
    PlayerItemSpec(
      id = id,
      url = url,
      title = null,
      artist = null,
      album = null,
      artworkUrl = null,
      durationMs = null,
      cookie = null,
      extrasJson = """{"track":{"id":"$trackId"}}""",
    ),
  )

  private fun tree(vararg nodes: Pair<String, RuntimeBrowseNode>) =
    RuntimeBrowseTree(revision = 1, rootId = "root", nodes = nodes.toMap(), parentByChildId = emptyMap())

  private val trackIdOf: (PlayerItemSpec) -> String = {
    it.extrasJson.substringAfter("\"id\":\"").substringBefore('"')
  }

  /** What the app publishes while offline: only the Downloads category, no library:liked. */
  private val offlineTree = tree(
    container("root", "library:downloads"),
    container("library:downloads", "download-playlist:p1", "download-songs:all"),
    container("download-playlist:p1", "download:p1:0:11", "download:p1:1:22"),
    leaf("download:p1:0:11", "file:///music/11.mp3", "11"),
    leaf("download:p1:1:22", "file:///music/22.mp3", "22"),
    container("download-songs:all", "download-song:0:11", "download-song:1:33", "download-song:2:44"),
    leaf("download-song:0:11", "file:///music/11.mp3", "11"),
    leaf("download-song:1:33", "file:///music/33.mp3", "33"),
    leaf("download-song:2:44", "file:///music/44.mp3", "44"),
  )

  @Test
  fun offlinePublishedTreeStillYieldsTheDownloadedLikedSongs() {
    // Regression: alarm-offline-no-liked-library once the tree was last published offline.
    val ids = LoggeRythmAlarmOfflineSelection.select(
      offlineTree,
      likedTrackIds = setOf("11", "33", "99"),
      pendingFavorites = mapOf("44" to true, "33" to false),
      trackIdOf = trackIdOf,
    )
    // 11 once (first occurrence), 33 unliked by a pending toggle, 44 liked by a pending toggle.
    assertEquals(listOf("download:p1:0:11", "download-song:2:44"), ids)
  }

  @Test
  fun offlineAlarmCanUseADownloadBeyondTheFirstPageOfLikes() {
    val paged = offlineTree.copy(nodes = offlineTree.nodes + mapOf(
      container("root", "library:liked", "library:downloads"),
      container("library:liked", "liked-page:first", "catalog:likes:100:100"),
      container("liked-page:first", "liked:0:55"),
      leaf("liked:0:55", "https://example.test/api/tracks/55/stream", "55"),
      container("catalog:likes:100:100"),
    ))
    val ids = LoggeRythmAlarmOfflineSelection.select(paged, setOf("55", "33"), emptyMap(), trackIdOf)
    assertEquals(listOf("download-song:1:33"), ids)
  }

  @Test
  fun offlinePublishedTreeFailsLoudlyWithoutLikedSnapshotOrMatches() {
    val unknown = assertThrows(LoggeRythmVoiceException::class.java) {
      LoggeRythmAlarmOfflineSelection.select(offlineTree, null, emptyMap(), trackIdOf)
    }
    assertEquals("alarm-offline-liked-ids-unknown", unknown.message)
    val none = assertThrows(LoggeRythmVoiceException::class.java) {
      LoggeRythmAlarmOfflineSelection.select(offlineTree, setOf("99"), emptyMap(), trackIdOf)
    }
    assertEquals("alarm-offline-no-downloaded-liked-songs", none.message)
    val noDownloads = assertThrows(LoggeRythmVoiceException::class.java) {
      LoggeRythmAlarmOfflineSelection.select(tree(container("root")), setOf("11"), emptyMap(), trackIdOf)
    }
    assertEquals("alarm-offline-no-downloads", noDownloads.message)
  }

  @Test
  fun onlinePublishedTreeUsesTheDownloadedLeavesOfLikedSongs() {
    val online = tree(
      container("root", "library:liked"),
      container("library:liked", "liked:0:11", "liked:1:55"),
      leaf("liked:0:11", "file:///music/11.mp3", "11"),
      leaf("liked:1:55", "https://example.test/api/tracks/55/stream", "55"),
    )
    assertEquals(listOf("liked:0:11"), LoggeRythmAlarmOfflineSelection.select(online, null, emptyMap(), trackIdOf))
  }
}
