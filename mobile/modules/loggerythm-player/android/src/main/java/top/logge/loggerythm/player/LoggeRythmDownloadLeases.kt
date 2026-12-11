package top.logge.loggerythm.player

import java.io.File
import java.net.URI

/**
 * Ownership in the Downloads manifest and use by Media3 are independent.
 * A removed download stays on disk until both live playback and the last
 * durable player snapshot have released it. The offline store owns deletion,
 * including its own inode, generation and manifest checks.
 */
object LoggeRythmDownloadLeases {
  private val leases = DownloadLeaseIndex(LoggeRythmPlayerRuntime::referencesDownload)

  fun retain(file: File, retry: Runnable): Boolean = leases.retain(file, retry)
  fun cancel(retry: Runnable) = leases.cancel(retry)
  internal fun beginSave() = leases.beginSave()
  internal fun finishSave(state: LoggeRythmPersistedPlayerState?) = leases.finishSave(state)
  internal fun restored(state: LoggeRythmPersistedPlayerState?) = leases.restored(state)
}

internal class DownloadLeaseIndex(private val live: (File) -> Boolean) {
  // Unknown during cold start: hydration is allowed to precede player restore.
  private var durable: Set<File>? = null
  private var saving = 0
  private val deferred = mutableMapOf<File, Runnable>()

  @Synchronized
  fun retain(file: File, retry: Runnable): Boolean {
    if (!inUse(file)) {
      deferred.remove(file)
      return false
    }
    deferred[file] = retry
    return true
  }

  @Synchronized
  fun cancel(retry: Runnable) {
    deferred.entries.removeAll { it.value === retry }
  }

  private fun inUse(file: File): Boolean =
    saving != 0 || durable?.contains(file) != false || live(file)

  @Synchronized
  fun beginSave() { saving++ }

  // A failed save does not supersede the last successfully encrypted snapshot.
  fun finishSave(state: LoggeRythmPersistedPlayerState?) {
    synchronized(this) {
      check(saving > 0) { "download-lease-save-unbalanced" }
      saving--
      if (state != null) durable = referencedFiles(state)
    }
    releaseIdle()
  }

  fun restored(state: LoggeRythmPersistedPlayerState?) {
    synchronized(this) {
      durable = if (state == null) emptySet() else referencedFiles(state)
    }
    releaseIdle()
  }

  private fun releaseIdle() {
    val ready = synchronized(this) {
      val retry = mutableSetOf<Runnable>()
      deferred.entries.removeAll { (file, callback) ->
        if (inUse(file)) false else { retry.add(callback); true }
      }
      retry
    }
    // Only schedule work here. The offline executor rechecks ownership.
    ready.forEach(Runnable::run)
  }

  private fun referencedFiles(state: LoggeRythmPersistedPlayerState): Set<File> = buildSet {
    fun collect(url: String?) {
      if (url?.startsWith("file:") == true) add(File(URI(url)))
    }
    fun visit(node: BrowseNodeSpec) {
      collect(node.url)
      node.children.forEach(::visit)
    }
    state.queue.forEach { collect(it.url) }
    state.browseTree?.root?.let(::visit)
  }
}
