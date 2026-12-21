package top.logge.loggerythm.player

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DecoderReuseEvaluation
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.analytics.AnalyticsListener
import java.io.File
import java.io.IOException
import java.net.URI
import java.net.URISyntaxException
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONException
import org.json.JSONObject

/**
 * A queue item that streams from the LoggeRythm API (`/api/tracks/{id}/stream`).
 * [quality] is `null` when the URL has no `quality` parameter; the server then streams the
 * account's preferred quality, and the DJ endpoint resolves it the same way.
 */
internal data class LoggeRythmDjStreamRef(
  val origin: String,
  val trackId: String,
  val quality: String?,
) {
  companion object {
    private val PATH = Regex("^/api/tracks/(\\d{1,64})/stream$")
    private val QUALITIES = setOf("lossless", "high", "saver")

    /** `null` for anything that is not an HTTPS API stream (local downloads, previews). */
    fun parse(uri: String?): LoggeRythmDjStreamRef? {
      if (uri == null) return null
      val parsed = try {
        URI(uri)
      } catch (_: URISyntaxException) {
        return null
      }
      if (parsed.scheme != "https") return null
      val host = parsed.host ?: return null
      val match = PATH.matchEntire(parsed.rawPath ?: return null) ?: return null
      val params = (parsed.rawQuery ?: "").split('&').filter(String::isNotEmpty).associate { part ->
        val eq = part.indexOf('=')
        if (eq < 0) part to "" else part.substring(0, eq) to part.substring(eq + 1)
      }
      val quality = params["quality"]
      if (quality != null && quality !in QUALITIES) return null
      val origin = if (parsed.port == -1) "https://$host" else "https://$host:${parsed.port}"
      return LoggeRythmDjStreamRef(origin, match.groupValues[1], quality)
    }
  }
}

/** Server-rendered transition clip timeline (seconds). See api/app/services/dj/render.py. */
internal data class LoggeRythmDjClip(
  val id: String,
  val durationS: Double,
  val aStartS: Double,
  val bOffsetS: Double,
  val cueS: Double,
  val deckStartS: Double,
  val joinInS: Double,
  val primarySeekS: Double,
  val mixStartS: Double,
  val mixEndS: Double,
  val joinOutS: Double,
  val aSpeed: Double,
  /** Seconds ffmpeg dropped at the start of A's / B's file; see [LoggeRythmDjDecoderOffset]. */
  val aStartSkipS: Double,
  val bStartSkipS: Double,
  /** Codec of the files the server analysed; the primary must play the same one. */
  val aMime: String,
  val bMime: String,
  /**
   * Rate of the clip FLAC and of the A and B sources the server rendered it from (Hz). The server
   * refuses sources whose rate differs from the clip's (render v3); they are not required to be
   * equal here because the mixer never resamples and the run checks them against the primary's
   * and the mixer's rate at arm (`dj-rate-mismatch`).
   */
  val sampleRate: Int,
  val aSampleRate: Int,
  val bSampleRate: Int,
) {
  init {
    require(Regex("^[0-9a-f]{32}$").matches(id)) { "dj-clip-id-invalid" }
    require(sampleRate > 0 && aSampleRate > 0 && bSampleRate > 0) {
      "dj-clip-sample-rate (clip $sampleRate Hz, a $aSampleRate Hz, b $bSampleRate Hz)"
    }
    require(deckStartS < joinInS && joinInS < cueS && cueS <= mixStartS + 1.0) { "dj-clip-timeline-order" }
    require(primarySeekS < mixEndS && mixEndS < joinOutS && joinOutS < durationS) { "dj-clip-timeline-order" }
    require(aStartSkipS in 0.0..0.2 && bStartSkipS in 0.0..0.2) { "dj-clip-start-skip-range" }
    require(aMime in CLIP_SOURCE_MIMES && bMime in CLIP_SOURCE_MIMES) { "dj-clip-source-mime" }
  }

  companion object {
    fun fromJson(json: JSONObject): LoggeRythmDjClip = LoggeRythmDjClip(
      id = json.getString("id"),
      durationS = json.getDouble("duration_s"),
      aStartS = json.getDouble("a_start_s"),
      bOffsetS = json.getDouble("b_offset_s"),
      cueS = json.getDouble("cue_s"),
      deckStartS = json.getDouble("deck_start_s"),
      joinInS = json.getDouble("join_in_s"),
      primarySeekS = json.getDouble("primary_seek_s"),
      mixStartS = json.getDouble("mix_start_s"),
      mixEndS = json.getDouble("mix_end_s"),
      joinOutS = json.getDouble("join_out_s"),
      aSpeed = json.getDouble("a_speed"),
      aStartSkipS = json.getDouble("a_start_skip_s"),
      bStartSkipS = json.getDouble("b_start_skip_s"),
      aMime = json.getString("a_mime"),
      bMime = json.getString("b_mime"),
      sampleRate = json.getInt("sample_rate"),
      aSampleRate = json.getInt("a_sample_rate"),
      bSampleRate = json.getInt("b_sample_rate"),
    )

    private val CLIP_SOURCE_MIMES = setOf(MimeTypes.AUDIO_MPEG, MimeTypes.AUDIO_FLAC)
  }
}

internal sealed class LoggeRythmDjPlanResponse {
  data class Pending(val reason: String, val retryAfterMs: Long) : LoggeRythmDjPlanResponse()
  data class Crossfade(val reason: String, val detail: String) : LoggeRythmDjPlanResponse()
  data class Beatmatch(val detail: String, val clip: LoggeRythmDjClip) : LoggeRythmDjPlanResponse()

  companion object {
    fun parse(body: String): LoggeRythmDjPlanResponse {
      val json = try {
        JSONObject(body)
      } catch (error: JSONException) {
        throw IllegalStateException("dj-plan-json-invalid", error)
      }
      return try {
        when (val status = json.getString("status")) {
          "pending" -> Pending(json.getString("reason"), json.getLong("retry_after_s") * 1000L)
          "ready" -> when (val kind = json.getString("kind")) {
            "crossfade" -> Crossfade(json.getString("reason"), json.optString("detail", ""))
            "beatmatch" -> Beatmatch(json.optString("detail", ""), LoggeRythmDjClip.fromJson(json.getJSONObject("clip")))
            else -> throw IllegalStateException("dj-plan-kind-unknown:$kind")
          }
          else -> throw IllegalStateException("dj-plan-status-unknown:$status")
        }
      } catch (error: JSONException) {
        throw IllegalStateException("dj-plan-field-invalid: ${error.message}", error)
      }
    }
  }
}

/**
 * Maps the primary player's position onto ffmpeg's decode timeline, which the server's
 * analysis and the clip use (Media3 1.10.1, AOSP codec2 software decoders):
 *
 * - MP3: c2.android.mp3.decoder drops its 529-sample delay after every start/flush.
 *   Media3 trims the LAME encoder delay D only after a sink reconfiguration (prepare, item
 *   change, cross-item seek), not after a seek within the same item (TrimmingAudioProcessor
 *   re-arms only on configure). ffmpeg drops `startSkipS` = (D + 529) / rate for tagged
 *   files and nothing for untagged ones.
 * - FLAC: no delay anywhere.
 *
 * ffmpeg sample = player media sample + [skewFrames]. The value is a prior: the DJ handoff
 * confirms and corrects it by cross-correlation and reports residuals (`dj-a-prior-off`,
 * `dj-b-prior-off`).
 */
internal object LoggeRythmDjDecoderOffset {
  const val MP3_DECODER_DELAY_SAMPLES = 529
  /** Decoders whose delay handling the offsets above were derived from. */
  val VERIFIED_DECODERS = setOf("c2.android.mp3.decoder", "c2.android.flac.decoder")

  /**
   * Integer sample skew between the player's media timeline and ffmpeg's (Media3 1.10.1, codec2
   * software decoders): ffmpeg sample = player media sample + skewFrames. [encoderDelay] is the
   * Format's value with `Format.NO_VALUE` already mapped to 0 by the caller.
   */
  fun skewFrames(mimeType: String?, sampleRate: Int, encoderDelay: Int, trimmed: Boolean, startSkipS: Double): Long {
    require(sampleRate > 0) { "dj-offset-sample-rate:$sampleRate" }
    require(encoderDelay >= 0) { "dj-offset-encoder-delay:$encoderDelay (map Format.NO_VALUE to 0 first)" }
    require(startSkipS.isFinite() && startSkipS >= 0.0) { "dj-offset-start-skip:$startSkipS" }
    val playerSkip = when (mimeType) {
      MimeTypes.AUDIO_MPEG -> (if (trimmed) encoderDelay else 0) + MP3_DECODER_DELAY_SAMPLES
      MimeTypes.AUDIO_FLAC -> 0
      else -> throw IllegalArgumentException("dj-offset-unsupported-mime:$mimeType")
    }
    return playerSkip - Math.round(startSkipS * sampleRate)
  }
}


/**
 * Beat-matched DJ transitions (opt-in account setting).
 *
 * For the pair (current item A, next item B) the server plans the transition and, when the two
 * tracks can be beat-matched, renders a clip: A's tail time-stretched onto B's tempo with B
 * entering on the downbeat. This controller plays that clip on a second, session-invisible deck
 * through the service mixer; [LoggeRythmDjHandoff] does all audio work on exact mixer frames:
 *
 * 1. the deck is pre-rolled on the clip, muted by transition gain and held or dropped onto A
 * 2. the muted deck follows A (hold/drop, confirmed by cross-correlation), then a guarded 150 ms
 *    splice A -> deck at the clip's join-in frame
 * 3. the muted primary self-seeks into B ahead of the deck and is held or dropped onto it
 * 4. a guarded 150 ms splice deck -> primary in the clip's pure-B tail; the deck stops
 *
 * Both players stay at speed 1 and the DJ never writes `primaryPlayer.volume`. Every failure has a
 * stable `dj-*` code, is logged and recorded once in [LoggeRythmTransitionDiagnostics]; the
 * listener never sees anything: before the join-in the regular transition takes over, after it
 * the sound moves back to the primary (aligned where possible). Pairs the server declines
 * (`crossfade` + reason) use the regular crossfade settings.
 *
 * Threads: everything here runs on the main thread; mixer callbacks and the measurement worker
 * hop back with [post].
 */
@UnstableApi
internal class LoggeRythmDjTransitionController(
  private val context: Context,
  private val primaryPlayer: ExoPlayer,
  private val audioAttributes: AudioAttributes,
  /** The primary's mixer channel; [primaryPlayer] was built with its renderers factory. */
  private val primaryAudio: LoggeRythmMixerPlayerAudio,
  private val mixerCore: LoggeRythmMixerCore,
  /** A fresh mixer channel (and renderers factory) for each clip deck ExoPlayer. */
  private val newDeckAudio: () -> LoggeRythmMixerPlayerAudio,
  /** The mixer's session (= the primary's), so the session effects cover the deck too. */
  private val audioSessionId: Int,
  private val diagnostics: LoggeRythmTransitionDiagnostics,
  private val mixerStats: () -> Map<String, Long>,
  private val isSleepFading: () -> Boolean,
  /** True while a "sleep after this track" timer targets the current item. */
  private val sleepsAfterCurrentItem: () -> Boolean,
  private val isCrossfadeActive: () -> Boolean,
  private val loudnessPlanForMediaId: (String?) -> LoggeRythmLoudnessPlan,
  private val httpClient: OkHttpClient = defaultHttpClient(),
  /** True when A -> B (media ids) are adjacent album tracks that play gapless ([LoggeRythmAlbumGaplessPolicy]). */
  private val playsAlbumGapless: (String, String) -> Boolean = { _, _ -> false },
) {
  private data class DjPair(
    val fromMediaId: String,
    val toMediaId: String,
    val fromIndex: Int,
    val toIndex: Int,
    val from: LoggeRythmDjStreamRef,
    val to: LoggeRythmDjStreamRef,
    val aGainMilli: Int,
    val bGainMilli: Int,
    val aBoostMillibels: Int,
    val bBoostMillibels: Int,
  )

  private sealed class PlanState {
    data object Fetching : PlanState()
    data class RetryAt(val elapsedMs: Long) : PlanState()
    /** [retryable]: depends on position or transient state; a user seek plans the pair again. */
    data class Declined(val reason: String, val retryable: Boolean = false) : PlanState()
    data class Ready(val clip: LoggeRythmDjClip, val file: File) : PlanState()
  }

  /** One plan-stage record per transition occurrence and code. */
  private data class PlanDeclineKey(val fromMediaId: String, val toMediaId: String, val itemEntry: Int, val code: String)

  /** The latest audio format and decoder the primary reported for one queue window. */
  private data class SourceSeen(val format: Format?, val decoder: String?)

  private sealed interface TimingCheck {
    data class Ok(val timing: LoggeRythmDjSourceTiming) : TimingCheck
    data class Rejected(val failure: LoggeRythmDjHandoff.Failure) : TimingCheck
  }

  private class Run(
    val generation: Int,
    val pair: DjPair,
    val clip: LoggeRythmDjClip,
    val timeline: LoggeRythmDjTimeline,
    val deck: ExoPlayer,
    val handoff: LoggeRythmDjHandoff,
  ) {
    /** The sound is moving back to the primary (hand-back cut); only the cut's own paths run. */
    var finishing = false
    /** The run's failure was recorded (at most one per run). */
    var failureRecorded = false
    val deadlines = ArrayList<Runnable>()
  }

  private class PlanHttpException(val status: Int, message: String) : IOException(message)

  /** The plan was fine; downloading its clip failed. */
  private class ClipDownloadException(cause: Exception) :
    IOException("dj-clip-download-failed: ${cause.message ?: cause.javaClass.name}", cause)

  private val mainHandler = Handler(Looper.getMainLooper())
  private val io: ExecutorService = Executors.newSingleThreadExecutor()
  private val alignExecutor: ExecutorService =
    Executors.newSingleThreadExecutor { task -> Thread(task, "LoggeRythmDjAlign") }
  private var enabled = false
  private var released = false
  private var planPair: DjPair? = null
  private var planState: PlanState? = null
  private val planDeclines = HashSet<PlanDeclineKey>()
  private var generation = 0
  private var deck: ExoPlayer? = null
  private var deckAudio: LoggeRythmMixerPlayerAudio? = null
  private var deckPreparedFor: String? = null
  /** Clip frame the deck was prepared at. */
  private var deckPreparedAt = 0L
  private var deckReprepared = false
  private var timelineCache: LoggeRythmDjTimeline? = null
  /** The handoff's last transient arm result for this clip; declined with its code once too late. */
  private var notReady: Pair<String, LoggeRythmDjHandoff.Failure>? = null
  private var run: Run? = null
  /** Bumped on every media item transition of the primary: one "occurrence" of the current item. */
  private var itemEntry = 0
  private val selfSeeks = LoggeRythmSelfSeekTracker()
  private val duckMirror = LoggeRythmDuckMirror()
  private val streamRefs = LoggeRythmRecentParses(parse = LoggeRythmDjStreamRef::parse)
  private var unexpectedDiscontinuity = false
  private var unexpectedDiscontinuityIsFailure = false
  /** Whether Media3 trimmed the current item's encoder delay since its last flush. */
  private val trim = LoggeRythmDjTrimTracker()
  /** Keyed by the queue window's uid (stable across queue edits, unlike its index). */
  private val sourcesSeen = object : LinkedHashMap<Any, SourceSeen>() {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Any, SourceSeen>?): Boolean = size > MAX_SOURCES_SEEN
  }
  private var monitorScheduled = false
  private val primaryLane = primaryAudio.lane()
  private val scratchWindow = Timeline.Window()

  private val monitor = object : Runnable {
    override fun run() {
      monitorScheduled = false
      if (released) return
      tick()
      scheduleMonitor()
    }
  }

  private val primaryListener = object : Player.Listener {
    override fun onPositionDiscontinuity(
      oldPosition: Player.PositionInfo,
      newPosition: Player.PositionInfo,
      reason: Int,
    ) {
      trim.onPositionDiscontinuity(reason, oldPosition.mediaItemIndex, newPosition.mediaItemIndex)
      val r = run
      if (r == null) {
        val declined = planState as? PlanState.Declined
        if (reason == Player.DISCONTINUITY_REASON_SEEK && declined?.retryable == true) clearPlan()
        return
      }
      val ours = selfSeeks.consume(reason, newPosition.mediaItemIndex, newPosition.positionMs) ||
        (
          reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION &&
            r.handoff.committed &&
            (r.handoff.phase == LoggeRythmDjHandoff.Phase.JOIN_IN || r.handoff.phase == LoggeRythmDjHandoff.Phase.CLIP) &&
            oldPosition.mediaItemIndex == r.pair.fromIndex &&
            oldPosition.mediaItem?.mediaId == r.pair.fromMediaId &&
            newPosition.mediaItemIndex == r.pair.toIndex &&
            newPosition.mediaItem?.mediaId == r.pair.toMediaId
          )
      if (!ours) {
        unexpectedDiscontinuity = true
        if (LoggeRythmDjEventPolicy.isFailureDiscontinuity(reason)) unexpectedDiscontinuityIsFailure = true
      }
    }

    override fun onEvents(player: Player, events: Player.Events) {
      if (released) return
      val unexpected = unexpectedDiscontinuity
      val unexpectedFailure = unexpectedDiscontinuityIsFailure
      unexpectedDiscontinuity = false
      unexpectedDiscontinuityIsFailure = false
      val r = run
      if (r != null) {
        val queueEvent = events.containsAny(
          Player.EVENT_TIMELINE_CHANGED,
          Player.EVENT_REPEAT_MODE_CHANGED,
          Player.EVENT_SHUFFLE_MODE_ENABLED_CHANGED,
        )
        val abort = LoggeRythmDjEventPolicy.abortFor(
          LoggeRythmDjEventPolicy.Batch(
            // a source update or an append after B leaves the transition alone
            queueMoved = queueEvent && !pairIntact(r),
            mediaItemTransition = events.contains(Player.EVENT_MEDIA_ITEM_TRANSITION),
            discontinuity = events.contains(Player.EVENT_POSITION_DISCONTINUITY),
            discontinuitiesExpected = !unexpected,
            unexpectedDiscontinuityIsFailure = unexpectedFailure,
            playbackParametersChanged = events.contains(Player.EVENT_PLAYBACK_PARAMETERS_CHANGED),
            audioSessionChanged = events.contains(Player.EVENT_AUDIO_SESSION_ID),
            playWhenReady = player.playWhenReady,
            playbackState = player.playbackState,
            suppressed = player.playbackSuppressionReason != Player.PLAYBACK_SUPPRESSION_REASON_NONE,
          ),
        )
        if (abort != null) guarded(r) { abortRun(abort.reason, abort.kind, abort.isFailure) }
      }
      scheduleMonitor()
    }

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
      itemEntry++
      planDeclines.clear()
      trim.onMediaItemTransition(reason)
    }

    override fun onPlaybackStateChanged(playbackState: Int) {
      trim.onPlaybackStateChanged(playbackState)
    }
  }

  private val primaryAnalytics = object : AnalyticsListener {
    override fun onAudioDecoderInitialized(
      eventTime: AnalyticsListener.EventTime,
      decoderName: String,
      initializedTimestampMs: Long,
      initializationDurationMs: Long,
    ) {
      Log.i(TAG, "Primary audio decoder: $decoderName (window ${eventTime.windowIndex})")
      val uid = eventWindowUid(eventTime, "decoder $decoderName") ?: return
      sourcesSeen[uid] = (sourcesSeen[uid] ?: SourceSeen(null, null)).copy(decoder = decoderName)
    }

    override fun onAudioPositionAdvancing(eventTime: AnalyticsListener.EventTime, playoutStartSystemTimeMs: Long) {
      trim.onAudioPositionAdvancing()
    }

    override fun onAudioInputFormatChanged(
      eventTime: AnalyticsListener.EventTime,
      format: Format,
      decoderReuseEvaluation: DecoderReuseEvaluation?,
    ) {
      val uid = eventWindowUid(eventTime, "format ${format.sampleMimeType}") ?: return
      // a fresh decoder reports onAudioDecoderInitialized first (no evaluation); a kept one names itself here
      val decoder = decoderReuseEvaluation?.decoderName ?: sourcesSeen[uid]?.decoder
      sourcesSeen[uid] = SourceSeen(format, decoder)
    }
  }

  private val deckListener = object : Player.Listener {
    override fun onPlayerError(error: PlaybackException) {
      onDeckError(error)
    }

    override fun onPlaybackStateChanged(playbackState: Int) {
      if (playbackState != Player.STATE_ENDED) return
      val r = run ?: return
      if (r.finishing || r.handoff.phase == LoggeRythmDjHandoff.Phase.DONE) return
      guarded(r) { fail(r, r.handoff.failExternally("dj-deck-ended", "the clip deck reached the end of the clip during the run")) }
    }
  }

  init {
    primaryPlayer.addListener(primaryListener)
    primaryPlayer.addAnalyticsListener(primaryAnalytics)
  }

  fun isEnabled(): Boolean = enabled

  fun setEnabled(next: Boolean) {
    enabled = next
    if (!next) {
      run?.let { r -> guarded(r) { abortRun("disabled", LoggeRythmDjHandoff.AbortKind.JUMP, isFailure = false) } }
      clearPlan()
      releaseDeck()
    }
    scheduleMonitor()
  }

  /** True while this controller will (or does) handle the A -> B transition itself. */
  fun claimsTransition(): Boolean = run != null || (planState is PlanState.Ready && planPair == currentPair())

  /**
   * Called when a sleep fade starts, before the fade reads the primary's volume as its base: the
   * fade only moves `player.volume`, so the deck would not fade. Before the join-in the run simply
   * ends; after it the sound moves back to the primary (aligned where possible).
   */
  fun abortForSleepFade() {
    val r = run ?: return
    if (r.finishing) return
    guarded(r) {
      if (!r.handoff.committed) {
        abortRun("sleep-fade", LoggeRythmDjHandoff.AbortKind.JUMP, isFailure = false)
      } else {
        Log.i(TAG, "DJ ${describe(r.pair)}: sleep fade started; handing the sound back to the primary")
        planState = PlanState.Declined("sleep-fade")
        cutToPrimary(r)
      }
    }
  }

  fun release() {
    if (released) return
    run?.let { r -> guarded(r) { abortRun("released", LoggeRythmDjHandoff.AbortKind.JUMP, isFailure = false) } }
    released = true
    mainHandler.removeCallbacks(monitor)
    primaryPlayer.removeListener(primaryListener)
    primaryPlayer.removeAnalyticsListener(primaryAnalytics)
    releaseDeck()
    io.shutdownNow()
    alignExecutor.shutdownNow()
  }

  // ------------------------------------------------------------------ pair + plan

  private fun currentPair(): DjPair? {
    if (!enabled || isSleepFading()) return null
    // the DJ switch is a seek (MEDIA_ITEM_TRANSITION_REASON_SEEK), which a
    // "sleep after this track" timer would not see as the end of the track
    if (sleepsAfterCurrentItem()) return null
    if (primaryPlayer.repeatMode == Player.REPEAT_MODE_ONE) return null
    // the mixer frames map onto media time only at speed 1 without silence skipping; Smart
    // handles (and records) that transition
    val params = primaryPlayer.playbackParameters
    if (params.speed != 1f || params.pitch != 1f || primaryPlayer.skipSilenceEnabled) return null
    val current = primaryPlayer.currentMediaItem ?: return null
    val currentIndex = primaryPlayer.currentMediaItemIndex
    val nextIndex = primaryPlayer.nextMediaItemIndex
    if (nextIndex == C.INDEX_UNSET || nextIndex !in 0 until primaryPlayer.mediaItemCount) return null
    val next = primaryPlayer.getMediaItemAt(nextIndex)
    // adjacent tracks of one album: Media3 plays them gapless, no DJ transition
    if (playsAlbumGapless(current.mediaId, next.mediaId)) return null
    val from = current.localConfiguration?.uri?.let { streamRefs[it.toString()] } ?: return null
    val to = next.localConfiguration?.uri?.let { streamRefs[it.toString()] } ?: return null
    if (from.origin != to.origin || from.trackId == to.trackId) return null
    val aPlan = loudnessPlanForMediaId(current.mediaId)
    val bPlan = loudnessPlanForMediaId(next.mediaId)
    val aGain = (aPlan.volumeScale * 1000).toInt()
    val bGain = (bPlan.volumeScale * 1000).toInt()
    if (aGain !in 1..1000 || bGain !in 1..1000) return null
    return DjPair(
      current.mediaId, next.mediaId, currentIndex, nextIndex, from, to, aGain, bGain, aPlan.boostMillibels, bPlan.boostMillibels,
    )
  }

  private fun clearPlan() {
    generation += 1
    planPair = null
    planState = null
    notReady = null
    if (run == null) stopDeck()
  }

  /** A server or user verdict, not a failure: logged only, the regular transition plays. */
  private fun verdict(pair: DjPair, reason: String) {
    Log.i(TAG, "DJ transition ${describe(pair)}: $reason; regular transition instead")
    planState = PlanState.Declined(reason)
    if (run == null) stopDeck()
  }

  /** A plan-stage failure: recorded once per transition occurrence and code; the regular transition plays. */
  private fun declinePlan(pair: DjPair, failure: LoggeRythmDjHandoff.Failure) {
    planState = PlanState.Declined(failure.code, retryable = failure.code in RETRYABLE)
    if (run == null) stopDeck()
    if (!planDeclines.add(PlanDeclineKey(pair.fromMediaId, pair.toMediaId, itemEntry, failure.code))) {
      Log.w(TAG, "DJ transition ${describe(pair)} declined again [${failure.code}]: ${failure.message}")
      return
    }
    record(pair, failure, STAGE_PLAN)
  }

  private fun planFailure(code: String, message: String, vararg extra: Pair<String, Any?>) =
    LoggeRythmDjHandoff.Failure(code, message, extra.toMap())

  private fun fetchPlan(pair: DjPair) {
    val session = LoggeRythmPlayerRuntime.sessionCookieForCurrentOrigin()
    if (session == null || session.first != pair.from.origin) {
      return declinePlan(pair, planFailure("dj-no-session-for-origin", "no session cookie for ${pair.from.origin}"))
    }
    if (pair.to.quality != pair.from.quality) {
      return declinePlan(
        pair,
        planFailure(
          "dj-quality-mismatch",
          "A streams at ${pair.from.quality ?: "account-default"}, B at ${pair.to.quality ?: "account-default"}",
          "from_quality" to (pair.from.quality ?: "account-default"),
          "to_quality" to (pair.to.quality ?: "account-default"),
        ),
      )
    }
    if (pair.aBoostMillibels != pair.bBoostMillibels) {
      // the LoudnessEnhancer boost is per session and switches abruptly; mid-song that is audible
      return declinePlan(
        pair,
        planFailure(
          "dj-loudness-boost-differs",
          "loudness boosts differ: A ${pair.aBoostMillibels} mB, B ${pair.bBoostMillibels} mB",
          "a_boost_mb" to pair.aBoostMillibels,
          "b_boost_mb" to pair.bBoostMillibels,
        ),
      )
    }
    val (origin, cookie) = session
    val gen = generation
    planState = PlanState.Fetching
    io.execute {
      val outcome: Result<PlanState> = try {
        val url = String.format(
          Locale.ROOT,
          "%s/api/dj/transition?from_id=%s&to_id=%s&a_gain=%.3f&b_gain=%.3f",
          origin, pair.from.trackId, pair.to.trackId, pair.aGainMilli / 1000.0, pair.bGainMilli / 1000.0,
        ) + (pair.from.quality?.let { "&quality=$it" } ?: "")
        Result.success(
          when (val response = LoggeRythmDjPlanResponse.parse(httpGetString(url, cookie))) {
            is LoggeRythmDjPlanResponse.Pending ->
              PlanState.RetryAt(SystemClock.elapsedRealtime() + response.retryAfterMs)
            is LoggeRythmDjPlanResponse.Crossfade -> {
              Log.i(TAG, "DJ transition ${describe(pair)}: crossfade (${response.reason}: ${response.detail})")
              PlanState.Declined(response.reason)
            }
            is LoggeRythmDjPlanResponse.Beatmatch -> {
              val file = try {
                downloadClip(origin, cookie, response.clip.id)
              } catch (error: Exception) {
                throw ClipDownloadException(error)
              }
              Log.i(TAG, "DJ transition ${describe(pair)}: beatmatch (${response.detail})")
              PlanState.Ready(response.clip, file)
            }
          },
        )
      } catch (error: Exception) {
        Result.failure(error)
      }
      mainHandler.post {
        if (released || gen != generation) return@post
        outcome.fold(
          onSuccess = { planState = it },
          onFailure = { error ->
            Log.e(TAG, "DJ transition plan for ${describe(pair)} failed: ${error.message}", error)
            declinePlan(pair, planErrorFailure(error))
            // retried in a minute; the record above happens once per transition occurrence
            planState = PlanState.RetryAt(SystemClock.elapsedRealtime() + ERROR_RETRY_MS)
          },
        )
        scheduleMonitor()
      }
    }
  }

  private fun planErrorFailure(error: Throwable): LoggeRythmDjHandoff.Failure {
    val message = error.message ?: error.javaClass.name
    return when {
      error is ClipDownloadException -> {
        val cause = error.cause ?: error
        planFailure(
          "dj-clip-download-failed",
          message,
          "error_class" to className(cause),
          "http_status" to (cause as? PlanHttpException)?.status,
        )
      }
      (error is IllegalStateException || error is IllegalArgumentException) &&
        (message.startsWith("dj-plan-") || message.startsWith("dj-clip-")) ->
        planFailure("dj-plan-invalid", message, "error" to message.lineSequence().first().take(160))
      else -> planFailure(
        "dj-plan-fetch-failed",
        message,
        "error_class" to className(error),
        "http_status" to (error as? PlanHttpException)?.status,
      )
    }
  }

  private fun httpGetString(url: String, cookie: String): String {
    val request = Request.Builder().url(url).header("Accept", "application/json").header("Cookie", cookie).get().build()
    httpClient.newCall(request).execute().use { response ->
      val body = response.body?.string() ?: throw PlanHttpException(response.code, "dj-plan-empty-body:${response.code}")
      if (response.code != 200) throw PlanHttpException(response.code, "dj-plan-http-${response.code}: ${body.take(300)}")
      return body
    }
  }

  private fun downloadClip(origin: String, cookie: String, clipId: String): File {
    val dir = File(context.cacheDir, "dj-clips").apply { mkdirs() }
    val target = File(dir, "$clipId.flac")
    if (target.isFile && target.length() > 0) return target
    val request = Request.Builder().url("$origin/api/dj/clips/$clipId").header("Cookie", cookie).get().build()
    httpClient.newCall(request).execute().use { response ->
      if (response.code != 200) throw PlanHttpException(response.code, "dj-clip-http-${response.code}")
      val body = response.body ?: throw IOException("dj-clip-empty-body")
      val tmp = File(dir, "$clipId.part")
      tmp.outputStream().use { out -> body.byteStream().use { it.copyTo(out) } }
      if (tmp.length() == 0L) throw IOException("dj-clip-empty")
      if (!tmp.renameTo(target)) throw IOException("dj-clip-rename-failed")
    }
    dir.listFiles()?.filter { it.isFile && it != target }
      ?.sortedByDescending { it.lastModified() }
      ?.drop(MAX_CACHED_CLIPS)
      ?.forEach { if (!it.delete()) Log.w(TAG, "Could not prune DJ clip ${it.name}") }
    return target
  }

  // ------------------------------------------------------------------ monitor (100 ms)

  private fun tick() {
    run?.let { r ->
      guarded(r) { monitorRun(r) }
      return
    }
    if (!enabled || !primaryPlayer.isPlaying) return
    val pair = currentPair()
    if (pair == null) {
      if (planPair != null) clearPlan()
      return
    }
    if (pair != planPair) {
      clearPlan()
      planPair = pair
      fetchPlan(pair)
      return
    }
    when (val state = planState) {
      is PlanState.RetryAt -> if (SystemClock.elapsedRealtime() >= state.elapsedMs) fetchPlan(pair)
      is PlanState.Ready -> maybeStart(pair, state)
      else -> Unit
    }
  }

  private fun monitorRun(r: Run) {
    if (r.finishing) return
    // a dead mixer fires no step, marker or cut callback again: end the run under its real cause
    r.handoff.mixerFailure()?.let { return fail(r, it) }
    val onA = primaryOnA(r)
    when {
      isSleepFading() -> abortForSleepFade()
      onA && sleepsAfterCurrentItem() -> {
        // A must end naturally so the sleep timer sees its auto transition
        planState = PlanState.Declined("sleep-after-current-item")
        if (!r.handoff.committed) {
          Log.i(TAG, "DJ ${describe(r.pair)}: sleep after the current item; regular transition instead")
          abortRun("sleep-after-current-item", LoggeRythmDjHandoff.AbortKind.JUMP, isFailure = false)
        } else {
          Log.i(TAG, "DJ ${describe(r.pair)}: sleep after the current item; handing the sound back to A")
          cutToPrimary(r)
        }
      }
      else -> mirrorDucking(r)
    }
  }

  private fun maybeStart(pair: DjPair, ready: PlanState.Ready) {
    val clip = ready.clip
    val timeline = timelineFor(pair, clip) ?: return
    val rate = timeline.sampleRate.toLong()
    fun f(ms: Long): Long = timeline.frames(ms)
    // approximate A clip position, only a trigger: the handoff works on mixer frames
    val skew = (aTimingCheck(clip) as? TimingCheck.Ok)?.timing?.skewFrames ?: 0L
    val cNow = Math.floorDiv(primaryPlayer.currentPosition * rate, 1000L) + skew - timeline.aStart
    val latestStart = timeline.latestJoinIn - f(MIN_REHEARSAL_MS)
    if (cNow > latestStart) {
      val transient = notReady?.takeIf { it.first == clip.id }?.second
      declinePlan(
        pair,
        transient ?: planFailure(
          "dj-start-too-late",
          "A plays clip frame $cNow, later than $latestStart (latest join-in ${timeline.latestJoinIn} - rehearsal)",
          "late_frames" to (cNow - latestStart),
          "sample_rate" to timeline.sampleRate,
        ),
      )
      return
    }
    if (cNow < timeline.deckStart - f(DECK_PREPARE_LEAD_MS)) return
    if (isCrossfadeActive()) {
      // the crossfade started while the plan was still pending; it owns this transition now
      return declinePlan(pair, planFailure("dj-crossfade-already-running", "the crossfade started before the DJ run"))
    }
    val d = ensureDeck()
    if (deckPreparedFor != clip.id) {
      prepareDeck(d, ready.file, clip.id, timeline, maxOf(timeline.deckStart, cNow + f(DECK_PREROLL_LEAD_MS)))
      deckReprepared = false
    }
    d.playerError?.let { error ->
      declineDeckError(pair, error)
      return
    }
    val deckReady = d.playbackState == Player.STATE_READY
    if (deckReady && cNow > deckPreparedAt + f(DECK_LATE_MS)) {
      // A ran far past the pre-roll (e.g. a user seek): prepare once more ahead of A
      if (!deckReprepared) {
        Log.i(TAG, "DJ ${describe(pair)}: A at clip frame $cNow ran past the pre-roll at $deckPreparedAt; preparing again")
        prepareDeck(d, ready.file, clip.id, timeline, cNow + f(DECK_PREROLL_LEAD_MS))
        deckReprepared = true
        return
      }
      return declinePlan(
        pair,
        planFailure("dj-deck-late", "A at clip frame $cNow ran past the second pre-roll at $deckPreparedAt"),
      )
    }
    if (cNow < deckPreparedAt - f(ARM_LEAD_MS)) return
    if (!deckReady) {
      if (cNow > deckPreparedAt + f(DECK_LATE_MS)) {
        declinePlan(
          pair,
          planFailure("dj-deck-not-ready", "the clip deck was not ready (state ${d.playbackState}) when A reached clip frame $cNow"),
        )
      }
      return
    }
    arm(pair, clip, timeline, d, cNow)
  }

  /** Built once per clip; an invalid clip is declined (not retryable). */
  private fun timelineFor(pair: DjPair, clip: LoggeRythmDjClip): LoggeRythmDjTimeline? {
    timelineCache?.takeIf { it.clipId == clip.id }?.let { return it }
    return try {
      LoggeRythmDjTimeline.of(clip, JOIN_RAMP_MS).also { timelineCache = it }
    } catch (invalid: LoggeRythmDjTimeline.Invalid) {
      declinePlan(pair, planFailure("dj-clip-timeline-invalid", invalid.message ?: invalid.what, "what" to invalid.what))
      null
    }
  }

  private fun prepareDeck(d: ExoPlayer, file: File, clipId: String, timeline: LoggeRythmDjTimeline, startFrame: Long) {
    d.stop()
    d.clearMediaItems()
    d.playbackParameters = PlaybackParameters.DEFAULT
    // base gain only; the mixer's transition gain mutes the deck from the arm on
    d.volume = 1f
    d.setMediaItem(MediaItem.fromUri(Uri.fromFile(file)), Math.floorDiv(startFrame * 1000L, timeline.sampleRate.toLong()))
    d.prepare()
    deckPreparedFor = clipId
    deckPreparedAt = startFrame
  }

  private fun declineDeckError(pair: DjPair, error: PlaybackException) {
    Log.e(TAG, "DJ transition ${describe(pair)}: the clip deck failed to prepare", error)
    val mixerFailure = deckAudio?.channelProvider?.lastFailure
    declinePlan(
      pair,
      if (mixerFailure?.code == "mixer-rate-mismatch") {
        planFailure(
          "dj-rate-mismatch",
          "the clip deck's rate does not match the running mix (${mixerFailure.message})",
          "channel_rate" to mixerFailure.detail["channel_rate"],
          "mix_rate" to mixerFailure.detail["mix_rate"],
        )
      } else {
        planFailure(
          "dj-deck-prepare-failed",
          error.message ?: error.errorCodeName,
          "error_code" to error.errorCode,
          "error_name" to error.errorCodeName,
        )
      },
    )
  }

  /** The arm checks (§6.1 item 6), then the handoff's own (§6.2). */
  private fun arm(pair: DjPair, clip: LoggeRythmDjClip, timeline: LoggeRythmDjTimeline, d: ExoPlayer, cNow: Long) {
    if (primaryPlayer.audioSessionId != audioSessionId) {
      return declinePlan(
        pair,
        planFailure(
          "dj-session-changed",
          "the primary plays on session ${primaryPlayer.audioSessionId}, the mixer on $audioSessionId",
          "player_session" to primaryPlayer.audioSessionId,
          "mixer_session" to audioSessionId,
        ),
      )
    }
    if (sleepsAfterCurrentItem()) return verdict(pair, "sleep-after-current-item")
    val aTiming = when (val check = aTimingCheck(clip)) {
      is TimingCheck.Rejected -> return declinePlan(pair, check.failure)
      is TimingCheck.Ok -> check.timing
    }
    val audio = checkNotNull(deckAudio) { "DJ deck exists without its mixer channel" }
    val gen = ++generation
    val handoff = LoggeRythmDjHandoff(
      mixerCore,
      primaryLane,
      audio.lane(),
      timeline,
      markerSink = { marker -> post(gen) { run?.let { r -> guarded(r) { onMarker(r, marker) } } } },
    )
    val armed = try {
      handoff.arm(aTiming)
    } catch (failed: LoggeRythmMixerFailedException) {
      Log.e(TAG, "DJ ${describe(pair)}: the mixer failed while arming", failed)
      handoff.abort(LoggeRythmDjHandoff.AbortKind.JUMP)
      handoff.close()
      return declinePlan(pair, planFailure("dj-mixer-failed", failed.message ?: "the mixer failed internally"))
    }
    when (armed) {
      is LoggeRythmDjHandoff.Arm.NotReady -> {
        // transient (no output yet, primary not feeding or not mapped): retried on the next tick
        Log.i(TAG, "DJ ${describe(pair)} not ready to arm [${armed.failure.code}]: ${armed.failure.message}")
        notReady = clip.id to armed.failure
        handoff.close()
      }
      is LoggeRythmDjHandoff.Arm.Declined -> {
        handoff.close()
        declinePlan(pair, armed.failure)
      }
      is LoggeRythmDjHandoff.Arm.Armed -> {
        notReady = null
        duckMirror.reset(primaryPlayer.volume, primaryAudio.channelProvider.channel.baseGainTarget())
        d.volume = duckMirror.factor
        d.play()
        selfSeeks.clear()
        val r = Run(gen, pair, clip, timeline, d, handoff)
        run = r
        // the mixer may fail on its thread right after the arm: scheduleStep then throws, and that
        // must end the run as dj-mixer-failed instead of escaping the monitor (§6.4)
        guarded(r) {
          val rate = timeline.sampleRate.toLong()
          // safety nets only (the handoff's clip-frame deadlines are the real ones); x2 covers a slow
          // audio clock, and steps stop whenever the mixer stops
          val aDeadlineMs = 2 * maxOf(0L, timeline.latestJoinIn - cNow) * 1000L / rate + A_DEADLINE_SLACK_MS
          val runDeadlineMs = 2 * maxOf(0L, timeline.duration - cNow) * 1000L / rate + RUN_DEADLINE_SLACK_MS
          postDeadline(r, aDeadlineMs) { if (!r.finishing && !r.handoff.committed) fail(r, r.handoff.timeoutFailure()) }
          postDeadline(r, runDeadlineMs) { if (!r.finishing) fail(r, r.handoff.timeoutFailure()) }
          scheduleStep(r)
          Log.i(
            TAG,
            "DJ transition ${describe(pair)} armed at ${armed.sampleRate} Hz (A clip frame ~$cNow, " +
              "A skew ${aTiming.skewFrames}, ${aTiming.mime}, trimmed ${aTiming.trimmed})",
          )
        }
      }
    }
  }

  // ------------------------------------------------------------------ source timing (§4.4)

  private fun windowUid(index: Int): Any? {
    val timeline = primaryPlayer.currentTimeline
    if (index !in 0 until timeline.windowCount) return null
    return timeline.getWindow(index, scratchWindow).uid
  }

  private fun eventWindowUid(eventTime: AnalyticsListener.EventTime, what: String): Any? {
    if (eventTime.timeline.isEmpty || eventTime.windowIndex !in 0 until eventTime.timeline.windowCount) {
      // nothing can be attributed; a run that needs it fails loudly (unverified timing / B format unknown)
      Log.e(TAG, "Primary $what reported for window ${eventTime.windowIndex} outside its timeline; not attributed")
      return null
    }
    return eventTime.timeline.getWindow(eventTime.windowIndex, Timeline.Window()).uid
  }

  private fun seenAt(index: Int): SourceSeen? = windowUid(index)?.let { sourcesSeen[it] }

  private fun rateMismatch(clip: LoggeRythmDjClip, primaryRate: Int?, what: String): LoggeRythmDjHandoff.Failure? {
    val mix = mixerCore.mixSampleRate()
    val rates = listOfNotNull(clip.sampleRate, clip.aSampleRate, clip.bSampleRate, primaryRate, mix)
    if (rates.distinct().size == 1) return null
    return planFailure(
      "dj-rate-mismatch",
      "$what: clip ${clip.sampleRate} Hz, A ${clip.aSampleRate} Hz, B ${clip.bSampleRate} Hz, primary ${primaryRate ?: "-"} Hz, mix ${mix ?: "-"} Hz",
      "clip_rate" to clip.sampleRate,
      "a_rate" to clip.aSampleRate,
      "b_rate" to clip.bSampleRate,
      "primary_rate" to primaryRate,
      "mix_rate" to mix,
    )
  }

  /** A's timing from the latest format/decoder the primary reported for its current window. */
  private fun aTimingCheck(clip: LoggeRythmDjClip): TimingCheck {
    val seen = seenAt(primaryPlayer.currentMediaItemIndex)
    val format = seen?.format
    val decoder = seen?.decoder
    val mime = format?.sampleMimeType
    if (
      decoder == null || decoder !in LoggeRythmDjDecoderOffset.VERIFIED_DECODERS || format == null || mime == null ||
      (mime != MimeTypes.AUDIO_MPEG && mime != MimeTypes.AUDIO_FLAC) || format.sampleRate <= 0
    ) {
      return TimingCheck.Rejected(
        planFailure(
          "dj-unverified-primary-timing",
          "A's decoder/format has no verified delay handling (decoder ${decoder ?: "unknown"}, mime ${mime ?: "unknown"}, " +
            "rate ${format?.sampleRate ?: "unknown"})",
          "side" to "a",
          "decoder" to (decoder ?: "unknown"),
          "mime" to (mime ?: "unknown"),
        ),
      )
    }
    if (mime != clip.aMime) {
      // e.g. the player still plays a cached MP3 after the account switched to lossless
      return TimingCheck.Rejected(
        planFailure(
          "dj-source-codec-mismatch",
          "the server analysed A as ${clip.aMime}, the primary plays $mime",
          "side" to "a",
          "expected_mime" to clip.aMime,
          "playing_mime" to mime,
        ),
      )
    }
    rateMismatch(clip, format.sampleRate, "A")?.let { return TimingCheck.Rejected(it) }
    val delay = if (format.encoderDelay == Format.NO_VALUE) 0 else format.encoderDelay
    return TimingCheck.Ok(LoggeRythmDjSourceTiming.of(mime, format.sampleRate, delay, trim.trimmed, decoder, clip.aStartSkipS))
  }

  /** After the self-seek: B's format from the primary's reports for B's window, or the failure. */
  private fun offerBTiming(r: Run): LoggeRythmDjHandoff.Failure? {
    val seen = seenAt(r.pair.toIndex) ?: return null
    val format = seen.format ?: return null
    val mime = format.sampleMimeType
    if (mime == null || mime != r.clip.bMime) {
      return r.handoff.failExternally(
        "dj-source-codec-mismatch",
        "the server analysed B as ${r.clip.bMime}, the primary plays ${mime ?: "unknown"}",
        "side" to "b",
        "expected_mime" to r.clip.bMime,
        "playing_mime" to (mime ?: "unknown"),
      )
    }
    val decoder = seen.decoder
    if (decoder == null || decoder !in LoggeRythmDjDecoderOffset.VERIFIED_DECODERS) {
      return r.handoff.failExternally(
        "dj-unverified-primary-timing",
        "B's decoder ${decoder ?: "unknown"} has no verified delay handling",
        "side" to "b",
        "decoder" to (decoder ?: "unknown"),
        "mime" to mime,
      )
    }
    if (format.sampleRate != r.timeline.sampleRate) {
      return r.handoff.failExternally(
        "dj-rate-mismatch",
        "the primary plays B at ${format.sampleRate} Hz, the clip runs at ${r.timeline.sampleRate} Hz",
        "clip_rate" to r.clip.sampleRate,
        "a_rate" to r.clip.aSampleRate,
        "b_rate" to r.clip.bSampleRate,
        "primary_rate" to format.sampleRate,
        "mix_rate" to mixerCore.mixSampleRate(),
      )
    }
    val delay = if (format.encoderDelay == Format.NO_VALUE) 0 else format.encoderDelay
    val timing = LoggeRythmDjSourceTiming.of(mime, format.sampleRate, delay, trim.trimmed, decoder, r.clip.bStartSkipS)
    Log.i(TAG, "DJ ${describe(r.pair)}: B timing $mime, delay $delay, trimmed ${timing.trimmed}, skew ${timing.skewFrames}")
    r.handoff.setBTiming(timing)
    return null
  }

  // ------------------------------------------------------------------ run (mixer-driven steps)

  /** Runs [onStep] (or [block]) on main once ~10 ms more audio was mixed. */
  private fun scheduleStep(r: Run, block: () -> Unit = { onStep(r) }) {
    val frame = mixerCore.nextMixerFrame() + r.timeline.sampleRate.toLong() * STEP_MS / 1000L
    mixerCore.scheduleCallbackAtOrAfter(frame) { post(r.generation) { guarded(r) { block() } } }
  }

  /**
   * Every entry into a run goes through here: a failed mixer ends it with `dj-mixer-failed`, any
   * other runtime error with `dj-step-error` (logged with its stack). Playback always continues.
   */
  private inline fun guarded(r: Run, block: () -> Unit) {
    try {
      block()
    } catch (failed: LoggeRythmMixerFailedException) {
      onRunError(r, "dj-mixer-failed", failed)
    } catch (error: RuntimeException) {
      onRunError(r, "dj-step-error", error)
    }
  }

  private fun onRunError(r: Run, code: String, error: RuntimeException) {
    Log.e(TAG, "DJ ${describe(r.pair)} [$code] in ${stage(r)}: ${error.message}", error)
    // an error after the run ended is a bug in this controller: never hide it
    if (run !== r) throw IllegalStateException("DJ run ${describe(r.pair)} hit $code after it ended", error)
    if (r.finishing) {
      endWithForcedCut(r, if (code == "dj-mixer-failed") "mixer-failed" else "step-error")
      return
    }
    val failure = if (code == "dj-mixer-failed") {
      r.handoff.failExternally(code, error.message ?: "the mixer failed internally")
    } else {
      r.handoff.failExternally(code, error.message ?: error.javaClass.name, "error" to className(error))
    }
    fail(r, failure)
  }

  private fun onStep(r: Run) {
    if (run !== r || r.finishing) return
    if (primaryPlayer.playbackParameters != PlaybackParameters.DEFAULT || primaryPlayer.skipSilenceEnabled) {
      // skip silence has no player event; the exact frame mapping no longer holds
      return abortRun("playback-parameters-changed", LoggeRythmDjHandoff.AbortKind.JUMP, isFailure = false)
    }
    mirrorDucking(r)
    r.handoff.setExpectedPrimaryGain(r.pair.bGainMilli / 1000f * duckMirror.factor)
    if (r.handoff.needsBTiming) {
      offerBTiming(r)?.let { return fail(r, it) }
    }
    val step = r.handoff.step()
    recordNotices(r)
    handleStep(r, step, chain = true)
  }

  /** [chain]: a step callback produced [step], so a Wait schedules the next one (one chain per run). */
  private fun handleStep(r: Run, step: LoggeRythmDjHandoff.Step, chain: Boolean) {
    if (run !== r || r.finishing) return
    when (step) {
      LoggeRythmDjHandoff.Step.Wait -> if (chain) scheduleStep(r)
      is LoggeRythmDjHandoff.Step.Measure -> {
        measure(r, step.snapshot)
        // steps go on while the measurement runs (corrections, deadlines); only a new one waits
        if (chain) scheduleStep(r)
      }
      is LoggeRythmDjHandoff.Step.SeekPrimary -> seekPrimary(r, step.positionMs, chain)
      is LoggeRythmDjHandoff.Step.Done -> finishRun(r, step.detail)
      is LoggeRythmDjHandoff.Step.Failed -> fail(r, step.failure)
    }
  }

  private fun measure(r: Run, snapshot: LoggeRythmDjHandoff.Snapshot) {
    alignExecutor.execute {
      val result = try {
        LoggeRythmDjHandoff.measure(snapshot)
      } catch (error: RuntimeException) {
        Log.e(TAG, "DJ alignment measurement failed", error)
        post(r.generation) {
          if (run === r && !r.finishing) {
            guarded(r) {
              fail(r, r.handoff.failExternally("dj-align-error", error.message ?: error.javaClass.name, "error" to className(error)))
            }
          }
        }
        return@execute
      }
      post(r.generation) {
        if (run === r && !r.finishing) {
          guarded(r) {
            val step = r.handoff.onMeasured(snapshot, result)
            recordNotices(r)
            handleStep(r, step, chain = false)
          }
        }
      }
    }
  }

  private fun seekPrimary(r: Run, positionMs: Long, chain: Boolean) {
    if (!targetStillAt(r.pair)) {
      // no seek was issued: the primary still plays A, so the hand-back cuts on side A (stage clip)
      r.handoff.seekNotIssued()
      return fail(r, r.handoff.failExternally("dj-target-moved", "B is no longer at queue index ${r.pair.toIndex}"))
    }
    // also right when A already ended under the clip: B is then the current item at toIndex
    Log.i(TAG, "DJ ${describe(r.pair)}: muted primary seeks into B at $positionMs ms")
    selfSeeks.expect(r.pair.toIndex, positionMs)
    primaryPlayer.seekTo(r.pair.toIndex, positionMs)
    if (chain && run === r && !r.finishing) scheduleStep(r)
  }

  private fun onMarker(r: Run, marker: LoggeRythmDjHandoff.Marker) {
    if (r.finishing) return
    r.handoff.onMarker(marker)
    recordNotices(r)
  }

  private fun finishRun(r: Run, detail: Map<String, Any?>) {
    endRun(r)
    clearPlan()
    Log.i(TAG, "DJ transition ${describe(r.pair)} completed on mixer frames: $detail")
  }

  /**
   * A failure is recorded once and never left silent. Before the join-in committed the muted deck
   * goes away (A was never touched; the regular transition may take over). After it the sound moves
   * back to the primary: aligned while the deck still plays unstretched A or once the primary
   * carries B, else a short cut.
   */
  private fun fail(r: Run, failure: LoggeRythmDjHandoff.Failure) {
    if (run !== r || r.finishing) return
    if (!r.failureRecorded) {
      r.failureRecorded = true
      record(r.pair, failure, stage(r))
    }
    if (!r.handoff.committed) {
      r.handoff.abort(LoggeRythmDjHandoff.AbortKind.JUMP)
      endRun(r)
      planState = PlanState.Declined(failure.code, retryable = failure.code in RETRYABLE)
      return
    }
    planState = PlanState.Declined(failure.code)
    cutToPrimary(r)
  }

  /** After the join-in: moves the sound from the deck back to the primary (FINISHING), bounded in time. */
  private fun cutToPrimary(r: Run) {
    r.finishing = true
    clearDeadlines(r)
    postDeadline(r, CUT_TIMEOUT_MS) { endWithForcedCut(r, "cut-timeout") }
    handleCut(r, r.handoff.handBack { post(r.generation) { guarded(r) { onCutEnd(r) } } })
  }

  private fun handleCut(r: Run, cut: LoggeRythmDjHandoff.Cut) {
    when (cut) {
      is LoggeRythmDjHandoff.Cut.Scheduled -> Unit // onCutEnd fires at its end frame
      LoggeRythmDjHandoff.Cut.Waiting -> scheduleStep(r) { pollCut(r) }
      is LoggeRythmDjHandoff.Cut.Unmuted -> {
        recordUnalignedCut(r, cut.why)
        endRun(r)
      }
    }
  }

  private fun pollCut(r: Run) {
    if (run !== r || !r.finishing) return
    handleCut(r, r.handoff.cutStep { post(r.generation) { guarded(r) { onCutEnd(r) } } })
  }

  private fun endWithForcedCut(r: Run, why: String) {
    if (run !== r) return
    r.handoff.forceCut(why)
    recordUnalignedCut(r, why)
    endRun(r)
  }

  private fun recordUnalignedCut(r: Run, why: String) {
    record(
      r.pair,
      LoggeRythmDjHandoff.Failure(
        "dj-cut-unaligned",
        "the primary was unmuted without aligning it to the deck ($why)",
        r.handoff.summary() + mapOf("why" to why, "side" to r.handoff.handBackSide.name.lowercase()),
      ),
      STAGE_FINISHING,
    )
  }

  private fun onCutEnd(r: Run) {
    if (run !== r) return
    r.handoff.finishCut()?.let { failureCode ->
      record(
        r.pair,
        LoggeRythmDjHandoff.Failure(
          "dj-fallback-ramp-failed",
          "the hand-back ramp to the primary failed ($failureCode); primary unmuted directly",
          r.handoff.summary() + ("mixer_failure" to failureCode),
        ),
        STAGE_FINISHING,
      )
    }
    endRun(r)
  }

  /**
   * Ends the run for [reason] (user actions, state changes). [isFailure] reasons are recorded as
   * `dj-aborted-<reason>`, a dead mixer as `dj-mixer-failed`; a run that already recorded its
   * failure (it is handing back) records no second one. A pause that cannot keep the listener's
   * place adds `dj-pause-unaligned`.
   */
  private fun abortRun(reason: String, kind: LoggeRythmDjHandoff.AbortKind, isFailure: Boolean) {
    val r = run ?: return
    val stage = stage(r)
    val failure = r.handoff.abortFailure(reason, isFailure, alreadyRecorded = r.failureRecorded)
    if (failure != null) {
      r.failureRecorded = true
      record(r.pair, failure, stage)
      if (failure.code == "dj-mixer-failed") planState = PlanState.Declined(failure.code)
    } else if (r.failureRecorded) {
      Log.w(TAG, "DJ ${describe(r.pair)}: $reason ends the hand-back of the already recorded failure (stage $stage)")
    }
    val result = r.handoff.abort(kind)
    endRun(r)
    if (!result.aligned) {
      record(
        r.pair,
        LoggeRythmDjHandoff.Failure(
          "dj-pause-unaligned",
          "the DJ run ended ($reason) without keeping the listener's place (${result.why})",
          r.handoff.summary() + mapOf("why" to result.why, "reason" to reason),
        ),
        stage,
      )
    }
    if (planState !is PlanState.Declined) clearPlan()
    Log.i(TAG, "DJ transition ${describe(r.pair)} ended in $stage ($reason)")
  }

  private fun endRun(r: Run) {
    clearDeadlines(r)
    r.handoff.close()
    if (run === r) run = null
    selfSeeks.clear()
    stopDeck()
    scheduleMonitor()
  }

  private fun recordNotices(r: Run) {
    r.handoff.takeNotices().forEach { notice -> record(r.pair, notice, stage(r), notice = true) }
  }

  private fun mirrorDucking(r: Run) {
    val factor = duckMirror.observe(primaryPlayer.volume, primaryAudio.channelProvider.channel.baseGainTarget()) ?: return
    r.deck.volume = factor
  }

  /** A -> B is still the transition the primary is in (index, media id, next item, repeat mode). */
  private fun pairIntact(r: Run): Boolean {
    val current = primaryPlayer.currentMediaItemIndex
    val currentId = primaryPlayer.currentMediaItem?.mediaId
    val onB = current == r.pair.toIndex && currentId == r.pair.toMediaId
    if (!targetStillAt(r.pair)) return false
    return if (primaryOnAPhase(r)) {
      val onA = current == r.pair.fromIndex && currentId == r.pair.fromMediaId &&
        primaryPlayer.nextMediaItemIndex == r.pair.toIndex && primaryPlayer.repeatMode != Player.REPEAT_MODE_ONE
      // A may end on its own under the clip; the planned seek into B still follows
      onA || (r.handoff.committed && onB)
    } else {
      onB
    }
  }

  private fun primaryOnAPhase(r: Run): Boolean = r.handoff.lastActivePhase in A_PHASES

  private fun primaryOnA(r: Run): Boolean =
    primaryOnAPhase(r) && primaryPlayer.currentMediaItemIndex == r.pair.fromIndex &&
      primaryPlayer.currentMediaItem?.mediaId == r.pair.fromMediaId

  private fun stage(r: Run): String =
    if (r.finishing) {
      STAGE_FINISHING
    } else {
      when (r.handoff.lastActivePhase) {
        LoggeRythmDjHandoff.Phase.ALIGN_A -> "align-a"
        LoggeRythmDjHandoff.Phase.JOIN_IN -> "join-in"
        LoggeRythmDjHandoff.Phase.CLIP -> "clip"
        LoggeRythmDjHandoff.Phase.SEEKING -> "seeking"
        LoggeRythmDjHandoff.Phase.ALIGN_B -> "align-b"
        LoggeRythmDjHandoff.Phase.JOIN_OUT, LoggeRythmDjHandoff.Phase.DONE -> "join-out"
        else -> STAGE_PLAN
      }
    }

  private fun postDeadline(r: Run, delayMs: Long, block: () -> Unit) {
    val runnable = Runnable { if (!released && run === r) guarded(r) { block() } }
    r.deadlines += runnable
    mainHandler.postDelayed(runnable, delayMs)
  }

  private fun clearDeadlines(r: Run) {
    r.deadlines.forEach(mainHandler::removeCallbacks)
    r.deadlines.clear()
  }

  /** The deck failed (e.g. its rate differs from the running mix, which is never resampled). */
  private fun onDeckError(error: PlaybackException) {
    val r = run
    if (r == null) {
      val pair = planPair
      if (pair == null) {
        // a deck is only prepared for a planned pair; this is a bug, say so loudly
        Log.e(TAG, "DJ clip deck failed without a planned pair", error)
        diagnostics.record(
          LoggeRythmDiagnosticsKind.DJ,
          "dj-deck-prepare-failed",
          mapOf("error_code" to error.errorCode, "error_name" to error.errorCodeName, "stage" to STAGE_PLAN),
          mixerStats = mixerStats(),
        )
        stopDeck()
        return
      }
      declineDeckError(pair, error)
      return
    }
    Log.e(TAG, "DJ ${describe(r.pair)}: the clip deck failed", error)
    guarded(r) {
      if (r.finishing) {
        // the cut is under way; it no longer needs the deck
        endWithForcedCut(r, "deck-error")
        return@guarded
      }
      val mixerFailure = deckAudio?.channelProvider?.lastFailure
      // a dead mixer fails every write; the deck's write error is its symptom, not the cause
      val failure = r.handoff.mixerFailure("error_code" to error.errorCode, "error_name" to error.errorCodeName)
        ?: if (mixerFailure?.code == "mixer-rate-mismatch") {
          r.handoff.failExternally(
            "dj-rate-mismatch",
            "the clip deck's rate does not match the running mix (${mixerFailure.message})",
            "clip_rate" to r.clip.sampleRate,
            "channel_rate" to mixerFailure.detail["channel_rate"],
            "mix_rate" to mixerFailure.detail["mix_rate"],
          )
        } else {
          // a provider failure's full detail is recorded by the mixer itself (kind mixer)
          r.handoff.failExternally(
            "dj-deck-error",
            error.message ?: error.errorCodeName,
            "error_code" to error.errorCode,
            "error_name" to error.errorCodeName,
            "mixer_failure" to mixerFailure?.code,
            "channel_rate" to mixerFailure?.detail?.get("channel_rate"),
            "mix_rate" to mixerFailure?.detail?.get("mix_rate"),
          )
        }
      fail(r, failure)
    }
  }

  private fun record(pair: DjPair, failure: LoggeRythmDjHandoff.Failure, stage: String, notice: Boolean = false) {
    val line = "DJ transition ${describe(pair)} [${failure.code}] in $stage: ${failure.message}"
    if (notice) Log.w(TAG, line) else Log.e(TAG, line)
    diagnostics.record(
      LoggeRythmDiagnosticsKind.DJ,
      failure.code,
      failure.detail + ("stage" to stage),
      fromTrackId = pair.from.trackId,
      toTrackId = pair.to.trackId,
      mixerStats = mixerStats(),
    )
  }

  private fun describe(pair: DjPair): String = "${pair.from.trackId}->${pair.to.trackId}"

  private fun className(error: Throwable): String =
    (error.javaClass.simpleName.ifEmpty { error.javaClass.name }).take(80)

  private fun targetStillAt(pair: DjPair): Boolean =
    pair.toIndex in 0 until primaryPlayer.mediaItemCount &&
      primaryPlayer.getMediaItemAt(pair.toIndex).mediaId == pair.toMediaId

  private fun ensureDeck(): ExoPlayer {
    deck?.let { return it }
    val audio = newDeckAudio()
    return ExoPlayer.Builder(context.applicationContext, audio.renderersFactory)
      // never request audio focus: the primary player keeps it
      .setAudioAttributes(audioAttributes, false)
      .build()
      .also { d ->
        d.setAudioSessionId(audioSessionId)
        d.addListener(deckListener)
        deckAudio = audio
        deck = d
      }
  }

  /** Stops the deck; the mixer declicks it if it is still audible next to the primary. */
  private fun stopDeck() {
    deck?.let { d ->
      d.pause()
      d.stop()
      d.clearMediaItems()
    }
    deckPreparedFor = null
  }

  private fun releaseDeck() {
    deck?.let { d ->
      d.removeListener(deckListener)
      d.release()
    }
    deck = null
    deckAudio = null
    deckPreparedFor = null
  }

  private fun post(gen: Int, block: () -> Unit) {
    mainHandler.post { if (!released && run?.generation == gen) block() }
  }

  private fun scheduleMonitor() {
    if (released || monitorScheduled) return
    if (!enabled && run == null) return
    if (run == null && !primaryPlayer.isPlaying) return
    monitorScheduled = true
    mainHandler.postDelayed(monitor, MONITOR_MS)
  }

  companion object {
    private const val TAG = "LoggeRythmDj"
    private const val STAGE_PLAN = "plan"
    private const val STAGE_FINISHING = "finishing"
    /** Planning, arming, sleep checks and the duck mirror; the run itself steps on mixer frames. */
    private const val MONITOR_MS = 100L
    /** Run steps fire every this many ms of mixed audio. */
    private const val STEP_MS = 10L
    private const val ERROR_RETRY_MS = 60_000L
    /** The deck is prepared once A is this close to the clip's deck start. */
    private const val DECK_PREPARE_LEAD_MS = 8_000L
    /** A late deck is pre-rolled this far ahead of A. */
    private const val DECK_PREROLL_LEAD_MS = 1_500L
    /** Arm this long before A reaches the deck's pre-roll (the deck is held until then). */
    private const val ARM_LEAD_MS = 400L
    /** A ran this far past the pre-roll: prepare again (once), or the deck is not ready. */
    private const val DECK_LATE_MS = 1_000L
    private val JOIN_RAMP_MS = LoggeRythmDjHandoff.Config().joinRampMs
    private val MIN_REHEARSAL_MS = LoggeRythmDjHandoff.Config().minRehearsalMs
    private const val A_DEADLINE_SLACK_MS = 2_000L
    private const val RUN_DEADLINE_SLACK_MS = 5_000L
    /** The hand-back cut may wait this long for the primary while the deck stays audible. */
    private const val CUT_TIMEOUT_MS = 1_500L
    private const val MAX_CACHED_CLIPS = 6
    private const val MAX_SOURCES_SEEN = 8

    private val A_PHASES = setOf(
      LoggeRythmDjHandoff.Phase.IDLE,
      LoggeRythmDjHandoff.Phase.ALIGN_A,
      LoggeRythmDjHandoff.Phase.JOIN_IN,
      LoggeRythmDjHandoff.Phase.CLIP,
    )

    /** Declines that depend on position or transient state: a user seek plans the pair again. */
    private val RETRYABLE = setOf(
      "dj-no-session-for-origin",
      "dj-start-too-late",
      "dj-crossfade-already-running",
      "dj-deck-not-ready",
      "dj-deck-late",
      "dj-unverified-primary-timing",
      "dj-mixer-no-output",
      "dj-primary-not-feeding",
      "dj-primary-unmapped",
      "dj-align-a-unconfirmed",
      "dj-join-in-too-late",
      "dj-align-a-timeout",
    )

    internal fun defaultHttpClient(): OkHttpClient = failClosedMediaHttpClient {
      connectTimeout(10, TimeUnit.SECONDS)
      readTimeout(30, TimeUnit.SECONDS)
      callTimeout(60, TimeUnit.SECONDS)
    }
  }
}
