package top.logge.loggerythm.player

import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.ReadableType
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import org.json.JSONObject

internal data class LoggeRythmCurrentItemSnapshot(
  val index: Int?,
  val mediaId: String?,
)

/** Canonical v1 current-item fields over Media3's index-0 empty-timeline sentinel. */
internal fun normalizedCurrentItemSnapshot(
  mediaItemCount: Int,
  reportedIndex: Int,
  reportedMediaId: String?,
): LoggeRythmCurrentItemSnapshot {
  if (mediaItemCount < 0) throw PlayerProtocolException("player-timeline-invalid")
  if (mediaItemCount == 0 || reportedMediaId == null) {
    return LoggeRythmCurrentItemSnapshot(index = null, mediaId = null)
  }
  if (reportedIndex !in 0 until mediaItemCount) {
    throw PlayerProtocolException("player-current-item-invalid")
  }
  return LoggeRythmCurrentItemSnapshot(reportedIndex, reportedMediaId)
}

/**
 * Applies a validated [PlayerCommand] to a Media3 [Player] (either the module's [MediaController]
 * or an in-process test [Player]). Incremental queue edits (`AddQueueItems`, `MoveQueueItem`,
 * `ReorderUpcomingItems`, `RemoveQueueItems`, `ReplaceQueueItem`, `SkipToIndex`, and
 * active-preserving `ReplaceQueue`)
 * mutate the Media3 timeline in place so the currently active track continues playing (or stays
 * paused at its exact position) with zero re-prepare, zero buffering, and zero discontinuity.
 */
internal fun applyPlayerCommand(
  active: Player,
  command: PlayerCommand,
  liveUrlOf: (MediaItem) -> String? = { it.localConfiguration?.uri?.toString() },
) {
  when (command) {
    is PlayerCommand.SetQueue -> {
      if (command.items.isEmpty()) {
        active.stop()
        active.clearMediaItems()
        LoggeRythmPlayerRuntime.clearQueueHeaders()
      } else {
        setControllerQueue(active, command.items, command.startIndex, command.startPositionMs)
      }
    }
    is PlayerCommand.ReplaceQueue -> {
      val currentCount = active.mediaItemCount
      val currentIndex = active.currentMediaItemIndex
      val currentLive = if (currentIndex in 0 until currentCount) {
        active.getMediaItemAt(currentIndex)
      } else {
        null
      }
      val targetActive = command.items[command.startIndex]
      val currentLiveUrl = currentLive?.let(liveUrlOf)
      val canPreserveActive = currentLive != null &&
        active.playbackState != Player.STATE_IDLE &&
        active.playerError == null &&
        currentLive.mediaId == targetActive.id &&
        currentLiveUrl == targetActive.url &&
        LoggeRythmPlayerRuntime.cookieFor(targetActive.url) == targetActive.cookie
      if (canPreserveActive) {
        val mediaItems = LoggeRythmPlayerRuntime.stageQueueReplacement(command.items)
        try {
          if (currentIndex + 1 < currentCount) {
            active.removeMediaItems(currentIndex + 1, currentCount)
          }
          if (currentIndex > 0) {
            active.removeMediaItems(0, currentIndex)
          }
          if (command.startIndex > 0) {
            active.addMediaItems(0, mediaItems.subList(0, command.startIndex))
          }
          if (command.startIndex + 1 < mediaItems.size) {
            active.addMediaItems(
              command.startIndex + 1,
              mediaItems.subList(command.startIndex + 1, mediaItems.size),
            )
          }
        } catch (error: Throwable) {
          LoggeRythmPlayerRuntime.unstageQueueItems(command.items)
          throw error
        }
        if (command.resume && !active.playWhenReady) {
          active.play()
        }
      } else {
        setControllerQueue(active, command.items, command.startIndex, command.startPositionMs)
        if (command.resume) {
          active.play()
        }
      }
    }
    is PlayerCommand.AddQueueItems -> {
      val currentCount = active.mediaItemCount
      if (command.index !in 0..currentCount) {
        throw PlayerProtocolException("queue-index-invalid")
      }
      val existingIds = (0 until currentCount).mapTo(mutableSetOf()) { index ->
        active.getMediaItemAt(index).mediaId
      }
      val mediaItems = LoggeRythmPlayerRuntime.stageAddedQueueItems(existingIds, command.items)
      try {
        active.addMediaItems(command.index, mediaItems)
      } catch (error: Throwable) {
        LoggeRythmPlayerRuntime.unstageQueueItems(command.items)
        throw error
      }
      if (currentCount == 0 && active.playbackState == Player.STATE_IDLE) {
        active.prepare()
      }
    }
    is PlayerCommand.MoveQueueItem -> {
      val currentCount = active.mediaItemCount
      if (command.fromIndex !in 0 until currentCount || command.toIndex !in 0 until currentCount) {
        throw PlayerProtocolException("move-index-invalid")
      }
      if (command.fromIndex != command.toIndex) {
        active.moveMediaItem(command.fromIndex, command.toIndex)
      }
    }
    is PlayerCommand.ReorderUpcomingItems -> {
      val currentCount = active.mediaItemCount
      val currentIndex = active.currentMediaItemIndex
      val liveIds = (0 until currentCount).map { index -> active.getMediaItemAt(index).mediaId }
      if (
        currentIndex !in liveIds.indices ||
        liveIds[currentIndex] != command.activeId ||
        liveIds.drop(currentIndex + 1) != command.expectedUpcomingIds
      ) {
        throw PlayerProtocolException("queue-reorder-stale")
      }
      if (command.upcomingIds != command.expectedUpcomingIds) {
        val sources = LoggeRythmPlayerRuntime.queueSources().associateBy(PlayerItemSpec::id)
        val firstUpcoming = currentIndex + 1
        val reordered = (liveIds.take(firstUpcoming) + command.upcomingIds).map { id ->
          sources[id] ?: throw PlayerProtocolException("player-source-sidecar-missing")
        }
        // A source swapped a moment ago (download finished, URL refreshed) may not have reached the
        // private sidecar yet; reordering from it now would bring the old URL back.
        for (index in firstUpcoming until currentCount) {
          val live = active.getMediaItemAt(index)
          val liveUrl = liveUrlOf(live) ?: continue
          if (liveUrl != sources.getValue(live.mediaId).url) {
            throw PlayerProtocolException("queue-reorder-stale")
          }
        }
        val mediaItems = LoggeRythmPlayerRuntime.stageQueueReplacement(reordered)
        try {
          // One Media3 command: the session resolves the items first and then swaps the range in
          // a single timeline change, so no listener ever sees a partly reordered queue.
          active.replaceMediaItems(
            firstUpcoming,
            currentCount,
            mediaItems.subList(firstUpcoming, mediaItems.size),
          )
        } catch (error: Throwable) {
          LoggeRythmPlayerRuntime.unstageQueueItems(reordered)
          throw error
        }
      }
    }
    is PlayerCommand.RemoveQueueItems -> {
      val currentCount = active.mediaItemCount
      if (
        command.fromIndex !in 0 until currentCount ||
        command.toIndex <= command.fromIndex ||
        command.toIndex > currentCount
      ) {
        throw PlayerProtocolException("remove-range-invalid")
      }
      if (command.fromIndex == 0 && command.toIndex == currentCount) {
        active.stop()
        active.clearMediaItems()
        LoggeRythmPlayerRuntime.clearQueueHeaders()
      } else {
        val activeIndex = active.currentMediaItemIndex
        val removingActive = activeIndex in command.fromIndex until command.toIndex
        val repeatMode = active.repeatMode
        active.removeMediaItems(command.fromIndex, command.toIndex)
        if (removingActive) {
          val remaining = active.mediaItemCount
          if (
            remaining > 0 &&
            command.fromIndex >= remaining &&
            repeatMode != Player.REPEAT_MODE_ALL
          ) {
            active.seekTo(remaining - 1, 0L)
          }
          if (active.playbackState == Player.STATE_IDLE && active.playerError != null) {
            active.prepare()
          }
        }
      }
    }
    is PlayerCommand.ReplaceQueueItem -> {
      val currentCount = active.mediaItemCount
      if (command.index !in 0 until currentCount) {
        throw PlayerProtocolException("replace-index-invalid")
      }
      val replacedId = active.getMediaItemAt(command.index).mediaId
      for (index in 0 until currentCount) {
        if (index != command.index && active.getMediaItemAt(index).mediaId == command.item.id) {
          throw PlayerProtocolException("queue-item-id-duplicate")
        }
      }
      val replacingActive = command.index == active.currentMediaItemIndex
      val mediaItem = LoggeRythmPlayerRuntime.stageReplacedQueueItem(replacedId, command.item)
      try {
        active.replaceMediaItem(command.index, mediaItem)
      } catch (error: Throwable) {
        LoggeRythmPlayerRuntime.unstageQueueItems(listOf(command.item))
        throw error
      }
      if (replacingActive && (active.playerError != null || active.playbackState == Player.STATE_IDLE)) {
        active.prepare()
      }
    }
    is PlayerCommand.SkipToIndex -> {
      if (command.index !in 0 until active.mediaItemCount) {
        throw PlayerProtocolException("skip-index-invalid")
      }
      active.seekTo(command.index, 0L)
      if (active.playbackState == Player.STATE_IDLE) {
        active.prepare()
      }
    }
    PlayerCommand.Play -> {
      if (
        LoggeRythmSessionClosePolicy.requiresPrepareBeforePlay(
          playbackState = active.playbackState,
          mediaItemCount = active.mediaItemCount,
        )
      ) {
        active.prepare()
      }
      active.play()
    }
    PlayerCommand.Pause -> active.pause()
    is PlayerCommand.SeekTo -> active.seekTo(command.positionMs)
    PlayerCommand.SkipToNext -> if (active.hasNextMediaItem()) active.seekToNextMediaItem()
    PlayerCommand.SkipToPrevious -> if (active.hasPreviousMediaItem()) active.seekToPreviousMediaItem()
    is PlayerCommand.SetRepeatMode -> active.repeatMode = when (command.mode) {
      "one" -> Player.REPEAT_MODE_ONE
      "all" -> Player.REPEAT_MODE_ALL
      else -> Player.REPEAT_MODE_OFF
    }
    PlayerCommand.Stop -> active.stop()
    PlayerCommand.ClearQueue -> {
      active.stop()
      active.clearMediaItems()
      LoggeRythmPlayerRuntime.clearQueueHeaders()
    }
    PlayerCommand.DisableGlobalShuffle,
    is PlayerCommand.SetAutoRadioEnabled,
    is PlayerCommand.SetQueuePersistenceState,
    is PlayerCommand.SetCommands,
    is PlayerCommand.SleepAfterTime,
    is PlayerCommand.SleepAfterMediaItemAtIndex,
    PlayerCommand.CancelSleepTimer -> Unit
    PlayerCommand.RefreshSnapshot -> Unit
  }
}

// setMediaItems returns before the service has applied the controller's timeline. Keep the
// live sources until the service observes the replacement, even on a full (non-splice) start.
private fun setControllerQueue(active: Player, items: List<PlayerItemSpec>, index: Int, positionMs: Long) {
  val mediaItems = LoggeRythmPlayerRuntime.stageQueueReplacement(items)
  try {
    active.setMediaItems(mediaItems, index, positionMs)
  } catch (error: Throwable) {
    LoggeRythmPlayerRuntime.unstageQueueItems(items)
    throw error
  }
  active.prepare()
}

@UnstableApi
class LoggeRythmPlayerModule(
  reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext), LifecycleEventListener {
  private val mainHandler = Handler(Looper.getMainLooper())

  /**
   * App-side queue edits that land while the service journals a track transition wait their turn
   * (FIFO, bounded, loud `playback-event-queue-commit-active` on timeout) instead of failing.
   * Main thread only; closed on [invalidate].
   */
  private val queueAdmission = LoggeRythmQueueCommitAdmission(
    isBlocked = { LoggeRythmPersistedServiceBridge.isQueueMutationBlocked() },
    postDelayed = { delayMs, task -> mainHandler.postDelayed(task, delayMs) },
    nowMs = SystemClock::elapsedRealtime,
    timeoutError = { PlayerProtocolException("playback-event-queue-commit-active") },
  )
  private val worker = Executors.newSingleThreadExecutor()
  private val artworkExecutor = Executors.newSingleThreadExecutor()
  private val invalidated = AtomicBoolean(false)
  private val cleanupInProgress = AtomicBoolean(false)
  private val listenerCount = AtomicInteger(0)
  /**
   * Bumped for every full snapshot built (events and command results). The 1 Hz progress
   * payload carries the latest value so JS can tell when the queue it holds is older than the
   * native one (for example a command result applied after a newer event) and re-read it.
   */
  private val snapshotRevision = AtomicLong(0L)
  private val deviceVolumeObserved = AtomicBoolean(false)
  private val privateRoots = listOf(
    reactContext.filesDir,
    reactContext.noBackupFilesDir,
    reactContext.cacheDir,
  )
  private val protocol = LoggeRythmPlayerProtocol(privateRoots)
  private val artworkPaletteExtractor = LoggeRythmArtworkPaletteExtractor(privateRoots)
  /** Hörjahr rendering runs on its own thread so a long exhibit never delays palette lookups. */
  private val wrappedExecutor = Executors.newSingleThreadExecutor()
  private val wrappedExport = LoggeRythmWrappedExport(
    reactContext.cacheDir,
    LoggeRythmWrappedImages(artworkPaletteExtractor),
    wrappedBuildStamp(reactContext),
  )
  private val deviceVolumeController = LoggeRythmDeviceVolumeController(
    context = reactContext.applicationContext,
    onVolumeChanged = ::emitDeviceVolume,
  )
  private var controllerFuture: ListenableFuture<MediaController>? = null
  private var controller: MediaController? = null
  private var playerListenerAttached = false
  private var progressTickerScheduled = false
  private val notificationFavoriteReceiver: (String, Boolean) -> Boolean =
    ::emitNotificationFavoriteRequest
  private val visualizerFrameReceiver: (LoggeRythmVisualizerFrame) -> Unit =
    ::emitVisualizerFrame
  private val remoteVolumeReceiver: (LoggeRythmRemoteVolumeChangeEvent) -> Unit =
    ::emitRemoteVolumeChange
  private val soundRouteReceiver: (LoggeRythmSoundRouteState) -> Unit = ::emitSoundRouteState

  init {
    LoggeRythmNotificationFavoriteEventBridge.attach(notificationFavoriteReceiver)
    LoggeRythmVisualizerEventBridge.attach(visualizerFrameReceiver)
    LoggeRythmRemoteVolumeEventBridge.attach(remoteVolumeReceiver)
    LoggeRythmSoundProfileEventBridge.attach(soundRouteReceiver)
    reactContext.addLifecycleEventListener(this)
  }

  override fun onHostResume() = Unit

  override fun onHostPause() = Unit

  /** The activity is gone (for example swiped from recents); see closeSessionUnlessPlaying. */
  override fun onHostDestroy() {
    mainHandler.post { LoggeRythmMediaSessionServiceBridge.closeSessionUnlessPlaying() }
  }

  private val progressTicker = object : Runnable {
    override fun run() {
      progressTickerScheduled = false
      val active = controller ?: return
      if (!shouldRunProgressTicker(active)) return
      // Progress only: the queue and its Track extras go out from playerListener.onEvents as
      // full snapshots. The ticker keeps running in the background on purpose: playback
      // recovery, party drift correction and Connect positions read this progress.
      emitProgress(active)
      updateProgressTicker(active)
    }
  }

  private val playerListener = object : Player.Listener {
    override fun onEvents(player: Player, events: Player.Events) {
      val flags = List(events.size()) { index -> events.get(index) }
      if (LoggeRythmProgressTickerPolicy.needsFullSnapshot(flags)) {
        emitSnapshot(player)
      } else {
        emitProgress(player)
      }
      updateProgressTicker(player)
    }

    override fun onPlayerError(error: PlaybackException) {
      emitPlayerEvent(JSONObject().apply {
        put("schemaVersion", SNAPSHOT_SCHEMA_VERSION)
        put("type", "error")
        put("code", "player-error")
        controller?.currentMediaItem?.mediaId?.let { put("itemId", it) }
        put("errorCode", error.errorCode)
        put("errorName", error.errorCodeName)
        // Only send stable categories. Native messages can contain the request URL.
        when (error.errorCode) {
          PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
          PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT -> put("category", "network")
          PlaybackException.ERROR_CODE_DECODER_INIT_FAILED,
          PlaybackException.ERROR_CODE_DECODING_FAILED,
          PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
          PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED,
          PlaybackException.ERROR_CODE_AUDIO_TRACK_WRITE_FAILED -> put("category", "renderer")
          PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND,
          PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE -> put("category", "source")
        }
        val quota = error.httpRateLimit()
        // Binder can strip HTTP headers from the exception. Match this exact service error.
        val wait = quota?.retryAfterSeconds()
          ?: LoggeRythmMediaSessionServiceBridge.playbackRetryAfterSeconds(error.timestampMs)
        if (wait != null || quota != null || (error.errorCode == PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS &&
            error.cause?.message == "Response code: 429")) {
          put("status", 429)
          wait?.let { put("retryAfterSeconds", it) }
        }
      })
    }

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
      emitPlayerEvent(JSONObject().apply {
        put("schemaVersion", SNAPSHOT_SCHEMA_VERSION)
        put("type", "media-item-transition")
        put("itemId", mediaItem?.mediaId ?: JSONObject.NULL)
        put("reason", transitionReason(reason))
      })
    }
  }

  override fun getName(): String = NAME

  override fun getConstants(): Map<String, Any> = mapOf(
    "snapshotEvent" to SNAPSHOT_EVENT,
    "playerEvent" to PLAYER_EVENT,
    "progressEvent" to PROGRESS_EVENT,
    "visualizerEvent" to VISUALIZER_EVENT,
    "remoteVolumeEvent" to REMOTE_VOLUME_EVENT,
    "deviceVolumeEvent" to DEVICE_VOLUME_EVENT,
    "soundRouteEvent" to SOUND_ROUTE_EVENT,
  )

  @ReactMethod
  fun setup(optionsJson: String, promise: Promise) {
    parseOnWorker(promise, { protocol.parseSetup(optionsJson) }) { setup ->
      withController(promise) { active ->
        val previousBinding = LoggeRythmPlayerRuntime.currentSessionBinding()
        if (previousBinding != null && previousBinding != setup.sessionBinding) {
          artworkPaletteExtractor.clearCache()
          LoggeRythmAudioCraftServiceBridge.resetForAccountBoundaryIfAttached()
          // Connect/Jam/private-session flags of the old account; voids any pending auto-resume.
          LoggeRythmAutoResumeContext.resetForAccountBoundary()
          try {
            resetDiagnosticsForAccountBoundary()
            // The music alarm plays a source of the old account: it must not ring into this one.
            LoggeRythmMusicAlarm.clearForAccountBoundary(reactApplicationContext)
            WifiDownloadQueue.clear(reactApplicationContext)
            // "Von Freund:innen" notifications mark items read as whoever is signed in when tapped.
            LoggeRythmInboxNotifier.cancelForAccountBoundary(reactApplicationContext)
          } catch (error: Exception) {
            reject(promise, error)
            return@withController
          }
        }
        LoggeRythmMediaSessionServiceBridge.resetRemoteCommands()
        LoggeRythmPersistedServiceBridge.bindSession(setup.sessionBinding) { result ->
          result.fold(
            onSuccess = { resolveSnapshot(promise, active) },
            onFailure = { reject(promise, it) },
          )
        }
      }
    }
  }

  @ReactMethod
  fun command(name: String, payloadJson: String, promise: Promise) {
    parseOnWorker(promise, { protocol.parseCommand(name, payloadJson) }) { parsed ->
      withController(promise) { active ->
        if (cleanupInProgress.get()) {
          reject(promise, PlayerProtocolException("player-cleanup-active"))
          return@withController
        }
        if (parsed is PlayerCommand.SetCommands) {
          if (!LoggeRythmPersistedServiceBridge.isReady()) {
            reject(promise, LoggeRythmPersistedPlayerException("player-session-not-ready"))
            return@withController
          }
          LoggeRythmMediaSessionServiceBridge.installRemoteCommands(
            parsed.capabilities,
          ) { result ->
            result.fold(
              onSuccess = { resolveSnapshot(promise, active) },
              onFailure = { reject(promise, it) },
            )
          }
          return@withController
        }
        if (!parsed.mutatesQueueStructure()) {
          applyParsedCommand(promise, active, parsed)
          return@withController
        }
        // The JS port awaits each command before sending the next, so waiting here keeps order.
        queueAdmission.runWhenAdmitted(
          onAdmitted = { applyParsedCommand(promise, active, parsed) },
          onRejected = { error -> reject(promise, error) },
        )
      }
    }
  }

  /** Main thread; for queue edits, called in the admitted turn (no journal commit blocks it). */
  private fun applyParsedCommand(promise: Promise, active: MediaController, parsed: PlayerCommand) {
    // Re-checked: an admitted queue edit may have waited while the module or cleanup changed.
    if (invalidated.get()) {
      reject(promise, PlayerProtocolException("player-module-invalidated"))
      return
    }
    if (cleanupInProgress.get()) {
      reject(promise, PlayerProtocolException("player-cleanup-active"))
      return
    }
    settleOnMain(promise) {
      if (active !== controller || !active.isConnected || !LoggeRythmPersistedServiceBridge.isReady()) {
        throw LoggeRythmPersistedPlayerException("player-session-not-ready")
      }
      val handled = LoggeRythmPersistedServiceBridge.applyAuxiliaryCommand(parsed)
      if (!handled) {
        applyCommand(active, parsed)
        LoggeRythmPersistedServiceBridge.onCommandApplied(parsed)
      }
      snapshotResult(active)
    }
  }

  /**
   * The server replaced the session Cookie of the bound account (password change). Resolves
   * `{ rotated }` once the encrypted state holds the new one as well. Queue and playback stay.
   */
  @ReactMethod
  fun rotateSessionCookie(sessionJson: String, promise: Promise) {
    parseOnWorker(promise, { protocol.parseSessionCookie(sessionJson) }) { session ->
      withController(promise) {
        // A radio candidate that is being saved still carries the old Cookie: wait until it is live.
        queueAdmission.runWhenAdmitted(
          onAdmitted = { rotateSessionCookieAdmitted(promise, session) },
          onRejected = { error -> reject(promise, error) },
        )
      }
    }
  }

  /** Main thread, admitted turn of [rotateSessionCookie]. */
  private fun rotateSessionCookieAdmitted(promise: Promise, session: SessionCookieSpec) {
    settleOnMain(promise) {
      if (invalidated.get()) throw PlayerProtocolException("player-module-invalidated")
      if (cleanupInProgress.get()) throw PlayerProtocolException("player-cleanup-active")
      if (!LoggeRythmPersistedServiceBridge.isReady()) {
        throw LoggeRythmPersistedPlayerException("player-session-not-ready")
      }
      val rotated = LoggeRythmPlayerRuntime.rotateSessionCookie(session.binding, session.cookie)
      fun outcome() = Arguments.createMap().apply { putBoolean("rotated", rotated) }
      if (!rotated) return@settleOnMain outcome()
      LoggeRythmCacheServiceBridge.sessionCookieRotated()
      // Saves the whole player state at once and reports the outcome, as after a browse tree.
      LoggeRythmPersistedServiceBridge.onBrowseTreeInstalled { result ->
        result.fold(
          onSuccess = { promise.resolve(outcome()) },
          onFailure = { error ->
            // Media3 is still taking over a queue edit; the coordinator saves again by itself.
            val saveFollows =
              (error as? LoggeRythmPersistedPlayerException)?.code == "player-timeline-not-ready"
            if (saveFollows) promise.resolve(outcome()) else reject(promise, error)
          },
        )
      }
      null
    }
  }

  @ReactMethod
  fun setBrowseTree(treeJson: String, promise: Promise) {
    parseOnWorker(promise, { protocol.parseBrowseTree(treeJson) }) { tree ->
      if (cleanupInProgress.get()) {
        reject(promise, PlayerProtocolException("player-cleanup-active"))
        return@parseOnWorker
      }
      settleOnMain(promise) {
        if (!LoggeRythmPersistedServiceBridge.isReady()) {
          throw LoggeRythmPersistedPlayerException("player-session-not-ready")
        }
        val installed = LoggeRythmPlayerRuntime.installBrowseIndex(tree)
        LoggeRythmPersistedServiceBridge.onBrowseTreeInstalled { result ->
          result.fold(
            onSuccess = {
              promise.resolve(
                Arguments.createMap().apply {
                  putDouble("revision", installed.revision.toDouble())
                },
              )
            },
            onFailure = { reject(promise, it) },
          )
        }
        null
      }
    }
  }

  @ReactMethod
  fun setNotificationFavoriteState(mediaId: String?, liked: Boolean?, promise: Promise) {
    if ((mediaId == null) != (liked == null) || (mediaId != null && mediaId.isBlank())) {
      reject(promise, PlayerProtocolException("notification-favorite-state-invalid"))
      return
    }
    mainHandler.post {
      if (invalidated.get()) {
        reject(promise, PlayerProtocolException("player-module-invalidated"))
        return@post
      }
      LoggeRythmMediaSessionServiceBridge.publishNotificationFavorite(
        mediaId,
        liked,
      ) { result ->
        result.fold(
          onSuccess = { promise.resolve(null) },
          onFailure = { reject(promise, it) },
        )
      }
    }
  }

  @ReactMethod
  fun setLikedTrackIds(trackIdsJson: String?, promise: Promise) {
    parseOnWorker(promise, { protocol.parseLikedTrackIds(trackIdsJson) }) { trackIds ->
      if (cleanupInProgress.get()) {
        reject(promise, PlayerProtocolException("player-cleanup-active"))
        return@parseOnWorker
      }
      withPlaybackEventCoordinator(promise) {
        LoggeRythmPersistedServiceBridge.syncLikedTrackIds(trackIds) { result ->
          result.fold(
            onSuccess = { promise.resolve(null) },
            onFailure = { reject(promise, it) },
          )
        }
      }
    }
  }

  @ReactMethod
  fun clearPersistedState(promise: Promise) {
    withController(promise) { active ->
      if (!cleanupInProgress.compareAndSet(false, true)) {
        reject(promise, PlayerProtocolException("player-cleanup-active"))
        return@withController
      }
      artworkPaletteExtractor.clearCache()
      LoggeRythmAudioCraftServiceBridge.resetForAccountBoundaryIfAttached()
      // Connect/Jam/private-session flags of the old account; voids any pending auto-resume.
      LoggeRythmAutoResumeContext.resetForAccountBoundary()
      LoggeRythmMediaSessionServiceBridge.resetRemoteCommands()
      try {
        resetDiagnosticsForAccountBoundary()
        LoggeRythmMusicAlarm.clearForAccountBoundary(reactApplicationContext)
        WifiDownloadQueue.clear(reactApplicationContext)
        LoggeRythmInboxNotifier.cancelForAccountBoundary(reactApplicationContext)
        LoggeRythmPersistedServiceBridge.clearPersistedState { result ->
          cleanupInProgress.set(false)
          result.fold(
            onSuccess = { cleared ->
              promise.resolve(snapshotResult(active).apply {
                putBoolean("cleared", true)
                putBoolean("cacheVerified", cleared.verified)
              })
            },
            onFailure = { reject(promise, it) },
          )
        }
      } catch (error: Exception) {
        cleanupInProgress.set(false)
        reject(promise, error)
      }
    }
  }

  @ReactMethod
  fun clearCache(promise: Promise) {
    withController(promise) { active ->
      // Clearing empties the live queue: wait out an in-flight journal commit, in FIFO order.
      queueAdmission.runWhenAdmitted(
        onAdmitted = { clearCacheAdmitted(promise, active) },
        onRejected = { error -> reject(promise, error) },
      )
    }
  }

  /** Main thread, admitted turn of [clearCache]. */
  private fun clearCacheAdmitted(promise: Promise, active: MediaController) {
    if (invalidated.get()) {
      reject(promise, PlayerProtocolException("player-module-invalidated"))
      return
    }
    if (!cleanupInProgress.compareAndSet(false, true)) {
      reject(promise, PlayerProtocolException("player-cleanup-active"))
      return
    }
    try {
      active.stop()
      active.clearMediaItems()
      artworkPaletteExtractor.clearCache()
      LoggeRythmAudioCraftServiceBridge.resetForAccountBoundaryIfAttached()
      // Connect/Jam/private-session flags of the old account; voids any pending auto-resume.
      LoggeRythmAutoResumeContext.resetForAccountBoundary()
      resetDiagnosticsForAccountBoundary()
      // Cache invalidation and credential-vault invalidation share this main-thread
      // admission point, so no new playback request can observe stale credentials.
      LoggeRythmPlayerRuntime.clearAllHeadersAndBrowseTree()
      LoggeRythmCacheServiceBridge.clearCache { result ->
        cleanupInProgress.set(false)
        result.fold(
          onSuccess = { cleared ->
            val payload = snapshotResult(active).apply {
              putBoolean("cleared", true)
              putDouble("cacheBytesBefore", cleared.bytesBefore.toDouble())
              putDouble("cacheBytesAfter", cleared.bytesAfter.toDouble())
              putInt("cacheResourcesRemoved", cleared.resourcesRemoved)
              putBoolean("cacheVerified", cleared.verified)
            }
            LoggeRythmPersistedServiceBridge.onLiveQueueCleared()
            promise.resolve(payload)
          },
          onFailure = { reject(promise, it) },
        )
      }
    } catch (error: Exception) {
      cleanupInProgress.set(false)
      reject(promise, error)
    }
  }

  @ReactMethod
  fun claimPlaybackEvents(maxEvents: Double, leaseMs: Double, promise: Promise) {
    val parsedMax = journalNumber(maxEvents, 1L, 8L, promise) ?: return
    val parsedLease = journalNumber(leaseMs, 1L, 120_000L, promise) ?: return
    withPlaybackEventCoordinator(promise) {
      LoggeRythmPersistedServiceBridge.claimPlaybackEvents(
        parsedMax.toInt(),
        parsedLease,
      ) { result ->
        result.fold(promise::resolve) { error -> reject(promise, error) }
      }
    }
  }

  @ReactMethod
  fun ackPlaybackEvent(leaseId: String, eventId: String, promise: Promise) {
    withPlaybackEventCoordinator(promise) {
      LoggeRythmPersistedServiceBridge.ackPlaybackEvent(leaseId, eventId) { result ->
        result.fold(
          onSuccess = { promise.resolve(null) },
          onFailure = { error -> reject(promise, error) },
        )
      }
    }
  }

  @ReactMethod
  fun retryPlaybackEvent(
    leaseId: String,
    eventId: String,
    notBeforeEpochMs: Double,
    promise: Promise,
  ) {
    val parsedNotBefore = journalNumber(
      notBeforeEpochMs,
      1L,
      MAX_JS_SAFE_INTEGER,
      promise,
    ) ?: return
    withPlaybackEventCoordinator(promise) {
      LoggeRythmPersistedServiceBridge.retryPlaybackEvent(
        leaseId,
        eventId,
        parsedNotBefore,
      ) { result ->
        result.fold(
          onSuccess = { promise.resolve(null) },
          onFailure = { error -> reject(promise, error) },
        )
      }
    }
  }

  @ReactMethod
  fun completeRadioPlaybackEvent(
    leaseId: String,
    eventId: String,
    payloadJson: String,
    promise: Promise,
  ) {
    parseOnWorker(promise, { protocol.parseRadioPlaybackCompletion(payloadJson) }) { completion ->
      withPlaybackEventCoordinator(promise) {
        LoggeRythmPersistedServiceBridge.completeRadioPlaybackEvent(
          leaseId,
          eventId,
          completion,
        ) { result ->
          result.fold(
            onSuccess = { outcome -> promise.resolve(outcome.wireValue) },
            onFailure = { error -> reject(promise, error) },
          )
        }
      }
    }
  }

  @ReactMethod
  fun completeFavoritePlaybackEvent(
    leaseId: String,
    eventId: String,
    promise: Promise,
  ) {
    withPlaybackEventCoordinator(promise) {
      LoggeRythmPersistedServiceBridge.completeFavoritePlaybackEvent(
        leaseId,
        eventId,
      ) { result ->
        result.fold(
          onSuccess = { promise.resolve(null) },
          onFailure = { error -> reject(promise, error) },
        )
      }
    }
  }

  @ReactMethod
  fun failFavoritePlaybackEvent(
    leaseId: String,
    eventId: String,
    promise: Promise,
  ) {
    withPlaybackEventCoordinator(promise) {
      LoggeRythmPersistedServiceBridge.failFavoritePlaybackEvent(
        leaseId,
        eventId,
      ) { result ->
        result.fold(
          onSuccess = { promise.resolve(null) },
          onFailure = { error -> reject(promise, error) },
        )
      }
    }
  }

  @ReactMethod
  fun performHaptic(style: String, promise: Promise) {
    mainHandler.post {
      if (invalidated.get()) {
        reject(promise, PlayerProtocolException("player-module-invalidated"))
        return@post
      }
      settleOnMain(promise) {
        val result = LoggeRythmHaptics.perform(
          context = reactApplicationContext,
          activity = reactApplicationContext.currentActivity,
          rawStyle = style,
        )
        Arguments.createMap().apply {
          putBoolean("performed", result.performed)
          putString("style", result.style)
          if (result.reason == null) putNull("reason") else putString("reason", result.reason)
        }
      }
    }
  }

  @ReactMethod
  fun shareLyricsCard(
    lines: ReadableArray,
    title: String,
    artist: String,
    backgroundColor: String,
    shareText: String,
    chooserTitle: String,
    promise: Promise,
  ) {
    if (invalidated.get()) {
      reject(promise, PlayerProtocolException("player-module-invalidated"))
      return
    }
    val spec = try {
      val rawLines = (0 until lines.size()).map { index ->
        if (lines.getType(index) != ReadableType.String) {
          throw LoggeRythmShareCardException("share-card-line-invalid")
        }
        lines.getString(index)
      }
      LyricsShareCardSpec.parse(rawLines, title, artist, backgroundColor, shareText, chooserTitle)
    } catch (error: Exception) {
      reject(promise, error)
      return
    }
    try {
      artworkExecutor.execute {
        val rendered = runCatching {
          LoggeRythmLyricsShareCard.renderToUri(reactApplicationContext, spec)
        }
        mainHandler.post {
          rendered.fold(
            onSuccess = { uri ->
              val activity = reactApplicationContext.currentActivity
              if (activity == null) {
                reject(promise, LoggeRythmShareCardException("share-card-activity-unavailable"))
                return@fold
              }
              runCatching { LoggeRythmLyricsShareCard.openShareSheet(activity, uri, spec) }
                .fold(
                  onSuccess = { promise.resolve(null) },
                  onFailure = { error ->
                    reject(
                      promise,
                      LoggeRythmShareCardException(
                        "share-card-chooser-failed: ${error.javaClass.simpleName}: ${error.message}",
                      ),
                    )
                  },
                )
            },
            onFailure = { error -> reject(promise, error) },
          )
        }
      }
    } catch (error: Exception) {
      reject(promise, error)
    }
  }

  @ReactMethod
  fun extractArtworkPalette(uri: String, promise: Promise) {
    if (invalidated.get()) {
      reject(promise, PlayerProtocolException("player-module-invalidated"))
      return
    }
    try {
      artworkExecutor.execute {
        if (invalidated.get()) {
          mainHandler.post { reject(promise, PlayerProtocolException("player-module-invalidated")) }
          return@execute
        }
        val outcome = runCatching { artworkPaletteExtractor.extract(uri) }
        mainHandler.post {
          outcome.fold(
            onSuccess = { palette ->
              promise.resolve(
                Arguments.createMap().apply {
                  if (palette.vibrant == null) putNull("vibrant") else putString("vibrant", palette.vibrant)
                  if (palette.darkVibrant == null) putNull("darkVibrant") else putString("darkVibrant", palette.darkVibrant)
                  if (palette.muted == null) putNull("muted") else putString("muted", palette.muted)
                  if (palette.darkMuted == null) putNull("darkMuted") else putString("darkMuted", palette.darkMuted)
                  putString("dominant", palette.dominant)
                },
              )
            },
            onFailure = { error -> reject(promise, error) },
          )
        }
      }
    } catch (error: Exception) {
      reject(promise, error)
    }
  }

  /** Hörjahr: parse + keep a snapshot (strict); resolves the snapshot id. */
  @ReactMethod
  fun wrappedLoadExhibition(payloadJson: String, stringsJson: String, promise: Promise) {
    runWrapped(promise) { wrappedExport.load(payloadJson, stringsJson).snapshotId }
  }

  /** Hörjahr: render one exhibit's frames; resolves a JSON string {frames, imageFailures, alt, finalArt, finalText}. */
  @ReactMethod
  fun wrappedRenderFrames(
    snapshotId: String,
    exhibitId: String,
    width: Double,
    height: Double,
    frameCount: Double,
    optionsJson: String,
    promise: Promise,
  ) {
    runWrapped(promise) {
      val options = WrappedRenderOptions.parse(optionsJson)
      val result = wrappedExport.renderFrames(
        snapshotId,
        exhibitId,
        wrappedInt("width", width),
        wrappedInt("height", height),
        wrappedInt("frameCount", frameCount),
        options,
      )
      LoggeRythmWrappedExport.framesToJson(result).toString()
    }
  }

  /**
   * Hörjahr: render the selected posters as PNG and open one share sheet for all of them.
   * Resolves a JSON string {shared, imageFailures}; any poster failure rejects naming all of them.
   */
  @ReactMethod
  fun wrappedSharePosters(
    snapshotId: String,
    postersJson: String,
    optionsJson: String,
    shareText: String,
    chooserTitle: String,
    promise: Promise,
  ) {
    if (invalidated.get()) {
      reject(promise, PlayerProtocolException("player-module-invalidated"))
      return
    }
    try {
      wrappedExecutor.execute {
        val rendered = runCatching {
          val options = WrappedRenderOptions.parse(optionsJson)
          val requests = LoggeRythmWrappedExport.parsePosterRequests(postersJson)
          wrappedExport.renderPosters(reactApplicationContext, snapshotId, requests, options)
        }
        mainHandler.post {
          rendered.fold(
            onSuccess = { (uris, failures) ->
              val activity = reactApplicationContext.currentActivity
              if (activity == null) {
                reject(promise, LoggeRythmWrappedException("wrapped-activity-unavailable", "wrapped: no activity to share from"))
                return@fold
              }
              runCatching { LoggeRythmWrappedExport.openShareSheet(activity, uris, shareText, chooserTitle) }.fold(
                onSuccess = {
                  promise.resolve(
                    JSONObject()
                      .put("shared", uris.size)
                      .put("imageFailures", LoggeRythmWrappedExport.failuresToJson(failures))
                      .toString(),
                  )
                },
                onFailure = { error ->
                  reject(
                    promise,
                    LoggeRythmWrappedException(
                      "wrapped-chooser-failed",
                      "wrapped: share sheet failed (${error.javaClass.simpleName}: ${error.message})",
                    ),
                  )
                },
              )
            },
            onFailure = { error -> reject(promise, wrappedFailure(error)) },
          )
        }
      }
    } catch (error: Exception) {
      reject(promise, error)
    }
  }

  /** Hörjahr: forget loaded snapshots and decoded images (story closed). */
  @ReactMethod
  fun wrappedRelease(promise: Promise) {
    runWrapped(promise) {
      wrappedExport.clear()
      null
    }
  }

  private fun wrappedInt(name: String, value: Double): Int {
    if (!value.isFinite() || value % 1.0 != 0.0 || value < 0 || value > Int.MAX_VALUE) {
      throw LoggeRythmWrappedException("wrapped-options-invalid", "wrapped.$name: must be a non-negative integer (got $value)")
    }
    return value.toInt()
  }

  /**
   * Any Hörjahr failure reaches JS with its own message: an unexpected throwable (a painter check,
   * a geometry `require`, OOM …) becomes a [LoggeRythmWrappedException] naming its class and message
   * instead of the generic `player-operation-failed`.
   */
  private fun wrappedFailure(error: Throwable): Throwable = when (error) {
    is LoggeRythmWrappedException, is PlayerProtocolException -> error
    else -> LoggeRythmWrappedException("wrapped-failed", "wrapped: ${error.javaClass.simpleName}: ${error.message ?: "(no message)"}")
  }

  private fun runWrapped(promise: Promise, work: () -> Any?) {
    if (invalidated.get()) {
      reject(promise, PlayerProtocolException("player-module-invalidated"))
      return
    }
    try {
      wrappedExecutor.execute {
        if (invalidated.get()) {
          mainHandler.post { reject(promise, PlayerProtocolException("player-module-invalidated")) }
          return@execute
        }
        val outcome = runCatching(work)
        mainHandler.post {
          outcome.fold(onSuccess = { value -> promise.resolve(value) }, onFailure = { error -> reject(promise, wrappedFailure(error)) })
        }
      }
    } catch (error: Exception) {
      reject(promise, error)
    }
  }

  /** Full snapshot on request: JS re-reads it when a progress payload shows its queue is stale. */
  @ReactMethod
  fun getSnapshot(promise: Promise) {
    withController(promise) { active -> resolveSnapshot(promise, active) }
  }

  @ReactMethod
  fun getAudioSessionId(promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        LoggeRythmAudioCraftServiceBridge.requireControl().getAudioSessionId()
      }
    }
  }

  @ReactMethod
  fun getEqualizerState(promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        equalizerStateMap(LoggeRythmAudioCraftServiceBridge.requireControl().getEqualizerState())
      }
    }
  }

  @ReactMethod
  fun setEqualizerEnabled(enabled: Boolean, promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        equalizerStateMap(
          LoggeRythmAudioCraftServiceBridge.requireControl().setEqualizerEnabled(enabled),
        )
      }
    }
  }

  @ReactMethod
  fun setEqualizerBandLevel(bandIndex: Double, levelMb: Double, promise: Promise) {
    val parsedBand = exactIntArgument(bandIndex, "equalizer-band-index-invalid", promise) ?: return
    val parsedLevel = exactIntArgument(levelMb, "equalizer-band-level-invalid", promise) ?: return
    withController(promise) {
      settleOnMain(promise) {
        equalizerStateMap(
          LoggeRythmAudioCraftServiceBridge.requireControl().setEqualizerBandLevel(
            parsedBand,
            parsedLevel,
          ),
        )
      }
    }
  }

  @ReactMethod
  fun setEqualizerBandLevels(levelsMb: ReadableArray, promise: Promise) {
    val parsed = mutableListOf<Int>()
    for (index in 0 until levelsMb.size()) {
      if (levelsMb.getType(index) != ReadableType.Number) {
        reject(promise, LoggeRythmAudioEffectException("equalizer-band-level-invalid"))
        return
      }
      val value = exactIntArgument(levelsMb.getDouble(index), "equalizer-band-level-invalid", promise)
        ?: return
      parsed += value
    }
    withController(promise) {
      settleOnMain(promise) {
        equalizerStateMap(
          LoggeRythmAudioCraftServiceBridge.requireControl().setEqualizerBandLevels(parsed),
        )
      }
    }
  }

  @ReactMethod
  fun setEqualizerPreset(presetName: String, promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        equalizerStateMap(
          LoggeRythmAudioCraftServiceBridge.requireControl().setEqualizerPreset(presetName),
        )
      }
    }
  }

  @ReactMethod
  fun getBassBoostState(promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        bassBoostStateMap(LoggeRythmAudioCraftServiceBridge.requireControl().getBassBoostState())
      }
    }
  }

  @ReactMethod
  fun setBassBoost(enabled: Boolean, strength: Double, promise: Promise) {
    val parsedStrength = exactIntArgument(strength, "bass-boost-strength-invalid", promise) ?: return
    withController(promise) {
      settleOnMain(promise) {
        bassBoostStateMap(
          LoggeRythmAudioCraftServiceBridge.requireControl().setBassBoost(enabled, parsedStrength),
        )
      }
    }
  }

  @ReactMethod
  fun getSoundRouteState(promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        soundRouteStateMap(LoggeRythmAudioCraftServiceBridge.requireControl().getSoundRouteState())
      }
    }
  }

  @ReactMethod
  fun setSoundProfilePerDevice(perDevice: Boolean, promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        soundRouteStateMap(
          LoggeRythmAudioCraftServiceBridge.requireControl().setSoundProfilePerDevice(perDevice),
        )
      }
    }
  }

  @ReactMethod
  fun getLoudnessConfig(promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        loudnessStateMap(LoggeRythmAudioCraftServiceBridge.requireControl().getLoudnessConfig())
      }
    }
  }

  @ReactMethod
  fun setLoudnessConfig(enabled: Boolean, preset: String, promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        loudnessStateMap(
          LoggeRythmAudioCraftServiceBridge.requireControl().setLoudnessConfig(enabled, preset),
        )
      }
    }
  }

  @ReactMethod
  fun getCrossfadeConfig(promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        crossfadeConfigMap(LoggeRythmAudioCraftServiceBridge.requireControl().getCrossfadeConfig())
      }
    }
  }

  @ReactMethod
  fun setCrossfadeConfig(enabled: Boolean, durationSec: Double, promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        crossfadeConfigMap(
          LoggeRythmAudioCraftServiceBridge.requireControl().setCrossfadeConfig(enabled, durationSec),
        )
      }
    }
  }

  @ReactMethod
  fun getDjTransitionsEnabled(promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        LoggeRythmAudioCraftServiceBridge.requireControl().getDjTransitionsEnabled()
      }
    }
  }

  @ReactMethod
  fun setDjTransitionsEnabled(enabled: Boolean, promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        LoggeRythmAudioCraftServiceBridge.requireControl().setDjTransitionsEnabled(enabled)
      }
    }
  }

  @ReactMethod
  fun getGaplessAlbumsEnabled(promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        LoggeRythmAudioCraftServiceBridge.requireControl().getGaplessAlbumsEnabled()
      }
    }
  }

  @ReactMethod
  fun setGaplessAlbumsEnabled(enabled: Boolean, promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        LoggeRythmAudioCraftServiceBridge.requireControl().setGaplessAlbumsEnabled(enabled)
      }
    }
  }

  // ---- diagnostics ---------------------------------------------------------------------------
  // These work without the media service: the outbox and the persisted consent belong to the
  // process (LoggeRythmTransitionDiagnostics.process), not to the service.

  private val diagnostics: LoggeRythmTransitionDiagnostics
    get() = LoggeRythmTransitionDiagnostics.process(reactApplicationContext)

  @ReactMethod
  fun getDiagnosticsConsent(promise: Promise) {
    settleDiagnostics(promise) { diagnosticsConsentMap(diagnostics.consent()) }
  }

  /** Account settings privacy.diagnostics_transitions / _audio_performance / _include_tracks. */
  @ReactMethod
  fun setDiagnosticsConsent(
    transitions: Boolean,
    audioPerformance: Boolean,
    includeTracks: Boolean,
    promise: Promise,
  ) {
    settleDiagnostics(promise) {
      diagnosticsConsentMap(
        diagnostics.setConsent(
          LoggeRythmDiagnosticsConsent(
            transitions = transitions,
            audioPerformance = audioPerformance,
            includeTracks = includeTracks,
          ),
        ),
      )
    }
  }

  /** The next upload batch, already in the server's wire shape: {token, events}. */
  @ReactMethod
  fun readDiagnosticsOutbox(maxEvents: Int, promise: Promise) {
    settleDiagnostics(promise) {
      val batch = diagnostics.readForUpload(maxEvents)
      Arguments.createMap().apply {
        if (batch.token == null) putNull("token") else putString("token", batch.token)
        putArray(
          "events",
          Arguments.createArray().apply { batch.events.forEach { pushMap(diagnosticsWireMap(it)) } },
        )
      }
    }
  }

  /** The server stored the batch [token] identifies; removes exactly that batch. */
  @ReactMethod
  fun acknowledgeDiagnosticsOutbox(token: String, promise: Promise) {
    settleDiagnostics(promise) { diagnostics.acknowledgeUpload(token) }
  }

  /** "Diagnosedaten löschen": empties the local outbox. */
  @ReactMethod
  fun clearDiagnosticsOutbox(promise: Promise) {
    settleDiagnostics(promise) {
      diagnostics.clearOutbox()
      true
    }
  }

  /**
   * A foreground upload pass ended in "retry" or failed: hand it to WorkManager (KEEP, network
   * constraint, exponential backoff), so the events do not wait for an unrelated trigger.
   */
  @ReactMethod
  fun enqueueDiagnosticsUpload(promise: Promise) {
    settleDiagnostics(promise) {
      LoggeRythmDiagnosticsUploadScheduler.enqueue(reactApplicationContext)
      true
    }
  }

  /**
   * A JS background job failed or had to drop data (query cache persistence, car library
   * refreshes, a notification tap for another account): one "background" event in the outbox, so
   * it reaches the server instead of only logcat, never the listener. [detail] holds whole
   * numbers, booleans and short single-line strings ([diagnosticDetailFromJs] rejects the rest).
   */
  @ReactMethod
  fun recordBackgroundDiagnostic(code: String, detail: ReadableMap, promise: Promise) {
    settleDiagnostics(promise) {
      diagnostics.record(LoggeRythmDiagnosticsKind.BACKGROUND, code, diagnosticDetailFromJs(detail.toHashMap()))
      true
    }
  }

  /** The headless upload task reports its outcome ("done" or "retry") to the waiting worker. */
  @ReactMethod
  fun finishDiagnosticsUploadRun(runId: String, outcome: String, promise: Promise) {
    settleDiagnostics(promise) {
      LoggeRythmDiagnosticsUploadRuns.report(runId, LoggeRythmDiagnosticsUploadOutcome.parse(outcome))
      true
    }
  }

  /** "Benachrichtigungen bei Neuerscheinungen": device-local, default off. */
  @ReactMethod
  fun getReleaseNotificationsEnabled(promise: Promise) {
    settleDiagnostics(promise) { LoggeRythmReleaseNotifySettings.isEnabled(reactApplicationContext) }
  }

  /** Persists the switch and schedules (KEEP) or cancels the periodic release check. */
  @ReactMethod
  fun setReleaseNotificationsEnabled(enabled: Boolean, promise: Promise) {
    settleDiagnostics(promise) {
      LoggeRythmReleaseNotifySettings.setEnabled(reactApplicationContext, enabled)
      LoggeRythmReleaseNotifySettings.isEnabled(reactApplicationContext)
    }
  }

  // ---- auto-resume on headphones ----------------------------------------------------------------
  // Device-local, works without the media service. The resume itself only happens while the
  // playback service is alive (LoggeRythmAutoResumeController); there is no Bluetooth receiver.

  /** "Weiterspielen, wenn Kopfhörer verbunden werden": device-local, default off. */
  @ReactMethod
  fun getAutoResumeOnHeadphones(promise: Promise) {
    settleAutoResume(promise) { LoggeRythmAutoResumeSettings.isEnabled(reactApplicationContext) }
  }

  @ReactMethod
  fun setAutoResumeOnHeadphones(enabled: Boolean, promise: Promise) {
    settleAutoResume(promise) {
      LoggeRythmAutoResumeSettings.setEnabled(reactApplicationContext, enabled)
      LoggeRythmAutoResumeSettings.isEnabled(reactApplicationContext)
    }
  }

  /**
   * What owns playback on the JS side: a remote Connect target, a Jam guest role, a private
   * session (a toggle voids a pending auto-resume). Resolves to the stored context.
   */
  @ReactMethod
  fun setAutoResumePlaybackContext(
    remoteConnect: Boolean,
    partyGuest: Boolean,
    privateSession: Boolean,
    promise: Promise,
  ) {
    settleAutoResume(promise) {
      val stored = LoggeRythmAutoResumeContext.update(remoteConnect, partyGuest, privateSession)
      Arguments.createMap().apply {
        putBoolean("remoteConnect", stored.remoteConnect)
        putBoolean("partyGuest", stored.partyGuest)
        putBoolean("privateSession", stored.privateSession)
      }
    }
  }

  private fun settleAutoResume(promise: Promise, action: () -> Any) {
    try {
      promise.resolve(action())
    } catch (error: Exception) {
      promise.reject(
        "auto-resume-settings-failed",
        "${error.javaClass.simpleName}: ${error.message ?: "no message"}",
        error,
      )
    }
  }

  /**
   * Whether Android blocks the app's notifications: { blocked, reason } with reason
   * "post-notifications-not-granted" or "notifications-disabled" (null when not blocked).
   */
  @ReactMethod
  fun getReleaseNotificationsAccess(promise: Promise) {
    settleDiagnostics(promise) {
      val reason = LoggeRythmReleaseNotifier.blockedReason(reactApplicationContext)
      Arguments.createMap().apply {
        putBoolean("blocked", reason != null)
        putString("reason", reason)
      }
    }
  }

  /** Posts one notification per new release (grouped if several); returns how many were posted. */
  @ReactMethod
  fun postReleaseNotifications(batch: ReadableMap, promise: Promise) {
    settleDiagnostics(promise) {
      LoggeRythmReleaseNotifier.post(reactApplicationContext, notifyBatch(batch, "albumId", "Release"))
    }
  }

  /** The headless release check reports "done" or "retry" (with its error) to the waiting worker. */
  @ReactMethod
  fun finishReleaseNotifyRun(runId: String, outcome: String, error: String?, promise: Promise) {
    settleDiagnostics(promise) {
      LoggeRythmReleaseNotifyRuns.report(
        runId,
        LoggeRythmReleaseNotifyReport(LoggeRythmReleaseNotifyOutcome.parse(outcome), error),
      )
      true
    }
  }

  /** "Benachrichtigungen bei Empfehlungen von Freund:innen": device-local, default off. */
  @ReactMethod
  fun getInboxNotificationsEnabled(promise: Promise) {
    settleDiagnostics(promise) { LoggeRythmInboxNotifySettings.isEnabled(reactApplicationContext) }
  }

  /** Persists the switch and schedules (KEEP) or cancels the 30-minute inbox check. */
  @ReactMethod
  fun setInboxNotificationsEnabled(enabled: Boolean, promise: Promise) {
    settleDiagnostics(promise) {
      LoggeRythmInboxNotifySettings.setEnabled(reactApplicationContext, enabled)
      LoggeRythmInboxNotifySettings.isEnabled(reactApplicationContext)
    }
  }

  /** Posts one notification per new inbox item (grouped if several); returns how many were posted. */
  @ReactMethod
  fun postInboxNotifications(batch: ReadableMap, promise: Promise) {
    settleDiagnostics(promise) {
      LoggeRythmInboxNotifier.post(reactApplicationContext, notifyBatch(batch, "itemId", "Inbox"))
    }
  }

  /** The headless inbox check reports "done" or "retry" (with its error) to the waiting worker. */
  @ReactMethod
  fun finishInboxNotifyRun(runId: String, outcome: String, error: String?, promise: Promise) {
    settleDiagnostics(promise) {
      LoggeRythmInboxNotifyRuns.report(
        runId,
        LoggeRythmReleaseNotifyReport(LoggeRythmReleaseNotifyOutcome.parse(outcome), error),
      )
      true
    }
  }

  @ReactMethod
  fun enqueueWifiDownload(snapshot: String, promise: Promise) {
    worker.execute {
      try {
        WifiDownloadQueue.enqueue(reactApplicationContext, snapshot)
        promise.resolve(true)
      } catch (error: Exception) {
        promise.reject("wifi-queue-failed", "Could not save Wi-Fi download", error)
      }
    }
  }

  @ReactMethod
  fun finishWifiDownload(runId: String, outcome: String, promise: Promise) {
    try {
      LoggeRythmWifiDownloadWorker.runs.report(runId,
        LoggeRythmReleaseNotifyReport(LoggeRythmReleaseNotifyOutcome.parse(outcome), null))
      promise.resolve(true)
    } catch (error: Exception) {
      promise.reject("wifi-report-failed", "Could not finish Wi-Fi download", error)
    }
  }

  private fun notifyBatch(map: ReadableMap, keyField: String, label: String): LoggeRythmNotifyBatch {
    fun ReadableMap.requiredString(key: String): String {
      require(hasKey(key) && getType(key) == ReadableType.String) { "$label notification batch needs string '$key'" }
      val value = getString(key)
      require(!value.isNullOrBlank()) { "$label notification batch has an empty '$key'" }
      return value
    }
    require(map.hasKey("items") && map.getType("items") == ReadableType.Array) {
      "$label notification batch needs an 'items' array"
    }
    val items = map.getArray("items") ?: throw IllegalArgumentException("$label notification items are null")
    return LoggeRythmNotifyBatch(
      channelName = map.requiredString("channelName"),
      channelDescription = map.requiredString("channelDescription"),
      summaryTitle = map.requiredString("summaryTitle"),
      summaryUrl = map.requiredString("summaryUrl"),
      items = (0 until items.size()).map { index ->
        val item = items.getMap(index) ?: throw IllegalArgumentException("$label notification item $index is null")
        LoggeRythmNotifyItem(
          key = item.requiredString(keyField),
          title = item.requiredString("title"),
          text = item.requiredString("text"),
          url = item.requiredString("url"),
        )
      },
    )
  }

  /**
   * Failures reject to JS with their specific message (outbox and consent messages carry codes,
   * event ids and file paths, never track ids or account data); JS logs them loudly. This bridge
   * itself never logs (see the plugin contract).
   */
  /** JS numbers arrive as doubles; diagnostics details only take whole numbers. */
  private fun settleDiagnostics(promise: Promise, action: () -> Any) {
    try {
      promise.resolve(action())
    } catch (error: Exception) {
      val code = when (error) {
        is LoggeRythmDiagnosticsOutboxException -> "diagnostics-outbox-failed"
        is IllegalArgumentException -> "diagnostics-invalid-argument"
        is IllegalStateException -> "diagnostics-invalid-state"
        else -> "diagnostics-failed"
      }
      promise.reject(code, "${error.javaClass.simpleName}: ${error.message ?: "no message"}", error)
    }
  }

  /**
   * Account boundary (setup with another session, clearPersistedState, clearCache): the persisted
   * consent goes to all off and the outbox is purged, with or without a running service. Only this
   * module does it, and every caller runs it inside its try/reject: the consent write is file I/O
   * that can fail, and on the main thread an escaping exception would crash the app.
   */
  private fun resetDiagnosticsForAccountBoundary() {
    diagnostics.resetForAccountBoundary()
  }

  // ---- music alarm -----------------------------------------------------------------------------
  // Works without the media service: the alarm lives in AlarmManager and a small preference file.

  @ReactMethod
  fun getMusicAlarm(promise: Promise) {
    settleAlarm(promise) { LoggeRythmMusicAlarm.statusJson(reactApplicationContext) }
  }

  @ReactMethod
  fun setMusicAlarm(configJson: String, promise: Promise) {
    settleAlarm(promise) {
      LoggeRythmMusicAlarm.set(reactApplicationContext, LoggeRythmAlarmConfig.parse(configJson))
      LoggeRythmMusicAlarm.statusJson(reactApplicationContext)
    }
  }

  @ReactMethod
  fun disableMusicAlarm(promise: Promise) {
    settleAlarm(promise) {
      LoggeRythmMusicAlarm.disable(reactApplicationContext)
      LoggeRythmMusicAlarm.statusJson(reactApplicationContext)
    }
  }

  private fun settleAlarm(promise: Promise, block: () -> String) {
    try {
      promise.resolve(block())
    } catch (error: Exception) {
      promise.reject("E_MUSIC_ALARM", error.message ?: error.javaClass.name, error)
    }
  }

  @ReactMethod
  fun openAudioOutputSwitcher(promise: Promise) {
    mainHandler.post {
      if (invalidated.get()) {
        reject(promise, PlayerProtocolException("player-module-invalidated"))
        return@post
      }
      settleOnMain(promise) {
        val result = LoggeRythmAudioOutput.openOutputSwitcher(
          context = reactApplicationContext,
          activity = reactApplicationContext.currentActivity,
        )
        Arguments.createMap().apply {
          putBoolean("opened", result.opened)
          putString("method", result.method)
        }
      }
    }
  }

  @ReactMethod
  fun getAudioOutputDevices(promise: Promise) {
    mainHandler.post {
      if (invalidated.get()) {
        reject(promise, PlayerProtocolException("player-module-invalidated"))
        return@post
      }
      settleOnMain(promise) {
        val devices = LoggeRythmAudioOutput.listOutputDevices(reactApplicationContext)
        Arguments.createArray().apply {
          devices.forEach { device ->
            pushMap(
              Arguments.createMap().apply {
                putString("id", device.id)
                putString("name", device.name)
                putString("type", device.type)
                putBoolean("isActive", device.isActive)
              },
            )
          }
        }
      }
    }
  }

  @ReactMethod
  fun getDeviceVolume(promise: Promise) {
    mainHandler.post {
      if (invalidated.get()) {
        reject(promise, PlayerProtocolException("player-module-invalidated"))
        return@post
      }
      settleOnMain(promise) {
        deviceVolumeMap(deviceVolumeController.getVolume())
      }
    }
  }

  @ReactMethod
  fun setDeviceVolume(volume: Double, muted: Boolean?, promise: Promise) {
    mainHandler.post {
      if (invalidated.get()) {
        reject(promise, PlayerProtocolException("player-module-invalidated"))
        return@post
      }
      settleOnMain(promise) {
        deviceVolumeMap(deviceVolumeController.setVolume(volume, muted))
      }
    }
  }

  @ReactMethod
  fun setRemoteVolumeControl(
    active: Boolean,
    currentVolume: Double,
    maxVolume: Double,
    muted: Boolean?,
    promise: Promise,
  ) {
    val parsedCurrent = exactIntArgument(currentVolume, "remote-volume-value-invalid", promise) ?: return
    val parsedMax = exactIntArgument(maxVolume, "remote-volume-max-invalid", promise) ?: return
    withController(promise) {
      settleOnMain(promise) {
        remoteVolumeStateMap(
          LoggeRythmAudioCraftServiceBridge.requireControl().setRemoteVolumeControl(
            active = active,
            currentVolume = parsedCurrent,
            maxVolume = parsedMax,
            muted = muted ?: false,
          ),
        )
      }
    }
  }

  @ReactMethod
  fun setVisualizerEnabled(enabled: Boolean, promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        visualizerStateMap(
          LoggeRythmAudioCraftServiceBridge.requireControl().setVisualizerEnabled(enabled),
        )
      }
    }
  }

  @ReactMethod
  fun getVisualizerState(promise: Promise) {
    withController(promise) {
      settleOnMain(promise) {
        visualizerStateMap(LoggeRythmAudioCraftServiceBridge.requireControl().getVisualizerState())
      }
    }
  }

  @ReactMethod
  fun addListener(eventName: String) {
    when (eventName) {
      SNAPSHOT_EVENT,
      PLAYER_EVENT,
      PROGRESS_EVENT,
      VISUALIZER_EVENT,
      SOUND_ROUTE_EVENT,
      REMOTE_VOLUME_EVENT -> {
        listenerCount.incrementAndGet()
        mainHandler.post(::updateProgressTicker)
      }
      DEVICE_VOLUME_EVENT -> {
        listenerCount.incrementAndGet()
        deviceVolumeObserved.set(true)
        mainHandler.post {
          if (!invalidated.get()) deviceVolumeController.startObserving()
          updateProgressTicker()
        }
      }
    }
  }

  @ReactMethod
  fun removeListeners(count: Double) {
    val removed = if (count.isFinite()) count.toInt().coerceAtLeast(0) else 0
    val remaining = listenerCount.updateAndGet { current -> (current - removed).coerceAtLeast(0) }
    if (remaining <= 0 && deviceVolumeObserved.compareAndSet(true, false)) {
      mainHandler.post(deviceVolumeController::stopObserving)
    }
    mainHandler.post(::updateProgressTicker)
  }

  override fun invalidate() {
    if (!invalidated.compareAndSet(false, true)) return
    LoggeRythmNotificationFavoriteEventBridge.detach(notificationFavoriteReceiver)
    LoggeRythmVisualizerEventBridge.detach(visualizerFrameReceiver)
    LoggeRythmRemoteVolumeEventBridge.detach(remoteVolumeReceiver)
    LoggeRythmSoundProfileEventBridge.detach(soundRouteReceiver)
    deviceVolumeController.stopObserving()
    artworkPaletteExtractor.clearCache()
    reactApplicationContext.removeLifecycleEventListener(this)
    mainHandler.post {
      queueAdmission.close(PlayerProtocolException("player-module-invalidated"))
      stopProgressTicker()
      controller?.let { active ->
        if (playerListenerAttached) active.removeListener(playerListener)
      }
      playerListenerAttached = false
      controller = null
      controllerFuture?.let { future -> MediaController.releaseFuture(future) }
      controllerFuture = null
    }
    // Graceful shutdown: queued parse tasks still run and settle their React
    // Promises (each checks `invalidated` and rejects fast). shutdownNow()
    // would discard them, leaving JS promises hanging forever.
    worker.shutdown()
    artworkExecutor.shutdown()
    wrappedExecutor.shutdown()
    super.invalidate()
  }

  private fun applyCommand(active: MediaController, command: PlayerCommand) {
    applyPlayerCommand(active, command)
  }

  private fun withController(promise: Promise, action: (MediaController) -> Unit) {
    mainHandler.post {
      if (invalidated.get()) {
        reject(promise, PlayerProtocolException("player-module-invalidated"))
        return@post
      }
      val existing = controller
      if (existing != null) {
        if (existing.isConnected) {
          action(existing)
          return@post
        }
        // A disconnected MediaController never reconnects. Its completed future would
        // otherwise keep handing every later setup/command the same dead controller.
        stopProgressTicker()
        if (playerListenerAttached) existing.removeListener(playerListener)
        playerListenerAttached = false
        controller = null
        controllerFuture?.let { MediaController.releaseFuture(it) }
        controllerFuture = null
      }
      val future = controllerFuture ?: MediaController.Builder(
        reactApplicationContext,
        SessionToken(
          reactApplicationContext,
          ComponentName(reactApplicationContext, LoggeRythmMediaLibraryService::class.java),
        ),
      ).buildAsync().also { controllerFuture = it }
      future.addListener(
        {
          mainHandler.post {
            if (invalidated.get()) {
              MediaController.releaseFuture(future)
              reject(promise, PlayerProtocolException("player-module-invalidated"))
              return@post
            }
            try {
              val connected = Futures.getDone(future)
              if (controllerFuture !== future || !connected.isConnected) {
                throw LoggeRythmPersistedPlayerException("player-session-not-ready")
              }
              controller = connected
              if (!playerListenerAttached) {
                connected.addListener(playerListener)
                playerListenerAttached = true
              }
              updateProgressTicker(connected)
              action(connected)
            } catch (error: Exception) {
              if (controllerFuture === future) controllerFuture = null
              reject(promise, error)
            }
          }
        },
        MoreExecutors.directExecutor(),
      )
    }
  }

  private fun withPlaybackEventCoordinator(promise: Promise, action: () -> Unit) {
    mainHandler.post {
      if (invalidated.get()) {
        reject(promise, PlayerProtocolException("player-module-invalidated"))
        return@post
      }
      if (cleanupInProgress.get()) {
        reject(promise, PlayerProtocolException("player-cleanup-active"))
        return@post
      }
      try {
        action()
      } catch (error: Exception) {
        reject(promise, error)
      }
    }
  }

  private fun journalNumber(
    value: Double,
    minimum: Long,
    maximum: Long,
    promise: Promise,
  ): Long? {
    if (!value.isFinite() || value < minimum.toDouble() || value > maximum.toDouble()) {
      reject(promise, PlayerProtocolException("playback-event-argument-invalid"))
      return null
    }
    val parsed = value.toLong()
    if (parsed.toDouble() != value) {
      reject(promise, PlayerProtocolException("playback-event-argument-invalid"))
      return null
    }
    return parsed
  }

  private fun <T> parseOnWorker(
    promise: Promise,
    parse: () -> T,
    action: (T) -> Unit,
  ) {
    if (invalidated.get()) {
      reject(promise, PlayerProtocolException("player-module-invalidated"))
      return
    }
    try {
      worker.execute {
        if (invalidated.get()) {
          mainHandler.post { reject(promise, PlayerProtocolException("player-module-invalidated")) }
          return@execute
        }
        runCatching(parse).fold(
          onSuccess = { value -> mainHandler.post { action(value) } },
          onFailure = { error -> mainHandler.post { reject(promise, error) } },
        )
      }
    } catch (error: Exception) {
      reject(promise, error)
    }
  }

  private fun settleOnMain(promise: Promise, action: () -> Any?) {
    try {
      val result = action()
      if (result != null) promise.resolve(result)
    } catch (error: Exception) {
      reject(promise, error)
    }
  }

  private fun resolveSnapshot(promise: Promise, active: Player) {
    settleOnMain(promise) { snapshotResult(active) }
  }

  private fun snapshotResult(player: Player) = Arguments.createMap().apply {
    putString("snapshotJson", snapshotJson(player).toString())
  }

  private fun snapshotJson(player: Player): JSONObject = JSONObject().apply {
    put("schemaVersion", SNAPSHOT_SCHEMA_VERSION)
    put("snapshotRevision", snapshotRevision.incrementAndGet())
    put("playbackState", playbackState(player.playbackState))
    put("playWhenReady", player.playWhenReady)
    put("isPlaying", player.isPlaying)
    put("positionMs", player.currentPosition.coerceAtLeast(0L))
    put("durationMs", nullableTime(player.duration))
    put("bufferedPositionMs", player.bufferedPosition.coerceAtLeast(0L))
    val currentItem = normalizedCurrentItemSnapshot(
      mediaItemCount = player.mediaItemCount,
      reportedIndex = player.currentMediaItemIndex,
      reportedMediaId = player.currentMediaItem?.mediaId,
    )
    put("currentIndex", currentItem.index ?: JSONObject.NULL)
    put("currentItemId", currentItem.mediaId ?: JSONObject.NULL)
    put("repeatMode", repeatMode(player.repeatMode))
    val persistedPublicState = LoggeRythmPersistedServiceBridge.publicState()
    put("queuePersistence", JSONObject().apply {
      put("contextShuffleEnabled", persistedPublicState.contextShuffleEnabled)
      put(
        "contextShuffleRestoreOrder",
        org.json.JSONArray(persistedPublicState.contextShuffleRestoreOrder),
      )
    })
    put("shuffleEnabled", player.shuffleModeEnabled)
    put("autoRadioEnabled", LoggeRythmAutoRadioPreference.isEnabled(reactApplicationContext))
    put("sleepTimer", sleepTimerJson(persistedPublicState.sleepTimer))
    put("queue", org.json.JSONArray().apply {
      repeat(player.mediaItemCount) { index ->
        val item = player.getMediaItemAt(index)
        val metadata = item.mediaMetadata
        put(JSONObject().apply {
          put("id", item.mediaId)
          put("title", metadata.title?.toString() ?: JSONObject.NULL)
          put("artist", metadata.artist?.toString() ?: JSONObject.NULL)
          put("album", metadata.albumTitle?.toString() ?: JSONObject.NULL)
          put("artworkUrl", metadata.artworkUri?.toString() ?: JSONObject.NULL)
          put("durationMs", metadata.durationMs ?: JSONObject.NULL)
          put("extras", JSONObject(LoggeRythmPlayerRuntime.extrasFor(item.mediaId)))
        })
      }
    })
    put("errorCode", if (player.playerError == null) JSONObject.NULL else "player-error")
  }

  private fun sleepTimerJson(timer: LoggeRythmPersistedSleepSnapshot?): Any = when (timer) {
    null -> JSONObject.NULL
    is LoggeRythmPersistedSleepSnapshot.Time -> JSONObject().apply {
      put("type", "time")
      put("remainingMs", timer.remainingMs.coerceAtLeast(0L))
      put("fadeOutMs", timer.fadeOutMs)
    }
    is LoggeRythmPersistedSleepSnapshot.MediaItem -> JSONObject().apply {
      put("type", "mediaItem")
      put("index", timer.index)
    }
  }

  /**
   * The per-second payload: no queue, no extras, no preferences. `snapshotRevision`,
   * `currentIndex`, `currentItemId` and `queueLength` let JS check it against the full
   * snapshot it holds before applying it.
   */
  private fun progressJson(player: Player): JSONObject = JSONObject().apply {
    put("schemaVersion", SNAPSHOT_SCHEMA_VERSION)
    put("snapshotRevision", snapshotRevision.get())
    put("playbackState", playbackState(player.playbackState))
    put("isPlaying", player.isPlaying)
    put("positionMs", player.currentPosition.coerceAtLeast(0L))
    put("durationMs", nullableTime(player.duration))
    put("bufferedPositionMs", player.bufferedPosition.coerceAtLeast(0L))
    val currentItem = normalizedCurrentItemSnapshot(
      mediaItemCount = player.mediaItemCount,
      reportedIndex = player.currentMediaItemIndex,
      reportedMediaId = player.currentMediaItem?.mediaId,
    )
    put("currentIndex", currentItem.index ?: JSONObject.NULL)
    put("currentItemId", currentItem.mediaId ?: JSONObject.NULL)
    put("queueLength", player.mediaItemCount)
    put("sleepTimer", sleepTimerJson(LoggeRythmPersistedServiceBridge.publicState().sleepTimer))
    put("errorCode", if (player.playerError == null) JSONObject.NULL else "player-error")
  }

  private fun emitProgress(player: Player) {
    if (listenerCount.get() <= 0 || !reactApplicationContext.hasActiveReactInstance()) return
    val payload = Arguments.createMap().apply {
      putString("progressJson", progressJson(player).toString())
    }
    reactApplicationContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit(PROGRESS_EVENT, payload)
  }

  private fun emitSnapshot(player: Player) {
    if (listenerCount.get() <= 0 || !reactApplicationContext.hasActiveReactInstance()) return
    val payload = Arguments.createMap().apply {
      putString("snapshotJson", snapshotJson(player).toString())
    }
    reactApplicationContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit(SNAPSHOT_EVENT, payload)
  }

  private fun emitPlayerEvent(eventJson: JSONObject) {
    if (listenerCount.get() <= 0 || !reactApplicationContext.hasActiveReactInstance()) return
    val payload = Arguments.createMap().apply { putString("eventJson", eventJson.toString()) }
    reactApplicationContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit(PLAYER_EVENT, payload)
  }

  private fun emitNotificationFavoriteRequest(
    mediaId: String,
    requestedLiked: Boolean,
  ): Boolean {
    if (
      listenerCount.get() <= 0 ||
      invalidated.get() ||
      !reactApplicationContext.hasActiveReactInstance()
    ) {
      return false
    }
    emitPlayerEvent(JSONObject().apply {
      put("schemaVersion", SNAPSHOT_SCHEMA_VERSION)
      put("type", "notification-favorite-request")
      put("itemId", mediaId)
      put("requestedLiked", requestedLiked)
    })
    return true
  }

  private fun shouldRunProgressTicker(player: Player): Boolean =
    LoggeRythmProgressTickerPolicy.shouldRun(
      listenerCount = listenerCount.get(),
      isPlaying = player.isPlaying,
      isBuffering = player.playbackState == Player.STATE_BUFFERING,
      playWhenReady = player.playWhenReady,
      invalidated = invalidated.get(),
    )

  private fun updateProgressTicker() {
    updateProgressTicker(controller)
  }

  private fun updateProgressTicker(player: Player?) {
    if (player == null || !shouldRunProgressTicker(player)) {
      stopProgressTicker()
      return
    }
    if (!progressTickerScheduled) {
      progressTickerScheduled = true
      mainHandler.postDelayed(progressTicker, LoggeRythmProgressTickerPolicy.INTERVAL_MS)
    }
  }

  private fun stopProgressTicker() {
    if (!progressTickerScheduled) return
    mainHandler.removeCallbacks(progressTicker)
    progressTickerScheduled = false
  }

  private fun emitVisualizerFrame(frame: LoggeRythmVisualizerFrame) {
    if (invalidated.get() || !reactApplicationContext.hasActiveReactInstance()) return
    mainHandler.post {
      if (invalidated.get() || !reactApplicationContext.hasActiveReactInstance()) return@post
      val payload = Arguments.createMap().apply {
        putArray(
          "bands",
          Arguments.createArray().apply {
            frame.bands.forEach { band -> pushDouble(band.toDouble()) }
          },
        )
        putDouble("bass", frame.bass.toDouble())
        putDouble("mid", frame.mid.toDouble())
        putDouble("treble", frame.treble.toDouble())
        putDouble("rms", frame.rms.toDouble())
        putDouble("peak", frame.peak.toDouble())
        putDouble("timestampMs", frame.timestampMs.toDouble())
      }
      reactApplicationContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(VISUALIZER_EVENT, payload)
    }
  }

  private fun emitRemoteVolumeChange(event: LoggeRythmRemoteVolumeChangeEvent) {
    if (invalidated.get() || !reactApplicationContext.hasActiveReactInstance()) return
    mainHandler.post {
      if (invalidated.get() || !reactApplicationContext.hasActiveReactInstance()) return@post
      val payload = Arguments.createMap().apply {
        putInt("volume", event.volume)
        putInt("maxVolume", event.maxVolume)
        putDouble("normalizedVolume", event.normalizedVolume)
        putBoolean("muted", event.muted)
        putString("direction", event.direction)
      }
      reactApplicationContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(REMOTE_VOLUME_EVENT, payload)
    }
  }

  private fun emitDeviceVolume(state: LoggeRythmDeviceVolumeState) {
    if (invalidated.get() || !reactApplicationContext.hasActiveReactInstance()) return
    mainHandler.post {
      if (invalidated.get() || !reactApplicationContext.hasActiveReactInstance()) return@post
      reactApplicationContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(DEVICE_VOLUME_EVENT, deviceVolumeMap(state))
    }
  }

  private fun exactIntArgument(value: Double, errorCode: String, promise: Promise): Int? {
    if (!value.isFinite() || value < Int.MIN_VALUE.toDouble() || value > Int.MAX_VALUE.toDouble()) {
      reject(promise, PlayerProtocolException(errorCode))
      return null
    }
    val parsed = value.toInt()
    if (parsed.toDouble() != value) {
      reject(promise, PlayerProtocolException(errorCode))
      return null
    }
    return parsed
  }

  private fun equalizerStateMap(state: LoggeRythmEqualizerState): WritableMap = Arguments.createMap().apply {
    putBoolean("supported", state.supported)
    putInt("audioSessionId", state.audioSessionId)
    putBoolean("enabled", state.enabled)
    putInt("minBandLevelMb", state.minBandLevelMb)
    putInt("maxBandLevelMb", state.maxBandLevelMb)
    putString("preset", state.preset)
    putArray(
      "presets",
      Arguments.createArray().apply { state.presets.forEach(::pushString) },
    )
    putArray(
      "bands",
      Arguments.createArray().apply {
        state.bands.forEach { band ->
          pushMap(
            Arguments.createMap().apply {
              putInt("index", band.index)
              putInt("centerFreqHz", band.centerFreqHz)
              putInt("minFreqHz", band.minFreqHz)
              putInt("maxFreqHz", band.maxFreqHz)
              putInt("levelMb", band.levelMb)
            },
          )
        }
      },
    )
  }

  private fun bassBoostStateMap(state: LoggeRythmBassBoostState): WritableMap = Arguments.createMap().apply {
    putBoolean("supported", state.supported)
    putInt("audioSessionId", state.audioSessionId)
    putBoolean("enabled", state.enabled)
    putInt("strength", state.strength)
  }

  private fun soundRouteStateMap(state: LoggeRythmSoundRouteState): WritableMap =
    Arguments.createMap().apply {
      putBoolean("perDevice", state.perDevice)
      putString("routeKey", state.route.key)
      putString("routeKind", state.route.kind)
      putString("routeName", state.route.name)
      putBoolean("hasOwnProfile", state.hasOwnProfile)
      if (state.error == null) putNull("error") else putString("error", state.error)
    }

  private fun emitSoundRouteState(state: LoggeRythmSoundRouteState) {
    if (invalidated.get() || !reactApplicationContext.hasActiveReactInstance()) return
    mainHandler.post {
      if (invalidated.get() || !reactApplicationContext.hasActiveReactInstance()) return@post
      reactApplicationContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(SOUND_ROUTE_EVENT, soundRouteStateMap(state))
    }
  }

  private fun loudnessStateMap(state: LoggeRythmLoudnessState): WritableMap = Arguments.createMap().apply {
    putBoolean("enabled", state.enabled)
    putString("preset", state.preset)
    putBoolean("enhancerAttached", state.enhancerAttached)
    putInt("currentBoostMb", state.currentBoostMb)
    putDouble("currentVolumeScale", state.currentVolumeScale.toDouble())
    putDouble("currentGainDb", state.currentGainDb)
  }

  private fun crossfadeConfigMap(config: LoggeRythmCrossfadeConfig): WritableMap = Arguments.createMap().apply {
    putBoolean("enabled", config.enabled)
    putDouble("durationSec", config.durationSec)
  }

  private fun diagnosticsConsentMap(consent: LoggeRythmDiagnosticsConsent): WritableMap = Arguments.createMap().apply {
    putBoolean("transitions", consent.transitions)
    putBoolean("audioPerformance", consent.audioPerformance)
    putBoolean("includeTracks", consent.includeTracks)
  }

  /** Wire event values: String, Long/Int (as JS numbers), Boolean, null, and the flat detail map. */
  private fun diagnosticsWireMap(source: Map<String, Any?>): WritableMap = Arguments.createMap().apply {
    source.forEach { (key, value) ->
      when (value) {
        null -> putNull(key)
        is String -> putString(key, value)
        is Boolean -> putBoolean(key, value)
        is Long -> putDouble(key, value.toDouble())
        is Int -> putInt(key, value)
        is Map<*, *> -> {
          @Suppress("UNCHECKED_CAST")
          putMap(key, diagnosticsWireMap(value as Map<String, Any?>))
        }
        else -> throw IllegalStateException("Diagnostics wire field '$key' has unsupported type ${value.javaClass.name}")
      }
    }
  }

  private fun deviceVolumeMap(state: LoggeRythmDeviceVolumeState): WritableMap = Arguments.createMap().apply {
    putDouble("volume", state.volume)
    putInt("step", state.step)
    putInt("maxStep", state.maxStep)
    putBoolean("muted", state.muted)
  }

  private fun remoteVolumeStateMap(state: LoggeRythmRemoteVolumeState): WritableMap = Arguments.createMap().apply {
    putBoolean("active", state.active)
    putInt("currentVolume", state.currentVolume)
    putInt("maxVolume", state.maxVolume)
    putBoolean("muted", state.muted)
    putDouble("normalizedVolume", state.normalizedVolume)
  }

  private fun visualizerStateMap(state: LoggeRythmVisualizerState): WritableMap = Arguments.createMap().apply {
    putBoolean("enabled", state.enabled)
    putInt("bandCount", state.bandCount)
    putInt("audioSessionId", state.audioSessionId)
    putInt("captureSize", state.captureSize)
    putInt("samplingRateMilliHz", state.samplingRateMilliHz)
  }

  private fun reject(promise: Promise, error: Throwable) {
    // Hörjahr errors carry a specific, user-safe message (field path + problem); keep it.
    if (error is LoggeRythmWrappedException && SAFE_CODE.matches(error.code)) {
      promise.reject(error.code, error.message ?: error.code)
      return
    }
    val code = when (error) {
      is PlayerProtocolException -> error.code.takeIf(SAFE_CODE::matches)
      is LoggeRythmCacheException -> error.code.takeIf(SAFE_CODE::matches)
      is LoggeRythmPersistedPlayerException -> error.code.takeIf(SAFE_CODE::matches)
      is LoggeRythmPersistedStateException -> error.code.takeIf(SAFE_CODE::matches)
      is LoggeRythmPlaybackEventJournalException -> error.code.takeIf(SAFE_CODE::matches)
      is LoggeRythmArtworkPaletteException -> error.code.takeIf(SAFE_CODE::matches)
      is LoggeRythmAudioEffectException -> error.code.takeIf(SAFE_CODE::matches)
      is LoggeRythmAudioOutputException -> error.code.takeIf(SAFE_CODE::matches)
      is LoggeRythmVisualizerException -> error.code.takeIf(SAFE_CODE::matches)
      is LoggeRythmShareCardException -> error.code.takeIf(SAFE_CODE::matches)
      else -> null
    } ?: "player-operation-failed"
    promise.reject(code, "Player operation failed: $code")
  }

  private fun nullableTime(value: Long): Any =
    if (value == C.TIME_UNSET || value < 0L) JSONObject.NULL else value

  private fun playbackState(value: Int): String = when (value) {
    Player.STATE_BUFFERING -> "buffering"
    Player.STATE_READY -> "ready"
    Player.STATE_ENDED -> "ended"
    else -> "idle"
  }

  private fun repeatMode(value: Int): String = when (value) {
    Player.REPEAT_MODE_ONE -> "one"
    Player.REPEAT_MODE_ALL -> "all"
    else -> "off"
  }

  private fun transitionReason(value: Int): String = when (value) {
    Player.MEDIA_ITEM_TRANSITION_REASON_AUTO -> "auto"
    Player.MEDIA_ITEM_TRANSITION_REASON_SEEK -> "seek"
    Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT -> "repeat"
    Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED -> "playlist-changed"
    else -> "unknown"
  }

  companion object {
    const val NAME = "LoggeRythmPlayer"
    const val SNAPSHOT_EVENT = "LoggeRythmPlayerSnapshot"
    const val PLAYER_EVENT = "LoggeRythmPlayerEvent"
    const val PROGRESS_EVENT = "LoggeRythmPlayerProgress"
    const val VISUALIZER_EVENT = "LoggeRythmVisualizerFrame"
    const val SOUND_ROUTE_EVENT = "LoggeRythmSoundRoute"
    const val REMOTE_VOLUME_EVENT = "LoggeRythmRemoteVolume"
    const val DEVICE_VOLUME_EVENT = "LoggeRythmDeviceVolume"
    private const val SNAPSHOT_SCHEMA_VERSION = 1
    private const val MAX_JS_SAFE_INTEGER = 9_007_199_254_740_991L
    /** versionCode + install time: frames painted by another build of the app are never reused. */
    private fun wrappedBuildStamp(context: Context): String {
      @Suppress("DEPRECATION")
      val info = context.packageManager.getPackageInfo(context.packageName, 0)
      @Suppress("DEPRECATION")
      val versionCode = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
      return "v$versionCode.${info.lastUpdateTime}"
    }

    private val SAFE_CODE = Regex("[a-z][a-z0-9-]{1,63}")
  }
}
