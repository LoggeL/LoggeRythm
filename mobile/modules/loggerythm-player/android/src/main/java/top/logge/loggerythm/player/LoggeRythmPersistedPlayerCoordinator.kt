package top.logge.loggerythm.player

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.Process
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import java.net.URI
import java.util.ArrayDeque
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import org.json.JSONObject

internal class LoggeRythmPersistedPlayerException(val code: String) :
  IllegalStateException(code)

internal sealed interface LoggeRythmPersistedSleepSnapshot {
  data class Time(val remainingMs: Long, val fadeOutMs: Long) :
    LoggeRythmPersistedSleepSnapshot

  data class MediaItem(val index: Int) : LoggeRythmPersistedSleepSnapshot
}

internal data class LoggeRythmPersistedPublicState(
  val contextShuffleEnabled: Boolean = false,
  val contextShuffleRestoreOrder: List<String> = emptyList(),
  val sleepTimer: LoggeRythmPersistedSleepSnapshot? = null,
  /** `null` preserves the fail-closed distinction between unconfigured and configured-empty. */
  val remoteCapabilities: Set<RemotePlayerCapability>? = null,
)

/** Applies the compatibility-only global-shuffle disable directly to the service player. */
internal fun applyServiceOwnedGlobalShuffleCommand(
  player: ExoPlayer,
  command: PlayerCommand,
): Boolean {
  if (command !== PlayerCommand.DisableGlobalShuffle) return false
  player.shuffleModeEnabled = false
  return true
}

/**
 * One process-local guard for Media3's queue-install callback after encrypted restore.
 *
 * A persisted media ID alone is not provenance: the same stable item can later be selected or
 * replayed legitimately. The guard is therefore armed only while applying a restored timeline,
 * is bound to that exact queue generation, and is consumed by the first matching
 * PLAYLIST_CHANGED callback.
 */
internal class LoggeRythmRestoredPlayEchoGuard {
  private var mediaId: String? = null
  private var queueGeneration = -1L

  fun arm(
    persistedLastPlayMediaId: String?,
    restoredActiveMediaId: String?,
    restoredQueueGeneration: Long,
  ) {
    if (
      persistedLastPlayMediaId != null &&
      persistedLastPlayMediaId == restoredActiveMediaId
    ) {
      mediaId = restoredActiveMediaId
      queueGeneration = restoredQueueGeneration
    } else {
      clear()
    }
  }

  fun shouldEnqueue(
    reason: Int,
    activeMediaId: String,
    activeQueueGeneration: Long,
  ): Boolean {
    val exactRestoreEcho =
      reason == Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED &&
        mediaId == activeMediaId &&
        queueGeneration == activeQueueGeneration
    if (
      reason == Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED ||
      (mediaId != null && queueGeneration != activeQueueGeneration)
    ) {
      clear()
    }
    return !exactRestoreEcho
  }

  fun clear() {
    mediaId = null
    queueGeneration = -1L
  }
}

internal fun retainedRadioTransition(
  mutation: LoggeRythmPlaybackEventJournalMutation,
  context: LoggeRythmPlaybackEventRadioContext,
): Boolean {
  val event = mutation.event as? LoggeRythmRadioPlaybackEvent ?: return false
  return mutation.eventAccepted &&
    event.activeMediaId == context.activeMediaId &&
    event.queueGeneration == context.queueGeneration
}

internal fun LoggeRythmPersistedSleepState?.toPublicSnapshot(
  nowEpochMs: Long,
): LoggeRythmPersistedSleepSnapshot? = when (val value = this) {
  null -> null
  is LoggeRythmPersistedSleepState.Time -> LoggeRythmPersistedSleepSnapshot.Time(
    remainingMs = if (value.triggerAtEpochMs <= nowEpochMs) {
      0L
    } else {
      value.triggerAtEpochMs - nowEpochMs
    },
    fadeOutMs = value.fadeOutMs,
  )
  is LoggeRythmPersistedSleepState.MediaItem ->
    LoggeRythmPersistedSleepSnapshot.MediaItem(value.targetIndex)
}

/** Monotonic lifecycle ticket used to make delayed and I/O callbacks stale after a boundary. */
internal class LoggeRythmPersistedGeneration {
  private var value = 0L

  fun advance(): Long {
    value = if (value == Long.MAX_VALUE) 1L else value + 1L
    return value
  }

  fun current(): Long = value

  fun isCurrent(ticket: Long): Boolean = ticket == value
}

/** One in-flight result callback that ignores duplicate/late completions and settles on close. */
internal class LoggeRythmPendingResult<T> {
  private var callback: ((Result<T>) -> Unit)? = null
  private var closed = false

  fun register(value: (Result<T>) -> Unit): Boolean {
    if (closed || callback != null) return false
    callback = value
    return true
  }

  fun finish(result: Result<T>) {
    val admitted = callback ?: return
    callback = null
    runCatching { admitted(result) }
  }

  fun close(error: Throwable) {
    if (closed) return
    closed = true
    finish(Result.failure(error))
  }
}

/** Overlapping destructive boundaries await one real cache clear and receive its exact result. */
internal class LoggeRythmSharedCacheClear(
  private val start: ((Result<LoggeRythmCacheClearResult>) -> Unit) -> Unit,
) {
  private var pending: MutableList<(Result<LoggeRythmCacheClearResult>) -> Unit>? = null

  fun clear(callback: (Result<LoggeRythmCacheClearResult>) -> Unit) {
    pending?.let { callbacks ->
      callbacks += callback
      return
    }
    val callbacks = mutableListOf(callback)
    pending = callbacks
    fun finish(result: Result<LoggeRythmCacheClearResult>) {
      if (pending !== callbacks) return
      pending = null
      val failures = callbacks.mapNotNull { admitted ->
        runCatching { admitted(result) }.exceptionOrNull()
      }
      if (failures.isNotEmpty()) {
        val error = IllegalStateException("player-cache-clear-callback-failed", failures.first())
        failures.drop(1).forEach(error::addSuppressed)
        throw error
      }
    }
    try {
      start(::finish)
    } catch (error: Exception) {
      if (pending === callbacks) finish(Result.failure(error)) else throw error
    }
  }
}

/**
 * Keeps an externally publishable command policy separate from a snapshot that is only staged on
 * the persistence executor. A staged widening is never returned by [publishableCapabilities], and
 * an interrupted write remains unsafe until either its committed rollback or a destructive clear
 * has completed.
 */
internal class LoggeRythmRemotePolicyDurability {
  private data class StagedUpdate(
    val ticket: Long,
    val capabilities: Set<RemotePlayerCapability>,
  )

  private var generation = 0L
  private var committed: Set<RemotePlayerCapability>? = null
  private var staged: StagedUpdate? = null
  private var unsafeDurableWrite = false

  fun hasStagedUpdate(): Boolean = staged != null

  fun beginUpdate(capabilities: Set<RemotePlayerCapability>): Long {
    check(staged == null) { "remote-policy-update-active" }
    generation = nextGeneration(generation)
    staged = StagedUpdate(generation, capabilities.toSet())
    unsafeDurableWrite = true
    return generation
  }

  fun completeUpdate(ticket: Long, succeeded: Boolean): Boolean {
    val active = staged ?: return false
    if (active.ticket != ticket || generation != ticket) return false
    staged = null
    if (succeeded) {
      committed = active.capabilities.toSet()
      unsafeDurableWrite = false
    }
    return true
  }

  /** Invalidates the staged callback and returns the ticket for its FIFO committed-state rollback. */
  fun cancelUpdateForRollback(): Long? {
    if (staged == null) return null
    generation = nextGeneration(generation)
    staged = null
    unsafeDurableWrite = true
    return generation
  }

  fun completeRollback(ticket: Long, succeeded: Boolean): Boolean {
    if (generation != ticket || staged != null) return false
    if (succeeded) unsafeDurableWrite = false
    return true
  }

  /** Invalidates every staged/rollback completion while preserving whether a write was unsafe. */
  fun beginDestructiveBoundary() {
    generation = nextGeneration(generation)
    staged = null
  }

  fun markDurableState(capabilities: Set<RemotePlayerCapability>?) {
    generation = nextGeneration(generation)
    committed = capabilities?.toSet()
    staged = null
    unsafeDurableWrite = false
  }

  fun capabilitiesForPersistence(): Set<RemotePlayerCapability>? =
    (staged?.capabilities ?: committed)?.toSet()

  /** `null` is deliberately fail-closed while a candidate or rollback is still in flight. */
  fun publishableCapabilities(): Set<RemotePlayerCapability>? =
    if (unsafeDurableWrite) null else committed?.toSet()

  fun requiresClearOnClose(): Boolean = unsafeDurableWrite

  private fun nextGeneration(value: Long): Long =
    if (value == Long.MAX_VALUE) 1L else value + 1L
}

private data class LoggeRythmPlaybackJournalOperation(
  val start: (Long) -> Unit,
  val cancel: (Throwable) -> Unit,
)

internal data class LoggeRythmDeferredNormalSave(
  val ticket: Long,
  val completion: ((Result<Unit>) -> Unit)?,
  val failClosedOnTimelineNotReady: Boolean,
)

/**
 * Main-thread linearization gate for every two-phase journal write. Normal saves are retained
 * until the journal candidate has committed, so no later FIFO write can make an aborted candidate
 * durable. Every candidate is a complete encrypted player snapshot, so structural queue/cache
 * mutations are blocked across its fsync/rename. Natural playback position/index changes remain
 * live and are coalesced into the fresh save after commit. RADIO publication uses the same gate
 * while encrypted state intentionally leads the live Media3 timeline.
 */
internal class LoggeRythmJournalQueueCommitGate {
  private var active = false
  private var queueMutationBlocked = false
  private val deferred = ArrayDeque<LoggeRythmDeferredNormalSave>()

  fun isActive(): Boolean = active
  fun isQueueMutationBlocked(): Boolean = active && queueMutationBlocked

  fun begin(blockQueueMutations: Boolean) {
    check(!active) { "journal-commit-active" }
    active = true
    queueMutationBlocked = blockQueueMutations
  }

  fun deferIfActive(request: LoggeRythmDeferredNormalSave): Boolean {
    if (!active) return false
    deferred.addLast(request)
    return true
  }

  fun finishCommitted(): List<LoggeRythmDeferredNormalSave> {
    check(active) { "journal-commit-inactive" }
    active = false
    queueMutationBlocked = false
    return drain()
  }

  fun cancel(): List<LoggeRythmDeferredNormalSave> {
    active = false
    queueMutationBlocked = false
    return drain()
  }

  private fun drain(): List<LoggeRythmDeferredNormalSave> = buildList {
    while (deferred.isNotEmpty()) add(deferred.removeFirst())
  }
}

/**
 * Serializes the two entry points that can establish the persisted account boundary.
 *
 * The service-only restore cannot know its binding until authenticated ciphertext has been
 * decoded. Exact React binds that arrive meanwhile are therefore retained here and reconciled
 * before the restore is published to any browser waiter. The class is Android-free so the race
 * contract can be exercised deterministically in local JVM tests.
 */
internal class LoggeRythmPersistedBoundaryGate {
  internal enum class BindAdmission { START_EXACT, JOINED_EXACT, DEFERRED_TO_RESTORE }
  internal enum class RestoreAdmission { START_SERVICE_RESTORE, JOINED_EXACT, JOINED_RESTORE }

  private enum class Mode { IDLE, EXACT_BIND, SERVICE_RESTORE, CLOSED }

  private var mode = Mode.IDLE
  private var exactBinding: LoggeRythmPersistedSessionBinding? = null
  private var deferredBinding: LoggeRythmPersistedSessionBinding? = null
  private val exactBindCallbacks = mutableListOf<(Result<Unit>) -> Unit>()
  private val deferredBindCallbacks = mutableListOf<(Result<Unit>) -> Unit>()
  private val restoreCallbacks = mutableListOf<(Result<Boolean>) -> Unit>()

  fun managesActiveBoundary(): Boolean = mode == Mode.EXACT_BIND || mode == Mode.SERVICE_RESTORE

  fun admitBind(
    binding: LoggeRythmPersistedSessionBinding,
    callback: (Result<Unit>) -> Unit,
  ): Result<BindAdmission> = when (mode) {
    Mode.IDLE -> {
      mode = Mode.EXACT_BIND
      exactBinding = binding
      exactBindCallbacks += callback
      Result.success(BindAdmission.START_EXACT)
    }
    Mode.EXACT_BIND -> if (exactBinding == binding) {
      exactBindCallbacks += callback
      Result.success(BindAdmission.JOINED_EXACT)
    } else {
      gateFailure("player-session-binding-active")
    }
    Mode.SERVICE_RESTORE -> if (deferredBinding == null || deferredBinding == binding) {
      deferredBinding = binding
      deferredBindCallbacks += callback
      Result.success(BindAdmission.DEFERRED_TO_RESTORE)
    } else {
      gateFailure("player-session-binding-active")
    }
    Mode.CLOSED -> gateFailure("player-persistence-closed")
  }

  fun admitRestore(callback: (Result<Boolean>) -> Unit): Result<RestoreAdmission> = when (mode) {
    Mode.IDLE -> {
      mode = Mode.SERVICE_RESTORE
      restoreCallbacks += callback
      Result.success(RestoreAdmission.START_SERVICE_RESTORE)
    }
    Mode.EXACT_BIND -> {
      restoreCallbacks += callback
      Result.success(RestoreAdmission.JOINED_EXACT)
    }
    Mode.SERVICE_RESTORE -> {
      restoreCallbacks += callback
      Result.success(RestoreAdmission.JOINED_RESTORE)
    }
    Mode.CLOSED -> gateFailure("player-persistence-closed")
  }

  fun deferredServiceBinding(): LoggeRythmPersistedSessionBinding? =
    deferredBinding.takeIf { mode == Mode.SERVICE_RESTORE }

  fun finishExact(result: Result<Unit>, restored: Boolean) {
    if (mode != Mode.EXACT_BIND) return
    val binds = exactBindCallbacks.toList()
    val restores = restoreCallbacks.toList()
    resetToIdle()
    binds.forEach { callback -> runCatching { callback(result) } }
    val restoreResult = result.map { restored }
    restores.forEach { callback -> runCatching { callback(restoreResult) } }
  }

  fun finishService(result: Result<Boolean>, deferredResult: Result<Unit>) {
    if (mode != Mode.SERVICE_RESTORE) return
    val binds = deferredBindCallbacks.toList()
    val restores = restoreCallbacks.toList()
    resetToIdle()
    binds.forEach { callback -> runCatching { callback(deferredResult) } }
    restores.forEach { callback -> runCatching { callback(result) } }
  }

  /** Settle an interrupted restore/bind explicitly before the owner destroys its session data. */
  fun cancelForDestructiveClear() {
    val interrupted = gateFailure<Unit>("player-session-cleared")
    when (mode) {
      Mode.IDLE -> Unit
      Mode.EXACT_BIND -> finishExact(interrupted, restored = false)
      Mode.SERVICE_RESTORE -> finishService(interrupted.map { false }, interrupted)
      Mode.CLOSED -> throw LoggeRythmPersistedPlayerException("player-persistence-closed")
    }
  }

  fun close() {
    if (mode == Mode.CLOSED) return
    val binds = (exactBindCallbacks + deferredBindCallbacks).toList()
    val restores = restoreCallbacks.toList()
    exactBindCallbacks.clear()
    deferredBindCallbacks.clear()
    restoreCallbacks.clear()
    exactBinding = null
    deferredBinding = null
    mode = Mode.CLOSED
    val error = LoggeRythmPersistedPlayerException("player-persistence-closed")
    binds.forEach { callback -> runCatching { callback(Result.failure(error)) } }
    restores.forEach { callback -> runCatching { callback(Result.failure(error)) } }
  }

  private fun resetToIdle() {
    exactBindCallbacks.clear()
    deferredBindCallbacks.clear()
    restoreCallbacks.clear()
    exactBinding = null
    deferredBinding = null
    mode = Mode.IDLE
  }

  private fun <T> gateFailure(code: String): Result<T> =
    Result.failure(LoggeRythmPersistedPlayerException(code))
}

internal interface LoggeRythmPersistedServiceControl {
  fun bindSession(
    binding: LoggeRythmPersistedSessionBinding,
    callback: (Result<Unit>) -> Unit,
  )

  fun isReady(): Boolean
  fun isQueueMutationBlocked(): Boolean = false
  fun applyAuxiliaryCommand(command: PlayerCommand): Boolean
  fun onCommandApplied(command: PlayerCommand)
  fun onLiveQueueCleared()
  fun onBrowseTreeInstalled(callback: (Result<Unit>) -> Unit)
  fun onRemoteCommandsInstalled(
    capabilities: Set<RemotePlayerCapability>,
    callback: (Result<Unit>) -> Unit,
  )
  fun claimPlaybackEvents(
    maxEvents: Int,
    leaseMs: Long,
    callback: (Result<String>) -> Unit,
  ) {
    callback(Result.failure(LoggeRythmPersistedPlayerException("playback-event-journal-unavailable")))
  }
  fun ackPlaybackEvent(leaseId: String, eventId: String, callback: (Result<Unit>) -> Unit) {
    callback(Result.failure(LoggeRythmPersistedPlayerException("playback-event-journal-unavailable")))
  }
  fun retryPlaybackEvent(
    leaseId: String,
    eventId: String,
    notBeforeEpochMs: Long,
    callback: (Result<Unit>) -> Unit,
  ) {
    callback(Result.failure(LoggeRythmPersistedPlayerException("playback-event-journal-unavailable")))
  }
  fun completeRadioPlaybackEvent(
    leaseId: String,
    eventId: String,
    completion: LoggeRythmRadioPlaybackCompletionSpec,
    callback: (Result<RadioPublication>) -> Unit,
  ) {
    callback(Result.failure(LoggeRythmPersistedPlayerException("playback-event-journal-unavailable")))
  }
  fun syncLikedTrackIds(
    trackIds: Set<String>?,
    callback: (Result<Unit>) -> Unit,
  ) {
    callback(Result.failure(LoggeRythmPersistedPlayerException("player-persistence-unavailable")))
  }
  fun completeFavoritePlaybackEvent(
    leaseId: String,
    eventId: String,
    callback: (Result<Unit>) -> Unit,
  ) {
    callback(Result.failure(LoggeRythmPersistedPlayerException("playback-event-journal-unavailable")))
  }
  fun failFavoritePlaybackEvent(
    leaseId: String,
    eventId: String,
    callback: (Result<Unit>) -> Unit,
  ) {
    callback(Result.failure(LoggeRythmPersistedPlayerException("playback-event-journal-unavailable")))
  }
  fun preparePlaybackJournalWake(
    callback: (Result<LoggeRythmPlaybackJournalWakeDecision>) -> Unit,
  ) {
    callback(Result.failure(LoggeRythmPersistedPlayerException("playback-event-journal-unavailable")))
  }
  fun publicState(): LoggeRythmPersistedPublicState
  fun clearPersistedState(callback: (Result<LoggeRythmCacheClearResult>) -> Unit)
}

/** In-process bridge only. It never carries state, media URLs, headers, cookies, or account IDs. */
internal object LoggeRythmPersistedServiceBridge {
  private val lock = Any()
  private var control: LoggeRythmPersistedServiceControl? = null

  fun attach(value: LoggeRythmPersistedServiceControl) = synchronized(lock) {
    if (control != null && control !== value) {
      throw LoggeRythmPersistedPlayerException("player-persistence-owner-active")
    }
    control = value
  }

  fun detach(value: LoggeRythmPersistedServiceControl) = synchronized(lock) {
    if (control === value) control = null
  }

  fun bindSession(
    binding: LoggeRythmPersistedSessionBinding,
    callback: (Result<Unit>) -> Unit,
  ) {
    val active = synchronized(lock) { control }
    if (active == null) {
      callback(Result.failure(LoggeRythmPersistedPlayerException("player-persistence-unavailable")))
    } else {
      active.bindSession(binding, callback)
    }
  }

  fun isReady(): Boolean = synchronized(lock) { control }?.isReady() == true

  fun isQueueMutationBlocked(): Boolean =
    synchronized(lock) { control }?.isQueueMutationBlocked() == true

  fun applyAuxiliaryCommand(command: PlayerCommand): Boolean {
    val active = synchronized(lock) { control }
      ?: throw LoggeRythmPersistedPlayerException("player-persistence-unavailable")
    return active.applyAuxiliaryCommand(command)
  }

  fun onCommandApplied(command: PlayerCommand) {
    val active = synchronized(lock) { control }
      ?: throw LoggeRythmPersistedPlayerException("player-persistence-unavailable")
    active.onCommandApplied(command)
  }

  fun onLiveQueueCleared() {
    synchronized(lock) { control }?.onLiveQueueCleared()
  }

  fun onBrowseTreeInstalled(callback: (Result<Unit>) -> Unit) {
    val active = synchronized(lock) { control }
    if (active == null) {
      callback(Result.failure(LoggeRythmPersistedPlayerException("player-persistence-unavailable")))
    } else {
      active.onBrowseTreeInstalled(callback)
    }
  }

  fun claimPlaybackEvents(
    maxEvents: Int,
    leaseMs: Long,
    callback: (Result<String>) -> Unit,
  ) {
    val active = synchronized(lock) { control }
    if (active == null) {
      callback(Result.failure(LoggeRythmPersistedPlayerException("player-persistence-unavailable")))
    } else {
      active.claimPlaybackEvents(maxEvents, leaseMs, callback)
    }
  }

  fun ackPlaybackEvent(
    leaseId: String,
    eventId: String,
    callback: (Result<Unit>) -> Unit,
  ) {
    val active = synchronized(lock) { control }
    if (active == null) {
      callback(Result.failure(LoggeRythmPersistedPlayerException("player-persistence-unavailable")))
    } else {
      active.ackPlaybackEvent(leaseId, eventId, callback)
    }
  }

  fun retryPlaybackEvent(
    leaseId: String,
    eventId: String,
    notBeforeEpochMs: Long,
    callback: (Result<Unit>) -> Unit,
  ) {
    val active = synchronized(lock) { control }
    if (active == null) {
      callback(Result.failure(LoggeRythmPersistedPlayerException("player-persistence-unavailable")))
    } else {
      active.retryPlaybackEvent(leaseId, eventId, notBeforeEpochMs, callback)
    }
  }

  fun completeRadioPlaybackEvent(
    leaseId: String,
    eventId: String,
    completion: LoggeRythmRadioPlaybackCompletionSpec,
    callback: (Result<RadioPublication>) -> Unit,
  ) {
    val active = synchronized(lock) { control }
    if (active == null) {
      callback(Result.failure(LoggeRythmPersistedPlayerException("player-persistence-unavailable")))
    } else {
      active.completeRadioPlaybackEvent(leaseId, eventId, completion, callback)
    }
  }

  fun syncLikedTrackIds(
    trackIds: Set<String>?,
    callback: (Result<Unit>) -> Unit,
  ) {
    val active = synchronized(lock) { control }
    if (active == null) {
      callback(Result.failure(LoggeRythmPersistedPlayerException("player-persistence-unavailable")))
    } else {
      active.syncLikedTrackIds(trackIds, callback)
    }
  }

  fun completeFavoritePlaybackEvent(
    leaseId: String,
    eventId: String,
    callback: (Result<Unit>) -> Unit,
  ) {
    val active = synchronized(lock) { control }
    if (active == null) {
      callback(Result.failure(LoggeRythmPersistedPlayerException("player-persistence-unavailable")))
    } else {
      active.completeFavoritePlaybackEvent(leaseId, eventId, callback)
    }
  }

  fun failFavoritePlaybackEvent(
    leaseId: String,
    eventId: String,
    callback: (Result<Unit>) -> Unit,
  ) {
    val active = synchronized(lock) { control }
    if (active == null) {
      callback(Result.failure(LoggeRythmPersistedPlayerException("player-persistence-unavailable")))
    } else {
      active.failFavoritePlaybackEvent(leaseId, eventId, callback)
    }
  }

  fun preparePlaybackJournalWake(
    callback: (Result<LoggeRythmPlaybackJournalWakeDecision>) -> Unit,
  ) {
    val active = synchronized(lock) { control }
    if (active == null) {
      callback(Result.failure(LoggeRythmPersistedPlayerException("player-persistence-unavailable")))
    } else {
      active.preparePlaybackJournalWake(callback)
    }
  }

  fun publicState(): LoggeRythmPersistedPublicState =
    synchronized(lock) { control }?.publicState() ?: LoggeRythmPersistedPublicState()

  fun clearPersistedState(callback: (Result<LoggeRythmCacheClearResult>) -> Unit) {
    val active = synchronized(lock) { control }
    if (active == null) {
      callback(Result.failure(LoggeRythmPersistedPlayerException("player-persistence-unavailable")))
    } else {
      active.clearPersistedState(callback)
    }
  }
}

/**
 * Owns the complete process-death lifecycle for the service player. All public methods and player
 * callbacks run on the main looper; KeyStore, codec, and file operations run on one FIFO executor.
 */
internal class LoggeRythmPersistedPlayerCoordinator(
  context: Context,
  private val player: ExoPlayer,
  clearCache: ((Result<LoggeRythmCacheClearResult>) -> Unit) -> Unit,
  private val nowEpochMs: () -> Long = System::currentTimeMillis,
  private val onFavoriteStateChanged: () -> Unit = {},
  private val onFavoriteSyncFailed: () -> Unit = {},
  private val onSessionLost: (String, Throwable) -> Unit = { _, _ -> },
  private val onJournalFailed: (String, Throwable) -> Unit = { _, _ -> },
  private val onRadioInterrupted: (Boolean) -> Unit = {},
  private val applyLoudnessForMediaId: ((mediaId: String?, isSleepFading: Boolean) -> Float)? = null,
  private val onSleepFadeStarted: (() -> Unit)? = null,
) : LoggeRythmPersistedServiceControl {
  private val sharedCacheClear = LoggeRythmSharedCacheClear(clearCache)

  private val appContext = context.applicationContext
  private val mainHandler = Handler(Looper.getMainLooper())
  private val ioExecutor: ExecutorService = Executors.newSingleThreadExecutor { task ->
    Thread(
      {
        Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
        task.run()
      },
      "LoggeRythmPersistedState",
    )
  }
  private val protocol = LoggeRythmPlayerProtocol(
    listOf(appContext.filesDir, appContext.noBackupFilesDir, appContext.cacheDir),
  )
  private val codec = LoggeRythmPersistedStateCodec(protocol)
  private val generation = LoggeRythmPersistedGeneration()
  private val boundaryGate = LoggeRythmPersistedBoundaryGate()
  private val playbackJournalScheduler = LoggeRythmPlaybackJournalScheduler(appContext)

  private var persistence: LoggeRythmEncryptedPersistence? = null
  private var binding: LoggeRythmPersistedSessionBinding? = null
  var radioRestoreFailed = false
    private set
  private var ready = false
  private var boundaryActive = false
  private var closed = false
  private var contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList())
  private var sleep: LoggeRythmPersistedSleepState? = null
  private val remotePolicyDurability = LoggeRythmRemotePolicyDurability()
  private val playbackEventJournal = LoggeRythmPlaybackEventJournal()
  private var playbackEventsForPersistence: List<LoggeRythmPlaybackEvent> = emptyList()
  private var likedTrackIds: Set<String>? = null
  private var likedTrackIdsForPersistence: Set<String>? = null
  private var lastPlayMediaId: String? = null
  private val restoredPlayEchoGuard = LoggeRythmRestoredPlayEchoGuard()
  private var radioDedupeGeneration = -1L
  private val radioDedupeMediaIds = linkedSetOf<String>()
  private val playbackJournalOperations = ArrayDeque<LoggeRythmPlaybackJournalOperation>()
  private val playbackJournalOperationGeneration = LoggeRythmPersistedGeneration()
  private var playbackJournalOperationActive = false
  private val journalQueueCommitGate = LoggeRythmJournalQueueCommitGate()
  /**
   * True while an externally admitted journal candidate can still win the FIFO encrypted write
   * even though its main-thread commit callback has not run. `close()` must clear in that window,
   * otherwise a caller rejected as closed could observe its candidate after process restart.
   */
  private var playbackJournalUnsafeDurableWrite = false
  private var activePlaybackJournalCancellation: ((Throwable) -> Unit)? = null
  private var lastKnownIndex = C.INDEX_UNSET
  private var fadeBaseVolume: Float? = null
  private val pendingClear = LoggeRythmPendingResult<LoggeRythmCacheClearResult>()

  private val saveRunnable = Runnable {
    if (ready && !boundaryActive && !closed) persistNow(generation.current())
  }
  private val heartbeat = LoggeRythmPositionHeartbeat(
    intervalMs = POSITION_HEARTBEAT_MS,
    postDelayed = { task, delayMs -> mainHandler.postDelayed(task, delayMs) },
    removeCallbacks = { task -> mainHandler.removeCallbacks(task) },
    shouldRun = { isReady() && player.isPlaying },
    persist = { persistNow(generation.current()) },
  )
  private val sleepRunnable = Runnable { handleTimeSleepTick() }
  private val playbackJournalWakeRunnable = Runnable { handlePlaybackJournalWake() }

  private val listener = object : Player.Listener {
    override fun onEvents(player: Player, events: Player.Events) {
      if (!ready || boundaryActive || closed) return
      if (events.contains(Player.EVENT_TIMELINE_CHANGED)) {
        if (!reconcileRuntimeTimeline()) return
        normalizeAuxiliaryForTimeline()
        applyCurrentLoudnessGain()
        notifyFavoriteStateChanged()
        if (!events.contains(Player.EVENT_MEDIA_ITEM_TRANSITION)) {
          maybeEnqueueTailRadioEvent()
        }
      }
      if (events.contains(Player.EVENT_REPEAT_MODE_CHANGED)) {
        maybeEnqueueTailRadioEvent()
      }
      if (events.contains(Player.EVENT_PLAYBACK_STATE_CHANGED)) handleMediaItemSleepAtEnd()

      val persistRelevant =
        events.contains(Player.EVENT_TIMELINE_CHANGED) ||
          events.contains(Player.EVENT_MEDIA_ITEM_TRANSITION) ||
          events.contains(Player.EVENT_POSITION_DISCONTINUITY) ||
          events.contains(Player.EVENT_REPEAT_MODE_CHANGED) ||
          events.contains(Player.EVENT_SHUFFLE_MODE_ENABLED_CHANGED) ||
          events.contains(Player.EVENT_PLAY_WHEN_READY_CHANGED) ||
          events.contains(Player.EVENT_PLAYBACK_STATE_CHANGED)
      if (persistRelevant) {
        val immediate = !player.playWhenReady ||
          player.playbackState == Player.STATE_IDLE ||
          player.playbackState == Player.STATE_ENDED
        requestSave(immediate)
      }
      if (LoggeRythmPositionHeartbeat.affectsSchedule(List(events.size()) { events.get(it) })) {
        heartbeat.sync()
      }
      lastKnownIndex = player.currentMediaItemIndex
    }

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
      if (!ready || boundaryActive || closed) return
      // Individual transition callbacks can precede the aggregate EVENT_TIMELINE_CHANGED event.
      // Reconcile synchronously so an Auto/service-only mutation can never receive an old queue
      // generation in its durable RADIO event.
      if (!reconcileRuntimeTimeline()) return
      applyCurrentLoudnessGain()
      notifyFavoriteStateChanged()
      handleMediaItemTransition(reason)
      enqueuePlaybackEventsForTransition(mediaItem, reason)
      lastKnownIndex = player.currentMediaItemIndex
    }
  }

  init {
    player.addListener(listener)
  }

  override fun bindSession(
    binding: LoggeRythmPersistedSessionBinding,
    callback: (Result<Unit>) -> Unit,
  ) {
    if (closed) {
      callback(failure("player-persistence-closed"))
      return
    }
    try {
      LoggeRythmPersistedSessionBindingPolicy.requireValid(binding)
    } catch (_: Exception) {
      callback(failure("player-session-binding-invalid"))
      return
    }
    if (ready && this.binding == binding) {
      callback(Result.success(Unit))
      return
    }

    if (boundaryActive && !boundaryGate.managesActiveBoundary()) {
      callback(failure("player-session-binding-active"))
      return
    }
    val admission = boundaryGate.admitBind(binding, callback)
    if (admission.isFailure) {
      callback(Result.failure(checkNotNull(admission.exceptionOrNull())))
      return
    }
    when (admission.getOrThrow()) {
      LoggeRythmPersistedBoundaryGate.BindAdmission.JOINED_EXACT,
      LoggeRythmPersistedBoundaryGate.BindAdmission.DEFERRED_TO_RESTORE -> return
      LoggeRythmPersistedBoundaryGate.BindAdmission.START_EXACT -> Unit
    }

    val previousBinding = this.binding
    val previousPersistence = persistence
    val ticket = try {
      beginBoundary(binding)
    } catch (error: Exception) {
      boundaryActive = false
      boundaryGate.finishExact(Result.failure(error), restored = false)
      return
    }
    if (previousBinding != null && previousBinding != binding) {
      clearEncryptedAndCache(previousPersistence) { result ->
        if (!generation.isCurrent(ticket) || closed) return@clearEncryptedAndCache
        result.fold(
          onSuccess = {
            createEmptyBaseline(ticket, binding) { created ->
              boundaryGate.finishExact(created, restored = false)
            }
          },
          onFailure = {
            failSetup(ticket, "account-switch", it) { failed ->
              boundaryGate.finishExact(failed, restored = false)
            }
          },
        )
      }
      return
    }

    val activePersistence = createPersistence(binding)
    persistence = activePersistence
    activePersistence.loadOutcome { result ->
      mainHandler.post {
        if (!generation.isCurrent(ticket) || closed) return@post
        result.fold(
          onSuccess = { outcome ->
            completeLoad(ticket, binding, outcome) { completed, restored ->
              boundaryGate.finishExact(completed, restored)
            }
          },
          onFailure = { error ->
            failSetup(ticket, "bind-load", error) { failed ->
              boundaryGate.finishExact(failed, restored = false)
            }
          },
        )
      }
    }
  }

  /**
   * Cold service-only restore for a trusted media browser. The account binding is accepted only
   * from AES-GCM-authenticated state; no browser/controller value participates in the decision.
   * A later React bind for another exact account still enters the destructive account boundary.
   */
  fun restoreServiceOnly(callback: (Result<Boolean>) -> Unit) {
    if (closed) {
      callback(failure("player-persistence-closed"))
      return
    }
    if (ready) {
      callback(Result.success(true))
      return
    }

    if (boundaryActive && !boundaryGate.managesActiveBoundary()) {
      callback(failure("player-session-binding-active"))
      return
    }
    val admission = boundaryGate.admitRestore(callback)
    if (admission.isFailure) {
      callback(Result.failure(checkNotNull(admission.exceptionOrNull())))
      return
    }
    when (admission.getOrThrow()) {
      LoggeRythmPersistedBoundaryGate.RestoreAdmission.JOINED_EXACT,
      LoggeRythmPersistedBoundaryGate.RestoreAdmission.JOINED_RESTORE -> return
      LoggeRythmPersistedBoundaryGate.RestoreAdmission.START_SERVICE_RESTORE -> Unit
    }

    val ticket = generation.advance()
    ready = false
    boundaryActive = true
    remotePolicyDurability.beginDestructiveBoundary()
    cancelScheduledWork()
    clearLivePlayer(clearSession = true)
    persistence = null
    binding = null
    val bootstrap = createBootstrapPersistence()
    bootstrap.loadOutcome { result ->
      mainHandler.post {
        if (!generation.isCurrent(ticket) || closed) return@post
        result.fold(
          onSuccess = { outcome ->
            when (outcome) {
              is LoggeRythmEncryptedLoadOutcome.Restored -> {
                try {
                  val restoredBinding = outcome.state.sessionBinding
                  val requestedBinding = boundaryGate.deferredServiceBinding()
                  if (requestedBinding != null && requestedBinding != restoredBinding) {
                    discardServiceRestoreForBinding(ticket, bootstrap, requestedBinding)
                  } else {
                    LoggeRythmPlayerRuntime.bindSession(restoredBinding)
                    binding = restoredBinding
                    persistence = createPersistence(restoredBinding)
                    val normalizedExpiredSleep = applyRestoredState(outcome.state)
                    markReady(ticket) { marked ->
                      if (marked.isSuccess && normalizedExpiredSleep) {
                        requestSave(immediate = true)
                      }
                      boundaryGate.finishService(marked.map { true }, marked)
                    }
                  }
                } catch (error: Exception) {
                  failSetup(ticket, "restore-apply", error) { failed ->
                    boundaryGate.finishService(failed.map { false }, failed)
                  }
                }
              }
              LoggeRythmEncryptedLoadOutcome.Absent,
              is LoggeRythmEncryptedLoadOutcome.DiscardedInvalid -> {
                reportDiscardedState("restore-load", outcome)
                clearEncryptedAndCache(bootstrap) { cleared ->
                  if (!generation.isCurrent(ticket) || closed) return@clearEncryptedAndCache
                  val requestedBinding = boundaryGate.deferredServiceBinding()
                  if (cleared.isSuccess && requestedBinding != null) {
                    createServiceEmptyBaseline(ticket, requestedBinding)
                  } else {
                    if (cleared.isSuccess) remotePolicyDurability.markDurableState(null)
                    boundaryActive = false
                    val result = cleared.map { false }
                    boundaryGate.finishService(result, cleared.map { Unit })
                  }
                }
              }
            }
          },
          onFailure = { error ->
            failSetup(ticket, "restore-load", error) { failed ->
              boundaryGate.finishService(failed.map { false }, failed)
            }
          },
        )
      }
    }
  }

  override fun isReady(): Boolean = ready && !boundaryActive && !closed

  override fun isQueueMutationBlocked(): Boolean =
    journalQueueCommitGate.isQueueMutationBlocked()

  override fun applyAuxiliaryCommand(command: PlayerCommand): Boolean {
    requireReady()
    if (applyServiceOwnedGlobalShuffleCommand(player, command)) return true
    when (command) {
      is PlayerCommand.SetQueuePersistenceState -> {
        val proposed = LoggeRythmPersistedContextShuffle(
          command.contextShuffleEnabled,
          command.contextShuffleRestoreOrder.toList(),
        )
        validateCandidate(contextShuffle = proposed, sleep = sleep)
        contextShuffle = proposed
      }
      is PlayerCommand.SleepAfterTime -> {
        if (player.mediaItemCount == 0) operationFailure("sleep-empty-queue")
        val deadline = try {
          Math.addExact(nowEpochMs(), command.durationMs)
        } catch (_: ArithmeticException) {
          operationFailure("sleep-duration-invalid")
        }
        val proposed = LoggeRythmPersistedSleepState.Time(deadline, command.fadeOutMs)
        validateCandidate(contextShuffle = contextShuffle, sleep = proposed)
        replaceSleep(proposed)
      }
      is PlayerCommand.SleepAfterMediaItemAtIndex -> {
        if (command.index !in 0 until player.mediaItemCount) operationFailure("sleep-index-invalid")
        val proposed = LoggeRythmPersistedSleepState.MediaItem(
          targetIndex = command.index,
          followsCurrentItem = command.index == player.currentMediaItemIndex,
        )
        validateCandidate(contextShuffle = contextShuffle, sleep = proposed)
        replaceSleep(proposed)
      }
      PlayerCommand.CancelSleepTimer -> {
        replaceSleep(null)
        maybeEnqueueTailRadioEvent()
      }
      is PlayerCommand.SetAutoRadioEnabled -> {
        // Account-synced preference mirrored locally for background/Auto sessions.
        LoggeRythmAutoRadioPreference.setEnabled(appContext, command.enabled)
        if (command.enabled) {
          radioDedupeMediaIds.clear()
          maybeEnqueueTailRadioEvent()
        }
        return true
      }
      else -> return false
    }
    requestSave(immediate = true)
    return true
  }

  override fun onCommandApplied(command: PlayerCommand) {
    requireReady()
    when (command) {
      is PlayerCommand.SetQueue,
      is PlayerCommand.ReplaceQueue -> {
        contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList())
        normalizeAuxiliaryForTimeline()
        applyCurrentLoudnessGain()
        requestSave(immediate = false)
      }
      is PlayerCommand.AddQueueItems,
      is PlayerCommand.MoveQueueItem,
      is PlayerCommand.ReorderUpcomingItems,
      is PlayerCommand.RemoveQueueItems,
      is PlayerCommand.ReplaceQueueItem -> {
        normalizeAuxiliaryForTimeline()
        applyCurrentLoudnessGain()
        requestSave(immediate = false)
      }
      PlayerCommand.ClearQueue -> {
        contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList())
        replaceSleep(null)
        requestSave(immediate = true)
      }
      PlayerCommand.Pause, PlayerCommand.Stop -> requestSave(immediate = true)
      PlayerCommand.Play,
      is PlayerCommand.SeekTo,
      PlayerCommand.SkipToNext,
      PlayerCommand.SkipToPrevious,
      is PlayerCommand.SkipToIndex,
      is PlayerCommand.SetRepeatMode -> requestSave(immediate = false)
      PlayerCommand.DisableGlobalShuffle,
      is PlayerCommand.SetCommands -> Unit
      PlayerCommand.RefreshSnapshot -> Unit
      is PlayerCommand.SetQueuePersistenceState,
      is PlayerCommand.SleepAfterTime,
      is PlayerCommand.SleepAfterMediaItemAtIndex,
      PlayerCommand.CancelSleepTimer,
      is PlayerCommand.SetAutoRadioEnabled -> Unit
    }
  }

  override fun onLiveQueueCleared() {
    if (!isReady()) return
    contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList())
    replaceSleep(null)
    requestSave(immediate = true)
  }

  override fun onBrowseTreeInstalled(callback: (Result<Unit>) -> Unit) {
    if (!isReady()) {
      callback(failure("player-session-not-ready"))
      return
    }
    mainHandler.removeCallbacks(saveRunnable)
    saveCurrentState(generation.current(), callback)
  }

  override fun onRemoteCommandsInstalled(
    capabilities: Set<RemotePlayerCapability>,
    callback: (Result<Unit>) -> Unit,
  ) {
    if (!isReady()) {
      callback(failure("player-session-not-ready"))
      return
    }
    if (remotePolicyDurability.hasStagedUpdate()) {
      callback(failure("player-command-policy-update-active"))
      return
    }
    val policyTicket = remotePolicyDurability.beginUpdate(capabilities)
    mainHandler.removeCallbacks(saveRunnable)
    saveCurrentState(
      ticket = generation.current(),
      completion = { result ->
        if (!remotePolicyDurability.completeUpdate(policyTicket, result.isSuccess)) {
          callback(failure("player-persistence-stale"))
        } else {
          callback(result)
        }
      },
      failClosedOnTimelineNotReady = true,
    )
  }

  override fun claimPlaybackEvents(
    maxEvents: Int,
    leaseMs: Long,
    callback: (Result<String>) -> Unit,
  ) {
    val settle = oncePlaybackJournalResult(callback)
    enqueuePlaybackJournalOperation(
      start = { operationTicket ->
        prunePlaybackJournal(operationTicket) { pruned ->
          val result = if (pruned.isFailure) {
            Result.failure(checkNotNull(pruned.exceptionOrNull()))
          } else {
            runCatching {
              val activeBinding = binding ?: operationFailure("player-session-unbound")
              playbackEventJournal.claim(activeBinding, maxEvents, leaseMs, nowEpochMs())
            }
          }
          settle(result)
          schedulePlaybackJournalWake(immediateEligible = false)
          finishPlaybackJournalOperation(operationTicket)
        }
      },
      cancel = { error -> settle(Result.failure(error)) },
    )
  }

  override fun ackPlaybackEvent(
    leaseId: String,
    eventId: String,
    callback: (Result<Unit>) -> Unit,
  ) {
    val settle = oncePlaybackJournalResult(callback)
    enqueuePlaybackJournalOperation(
      start = { operationTicket ->
        val mutation = try {
          playbackEventJournal.previewAck(leaseId, eventId, nowEpochMs())
        } catch (error: Exception) {
          settle(Result.failure(error))
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        persistPlaybackJournalMutation(operationTicket, mutation, lastPlayMediaId) { result ->
          settle(result)
          schedulePlaybackJournalWake(immediateEligible = false)
          finishPlaybackJournalOperation(operationTicket)
        }
      },
      cancel = { error -> settle(Result.failure(error)) },
    )
  }

  override fun retryPlaybackEvent(
    leaseId: String,
    eventId: String,
    notBeforeEpochMs: Long,
    callback: (Result<Unit>) -> Unit,
  ) {
    val settle = oncePlaybackJournalResult(callback)
    enqueuePlaybackJournalOperation(
      start = { operationTicket ->
        val now = nowEpochMs()
        if (
          notBeforeEpochMs < now ||
          notBeforeEpochMs > now + PLAYBACK_EVENT_MAX_RETRY_DELAY_MS
        ) {
          settle(failure("retry-time-invalid"))
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        val mutation = try {
          playbackEventJournal.previewRetry(
            leaseId,
            eventId,
            notBeforeEpochMs,
            now,
          )
        } catch (error: Exception) {
          settle(Result.failure(error))
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        persistPlaybackJournalMutation(operationTicket, mutation, lastPlayMediaId) { result ->
          settle(result)
          schedulePlaybackJournalWake(immediateEligible = false)
          finishPlaybackJournalOperation(operationTicket)
        }
      },
      cancel = { error -> settle(Result.failure(error)) },
    )
  }

  /**
   * WorkManager entry point. No binding or event data is accepted from the worker: this first
   * restores the exact account boundary from authenticated ciphertext, durably prunes the native
   * journal, and only then reports whether the empty-payload Headless drain may run.
   */
  override fun preparePlaybackJournalWake(
    callback: (Result<LoggeRythmPlaybackJournalWakeDecision>) -> Unit,
  ) {
    val settle = oncePlaybackJournalResult(callback)
    restoreServiceOnly { restored ->
      restored.fold(
        onSuccess = { hasAuthenticatedState ->
          if (!hasAuthenticatedState) {
            playbackJournalScheduler.cancel()
            settle(Result.success(LoggeRythmPlaybackJournalWakeDecision.EMPTY))
            return@fold
          }
          enqueuePlaybackJournalOperation(
            start = { operationTicket ->
              prunePlaybackJournal(operationTicket) { pruned ->
                val decision = if (pruned.isFailure) {
                  Result.failure(checkNotNull(pruned.exceptionOrNull()))
                } else {
                  runCatching {
                    val now = nowEpochMs()
                    when (val wakeAt = playbackEventJournal.nextWakeAtMs(now)) {
                      null -> LoggeRythmPlaybackJournalWakeDecision.EMPTY
                      else -> if (wakeAt <= now) {
                        LoggeRythmPlaybackJournalWakeDecision.DISPATCH
                      } else {
                        LoggeRythmPlaybackJournalWakeDecision.WAITING
                      }
                    }
                  }
                }
                schedulePlaybackJournalWake()
                settle(decision)
                finishPlaybackJournalOperation(operationTicket)
              }
            },
            cancel = { error -> settle(Result.failure(error)) },
          )
        },
        onFailure = { error -> settle(Result.failure(error)) },
      )
    }
  }

  override fun completeRadioPlaybackEvent(
    leaseId: String,
    eventId: String,
    completion: LoggeRythmRadioPlaybackCompletionSpec,
    callback: (Result<RadioPublication>) -> Unit,
  ) {
    val settle = oncePlaybackJournalResult(callback)
    enqueuePlaybackJournalOperation(
      start = { operationTicket ->
        val mutation = try {
          playbackEventJournal.previewAck(leaseId, eventId, nowEpochMs())
        } catch (error: Exception) {
          settle(Result.failure(error))
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        if (!mutation.changed) {
          settle(Result.success(RadioPublication.PUBLISHED))
          schedulePlaybackJournalWake(immediateEligible = false)
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        val event = mutation.event as? LoggeRythmRadioPlaybackEvent
        if (
          event == null ||
          completion.expectedQueueGeneration != event.queueGeneration ||
          completion.expectedActiveMediaId != event.activeMediaId
        ) {
          playbackEventJournal.abort(mutation)
          settle(failure("radio-completion-event-mismatch"))
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }

        val activeIndex = player.currentMediaItemIndex
        val currentMediaId = player.currentMediaItem?.mediaId
        val currentSource = LoggeRythmPlayerRuntime.queueSources()
          .firstOrNull { it.id == currentMediaId }
        val currentSourceExtendable = try {
          currentSource != null &&
            radioExtensionEligible(
              currentSource.extrasJson,
              LoggeRythmAutoRadioPreference.isEnabled(appContext),
              player.repeatMode,
            )
        } catch (error: Exception) {
          playbackEventJournal.abort(mutation)
          settle(Result.failure(error))
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        val liveEventStillCurrent =
          LoggeRythmPlayerRuntime.currentQueueGeneration() == event.queueGeneration &&
            currentMediaId == event.activeMediaId &&
            activeIndex in 0 until player.mediaItemCount &&
            !isSleepAfterActiveTrack(activeIndex) &&
            currentSourceExtendable &&
            player.mediaItemCount - activeIndex <= 2
        val shouldAppend = liveEventStillCurrent && completion.items.isNotEmpty()
        if (!shouldAppend) {
          persistPlaybackJournalMutation(operationTicket, mutation, lastPlayMediaId) { result ->
            settle(result.map { RadioPublication.PUBLISHED })
            schedulePlaybackJournalWake(immediateEligible = false)
            finishPlaybackJournalOperation(operationTicket)
          }
          return@enqueuePlaybackJournalOperation
        }

        val lifecycleTicket = generation.current()
        val expectedQueueGeneration = event.queueGeneration
        val nextQueueGeneration = if (
          expectedQueueGeneration in 0 until PLAYBACK_EVENT_MAX_SAFE_INTEGER
        ) {
          expectedQueueGeneration + 1L
        } else {
          playbackEventJournal.abort(mutation)
          settle(failure("queue-generation-invalid"))
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        val candidateState = try {
          val currentState = captureState()
          if (currentState.playbackJournalQueueGeneration != expectedQueueGeneration) {
            operationFailure("radio-completion-generation-mismatch")
          }
          currentState.copy(
            queue = currentState.queue + completion.items.map(PlayerItemSpec::toPersistedQueueItem),
            playbackEventJournal = mutation.candidateEvents.toList(),
            lastPlayMediaId = lastPlayMediaId,
            playbackJournalQueueGeneration = nextQueueGeneration,
          ).also { candidate ->
            // Validate origins, cookies, IDs, size budgets, and the complete state schema before
            // the commit gate is raised or any encrypted byte is replaced.
            codec.encode(candidate).fill(0)
          }
        } catch (_: Exception) {
          playbackEventJournal.abort(mutation)
          settle(failure("radio-completion-candidate-invalid"))
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }

        val persistCandidate = {
          playbackEventsForPersistence = mutation.candidateEvents.toList()
          playbackJournalUnsafeDurableWrite = true
          journalQueueCommitGate.begin(blockQueueMutations = true)
          mainHandler.removeCallbacks(saveRunnable)
          saveCapturedState(lifecycleTicket, candidateState) { result ->
            if (result.isFailure) {
              runCatching { playbackEventJournal.abort(mutation) }
              if (
                playbackJournalOperationGeneration.isCurrent(operationTicket) &&
                isReady()
              ) {
                playbackEventsForPersistence = playbackEventJournal.snapshot(nowEpochMs())
              }
              settle(
                Result.failure(
                  result.exceptionOrNull() ?: operationError("player-persistence-save-failed"),
                ),
              )
              finishPlaybackJournalOperation(operationTicket)
              return@saveCapturedState
            }

            val outcome = RadioPublisher.publish(
              stillBound = {
                generation.isCurrent(lifecycleTicket) &&
                  playbackJournalOperationGeneration.isCurrent(operationTicket) && isReady() &&
                  binding == candidateState.sessionBinding &&
                  LoggeRythmPlayerRuntime.currentSessionBinding() == candidateState.sessionBinding
              },
              report = { step -> onJournalFailed("radio-publish", operationError(step.code)) },
              replaceQueue = {
                // A user skip or seek may have landed during the encrypted write. Retain the
                // live position only for an exact media ID at the same committed index.
                val liveIndex = player.currentMediaItemIndex
                val liveId = player.currentMediaItem?.mediaId
                val replacement = candidateState.copy(
                  contextShuffle = contextShuffle,
                  repeatMode = playerRepeatMode(player.repeatMode),
                  sleep = sleep,
                  browseTree = LoggeRythmPlayerRuntime.persistedBrowseTree(),
                  remoteCapabilities = remotePolicyDurability.capabilitiesForPersistence(),
                  likedTrackIds = likedTrackIdsForPersistence?.toSet(),
                ).withRadioPlayhead(liveIndex, liveId, player.currentPosition)
                ready = false
                cancelScheduledWork()
                // replace() reconciles the remaining leases, including in-flight hearts. This
                // RADIO event is already acknowledged in replacement.playbackEventJournal.
                playbackEventJournal.abort(mutation)
                applyRestoredState(replacement, preserveLeases = true)
                check(player.mediaItemCount == replacement.queue.size)
                check(player.currentMediaItemIndex == replacement.activeIndex)
                check(player.currentMediaItem?.mediaId == replacement.queue[checkNotNull(replacement.activeIndex)].id)
                markReady(lifecycleTicket) { it.getOrThrow() }
              },
            ) {
              at(RadioPublishStep.GENERATION) {
                check(LoggeRythmPlayerRuntime.currentQueueGeneration() == expectedQueueGeneration)
              }
              val previousCount = player.mediaItemCount
              val resumeAppendedTail = shouldResumeAppendedRadioTail(
                playbackState = player.playbackState,
                activeIndex = player.currentMediaItemIndex,
                previousCount = previousCount,
                playWhenReady = player.playWhenReady,
                sleepStopsAtActiveTrack = isSleepAfterActiveTrack(player.currentMediaItemIndex),
                appendedCount = completion.items.size,
              )
              val appended = at(RadioPublishStep.APPEND) {
                LoggeRythmPlayerRuntime.appendQueue(completion.items)
              }
              at(RadioPublishStep.VERIFY_GENERATION) {
                check(LoggeRythmPlayerRuntime.currentQueueGeneration() == nextQueueGeneration)
              }
              at(RadioPublishStep.TIMELINE) { player.addMediaItems(appended) }
              at(RadioPublishStep.VERIFY_TIMELINE) {
                check(player.mediaItemCount == candidateState.queue.size)
                appended.forEachIndexed { index, item ->
                  check(player.getMediaItemAt(previousCount + index).mediaId == item.mediaId)
                }
              }
              if (resumeAppendedTail) at(RadioPublishStep.RESUME) {
                player.seekTo(previousCount, 0L)
                player.prepare()
                player.play()
              }
              at(RadioPublishStep.JOURNAL) {
                playbackEventJournal.commit(mutation)
                playbackEventsForPersistence = playbackEventJournal.snapshot(nowEpochMs())
                playbackJournalUnsafeDurableWrite = false
              }
            }
            if (outcome == RadioPublication.SUPERSEDED || outcome == RadioPublication.REOPEN) {
              // Resolve before cancelling pending work. The acknowledged radio must never retry.
              settle(Result.success(outcome))
              if (outcome == RadioPublication.REOPEN) {
                radioRestoreFailed = true
                failClosedAfterDurableJournalPublish(
                  lifecycleTicket,
                  operationError(RadioPublishStep.RESTORE.code),
                )
                onRadioInterrupted(false)
              }
              finishPlaybackJournalOperation(operationTicket)
              return@saveCapturedState
            }
            flushDeferredNormalSavesAfterJournalCommit(forceSave = true)
            settle(Result.success(outcome))
            if (outcome == RadioPublication.RESTORED) onRadioInterrupted(true)
            schedulePlaybackJournalWake(immediateEligible = false)
            finishPlaybackJournalOperation(operationTicket)
          }
        }
        LoggeRythmPlaybackJournalDurableAdmission.admit(
          candidateNonempty = mutation.candidateEvents.isNotEmpty(),
          prearm = playbackJournalScheduler::prearm,
          persist = {
            if (
              !playbackJournalOperationGeneration.isCurrent(operationTicket) ||
              !isReady()
            ) {
              runCatching { playbackEventJournal.abort(mutation) }
              settle(failure("playback-journal-work-commit-stale"))
              finishPlaybackJournalOperation(operationTicket)
              return@admit
            }
            persistCandidate()
          },
          reject = { error ->
            runCatching { playbackEventJournal.abort(mutation) }
            settle(Result.failure(error))
            finishPlaybackJournalOperation(operationTicket)
          },
        )
      },
      cancel = { error -> settle(Result.failure(error)) },
    )
  }

  override fun syncLikedTrackIds(
    trackIds: Set<String>?,
    callback: (Result<Unit>) -> Unit,
  ) {
    val settle = oncePlaybackJournalResult(callback)
    val normalized = trackIds?.toSet()
    enqueuePlaybackJournalOperation(
      start = { operationTicket ->
        val mutation = try {
          playbackEventJournal.previewPrune(nowEpochMs())
        } catch (error: Exception) {
          settle(Result.failure(error))
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        persistPlaybackJournalMutation(
          operationTicket = operationTicket,
          mutation = mutation,
          candidateLastPlayMediaId = lastPlayMediaId,
          updateLikedTrackIds = true,
          candidateLikedTrackIds = normalized,
        ) { result ->
          if (result.isSuccess) notifyFavoriteStateChanged()
          settle(result)
          finishPlaybackJournalOperation(operationTicket)
        }
      },
      cancel = { error -> settle(Result.failure(error)) },
    )
  }

  fun enqueueFavoriteToggle(
    mediaId: String,
    track: LoggeRythmPlaybackEventTrackMetadata,
    requestedLiked: Boolean,
    callback: (Result<Unit>) -> Unit,
  ) {
    val settle = oncePlaybackJournalResult(callback)
    enqueuePlaybackJournalOperation(
      start = { operationTicket ->
        val mutation = try {
          playbackEventJournal.previewEnqueueFavorite(
            track = track,
            mediaId = mediaId,
            requestedLiked = requestedLiked,
            nowMs = nowEpochMs(),
          )
        } catch (error: Exception) {
          settle(Result.failure(error))
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        persistPlaybackJournalMutation(
          operationTicket = operationTicket,
          mutation = mutation,
          candidateLastPlayMediaId = lastPlayMediaId,
        ) { result ->
          if (result.isSuccess) {
            notifyFavoriteStateChanged()
            schedulePlaybackJournalWake()
            // Best-effort fast foreground wake when React is mounted; native durable lease +
            // Headless JS / WorkManager remain authoritative if no foreground listener exists.
            runCatching { LoggeRythmNotificationFavoriteEventBridge.emit(mediaId, requestedLiked) }
          }
          settle(result)
          finishPlaybackJournalOperation(operationTicket)
        }
      },
      cancel = { error -> settle(Result.failure(error)) },
    )
  }

  override fun completeFavoritePlaybackEvent(
    leaseId: String,
    eventId: String,
    callback: (Result<Unit>) -> Unit,
  ) {
    val settle = oncePlaybackJournalResult(callback)
    enqueuePlaybackJournalOperation(
      start = { operationTicket ->
        val mutation = try {
          playbackEventJournal.previewAck(leaseId, eventId, nowEpochMs())
        } catch (error: Exception) {
          settle(Result.failure(error))
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        if (!mutation.changed) {
          settle(Result.success(Unit))
          schedulePlaybackJournalWake(immediateEligible = false)
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        val event = mutation.event as? LoggeRythmFavoritePlaybackEvent
        if (event == null) {
          playbackEventJournal.abort(mutation)
          settle(failure("favorite-completion-event-mismatch"))
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        val nextLikedTrackIds = likedTrackIds?.let { current ->
          if (event.requestedLiked) current + event.track.id else current - event.track.id
        }
        persistPlaybackJournalMutation(
          operationTicket = operationTicket,
          mutation = mutation,
          candidateLastPlayMediaId = lastPlayMediaId,
          updateLikedTrackIds = true,
          candidateLikedTrackIds = nextLikedTrackIds,
        ) { result ->
          if (result.isSuccess) notifyFavoriteStateChanged()
          settle(result)
          val hasPendingFavorite = runCatching {
            playbackEventJournal.pendingFavorites(nowEpochMs()).isNotEmpty()
          }.getOrDefault(false)
          schedulePlaybackJournalWake(immediateEligible = hasPendingFavorite)
          finishPlaybackJournalOperation(operationTicket)
        }
      },
      cancel = { error -> settle(Result.failure(error)) },
    )
  }

  override fun failFavoritePlaybackEvent(
    leaseId: String,
    eventId: String,
    callback: (Result<Unit>) -> Unit,
  ) {
    val settle = oncePlaybackJournalResult(callback)
    enqueuePlaybackJournalOperation(
      start = { operationTicket ->
        val mutation = try {
          playbackEventJournal.previewAck(leaseId, eventId, nowEpochMs())
        } catch (error: Exception) {
          settle(Result.failure(error))
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        if (!mutation.changed) {
          settle(Result.success(Unit))
          schedulePlaybackJournalWake(immediateEligible = false)
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        if (mutation.event !is LoggeRythmFavoritePlaybackEvent) {
          playbackEventJournal.abort(mutation)
          settle(failure("favorite-failure-event-mismatch"))
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        persistPlaybackJournalMutation(
          operationTicket = operationTicket,
          mutation = mutation,
          candidateLastPlayMediaId = lastPlayMediaId,
        ) { result ->
          if (result.isSuccess) {
            notifyFavoriteStateChanged()
            runCatching(onFavoriteSyncFailed)
          }
          settle(result)
          val hasPendingFavorite = runCatching {
            playbackEventJournal.pendingFavorites(nowEpochMs()).isNotEmpty()
          }.getOrDefault(false)
          schedulePlaybackJournalWake(immediateEligible = hasPendingFavorite)
          finishPlaybackJournalOperation(operationTicket)
        }
      },
      cancel = { error -> settle(Result.failure(error)) },
    )
  }

  fun currentFavoriteProjection(): Pair<Set<String>?, Map<String, Boolean>> {
    if (!isReady()) return null to emptyMap()
    val pending = try {
      playbackEventJournal.pendingFavorites(nowEpochMs())
    } catch (_: Exception) {
      emptyMap()
    }
    return likedTrackIds?.toSet() to pending
  }

  fun resolveTrackMetadataForMediaId(mediaId: String): LoggeRythmPlaybackEventTrackMetadata? {
    val source = LoggeRythmPlayerRuntime.queueSources().firstOrNull { it.id == mediaId }
      ?: LoggeRythmPlayerRuntime.browseTree().nodes[mediaId]?.source
      ?: return null
    return playbackEventTrackMetadata(source)
  }

  fun resolveTrackIdForMediaId(mediaId: String): String? =
    resolveTrackMetadataForMediaId(mediaId)?.id

  /**
   * Cancels a not-yet-acknowledged command policy and queues the last committed policy behind its
   * already-admitted write on the same FIFO executor. The live policy stays fail-closed until that
   * rollback is durable (or a later acknowledged update supersedes it).
   */
  fun cancelPendingRemoteCommandUpdate() {
    if (closed) return
    val rollbackTicket = remotePolicyDurability.cancelUpdateForRollback() ?: return
    mainHandler.removeCallbacks(saveRunnable)
    saveCurrentState(
      ticket = generation.current(),
      completion = { result ->
        remotePolicyDurability.completeRollback(rollbackTicket, result.isSuccess)
      },
      failClosedOnTimelineNotReady = true,
    )
  }

  override fun publicState(): LoggeRythmPersistedPublicState {
    return LoggeRythmPersistedPublicState(
      contextShuffleEnabled = contextShuffle.enabled,
      contextShuffleRestoreOrder = contextShuffle.restoreOrder.toList(),
      sleepTimer = sleep.toPublicSnapshot(nowEpochMs()),
      remoteCapabilities = remotePolicyDurability.publishableCapabilities(),
    )
  }

  override fun clearPersistedState(
    callback: (Result<LoggeRythmCacheClearResult>) -> Unit,
  ) {
    if (closed) {
      callback(failure("player-persistence-closed"))
      return
    }
    if (boundaryActive && !boundaryGate.managesActiveBoundary()) {
      callback(failure("player-cleanup-active"))
      return
    }
    if (!pendingClear.register(callback)) {
      callback(failure("player-cleanup-active"))
      return
    }
    radioRestoreFailed = false
    val ticket = generation.advance()
    try {
      ready = false
      boundaryActive = true
      remotePolicyDurability.beginDestructiveBoundary()
      cancelScheduledWork()
      // Signed-out startup may clear while Media3's notification controller is loading a cold
      // service restore. Destruction owns the new generation; fail those restore/bind waiters and
      // prevent their late I/O completion from bringing the cleared account back.
      boundaryGate.cancelForDestructiveClear()
      clearLivePlayer(clearSession = true)
      val toClear = persistence
      persistence = null
      binding = null
      clearEncryptedAndCache(toClear) { result ->
        if (!generation.isCurrent(ticket) || closed) return@clearEncryptedAndCache
        if (result.isSuccess) remotePolicyDurability.markDurableState(null)
        boundaryActive = false
        pendingClear.finish(result)
      }
    } catch (error: Exception) {
      if (generation.isCurrent(ticket) && !closed) {
        boundaryActive = false
        pendingClear.finish(Result.failure(error))
      }
    }
  }

  fun close() {
    if (closed) return
    val requiresUnsafeDurableClear =
      remotePolicyDurability.requiresClearOnClose() || playbackJournalUnsafeDurableWrite
    if (requiresUnsafeDurableClear) playbackJournalScheduler.cancel()
    closed = true
    generation.advance()
    ready = false
    boundaryActive = true
    cancelScheduledWork()
    player.removeListener(listener)
    restoreFadeVolume()
    LoggeRythmPlayerRuntime.clearSessionAndAllData()
    boundaryGate.close()
    pendingClear.close(operationError("player-persistence-closed"))
    resetPlaybackJournalState(operationError("player-persistence-closed"))
    // Admit the clear behind all earlier saves, then wait before onDestroy can expose a new service
    // instance. Thus a policy rejected with `player-persistence-closed` cannot win a cold restore.
    val unsafePolicyClear = if (requiresUnsafeDurableClear) {
      CountDownLatch(1).also { completed ->
        val completion: (Result<Unit>) -> Unit = { firstAttempt ->
          if (firstAttempt.isFailure) clearRawEncryptedArtifactsSynchronously()
          completed.countDown()
        }
        try {
          val active = persistence
          if (active == null) clearRawEncryptedArtifacts(completion) else active.clear(completion)
        } catch (_: Exception) {
          clearRawEncryptedArtifactsSynchronously()
          completed.countDown()
        }
      }
    } else {
      null
    }
    // Let admitted work finish; lifecycle tickets make every late callback stale.
    ioExecutor.shutdown()
    unsafePolicyClear?.let(::awaitUninterruptibly)
  }

  private fun beginBoundary(nextBinding: LoggeRythmPersistedSessionBinding): Long {
    val ticket = generation.advance()
    ready = false
    boundaryActive = true
    remotePolicyDurability.beginDestructiveBoundary()
    playbackJournalScheduler.cancel()
    cancelScheduledWork()
    clearLivePlayer(clearSession = false)
    LoggeRythmPlayerRuntime.bindSession(nextBinding)
    binding = nextBinding
    persistence = null
    contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList())
    sleep = null
    return ticket
  }

  private fun completeLoad(
    ticket: Long,
    binding: LoggeRythmPersistedSessionBinding,
    outcome: LoggeRythmEncryptedLoadOutcome,
    callback: (Result<Unit>, Boolean) -> Unit,
  ) {
    when (outcome) {
      is LoggeRythmEncryptedLoadOutcome.Restored -> {
        try {
          val normalizedExpiredSleep = applyRestoredState(outcome.state)
          markReady(ticket) { marked -> callback(marked, true) }
          if (normalizedExpiredSleep) requestSave(immediate = true)
        } catch (error: Exception) {
          failSetup(ticket, "bind-apply", error) { failed -> callback(failed, false) }
        }
      }
      LoggeRythmEncryptedLoadOutcome.Absent,
      is LoggeRythmEncryptedLoadOutcome.DiscardedInvalid -> {
        reportDiscardedState("bind-load", outcome)
        sharedCacheClear.clear { cacheResult ->
          mainHandler.post {
            if (!generation.isCurrent(ticket) || closed) return@post
            cacheResult.fold(
              onSuccess = { cleared ->
                if (!cleared.verified) {
                  failSetup(ticket, "bind-cache-clear", operationError("player-cache-clear-unverified")) { failed ->
                    callback(failed, false)
                  }
                } else {
                  createEmptyBaseline(ticket, binding) { created -> callback(created, false) }
                }
              },
              onFailure = {
                failSetup(ticket, "bind-cache-clear", it) { failed -> callback(failed, false) }
              },
            )
          }
        }
      }
    }
  }

  private fun createEmptyBaseline(
    ticket: Long,
    binding: LoggeRythmPersistedSessionBinding,
    callback: (Result<Unit>) -> Unit,
  ) {
    if (!generation.isCurrent(ticket) || closed) return
    val active = createPersistence(binding)
    persistence = active
    active.save(emptyState(binding)) { result ->
      mainHandler.post {
        if (!generation.isCurrent(ticket) || closed) return@post
        result.fold(
          onSuccess = {
            remotePolicyDurability.markDurableState(null)
            playbackJournalUnsafeDurableWrite = false
            markReady(ticket, callback)
          },
          onFailure = { failSetup(ticket, "baseline-save", it, callback) },
        )
      }
    }
  }

  /**
   * An exact React binding that arrived while authenticated restore was reading account A wins
   * before A is installed in the runtime. The old ciphertext/key and cache are destroyed first;
   * only then is an empty baseline for the requested account made ready.
   */
  private fun discardServiceRestoreForBinding(
    ticket: Long,
    bootstrap: LoggeRythmEncryptedPersistence,
    requestedBinding: LoggeRythmPersistedSessionBinding,
  ) {
    clearEncryptedAndCache(bootstrap) { cleared ->
      if (!generation.isCurrent(ticket) || closed) return@clearEncryptedAndCache
      cleared.fold(
        onSuccess = { createServiceEmptyBaseline(ticket, requestedBinding) },
        onFailure = { error ->
          failSetup(ticket, "restore-discard", error) { failed ->
            boundaryGate.finishService(failed.map { false }, failed)
          }
        },
      )
    }
  }

  private fun createServiceEmptyBaseline(
    ticket: Long,
    requestedBinding: LoggeRythmPersistedSessionBinding,
  ) {
    if (!generation.isCurrent(ticket) || closed) return
    try {
      LoggeRythmPlayerRuntime.bindSession(requestedBinding)
      binding = requestedBinding
      persistence = null
      contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList())
      sleep = null
    } catch (error: Exception) {
      failSetup(ticket, "restore-baseline", error) { failed ->
        boundaryGate.finishService(failed.map { false }, failed)
      }
      return
    }
    createEmptyBaseline(ticket, requestedBinding) { created ->
      boundaryGate.finishService(created.map { false }, created)
    }
  }

  private fun markReady(ticket: Long, callback: (Result<Unit>) -> Unit) {
    if (!generation.isCurrent(ticket) || closed) return
    boundaryActive = false
    radioRestoreFailed = false
    ready = true
    lastKnownIndex = player.currentMediaItemIndex
    scheduleSleep()
    heartbeat.sync()
    schedulePlaybackJournalWake()
    notifyFavoriteStateChanged()
    callback(Result.success(Unit))
    if (player.mediaItemCount > 0) {
      maybeEnqueueTailRadioEvent()
    }
  }

  private fun applyRestoredState(
    state: LoggeRythmPersistedPlayerState,
    preserveLeases: Boolean = false,
  ): Boolean {
    if (state.sessionBinding != binding) operationFailure("session-binding-mismatch")
    player.pause()
    player.stop()
    player.repeatMode = persistedRepeatMode(state.repeatMode)
    player.shuffleModeEnabled = false
    val mediaItems = LoggeRythmPlayerRuntime.installQueue(
      state.queue.map { it.toPlayerItemSpec() },
    )
    if (mediaItems.isEmpty()) {
      player.clearMediaItems()
    } else {
      player.setMediaItems(mediaItems, checkNotNull(state.activeIndex), state.positionMs)
      player.prepare()
      player.pause()
    }
    contextShuffle = state.contextShuffle
    sleep = state.sleep
    state.browseTree?.let(LoggeRythmPlayerRuntime::installBrowseTree)
    remotePolicyDurability.markDurableState(state.remoteCapabilities)
    val normalizedJournal = LoggeRythmPlaybackEventJournal.normalize(
      state.playbackEventJournal,
      nowEpochMs(),
    )
    val restoredQueueGeneration = LoggeRythmPlayerRuntime.currentQueueGeneration()
    val restoredActiveMediaId = state.activeIndex?.let { index -> state.queue[index].id }
    val rebasedJournal = LoggeRythmPlaybackEventJournal.rebaseRestoredRadioEvents(
      events = normalizedJournal,
      persistedQueueGeneration = state.playbackJournalQueueGeneration,
      restoredQueueGeneration = restoredQueueGeneration,
      restoredActiveMediaId = restoredActiveMediaId,
      nowMs = nowEpochMs(),
    )
    playbackEventJournal.replace(
      rebasedJournal,
      nowEpochMs(),
      invalidateLeases = !preserveLeases,
    )
    playbackJournalUnsafeDurableWrite = false
    playbackEventsForPersistence = playbackEventJournal.snapshot(nowEpochMs())
    likedTrackIds = state.likedTrackIds?.toSet()
    likedTrackIdsForPersistence = likedTrackIds
    lastPlayMediaId = state.lastPlayMediaId
    restoredPlayEchoGuard.arm(
      persistedLastPlayMediaId = state.lastPlayMediaId,
      restoredActiveMediaId = restoredActiveMediaId,
      restoredQueueGeneration = restoredQueueGeneration,
    )
    radioDedupeGeneration = restoredQueueGeneration
    radioDedupeMediaIds.clear()
    rebasedJournal.filterIsInstance<LoggeRythmRadioPlaybackEvent>()
      .filter { it.queueGeneration == restoredQueueGeneration }
      .forEach { radioDedupeMediaIds += it.activeMediaId }
    val normalizedExpiredSleep = sleep is LoggeRythmPersistedSleepState.Time &&
      (sleep as LoggeRythmPersistedSleepState.Time).triggerAtEpochMs <= nowEpochMs()
    if (normalizedExpiredSleep) {
      sleep = null
    }
    return normalizedExpiredSleep || rebasedJournal != state.playbackEventJournal
  }

  private fun validateCandidate(
    contextShuffle: LoggeRythmPersistedContextShuffle,
    sleep: LoggeRythmPersistedSleepState?,
  ) {
    val encoded = codec.encode(captureState(contextShuffle, sleep))
    encoded.fill(0)
  }

  private fun captureState(
    contextShuffle: LoggeRythmPersistedContextShuffle = this.contextShuffle,
    sleep: LoggeRythmPersistedSleepState? = this.sleep,
  ): LoggeRythmPersistedPlayerState {
    val activeBinding = binding ?: operationFailure("player-session-unbound")
    val timeline = List(player.mediaItemCount, player::getMediaItemAt)
    val sources = LoggeRythmPlayerRuntime.captureQueue(timeline)
    if (sources.isEmpty()) {
      return LoggeRythmPersistedPlayerState(
        sessionBinding = activeBinding,
        queue = emptyList(),
        activeIndex = null,
        positionMs = 0L,
        repeatMode = playerRepeatMode(player.repeatMode),
        contextShuffle = contextShuffle,
        sleep = sleep,
        browseTree = LoggeRythmPlayerRuntime.persistedBrowseTree(),
        remoteCapabilities = remotePolicyDurability.capabilitiesForPersistence(),
        playbackEventJournal = playbackEventsForPersistence.toList(),
        lastPlayMediaId = lastPlayMediaId,
        playbackJournalQueueGeneration = LoggeRythmPlayerRuntime.currentQueueGeneration(),
        likedTrackIds = likedTrackIdsForPersistence?.toSet(),
      )
    }
    val activeIndex = player.currentMediaItemIndex
    if (activeIndex !in sources.indices) operationFailure("player-timeline-not-ready")
    return LoggeRythmPersistedPlayerState(
      sessionBinding = activeBinding,
      queue = sources.map(PlayerItemSpec::toPersistedQueueItem),
      activeIndex = activeIndex,
      positionMs = player.currentPosition.coerceAtLeast(0L),
      repeatMode = playerRepeatMode(player.repeatMode),
      contextShuffle = contextShuffle,
      sleep = sleep,
      browseTree = LoggeRythmPlayerRuntime.persistedBrowseTree(),
      remoteCapabilities = remotePolicyDurability.capabilitiesForPersistence(),
      playbackEventJournal = playbackEventsForPersistence.toList(),
      lastPlayMediaId = lastPlayMediaId,
      playbackJournalQueueGeneration = LoggeRythmPlayerRuntime.currentQueueGeneration(),
      likedTrackIds = likedTrackIdsForPersistence?.toSet(),
    )
  }

  private fun emptyState(binding: LoggeRythmPersistedSessionBinding) =
    LoggeRythmPersistedPlayerState(
      sessionBinding = binding,
      queue = emptyList(),
      activeIndex = null,
      positionMs = 0L,
      repeatMode = "off",
      contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList()),
      sleep = null,
      browseTree = null,
      remoteCapabilities = null,
      playbackEventJournal = emptyList(),
      lastPlayMediaId = null,
      playbackJournalQueueGeneration = LoggeRythmPlayerRuntime.currentQueueGeneration(),
      likedTrackIds = null,
    )

  private fun requestSave(immediate: Boolean) {
    if (!isReady()) return
    mainHandler.removeCallbacks(saveRunnable)
    if (immediate) mainHandler.post(saveRunnable)
    else mainHandler.postDelayed(saveRunnable, SAVE_DEBOUNCE_MS)
  }

  private fun persistNow(ticket: Long) {
    saveCurrentState(ticket, completion = null)
  }

  private fun saveCurrentState(
    ticket: Long,
    completion: ((Result<Unit>) -> Unit)?,
    failClosedOnTimelineNotReady: Boolean = false,
  ) {
    if (!generation.isCurrent(ticket) || !isReady()) {
      completion?.invoke(failure("player-persistence-stale"))
      return
    }
    if (
      journalQueueCommitGate.deferIfActive(
        LoggeRythmDeferredNormalSave(ticket, completion, failClosedOnTimelineNotReady),
      )
    ) {
      // The durable candidate contains a future queue generation while Media3 intentionally still
      // exposes the old queue. Capturing here would enqueue a later ciphertext rollback. Coalesce
      // every listener/heartbeat/policy save until publish has made the candidate live.
      return
    }
    val state = try {
      captureState()
    } catch (error: LoggeRythmPersistedPlayerException) {
      if (error.code == "player-timeline-not-ready" && !failClosedOnTimelineNotReady) {
        requestSave(immediate = false)
        completion?.invoke(failure("player-timeline-not-ready"))
      } else {
        failClosedAfterSave(ticket, "capture", error)
        completion?.invoke(Result.failure(error))
      }
      return
    } catch (error: Exception) {
      failClosedAfterSave(ticket, "capture", error)
      completion?.invoke(failure("player-persistence-save-failed"))
      return
    }
    saveCapturedState(ticket, state, completion)
  }

  /**
   * Writes an already validated main-thread snapshot. Radio completion uses this entry point to
   * persist its candidate queue before publishing that queue to the runtime sidecars or Media3.
   */
  private fun saveCapturedState(
    ticket: Long,
    state: LoggeRythmPersistedPlayerState,
    completion: ((Result<Unit>) -> Unit)?,
  ) {
    if (!generation.isCurrent(ticket) || !isReady()) {
      completion?.invoke(failure("player-persistence-stale"))
      return
    }
    val active = persistence ?: run {
      failClosedAfterSave(ticket, "save", operationError("player-persistence-unavailable"))
      completion?.invoke(failure("player-persistence-unavailable"))
      return
    }
    try {
      active.save(state) { result ->
        mainHandler.post {
          if (!generation.isCurrent(ticket) || closed) {
            completion?.invoke(failure("player-persistence-stale"))
            return@post
          }
          if (result.isFailure) {
            failClosedAfterSave(ticket, "save", checkNotNull(result.exceptionOrNull()))
            completion?.invoke(failure("player-persistence-save-failed"))
          } else {
            completion?.invoke(Result.success(Unit))
          }
        }
      }
    } catch (error: Exception) {
      failClosedAfterSave(ticket, "save", error)
      completion?.invoke(failure("player-persistence-save-failed"))
    }
  }

  /**
   * Runs only after a saved journal candidate has committed. Deferred callers share one fresh
   * capture; RADIO additionally forces it to record index/position changes during candidate I/O.
   */
  private fun flushDeferredNormalSavesAfterJournalCommit(forceSave: Boolean) {
    val requests = journalQueueCommitGate.finishCommitted()
    if (!forceSave && requests.isEmpty()) return
    val failClosedOnTimelineNotReady =
      requests.any(LoggeRythmDeferredNormalSave::failClosedOnTimelineNotReady)
    saveCurrentState(
      ticket = generation.current(),
      completion = { result ->
        requests.forEach { request ->
          if (generation.isCurrent(request.ticket) || result.isFailure) {
            request.completion?.invoke(result)
          } else {
            request.completion?.invoke(failure("player-persistence-stale"))
          }
        }
      },
      failClosedOnTimelineNotReady = failClosedOnTimelineNotReady,
    )
  }

  private fun cancelDeferredNormalSaves(cause: Throwable) {
    journalQueueCommitGate.cancel().forEach { request ->
      request.completion?.let { completion ->
        runCatching { completion(Result.failure(cause)) }
      }
    }
  }

  private fun failClosedAfterSave(ticket: Long, stage: String, cause: Throwable) {
    if (!generation.isCurrent(ticket) || closed) return
    onSessionLost(stage, cause)
    generation.advance()
    ready = false
    boundaryActive = true
    remotePolicyDurability.beginDestructiveBoundary()
    cancelScheduledWork()
    clearLivePlayer(clearSession = true)
    val toClear = persistence
    persistence = null
    binding = null
    clearEncryptedAndCache(toClear) { result ->
      if (result.isSuccess) remotePolicyDurability.markDurableState(null)
      if (!closed) boundaryActive = false
    }
  }

  /**
   * The encrypted radio-completion candidate is already the source of truth at this point. If
   * publishing its sidecars or Media3 timeline fails, preserve that ciphertext and force an exact
   * rebind/restore instead of clearing the committed queue or exposing a split live state.
   */
  private fun failClosedAfterDurableJournalPublish(ticket: Long, cause: Throwable) {
    if (!generation.isCurrent(ticket) || closed) return
    onSessionLost("journal-publish", cause)
    generation.advance()
    ready = false
    boundaryActive = false
    remotePolicyDurability.beginDestructiveBoundary()
    cancelScheduledWork()
    restoreFadeVolume()
    player.pause()
    player.stop()
    player.clearMediaItems()
    LoggeRythmPlayerRuntime.clearSessionAndAllData()
    contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList())
    sleep = null
    lastKnownIndex = C.INDEX_UNSET
    likedTrackIds = null
    likedTrackIdsForPersistence = null
    resetPlaybackJournalState(cause)
    notifyFavoriteStateChanged()
    // The candidate itself is durable and accepted; a same-account restore will publish it as one
    // coherent queue. This flag only represents writes whose callback can still be rejected.
    playbackJournalUnsafeDurableWrite = false
  }

  /** The stored queue was deleted as unusable: the listener sees an empty player, so say why. */
  private fun reportDiscardedState(stage: String, outcome: LoggeRythmEncryptedLoadOutcome) {
    if (outcome !is LoggeRythmEncryptedLoadOutcome.DiscardedInvalid) return
    onSessionLost("$stage-discarded", LoggeRythmPersistedStateException(outcome.reason))
  }

  private fun failSetup(
    ticket: Long,
    stage: String,
    cause: Throwable,
    callback: (Result<Unit>) -> Unit,
  ) {
    if (!generation.isCurrent(ticket) || closed) return
    onSessionLost(stage, cause)
    val failure = when (cause) {
      is LoggeRythmPersistedPlayerException -> cause
      is LoggeRythmPersistedStateException -> operationError(cause.code)
      is LoggeRythmPlaybackEventJournalException -> operationError(cause.code)
      else -> operationError("player-persistence-setup-failed")
    }
    val cleanupTicket = generation.advance()
    ready = false
    boundaryActive = true
    remotePolicyDurability.beginDestructiveBoundary()
    cancelScheduledWork()
    clearLivePlayer(clearSession = true)
    val toClear = persistence
    persistence = null
    binding = null
    clearEncryptedAndCache(toClear) { result ->
      if (!generation.isCurrent(cleanupTicket) || closed) return@clearEncryptedAndCache
      if (result.isSuccess) remotePolicyDurability.markDurableState(null)
      boundaryActive = false
      callback(Result.failure(failure))
    }
  }

  private fun clearEncryptedAndCache(
    activePersistence: LoggeRythmEncryptedPersistence?,
    callback: (Result<LoggeRythmCacheClearResult>) -> Unit,
  ) {
    var encryptedResult: Result<Unit>? = null
    var cacheResult: Result<LoggeRythmCacheClearResult>? = null
    var completed = false

    fun finishIfComplete() {
      if (completed) return
      val encrypted = encryptedResult ?: return
      val cache = cacheResult ?: return
      completed = true
      val combinedFailure = encrypted.exceptionOrNull() ?: cache.exceptionOrNull()
      val cleared = cache.getOrNull()
      when {
        combinedFailure != null -> callback(Result.failure(combinedFailure))
        cleared == null || !cleared.verified ->
          callback(failure("player-cache-clear-unverified"))
        else -> {
          playbackJournalUnsafeDurableWrite = false
          playbackJournalScheduler.cancel()
          callback(Result.success(cleared))
        }
      }
    }

    val encryptedCallback: (Result<Unit>) -> Unit = { result ->
      mainHandler.post {
        encryptedResult = result
        finishIfComplete()
      }
    }
    if (activePersistence != null) {
      activePersistence.clear(encryptedCallback)
    } else {
      clearRawEncryptedArtifacts(encryptedCallback)
    }
    sharedCacheClear.clear { result ->
      mainHandler.post {
        cacheResult = result
        finishIfComplete()
      }
    }
  }

  private fun clearRawEncryptedArtifacts(callback: (Result<Unit>) -> Unit) {
    try {
      ioExecutor.execute {
        callback(clearRawEncryptedArtifactsSynchronously())
      }
    } catch (error: Exception) {
      callback(Result.failure(error))
    }
  }

  private fun clearRawEncryptedArtifactsSynchronously(): Result<Unit> {
    var failure: Exception? = null
    try {
      LoggeRythmEncryptedAndroidKeyStoreCipher().clearKey()
    } catch (error: Exception) {
      failure = error
    }
    try {
      LoggeRythmEncryptedAndroidBlobFile(appContext).clear()
    } catch (error: Exception) {
      failure?.addSuppressed(error) ?: run { failure = error }
    }
    return failure?.let { Result.failure(it) } ?: Result.success(Unit)
  }

  private fun awaitUninterruptibly(completed: CountDownLatch) {
    var interrupted = false
    while (true) {
      try {
        completed.await()
        break
      } catch (_: InterruptedException) {
        interrupted = true
      }
    }
    if (interrupted) Thread.currentThread().interrupt()
  }

  private fun clearLivePlayer(clearSession: Boolean) {
    restoreFadeVolume()
    player.pause()
    player.stop()
    player.clearMediaItems()
    if (clearSession) LoggeRythmPlayerRuntime.clearSessionAndAllData()
    else LoggeRythmPlayerRuntime.clearAllHeadersAndBrowseTree()
    contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList())
    sleep = null
    lastKnownIndex = C.INDEX_UNSET
    likedTrackIds = null
    likedTrackIdsForPersistence = null
    resetPlaybackJournalState()
    notifyFavoriteStateChanged()
  }

  private fun notifyFavoriteStateChanged() {
    runCatching(onFavoriteStateChanged)
  }

  private fun reconcileRuntimeTimeline(): Boolean = try {
    val timeline = List(player.mediaItemCount, player::getMediaItemAt)
    LoggeRythmPlayerRuntime.captureQueue(timeline)
    true
  } catch (error: Exception) {
    failClosedAfterSave(generation.current(), "timeline", error)
    false
  }

  private fun enqueuePlaybackJournalOperation(
    start: (Long) -> Unit,
    cancel: (Throwable) -> Unit,
  ) {
    if (!isReady()) {
      cancel(operationError("player-session-not-ready"))
      return
    }
    playbackJournalOperations.addLast(LoggeRythmPlaybackJournalOperation(start, cancel))
    startNextPlaybackJournalOperation()
  }

  private fun startNextPlaybackJournalOperation() {
    if (playbackJournalOperationActive || !isReady()) return
    val operation = playbackJournalOperations.pollFirst() ?: return
    val operationTicket = playbackJournalOperationGeneration.advance()
    playbackJournalOperationActive = true
    activePlaybackJournalCancellation = operation.cancel
    try {
      operation.start(operationTicket)
    } catch (error: Exception) {
      operation.cancel(error)
      finishPlaybackJournalOperation(operationTicket)
    }
  }

  private fun finishPlaybackJournalOperation(operationTicket: Long) {
    if (!playbackJournalOperationGeneration.isCurrent(operationTicket)) return
    playbackJournalOperationActive = false
    activePlaybackJournalCancellation = null
    startNextPlaybackJournalOperation()
  }

  private fun cancelPlaybackJournalOperations(cause: Throwable) {
    playbackJournalOperationGeneration.advance()
    val activeCancellation = activePlaybackJournalCancellation
    activePlaybackJournalCancellation = null
    playbackJournalOperationActive = false
    activeCancellation?.invoke(cause)
    while (playbackJournalOperations.isNotEmpty()) {
      playbackJournalOperations.removeFirst().cancel(cause)
    }
  }

  private fun <T> oncePlaybackJournalResult(
    callback: (Result<T>) -> Unit,
  ): (Result<T>) -> Unit {
    var settled = false
    return { result ->
      if (!settled) {
        settled = true
        runCatching { callback(result) }
      }
    }
  }

  private fun persistPlaybackJournalMutation(
    operationTicket: Long,
    mutation: LoggeRythmPlaybackEventJournalMutation,
    candidateLastPlayMediaId: String?,
    wakePrearmed: Boolean = false,
    updateLikedTrackIds: Boolean = false,
    candidateLikedTrackIds: Set<String>? = likedTrackIdsForPersistence,
    callback: (Result<Unit>) -> Unit,
  ) {
    if (!playbackJournalOperationGeneration.isCurrent(operationTicket) || !isReady()) {
      if (mutation.changed) runCatching { playbackEventJournal.abort(mutation) }
      callback(failure("player-persistence-stale"))
      return
    }
    val previousLastPlayMediaId = lastPlayMediaId
    val previousLikedTrackIds = likedTrackIdsForPersistence
    val nextLikedTrackIds = if (updateLikedTrackIds) candidateLikedTrackIds?.toSet() else previousLikedTrackIds
    val likedChanged = updateLikedTrackIds && nextLikedTrackIds != previousLikedTrackIds
    val stateChanged = mutation.changed || candidateLastPlayMediaId != previousLastPlayMediaId || likedChanged
    if (!stateChanged) {
      callback(Result.success(Unit))
      return
    }
    if (!wakePrearmed && mutation.candidateEvents.isNotEmpty()) {
      LoggeRythmPlaybackJournalDurableAdmission.admit(
        candidateNonempty = true,
        prearm = playbackJournalScheduler::prearm,
        persist = {
          if (
            !playbackJournalOperationGeneration.isCurrent(operationTicket) ||
            !isReady()
          ) {
            if (mutation.changed) runCatching { playbackEventJournal.abort(mutation) }
            callback(failure("playback-journal-work-commit-stale"))
            return@admit
          }
          persistPlaybackJournalMutation(
            operationTicket = operationTicket,
            mutation = mutation,
            candidateLastPlayMediaId = candidateLastPlayMediaId,
            wakePrearmed = true,
            updateLikedTrackIds = updateLikedTrackIds,
            candidateLikedTrackIds = candidateLikedTrackIds,
            callback = callback,
          )
        },
        reject = { error ->
          if (mutation.changed) runCatching { playbackEventJournal.abort(mutation) }
          callback(Result.failure(error))
        },
      )
      return
    }
    playbackEventsForPersistence = mutation.candidateEvents.toList()
    lastPlayMediaId = candidateLastPlayMediaId
    if (updateLikedTrackIds) likedTrackIdsForPersistence = nextLikedTrackIds
    val lifecycleTicket = generation.current()
    val candidateState = try {
      captureState().also { candidate -> codec.encode(candidate).fill(0) }
    } catch (_: Exception) {
      if (mutation.changed) runCatching { playbackEventJournal.abort(mutation) }
      playbackEventsForPersistence = playbackEventJournal.snapshot(nowEpochMs())
      lastPlayMediaId = previousLastPlayMediaId
      if (updateLikedTrackIds) likedTrackIdsForPersistence = previousLikedTrackIds
      callback(failure("playback-event-candidate-invalid"))
      return
    }
    playbackJournalUnsafeDurableWrite = true
    // The candidate is a complete encrypted player snapshot. Structural queue commands must not
    // race its fsync/rename or a crash could resurrect the candidate's older queue/headers.
    journalQueueCommitGate.begin(blockQueueMutations = true)
    mainHandler.removeCallbacks(saveRunnable)
    saveCapturedState(
      ticket = lifecycleTicket,
      state = candidateState,
      completion = { result ->
        if (result.isFailure) {
          if (mutation.changed) runCatching { playbackEventJournal.abort(mutation) }
          if (playbackJournalOperationGeneration.isCurrent(operationTicket) && isReady()) {
            playbackEventsForPersistence = playbackEventJournal.snapshot(nowEpochMs())
            lastPlayMediaId = previousLastPlayMediaId
            if (updateLikedTrackIds) likedTrackIdsForPersistence = previousLikedTrackIds
            playbackJournalUnsafeDurableWrite = false
          }
          if (journalQueueCommitGate.isActive()) {
            cancelDeferredNormalSaves(
              result.exceptionOrNull() ?: operationError("player-persistence-save-failed"),
            )
          }
          callback(Result.failure(result.exceptionOrNull() ?: operationError("player-persistence-save-failed")))
          return@saveCapturedState
        }
        try {
          if (mutation.changed) playbackEventJournal.commit(mutation)
          playbackEventsForPersistence = playbackEventJournal.snapshot(nowEpochMs())
          if (updateLikedTrackIds) {
            likedTrackIds = nextLikedTrackIds
            likedTrackIdsForPersistence = likedTrackIds
          }
          playbackJournalUnsafeDurableWrite = false
          flushDeferredNormalSavesAfterJournalCommit(forceSave = false)
          callback(Result.success(Unit))
        } catch (error: Exception) {
          failClosedAfterSave(generation.current(), "journal-commit", error)
          callback(failure("playback-event-commit-failed"))
        }
      },
    )
  }

  /**
   * Reports an event that did not reach the encrypted journal. A cancelled operation is no loss of
   * its own: the account boundary, close or failed save that cancelled it already said so.
   */
  private fun reportJournalFailure(operationTicket: Long, stage: String, result: Result<Unit>) {
    val error = result.exceptionOrNull() ?: return
    if (!playbackJournalOperationGeneration.isCurrent(operationTicket) || !isReady()) return
    onJournalFailed(stage, error)
  }

  private fun prunePlaybackJournal(
    operationTicket: Long,
    callback: (Result<Unit>) -> Unit,
  ) {
    val mutation = try {
      playbackEventJournal.previewPrune(nowEpochMs())
    } catch (error: Exception) {
      callback(Result.failure(error))
      return
    }
    persistPlaybackJournalMutation(
      operationTicket,
      mutation,
      lastPlayMediaId,
      callback = callback,
    )
  }

  private fun schedulePlaybackJournalWake(immediateEligible: Boolean = true) {
    mainHandler.removeCallbacks(playbackJournalWakeRunnable)
    if (!isReady()) return
    val now = nowEpochMs()
    val wakeAt = try {
      playbackEventJournal.nextWakeAtMs(now)
    } catch (error: Exception) {
      onJournalFailed("wake", error)
      return
    } ?: run {
      playbackJournalScheduler.cancel()
      return
    }
    val target = if (wakeAt <= now && !immediateEligible) {
      now + PLAYBACK_EVENT_DISPATCH_RETRY_MS
    } else {
      wakeAt
    }
    val localDelay = (target - now).coerceAtLeast(0L)
    val workerRunning = playbackJournalScheduler.isWorkerRunning()
    val persistentDelay = if (workerRunning && localDelay == 0L) {
      PLAYBACK_EVENT_DISPATCH_RETRY_MS
    } else {
      localDelay
    }
    runCatching { playbackJournalScheduler.schedule(persistentDelay) }
      .onFailure { onJournalFailed("schedule", it) } // the handler wake below still runs
    if (workerRunning) return
    mainHandler.postDelayed(playbackJournalWakeRunnable, localDelay)
  }

  private fun handlePlaybackJournalWake() {
    if (!isReady()) return
    val now = nowEpochMs()
    val wakeAt = try {
      playbackEventJournal.nextWakeAtMs(now)
    } catch (error: Exception) {
      onJournalFailed("wake", error)
      return
    } ?: return
    if (wakeAt > now) {
      mainHandler.postDelayed(playbackJournalWakeRunnable, wakeAt - now)
      return
    }
    enqueuePlaybackJournalOperation(
      start = { operationTicket ->
        prunePlaybackJournal(operationTicket) { result ->
          reportJournalFailure(operationTicket, "prune", result)
          if (result.isSuccess) {
            val afterPrune = playbackEventJournal.nextWakeAtMs(nowEpochMs())
            if (afterPrune != null && afterPrune <= nowEpochMs()) {
              // Dispatch is never an acknowledgement. A denied background-service start leaves
              // ciphertext untouched and receives a real Handler retry.
              LoggeRythmPlaybackEventHeadlessService.tryStart(appContext)
            }
          }
          schedulePlaybackJournalWake(immediateEligible = false)
          finishPlaybackJournalOperation(operationTicket)
        }
      },
      cancel = {},
    )
  }

  private fun normalizeAuxiliaryForTimeline() {
    if (player.mediaItemCount == 0) {
      contextShuffle = LoggeRythmPersistedContextShuffle(false, emptyList())
      replaceSleep(null)
      return
    }
    if (contextShuffle.enabled && contextShuffle.restoreOrder.isNotEmpty()) {
      val liveStableIds = liveQueueStableIds()
      val filtered = contextShuffle.restoreOrder.filter { it in liveStableIds }
      if (filtered != contextShuffle.restoreOrder) {
        contextShuffle = contextShuffle.copy(restoreOrder = filtered)
      }
    }
    val activeSleep = sleep
    if (activeSleep is LoggeRythmPersistedSleepState.MediaItem) {
      val normalized = when {
        activeSleep.followsCurrentItem && player.currentMediaItemIndex in 0 until player.mediaItemCount ->
          activeSleep.copy(targetIndex = player.currentMediaItemIndex)
        activeSleep.targetIndex !in 0 until player.mediaItemCount -> null
        else -> activeSleep
      }
      if (normalized != activeSleep) replaceSleep(normalized)
    }
  }

  private fun liveQueueStableIds(): Set<String> {
    val result = mutableSetOf<String>()
    repeat(player.mediaItemCount) { index ->
      val mediaId = player.getMediaItemAt(index).mediaId
      val stableId = try {
        val extras = JSONObject(LoggeRythmPlayerRuntime.extrasFor(mediaId))
        (extras.opt("queueStableId") as? String)?.takeIf(String::isNotBlank) ?: mediaId
      } catch (_: Exception) {
        mediaId
      }
      result += stableId
    }
    return result
  }

  private fun replaceSleep(value: LoggeRythmPersistedSleepState?) {
    restoreFadeVolume()
    mainHandler.removeCallbacks(sleepRunnable)
    sleep = value
    scheduleSleep()
  }

  private fun scheduleSleep() {
    mainHandler.removeCallbacks(sleepRunnable)
    val active = sleep as? LoggeRythmPersistedSleepState.Time ?: return
    val fadeStart = active.triggerAtEpochMs - active.fadeOutMs
    val delay = (fadeStart - nowEpochMs()).coerceAtLeast(0L)
    mainHandler.postDelayed(sleepRunnable, delay)
  }

  private fun handleTimeSleepTick() {
    if (!isReady()) return
    val active = sleep as? LoggeRythmPersistedSleepState.Time ?: return
    val now = nowEpochMs()
    if (now >= active.triggerAtEpochMs) {
      player.pause()
      restoreFadeVolume()
      sleep = null
      requestSave(immediate = true)
      return
    }
    val fadeStart = active.triggerAtEpochMs - active.fadeOutMs
    if (active.fadeOutMs > 0L && now >= fadeStart) {
      val base = fadeBaseVolume ?: run {
        onSleepFadeStarted?.invoke()
        player.volume.also { fadeBaseVolume = it }
      }
      val remaining = (active.triggerAtEpochMs - now).coerceAtLeast(0L)
      val ratio = (remaining.toDouble() / active.fadeOutMs.toDouble()).coerceIn(0.0, 1.0)
      player.volume = (base * ratio.toFloat()).coerceIn(0f, 1f)
      mainHandler.postDelayed(sleepRunnable, SLEEP_FADE_TICK_MS.coerceAtMost(remaining))
    } else {
      mainHandler.postDelayed(sleepRunnable, (fadeStart - now).coerceAtLeast(1L))
    }
  }

  internal fun isSleepFading(): Boolean = fadeBaseVolume != null

  /** True while a "sleep after this track" timer stops playback when the current item ends. */
  internal fun sleepsAfterCurrentItem(): Boolean =
    (sleep as? LoggeRythmPersistedSleepState.MediaItem)?.targetIndex == player.currentMediaItemIndex

  private fun restoreFadeVolume() {
    fadeBaseVolume = null
    applyCurrentLoudnessGain()
  }

  private fun applyCurrentLoudnessGain() {
    if (!isReady() || fadeBaseVolume != null) return
    val mediaId = player.currentMediaItem?.mediaId
    val gain = applyLoudnessForMediaId?.invoke(mediaId, false)
      ?: LoggeRythmPlayerRuntime.loudnessGainFor(mediaId)
    if (player.volume != gain) player.volume = gain
  }

  private fun handleMediaItemTransition(reason: Int) {
    val active = sleep as? LoggeRythmPersistedSleepState.MediaItem ?: return
    val automatic = reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO ||
      reason == Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT
    if (automatic && lastKnownIndex == active.targetIndex) {
      player.pause()
      replaceSleep(null)
      requestSave(immediate = true)
      return
    }
    if (active.followsCurrentItem && player.currentMediaItemIndex in 0 until player.mediaItemCount) {
      val updated = active.copy(targetIndex = player.currentMediaItemIndex)
      if (updated != active) {
        sleep = updated
        requestSave(immediate = true)
      }
    }
  }

  private fun isSleepAfterActiveTrack(activeIndex: Int): Boolean {
    val activeSleep = sleep as? LoggeRythmPersistedSleepState.MediaItem ?: return false
    return activeSleep.targetIndex == activeIndex
  }

  /**
   * Re-evaluate Auto-Radio near the queue tail without emitting a duplicate
   * PLAY event: covers queue trims (Clear upcoming / Remove), Repeat toggled
   * off, Autoplay toggled on, sleep-after-track cancelled, and session restore.
   */
  private fun maybeEnqueueTailRadioEvent() {
    if (!isReady()) return
    val activeIndex = player.currentMediaItemIndex
    if (activeIndex !in 0 until player.mediaItemCount) return
    if (player.mediaItemCount - activeIndex > 2) return
    if (isSleepAfterActiveTrack(activeIndex)) return
    val activeMediaId = player.currentMediaItem?.mediaId ?: return
    val source = LoggeRythmPlayerRuntime.queueSources().firstOrNull { it.id == activeMediaId }
      ?: return
    val track = playbackEventTrackMetadata(source) ?: return
    val queueGeneration = LoggeRythmPlayerRuntime.currentQueueGeneration()
    if (radioDedupeGeneration != queueGeneration) {
      radioDedupeGeneration = queueGeneration
      radioDedupeMediaIds.clear()
    }
    if (activeMediaId in radioDedupeMediaIds) return
    val eligible = try {
      radioExtensionEligible(
        source.extrasJson,
        LoggeRythmAutoRadioPreference.isEnabled(appContext),
        player.repeatMode,
      )
    } catch (error: Exception) {
      onJournalFailed("radio-eligibility", error)
      return
    }
    if (!eligible) return

    enqueuePlaybackJournalOperation(
      start = { operationTicket ->
        if (
          LoggeRythmPlayerRuntime.currentQueueGeneration() != queueGeneration ||
          player.currentMediaItem?.mediaId != activeMediaId ||
          player.mediaItemCount - player.currentMediaItemIndex > 2 ||
          isSleepAfterActiveTrack(player.currentMediaItemIndex)
        ) {
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        val radioContext = LoggeRythmPlaybackEventRadioContext(activeMediaId, queueGeneration)
        val radioMutation = try {
          playbackEventJournal.previewEnqueueRadio(
            track = track,
            activeMediaId = activeMediaId,
            queueGeneration = queueGeneration,
            nowMs = nowEpochMs(),
          )
        } catch (error: Exception) {
          onJournalFailed("radio-preview", error)
          schedulePlaybackJournalWake()
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        persistPlaybackJournalMutation(
          operationTicket,
          radioMutation,
          lastPlayMediaId,
        ) { result ->
          reportJournalFailure(operationTicket, "radio-save", result)
          if (result.isSuccess && retainedRadioTransition(radioMutation, radioContext)) {
            radioDedupeMediaIds += activeMediaId
          }
          schedulePlaybackJournalWake()
          finishPlaybackJournalOperation(operationTicket)
        }
      },
      cancel = {},
    )
  }

  private fun enqueuePlaybackEventsForTransition(mediaItem: MediaItem?, reason: Int) {
    val activeMediaId = mediaItem?.mediaId ?: return
    val activeIndex = player.currentMediaItemIndex
    if (activeIndex !in 0 until player.mediaItemCount) return
    val source = LoggeRythmPlayerRuntime.queueSources().firstOrNull { it.id == activeMediaId }
      ?: return
    val track = playbackEventTrackMetadata(source) ?: return
    val queueGeneration = LoggeRythmPlayerRuntime.currentQueueGeneration()
    if (radioDedupeGeneration != queueGeneration) {
      radioDedupeGeneration = queueGeneration
      radioDedupeMediaIds.clear()
    }
    val radioNearTail = player.mediaItemCount - activeIndex <= 2 &&
      !isSleepAfterActiveTrack(activeIndex) &&
      activeMediaId !in radioDedupeMediaIds &&
      radioExtensionEligible(
        source.extrasJson,
        LoggeRythmAutoRadioPreference.isEnabled(appContext),
        player.repeatMode,
      )

    enqueuePlaybackJournalOperation(
      start = { operationTicket ->
        // A delayed PLAYLIST_CHANGED callback can be an echo of the exact item restored from
        // ciphertext. Every other Media3 transition is a distinct playback occurrence, including
        // repeat-one and a seek/replay of the same media ID, and receives its own durable UUID.
        val includePlay = restoredPlayEchoGuard.shouldEnqueue(
          reason,
          activeMediaId,
          queueGeneration,
        )
        val radioContext = if (
          radioNearTail &&
          LoggeRythmPlayerRuntime.currentQueueGeneration() == queueGeneration &&
          player.currentMediaItem?.mediaId == activeMediaId
        ) {
          LoggeRythmPlaybackEventRadioContext(activeMediaId, queueGeneration)
        } else {
          null
        }
        val transitionMutation = try {
          playbackEventJournal.previewEnqueueTransition(
            track = track,
            includePlay = includePlay,
            radioContext = radioContext,
            nowMs = nowEpochMs(),
          )
        } catch (error: Exception) {
          onJournalFailed("transition-preview", error)
          schedulePlaybackJournalWake()
          finishPlaybackJournalOperation(operationTicket)
          return@enqueuePlaybackJournalOperation
        }
        val candidateLastPlayMediaId = if (includePlay) activeMediaId else lastPlayMediaId
        persistPlaybackJournalMutation(
          operationTicket,
          transitionMutation,
          candidateLastPlayMediaId,
        ) { result ->
          reportJournalFailure(operationTicket, "transition-save", result)
          if (
            result.isSuccess &&
            radioContext != null &&
            retainedRadioTransition(transitionMutation, radioContext)
          ) {
            radioDedupeMediaIds += activeMediaId
          }
          // A background dispatch is admitted only after the one encrypted transaction contains
          // PLAY, RADIO, and the restore-echo guard together.
          schedulePlaybackJournalWake()
          finishPlaybackJournalOperation(operationTicket)
        }
      },
      cancel = {},
    )
  }

  /**
   * Queue commands retain the full first-party Track in extras. Service-only browse selections
   * deliberately do not, so their safe projection derives only the numeric backend ID and public
   * display fields. Neither path can place a URL, Cookie, header, error, or diagnostic in journal
   * metadata.
   */
  private fun playbackEventTrackMetadata(
    source: PlayerItemSpec,
  ): LoggeRythmPlaybackEventTrackMetadata? {
    try {
      return LoggeRythmPlaybackEventJournal.trackMetadataFromExtras(source.extrasJson)
    } catch (_: LoggeRythmPlaybackEventJournalException) {
      // Continue with the explicit service-only public projection below.
    }
    val trackId = playbackTrackIdFromSource(source) ?: return null
    val artist = source.artist.orEmpty()
    return LoggeRythmPlaybackEventTrackMetadata(
      id = trackId,
      title = source.title.orEmpty(),
      artist = artist,
      artistId = "",
      artists = if (artist.isEmpty()) {
        emptyList()
      } else {
        listOf(LoggeRythmPlaybackEventArtist(id = "", name = artist))
      },
      album = source.album.orEmpty(),
      albumId = "",
      durationSec = (source.durationMs ?: 0L) / 1_000L,
      rank = 0L,
      releaseDate = "",
    )
  }

  private fun playbackTrackIdFromSource(source: PlayerItemSpec): String? {
    val mediaIdCandidate = source.id.substringAfterLast(':')
    if (PLAYBACK_TRACK_ID.matches(mediaIdCandidate)) return mediaIdCandidate
    val path = try {
      URI(source.url).path
    } catch (_: Exception) {
      null
    } ?: return null
    val match = PLAYBACK_TRACK_STREAM_PATH.matchEntire(path) ?: return null
    return match.groupValues[1]
  }

  private fun handleMediaItemSleepAtEnd() {
    val active = sleep as? LoggeRythmPersistedSleepState.MediaItem ?: return
    if (player.playbackState == Player.STATE_ENDED && player.currentMediaItemIndex == active.targetIndex) {
      player.pause()
      replaceSleep(null)
      requestSave(immediate = true)
    }
  }

  private fun cancelScheduledWork() {
    mainHandler.removeCallbacks(saveRunnable)
    heartbeat.cancel()
    mainHandler.removeCallbacks(sleepRunnable)
    mainHandler.removeCallbacks(playbackJournalWakeRunnable)
    restoreFadeVolume()
  }

  private fun resetPlaybackJournalState(
    cause: Throwable = operationError("playback-event-journal-reset"),
  ) {
    cancelPlaybackJournalOperations(cause)
    cancelDeferredNormalSaves(cause)
    playbackEventJournal.clear()
    playbackEventsForPersistence = emptyList()
    lastPlayMediaId = null
    restoredPlayEchoGuard.clear()
    radioDedupeGeneration = -1L
    radioDedupeMediaIds.clear()
    mainHandler.removeCallbacks(playbackJournalWakeRunnable)
  }

  private fun createPersistence(
    expectedBinding: LoggeRythmPersistedSessionBinding,
  ): LoggeRythmEncryptedPersistence = LoggeRythmEncryptedPersistence(
    store = LoggeRythmEncryptedStateStore(
      codec = codec,
      cipher = LoggeRythmEncryptedAndroidKeyStoreCipher(),
      blobFile = LoggeRythmEncryptedAndroidBlobFile(appContext),
      expectedBinding = expectedBinding,
    ),
    ioExecutor = ioExecutor,
  )

  private fun createBootstrapPersistence(): LoggeRythmEncryptedPersistence =
    LoggeRythmEncryptedPersistence(
      store = LoggeRythmEncryptedStateStore(
        codec = codec,
        cipher = LoggeRythmEncryptedAndroidKeyStoreCipher(),
        blobFile = LoggeRythmEncryptedAndroidBlobFile(appContext),
        expectedBinding = null,
      ),
      ioExecutor = ioExecutor,
    )

  private fun requireReady() {
    if (!isReady()) operationFailure("player-session-not-ready")
  }

  private fun playerRepeatMode(value: Int): String = when (value) {
    Player.REPEAT_MODE_ONE -> "one"
    Player.REPEAT_MODE_ALL -> "all"
    else -> "off"
  }

  private fun persistedRepeatMode(value: String): Int = when (value) {
    "one" -> Player.REPEAT_MODE_ONE
    "all" -> Player.REPEAT_MODE_ALL
    else -> Player.REPEAT_MODE_OFF
  }

  private fun operationError(code: String) = LoggeRythmPersistedPlayerException(code)

  private fun operationFailure(code: String): Nothing = throw operationError(code)

  private fun <T> failure(code: String): Result<T> = Result.failure(operationError(code))

  companion object {
    private const val SAVE_DEBOUNCE_MS = 300L
    // Pause, play/pause changes, transitions, seeks and ended/idle already save at once; the
    // heartbeat only bounds position loss after a hard process kill during steady playback.
    // Each save re-encodes and re-encrypts the whole queue state with two fsyncs.
    private const val POSITION_HEARTBEAT_MS = 60_000L
    private const val SLEEP_FADE_TICK_MS = 250L
    private const val PLAYBACK_EVENT_DISPATCH_RETRY_MS = 5_000L
    private const val PLAYBACK_EVENT_MAX_RETRY_DELAY_MS = 5L * 60L * 1_000L
    private const val PLAYBACK_EVENT_MAX_SAFE_INTEGER = 9_007_199_254_740_991L
    private val PLAYBACK_TRACK_ID = Regex("[0-9]{1,32}")
    private val PLAYBACK_TRACK_STREAM_PATH = Regex("/api/tracks/([0-9]{1,32})/stream")
  }
}
