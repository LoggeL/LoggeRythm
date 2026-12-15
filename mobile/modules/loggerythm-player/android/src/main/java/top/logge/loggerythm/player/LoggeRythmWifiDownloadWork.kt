package top.logge.loggerythm.player

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.util.AtomicFile
import android.util.Log
import androidx.annotation.Keep
import androidx.work.*
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import java.io.File
import java.security.MessageDigest
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** WorkManager stores only a digest. The account-bound snapshot stays encrypted in no_backup. */
internal object WifiDownloadQueue {
  const val TAG = "lr-wifi-download"
  private val cipher = LoggeRythmEncryptedAndroidKeyStoreCipher("top.logge.loggerythm.wifi-download.v1")
  private fun directory(context: Context) = File(context.noBackupFilesDir, TAG)
  private fun file(context: Context, key: String): AtomicFile {
    require(key.matches(Regex("[0-9a-f]{64}")))
    return AtomicFile(File(directory(context), key))
  }

  @Synchronized fun enqueue(context: Context, json: String) {
    val bytes = json.toByteArray()
    require(bytes.size in 1..8_388_608)
    val key = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    val blob = file(context, key)
    val encrypted = cipher.encrypt(bytes, "$TAG:$key".toByteArray())
    val existed = blob.baseFile.exists()
    val stream = blob.startWrite()
    try {
      stream.write(encrypted.iv)
      stream.write(encrypted.ciphertext)
      blob.finishWrite(stream)
    } catch (e: Exception) {
      blob.failWrite(stream)
      throw e
    }
    val request = OneTimeWorkRequestBuilder<LoggeRythmWifiDownloadWorker>()
      .addTag(TAG)
      .setInputData(workDataOf("key" to key))
      .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).build())
      .build()
    try {
      WorkManager.getInstance(context).enqueueUniqueWork("$TAG:$key", ExistingWorkPolicy.KEEP, request)
        .result.get()
    } catch (error: Exception) {
      if (!existed) blob.delete()
      throw error
    }
  }

  @Synchronized fun read(context: Context, key: String): String? {
    val blob = file(context, key)
    if (!blob.baseFile.exists()) return null
    val data = blob.readFully()
    check(data.size > 12)
    val payload = LoggeRythmEncryptedPayload(data.copyOfRange(0, 12), data.copyOfRange(12, data.size))
    return String(cipher.decrypt(payload, "$TAG:$key".toByteArray()), Charsets.UTF_8)
  }

  @Synchronized fun remove(context: Context, key: String) = file(context, key).delete()

  @Synchronized fun clear(context: Context) {
    WorkManager.getInstance(context).cancelAllWorkByTag(TAG)
    cipher.clearKey()
    check(directory(context).deleteRecursively()) { "Wi-Fi queue cleanup failed" }
  }
}

@Keep
class LoggeRythmWifiDownloadWorker(context: Context, params: WorkerParameters) :
  CoroutineWorker(context, params) {
  companion object {
    // The existing audio worker owns foreground promotion and the single native download slot.
    private val lock = Mutex()
    internal val runs = LoggeRythmNotifyRunRegistry("Wi-Fi download")
  }

  override suspend fun doWork(): Result = lock.withLock {
    runInterruptible(Dispatchers.IO) { runDownload() }
  }

  private fun runDownload(): Result {
    val context = applicationContext
    val cm = context.getSystemService(ConnectivityManager::class.java)
    val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return Result.retry()
    if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
        !caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) return Result.retry()
    val key = requireNotNull(inputData.getString("key"))
    val json = WifiDownloadQueue.read(context, key) ?: return Result.success()
    val runId = UUID.randomUUID().toString()
    runs.begin(runId)
    val runner = LoggeRythmPlaybackEventHeadlessTaskRunner(context, 540_000L) {
      HeadlessJsTaskConfig("LoggeRythmWifiDownload", Arguments.createMap().apply {
        putString("runId", runId)
        putString("snapshot", json)
      }, 530_000L, true)
    }
    val outcome: LoggeRythmReleaseNotifyReport?
    val report = try {
      runner.runUntilFinished()
    } finally {
      outcome = runs.end(runId)
    }
    if (outcome?.outcome == LoggeRythmReleaseNotifyOutcome.DONE) {
      WifiDownloadQueue.remove(context, key)
      return Result.success()
    }
    Log.e(WifiDownloadQueue.TAG, "Wi-Fi download pending, JS finished=$report", runner.failure)
    return Result.retry()
  }
}
