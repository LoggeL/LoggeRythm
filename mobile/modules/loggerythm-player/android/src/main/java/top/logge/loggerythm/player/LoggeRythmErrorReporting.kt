package top.logge.loggerythm.player

import android.content.res.Resources
import android.os.SystemClock
import androidx.media3.common.PlaybackException
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSourceException
import androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException

/** HTTP status of the response behind this failure; null when no response caused it. */
@UnstableApi
internal fun Throwable.httpStatus(): Int? =
  generateSequence(this) { it.cause }.filterIsInstance<InvalidResponseCodeException>()
    .firstOrNull()?.responseCode

/** Where a playback failure comes from, derived from the Media3 error code alone. */
@UnstableApi
internal enum class LoggeRythmPlaybackErrorOrigin(val labelRes: Int) {
  NETWORK(R.string.loggerythm_player_playback_origin_network),
  SERVER(R.string.loggerythm_player_playback_origin_server),
  SOURCE(R.string.loggerythm_player_playback_origin_source),
  FILE(R.string.loggerythm_player_playback_origin_file),
  FORMAT(R.string.loggerythm_player_playback_origin_format),
  DECODER(R.string.loggerythm_player_playback_origin_decoder),
  AUDIO_OUTPUT(R.string.loggerythm_player_playback_origin_audio_output),
  DRM(R.string.loggerythm_player_playback_origin_drm),
  PLAYER(R.string.loggerythm_player_playback_origin_player),
  ;

  companion object {
    fun of(errorCode: Int): LoggeRythmPlaybackErrorOrigin = when (errorCode) {
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
      PlaybackException.ERROR_CODE_IO_CLEARTEXT_NOT_PERMITTED -> NETWORK
      PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
      PlaybackException.ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE -> SERVER
      PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND,
      PlaybackException.ERROR_CODE_IO_NO_PERMISSION -> FILE
      in 2000..2999 -> SOURCE
      in 3000..3999 -> FORMAT
      in 4000..4999 -> DECODER
      in 5000..5999 -> AUDIO_OUTPUT
      in 6000..6999 -> DRM
      else -> PLAYER
    }
  }
}

/**
 * The one line a car or other session client shows for a playback failure: origin plus the stable
 * code `P<Media3 errorCode>`. Never the raw message, which can carry URLs and decoder dumps.
 */
@UnstableApi
internal fun playbackErrorText(resources: Resources, error: PlaybackException): String {
  val label = resources.getString(LoggeRythmPlaybackErrorOrigin.of(error.errorCode).labelRes)
  val status = error.httpStatus()
  val origin = if (status == null) {
    label
  } else {
    resources.getString(R.string.loggerythm_player_playback_origin_status, label, status)
  }
  return resources.getString(R.string.loggerythm_player_playback_error, origin, error.errorCode)
}

/** [source] with a presentable message; code, cause and timestamp (JS recovery, 429) stay. */
@UnstableApi
internal class LoggeRythmPresentedPlaybackException(message: String, source: PlaybackException) :
  PlaybackException(message, source.cause, source.errorCode, source.extras, source.timestampMs)

/**
 * Playback, car and preload failures for the durable diagnostics outbox (kind background), so they
 * reach the server without JS. Details are numbers and stable names only: never a URL, token, title
 * or raw message. The same failure is recorded at most once per [REPEAT_AFTER_MS].
 */
@UnstableApi
internal class LoggeRythmErrorDiagnostics(
  private val record: (code: String, detail: Map<String, Any?>) -> Unit,
  private val clockMs: () -> Long = SystemClock::elapsedRealtime,
) {
  private val recordedAtMs = HashMap<String, Long>()

  fun playbackError(error: PlaybackException, localFile: Boolean? = null) = recordUnlessRepeated(
    PLAYER_ERROR,
    "${error.errorCode}:$localFile",
    mapOf(
      "error_code" to error.errorCode,
      "error_name" to error.errorCodeName,
      "http_status" to error.httpStatus(),
      "local_file" to localFile,
    ),
  )

  fun sessionLost(stage: String, cause: Throwable) {
    val reason = when (cause) {
      is PlayerProtocolException -> cause.code
      is LoggeRythmPersistedStateException -> cause.code
      is LoggeRythmPersistedPlayerException -> cause.code
      is LoggeRythmPlaybackEventJournalException -> cause.code
      else -> "player-operation-failed"
    }
    recordUnlessRepeated(
      "player-session-lost", "$stage:$reason", mapOf("stage" to stage, "reason" to reason),
    )
  }

  fun carErrorShown(error: LoggeRythmCarError) = recordUnlessRepeated(
    CAR_ERROR_SHOWN,
    error.code,
    mapOf(
      "car_error" to error.code,
      "error_code" to error.sessionErrorCode,
      "error_name" to error.name,
    ),
  )

  fun nextItemPreloadFailed(error: Throwable) {
    val errorCode = (error as? DataSourceException)?.reason
    val errorName = errorCode?.let(PlaybackException::getErrorCodeName) ?: error.javaClass.simpleName
    recordUnlessRepeated(
      PRELOAD_FAILED,
      errorName,
      mapOf("error_code" to errorCode, "error_name" to errorName, "http_status" to error.httpStatus()),
    )
  }

  @Synchronized
  private fun recordUnlessRepeated(code: String, identity: String, detail: Map<String, Any?>) {
    val key = "$code:$identity"
    val now = clockMs()
    val previous = recordedAtMs[key]
    if (previous != null && now - previous < REPEAT_AFTER_MS) return
    recordedAtMs[key] = now
    record(code, detail)
  }

  companion object {
    const val PLAYER_ERROR = "player-error-native"
    const val CAR_ERROR_SHOWN = "car-error-shown"
    const val PRELOAD_FAILED = "next-item-preload-failed"
    const val REPEAT_AFTER_MS = 60_000L
  }
}
