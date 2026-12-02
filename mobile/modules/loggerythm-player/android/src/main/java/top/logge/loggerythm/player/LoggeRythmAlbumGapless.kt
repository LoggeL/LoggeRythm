package top.logge.loggerythm.player

import org.json.JSONException
import org.json.JSONObject

/**
 * A queue item's place in its album, from the `albumPosition` media item extra
 * (`{"albumId": "302127", "index": 4}`, index = 0-based position in the album's track list).
 * JS writes it only for items queued from that album's own track list; any other item has none.
 */
internal data class LoggeRythmAlbumPosition(val albumId: String, val index: Int) {
  companion object {
    const val EXTRA_KEY = "albumPosition"

    /** Null when the item carries no album position; a malformed one is a contract breach and throws. */
    fun fromExtras(extrasJson: String): LoggeRythmAlbumPosition? {
      if (extrasJson.isBlank() || extrasJson == "{}") return null
      val root = try {
        JSONObject(extrasJson)
      } catch (cause: JSONException) {
        throw IllegalStateException("Queue item extras are not a JSON object: ${cause.message}", cause)
      }
      if (!root.has(EXTRA_KEY)) return null
      val position = root.opt(EXTRA_KEY) as? JSONObject
        ?: throw IllegalStateException("Queue item extra $EXTRA_KEY is not an object: ${root.opt(EXTRA_KEY)}")
      val albumId = position.opt("albumId") as? String
      if (albumId.isNullOrBlank()) {
        throw IllegalStateException("Queue item extra $EXTRA_KEY has no albumId: $position")
      }
      val rawIndex = position.opt("index") as? Number
        ?: throw IllegalStateException("Queue item extra $EXTRA_KEY has no numeric index: $position")
      val index = rawIndex.toDouble()
      if (!index.isFinite() || index < 0.0 || index != Math.floor(index) || index > Int.MAX_VALUE) {
        throw IllegalStateException("Queue item extra $EXTRA_KEY has an invalid index: $position")
      }
      return LoggeRythmAlbumPosition(albumId, index.toInt())
    }
  }
}

/**
 * "Alben lückenlos abspielen": when A -> B are adjacent tracks of the same album (B directly
 * follows A in album order), neither the Smart crossfade nor a DJ transition runs; Media3 plays the
 * two items gapless (live albums, DJ mixes, concept albums).
 */
internal object LoggeRythmAlbumGaplessPolicy {
  fun playsGapless(
    enabled: Boolean,
    outgoing: LoggeRythmAlbumPosition?,
    incoming: LoggeRythmAlbumPosition?,
  ): Boolean =
    enabled &&
      outgoing != null &&
      incoming != null &&
      outgoing.albumId == incoming.albumId &&
      incoming.index == outgoing.index + 1

  /** The same decision from the two items' extras JSON (as [LoggeRythmPlayerRuntime.extrasFor] returns it). */
  fun playsGapless(enabled: Boolean, outgoingExtrasJson: String, incomingExtrasJson: String): Boolean {
    if (!enabled) return false
    return playsGapless(
      enabled = true,
      outgoing = LoggeRythmAlbumPosition.fromExtras(outgoingExtrasJson),
      incoming = LoggeRythmAlbumPosition.fromExtras(incomingExtrasJson),
    )
  }
}
