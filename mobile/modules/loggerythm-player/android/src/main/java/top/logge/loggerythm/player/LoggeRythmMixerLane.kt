package top.logge.loggerythm.player

import androidx.media3.common.util.UnstableApi

/**
 * One player's view into the mixer: its channel, the segment it writes to right now and its sink's
 * frame <-> media mapping. The pure handoffs (Smart, DJ) only see players through this, so they run
 * against the real mixer core on the JVM.
 */
internal interface LoggeRythmMixerLane {
  val channel: LoggeRythmMixerCore.Channel

  /** The segment the player writes to right now (its live AudioOutput), or null. */
  fun segment(): LoggeRythmMixerCore.Segment?

  /** The player's sink mapping between segment frames and media time, or null before audio. */
  fun mapping(): LoggeRythmSegmentMediaMap.Mapping?
}

/** The lane of a real player: its provider's channel and live output, its sink's media map. */
@UnstableApi
internal fun LoggeRythmMixerPlayerAudio.lane(): LoggeRythmMixerLane {
  val audio = this
  return object : LoggeRythmMixerLane {
    override val channel: LoggeRythmMixerCore.Channel = audio.channelProvider.channel

    override fun segment(): LoggeRythmMixerCore.Segment? = audio.channelProvider.currentOutput?.segment

    override fun mapping(): LoggeRythmSegmentMediaMap.Mapping? = audio.mediaMap.current
  }
}
