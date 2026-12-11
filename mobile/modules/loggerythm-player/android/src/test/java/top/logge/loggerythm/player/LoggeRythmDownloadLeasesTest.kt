package top.logge.loggerythm.player

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmDownloadLeasesTest {
  private val binding = LoggeRythmPersistedSessionBinding("user:7", "https://music.example.test")

  @Test
  fun futureDownloadSurvivesAColdRestoreUntilBothPlaybackAndTheDurableQueueReleaseIt() {
    val directory = Files.createTempDirectory("download-leases").toFile().canonicalFile
    try {
      val audio = File(directory, "2.mp3").also { it.writeBytes(byteArrayOf(1, 2)) }
      val first = LoggeRythmPersistedQueueItem("first", binding.origin + "/api/tracks/1/stream")
      val second = LoggeRythmPersistedQueueItem("second", audio.toURI().toASCIIString())
      val state = LoggeRythmPersistedPlayerState(
        binding, listOf(first, second), 0, 7_000, "off",
        LoggeRythmPersistedContextShuffle(false, emptyList()), null,
      )
      val codec = LoggeRythmPersistedStateCodec(LoggeRythmPlayerProtocol(listOf(directory)))
      var live = false
      val leases = DownloadLeaseIndex { live }
      var releases = 0
      val retry = Runnable { releases++ }
      assertTrue(leases.retain(audio, retry)) // Manifest hydration before service restore.
      leases.restored(state)
      assertTrue(leases.retain(audio, retry))
      val restored = codec.decode(codec.encode(state), binding)
      assertEquals(7_000L, restored.positionMs)
      assertEquals(listOf(first, second), restored.queue)
      val revised = restored.copy(queue = listOf(first))
      leases.beginSave()
      leases.finishSave(null) // Failed save cannot release a durable reference.
      assertTrue(leases.retain(audio, retry))
      live = true
      leases.beginSave()
      leases.finishSave(revised)
      assertEquals(0, releases)
      leases.beginSave()
      live = false
      assertTrue(leases.retain(audio, retry))
      leases.finishSave(revised)
      assertEquals(1, releases)
      assertFalse(leases.retain(audio, retry))
      assertTrue(audio.delete())
      assertEquals(revised, codec.decode(codec.encode(revised), binding))
    } finally {
      directory.deleteRecursively()
    }
  }

  @Test
  fun allBrowseAndQueueReferencesMustBeGoneAndClosedStoresAreDetached() {
    val file = File("/private/42.mp3")
    val leases = DownloadLeaseIndex { false }
    val node = BrowseNodeSpec("liked:0:42", "Song", null, null, null, null, null,
      true, file.toURI().toString(), null, emptyList())
    val state = LoggeRythmPersistedPlayerState(binding, emptyList(), null, 0, "off",
      LoggeRythmPersistedContextShuffle(false, emptyList()), null, browseTree = BrowseTreeSpec(node))
    val callback = Runnable { error("closed store must never receive a callback") }
    leases.restored(state)
    assertTrue(leases.retain(file, callback))
    leases.cancel(callback)
    leases.restored(null)
    assertFalse(leases.retain(file, callback))
  }
}
