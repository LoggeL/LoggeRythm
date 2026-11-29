package top.logge.loggerythm.passkeys

import android.app.Activity
import android.os.CancellationSignal
import androidx.core.content.ContextCompat
import androidx.credentials.CreateCredentialResponse
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.CreateCredentialProviderConfigurationException
import androidx.credentials.exceptions.CreateCredentialUnsupportedException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import androidx.credentials.exceptions.NoCredentialException
import androidx.credentials.exceptions.domerrors.DomError
import androidx.credentials.exceptions.domerrors.InvalidStateError
import androidx.credentials.exceptions.domerrors.NotAllowedError
import androidx.credentials.exceptions.domerrors.SecurityError
import androidx.credentials.exceptions.publickeycredential.CreatePublicKeyCredentialDomException
import androidx.credentials.exceptions.publickeycredential.GetPublicKeyCredentialDomException
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.util.concurrent.atomic.AtomicReference

/**
 * Bridges Android's Credential Manager passkey ceremonies to JS.
 *
 * Requests and responses are the WebAuthn JSON forms the server produces and
 * verifies; this module never inspects or alters them. Every failure rejects
 * with a stable `passkey-*` code plus the platform's own exception type and
 * message, so JS can present a specific cause instead of a generic error.
 */
class LoggeRythmPasskeysModule(
  private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {
  private val pending = AtomicReference<CancellationSignal?>(null)

  override fun getName(): String = NAME

  override fun invalidate() {
    pending.getAndSet(null)?.cancel()
    super.invalidate()
  }

  @ReactMethod
  fun createPasskey(requestJson: String, promise: Promise) {
    val activity = foregroundActivity(promise) ?: return
    val signal = beginCeremony(promise) ?: return
    CredentialManager.create(activity).createCredentialAsync(
      activity,
      CreatePublicKeyCredentialRequest(requestJson),
      signal,
      ContextCompat.getMainExecutor(activity),
      object : CredentialManagerCallback<CreateCredentialResponse, CreateCredentialException> {
        override fun onResult(result: CreateCredentialResponse) {
          endCeremony(signal)
          if (result !is CreatePublicKeyCredentialResponse) {
            promise.reject(
              "passkey-unexpected-response",
              "Credential Manager returned ${result.javaClass.name} instead of a passkey registration",
            )
            return
          }
          promise.resolve(result.registrationResponseJson)
        }

        override fun onError(e: CreateCredentialException) {
          endCeremony(signal)
          promise.reject(createErrorCode(e), describe(e), e)
        }
      },
    )
  }

  @ReactMethod
  fun getPasskey(requestJson: String, promise: Promise) {
    val activity = foregroundActivity(promise) ?: return
    val signal = beginCeremony(promise) ?: return
    CredentialManager.create(activity).getCredentialAsync(
      activity,
      GetCredentialRequest(listOf(GetPublicKeyCredentialOption(requestJson))),
      signal,
      ContextCompat.getMainExecutor(activity),
      object : CredentialManagerCallback<GetCredentialResponse, GetCredentialException> {
        override fun onResult(result: GetCredentialResponse) {
          endCeremony(signal)
          val credential = result.credential
          if (credential !is PublicKeyCredential) {
            promise.reject(
              "passkey-unexpected-response",
              "Credential Manager returned ${credential.type} instead of a passkey assertion",
            )
            return
          }
          promise.resolve(credential.authenticationResponseJson)
        }

        override fun onError(e: GetCredentialException) {
          endCeremony(signal)
          promise.reject(getErrorCode(e), describe(e), e)
        }
      },
    )
  }

  private fun foregroundActivity(promise: Promise): Activity? {
    val activity = reactContext.currentActivity
    if (activity == null || activity.isFinishing) {
      promise.reject(
        "passkey-no-activity",
        "Passkeys need the app in the foreground, but no activity is attached",
      )
      return null
    }
    return activity
  }

  private fun beginCeremony(promise: Promise): CancellationSignal? {
    val signal = CancellationSignal()
    if (!pending.compareAndSet(null, signal)) {
      promise.reject("passkey-busy", "Another passkey request is still open")
      return null
    }
    return signal
  }

  private fun endCeremony(signal: CancellationSignal) {
    pending.compareAndSet(signal, null)
  }

  private fun createErrorCode(e: CreateCredentialException): String = when (e) {
    is CreateCredentialCancellationException -> "passkey-cancelled"
    is CreateCredentialUnsupportedException,
    is CreateCredentialProviderConfigurationException -> "passkey-unsupported"
    is CreatePublicKeyCredentialDomException -> domErrorCode(e.domError)
    else -> "passkey-failed"
  }

  private fun getErrorCode(e: GetCredentialException): String = when (e) {
    is GetCredentialCancellationException -> "passkey-cancelled"
    is NoCredentialException -> "passkey-none"
    is GetCredentialUnsupportedException,
    is GetCredentialProviderConfigurationException -> "passkey-unsupported"
    is GetPublicKeyCredentialDomException -> domErrorCode(e.domError)
    else -> "passkey-failed"
  }

  private fun domErrorCode(error: DomError): String = when (error) {
    // The RP ID's /.well-known/assetlinks.json does not vouch for this app.
    is SecurityError -> "passkey-rp-rejected"
    // A passkey listed in excludeCredentials already lives on this device.
    is InvalidStateError -> "passkey-exists"
    is NotAllowedError -> "passkey-not-allowed"
    else -> "passkey-failed"
  }

  private fun describe(e: Exception): String =
    "${e.javaClass.simpleName}: ${e.message ?: "no message from Credential Manager"}"

  companion object {
    const val NAME = "LoggeRythmPasskeys"
  }
}
