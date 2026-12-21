package top.logge.loggerythm.authbrowser

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.browser.auth.AuthTabColorSchemeParams
import androidx.browser.auth.AuthTabIntent
import androidx.browser.customtabs.CustomTabsIntent

/**
 * Private trampoline activity that owns the [AuthTabIntent] lifecycle.
 *
 * Registering the activity-result launcher unconditionally during activity
 * creation guarantees that callbacks survive configuration changes and even
 * process death while the browser is in the foreground.
 */
class LoggeRythmAuthTabActivity : ComponentActivity() {
  private var sessionId: Long = NO_SESSION_ID
  private var launched: Boolean = false

  private val authTabLauncher: ActivityResultLauncher<Intent> =
    AuthTabIntent.registerActivityResultLauncher(this, ::handleAuthResult)

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    sessionId = intent.getLongExtra(EXTRA_SESSION_ID, NO_SESSION_ID)
    launched = savedInstanceState?.getBoolean(STATE_LAUNCHED, false) ?: false

    if (launched) return

    val authUrl = intent.getStringExtra(EXTRA_AUTH_URL)
    val redirectScheme = intent.getStringExtra(EXTRA_REDIRECT_SCHEME)
    val browserPackage = intent.getStringExtra(EXTRA_BROWSER_PACKAGE)
    if (sessionId == NO_SESSION_ID || authUrl.isNullOrBlank() || redirectScheme.isNullOrBlank()) {
      AuthBrowserSessionStore.completeSession(
        sessionId,
        AuthBrowserOutcome.Failure(
          "auth-browser-invalid-launch",
          "LoggeRythmAuthTabActivity started without required auth extras",
        ),
      )
      finish()
      return
    }

    launched = true
    try {
      val colorSchemeParams = AuthTabColorSchemeParams.Builder()
        .setToolbarColor(COLOR_BACKGROUND)
        .setNavigationBarColor(COLOR_BACKGROUND)
        .build()
      val authTabIntent = AuthTabIntent.Builder()
        .setColorScheme(CustomTabsIntent.COLOR_SCHEME_DARK)
        .setDefaultColorSchemeParams(colorSchemeParams)
        .build()
      if (!browserPackage.isNullOrBlank()) {
        authTabIntent.intent.setPackage(browserPackage)
      }
      authTabIntent.launch(authTabLauncher, Uri.parse(authUrl), redirectScheme)
    } catch (cause: ActivityNotFoundException) {
      AuthBrowserSessionStore.completeSession(
        sessionId,
        AuthBrowserOutcome.Failure(
          "auth-browser-unavailable",
          "No browser available to open Auth Tab: ${cause.message ?: cause.javaClass.simpleName}",
        ),
      )
      finish()
    } catch (cause: RuntimeException) {
      AuthBrowserSessionStore.completeSession(
        sessionId,
        AuthBrowserOutcome.Failure(
          "auth-browser-launch-failed",
          "Could not launch Auth Tab: ${cause.message ?: cause.javaClass.simpleName}",
        ),
      )
      finish()
    }
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    outState.putBoolean(STATE_LAUNCHED, launched)
  }

  override fun onDestroy() {
    if (isFinishing && sessionId != NO_SESSION_ID) {
      AuthBrowserSessionStore.completeSession(sessionId, AuthBrowserOutcome.Cancel)
    }
    super.onDestroy()
  }

  private fun handleAuthResult(result: AuthTabIntent.AuthResult) {
    when (result.resultCode) {
      AuthTabIntent.RESULT_OK -> {
        val callbackUri = result.resultUri
        if (callbackUri == null) {
          AuthBrowserSessionStore.completeSession(
            sessionId,
            AuthBrowserOutcome.Failure(
              "auth-browser-missing-uri",
              "Auth Tab completed without a callback URI",
            ),
          )
        } else {
          val delivered = AuthBrowserSessionStore.completeSession(
            sessionId,
            AuthBrowserOutcome.Success(callbackUri.toString()),
          )
          if (!delivered) {
            // The app process was recreated while the Auth Tab was open, so no JS
            // promise is waiting in memory. Hand the callback URI to MainActivity
            // so cold-start Linking.getInitialURL() completes the flow.
            forwardCallbackToApp(callbackUri)
          }
        }
      }
      AuthTabIntent.RESULT_CANCELED -> {
        AuthBrowserSessionStore.completeSession(sessionId, AuthBrowserOutcome.Cancel)
      }
      AuthTabIntent.RESULT_VERIFICATION_FAILED -> {
        AuthBrowserSessionStore.completeSession(
          sessionId,
          AuthBrowserOutcome.Failure(
            "auth-browser-verification-failed",
            "Browser could not verify the authentication redirect",
          ),
        )
      }
      AuthTabIntent.RESULT_VERIFICATION_TIMED_OUT -> {
        AuthBrowserSessionStore.completeSession(
          sessionId,
          AuthBrowserOutcome.Failure(
            "auth-browser-verification-timeout",
            "Authentication redirect verification timed out",
          ),
        )
      }
      else -> {
        AuthBrowserSessionStore.completeSession(
          sessionId,
          AuthBrowserOutcome.Failure(
            "auth-browser-failed",
            "Auth Tab returned unexpected result code ${result.resultCode}",
          ),
        )
      }
    }
    finish()
  }

  private fun forwardCallbackToApp(callbackUri: Uri) {
    val viewIntent = Intent(Intent.ACTION_VIEW, callbackUri)
      .setPackage(packageName)
      .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    startActivity(viewIntent)
  }

  companion object {
    private const val NO_SESSION_ID = -1L
    private const val STATE_LAUNCHED = "top.logge.loggerythm.authbrowser.LAUNCHED"
    private const val EXTRA_SESSION_ID = "top.logge.loggerythm.authbrowser.SESSION_ID"
    private const val EXTRA_AUTH_URL = "top.logge.loggerythm.authbrowser.AUTH_URL"
    private const val EXTRA_REDIRECT_SCHEME = "top.logge.loggerythm.authbrowser.REDIRECT_SCHEME"
    private const val EXTRA_BROWSER_PACKAGE = "top.logge.loggerythm.authbrowser.BROWSER_PACKAGE"
    private val COLOR_BACKGROUND = Color.parseColor("#0F0E11")

    fun createIntent(
      context: Context,
      sessionId: Long,
      authUrl: String,
      redirectScheme: String,
      browserPackage: String,
    ): Intent = Intent(context, LoggeRythmAuthTabActivity::class.java)
      .putExtra(EXTRA_SESSION_ID, sessionId)
      .putExtra(EXTRA_AUTH_URL, authUrl)
      .putExtra(EXTRA_REDIRECT_SCHEME, redirectScheme)
      .putExtra(EXTRA_BROWSER_PACKAGE, browserPackage)
  }
}
