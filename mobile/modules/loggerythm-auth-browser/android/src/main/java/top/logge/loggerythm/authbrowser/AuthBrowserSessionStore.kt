package top.logge.loggerythm.authbrowser

import java.net.URI
import java.net.URISyntaxException
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

internal sealed class AuthBrowserOutcome {
  data class Success(val url: String) : AuthBrowserOutcome()
  object Cancel : AuthBrowserOutcome()
  data class Failure(val code: String, val message: String) : AuthBrowserOutcome()
}

internal class AuthBrowserValidationException(
  val code: String,
  override val message: String,
) : IllegalArgumentException(message)

/**
 * Pure Kotlin validation and single-flight session coordination between
 * [LoggeRythmAuthBrowserModule] and [LoggeRythmAuthTabActivity].
 */
internal object AuthBrowserSessionStore {
  private val SCHEME_PATTERN = Regex("^[a-z][a-z0-9+.-]*$")
  private val nextSessionId = AtomicLong(1L)
  private val activeSession = AtomicReference<PendingSession?>(null)

  private data class PendingSession(
    val id: Long,
    val onOutcome: (AuthBrowserOutcome) -> Unit,
  )

  fun validateAuthUrl(rawUrl: String): String {
    val trimmed = rawUrl.trim()
    if (trimmed.isEmpty()) {
      throw AuthBrowserValidationException(
        "auth-browser-invalid-url",
        "Authentication URL must not be empty",
      )
    }
    if (trimmed.any { it.code < 0x20 || it.code == 0x7F }) {
      throw AuthBrowserValidationException(
        "auth-browser-invalid-url",
        "Authentication URL must not contain control characters",
      )
    }
    val parsed = try {
      URI(trimmed)
    } catch (cause: URISyntaxException) {
      throw AuthBrowserValidationException(
        "auth-browser-invalid-url",
        "Authentication URL is malformed: ${cause.reason}",
      )
    }
    if (!"https".equals(parsed.scheme, ignoreCase = true)) {
      throw AuthBrowserValidationException(
        "auth-browser-invalid-url",
        "Authentication URL must use https://",
      )
    }
    if (parsed.host.isNullOrBlank()) {
      throw AuthBrowserValidationException(
        "auth-browser-invalid-url",
        "Authentication URL must include a host",
      )
    }
    if (parsed.userInfo != null) {
      throw AuthBrowserValidationException(
        "auth-browser-invalid-url",
        "Authentication URL must not contain credentials",
      )
    }
    return trimmed
  }

  fun validateRedirectScheme(rawScheme: String): String {
    val trimmed = rawScheme.trim()
    if (!SCHEME_PATTERN.matches(trimmed)) {
      throw AuthBrowserValidationException(
        "auth-browser-invalid-scheme",
        "Redirect scheme must be a lowercase URI scheme (got '$trimmed')",
      )
    }
    return trimmed
  }

  fun beginSession(onOutcome: (AuthBrowserOutcome) -> Unit): Long? {
    val id = nextSessionId.getAndIncrement()
    val pending = PendingSession(id = id, onOutcome = onOutcome)
    return if (activeSession.compareAndSet(null, pending)) id else null
  }

  /**
   * Deliver an outcome to the live JS caller for [sessionId]. Returns `false`
   * when no matching session is active (for instance after Android killed and
   * recreated the process while the Auth Tab was open).
   */
  fun completeSession(sessionId: Long, outcome: AuthBrowserOutcome): Boolean {
    val current = activeSession.get() ?: return false
    if (current.id != sessionId) return false
    if (!activeSession.compareAndSet(current, null)) return false
    current.onOutcome(outcome)
    return true
  }

  fun cancelActiveSession(outcome: AuthBrowserOutcome) {
    val current = activeSession.getAndSet(null) ?: return
    current.onOutcome(outcome)
  }

  fun clearForTests() {
    activeSession.set(null)
  }
}
