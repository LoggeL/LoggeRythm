package top.logge.loggerythm.player

import android.content.Context
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.audio.ForwardingAudioSink
import java.nio.ByteBuffer
import kotlin.math.max

/**
 * Renderers for one ExoPlayer whose audio goes into the service mixer: the regular
 * DefaultAudioSink (decoding, trimming, default processor chain with Sonic) with this player's
 * mixer channel as its AudioOutputProvider, wrapped so the sink's own frame <-> media-time mapping
 * is captured per segment ([mediaMap]). One factory per player: it builds exactly one sink.
 */
@UnstableApi
internal class LoggeRythmMixerRenderersFactory(
  context: Context,
  private val channelProvider: LoggeRythmMixerAudioOutputProvider,
) : DefaultRenderersFactory(context) {
  val mediaMap = LoggeRythmSegmentMediaMap()
  private var sinkBuilt = false

  override fun buildAudioSink(
    context: Context,
    enableFloatOutput: Boolean,
    enableAudioOutputPlaybackParams: Boolean,
  ): AudioSink {
    // float output skips the processor chain (Sonic included) and the mixer takes 16-bit PCM only
    check(!enableFloatOutput) { "Mixer channel '${channelProvider.channelName}': float audio output must stay off" }
    check(!enableAudioOutputPlaybackParams) {
      "Mixer channel '${channelProvider.channelName}': speed must be applied by Sonic, not by the output"
    }
    check(!sinkBuilt) {
      "Mixer channel '${channelProvider.channelName}' already has a sink; build one factory (and channel) per ExoPlayer"
    }
    sinkBuilt = true
    val delegate = DefaultAudioSink.Builder(context)
      .setEnableFloatOutput(false)
      .setEnableAudioOutputPlaybackParameters(false)
      .setAudioOutputProvider(channelProvider)
      .build()
    return LoggeRythmMixerAudioSink(delegate, channelProvider, mediaMap)
  }
}

/** Forwards everything; records which media time each segment frame of this player carries. */
@UnstableApi
internal class LoggeRythmMixerAudioSink(
  private val delegate: DefaultAudioSink,
  private val channelProvider: LoggeRythmMixerAudioOutputProvider,
  private val mediaMap: LoggeRythmSegmentMediaMap,
) : ForwardingAudioSink(delegate) {

  override fun handleBuffer(buffer: ByteBuffer, presentationTimeUs: Long, encodedAccessUnitCount: Int): Boolean {
    val before = channelProvider.currentOutput
    val handled = super.handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount)
    val after = channelProvider.currentOutput
    if (after != null && after !== before) {
      // DefaultAudioSink pins frame 0 of a new output to max(0, first buffer PTS) in this same call
      mediaMap.onSegmentStarted(after.segmentId, after.getSampleRate(), max(0L, presentationTimeUs))
    }
    return handled
  }

  override fun setOutputStreamOffsetUs(outputStreamOffsetUs: Long) {
    val output = channelProvider.currentOutput
    val boundaryFrame = output?.segment?.writtenFrames ?: 0L
    mediaMap.onStreamOffset(outputStreamOffsetUs, output?.segmentId, boundaryFrame)
    // a gapless item change inside the live segment; muted there while a Smart fade guards it
    if (output != null && !output.isReleased) output.segment.markStreamBoundary(boundaryFrame)
    super.setOutputStreamOffsetUs(outputStreamOffsetUs)
  }

  override fun getCurrentPositionUs(sourceEnded: Boolean): Long {
    val positionUs = super.getCurrentPositionUs(sourceEnded)
    if (positionUs != AudioSink.CURRENT_POSITION_NOT_SET) {
      val output = channelProvider.currentOutput
      if (output != null && !output.isReleased) {
        mediaMap.onPosition(
          segmentId = output.segmentId,
          segmentFrame = output.lastPositionFrames,
          rendererTimeUs = positionUs,
          exact = delegate.playbackParameters == PlaybackParameters.DEFAULT && !delegate.skipSilenceEnabled,
        )
      }
    }
    return positionUs
  }

  override fun flush() {
    mediaMap.onFlush()
    super.flush()
  }

  override fun reset() {
    mediaMap.onFlush()
    super.reset()
  }
}

/**
 * Segment frame <-> media time of one player, as its DefaultAudioSink maps them. At speed 1 and
 * without silence skipping the sink computes rendererTime(frame) = base + floor(frame * 1e6 / rate)
 * with a constant base (frames -> us rounds down, us -> frames rounds up in Media3), so one anchor
 * fixes the whole segment exactly; media time = renderer time - the output stream offset.
 * Written on the playback thread, read anywhere through the immutable [current] mapping.
 */
internal class LoggeRythmSegmentMediaMap {
  data class Mapping(
    val segmentId: Int,
    val sampleRate: Int,
    val anchorFrame: Long,
    val anchorRendererUs: Long,
    val streamOffsetUs: Long,
    /** False when speed, pitch or silence skipping made the mapping non-linear; do not splice on it. */
    val exact: Boolean,
  ) {
    private val baseUs: Long get() = anchorRendererUs - framesToUs(anchorFrame, sampleRate)

    fun mediaUsForFrame(frame: Long): Long = baseUs + framesToUs(frame, sampleRate) - streamOffsetUs

    /** First segment frame whose media time is at or after [mediaUs]. */
    fun frameForMediaUs(mediaUs: Long): Long = usToFramesCeil(mediaUs + streamOffsetUs - baseUs, sampleRate)
  }

  @Volatile var current: Mapping? = null
    private set

  // playback thread
  private var segmentId: Int? = null
  private var sampleRate = 0
  private var streamOffsetUs = 0L
  /** (first segment frame, stream offset) per output stream inside the current segment. */
  private val offsets = ArrayList<Pair<Long, Long>>()
  private var exact = true

  fun onStreamOffset(offsetUs: Long, segmentId: Int?, writtenFrames: Long) {
    streamOffsetUs = offsetUs
    if (segmentId != null && segmentId == this.segmentId) {
      // a gapless item change inside the segment: frames from about here belong to the new stream
      offsets += writtenFrames to offsetUs
    }
  }

  fun onSegmentStarted(segmentId: Int, sampleRate: Int, firstRendererUs: Long) {
    require(sampleRate > 0) { "Invalid sample rate $sampleRate" }
    this.segmentId = segmentId
    this.sampleRate = sampleRate
    offsets.clear()
    offsets += 0L to streamOffsetUs
    exact = true
    current = Mapping(segmentId, sampleRate, 0L, firstRendererUs, streamOffsetUs, exact = true)
  }

  fun onPosition(segmentId: Int, segmentFrame: Long, rendererTimeUs: Long, exact: Boolean) {
    if (segmentId != this.segmentId) return // position of an output whose first buffer is not mapped yet
    if (!exact) this.exact = false
    val offset = offsets.last { it.first <= segmentFrame }.second
    current = Mapping(segmentId, sampleRate, segmentFrame, rendererTimeUs, offset, this.exact)
  }

  fun onFlush() {
    segmentId = null
    offsets.clear()
    current = null
  }

  companion object {
    fun framesToUs(frames: Long, sampleRate: Int): Long = Math.floorDiv(frames * 1_000_000L, sampleRate.toLong())

    fun usToFramesCeil(us: Long, sampleRate: Int): Long = -Math.floorDiv(-us * sampleRate, 1_000_000L)
  }
}
