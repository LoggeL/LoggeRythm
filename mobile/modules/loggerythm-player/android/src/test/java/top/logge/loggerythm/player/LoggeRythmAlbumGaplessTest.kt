package top.logge.loggerythm.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmAlbumGaplessTest {
  private fun extras(albumId: String, index: Int) =
    """{"track":{"id":"1","album_id":"$albumId"},"albumPosition":{"albumId":"$albumId","index":$index}}"""

  @Test
  fun `adjacent tracks of one album play gapless`() {
    assertTrue(LoggeRythmAlbumGaplessPolicy.playsGapless(true, extras("302127", 3), extras("302127", 4)))
  }

  @Test
  fun `the setting off keeps the crossfade and DJ transition`() {
    assertFalse(LoggeRythmAlbumGaplessPolicy.playsGapless(false, extras("302127", 3), extras("302127", 4)))
  }

  @Test
  fun `a skipped, repeated or reversed album track is a regular transition`() {
    assertFalse(LoggeRythmAlbumGaplessPolicy.playsGapless(true, extras("302127", 3), extras("302127", 5)))
    assertFalse(LoggeRythmAlbumGaplessPolicy.playsGapless(true, extras("302127", 3), extras("302127", 3)))
    assertFalse(LoggeRythmAlbumGaplessPolicy.playsGapless(true, extras("302127", 4), extras("302127", 3)))
  }

  @Test
  fun `tracks of different albums are a regular transition`() {
    assertFalse(LoggeRythmAlbumGaplessPolicy.playsGapless(true, extras("302127", 3), extras("999", 4)))
  }

  @Test
  fun `an item without album position is a regular transition`() {
    val plain = """{"track":{"id":"2","album_id":"302127"}}"""
    assertFalse(LoggeRythmAlbumGaplessPolicy.playsGapless(true, extras("302127", 3), plain))
    assertFalse(LoggeRythmAlbumGaplessPolicy.playsGapless(true, plain, extras("302127", 4)))
    assertFalse(LoggeRythmAlbumGaplessPolicy.playsGapless(true, "{}", "{}"))
  }

  @Test
  fun `parses the album position extra`() {
    assertEquals(LoggeRythmAlbumPosition("302127", 7), LoggeRythmAlbumPosition.fromExtras(extras("302127", 7)))
    assertNull(LoggeRythmAlbumPosition.fromExtras("{}"))
    assertNull(LoggeRythmAlbumPosition.fromExtras("""{"radio":false}"""))
  }

  @Test
  fun `a malformed album position fails loud`() {
    listOf(
      """{"albumPosition":"302127:4"}""",
      """{"albumPosition":{"index":4}}""",
      """{"albumPosition":{"albumId":"","index":4}}""",
      """{"albumPosition":{"albumId":"302127"}}""",
      """{"albumPosition":{"albumId":"302127","index":-1}}""",
      """{"albumPosition":{"albumId":"302127","index":1.5}}""",
      "not json",
    ).forEach { json ->
      assertThrows(json, IllegalStateException::class.java) { LoggeRythmAlbumPosition.fromExtras(json) }
    }
  }

  @Test
  fun `the setting off never parses the extras`() {
    assertFalse(LoggeRythmAlbumGaplessPolicy.playsGapless(false, "not json", "not json"))
  }
}
