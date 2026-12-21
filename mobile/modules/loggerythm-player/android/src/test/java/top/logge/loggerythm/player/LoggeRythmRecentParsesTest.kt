package top.logge.loggerythm.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class LoggeRythmRecentParsesTest {
  private val parsed = mutableListOf<String>()

  @Test
  fun currentAndNextAreParsedOncePerTrackChange() {
    val lengths = LoggeRythmRecentParses<String, Int> { parsed += it; it.length }
    repeat(50) {
      assertEquals(1, lengths["a"])
      assertEquals(2, lengths["bb"])
    }
    assertEquals(listOf("a", "bb"), parsed)
    repeat(50) {
      assertEquals(2, lengths["bb"])
      assertEquals(3, lengths["ccc"])
    }
    assertEquals(listOf("a", "bb", "ccc"), parsed)
    // the track before is forgotten: the cache never grows with the queue
    lengths["a"]
    assertEquals(listOf("a", "bb", "ccc", "a"), parsed)
  }

  @Test
  fun aMissingResultIsKeptAndAFailureIsNot() {
    val cache = LoggeRythmRecentParses<String, String?> {
      parsed += it
      if (it == "bad") throw IllegalStateException("bad extras")
      null
    }
    repeat(3) { assertNull(cache["none"]) }
    repeat(3) { assertThrows(IllegalStateException::class.java) { cache["bad"] } }
    assertEquals(listOf("none", "bad", "bad", "bad"), parsed)
  }
}
