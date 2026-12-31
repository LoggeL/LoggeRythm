package top.logge.loggerythm.player

/** These are outcomes of an already acknowledged RADIO event. Never replay the append. */
internal enum class RadioPublication(val wireValue: String?) {
  PUBLISHED(null),
  RESTORED("radio-restored"),
  REOPEN("radio-reopen"),
  SUPERSEDED("radio-superseded"),
}

internal enum class RadioPublishStep(val code: String) {
  GENERATION("radio-generation-check"),
  APPEND("radio-sidecars-append"),
  VERIFY_GENERATION("radio-generation-verify"),
  TIMELINE("radio-timeline-add"),
  VERIFY_TIMELINE("radio-timeline-check"),
  RESUME("radio-resume-tail"),
  JOURNAL("radio-journal-commit"),
  RESTORE("radio-restore-failed"),
}

/**
 * Runs on the service looper after the encrypted write. One full replacement can recover from
 * a partial sidecar or Media3 update. The caller reports only a fixed step code across processes.
 */
internal class RadioPublisher private constructor() {
  private var step = RadioPublishStep.GENERATION

  fun <T> at(step: RadioPublishStep, block: () -> T): T {
    this.step = step
    return block()
  }

  companion object {
    fun publish(
      stillBound: () -> Boolean,
      report: (RadioPublishStep) -> Unit,
      replaceQueue: () -> Unit,
      update: RadioPublisher.() -> Unit,
    ): RadioPublication {
      if (!stillBound()) return RadioPublication.SUPERSEDED
      val publisher = RadioPublisher()
      try {
        publisher.update()
        return RadioPublication.PUBLISHED
      } catch (_: Exception) {
        report(publisher.step)
      }
      if (!stillBound()) return RadioPublication.SUPERSEDED
      return try {
        replaceQueue()
        RadioPublication.RESTORED
      } catch (_: Exception) {
        report(RadioPublishStep.RESTORE)
        RadioPublication.REOPEN
      }
    }
  }
}

internal fun LoggeRythmPersistedPlayerState.withRadioPlayhead(
  index: Int,
  mediaId: String?,
  position: Long,
): LoggeRythmPersistedPlayerState {
  if (mediaId == null || queue.getOrNull(index)?.id != mediaId) return this
  return copy(activeIndex = index, positionMs = position.coerceAtLeast(0L))
}
