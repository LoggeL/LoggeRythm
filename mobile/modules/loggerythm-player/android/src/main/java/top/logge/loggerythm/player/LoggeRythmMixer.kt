package top.logge.loggerythm.player

import android.content.Context
import android.media.AudioDeviceInfo
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import android.os.SystemClock
import android.util.Log
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.AudioOutput
import androidx.media3.exoplayer.audio.AudioOutputProvider
import androidx.media3.exoplayer.audio.AudioTrackAudioOutput
import androidx.media3.exoplayer.audio.AudioTrackAudioOutputProvider
import androidx.media3.exoplayer.audio.DefaultAudioSink
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.max

/** What a per-player channel provider needs from the service's mixer. */
internal interface LoggeRythmMixerChannelHost {
  val audioSessionId: Int
  val core: LoggeRythmMixerCore

  /** Routes the mixer's one AudioTrack (DefaultAudioSink forwards the player's preferred device). */
  fun setPreferredDevice(device: AudioDeviceInfo?)

  /** The channel's provider was released; drop the channel once its last segment is gone. */
  fun retireChannel(channel: LoggeRythmMixerCore.Channel)

  fun recordMixerEvent(code: String, detail: Map<String, Any?>)
}

/** One player's way into the mixer: its renderers factory, channel and media-time map. */
@UnstableApi
internal class LoggeRythmMixerPlayerAudio(
  val renderersFactory: LoggeRythmMixerRenderersFactory,
  val channelProvider: LoggeRythmMixerAudioOutputProvider,
) {
  val mediaMap: LoggeRythmSegmentMediaMap get() = renderersFactory.mediaMap
}

/**
 * The service's single audio output. Every ExoPlayer writes 16-bit PCM into its own channel
 * ([LoggeRythmMixerAudioOutputProvider]); one HandlerThread at URGENT_AUDIO mixes them in float and
 * writes one PCM_FLOAT stream into one Media3 [AudioTrackAudioOutput] on [audioSessionId], so the
 * session's effects and visualizer cover every player. There is no other output path: a track that
 * cannot be built or dies is reported and rebuilt by the core; when that keeps failing, every
 * channel's next write throws (and the next output a player opens tries again).
 */
@UnstableApi
internal class LoggeRythmMixer(
  context: Context,
  private val audioAttributes: AudioAttributes,
  override val audioSessionId: Int,
  private val diagnostics: LoggeRythmTransitionDiagnostics,
) : LoggeRythmMixerChannelHost {
  private val appContext = context.applicationContext
  private val thread = HandlerThread("LoggeRythmMixer", Process.THREAD_PRIORITY_URGENT_AUDIO).apply { start() }
  private val handler = Handler(thread.looper)
  private val immediateQueued = AtomicBoolean(false)
  private val channelSeq = AtomicInteger(0)
  private val trackUnderruns = AtomicLong(0)
  @Volatile private var released = false
  @Volatile private var dead = false
  @Volatile private var preferredDevice: AudioDeviceInfo? = null

  // mixer thread only
  private var trackProvider: AudioTrackAudioOutputProvider? = null
  private var currentSink: TrackSink? = null
  private val retiring = ArrayList<LoggeRythmMixerCore.Channel>()
  private val health = LoggeRythmMixerHealthWindow()
  private var lastHealthCheckMs = 0L
  private var wasIdle = true
  private var lastTrackUnderrunLogMs = 0L
  private var suppressedTrackUnderrunLogs = 0

  private val immediateTick = Runnable {
    immediateQueued.set(false)
    runTick()
  }
  private val periodicTick = Runnable { runTick() }

  override val core = LoggeRythmMixerCore(
    sinkFactory = { rate -> createSink(rate) },
    log = object : LoggeRythmMixerLog {
      override fun error(message: String) {
        Log.e(TAG, message)
      }

      override fun info(message: String) {
        Log.i(TAG, message)
      }
    },
    reporter = { code, message -> record(code, mapOf("message" to message.take(MAX_MESSAGE))) },
    requestTick = ::requestTick,
  )

  /** A new channel for one ExoPlayer; build that player with the returned factory. */
  fun newPlayerAudio(context: Context, name: String): LoggeRythmMixerPlayerAudio {
    check(!released) { "Mixer was released; cannot add channel '$name'" }
    val provider = LoggeRythmMixerAudioOutputProvider(this, "$name-${channelSeq.incrementAndGet()}")
    return LoggeRythmMixerPlayerAudio(LoggeRythmMixerRenderersFactory(context, provider), provider)
  }

  /**
   * Mixer counters attached to every smart and mixer diagnostics event. The keys are a small fixed
   * set ([LoggeRythmTransitionDiagnostics.MIXER_STAT_KEYS]); record() flattens them into the
   * event detail as `mixer_<key>`.
   */
  fun stats(): Map<String, Long> {
    val d = core.diagnostics()
    return linkedMapOf(
      "sample_rate" to (d.sampleRate ?: 0).toLong(),
      "clipped_frames" to d.clippedFrames,
      "output_starvations" to d.outputStarvations,
      "output_failures" to d.outputFailures,
      "underrun_events" to d.channels.sumOf { it.underrunEvents },
      "underrun_frames" to d.channels.sumOf { it.underrunFrames },
      "track_underruns" to trackUnderruns.get(),
      "channels" to d.channels.size.toLong(),
    )
  }

  override fun setPreferredDevice(device: AudioDeviceInfo?) {
    preferredDevice = device
    handler.post { currentSink?.setPreferredDevice(device) }
  }

  override fun retireChannel(channel: LoggeRythmMixerCore.Channel) {
    if (released) return
    handler.post {
      retiring += channel
      processRetiring()
    }
    requestTick()
  }

  override fun recordMixerEvent(code: String, detail: Map<String, Any?>) = record(code, detail)

  /** Records a mixer event in the process-wide diagnostics outbox (it outlives this mixer). */
  private fun record(code: String, detail: Map<String, Any?>) {
    diagnostics.record(LoggeRythmDiagnosticsKind.MIXER, code, detail, mixerStats = stats())
  }

  /**
   * Releases the track and the thread. [diagnostics] is the process-wide outbox and stays open.
   * Call after every player of this mixer is released.
   */
  fun release() {
    if (released) return
    released = true
    handler.removeCallbacksAndMessages(null)
    val done = CountDownLatch(1)
    handler.post {
      try {
        val leaked = core.diagnostics().channels.filter { it.liveSegments > 0 && retiring.none { r -> r.name == it.name } }
        if (leaked.isNotEmpty()) {
          Log.e(TAG, "Mixer released while channels still hold segments: ${leaked.map { it.name }}")
        }
        emitHealth(health.flush(SystemClock.elapsedRealtime(), core.diagnostics(), trackUnderruns.get()))
        core.release()
        trackProvider?.release()
        trackProvider = null
        currentSink = null
      } finally {
        done.countDown()
      }
    }
    thread.quitSafely()
    if (!done.await(RELEASE_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
      // not skipped: the mixer thread still releases the track when it gets there
      Log.e(TAG, "Mixer thread did not release its AudioTrack within $RELEASE_TIMEOUT_MS ms; it finishes later on its own")
    }
  }

  // ---- mixer thread ---------------------------------------------------------------------------

  private fun requestTick() {
    if (released || dead) return
    if (immediateQueued.compareAndSet(false, true)) handler.post(immediateTick)
  }

  private fun runTick() {
    if (released || dead) return
    handler.removeCallbacks(periodicTick)
    val result = try {
      core.tick()
    } catch (error: Exception) {
      onMixerFailure(error)
      return
    }
    processRetiring()
    val now = SystemClock.elapsedRealtime()
    if (result.idle && !wasIdle) {
      // the thread parks now: report the open window instead of keeping it only in memory
      lastHealthCheckMs = now
      emitHealth(health.flush(now, core.diagnostics(), trackUnderruns.get()))
    } else if (now - lastHealthCheckMs >= HEALTH_CHECK_INTERVAL_MS) {
      lastHealthCheckMs = now
      emitHealth(health.observe(now, core.diagnostics(), trackUnderruns.get()))
    }
    wasIdle = result.idle
    // an output being rebuilt keeps the loop alive even while nothing is mixed
    if (!result.idle) handler.postDelayed(periodicTick, TICK_MS)
  }

  /** An internal invariant broke (output failures are handled in the core): permanent. */
  private fun onMixerFailure(error: Exception) {
    dead = true
    Log.e(TAG, "Mixer failed internally; every player's next audio write fails: ${error.message}", error)
    record(
      "mixer-internal-failure",
      mapOf(
        "error" to error.javaClass.simpleName.take(MAX_MESSAGE),
        "message" to (error.message ?: "").take(MAX_MESSAGE),
      ),
    )
  }

  private fun processRetiring() {
    if (retiring.isEmpty()) return
    retiring.removeAll { channel ->
      // count the channel's last underruns before it leaves the diagnostics list
      health.note(core.diagnostics(), trackUnderruns.get())
      core.removeChannelIfDrained(channel)
    }
  }

  private fun emitHealth(findings: List<LoggeRythmMixerHealthWindow.Finding>) {
    findings.forEach { record(it.code, it.detail) }
  }

  private fun createSink(rate: Int): LoggeRythmMixerSink {
    val provider = trackProvider ?: AudioTrackAudioOutputProvider.Builder(appContext)
      .setAudioTrackBufferSizeProvider(
        DefaultAudioSink.AudioTrackBufferSizeProvider { minBufferSizeInBytes, _, _, pcmFrameSize, sampleRate, _, _ ->
          max(minBufferSizeInBytes, (sampleRate.toLong() * TRACK_BUFFER_MS / 1000).toInt() * pcmFrameSize)
        },
      )
      .build()
      .also { trackProvider = it }
    return TrackSink(provider, rate).also { currentSink = it }
  }

  private fun onTrackUnderrun(count: Int) {
    val total = trackUnderruns.addAndGet(count.toLong())
    val now = SystemClock.elapsedRealtime()
    if (now - lastTrackUnderrunLogMs < TRACK_UNDERRUN_LOG_INTERVAL_MS) {
      suppressedTrackUnderrunLogs++
      return
    }
    lastTrackUnderrunLogMs = now
    val suppressed = suppressedTrackUnderrunLogs
    suppressedTrackUnderrunLogs = 0
    Log.e(TAG, "Mixer AudioTrack underran: audible gap (total $total" + (if (suppressed > 0) ", +$suppressed similar suppressed)" else ")"))
  }

  /**
   * The real output: one Media3 AudioTrackAudioOutput, PCM_FLOAT stereo. Mixer thread only. Every
   * AudioTrack failure is a [LoggeRythmMixerOutputException]; the core drops this sink and builds
   * a new one (that is how a dead track after an audioserver restart is replaced).
   */
  private inner class TrackSink(
    private val provider: AudioTrackAudioOutputProvider,
    override val sampleRate: Int,
  ) : LoggeRythmMixerSink {
    private val outputConfig: AudioOutputProvider.OutputConfig
    private var output: AudioTrackAudioOutput? = null
    private var bytes: ByteBuffer = ByteBuffer.allocateDirect(0)
    /** Rest of a frame AudioTrack took only partly; that frame already counts as accepted. */
    private var carry: ByteBuffer? = null
    private var acceptedFrames = 0L
    private var lastUnderrunCount = 0
    private var queuedAtLastCheck = 0L
    private var headLast = 0L
    private var headTotal = 0L
    private val lowWaterFrames = sampleRate.toLong() * UNDERRUN_LOW_WATER_MS / 1000

    init {
      val format = Format.Builder()
        .setSampleMimeType(MimeTypes.AUDIO_RAW)
        .setPcmEncoding(C.ENCODING_PCM_FLOAT)
        .setChannelCount(2)
        .setSampleRate(sampleRate)
        .build()
      val formatConfig = AudioOutputProvider.FormatConfig.Builder(format)
        .setAudioAttributes(audioAttributes)
        .setAudioSessionId(audioSessionId)
        .setEnableHighResolutionPcmOutput(true)
        .setPreferredDevice(preferredDevice)
        .build()
      outputConfig = try {
        provider.getOutputConfig(formatConfig)
      } catch (error: AudioOutputProvider.ConfigurationException) {
        throw LoggeRythmMixerOutputException("Mixer cannot configure a $sampleRate Hz float AudioTrack: ${error.message}", error)
      }
      check(outputConfig.encoding == C.ENCODING_PCM_FLOAT && !outputConfig.isOffload && !outputConfig.isTunneling) {
        "Mixer AudioTrack config is not plain PCM_FLOAT: encoding ${outputConfig.encoding}, " +
          "offload ${outputConfig.isOffload}, tunneling ${outputConfig.isTunneling}"
      }
      open()
      Log.i(TAG, "Mixer AudioTrack: $sampleRate Hz float stereo, ${outputConfig.bufferSize} bytes, session $audioSessionId")
    }

    private fun open() {
      val created = try {
        provider.getAudioOutput(outputConfig)
      } catch (error: AudioOutputProvider.InitializationException) {
        throw LoggeRythmMixerOutputException(
          "Mixer cannot create its $sampleRate Hz AudioTrack on session $audioSessionId: ${error.cause?.message ?: error.message}",
          error,
        )
      }
      check(created.audioSessionId == audioSessionId) {
        "Mixer AudioTrack landed on session ${created.audioSessionId}, expected $audioSessionId"
      }
      preferredDevice?.let(created::setPreferredDevice)
      lastUnderrunCount = created.audioTrack.underrunCount
      queuedAtLastCheck = 0
      headLast = 0
      headTotal = 0
      output = created
    }

    private fun live(): AudioTrackAudioOutput =
      output ?: throw LoggeRythmMixerOutputException("Mixer AudioTrack ($sampleRate Hz) is gone after a failed rebuild")

    // AudioTrack can enlarge the requested buffer when routing to Bluetooth. Its start
    // threshold can change again on a route switch, even without reopening the track.
    override val startThresholdFrames: Int
      get() {
        val track = live().audioTrack
        val frames = try {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) track.startThresholdInFrames else track.bufferSizeInFrames
        } catch (error: IllegalStateException) {
          throw LoggeRythmMixerOutputException("Cannot read the $sampleRate Hz AudioTrack start threshold", error)
        }
        if (frames <= 0) {
          throw LoggeRythmMixerOutputException("Invalid $sampleRate Hz AudioTrack start threshold: $frames frames")
        }
        return frames
      }

    fun setPreferredDevice(device: AudioDeviceInfo?) {
      output?.setPreferredDevice(device)
    }

    override fun writeFloat(interleaved: FloatArray, offsetFrames: Int, frameCount: Int): Int {
      carry?.let { rest ->
        writeBytes(rest)
        if (rest.hasRemaining()) return 0
        carry = null
      }
      if (frameCount == 0) return 0
      val byteCount = frameCount * FRAME_BYTES
      if (bytes.capacity() < byteCount) bytes = ByteBuffer.allocateDirect(byteCount).order(ByteOrder.nativeOrder())
      bytes.clear()
      bytes.asFloatBuffer().put(interleaved, offsetFrames * 2, frameCount * 2)
      bytes.limit(byteCount)
      writeBytes(bytes)
      val written = bytes.position()
      if (written == 0) return 0
      var frames = written / FRAME_BYTES
      val partial = written % FRAME_BYTES
      if (partial != 0) {
        val rest = ByteBuffer.allocateDirect(FRAME_BYTES - partial).order(ByteOrder.nativeOrder())
        val view = bytes.duplicate()
        view.limit(written + (FRAME_BYTES - partial))
        rest.put(view)
        rest.flip()
        carry = rest
        frames++
      }
      acceptedFrames += frames
      return frames
    }

    private fun writeBytes(buffer: ByteBuffer) {
      try {
        live().write(buffer, 1, C.TIME_UNSET)
      } catch (error: AudioOutput.WriteException) {
        throw LoggeRythmMixerOutputException(
          "Mixer AudioTrack write failed (error ${error.errorCode}, recoverable ${error.isRecoverable}); " +
            "${acceptedFrames - headTotal} queued frames lost",
          error,
        )
      }
    }

    override fun playedFrames(): Long {
      val played = live().positionUs * sampleRate / 1_000_000L
      checkTrackUnderruns()
      return played
    }

    /** The AudioTrack's playback head (frames it handed downstream), 32-bit wrap unrolled. */
    override fun consumedFrames(): Long {
      val raw = live().audioTrack.playbackHeadPosition.toLong() and 0xFFFFFFFFL
      val delta = (raw - headLast) and 0xFFFFFFFFL
      // a head that steps back (a device glitch) must not count as a wrap
      if (delta < 0x80000000L) {
        headLast = raw
        headTotal += delta
      }
      return headTotal
    }

    /**
     * Counts AudioTrack underruns that hit while the mixer had kept the track fed (at least the
     * low-water mark inside the track at the previous check, i.e. the mixer thread came too late).
     * Running dry at the end of the queue or while every channel starves is not a track underrun.
     */
    private fun checkTrackUnderruns() {
      val count = live().audioTrack.underrunCount
      if (count > lastUnderrunCount && queuedAtLastCheck >= lowWaterFrames) onTrackUnderrun(count - lastUnderrunCount)
      lastUnderrunCount = count
      queuedAtLastCheck = acceptedFrames - consumedFrames()
    }

    override fun play() {
      try {
        live().play()
      } catch (error: IllegalStateException) {
        throw LoggeRythmMixerOutputException("Mixer AudioTrack ($sampleRate Hz) cannot play: ${error.message}", error)
      }
    }

    override fun pause() {
      try {
        live().pause()
      } catch (error: IllegalStateException) {
        throw LoggeRythmMixerOutputException("Mixer AudioTrack ($sampleRate Hz) cannot pause: ${error.message}", error)
      }
    }

    /** Media3 releases instead of flushing AudioTracks (known device flush bugs); so do we. */
    override fun flush() {
      val old = live()
      output = null
      carry = null
      acceptedFrames = 0
      try {
        old.pause()
      } catch (error: IllegalStateException) {
        old.release()
        throw LoggeRythmMixerOutputException("Mixer AudioTrack ($sampleRate Hz) cannot pause for a flush: ${error.message}", error)
      }
      old.release()
      open()
    }

    override fun release() {
      output?.release()
      output = null
    }
  }

  companion object {
    private const val TAG = "LoggeRythmMixer"
    private const val TICK_MS = 10L
    /** Requested buffer size. Android may allocate a larger buffer for the selected route. */
    private const val TRACK_BUFFER_MS = 200L
    private const val FRAME_BYTES = 8
    private const val UNDERRUN_LOW_WATER_MS = 30L
    private const val HEALTH_CHECK_INTERVAL_MS = 1_000L
    private const val TRACK_UNDERRUN_LOG_INTERVAL_MS = 5_000L
    private const val RELEASE_TIMEOUT_MS = 2_000L
    private const val MAX_MESSAGE = 150
  }
}

/**
 * Aggregates mixer health counters into at most one "mixer" diagnostics event per code and
 * window (default one minute): underrun bursts and hard-limiter clipping. Counters are summed per
 * channel name, so a channel that goes away never makes a total shrink.
 */
internal class LoggeRythmMixerHealthWindow(private val windowMs: Long = 60_000L) {
  data class Finding(val code: String, val detail: Map<String, Any?>)

  private class Totals(
    var underrunEvents: Long = 0,
    var underrunFrames: Long = 0,
    var clippedFrames: Long = 0,
    var outputStarvations: Long = 0,
    var trackUnderruns: Long = 0,
  )

  private val seenPerChannel = HashMap<String, Pair<Long, Long>>()
  private val totals = Totals()
  private var baseline = Totals()
  private var windowStartMs: Long? = null
  private var sampleRate: Int? = null

  /** Feeds the current counters; returns findings when a window closed with anything to report. */
  fun observe(nowMs: Long, diagnostics: LoggeRythmMixerCore.Diagnostics, trackUnderruns: Long): List<Finding> {
    accumulate(diagnostics, trackUnderruns)
    val start = windowStartMs ?: return emptyList<Finding>().also { windowStartMs = nowMs }
    if (nowMs - start < windowMs) return emptyList()
    return close(nowMs, start)
  }

  /** Takes the current counters without closing a window (a channel is about to leave). */
  fun note(diagnostics: LoggeRythmMixerCore.Diagnostics, trackUnderruns: Long) {
    accumulate(diagnostics, trackUnderruns)
  }

  /** Reports whatever the open window collected (mixer idle or released). */
  fun flush(nowMs: Long, diagnostics: LoggeRythmMixerCore.Diagnostics, trackUnderruns: Long): List<Finding> {
    accumulate(diagnostics, trackUnderruns)
    val start = windowStartMs ?: return emptyList()
    return close(nowMs, start)
  }

  private fun accumulate(diagnostics: LoggeRythmMixerCore.Diagnostics, trackUnderruns: Long) {
    diagnostics.sampleRate?.let { sampleRate = it }
    val present = HashSet<String>()
    for (channel in diagnostics.channels) {
      present += channel.name
      val (events, frames) = seenPerChannel[channel.name] ?: (0L to 0L)
      totals.underrunEvents += (channel.underrunEvents - events).coerceAtLeast(0)
      totals.underrunFrames += (channel.underrunFrames - frames).coerceAtLeast(0)
      seenPerChannel[channel.name] = channel.underrunEvents to channel.underrunFrames
    }
    seenPerChannel.keys.retainAll(present)
    totals.clippedFrames = max(totals.clippedFrames, diagnostics.clippedFrames)
    totals.outputStarvations = max(totals.outputStarvations, diagnostics.outputStarvations)
    totals.trackUnderruns = max(totals.trackUnderruns, trackUnderruns)
  }

  private fun close(nowMs: Long, startMs: Long): List<Finding> {
    val findings = ArrayList<Finding>()
    val underruns = totals.underrunEvents - baseline.underrunEvents
    val starvations = totals.outputStarvations - baseline.outputStarvations
    val trackGaps = totals.trackUnderruns - baseline.trackUnderruns
    if (underruns > 0 || starvations > 0 || trackGaps > 0) {
      findings += Finding(
        "mixer-underrun-burst",
        mapOf(
          "window_ms" to nowMs - startMs,
          "underrun_events" to underruns,
          "underrun_frames" to totals.underrunFrames - baseline.underrunFrames,
          "output_starvations" to starvations,
          "track_underruns" to trackGaps,
          "sample_rate" to sampleRate,
        ),
      )
    }
    val clipped = totals.clippedFrames - baseline.clippedFrames
    if (clipped > 0) {
      findings += Finding(
        "mixer-clipping",
        mapOf("window_ms" to nowMs - startMs, "clipped_frames" to clipped, "sample_rate" to sampleRate),
      )
    }
    baseline = Totals(
      totals.underrunEvents,
      totals.underrunFrames,
      totals.clippedFrames,
      totals.outputStarvations,
      totals.trackUnderruns,
    )
    windowStartMs = nowMs
    return findings
  }
}
