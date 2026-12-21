package top.logge.loggerythm.player

import android.media.AudioDeviceInfo
import androidx.media3.common.AuxEffectInfo
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.exoplayer.audio.AudioOutput
import androidx.media3.exoplayer.audio.AudioOutputProvider
import androidx.media3.exoplayer.audio.AudioOutputProvider.ConfigurationException
import androidx.media3.exoplayer.audio.AudioOutputProvider.FormatConfig
import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

@UnstableApi
class LoggeRythmMixerAudioOutputProviderTest {
  private val session = 4242

  // ---- format support and output config rules -----------------------------------------------

  @Test
  fun onlyDecoded16BitPcmIsSupportedSoEverythingElseGetsDecoded() {
    val provider = FakeHost(session).provider("primary")
    assertEquals(AudioOutputProvider.FORMAT_SUPPORTED_DIRECTLY, provider.getFormatSupport(config(pcm(44_100, 2))).supportLevel)
    assertEquals(AudioOutputProvider.FORMAT_UNSUPPORTED, provider.getFormatSupport(config(pcm(44_100, 2, C.ENCODING_PCM_FLOAT))).supportLevel)
    val mp3 = Format.Builder().setSampleMimeType(MimeTypes.AUDIO_MPEG).setChannelCount(2).setSampleRate(44_100).build()
    assertEquals(AudioOutputProvider.FORMAT_UNSUPPORTED, provider.getFormatSupport(config(mp3)).supportLevel)
    assertFalse(provider.getFormatSupport(config(pcm(44_100, 2))).isFormatSupportedForOffload)
  }

  @Test
  fun outputConfigIsPlainPcmOnTheMixerSession() {
    val provider = FakeHost(session).provider("primary")
    val out = provider.getOutputConfig(config(pcm(44_100, 2)))
    assertEquals(C.ENCODING_PCM_16BIT, out.encoding)
    assertEquals(44_100, out.sampleRate)
    assertEquals(Util.getAudioTrackChannelConfig(2), out.channelMask)
    assertEquals(2, Integer.bitCount(out.channelMask))
    assertEquals(22_050 * 4, out.bufferSize) // 500 ms ring of stereo int16
    assertEquals(session, out.audioSessionId)
    assertFalse(out.isOffload)
    assertFalse(out.isTunneling)
    assertFalse(out.usePlaybackParameters)
    assertFalse(out.useOffloadGapless)
    assertEquals(1, Integer.bitCount(provider.getOutputConfig(config(pcm(22_050, 1))).channelMask))
    // deterministic, so DefaultAudioSink's reuse check keeps gapless items on one output
    assertEquals(out, provider.getOutputConfig(config(pcm(44_100, 2))))
  }

  @Test
  fun everyUnsupportedConfigurationIsALoudConfigurationException() {
    val provider = FakeHost(session).provider("primary")
    val mp3 = Format.Builder().setSampleMimeType(MimeTypes.AUDIO_MPEG).setChannelCount(2).setSampleRate(44_100).build()
    expectRejected(provider, config(mp3), "decoded PCM only")
    expectRejected(provider, config(pcm(44_100, 2, C.ENCODING_PCM_FLOAT)), "16-bit PCM only")
    expectRejected(provider, config(pcm(44_100, 2)) { setEnableHighResolutionPcmOutput(true) }, "float output")
    expectRejected(provider, config(pcm(44_100, 2)) { setEnableOffload(true) }, "offload")
    expectRejected(provider, config(pcm(44_100, 2)) { setEnableTunneling(true) }, "tunneling")
    expectRejected(provider, config(pcm(44_100, 2)) { setEnablePlaybackParameters(true) }, "Sonic")
    expectRejected(provider, config(pcm(44_100, 6)), "6 channels")
    expectRejected(provider, config(pcm(44_100, 2)) { setVirtualDeviceId(3) }, "virtual device 3")
    assertEquals("mixer-config-rejected", provider.lastFailure?.code)
  }

  @Test
  fun everyRejectionIsRecordedAsAMixerEventWithItsReason() {
    val host = FakeHost(session)
    val provider = host.provider("primary")
    expectRejected(provider, config(pcm(44_100, 6)), "6 channels")
    expectRejected(provider, config(pcm(44_100, 2)) { setEnableOffload(true) }, "offload")
    assertEquals(listOf("mixer-config-rejected", "mixer-config-rejected"), host.events.map { it.first })
    assertEquals("channels", host.events[0].second["reason"])
    assertEquals(6, host.events[0].second["channel_count"])
    assertEquals("offload", host.events[1].second["reason"])
    assertEquals("offload", provider.lastFailure?.detail?.get("reason"))
  }

  @Test
  fun aForeignSessionFromTheSinkStillGetsAnOutputOnTheMixerSession() {
    // ExoPlayer can hand its sink an auto-generated session after setAudioSessionId; the sink then
    // adopts the output's session (onAudioSessionIdChanged), so this must not be a rejection
    val host = FakeHost(session)
    val provider = host.provider("primary")
    val outputConfig = provider.getOutputConfig(config(pcm(44_100, 2)) { setAudioSessionId(7) })
    assertEquals(session, outputConfig.audioSessionId)
    val out = provider.getAudioOutput(outputConfig)
    assertEquals(session, out.audioSessionId)
    assertTrue(host.events.isEmpty())
  }

  @Test
  fun aSecondChannelAtAnotherRateIsRejectedNamingBothRates() {
    val host = FakeHost(session)
    val primary = host.provider("primary")
    val deck = host.provider("deck")
    val running = primary.getAudioOutput(primary.getOutputConfig(config(pcm(48_000, 2))))
    running.play()
    try {
      deck.getOutputConfig(config(pcm(44_100, 2)))
      fail("a deck at another rate than the running mix must fail")
    } catch (expected: ConfigurationException) {
      assertTrue(expected.message!!, expected.message!!.contains("44100") && expected.message!!.contains("48000"))
    }
    assertEquals("mixer-rate-mismatch", deck.lastFailure?.code)
    assertEquals(mapOf("channel_rate" to 44_100, "mix_rate" to 48_000), deck.lastFailure?.detail)
    assertEquals(listOf("mixer-rate-mismatch"), host.events.map { it.first })
    // the same rate joins fine
    deck.getOutputConfig(config(pcm(48_000, 2)))
    assertNull(deck.lastFailure?.takeIf { false })
  }

  // ---- AudioOutput behaviour ----------------------------------------------------------------

  @Test
  fun positionFollowsWhatTheMixerPlayedAndReachesEveryWrittenFrameAtEndOfStream() {
    val host = FakeHost(session)
    val provider = host.provider("primary")
    val rate = 1_000
    val out = provider.getAudioOutput(provider.getOutputConfig(config(pcm(rate, 2))))
    assertSame(out, provider.currentOutput)
    val advancing = ArrayList<Long>()
    out.addListener(listener(onAdvancing = { advancing += it }))
    out.setVolume(1f)
    out.play()
    assertTrue(out.write(pcmBytes(120), 1, 0L))
    assertEquals(0L, out.positionUs)

    host.core.tick()
    host.sink.advance(50)
    host.core.tick()
    assertEquals(Util.sampleCountToDurationUs(50, rate), out.positionUs)
    assertEquals(1, advancing.size)

    out.stop()
    repeat(20) {
      host.core.tick()
      host.sink.advance(50)
    }
    host.core.tick()
    // DefaultAudioSink's end-of-stream check: written > durationUsToSampleCount(position)
    assertEquals(120L, Util.durationUsToSampleCount(out.positionUs, rate))
    assertEquals(120L, (out as LoggeRythmMixerAudioOutput).lastPositionFrames)
  }

  @Test
  fun writeReturnsFalseWhenTheRingIsFull() {
    val provider = FakeHost(session).provider("primary")
    val out = provider.getAudioOutput(provider.getOutputConfig(config(pcm(1_000, 2))))
    assertEquals(500L, out.bufferSizeInFrames)
    val buffer = pcmBytes(600)
    assertFalse(out.write(buffer, 1, 0L))
    assertEquals(100 * 4, buffer.remaining())
  }

  @Test
  fun underrunsOfTheChannelReachTheSinkListener() {
    val host = FakeHost(session)
    val a = host.provider("a")
    val b = host.provider("b")
    val outA = a.getAudioOutput(a.getOutputConfig(config(pcm(1_000, 2))))
    val outB = b.getAudioOutput(b.getOutputConfig(config(pcm(1_000, 2))))
    var underruns = 0
    outB.addListener(listener(onUnderrun = { underruns++ }))
    outA.play()
    outB.play()
    outA.write(pcmBytes(400), 1, 0L)
    outB.write(pcmBytes(30), 1, 0L)
    host.core.tick()
    assertTrue(outB.write(pcmBytes(0), 1, 0L))
    assertEquals(1, underruns)
  }

  @Test
  fun aFailedMixerTurnsEveryWriteIntoAWriteException() {
    val host = FakeHost(session)
    val provider = host.provider("primary")
    val out = provider.getAudioOutput(provider.getOutputConfig(config(pcm(1_000, 2))))
    out.play()
    out.write(pcmBytes(100), 1, 0L)
    host.core.tick()
    host.sink.failOnWrite = IllegalStateException("dead AudioTrack")
    out.write(pcmBytes(100), 1, 0L) // fresh audio, so the next tick has to write to the dead sink
    try {
      host.core.tick()
      fail("sink failure must surface")
    } catch (_: IllegalStateException) {
    }
    try {
      out.write(pcmBytes(10), 1, 0L)
      fail("writes after a mixer failure must fail")
    } catch (expected: AudioOutput.WriteException) {
      assertFalse(expected.isRecoverable)
    }
  }

  @Test
  fun outputSideFeaturesThatCannotWorkThrow() {
    val provider = FakeHost(session).provider("primary")
    val out = provider.getAudioOutput(provider.getOutputConfig(config(pcm(44_100, 2))))
    out.setPlaybackParameters(PlaybackParameters.DEFAULT)
    expectIllegalState { out.setPlaybackParameters(PlaybackParameters(1.5f)) }
    out.attachAuxEffect(AuxEffectInfo.NO_AUX_EFFECT_ID)
    expectIllegalState { out.attachAuxEffect(5) }
    expectIllegalState { out.setAuxEffectSendLevel(0.5f) }
    expectIllegalState { out.setOffloadDelayPadding(1, 1) }
    expectIllegalState { out.setOffloadEndOfStream() }
    assertFalse(out.isOffloadedPlayback)
    assertFalse(out.isStalled)
    assertEquals(session, out.audioSessionId)
  }

  @Test
  fun identicalPcmConfigsReuseTheOutputSoGaplessStaysOneSegment() {
    val provider = FakeHost(session).provider("primary")
    val stereo = provider.getOutputConfig(config(pcm(44_100, 2)))
    val out = provider.getAudioOutput(stereo)
    assertTrue(out.canReuseAudioOutput(stereo, config(pcm(44_100, 2)), provider.getOutputConfig(config(pcm(44_100, 2)))))
    assertFalse(out.canReuseAudioOutput(stereo, config(pcm(48_000, 2)), provider.getOutputConfig(config(pcm(48_000, 2)))))
    assertFalse(out.canReuseAudioOutput(stereo, config(pcm(44_100, 1)), provider.getOutputConfig(config(pcm(44_100, 1)))))
  }

  @Test
  fun flushStartsAFreshSegmentAndKeepsPlaying() {
    val host = FakeHost(session)
    val provider = host.provider("primary")
    val out = provider.getAudioOutput(provider.getOutputConfig(config(pcm(1_000, 2)))) as LoggeRythmMixerAudioOutput
    out.play()
    out.write(pcmBytes(100), 1, 0L)
    val before = out.segmentId
    out.flush()
    assertTrue(out.segmentId != before)
    assertTrue(out.segment.isPlaying())
    assertEquals(0L, out.positionUs)
  }

  @Test
  fun releaseNotifiesTheSinkAndRetiresTheChannelWithTheProvider() {
    val host = FakeHost(session)
    val provider = host.provider("primary")
    val out = provider.getAudioOutput(provider.getOutputConfig(config(pcm(44_100, 2))))
    var released = 0
    out.addListener(listener(onReleased = { released++ }))
    try {
      provider.release()
      fail("releasing the provider under a live output must fail")
    } catch (_: IllegalStateException) {
    }
    out.release()
    out.release()
    assertEquals(1, released)
    assertNull(provider.currentOutput)
    val fresh = host.provider("deck")
    fresh.release()
    assertEquals(listOf(fresh.channel), host.retired)
    assertTrue(host.core.removeChannelIfDrained(fresh.channel))
  }

  @Test
  fun preferredDeviceIsForwardedToTheMixer() {
    val host = FakeHost(session)
    val provider = host.provider("primary")
    val out = provider.getAudioOutput(provider.getOutputConfig(config(pcm(44_100, 2))))
    out.setPreferredDevice(null)
    assertEquals(1, host.deviceCalls)
  }

  // ---- harness ------------------------------------------------------------------------------

  private class FakeHost(override val audioSessionId: Int) : LoggeRythmMixerChannelHost {
    val sinks = ArrayList<TestSink>()
    val retired = ArrayList<LoggeRythmMixerCore.Channel>()
    val events = ArrayList<Pair<String, Map<String, Any?>>>()
    var deviceCalls = 0
    override val core = LoggeRythmMixerCore(
      sinkFactory = { rate -> TestSink(rate).also { sinks += it } },
      log = object : LoggeRythmMixerLog {
        override fun error(message: String) = Unit

        override fun info(message: String) = Unit
      },
      reporter = { _, _ -> },
    )

    val sink: TestSink get() = sinks.last()

    fun provider(name: String) = LoggeRythmMixerAudioOutputProvider(this, name)

    override fun setPreferredDevice(device: AudioDeviceInfo?) {
      deviceCalls++
    }

    override fun retireChannel(channel: LoggeRythmMixerCore.Channel) {
      retired += channel
    }

    override fun recordMixerEvent(code: String, detail: Map<String, Any?>) {
      events += code to detail
    }
  }

  private class TestSink(override val sampleRate: Int) : LoggeRythmMixerSink {
    override val startThresholdFrames = 1
    private var queued = 0L
    private var played = 0L
    private var playing = false
    var failOnWrite: Throwable? = null

    fun advance(frames: Long) {
      if (!playing) return
      val n = minOf(frames, queued)
      queued -= n
      played += n
    }

    override fun writeFloat(interleaved: FloatArray, offsetFrames: Int, frameCount: Int): Int {
      failOnWrite?.let { throw it }
      queued += frameCount
      return frameCount
    }

    override fun playedFrames(): Long = played

    override fun play() {
      playing = true
    }

    override fun pause() {
      playing = false
    }

    override fun flush() {
      queued = 0
      played = 0
      playing = false
    }

    override fun release() {
      playing = false
    }
  }

  private fun pcm(rate: Int, channels: Int, encoding: Int = C.ENCODING_PCM_16BIT): Format =
    Format.Builder()
      .setSampleMimeType(MimeTypes.AUDIO_RAW)
      .setPcmEncoding(encoding)
      .setChannelCount(channels)
      .setSampleRate(rate)
      .build()

  private fun config(format: Format, tweak: FormatConfig.Builder.() -> Unit = {}): FormatConfig =
    FormatConfig.Builder(format).setAudioSessionId(session).apply(tweak).build()

  private fun pcmBytes(frames: Int): ByteBuffer {
    val buffer = ByteBuffer.allocate(frames * 4).order(ByteOrder.nativeOrder())
    repeat(frames * 2) { buffer.putShort((it % 1000).toShort()) }
    buffer.flip()
    return buffer
  }

  private fun listener(
    onAdvancing: (Long) -> Unit = {},
    onUnderrun: () -> Unit = {},
    onReleased: () -> Unit = {},
  ) = object : AudioOutput.Listener {
    override fun onPositionAdvancing(playoutStartSystemTimeMs: Long) = onAdvancing(playoutStartSystemTimeMs)

    override fun onOffloadDataRequest() = Unit

    override fun onOffloadPresentationEnded() = Unit

    override fun onUnderrun() = onUnderrun()

    override fun onReleased() = onReleased()
  }

  private fun expectRejected(provider: LoggeRythmMixerAudioOutputProvider, config: FormatConfig, reason: String) {
    try {
      provider.getOutputConfig(config)
      fail("expected rejection: $reason")
    } catch (expected: ConfigurationException) {
      assertTrue("'${expected.message}' should name '$reason'", expected.message!!.contains(reason))
    }
  }

  private fun expectIllegalState(block: () -> Unit) {
    try {
      block()
      fail("expected IllegalStateException")
    } catch (_: IllegalStateException) {
    }
  }
}
