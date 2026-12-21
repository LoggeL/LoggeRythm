package top.logge.loggerythm.authbrowser

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil

/**
 * Launches OAuth flows in an Android Auth Tab when the browser supports it,
 * falling back to an in-task Custom Tab (or external browser if no Custom Tabs
 * provider exists on the device).
 */
class LoggeRythmAuthBrowserModule(
  private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {
  override fun getName(): String = NAME

  override fun invalidate() {
    AuthBrowserSessionStore.cancelActiveSession(
      AuthBrowserOutcome.Failure(
        "auth-browser-invalidated",
        "React context was invalidated while the authentication browser was open",
      ),
    )
    super.invalidate()
  }

  @ReactMethod
  fun openAuthSession(authUrl: String, redirectScheme: String, promise: Promise) {
    val validatedUrl = try {
      AuthBrowserSessionStore.validateAuthUrl(authUrl)
    } catch (cause: AuthBrowserValidationException) {
      promise.reject(cause.code, cause.message, cause)
      return
    }
    val validatedScheme = try {
      AuthBrowserSessionStore.validateRedirectScheme(redirectScheme)
    } catch (cause: AuthBrowserValidationException) {
      promise.reject(cause.code, cause.message, cause)
      return
    }
    val activity = foregroundActivity(promise) ?: return

    UiThreadUtil.runOnUiThread {
      if (activity.isFinishing || activity.isDestroyed) {
        promise.reject(
          "auth-browser-no-activity",
          "Authentication requires a foreground activity, but the activity is closing",
        )
        return@runOnUiThread
      }
      launchInBestBrowser(activity, validatedUrl, validatedScheme, promise)
    }
  }

  private fun launchInBestBrowser(
    activity: Activity,
    authUrl: String,
    redirectScheme: String,
    promise: Promise,
  ) {
    val browserPackage = resolveCustomTabsPackage(activity)
    if (browserPackage != null && CustomTabsClient.isAuthTabSupported(activity, browserPackage)) {
      launchAuthTab(activity, authUrl, redirectScheme, browserPackage, promise)
      return
    }
    if (browserPackage != null) {
      launchCustomTab(activity, authUrl, browserPackage, promise)
      return
    }
    launchExternalBrowser(activity, authUrl, promise)
  }

  private fun launchAuthTab(
    activity: Activity,
    authUrl: String,
    redirectScheme: String,
    browserPackage: String,
    promise: Promise,
  ) {
    val sessionId = AuthBrowserSessionStore.beginSession { outcome ->
      when (outcome) {
        is AuthBrowserOutcome.Success -> {
          val payload = Arguments.createMap().apply {
            putString("type", "success")
            putString("url", outcome.url)
          }
          promise.resolve(payload)
        }
        AuthBrowserOutcome.Cancel -> {
          val payload = Arguments.createMap().apply {
            putString("type", "cancel")
          }
          promise.resolve(payload)
        }
        is AuthBrowserOutcome.Failure -> {
          promise.reject(outcome.code, outcome.message)
        }
      }
    }
    if (sessionId == null) {
      promise.reject("auth-browser-busy", "Another authentication browser session is already open")
      return
    }
    try {
      val intent = LoggeRythmAuthTabActivity.createIntent(
        context = activity,
        sessionId = sessionId,
        authUrl = authUrl,
        redirectScheme = redirectScheme,
        browserPackage = browserPackage,
      )
      activity.startActivity(intent)
    } catch (cause: RuntimeException) {
      AuthBrowserSessionStore.completeSession(
        sessionId,
        AuthBrowserOutcome.Failure(
          "auth-browser-launch-failed",
          "Could not start LoggeRythmAuthTabActivity: ${cause.message ?: cause.javaClass.simpleName}",
        ),
      )
    }
  }

  private fun launchCustomTab(
    activity: Activity,
    authUrl: String,
    browserPackage: String,
    promise: Promise,
  ) {
    try {
      val colorSchemeParams = CustomTabColorSchemeParams.Builder()
        .setToolbarColor(COLOR_BACKGROUND)
        .setNavigationBarColor(COLOR_BACKGROUND)
        .build()
      val customTabsIntent = CustomTabsIntent.Builder()
        .setColorScheme(CustomTabsIntent.COLOR_SCHEME_DARK)
        .setDefaultColorSchemeParams(colorSchemeParams)
        .setShowTitle(true)
        .setShareState(CustomTabsIntent.SHARE_STATE_OFF)
        .build()
      customTabsIntent.intent.setPackage(browserPackage)
      customTabsIntent.launchUrl(activity, Uri.parse(authUrl))
      val payload = Arguments.createMap().apply {
        putString("type", "opened-custom-tab")
      }
      promise.resolve(payload)
    } catch (cause: ActivityNotFoundException) {
      promise.reject(
        "auth-browser-unavailable",
        "Custom Tab browser '$browserPackage' could not open the sign-in page",
        cause,
      )
    } catch (cause: RuntimeException) {
      promise.reject(
        "auth-browser-launch-failed",
        "Could not launch Custom Tab: ${cause.message ?: cause.javaClass.simpleName}",
        cause,
      )
    }
  }

  private fun launchExternalBrowser(
    activity: Activity,
    authUrl: String,
    promise: Promise,
  ) {
    try {
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse(authUrl))
        .addCategory(Intent.CATEGORY_BROWSABLE)
      activity.startActivity(intent)
      val payload = Arguments.createMap().apply {
        putString("type", "opened-external")
      }
      promise.resolve(payload)
    } catch (cause: ActivityNotFoundException) {
      promise.reject(
        "auth-browser-unavailable",
        "No browser is installed to open the Google sign-in page",
        cause,
      )
    } catch (cause: RuntimeException) {
      promise.reject(
        "auth-browser-launch-failed",
        "Could not open the browser: ${cause.message ?: cause.javaClass.simpleName}",
        cause,
      )
    }
  }

  private fun foregroundActivity(promise: Promise): Activity? {
    val activity = reactContext.currentActivity
    if (activity == null || activity.isFinishing || activity.isDestroyed) {
      promise.reject(
        "auth-browser-no-activity",
        "Authentication requires the app in the foreground, but no activity is attached",
      )
      return null
    }
    return activity
  }

  private fun resolveCustomTabsPackage(context: Context): String? {
    val defaultProvider = CustomTabsClient.getPackageName(context, null)
    if (!defaultProvider.isNullOrBlank()) return defaultProvider
    return CustomTabsClient.getPackageName(context, PREFERRED_CUSTOM_TAB_PACKAGES, false)
  }

  companion object {
    const val NAME = "LoggeRythmAuthBrowser"
    private val COLOR_BACKGROUND = Color.parseColor("#0F0E11")
    private val PREFERRED_CUSTOM_TAB_PACKAGES = listOf(
      "com.android.chrome",
      "com.chrome.beta",
      "com.chrome.dev",
      "org.mozilla.firefox",
      "com.sec.android.app.sbrowser",
      "com.microsoft.emmx",
      "com.brave.browser",
    )
  }
}
