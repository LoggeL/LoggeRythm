package top.logge.loggerythm.player

import android.annotation.SuppressLint
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionCommands

internal enum class RemoteControllerProfile(val supportsFavorite: Boolean) {
  INTERNAL(false),
  NOTIFICATION(true),
  CAR(true),
  TRUSTED_BROWSER(false),
}

internal fun publishableRestoredRemoteCapabilities(
  explicitlyReset: Boolean,
  committedCapabilities: Set<RemotePlayerCapability>?,
): Set<RemotePlayerCapability>? =
  if (explicitlyReset) null else committedCapabilities?.toSet()

/** Service-owned, process-only permissions for notification and trusted external controllers. */
@UnstableApi
internal class LoggeRythmRemoteCommandPolicy {
  private var configured = false
  private var capabilities: Set<RemotePlayerCapability> = emptySet()

  fun install(values: Set<RemotePlayerCapability>) {
    configured = true
    capabilities = values.toSet()
  }

  fun reset() {
    configured = false
    capabilities = emptySet()
  }

  // The IntDef checker cannot trace the collection returned by our exhaustive
  // internal Player.COMMAND_* whitelist. No caller-provided integers enter it.
  @SuppressLint("WrongConstant")
  fun playerCommands(profile: RemoteControllerProfile): Player.Commands {
    if (profile == RemoteControllerProfile.INTERNAL) {
      return MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS.buildUpon()
        .removeAll(*INTERNAL_DENIED_COMMANDS.toIntArray())
        .build()
    }
    return Player.Commands.Builder()
      .addAll(*playerCommandCodes(profile).toIntArray())
      .build()
  }

  /**
   * Player commands advertised to [profile]. For the media notification controller this set is
   * also Media3's source for the platform session's `PlaybackState` actions, which Android Auto and
   * other legacy hosts read. It may therefore contain [PLATFORM_MIRROR_ONLY_COMMANDS], which the
   * notification controller itself is never [permits]-ted to use.
   */
  fun playerCommandCodes(profile: RemoteControllerProfile): Set<Int> {
    if (profile == RemoteControllerProfile.INTERNAL) return emptySet()
    val commands = linkedSetOf(
      Player.COMMAND_GET_CURRENT_MEDIA_ITEM,
      Player.COMMAND_GET_TIMELINE,
      Player.COMMAND_GET_METADATA,
      Player.COMMAND_GET_AUDIO_ATTRIBUTES,
      Player.COMMAND_GET_VOLUME,
    )
    if (!configured) return commands

    capabilities.forEach { capability ->
      when (capability) {
        RemotePlayerCapability.PLAY_PAUSE -> commands += setOf(
          Player.COMMAND_PLAY_PAUSE,
          Player.COMMAND_PREPARE,
        )
        RemotePlayerCapability.NEXT -> commands += setOf(
          Player.COMMAND_SEEK_TO_NEXT,
          Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
        )
        RemotePlayerCapability.PREVIOUS -> commands += setOf(
          Player.COMMAND_SEEK_TO_PREVIOUS,
          Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
        )
        RemotePlayerCapability.SEEK -> commands += Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM
        RemotePlayerCapability.STOP -> commands += Player.COMMAND_STOP
        RemotePlayerCapability.SKIP_FORWARD -> commands += Player.COMMAND_SEEK_FORWARD
        RemotePlayerCapability.SKIP_BACKWARD -> commands += Player.COMMAND_SEEK_BACK
      }
    }

    // Selecting a queue entry only navigates the existing queue, like repeated next/previous.
    if (
      RemotePlayerCapability.NEXT in capabilities ||
      RemotePlayerCapability.PREVIOUS in capabilities
    ) {
      commands += Player.COMMAND_SEEK_TO_MEDIA_ITEM
    }

    // Trusted library controllers may select only IDs resolved from the native browse tree by
    // onSetMediaItems; caller URIs and metadata are ignored. The notification set advertises the
    // same selection so the platform session exposes the PLAY/PREPARE_FROM_MEDIA_ID and
    // PLAY/PREPARE_FROM_SEARCH actions Android Auto requires. Those requests arrive from the real
    // platform controller (admitted and resolved separately), never as the notification
    // controller, which [permits] still denies queue replacement.
    commands += setOf(Player.COMMAND_SET_MEDIA_ITEM, Player.COMMAND_PREPARE)
    return commands
  }

  fun sessionCommands(profile: RemoteControllerProfile): SessionCommands {
    if (profile == RemoteControllerProfile.INTERNAL) {
      return MediaSession.ConnectionResult.DEFAULT_SESSION_AND_LIBRARY_COMMANDS
    }
    return SessionCommands.Builder().apply {
      sessionCommandCodes(profile).forEach(::add)
      if (profile.supportsFavorite) add(LoggeRythmNotificationFavoriteContract.command)
    }.build()
  }

  fun sessionCommandCodes(profile: RemoteControllerProfile): Set<Int> = when (profile) {
    RemoteControllerProfile.CAR, RemoteControllerProfile.TRUSTED_BROWSER -> setOf(
      SessionCommand.COMMAND_CODE_LIBRARY_GET_LIBRARY_ROOT,
      SessionCommand.COMMAND_CODE_LIBRARY_GET_CHILDREN,
      SessionCommand.COMMAND_CODE_LIBRARY_GET_ITEM,
      SessionCommand.COMMAND_CODE_LIBRARY_SUBSCRIBE,
      SessionCommand.COMMAND_CODE_LIBRARY_UNSUBSCRIBE,
      // Local search over public tree metadata; enables the car's search UI.
      SessionCommand.COMMAND_CODE_LIBRARY_SEARCH,
      SessionCommand.COMMAND_CODE_LIBRARY_GET_SEARCH_RESULT,
    )
    else -> emptySet()
  }

  fun permits(profile: RemoteControllerProfile, playerCommand: Int): Boolean = when (profile) {
    RemoteControllerProfile.INTERNAL -> playerCommand !in INTERNAL_DENIED_COMMANDS
    RemoteControllerProfile.NOTIFICATION ->
      playerCommand in playerCommandCodes(profile) &&
        playerCommand !in PLATFORM_MIRROR_ONLY_COMMANDS
    RemoteControllerProfile.CAR, RemoteControllerProfile.TRUSTED_BROWSER ->
      playerCommand in playerCommandCodes(profile)
  }

  companion object {
    /**
     * Commands even the app's own controller may not use: global shuffle has its own queue path,
     * and playback always runs at speed 1 and pitch 1 (there is no user speed setting; only the
     * crossfade and DJ engines touch their own deck players' parameters, never through a controller).
     */
    val INTERNAL_DENIED_COMMANDS: Set<Int> = setOf(
      Player.COMMAND_SET_SHUFFLE_MODE,
      Player.COMMAND_SET_SPEED_AND_PITCH,
    )

    /** Advertised on the platform session for legacy hosts, never usable by notifications. */
    val PLATFORM_MIRROR_ONLY_COMMANDS: Set<Int> = setOf(Player.COMMAND_SET_MEDIA_ITEM)
  }
}

/**
 * Publishes a remote command policy only after the complete encrypted player snapshot containing
 * it has been durably replaced. While the write is pending (and after any failure), externally
 * mutable commands remain reset. The injected persistence boundary makes ordering and failures
 * deterministic in local JVM tests.
 */
internal class LoggeRythmDurableRemoteCommandInstaller(
  private val resetPolicy: () -> Unit,
  private val installPolicy: (Set<RemotePlayerCapability>) -> Unit,
  private val refreshConnectedControllers: () -> Unit,
  private val persist: (Set<RemotePlayerCapability>, (Result<Unit>) -> Unit) -> Unit,
) {
  private var generation = 0L
  private var pending: ((Result<Unit>) -> Unit)? = null
  private var closed = false

  fun install(
    capabilities: Set<RemotePlayerCapability>,
    callback: (Result<Unit>) -> Unit,
  ) {
    if (closed) {
      callback(failure("player-session-control-unavailable"))
      return
    }
    if (pending != null) {
      callback(failure("player-command-policy-update-active"))
      return
    }
    generation = nextGeneration(generation)
    val ticket = generation
    val snapshot = capabilities.toSet()
    pending = callback
    resetPolicy()
    runCatching(refreshConnectedControllers)
    try {
      persist(snapshot) { result -> finish(ticket, snapshot, result) }
    } catch (_: Exception) {
      finish(ticket, capabilities, failure("player-persistence-save-failed"))
    }
  }

  /** Cancels one in-flight install and prevents its late persistence callback from republishing. */
  fun reset() {
    if (closed) return
    generation = nextGeneration(generation)
    resetPolicy()
    runCatching(refreshConnectedControllers)
    val callback = pending
    pending = null
    callback?.let {
      runCatching { it(failure("player-command-policy-update-cancelled")) }
    }
  }

  fun close() {
    if (closed) return
    closed = true
    generation = nextGeneration(generation)
    resetPolicy()
    val callback = pending
    pending = null
    callback?.let { runCatching { it(failure("player-persistence-closed")) } }
  }

  private fun finish(
    ticket: Long,
    capabilities: Set<RemotePlayerCapability>,
    result: Result<Unit>,
  ) {
    if (closed || ticket != generation) return
    val callback = pending ?: return
    pending = null
    if (result.isSuccess) {
      installPolicy(capabilities.toSet())
      // Availability propagation is best-effort. Request admission consults the already-installed
      // policy, so an obsolete controller cannot bypass it even if Media3 rejects a UI refresh.
      runCatching(refreshConnectedControllers)
      runCatching { callback(Result.success(Unit)) }
    } else {
      resetPolicy()
      runCatching(refreshConnectedControllers)
      runCatching {
        callback(Result.failure(
          result.exceptionOrNull()
            ?: LoggeRythmPersistedPlayerException("player-persistence-save-failed"),
        ))
      }
    }
  }

  private fun <T> failure(code: String): Result<T> =
    Result.failure(LoggeRythmPersistedPlayerException(code))

  private fun nextGeneration(value: Long): Long =
    if (value == Long.MAX_VALUE) 1L else value + 1L
}

internal interface LoggeRythmMediaSessionServiceControl {
  fun installRemoteCommands(
    capabilities: Set<RemotePlayerCapability>,
    callback: (Result<Unit>) -> Unit,
  )
  fun resetRemoteCommands()
  fun publishNotificationFavorite(
    mediaId: String?,
    liked: Boolean?,
    callback: (Result<Unit>) -> Unit,
  )
  fun closeSessionUnlessPlaying()
  fun playbackRetryAfterSeconds(errorTimestampMs: Long): Long?
}

/**
 * Decides what happens to the media session when the app's own UI goes away (task swiped from
 * recents, activity destroyed). Audible or buffering playback continues in the background;
 * anything else is closed so no paused media controls are left behind that nothing can dismiss.
 */
internal object LoggeRythmSessionClosePolicy {
  fun keepsSessionWithoutUi(playWhenReady: Boolean, playbackState: Int): Boolean =
    playWhenReady &&
      (playbackState == Player.STATE_READY || playbackState == Player.STATE_BUFFERING)

  /** An explicit Play retries the current item at its position, including after a source error. */
  fun requiresPrepareBeforePlay(playbackState: Int, mediaItemCount: Int): Boolean =
    playbackState == Player.STATE_IDLE && mediaItemCount > 0
}

/** In-process command-policy bridge. It deliberately carries no identity, source, or credential. */
internal object LoggeRythmMediaSessionServiceBridge {
  private val lock = Any()
  private var control: LoggeRythmMediaSessionServiceControl? = null

  fun attach(value: LoggeRythmMediaSessionServiceControl) = synchronized(lock) {
    if (control != null && control !== value) {
      throw LoggeRythmPersistedPlayerException("player-session-control-active")
    }
    control = value
  }

  fun detach(value: LoggeRythmMediaSessionServiceControl) = synchronized(lock) {
    if (control === value) control = null
  }

  fun installRemoteCommands(
    capabilities: Set<RemotePlayerCapability>,
    callback: (Result<Unit>) -> Unit,
  ) {
    val active = synchronized(lock) { control }
    if (active == null) {
      callback(Result.failure(
        LoggeRythmPersistedPlayerException("player-session-control-unavailable"),
      ))
    } else {
      active.installRemoteCommands(capabilities, callback)
    }
  }

  fun resetRemoteCommands() {
    synchronized(lock) { control }?.resetRemoteCommands()
  }

  fun publishNotificationFavorite(
    mediaId: String?,
    liked: Boolean?,
    callback: (Result<Unit>) -> Unit,
  ) {
    val active = synchronized(lock) { control }
    if (active == null) {
      callback(Result.failure(
        LoggeRythmPersistedPlayerException("player-session-control-unavailable"),
      ))
    } else {
      active.publishNotificationFavorite(mediaId, liked, callback)
    }
  }

  fun playbackRetryAfterSeconds(errorTimestampMs: Long): Long? =
    synchronized(lock) { control }?.playbackRetryAfterSeconds(errorTimestampMs)

  /** Without a running service there is no session and no media notification to close. */
  fun closeSessionUnlessPlaying() {
    synchronized(lock) { control }?.closeSessionUnlessPlaying()
  }
}
