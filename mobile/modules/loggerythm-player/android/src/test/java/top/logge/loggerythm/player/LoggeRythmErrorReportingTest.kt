package top.logge.loggerythm.player

import androidx.media3.common.PlaybackException
import androidx.media3.exoplayer.ExoPlayer
import java.io.File
import java.io.IOException
import java.lang.reflect.Proxy
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmErrorReportingTest {
  private class Recorded(val code: String, val detail: Map<String, Any?>)

  private val recorded = mutableListOf<Recorded>()
  private var nowMs = 0L
  private val diagnostics = LoggeRythmErrorDiagnostics(
    record = { code, detail -> recorded += Recorded(code, detail) },
    clockMs = { nowMs },
  )

  private fun error(errorCode: Int) = PlaybackException(
    "Decoder init failed: Format(https://music.example.test/secret?token=1)",
    IOException("https://music.example.test/secret"),
    errorCode,
  )

  @Test
  fun recordsTheSameFailureOncePerMinute() {
    diagnostics.playbackError(error(2001))
    diagnostics.playbackError(error(2001))
    diagnostics.playbackError(error(4001))
    diagnostics.carErrorShown(LoggeRythmCarError.SIGNED_OUT)
    diagnostics.carErrorShown(LoggeRythmCarError.SIGNED_OUT)
    diagnostics.carErrorShown(LoggeRythmCarError.LIBRARY_EMPTY)
    nowMs = 59_999
    diagnostics.playbackError(error(2001))
    assertEquals(4, recorded.size)
    nowMs = 60_000
    diagnostics.playbackError(error(2001))
    diagnostics.carErrorShown(LoggeRythmCarError.SIGNED_OUT)
    assertEquals(6, recorded.size)
  }

  @Test
  fun detailsAreStableNamesAndNumbersTheOutboxAccepts() {
    diagnostics.playbackError(error(PlaybackException.ERROR_CODE_DECODER_INIT_FAILED))
    diagnostics.carErrorShown(LoggeRythmCarError.SEARCH_NO_MATCH)
    diagnostics.nextItemPreloadFailed(IOException("https://music.example.test/secret"))

    assertEquals(
      listOf("player-error-native", "car-error-shown", "next-item-preload-failed"),
      recorded.map { it.code },
    )
    assertEquals(
      listOf(
        mapOf("error_code" to 4001L, "error_name" to "ERROR_CODE_DECODER_INIT_FAILED"),
        mapOf(
          "car_error" to "car-search-no-match",
          "error_code" to LoggeRythmCarError.SEARCH_NO_MATCH.sessionErrorCode.toLong(),
          "error_name" to "SEARCH_NO_MATCH",
        ),
        mapOf("error_name" to "IOException"),
      ),
      recorded.map { LoggeRythmTransitionDiagnostics.normalizeDetail(it.detail) },
    )
  }

  @Test
  fun distinguishesFileTimeoutsFromStreamsAndRecordsTheSessionLossWithoutPrivateData() {
    diagnostics.playbackError(error(PlaybackException.ERROR_CODE_TIMEOUT), localFile = true)
    diagnostics.playbackError(error(PlaybackException.ERROR_CODE_TIMEOUT), localFile = false)
    diagnostics.sessionLost("timeline", PlayerProtocolException("player-source-sidecar-missing"))
    diagnostics.sessionLost("save", IOException("https://music.example.test/secret"))
    assertEquals(listOf(true, false), recorded.take(2).map { it.detail["local_file"] })
    assertEquals("player-session-lost", recorded[2].code)
    assertEquals(mapOf("stage" to "timeline", "reason" to "player-source-sidecar-missing"), recorded[2].detail)
    assertEquals("player-operation-failed", recorded[3].detail["reason"])
    assertEquals("IOException", recorded[3].detail["cause_type"])
    assertTrue(recorded.none { "secret" in it.detail.toString() })
  }

  @Test
  fun survivedFailuresNameTheirCauseAndAreRecordedOncePerQuarterHour() {
    val secret = IOException("/data/user/0/secret")
    diagnostics.playbackJournalFailed("radio-save", LoggeRythmPersistedPlayerException("playback-event-commit-failed"))
    diagnostics.playbackJournalFailed("transition-save", secret)
    diagnostics.cacheDisabled(LoggeRythmCacheException("player-cache-already-open"))
    diagnostics.cacheBypassed("read", LoggeRythmCacheFault.WRITE, IllegalStateException("wrapped", secret))
    diagnostics.audioEffectFailed("equalizer", LoggeRythmAudioEffectException("equalizer-init-failed", cause = secret))
    diagnostics.widgetPublishFailed(secret)
    assertEquals(
      listOf(
        "playback-journal-failed" to mapOf(
          "stage" to "radio-save",
          "reason" to "playback-event-commit-failed",
          "cause_type" to "LoggeRythmPersistedPlayerException",
        ),
        "playback-journal-failed" to mapOf("stage" to "transition-save", "cause_type" to "IOException"),
        "player-cache-disabled" to mapOf(
          "stage" to "create",
          "reason" to "player-cache-already-open",
          "cause_type" to "LoggeRythmCacheException",
        ),
        "player-cache-bypassed" to mapOf(
          "stage" to "read",
          "reason" to "cache-write-failed",
          "cause_type" to "IOException",
        ),
        "audio-effect-attach-failed" to mapOf(
          "stage" to "equalizer",
          "reason" to "equalizer-init-failed",
          "cause_type" to "IOException",
        ),
        "widget-publish-failed" to mapOf("stage" to "publish", "cause_type" to "IOException"),
      ),
      recorded.map { it.code to LoggeRythmTransitionDiagnostics.normalizeDetail(it.detail) },
    )

    nowMs = 15 * 60_000L - 1
    repeat(100) { diagnostics.widgetPublishFailed(secret) }
    assertEquals(6, recorded.size)
    nowMs++
    repeat(100) { diagnostics.widgetPublishFailed(secret) }
    assertEquals(7, recorded.size)
  }

  @Test
  fun playbackOriginsFollowTheMedia3CodeRanges() {
    val expected = mapOf(
      1000 to LoggeRythmPlaybackErrorOrigin.PLAYER,
      2000 to LoggeRythmPlaybackErrorOrigin.SOURCE,
      2001 to LoggeRythmPlaybackErrorOrigin.NETWORK,
      2002 to LoggeRythmPlaybackErrorOrigin.NETWORK,
      2004 to LoggeRythmPlaybackErrorOrigin.SERVER,
      2005 to LoggeRythmPlaybackErrorOrigin.FILE,
      2008 to LoggeRythmPlaybackErrorOrigin.SOURCE,
      3003 to LoggeRythmPlaybackErrorOrigin.FORMAT,
      4001 to LoggeRythmPlaybackErrorOrigin.DECODER,
      5001 to LoggeRythmPlaybackErrorOrigin.AUDIO_OUTPUT,
      6000 to LoggeRythmPlaybackErrorOrigin.DRM,
    )
    assertEquals(expected, expected.mapValues { LoggeRythmPlaybackErrorOrigin.of(it.key) })
  }

  @Test
  fun sessionPlayerPresentsAShortErrorAndKeepsWhatRecoveryReads() {
    var current: PlaybackException? = null
    val delegate = Proxy.newProxyInstance(
      ExoPlayer::class.java.classLoader,
      arrayOf(ExoPlayer::class.java),
    ) { _, method, _ ->
      when (method.name) {
        "getPlayerError" -> current
        else -> throw AssertionError("Unexpected ExoPlayer method ${method.name}")
      }
    } as ExoPlayer
    var described = 0
    val session = LoggeRythmSessionPlayer(delegate, errorText = {
      described += 1
      "Wiedergabe: Netzwerk · P${it.errorCode}"
    })

    assertEquals(null, session.playerError)
    val source = error(2001)
    current = source
    val presented = requireNotNull(session.playerError)
    assertEquals("Wiedergabe: Netzwerk · P2001", presented.message)
    assertEquals(source.errorCode, presented.errorCode)
    assertEquals(source.timestampMs, presented.timestampMs)
    assertSame(source.cause, presented.cause)
    assertSame(presented, session.playerError)
    assertEquals(1, described)

    current = error(4001)
    assertEquals("Wiedergabe: Netzwerk · P4001", session.playerError?.message)
  }

  @Test
  fun carTextsStayOneCompactLineInBothLanguages() {
    val shortCodes = LoggeRythmCarError.entries.map { it.shortCode }
    assertEquals(shortCodes.size, shortCodes.toSet().size)
    assertTrue(shortCodes.all { Regex("C\\d{2}").matches(it) })

    listOf("values", "values-de").forEach { folder ->
      val strings = strings(File("src/main/res/$folder/strings.xml"))
      val car = strings.filterKeys { it.startsWith("loggerythm_player_car_error_") }
      assertEquals(folder, 15, car.size)
      car.forEach { (name, text) ->
        // The query of "no match" is appended at runtime and capped separately.
        val line = text.replace("%1\$s", "").replace("\\'", "'") + " · C00"
        assertTrue("$folder/$name has ${line.length} chars: $line", line.length <= 60)
      }
    }
  }

  private fun strings(file: File): Map<String, String> {
    val nodes = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file)
      .getElementsByTagName("string")
    return (0 until nodes.length).associate { index ->
      val node = nodes.item(index)
      node.attributes.getNamedItem("name").nodeValue to node.textContent
    }
  }
}
