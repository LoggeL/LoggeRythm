package top.logge.loggerythm.player

import android.media.AudioDeviceInfo
import android.util.Log
import androidx.media3.common.AuxEffectInfo
import androidx.media3.common.C
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.exoplayer.audio.AudioOutput
import androidx.media3.exoplayer.audio.AudioOutputProvider.FormatConfig
import androidx.media3.exoplayer.audio.AudioOutputProvider.OutputConfig
import java.nio.ByteBuffer
import java.util.concurrent.CopyOnWriteArraySet
import kotlin.math.min

/**
 * One AudioOutput = one segment of a player's mixer channel (frames numbered from 0). Called on
 * that player's playback thread. write() copies into the segment's lock-free ring and returns
 * false when it is full; getPositionUs() is what the mixer really played of this segment, so the
 * player clock follows the audio.
 */
@UnstableApi
internal class LoggeRythmMixerAudioOutput(
  private val provider: LoggeRythmMixerAudioOutputProvider,
  segment: LoggeRythmMixerCore.Segment,
  private val config: OutputConfig,
  private val channelCount: Int,
) : AudioOutput {
  @Volatile var segment: LoggeRythmMixerCore.Segment = segment
    private set

  private val listeners = CopyOnWriteArraySet<AudioOutput.Listener>()
  private var playing = false
  private var advancingFromFrames = NOT_WAITING
  private var lastUnderrunEvents = provider.channel.underrunEventCount()
  private var failureLogged = false

  @Volatile var isReleased = false
    private set

  /** Segment frame this output last reported through [getPositionUs] (for the media-time map). */
  @Volatile var lastPositionFrames = 0L
    private set

  val segmentId: Int get() = segment.id

  override fun play() {
    checkLive("play")
    segment.play()
    if (!playing) {
      playing = true
      advancingFromFrames = currentFrames()
    }
  }

  override fun pause() {
    checkLive("pause")
    segment.pause()
    playing = false
    advancingFromFrames = NOT_WAITING
  }

  override fun write(buffer: ByteBuffer, encodedAccessUnitCount: Int, presentationTimeUs: Long): Boolean {
    checkLive("write")
    maybeReportUnderrun()
    try {
      return segment.write(buffer)
    } catch (failure: LoggeRythmMixerFailedException) {
      if (!failureLogged) {
        failureLogged = true
        Log.e(TAG, "Mixer channel '${provider.channelName}' cannot write: ${failure.message}", failure)
      }
      throw AudioOutput.WriteException(ERROR_MIXER_FAILED, /* isRecoverable= */ false)
    }
  }

  /** DefaultAudioSink releases instead of flushing; a flush here still starts a fresh segment. */
  override fun flush() {
    checkLive("flush")
    val old = segment
    val wasPlaying = old.isPlaying()
    old.release()
    segment = provider.channel.openSegment(config.sampleRate, channelCount)
    lastPositionFrames = 0
    if (wasPlaying) segment.play()
    advancingFromFrames = if (playing) 0 else NOT_WAITING
  }

  /** End of stream: the rest drains and the position reaches every written frame. */
  override fun stop() {
    checkLive("stop")
    segment.stop()
  }

  override fun release() {
    if (isReleased) return
    isReleased = true
    playing = false
    segment.release()
    provider.onOutputReleased(this)
    // DefaultAudioSink counts pending releases until this arrives; nothing is left to wait for.
    listeners.forEach { it.onReleased() }
  }

  override fun setVolume(volume: Float) {
    provider.channel.setBaseGain(volume)
  }

  override fun isOffloadedPlayback(): Boolean = false

  override fun getAudioSessionId(): Int = provider.audioSessionId

  override fun getSampleRate(): Int = config.sampleRate

  override fun getBufferSizeInFrames(): Long = segment.capacityFrames.toLong()

  override fun getPositionUs(): Long {
    val frames = currentFrames()
    lastPositionFrames = frames
    maybeReportAdvancing(frames)
    maybeReportUnderrun()
    return Util.sampleCountToDurationUs(frames, config.sampleRate)
  }

  override fun getPlaybackParameters(): PlaybackParameters = PlaybackParameters.DEFAULT

  override fun isStalled(): Boolean = false

  override fun addListener(listener: AudioOutput.Listener) {
    listeners += listener
  }

  override fun removeListener(listener: AudioOutput.Listener) {
    listeners -= listener
  }

  override fun setPlaybackParameters(playbackParams: PlaybackParameters) {
    check(playbackParams == PlaybackParameters.DEFAULT) {
      "Mixer channel '${provider.channelName}' cannot change speed at the output ($playbackParams); Sonic in the sink does that"
    }
  }

  override fun setOffloadDelayPadding(delayInFrames: Int, paddingInFrames: Int) {
    throw IllegalStateException("Mixer channel '${provider.channelName}' never offloads (delay/padding requested)")
  }

  override fun setOffloadEndOfStream() {
    throw IllegalStateException("Mixer channel '${provider.channelName}' never offloads (offload end of stream requested)")
  }

  /** Identical PCM configs keep the segment, so gapless item transitions stay one segment. */
  override fun canReuseAudioOutput(currentConfig: OutputConfig, newFormat: FormatConfig, newConfig: OutputConfig): Boolean =
    newConfig.encoding == C.ENCODING_PCM_16BIT && !newConfig.isOffload && !newConfig.isTunneling &&
      newConfig == currentConfig

  override fun attachAuxEffect(effectId: Int) {
    check(effectId == AuxEffectInfo.NO_AUX_EFFECT_ID) {
      "Mixer channel '${provider.channelName}' cannot attach aux effect $effectId; effects run on the mixer's session"
    }
  }

  override fun setAuxEffectSendLevel(level: Float) {
    throw IllegalStateException("Mixer channel '${provider.channelName}' has no aux effect (send level $level requested)")
  }

  override fun setPreferredDevice(preferredDevice: AudioDeviceInfo?) {
    provider.setPreferredDevice(preferredDevice)
  }

  private fun currentFrames(): Long {
    val s = segment
    return min(s.positionFrames(), s.writtenFrames)
  }

  private fun maybeReportAdvancing(frames: Long) {
    if (advancingFromFrames == NOT_WAITING || frames <= advancingFromFrames) return
    val sinceStartMs = Util.usToMs(Util.sampleCountToDurationUs(frames - advancingFromFrames, config.sampleRate))
    advancingFromFrames = NOT_WAITING
    val playoutStartSystemTimeMs = System.currentTimeMillis() - sinceStartMs
    listeners.forEach { it.onPositionAdvancing(playoutStartSystemTimeMs) }
  }

  private fun maybeReportUnderrun() {
    val events = provider.channel.underrunEventCount()
    if (events <= lastUnderrunEvents) return
    lastUnderrunEvents = events
    listeners.forEach { it.onUnderrun() }
  }

  private fun checkLive(what: String) {
    check(!isReleased) { "$what() on released mixer output of channel '${provider.channelName}'" }
  }

  private companion object {
    const val TAG = "LoggeRythmMixer"
    const val NOT_WAITING = -1L
    /** WriteException code for "the mixer's output failed"; the cause is logged above. */
    const val ERROR_MIXER_FAILED = -1_000_001
  }
}
