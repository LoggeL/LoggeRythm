package top.logge.loggerythm.player

import android.content.Context
import android.os.Bundle
import androidx.media3.common.MediaMetadata
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaConstants
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionError
import java.text.Normalizer
import java.util.Locale
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** What a `MediaSessionService.onGetSession` call represents. */
internal enum class LoggeRythmSessionLookup {
  /**
   * Media3's own placeholder for a platform `MediaBrowserService` bind. It identifies no caller:
   * the session's legacy browser binder is handed to the framework, and every real legacy browser
   * or platform controller is admitted later in `onConnect` with its platform-verified identity.
   */
  FRAMEWORK_LEGACY_BROWSER_BOOTSTRAP,

  /** A real controller identity that must pass controller admission. */
  CONTROLLER,
}

internal object LoggeRythmSessionLookupPolicy {
  /** `MediaSessionManager.RemoteUserInfo.UNKNOWN_UID`; Binder never reports it for a caller. */
  const val UNKNOWN_UID = -1

  /**
   * Media3 1.10 calls `onGetSession(ControllerInfo.createLegacyControllerInfo())` when the
   * framework binds `android.media.browse.MediaBrowserService`. Only that exact untrusted
   * placeholder (unknown UID, legacy package and version) is a bootstrap. A real Media3 controller
   * always carries its Binder calling UID, so it can never be classified as one.
   */
  fun classify(
    uid: Int,
    packageName: String,
    controllerVersion: Int,
    trusted: Boolean,
  ): LoggeRythmSessionLookup =
    if (
      uid == UNKNOWN_UID &&
      !trusted &&
      controllerVersion == MediaSession.ControllerInfo.LEGACY_CONTROLLER_VERSION &&
      packageName == MediaSession.ControllerInfo.LEGACY_CONTROLLER_PACKAGE_NAME
    ) {
      LoggeRythmSessionLookup.FRAMEWORK_LEGACY_BROWSER_BOOTSTRAP
    } else {
      LoggeRythmSessionLookup.CONTROLLER
    }
}

/**
 * User-facing car failures. Each maps to an explicit Media3 [SessionError] code and a localized,
 * actionable message; none carries an account, URL, Cookie, or internal diagnostic.
 */
@androidx.annotation.OptIn(markerClass = [androidx.media3.common.util.UnstableApi::class])
internal enum class LoggeRythmCarError(
  val code: String,
  /** Shown after the car text so a report names its origin; never reused or renumbered. */
  val shortCode: String,
  val sessionErrorCode: Int,
  val messageRes: Int,
  val offersOpenApp: Boolean,
) {
  SIGNED_OUT(
    "car-library-signed-out",
    "C01",
    SessionError.ERROR_SESSION_AUTHENTICATION_EXPIRED,
    R.string.loggerythm_player_car_error_signed_out,
    offersOpenApp = true,
  ),
  RESTORE_FAILED(
    "car-library-restore-failed",
    "C02",
    SessionError.ERROR_SESSION_SETUP_REQUIRED,
    R.string.loggerythm_player_car_error_restore_failed,
    offersOpenApp = true,
  ),
  LIBRARY_EMPTY(
    "car-library-empty",
    "C03",
    SessionError.ERROR_SESSION_SETUP_REQUIRED,
    R.string.loggerythm_player_car_error_library_empty,
    offersOpenApp = true,
  ),
  LIBRARY_REFRESH_REQUIRED(
    "car-library-refresh-required",
    "C04",
    SessionError.ERROR_SESSION_SETUP_REQUIRED,
    R.string.loggerythm_player_car_error_refresh_required,
    offersOpenApp = true,
  ),
  LIST_UNAVAILABLE(
    "car-list-unavailable",
    "C05",
    SessionError.ERROR_BAD_VALUE,
    R.string.loggerythm_player_car_error_list_unavailable,
    offersOpenApp = false,
  ),
  MEDIA_ITEM_UNAVAILABLE(
    "media-item-not-available",
    "C06",
    SessionError.ERROR_BAD_VALUE,
    R.string.loggerythm_player_car_error_item_unavailable,
    offersOpenApp = false,
  ),
  SEARCH_NO_MATCH(
    "car-search-no-match",
    "C07",
    SessionError.ERROR_BAD_VALUE,
    R.string.loggerythm_player_car_error_search_no_match,
    offersOpenApp = false,
  ),
  NOTHING_TO_PLAY(
    "car-nothing-to-play",
    "C08",
    SessionError.ERROR_SESSION_SETUP_REQUIRED,
    R.string.loggerythm_player_car_error_nothing_to_play,
    offersOpenApp = true,
  ),
  CONTROLS_NOT_READY(
    "car-controls-not-configured",
    "C09",
    SessionError.ERROR_SESSION_SETUP_REQUIRED,
    R.string.loggerythm_player_car_error_controls_not_ready,
    offersOpenApp = true,
  ),
  SESSION_NOT_READY(
    "player-session-not-ready",
    "C10",
    SessionError.ERROR_INVALID_STATE,
    R.string.loggerythm_player_car_error_not_ready,
    offersOpenApp = false,
  ),
  CACHE_CLEARING(
    "player-cache-clearing",
    "C11",
    SessionError.ERROR_INVALID_STATE,
    R.string.loggerythm_player_car_error_busy,
    offersOpenApp = false,
  ),
  QUEUE_COMMIT_ACTIVE(
    "playback-event-queue-commit-active",
    "C12",
    SessionError.ERROR_INVALID_STATE,
    R.string.loggerythm_player_car_error_busy,
    offersOpenApp = false,
  ),
  UNSUPPORTED_REQUEST(
    "car-request-unsupported",
    "C13",
    SessionError.ERROR_NOT_SUPPORTED,
    R.string.loggerythm_player_car_error_unsupported,
    offersOpenApp = false,
  ),
  FAVORITE_UNAVAILABLE(
    "car-favorite-unavailable",
    "C14",
    SessionError.ERROR_INVALID_STATE,
    R.string.loggerythm_player_car_error_favorite_unavailable,
    offersOpenApp = true,
  ),
  FAVORITE_UPDATE_FAILED(
    "car-favorite-update-failed",
    "C15",
    SessionError.ERROR_IO,
    R.string.loggerythm_player_car_error_favorite_failed,
    offersOpenApp = false,
  ),
  RADIO_INTERRUPTED(
    "car-radio-interrupted",
    "C17",
    SessionError.ERROR_IO,
    R.string.loggerythm_player_car_error_radio_interrupted,
    offersOpenApp = false,
  ),
  SEARCH_NETWORK_ERROR(
    "car-search-network-error",
    "C16",
    SessionError.ERROR_IO,
    R.string.loggerythm_player_car_error_search_network_error,
    offersOpenApp = false,
  ),
  ;

  /** The one line shown in the car: what to do, then [shortCode]. */
  fun text(context: Context, argument: String? = null): String {
    val message = if (argument == null) {
      context.getString(messageRes)
    } else {
      val shown = if (argument.length <= MAX_ARGUMENT_LENGTH) {
        argument
      } else {
        argument.take(MAX_ARGUMENT_LENGTH - 1) + "…"
      }
      context.getString(messageRes, shown)
    }
    return "$message · $shortCode"
  }

  companion object {
    /** Keeps a spoken query from pushing the short code off the car screen. */
    const val MAX_ARGUMENT_LENGTH = 30
  }
}

/**
 * A rejected car request. The message is the stable machine code; the localized text is resolved
 * only when the error is published to a controller.
 */
internal class LoggeRythmCarRequestException(
  val error: LoggeRythmCarError,
  val messageArgument: String? = null,
) : IllegalStateException(error.code)

internal object LoggeRythmCarLibraryState {
  /** Older encrypted browse records lack the private Track required by the phone UI. */
  fun hasPhoneTrackMetadata(extrasJson: String): Boolean = try {
    val track = JSONObject(extrasJson).optJSONObject("track")
    val artists = track?.opt("artists") as? JSONArray
    track != null && track.opt("id") is String && track.opt("title") is String &&
      track.opt("artist") is String && artists != null && (0 until artists.length()).all { index ->
        val artist = artists.optJSONObject(index)
        artist != null && (artist.opt("id") is String || artist.opt("id") is Number) &&
          artist.opt("name") is String
      }
  } catch (_: JSONException) {
    false // The caller returns the explicit refresh-required car error; never queues this item.
  }

  /**
   * Why the library root cannot be served, or null when an account-bound tree exists. A missing
   * binding after a failed cold restore needs the app (the encrypted state was discarded); every
   * other missing binding means no account has been loaded on this phone.
   */
  fun rootUnavailable(bound: Boolean, coldRestoreFailed: Boolean): LoggeRythmCarError? = when {
    bound -> null
    coldRestoreFailed -> LoggeRythmCarError.RESTORE_FAILED
    else -> LoggeRythmCarError.SIGNED_OUT
  }
}

internal object LoggeRythmBrowsePaging {
  /**
   * The child index range for one Media3 page. Pages beyond the end are an empty, successful
   * result (Media3: "return an empty list for no children"); an invalid request returns null.
   */
  fun range(size: Int, page: Int, pageSize: Int): IntRange? {
    if (size < 0 || page < 0 || pageSize <= 0) return null
    val from = (page.toLong() * pageSize.toLong()).coerceAtMost(size.toLong()).toInt()
    val to = (from.toLong() + pageSize.toLong()).coerceAtMost(size.toLong()).toInt()
    return from until to
  }
}

/** One voice/search target resolved only from the account-bound native tree. */
internal sealed interface LoggeRythmLibraryTarget {
  val mediaId: String

  /** A playable leaf; playback queues its direct parent's playable children. */
  data class Leaf(override val mediaId: String) : LoggeRythmLibraryTarget

  /** A container; playback queues its playable children from the first one. */
  data class Container(override val mediaId: String) : LoggeRythmLibraryTarget
}

/**
 * Local, deterministic library search over the published tree. It never contacts the network and
 * never reads private sources: only public Media3 metadata (title, artist, album, subtitle).
 */
internal object LoggeRythmLibrarySearch {
  const val MAX_RESULTS = 100

  fun search(tree: RuntimeBrowseTree, query: String, limit: Int = MAX_RESULTS): List<String> {
    require(limit > 0)
    val normalizedQuery = normalize(query)
    if (normalizedQuery.isEmpty()) return emptyList()
    val tokens = normalizedQuery.split(' ')
    val seenLeaves = mutableSetOf<List<Any?>>()
    return candidates(tree, normalizedQuery, tokens)
      .sortedWith(compareBy<Candidate> { it.rank }.thenBy { it.order })
      .filter { candidate ->
        // The same track can be published under several parents (liked songs, playlists,
        // downloads). Show it once, at its first tree position.
        candidate.node.source == null || seenLeaves.add(publicIdentity(candidate.node))
      }
      .take(limit)
      .map { it.id }
  }

  /**
   * Resolve a non-blank voice query. A playlist focus prefers containers; otherwise a leaf wins a
   * tie at the same rank. Exact container titles still rank above partial song matches.
   */
  fun resolvePlayRequest(
    tree: RuntimeBrowseTree,
    query: String,
    preferContainers: Boolean,
  ): LoggeRythmLibraryTarget? {
    val normalizedQuery = normalize(query)
    if (normalizedQuery.isEmpty()) return null
    val tokens = normalizedQuery.split(' ')
    return candidates(tree, normalizedQuery, tokens)
      .sortedWith(
        compareBy<Candidate> { it.rank }
          .thenBy { if ((it.node.source == null) == preferContainers) 0 else 1 }
          .thenBy { it.order },
      )
      .firstNotNullOfOrNull { candidate -> playableTarget(tree, candidate.id) }
  }

  /** The first container (tree order) with at least one directly playable child. */
  fun firstPlayableContainer(tree: RuntimeBrowseTree): LoggeRythmLibraryTarget.Container? =
    tree.nodes.keys.firstNotNullOfOrNull { id ->
      playableTarget(tree, id) as? LoggeRythmLibraryTarget.Container
    }

  /**
   * Resolves a structured voice query (with optional `MediaStore` focus, artist, album, title,
   * playlist fields) against the published account-bound local browse tree.
   *
   * - `PLAYLIST`: prefers playable containers matching the playlist title.
   * - `ALBUM`: matches playable album containers or local tracks sharing that album title.
   * - `ARTIST`: collects deduplicated local tracks by that artist.
   * - `TRACK` / `ANY`: resolves exact/prefix/token matches across leaves and containers.
   */
  fun resolveStructuredLocalPlay(
    tree: RuntimeBrowseTree,
    request: LoggeRythmVoiceQuery,
  ): RuntimeBrowseSelection? {
    val effectiveQuery = request.effectiveQuery()
    if (effectiveQuery.isBlank()) return null

    when (request.mediaFocus) {
      LoggeRythmVoiceMediaFocus.PLAYLIST -> {
        val targetQuery = request.playlist?.takeIf(String::isNotBlank) ?: effectiveQuery
        val containerTarget = resolveContainerOnly(tree, targetQuery) ?: return null
        return playableChildrenFromTree(tree, containerTarget.mediaId)
      }
      LoggeRythmVoiceMediaFocus.ALBUM -> {
        val albumQuery = normalize(request.album?.takeIf(String::isNotBlank) ?: effectiveQuery)
        if (albumQuery.isEmpty()) return null
        val artistQuery = request.artist?.takeIf(String::isNotBlank)?.let(::normalize).orEmpty()
        val titleQuery = request.title?.takeIf(String::isNotBlank)?.let(::normalize).orEmpty()
        val albumTokens = albumQuery.split(' ')
        val artistTokens = if (artistQuery.isEmpty()) emptyList() else artistQuery.split(' ')
        val matchedLeaves = collectMatchingLeaves(tree) { node ->
          val album = normalize(node.mediaItem.mediaMetadata.albumTitle?.toString().orEmpty())
          val artist = normalize(node.mediaItem.mediaMetadata.artist?.toString().orEmpty())
          album.isNotEmpty() &&
            albumTokens.all(album::contains) &&
            (artistTokens.isEmpty() || artistTokens.all(artist::contains))
        }
        if (matchedLeaves.isNotEmpty()) {
          val startIndex = if (titleQuery.isEmpty()) {
            0
          } else {
            val titleTokens = titleQuery.split(' ')
            matchedLeaves.indexOfFirst { node ->
              val t = normalize(node.mediaItem.mediaMetadata.title?.toString().orEmpty())
              titleTokens.all(t::contains)
            }.takeIf { it >= 0 } ?: 0
          }
          return RuntimeBrowseSelection(matchedLeaves.map(RuntimeBrowseNode::mediaItem), startIndex)
        }
        val containerTarget = resolveContainerOnly(tree, request.album ?: effectiveQuery)
          ?: return null
        return playableChildrenFromTree(tree, containerTarget.mediaId)
      }
      LoggeRythmVoiceMediaFocus.ARTIST -> {
        val artistQuery = normalize(request.artist?.takeIf(String::isNotBlank) ?: effectiveQuery)
        if (artistQuery.isEmpty()) return null
        val artistTokens = artistQuery.split(' ')
        val matchedLeaves = collectMatchingLeaves(tree) { node ->
          val artist = normalize(node.mediaItem.mediaMetadata.artist?.toString().orEmpty())
          artist.isNotEmpty() && artistTokens.all(artist::contains)
        }
        if (matchedLeaves.isEmpty()) return null
        return RuntimeBrowseSelection(matchedLeaves.map(RuntimeBrowseNode::mediaItem), 0)
      }
      LoggeRythmVoiceMediaFocus.TRACK -> {
        val targetQuery = listOfNotNull(
          request.title?.takeIf(String::isNotBlank),
          request.artist?.takeIf(String::isNotBlank),
          request.album?.takeIf(String::isNotBlank),
        ).joinToString(" ").ifBlank { effectiveQuery }
        val normalized = normalize(targetQuery)
        if (normalized.isEmpty()) return null
        val tokens = normalized.split(' ')
        val leafTarget = candidates(tree, normalized, tokens)
          .filter { it.node.source != null }
          .sortedWith(compareBy<Candidate> { it.rank }.thenBy { it.order })
          .firstNotNullOfOrNull { playableTarget(tree, it.id) as? LoggeRythmLibraryTarget.Leaf }
          ?: return null
        return playableSiblingsFromTree(tree, leafTarget.mediaId)
      }
      LoggeRythmVoiceMediaFocus.ANY -> {
        val target = resolvePlayRequest(tree, effectiveQuery, preferContainers = false) ?: return null
        return when (target) {
          is LoggeRythmLibraryTarget.Leaf -> playableSiblingsFromTree(tree, target.mediaId)
          is LoggeRythmLibraryTarget.Container -> playableChildrenFromTree(tree, target.mediaId)
        }
      }
    }
  }

  private fun resolveContainerOnly(
    tree: RuntimeBrowseTree,
    query: String,
  ): LoggeRythmLibraryTarget.Container? {
    val normalized = normalize(query)
    if (normalized.isEmpty()) return null
    val tokens = normalized.split(' ')
    return candidates(tree, normalized, tokens)
      .filter { it.node.source == null }
      .sortedWith(compareBy<Candidate> { it.rank }.thenBy { it.order })
      .firstNotNullOfOrNull { playableTarget(tree, it.id) as? LoggeRythmLibraryTarget.Container }
  }

  private fun collectMatchingLeaves(
    tree: RuntimeBrowseTree,
    predicate: (RuntimeBrowseNode) -> Boolean,
  ): List<RuntimeBrowseNode> {
    val seen = mutableSetOf<List<Any?>>()
    return tree.nodes.values.filter { node ->
      node.source != null && predicate(node) && seen.add(publicIdentity(node))
    }
  }

  private fun playableSiblingsFromTree(
    tree: RuntimeBrowseTree,
    mediaId: String,
  ): RuntimeBrowseSelection? {
    val selected = tree.nodes[mediaId]?.takeIf { it.source != null } ?: return null
    val parentId = tree.parentByChildId[mediaId] ?: return null
    val parent = tree.nodes[parentId] ?: return null
    val playableIds = parent.childIds.filter { childId -> tree.nodes[childId]?.source != null }
    val selectedIndex = playableIds.indexOf(mediaId)
    if (selectedIndex < 0) return null
    val mediaItems = playableIds.map { childId ->
      tree.nodes[childId]?.mediaItem ?: return null
    }
    if (mediaItems.isEmpty() || mediaItems[selectedIndex] !== selected.mediaItem) return null
    return RuntimeBrowseSelection(mediaItems, selectedIndex)
  }

  private fun playableChildrenFromTree(
    tree: RuntimeBrowseTree,
    containerId: String,
  ): RuntimeBrowseSelection? {
    if (containerId == tree.rootId) return null
    val container = tree.nodes[containerId]?.takeIf { it.source == null } ?: return null
    val mediaItems = container.childIds.mapNotNull { childId ->
      tree.nodes[childId]?.takeIf { it.source != null }?.mediaItem
    }
    return if (mediaItems.isEmpty()) null else RuntimeBrowseSelection(mediaItems, 0)
  }

  fun normalize(value: String): String {
    val decomposed = Normalizer.normalize(value, Normalizer.Form.NFKD)
    val builder = StringBuilder(decomposed.length)
    var pendingSpace = false
    decomposed.lowercase(Locale.ROOT).forEach { character ->
      when {
        Character.getType(character) == Character.NON_SPACING_MARK.toInt() -> Unit
        Character.isLetterOrDigit(character) -> {
          if (pendingSpace && builder.isNotEmpty()) builder.append(' ')
          pendingSpace = false
          builder.append(character)
        }
        else -> pendingSpace = true
      }
    }
    return builder.toString()
  }

  private data class Candidate(
    val id: String,
    val node: RuntimeBrowseNode,
    val rank: Int,
    val order: Int,
  )

  private fun candidates(
    tree: RuntimeBrowseTree,
    normalizedQuery: String,
    tokens: List<String>,
  ): List<Candidate> = tree.nodes.entries.mapIndexedNotNull { order, (id, node) ->
    if (id == tree.rootId) return@mapIndexedNotNull null
    rank(node, normalizedQuery, tokens)?.let { rank -> Candidate(id, node, rank, order) }
  }

  private fun rank(node: RuntimeBrowseNode, normalizedQuery: String, tokens: List<String>): Int? {
    val metadata = node.mediaItem.mediaMetadata
    val title = normalize(metadata.title?.toString().orEmpty())
    if (title == normalizedQuery) return 0
    if (title.startsWith(normalizedQuery)) return 1
    if (tokens.all(title::contains)) return 2
    val haystack = listOf(
      title,
      normalize(metadata.artist?.toString().orEmpty()),
      normalize(metadata.albumTitle?.toString().orEmpty()),
      normalize(metadata.subtitle?.toString().orEmpty()),
    ).joinToString(" ")
    return if (tokens.all(haystack::contains)) 3 else null
  }

  private fun playableTarget(tree: RuntimeBrowseTree, id: String): LoggeRythmLibraryTarget? {
    val node = tree.nodes[id] ?: return null
    if (node.source != null) {
      return if (tree.parentByChildId[id] != null) LoggeRythmLibraryTarget.Leaf(id) else null
    }
    if (id == tree.rootId) return null
    val hasPlayableChild = node.childIds.any { childId -> tree.nodes[childId]?.source != null }
    return if (hasPlayableChild) LoggeRythmLibraryTarget.Container(id) else null
  }

  private fun publicIdentity(node: RuntimeBrowseNode): List<Any?> {
    val metadata = node.mediaItem.mediaMetadata
    return listOf(
      metadata.title?.toString(),
      metadata.artist?.toString(),
      metadata.albumTitle?.toString(),
      metadata.durationMs,
    )
  }
}

/**
 * Resolved Android Auto 2.0 content-style hints and Media3 `MediaMetadata.MEDIA_TYPE_*` value
 * for one browse node. Kept in a plain Kotlin data class so JVM tests and public-tree diffing
 * do not depend on Android's stub `Bundle` implementation.
 */
internal data class LoggeRythmBrowseDisplayHints(
  val mediaType: Int,
  val contentStyleBrowsable: Int?,
  val contentStylePlayable: Int?,
  val groupTitle: String?,
) {
  fun hasExtras(): Boolean =
    contentStyleBrowsable != null || contentStylePlayable != null || groupTitle != null
}

/**
 * Maps explicit browse node hints (and safe defaults for cover-heavy Android Auto 2.0 roots) to
 * Media3 `MediaMetadata.MEDIA_TYPE_*` and `MediaConstants.EXTRAS_KEY_CONTENT_STYLE_*` constants.
 * Never reads private track extras or credentials.
 */
@UnstableApi
internal object LoggeRythmCarBrowseMetadata {
  private val GRID_BROWSABLE_CONTAINER_IDS = setOf(
    "library:home",
    "library:mixes",
    "library:radar",
    "library:playlists",
    "library:radio",
    "library:moods",
    "library:downloads",
  )

  private val GRID_PLAYABLE_CONTAINER_IDS = setOf(
    "library:radio",
    "library:moods",
  )

  fun resolve(
    id: String,
    playable: Boolean,
    explicitMediaType: String? = null,
    explicitContentStyleBrowsable: String? = null,
    explicitContentStylePlayable: String? = null,
    explicitGroupTitle: String? = null,
  ): LoggeRythmBrowseDisplayHints {
    val mediaType = explicitMediaType?.let(::parseMediaType) ?: inferMediaType(id, playable)
    val browsableStyle = explicitContentStyleBrowsable?.let(::parseContentStyle)
      ?: if (!playable && id in GRID_BROWSABLE_CONTAINER_IDS) {
        MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_GRID_ITEM
      } else {
        null
      }
    val playableStyle = explicitContentStylePlayable?.let(::parseContentStyle)
      ?: if (!playable && id in GRID_PLAYABLE_CONTAINER_IDS) {
        MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_GRID_ITEM
      } else if (!playable && id in GRID_BROWSABLE_CONTAINER_IDS) {
        MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM
      } else {
        null
      }
    val groupTitle = explicitGroupTitle?.trim()?.takeIf(String::isNotEmpty)
    return LoggeRythmBrowseDisplayHints(
      mediaType = mediaType,
      contentStyleBrowsable = browsableStyle,
      contentStylePlayable = playableStyle,
      groupTitle = groupTitle,
    )
  }

  fun toMetadataExtras(hints: LoggeRythmBrowseDisplayHints): Bundle? {
    if (!hints.hasExtras()) return null
    return Bundle().apply {
      hints.contentStyleBrowsable?.let {
        putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_BROWSABLE, it)
      }
      hints.contentStylePlayable?.let {
        putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_PLAYABLE, it)
      }
      hints.groupTitle?.let {
        putString(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_GROUP_TITLE, it)
      }
    }
  }

  internal const val EXTRAS_KEY_CONTENT_STYLE_SUPPORTED =
    "android.media.browse.CONTENT_STYLE_SUPPORTED"

  /** Library root extras advertising Android Auto 2.0 grid/list support. */
  fun rootLibraryExtras(existing: Bundle? = null): Bundle = Bundle().apply {
    if (existing != null) putAll(existing)
    putBoolean(EXTRAS_KEY_CONTENT_STYLE_SUPPORTED, true)
    putInt(
      MediaConstants.EXTRAS_KEY_CONTENT_STYLE_BROWSABLE,
      MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_GRID_ITEM,
    )
    putInt(
      MediaConstants.EXTRAS_KEY_CONTENT_STYLE_PLAYABLE,
      MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM,
    )
  }

  private fun parseContentStyle(value: String): Int = when (value) {
    "grid" -> MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_GRID_ITEM
    "list" -> MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM
    else -> throw PlayerProtocolException("browse-content-style-invalid")
  }

  private fun parseMediaType(value: String): Int = when (value) {
    "mixed" -> MediaMetadata.MEDIA_TYPE_MIXED
    "music" -> MediaMetadata.MEDIA_TYPE_MUSIC
    "artist" -> MediaMetadata.MEDIA_TYPE_ARTIST
    "album" -> MediaMetadata.MEDIA_TYPE_ALBUM
    "playlist" -> MediaMetadata.MEDIA_TYPE_PLAYLIST
    "genre" -> MediaMetadata.MEDIA_TYPE_GENRE
    "radio_station" -> MediaMetadata.MEDIA_TYPE_RADIO_STATION
    "folder_mixed" -> MediaMetadata.MEDIA_TYPE_FOLDER_MIXED
    "folder_albums" -> MediaMetadata.MEDIA_TYPE_FOLDER_ALBUMS
    "folder_artists" -> MediaMetadata.MEDIA_TYPE_FOLDER_ARTISTS
    "folder_genres" -> MediaMetadata.MEDIA_TYPE_FOLDER_GENRES
    "folder_playlists" -> MediaMetadata.MEDIA_TYPE_FOLDER_PLAYLISTS
    "folder_radio_stations" -> MediaMetadata.MEDIA_TYPE_FOLDER_RADIO_STATIONS
    else -> throw PlayerProtocolException("browse-media-type-invalid")
  }

  private fun inferMediaType(id: String, playable: Boolean): Int {
    if (playable) return MediaMetadata.MEDIA_TYPE_MUSIC
    return when {
      id == LoggeRythmPlayerRuntime.BROWSE_ROOT_ID -> MediaMetadata.MEDIA_TYPE_FOLDER_MIXED
      id == "library:playlists" || id == "library:downloads" ->
        MediaMetadata.MEDIA_TYPE_FOLDER_PLAYLISTS
      id == "library:radio" || id == "library:moods" ->
        MediaMetadata.MEDIA_TYPE_FOLDER_RADIO_STATIONS
      id == "library:home" || id == "library:mixes" || id == "library:radar" ->
        MediaMetadata.MEDIA_TYPE_FOLDER_MIXED
      id == "library:liked" -> MediaMetadata.MEDIA_TYPE_PLAYLIST
      id.startsWith("playlist:") || id.startsWith("download-playlist:") || id.startsWith("mix:") ->
        MediaMetadata.MEDIA_TYPE_PLAYLIST
      id.startsWith("album:") -> MediaMetadata.MEDIA_TYPE_ALBUM
      id.startsWith("artist:") -> MediaMetadata.MEDIA_TYPE_ARTIST
      id.startsWith("genre:") -> MediaMetadata.MEDIA_TYPE_GENRE
      id.startsWith("radio:") || id.startsWith("mood:") -> MediaMetadata.MEDIA_TYPE_RADIO_STATION
      else -> MediaMetadata.MEDIA_TYPE_FOLDER_MIXED
    }
  }
}
