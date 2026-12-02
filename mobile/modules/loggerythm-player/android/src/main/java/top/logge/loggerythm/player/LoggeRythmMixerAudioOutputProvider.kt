package top.logge.loggerythm.player

import android.util.Log
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.exoplayer.audio.AudioOutput
import androidx.media3.exoplayer.audio.AudioOutputProvider
import androidx.media3.exoplayer.audio.AudioOutputProvider.ConfigurationException
import androidx.media3.exoplayer.audio.AudioOutputProvider.FormatConfig
import androidx.media3.exoplayer.audio.AudioOutputProvider.FormatSupport
import androidx.media3.exoplayer.audio.AudioOutputProvider.InitializationException
import androidx.media3.exoplayer.audio.AudioOutputProvider.OutputConfig
import java.util.concurrent.CopyOnWriteArraySet

/**
 * One player's [AudioOutputProvider]: every [AudioOutput] it hands out is a new segment of this
 * player's mixer channel. DefaultAudioSink keeps doing everything before the output (decoding,
 * trimming, Sonic speed, media-time mapping); only the last stage writes into the mixer instead of
 * an AudioTrack.
 *
 * Rules: decoded 16-bit PCM only (anything else is FORMAT_UNSUPPORTED so the renderer decodes it);
 * mono or stereo; no offload, tunneling, float output or output-side speed. Breaking a rule is a
 * ConfigurationException that names the cause and is recorded as a "mixer" diagnostics event.
 *
 * Session: every output runs on the mixer's session, whatever the sink asks for. ExoPlayer may hand
 * its sink an auto-generated session after our setAudioSessionId (the generating task on the
 * playback thread can land last); DefaultAudioSink then adopts the output's session and reports it
 * through onAudioSessionIdChanged, so the player converges on the mixer's session.
 */
@UnstableApi
internal class LoggeRythmMixerAudioOutputProvider(
  private val host: LoggeRythmMixerChannelHost,
  val channelName: String,
) : AudioOutputProvider {
  val channel: LoggeRythmMixerCore.Channel = host.core.addChannel(channelName)
  private val listeners = CopyOnWriteArraySet<AudioOutputProvider.Listener>()

  /** The output DefaultAudioSink currently writes to; null before the first one and after release. */
  @Volatile var currentOutput: LoggeRythmMixerAudioOutput? = null
    private set

  /** Why the last getOutputConfig / getAudioOutput failed (reason code + detail), for transition reports. */
  @Volatile var lastFailure: Failure? = null
    private set

  @Volatile private var released = false

  data class Failure(val code: String, val detail: Map<String, Any?>, val message: String)

  internal val audioSessionId: Int get() = host.audioSessionId

  override fun getFormatSupport(formatConfig: FormatConfig): FormatSupport =
    if (isPcm16(formatConfig.format)) {
      FormatSupport.Builder().setFormatSupportLevel(AudioOutputProvider.FORMAT_SUPPORTED_DIRECTLY).build()
    } else {
      FormatSupport.UNSUPPORTED
    }

  override fun getOutputConfig(formatConfig: FormatConfig): OutputConfig {
    check(!released) { "Mixer channel '$channelName' provider was released" }
    val format = formatConfig.format
    val problem = when {
      format.sampleMimeType != MimeTypes.AUDIO_RAW -> "takes decoded PCM only, got ${format.sampleMimeType}"
      format.pcmEncoding != C.ENCODING_PCM_16BIT -> "takes 16-bit PCM only, got encoding ${format.pcmEncoding}"
      formatConfig.enableHighResolutionPcmOutput -> "does not take float output (it would bypass the processor chain)"
      formatConfig.enableOffload -> "cannot offload: the mixer needs PCM"
      formatConfig.enableTunneling -> "does not support tunneling"
      formatConfig.enablePlaybackParameters -> "cannot change speed at the output; Sonic in the sink does that"
      format.channelCount != 1 && format.channelCount != 2 -> "takes mono or stereo only, got ${format.channelCount} channels"
      format.sampleRate <= 0 -> "got invalid sample rate ${format.sampleRate}"
      formatConfig.virtualDeviceId != C.INDEX_UNSET -> "cannot route to virtual device ${formatConfig.virtualDeviceId}"
      else -> null
    }
    if (problem != null) {
      val reason = when {
        format.sampleMimeType != MimeTypes.AUDIO_RAW || format.pcmEncoding != C.ENCODING_PCM_16BIT -> "encoding"
        formatConfig.enableHighResolutionPcmOutput -> "float"
        formatConfig.enableOffload -> "offload"
        formatConfig.enableTunneling -> "tunneling"
        formatConfig.enablePlaybackParameters -> "output-speed"
        format.channelCount != 1 && format.channelCount != 2 -> "channels"
        format.sampleRate <= 0 -> "sample-rate"
        else -> "virtual-device"
      }
      fail(
        "mixer-config-rejected",
        mapOf(
          "reason" to reason,
          "channel_count" to format.channelCount,
          "pcm_encoding" to format.pcmEncoding,
          "sample_rate" to format.sampleRate,
        ),
        "Mixer channel '$channelName' $problem",
      )
    }
    if (formatConfig.audioSessionId != host.audioSessionId) {
      Log.i(
        TAG,
        "Mixer channel '$channelName': sink asked for session ${formatConfig.audioSessionId}; " +
          "the output runs on the mixer's session ${host.audioSessionId} and the sink adopts it",
      )
    }
    try {
      channel.checkRate(format.sampleRate)
    } catch (mismatch: LoggeRythmMixerRateMismatchException) {
      failRate(mismatch)
    } catch (error: LoggeRythmMixerException) {
      fail(
        "mixer-output-unavailable",
        mapOf("sample_rate" to format.sampleRate),
        "Mixer channel '$channelName' cannot take output: ${error.message}",
        error,
      )
    }
    val frames = ringFrames(format.sampleRate)
    return OutputConfig.Builder()
      .setEncoding(C.ENCODING_PCM_16BIT)
      .setSampleRate(format.sampleRate)
      .setChannelMask(Util.getAudioTrackChannelConfig(format.channelCount))
      .setBufferSize(frames * 2 * format.channelCount)
      .setAudioAttributes(formatConfig.audioAttributes)
      .setAudioSessionId(host.audioSessionId)
      .setVirtualDeviceId(C.INDEX_UNSET)
      .setIsOffload(false)
      .setIsTunneling(false)
      .setUsePlaybackParameters(false)
      .setUseOffloadGapless(false)
      .build()
  }

  override fun getAudioOutput(config: OutputConfig): AudioOutput {
    check(!released) { "Mixer channel '$channelName' provider was released" }
    check(
      config.encoding == C.ENCODING_PCM_16BIT && !config.isOffload && !config.isTunneling &&
        !config.usePlaybackParameters && config.audioSessionId == host.audioSessionId,
    ) { "Mixer channel '$channelName' got an OutputConfig it never produced: $config" }
    val channelCount = Integer.bitCount(config.channelMask)
    val segment = try {
      channel.openSegment(config.sampleRate, channelCount)
    } catch (mismatch: LoggeRythmMixerRateMismatchException) {
      lastFailure = rateFailure(mismatch)
      host.recordMixerEvent("mixer-rate-mismatch", rateDetail(mismatch))
      throw InitializationException(mismatch)
    } catch (error: LoggeRythmMixerException) {
      lastFailure = Failure("mixer-output-unavailable", emptyMap(), error.message ?: error.javaClass.name)
      Log.e(TAG, "Mixer channel '$channelName' cannot open an output: ${error.message}", error)
      host.recordMixerEvent("mixer-output-unavailable", mapOf("sample_rate" to config.sampleRate))
      throw InitializationException(error)
    }
    lastFailure = null
    return LoggeRythmMixerAudioOutput(this, segment, config, channelCount).also { currentOutput = it }
  }

  override fun addListener(listener: AudioOutputProvider.Listener) {
    listeners += listener
  }

  override fun removeListener(listener: AudioOutputProvider.Listener) {
    listeners -= listener
  }

  /** DefaultAudioSink.release(): the player is gone; the channel leaves the mixer once drained. */
  override fun release() {
    if (released) return
    released = true
    currentOutput?.let { output ->
      if (!output.isReleased) {
        throw IllegalStateException("Mixer channel '$channelName' provider released while its output is still live")
      }
    }
    currentOutput = null
    listeners.clear()
    host.retireChannel(channel)
  }

  internal fun onOutputReleased(output: LoggeRythmMixerAudioOutput) {
    if (currentOutput === output) currentOutput = null
  }

  internal fun setPreferredDevice(device: android.media.AudioDeviceInfo?) = host.setPreferredDevice(device)

  internal fun ringFrames(sampleRate: Int): Int = maxOf(1, (sampleRate.toLong() * host.core.config.ringMs / 1000).toInt())

  private fun failRate(mismatch: LoggeRythmMixerRateMismatchException): Nothing {
    val failure = rateFailure(mismatch)
    lastFailure = failure
    host.recordMixerEvent(failure.code, failure.detail)
    throw ConfigurationException(failure.message)
  }

  private fun rateFailure(mismatch: LoggeRythmMixerRateMismatchException) =
    Failure("mixer-rate-mismatch", rateDetail(mismatch), mismatch.message ?: "sample rate mismatch")

  private fun rateDetail(mismatch: LoggeRythmMixerRateMismatchException): Map<String, Any?> = mapOf(
    "channel_rate" to mismatch.requestedRate,
    "mix_rate" to mismatch.runningRate,
  )

  private fun fail(code: String, detail: Map<String, Any?>, message: String, cause: Throwable? = null): Nothing {
    lastFailure = Failure(code, detail, message)
    Log.e(TAG, message, cause)
    host.recordMixerEvent(code, detail)
    throw ConfigurationException(message).also { if (cause != null) it.initCause(cause) }
  }

  private companion object {
    const val TAG = "LoggeRythmMixer"
  }

  private fun isPcm16(format: Format): Boolean =
    format.sampleMimeType == MimeTypes.AUDIO_RAW && format.pcmEncoding == C.ENCODING_PCM_16BIT
}
