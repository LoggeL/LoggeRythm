package top.logge.loggerythm.player

import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class LoggeRythmKaraokeTest {
  private val owner = LoggeRythmPersistedSessionBinding("user:1", "https://music.example.test")

  @Test fun stageIsBoundToOneInstrumentalAndOneAccount() {
    val source = KaraokeSource(owner, "42")
    assertEquals("https://music.example.test/api/karaoke/42/stems/instrumental", source.url)
    assertEquals("fixture", source.requireCookie(source.url, owner, "fixture"))
    assertThrows(IOException::class.java) {
      source.requireCookie(source.url, owner.copy(accountScope = "user:2"), "fixture")
    }
    assertThrows(IOException::class.java) { source.requireCookie(source.url, null, "fixture") }
    assertThrows(IOException::class.java) { source.requireCookie(source.url, owner, null) }
    assertThrows(IOException::class.java) {
      source.requireCookie(source.url + "/other", owner, "fixture")
    }
    assertThrows(PlayerProtocolException::class.java) { KaraokeSource(owner, "invalid") }
  }
}
