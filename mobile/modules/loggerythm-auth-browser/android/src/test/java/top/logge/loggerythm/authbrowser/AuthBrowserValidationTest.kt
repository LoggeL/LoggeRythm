package top.logge.loggerythm.authbrowser

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class AuthBrowserValidationTest {
  @After
  fun tearDown() {
    AuthBrowserSessionStore.clearForTests()
  }

  @Test
  fun validateAuthUrlAcceptsHttpsAndRejectsUnsafeInputs() {
    val valid = "https://accounts.google.com/o/oauth2/v2/auth?client_id=123&state=abc"
    assertEquals(valid, AuthBrowserSessionStore.validateAuthUrl("  $valid  "))

    val invalidCases = listOf(
      "",
      "   ",
      "http://accounts.google.com/o/oauth2/v2/auth",
      "loggerythm://auth/google/callback",
      "https:///missing-host",
      "https://user:pass@accounts.google.com/o/oauth2/v2/auth",
      "https://accounts.google.com/auth\nSet-Cookie: a=b",
    )
    for (candidate in invalidCases) {
      try {
        AuthBrowserSessionStore.validateAuthUrl(candidate)
        fail("Expected rejection for '$candidate'")
      } catch (err: AuthBrowserValidationException) {
        assertEquals("auth-browser-invalid-url", err.code)
      }
    }
  }

  @Test
  fun validateRedirectSchemeAcceptsLowercaseSchemeOnly() {
    assertEquals("loggerythm", AuthBrowserSessionStore.validateRedirectScheme("loggerythm"))
    assertEquals("my-app.v2+auth", AuthBrowserSessionStore.validateRedirectScheme("my-app.v2+auth"))

    for (invalid in listOf("", "  ", "LoggeRythm", "loggerythm://", "1app", "bad scheme")) {
      try {
        AuthBrowserSessionStore.validateRedirectScheme(invalid)
        fail("Expected rejection for '$invalid'")
      } catch (err: AuthBrowserValidationException) {
        assertEquals("auth-browser-invalid-scheme", err.code)
      }
    }
  }

  @Test
  fun sessionStoreEnforcesSingleFlightAndDeliversOnce() {
    val received = mutableListOf<AuthBrowserOutcome>()
    val id = AuthBrowserSessionStore.beginSession { received.add(it) }
    assertNotNull(id)
    assertNull(AuthBrowserSessionStore.beginSession { fail("second session must be rejected") })

    assertFalse(AuthBrowserSessionStore.completeSession(id!! + 1L, AuthBrowserOutcome.Cancel))
    assertTrue(
      AuthBrowserSessionStore.completeSession(
        id,
        AuthBrowserOutcome.Success("loggerythm://auth/google/callback?code=abc"),
      ),
    )
    assertFalse(AuthBrowserSessionStore.completeSession(id, AuthBrowserOutcome.Cancel))
    assertEquals(
      listOf(AuthBrowserOutcome.Success("loggerythm://auth/google/callback?code=abc")),
      received,
    )

    // After completion a new session can start cleanly.
    val nextId = AuthBrowserSessionStore.beginSession { received.add(it) }
    assertNotNull(nextId)
    AuthBrowserSessionStore.cancelActiveSession(AuthBrowserOutcome.Cancel)
    assertEquals(AuthBrowserOutcome.Cancel, received.last())
  }
}
