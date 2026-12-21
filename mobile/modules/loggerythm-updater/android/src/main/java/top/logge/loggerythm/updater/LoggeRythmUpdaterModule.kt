package top.logge.loggerythm.updater

import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.HttpsURLConnection

/** A failure with a stable code that JS maps to a localized cause. */
internal class UpdaterException(
  val errorCode: String,
  message: String,
  cause: Throwable? = null,
) : Exception(message, cause)

private data class InstalledPackage(
  val versionName: String,
  val versionCode: Long,
  val signerDigests: Set<String>,
)

private data class ValidatedUpdate(
  val file: File,
  val versionName: String,
  val versionCode: Long,
)

class LoggeRythmUpdaterModule(
  private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {
  private val worker = Executors.newSingleThreadExecutor()
  private val invalidated = AtomicBoolean(false)
  private val installing = AtomicBoolean(false)
  private val outcomeListener: (InstallOutcome) -> Unit = ::emitInstallOutcome

  init {
    // The install receiver reports a session's end to the live module, which
    // forwards it to JS; the persisted copy covers a dead JS runtime.
    LoggeRythmUpdateInstallReceiver.installOutcomeListener = outcomeListener
  }

  override fun getName(): String = NAME

  @ReactMethod
  fun getInstallationInfo(promise: Promise) {
    execute(promise) {
      settle(promise) {
        if (invalidated.get()) {
          throw UpdaterException(
            "updater-module-invalidated",
            "The updater was torn down before the request ran",
          )
        }
        val installed = installedPackage()
        Arguments.createMap().apply {
          putString("versionName", installed.versionName)
          putDouble("versionCode", installed.versionCode.toDouble())
          putBoolean("canRequestPackageInstalls", canRequestPackageInstalls())
        }
      }
    }
  }

  @ReactMethod
  fun openInstallPermissionSettings(promise: Promise) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      promise.resolve(null)
      return
    }
    try {
      val intent = Intent(
        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
        Uri.parse("package:${reactContext.packageName}"),
      ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      if (intent.resolveActivity(reactContext.packageManager) == null) {
        throw UpdaterException(
          "updater-install-settings-unavailable",
          "Android has no activity for the app install permission settings",
        )
      }
      reactContext.startActivity(intent)
      promise.resolve(null)
    } catch (error: Throwable) {
      reject(promise, error)
    }
  }

  /**
   * Reads and clears the last non-success installation outcome, or resolves
   * null when there is none. A corrupt record is cleared and rejected with
   * `updater-install-outcome-invalid`.
   */
  @ReactMethod
  fun consumeInstallOutcome(promise: Promise) {
    execute(promise) {
      settle(promise) {
        val outcome = try {
          InstallOutcomeStore.consume(reactContext)
        } catch (error: InvalidInstallOutcomeException) {
          throw UpdaterException("updater-install-outcome-invalid", error.message ?: "Stored update outcome is corrupt", error)
        }
        outcome?.let(::outcomeMap)
      }
    }
  }

  /**
   * Stores the language chosen in the app ('de' or 'en') for the install
   * receiver's toasts and notifications ([AppLocaleStore]). JS calls it every
   * time it activates a locale. Runs right here, not on [worker]: a running
   * download must not hold it back. Rejects `updater-locale-invalid` or
   * `updater-locale-unsaved`.
   */
  @ReactMethod
  fun setAppLocale(locale: String, promise: Promise) {
    try {
      AppLocaleStore.set(reactContext, locale)
      promise.resolve(null)
    } catch (error: Throwable) {
      reject(promise, error)
    }
  }

  @ReactMethod
  fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) = Unit

  @ReactMethod
  fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Double) = Unit

  @ReactMethod
  fun downloadAndInstall(
    url: String,
    digest: String,
    versionName: String,
    versionCode: Double,
    promise: Promise,
  ) {
    // The release's declared Android-Versioncode is checked before anything
    // else, so a malformed bridge call never starts a download.
    val expectedVersionCode = try {
      parseVersionCode(versionCode)
    } catch (error: UpdaterException) {
      reject(promise, error)
      return
    }
    // One install at a time: a second attempt while a download/session is in
    // flight would queue behind it and could pop a second installer dialog
    // after the UI already reported the first attempt's outcome.
    if (!installing.compareAndSet(false, true)) {
      promise.reject(
        "updater-install-busy",
        "An update download is already in progress",
      )
      return
    }
    execute(promise, onRejectedExecution = { installing.set(false) }) {
      var downloaded: File? = null
      try {
        if (invalidated.get()) {
          throw UpdaterException(
            "updater-module-invalidated",
            "The updater was torn down before the download started",
          )
        }
        if (!canRequestPackageInstalls()) {
          throw UpdaterException(
            "updater-install-permission-required",
            "Allow LoggeRythm to install updates, then try again",
          )
        }
        val expectedDigest = parseDigest(digest)
        val expectedVersionName = normalizedVersion(versionName)
        downloaded = download(url, expectedDigest)
        val update = validateApk(downloaded, expectedVersionName, expectedVersionCode)
        val sessionId = requestInstall(update)
        promise.resolve(
          Arguments.createMap().apply {
            putString("status", "awaiting-user-confirmation")
            putString("versionName", update.versionName)
            putDouble("versionCode", update.versionCode.toDouble())
            putDouble("sessionId", sessionId.toDouble())
          },
        )
      } catch (error: Throwable) {
        reject(promise, error)
      } finally {
        downloaded?.delete()
        installing.set(false)
      }
    }
  }

  override fun invalidate() {
    invalidated.set(true)
    if (LoggeRythmUpdateInstallReceiver.installOutcomeListener === outcomeListener) {
      LoggeRythmUpdateInstallReceiver.installOutcomeListener = null
    }
    // Graceful shutdown: queued tasks still run and settle their React
    // Promises (rejecting fast via the `invalidated` flag). shutdownNow()
    // would discard them, leaving JS promises hanging forever.
    worker.shutdown()
    super.invalidate()
  }

  private fun execute(
    promise: Promise,
    onRejectedExecution: () -> Unit = {},
    task: () -> Unit,
  ) {
    try {
      worker.execute(task)
    } catch (error: java.util.concurrent.RejectedExecutionException) {
      // The worker is shut down (module invalidated) — settle instead of
      // leaving the JS promise hanging.
      onRejectedExecution()
      reject(
        promise,
        UpdaterException(
          "updater-module-invalidated",
          "The updater was torn down before the request ran",
          error,
        ),
      )
    }
  }

  private fun settle(promise: Promise, action: () -> Any?) {
    try {
      promise.resolve(action())
    } catch (error: Throwable) {
      reject(promise, error)
    }
  }

  private fun reject(promise: Promise, error: Throwable) {
    if (error is UpdaterException) {
      promise.reject(error.errorCode, error.message, error)
      return
    }
    // Any other exception keeps its own type and message: the generic code
    // has no localized cause, so the raw detail is all the user can read.
    val message = error.message?.takeIf(String::isNotBlank)
    promise.reject(
      "updater-native-failed",
      "Android update operation failed: ${error.javaClass.name}" + (message?.let { ": $it" } ?: ""),
      error,
    )
  }

  private fun emitDownloadProgress(downloadedBytes: Long, totalBytes: Long) {
    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit(
        DOWNLOAD_PROGRESS_EVENT,
        Arguments.createMap().apply {
          putDouble("downloadedBytes", downloadedBytes.toDouble())
          if (totalBytes >= 0L) putDouble("totalBytes", totalBytes.toDouble()) else putNull("totalBytes")
        },
      )
  }

  private fun outcomeMap(outcome: InstallOutcome) =
    Arguments.createMap().apply {
      putString("code", outcome.code)
      putString("message", outcome.message)
      putDouble("sessionId", outcome.sessionId.toDouble())
      if (outcome.versionName != null) putString("versionName", outcome.versionName) else putNull("versionName")
      if (outcome.versionCode != null) {
        putDouble("versionCode", outcome.versionCode.toDouble())
      } else {
        putNull("versionCode")
      }
    }

  /**
   * Tells JS that an installation outcome was stored. Without an active React
   * instance nothing is lost: JS reads the stored outcome on its next start.
   */
  private fun emitInstallOutcome(outcome: InstallOutcome) {
    if (invalidated.get() || !reactContext.hasActiveReactInstance()) {
      Log.i(TAG, "Update outcome ${outcome.code} stored for the next app start")
      return
    }
    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit(INSTALL_OUTCOME_EVENT, outcomeMap(outcome))
  }

  private fun canRequestPackageInstalls(): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
      reactContext.packageManager.canRequestPackageInstalls()

  private fun installedPackage(): InstalledPackage {
    val info = packageInfo(reactContext.packageName)
    val versionName = info.versionName?.trim()
      ?.takeIf(String::isNotEmpty)
      ?: throw UpdaterException(
        "updater-installed-version-missing",
        "Installed LoggeRythm version name is missing",
      )
    return InstalledPackage(
      versionName = versionName,
      versionCode = longVersionCode(info),
      signerDigests = signerDigests(info),
    )
  }

  private fun download(url: String, expectedDigest: String): File {
    var current = validateReleaseUrl(url, initial = true)
    repeat(MAX_REDIRECTS + 1) { redirectCount ->
      val connection = (URL(current.toString()).openConnection() as? HttpsURLConnection)
        ?: throw UpdaterException(
          "updater-download-insecure",
          "Update download did not use HTTPS",
        )
      try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = CONNECT_TIMEOUT_MS
        connection.readTimeout = READ_TIMEOUT_MS
        connection.setRequestProperty("Accept", "application/octet-stream")
        connection.setRequestProperty("User-Agent", "LoggeRythm-Android-Updater")
        val status = connection.responseCode
        if (status in 300..399) {
          if (redirectCount == MAX_REDIRECTS) {
            throw UpdaterException(
              "updater-download-redirect-limit",
              "Update download exceeded the redirect limit",
            )
          }
          val location = connection.getHeaderField("Location")
            ?: throw UpdaterException(
              "updater-download-redirect-invalid",
              "Update download redirect omitted its destination",
            )
          current = validateReleaseUrl(current.resolve(location).toString(), initial = false)
          return@repeat
        }
        if (status != HttpURLConnection.HTTP_OK) {
          throw UpdaterException(
            "updater-download-http",
            "Update download failed with HTTP $status",
          )
        }
        val declaredLength = connection.contentLengthLong
        if (declaredLength > MAX_APK_BYTES) {
          throw UpdaterException(
            "updater-download-too-large",
            "Update APK exceeds the ${MAX_APK_BYTES / 1_048_576} MiB limit",
          )
        }
        val directory = File(reactContext.cacheDir, "verified-updates")
        if (!directory.exists() && !directory.mkdirs()) {
          throw UpdaterException(
            "updater-cache-unavailable",
            "Could not create the protected update cache directory",
          )
        }
        val target = File(directory, "loggerythm-update.apk")
        val temporary = File(directory, "loggerythm-update.apk.part")
        if (temporary.exists() && !temporary.delete()) {
          throw UpdaterException(
            "updater-cache-cleanup-failed",
            "Could not clear an incomplete update download",
          )
        }
        val hash = MessageDigest.getInstance("SHA-256")
        var total = 0L
        val progress = LoggeRythmDownloadProgressThrottle(
          PROGRESS_INTERVAL_MS,
          SystemClock::elapsedRealtime,
        ) { downloadedBytes -> emitDownloadProgress(downloadedBytes, declaredLength) }
        progress.report(total)
        try {
          connection.inputStream.buffered().use { input ->
            temporary.outputStream().buffered().use { output ->
              val buffer = ByteArray(DOWNLOAD_BUFFER_BYTES)
              while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                if (count == 0) continue
                total += count
                if (total > MAX_APK_BYTES) {
                  throw UpdaterException(
                    "updater-download-too-large",
                    "Update APK exceeds the ${MAX_APK_BYTES / 1_048_576} MiB limit",
                  )
                }
                output.write(buffer, 0, count)
                hash.update(buffer, 0, count)
                progress.report(total)
              }
            }
          }
          progress.finish(total)
          if (total <= 0L || (declaredLength >= 0L && total != declaredLength)) {
            throw UpdaterException(
              "updater-download-incomplete",
              "Update APK download was empty or incomplete",
            )
          }
          val actualDigest = hash.digest().toHex()
          if (actualDigest != expectedDigest) {
            throw UpdaterException(
              "updater-digest-mismatch",
              "Downloaded update failed its GitHub SHA-256 verification",
            )
          }
          if (target.exists() && !target.delete()) {
            throw UpdaterException(
              "updater-cache-cleanup-failed",
              "Could not replace the previous verified update",
            )
          }
          if (!temporary.renameTo(target)) {
            throw UpdaterException(
              "updater-cache-finalize-failed",
              "Could not finalize the verified update APK",
            )
          }
          return target
        } finally {
          temporary.delete()
        }
      } catch (error: UpdaterException) {
        throw error
      } catch (error: IOException) {
        throw UpdaterException(
          "updater-download-io",
          "Update APK download failed",
          error,
        )
      } finally {
        connection.disconnect()
      }
    }
    throw UpdaterException(
      "updater-download-unreachable",
      "Update download did not produce an APK",
    )
  }

  private fun validateApk(
    file: File,
    expectedVersionName: String,
    expectedVersionCode: Long,
  ): ValidatedUpdate {
    val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      PackageManager.GET_SIGNING_CERTIFICATES
    } else {
      @Suppress("DEPRECATION")
      PackageManager.GET_SIGNATURES
    }
    @Suppress("DEPRECATION")
    val archive = reactContext.packageManager.getPackageArchiveInfo(file.absolutePath, flags)
      ?: throw UpdaterException(
        "updater-apk-invalid",
        "Downloaded file is not a readable Android APK",
      )
    if (archive.packageName != reactContext.packageName) {
      throw UpdaterException(
        "updater-package-mismatch",
        "Update APK belongs to ${archive.packageName}, not ${reactContext.packageName}",
      )
    }
    val archiveVersionName = archive.versionName?.trim()
      ?.takeIf(String::isNotEmpty)
      ?: throw UpdaterException(
        "updater-apk-version-missing",
        "Update APK version name is missing",
      )
    if (normalizedVersion(archiveVersionName) != expectedVersionName) {
      throw UpdaterException(
        "updater-apk-version-mismatch",
        "Update APK version does not match the GitHub release",
      )
    }
    val archiveVersionCode = longVersionCode(archive)
    if (archiveVersionCode != expectedVersionCode) {
      throw UpdaterException(
        "updater-apk-version-code-mismatch",
        "Update APK has versionCode $archiveVersionCode, but the GitHub release " +
          "declares Android-Versioncode $expectedVersionCode",
      )
    }
    // Authoritative final gate: Android itself refuses an APK whose
    // versionCode is not higher than the installed one.
    val installed = installedPackage()
    if (archiveVersionCode <= installed.versionCode) {
      throw UpdaterException(
        "updater-apk-not-newer",
        "Update APK versionCode $archiveVersionCode is not newer than the " +
          "installed app's versionCode ${installed.versionCode}",
      )
    }
    if (signerDigests(archive) != installed.signerDigests) {
      throw UpdaterException(
        "updater-signature-mismatch",
        "Update APK signing certificate does not match the installed app",
      )
    }
    return ValidatedUpdate(file, archiveVersionName, archiveVersionCode)
  }

  /**
   * Hands the verified APK to a new PackageInstaller session and returns its
   * id. The new session is created and holds the APK before anything else
   * changes, so a failure up to there leaves the earlier session open and
   * current, as the JS updater assumes (it keeps that session's marker).
   * Only then do earlier sessions stop being current, lose their stale
   * "update ready" notification and get abandoned, and the new id is
   * persisted before the commit: the install receiver drops every outcome of
   * another session, so a late answer from an abandoned or superseded session
   * can never end the current attempt. If superseding or the commit fails, an
   * earlier session Android still has becomes current again.
   */
  private fun requestInstall(update: ValidatedUpdate): Int {
    val installer = reactContext.packageManager.packageInstaller
    val parameters = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
      .apply {
        setAppPackageName(reactContext.packageName)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
        }
      }
    val sessionId = try {
      installer.createSession(parameters)
    } catch (error: IOException) {
      throw UpdaterException(
        "updater-install-session-failed",
        "Could not create the Android update installation session",
        error,
      )
    }
    val previousSession = InstallSessionStore.current(reactContext)
    var superseding = false
    try {
      installer.openSession(sessionId).use { session ->
        update.file.inputStream().buffered().use { input ->
          session.openWrite("LoggeRythm.apk", 0, update.file.length()).use { output ->
            input.copyTo(output)
            session.fsync(output)
          }
        }
        superseding = true
        // From here on no earlier session counts as current: the receiver
        // drops the abort Android sends for each abandoned one.
        InstallSessionStore.clear(reactContext)
        // Its installer confirmation dies with the session it belongs to.
        LoggeRythmUpdateInstallReceiver.cancelUpdateNotification(reactContext)
        for (earlier in installer.mySessions) {
          if (earlier.sessionId != sessionId) abandonEarlierSession(installer, earlier.sessionId)
        }
        // A new session supersedes the outcome of an earlier one.
        InstallOutcomeStore.clear(reactContext)
        // Persisted before the commit: the receiver may run right after it.
        InstallSessionStore.setCurrent(reactContext, sessionId)
        session.commit(
          LoggeRythmUpdateInstallReceiver
            .statusIntent(reactContext, update.versionName, update.versionCode, sessionId)
            .intentSender,
        )
      }
    } catch (error: Throwable) {
      try {
        installer.abandonSession(sessionId)
      } catch (abandonError: Throwable) {
        error.addSuppressed(abandonError)
      }
      if (superseding) {
        try {
          restoreCurrentSession(installer, previousSession, sessionId)
        } catch (restoreError: Throwable) {
          error.addSuppressed(restoreError)
        }
      }
      if (error is UpdaterException) throw error
      throw UpdaterException(
        "updater-install-commit-failed",
        "Could not submit the verified APK to Android's package installer",
        error,
      )
    }
    return sessionId
  }

  private fun abandonEarlierSession(installer: PackageInstaller, earlierSessionId: Int) {
    try {
      installer.abandonSession(earlierSessionId)
    } catch (error: SecurityException) {
      throw UpdaterException(
        "updater-install-session-failed",
        "Could not abandon the earlier update session $earlierSessionId",
        error,
      )
    }
  }

  /**
   * After a hand-over that failed while superseding or committing: the
   * earlier current session is current again when Android still has it (its
   * outcome still counts); otherwise no session is current.
   */
  private fun restoreCurrentSession(installer: PackageInstaller, previous: Int?, failed: Int) {
    if (previous != null && previous != failed && installer.getSessionInfo(previous) != null) {
      InstallSessionStore.setCurrent(reactContext, previous)
    } else {
      InstallSessionStore.clear(reactContext)
    }
  }

  private fun packageInfo(packageName: String): PackageInfo {
    val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      PackageManager.GET_SIGNING_CERTIFICATES
    } else {
      @Suppress("DEPRECATION")
      PackageManager.GET_SIGNATURES
    }
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        reactContext.packageManager.getPackageInfo(
          packageName,
          PackageManager.PackageInfoFlags.of(flags.toLong()),
        )
      } else {
        @Suppress("DEPRECATION")
        reactContext.packageManager.getPackageInfo(packageName, flags)
      }
    } catch (error: PackageManager.NameNotFoundException) {
      throw UpdaterException(
        "updater-installed-package-missing",
        "Installed LoggeRythm package could not be inspected",
        error,
      )
    }
  }

  private fun signerDigests(info: PackageInfo): Set<String> {
    val signatures = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      info.signingInfo?.apkContentsSigners
    } else {
      @Suppress("DEPRECATION")
      info.signatures
    } ?: throw UpdaterException(
      "updater-signature-missing",
      "APK signing certificate is missing",
    )
    if (signatures.isEmpty()) {
      throw UpdaterException(
        "updater-signature-missing",
        "APK signing certificate is empty",
      )
    }
    return signatures.mapTo(linkedSetOf()) { signature ->
      MessageDigest.getInstance("SHA-256").digest(signature.toByteArray()).toHex()
    }
  }

  private fun longVersionCode(info: PackageInfo): Long =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      info.longVersionCode
    } else {
      @Suppress("DEPRECATION")
      info.versionCode.toLong()
    }

  private fun parseDigest(value: String): String {
    val match = SHA256_DIGEST.matchEntire(value.trim().lowercase())
      ?: throw UpdaterException(
        "updater-digest-invalid",
        "GitHub release asset has no valid SHA-256 digest",
      )
    return match.groupValues[1]
  }

  /**
   * JS numbers arrive as Double. Only a finite, positive whole number that a
   * JS number represents exactly (≤ 2^53 - 1, which is inside Long range) is a
   * usable Android versionCode.
   */
  private fun parseVersionCode(value: Double): Long {
    if (
      !value.isFinite() ||
      value < 1.0 ||
      value > MAX_EXACT_VERSION_CODE ||
      value != Math.floor(value)
    ) {
      throw UpdaterException(
        "updater-version-code-invalid",
        "Update versionCode must be a positive whole number, got $value",
      )
    }
    return value.toLong()
  }

  private fun normalizedVersion(value: String): String {
    val match = STABLE_VERSION.matchEntire(value.trim())
      ?: throw UpdaterException(
        "updater-version-invalid",
        "Update version must be a stable semantic version",
      )
    return "${match.groupValues[1]}.${match.groupValues[2]}.${match.groupValues[3]}"
  }

  private fun validateReleaseUrl(value: String, initial: Boolean): URI {
    val uri = try {
      URI(value)
    } catch (error: Exception) {
      throw UpdaterException("updater-url-invalid", "Update URL is invalid", error)
    }
    if (
      uri.scheme != "https" ||
      uri.userInfo != null ||
      uri.host == null ||
      uri.fragment != null
    ) {
      throw UpdaterException(
        "updater-url-invalid",
        "Update URL must be a credential-free HTTPS URL",
      )
    }
    val host = uri.host.lowercase()
    val allowedHost = host == GITHUB_HOST || host.endsWith(GITHUB_CONTENT_SUFFIX)
    if (!allowedHost) {
      throw UpdaterException(
        "updater-url-host-rejected",
        "Update URL is not hosted by GitHub",
      )
    }
    if (initial && (
        host != GITHUB_HOST ||
          !uri.path.startsWith(RELEASE_PATH_PREFIX) ||
          !uri.path.lowercase().endsWith(".apk")
        )) {
      throw UpdaterException(
        "updater-url-release-rejected",
        "Update URL is not a LoggeRythm GitHub release APK",
      )
    }
    return uri
  }

  companion object {
    const val NAME = "LoggeRythmUpdater"
    private const val TAG = "LoggeRythmUpdater"
    private const val DOWNLOAD_PROGRESS_EVENT = "LoggeRythmUpdaterDownloadProgress"
    private const val INSTALL_OUTCOME_EVENT = "LoggeRythmUpdaterInstallOutcome"
    private const val GITHUB_HOST = "github.com"
    private const val GITHUB_CONTENT_SUFFIX = ".githubusercontent.com"
    private const val RELEASE_PATH_PREFIX = "/LoggeL/LoggeRythm/releases/download/"
    private const val MAX_REDIRECTS = 5
    private const val CONNECT_TIMEOUT_MS = 15_000
    private const val READ_TIMEOUT_MS = 60_000
    private const val DOWNLOAD_BUFFER_BYTES = 64 * 1024
    private const val PROGRESS_INTERVAL_MS = 100L
    private const val MAX_APK_BYTES = 300L * 1024L * 1024L
    // Number.MAX_SAFE_INTEGER: the largest whole number a JS number holds exactly.
    private const val MAX_EXACT_VERSION_CODE = 9_007_199_254_740_991.0
    private val SHA256_DIGEST = Regex("^sha256:([0-9a-f]{64})$")
    private val STABLE_VERSION = Regex("^v?(\\d+)\\.(\\d+)\\.(\\d+)$")
  }
}

private fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }
