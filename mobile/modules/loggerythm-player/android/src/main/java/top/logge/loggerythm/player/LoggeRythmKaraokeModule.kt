package top.logge.loggerythm.player

import android.os.Handler
import android.os.Looper
import androidx.media3.common.AudioAttributes
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.IOException
import java.util.concurrent.atomic.AtomicBoolean

/** Stage media never enters the persistent music queue, car browser, cache or listening journal. */
internal class KaraokeSource(
  val binding: LoggeRythmPersistedSessionBinding,
  trackId: String,
) {
  val url: String

  init {
    LoggeRythmPersistedSessionBindingPolicy.requireValid(binding)
    if (!Regex("[0-9]{1,20}").matches(trackId)) throw PlayerProtocolException("karaoke-track-invalid")
    url = binding.origin + "/api/karaoke/" + trackId + "/stems/instrumental"
  }

  fun requireCookie(request: String, current: LoggeRythmPersistedSessionBinding?, cookie: String?): String {
    if (request != url || current != binding || cookie.isNullOrBlank()) {
      throw IOException("karaoke-session-changed")
    }
    return cookie
  }
}

@Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
@UnstableApi
internal class LoggeRythmKaraokeModule(context: ReactApplicationContext) :
  ReactContextBaseJavaModule(context), LifecycleEventListener {
  private val main = Handler(Looper.getMainLooper())
  private val invalidated = AtomicBoolean(false)
  private var active: ExoPlayer? = null
  private var owner: String? = null
  private var source: KaraokeSource? = null
  private var foreground = true

  init {
    context.addLifecycleEventListener(this)
  }

  override fun getName() = "LoggeRythmKaraoke"

  private fun dispose() {
    val player = active
    active = null
    source = null
    owner = null
    player?.release()
  }

  private fun onMain(promise: Promise, run: () -> Any?) {
    main.post {
      try {
        if (invalidated.get()) throw PlayerProtocolException("karaoke-module-closed")
        promise.resolve(run())
      } catch (error: Exception) {
        // Never send native URLs, request headers, cookies or platform exception text to JS.
        val code = (error as? PlayerProtocolException)?.code ?: "karaoke-stage-failed"
        promise.reject(code, code)
      }
    }
  }

  @ReactMethod
  fun open(turn: String, trackId: String, origin: String, account: String, promise: Promise) {
    onMain(promise) {
      val stage = KaraokeSource(LoggeRythmPersistedSessionBinding(account, origin), trackId)
      if (!foreground || turn.isBlank()) throw PlayerProtocolException("karaoke-stage-inactive")
      if (LoggeRythmPlayerRuntime.karaokeCookie(stage.binding).isNullOrBlank()) {
        throw PlayerProtocolException("karaoke-session-not-ready")
      }
      val data = LoggeRythmSecureDataSourceFactory(failClosedMediaHttpDataSourceFactory()) { url ->
        stage.requireCookie(url, LoggeRythmPlayerRuntime.currentSessionBinding(),
          LoggeRythmPlayerRuntime.karaokeCookie(stage.binding))
      }
      val media = MediaItem.Builder().setUri(stage.url).setMimeType(MimeTypes.AUDIO_MP4).build()
      val stem = ProgressiveMediaSource.Factory(data)
        .setLoadErrorHandlingPolicy(LoggeRythmStreamLoadPolicy)
        .createMediaSource(media)
      dispose()
      val player = ExoPlayer.Builder(reactApplicationContext)
        .setAudioAttributes(AudioAttributes.DEFAULT, true)
        .setHandleAudioBecomingNoisy(true)
        .build()
      try {
        player.setMediaSource(stem)
        player.prepare()
        active = player
        source = stage
        owner = turn
      } catch (error: Exception) {
        player.release()
        throw error
      }
      null
    }
  }

  private fun requirePlayer(turn: String): ExoPlayer {
    val stage = source
    if (turn != owner || stage == null) throw PlayerProtocolException("karaoke-turn-expired")
    if (stage.binding != LoggeRythmPlayerRuntime.currentSessionBinding()) {
      dispose()
      throw PlayerProtocolException("karaoke-session-changed")
    }
    return active ?: throw PlayerProtocolException("karaoke-stage-inactive")
  }

  @ReactMethod
  fun control(turn: String, action: String, seconds: Double, promise: Promise) {
    onMain(promise) {
      val player = requirePlayer(turn)
      player.playerError?.let { failure ->
        dispose()
        throw PlayerProtocolException("karaoke-media-" + failure.errorCode)
      }
      when (action) {
        "play" -> {
          if (!foreground) throw PlayerProtocolException("karaoke-stage-inactive")
          if (player.playbackState == Player.STATE_ENDED) player.seekTo(0)
          player.play()
        }
        "pause" -> player.pause()
        "seek" -> {
          if (!seconds.isFinite() || seconds < 0 || seconds > 86400) {
            throw PlayerProtocolException("karaoke-position-invalid")
          }
          player.seekTo((seconds * 1000).toLong())
        }
        "state" -> Unit
        else -> throw PlayerProtocolException("karaoke-command-invalid")
      }
      Arguments.createMap().apply {
        putBoolean("playing", player.playWhenReady && player.playbackState != Player.STATE_ENDED)
        putBoolean("buffering", player.playbackState == Player.STATE_BUFFERING)
        putBoolean("ended", player.playbackState == Player.STATE_ENDED)
        putDouble("position", player.currentPosition.coerceAtLeast(0L) / 1000.0)
      }
    }
  }

  @ReactMethod
  fun close(turn: String, promise: Promise) {
    onMain(promise) {
      // A late cleanup of a previous React instance cannot close a new performance.
      if (turn == owner) dispose()
      null
    }
  }

  override fun onHostResume() { foreground = true }
  override fun onHostPause() {
    foreground = false
    active?.pause()
  }
  override fun onHostDestroy() { dispose() }
  override fun invalidate() {
    invalidated.set(true)
    reactApplicationContext.removeLifecycleEventListener(this)
    main.post { dispose() }
    super.invalidate()
  }
}
