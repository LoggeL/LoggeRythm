# Passkeys (WebAuthn)

LoggeRythm accounts can sign in with passkeys on the web and in the Android
app, and new accounts can be created without a password.

## What users can do

- **Sign in** with a passkey without typing an email: the server issues
  discoverable-credential options (no `allowCredentials`). The web login page
  also offers saved passkeys in the email field's autofill (conditional UI).
- **Register without a password**: display name, email and an optional invite
  code; the first passkey is created in the same step. The usual approval
  rules apply (first account = admin, valid invite = approved, otherwise
  pending).
- **Manage passkeys** in the account settings: add, rename, remove. The server
  refuses to remove the last sign-in method of an account without password and
  Google link (`409`).

Accounts without a password use the existing `password_hash = ""` sentinel
(as Google-only accounts already do); `has_password` stays `false` until the
user sets a password in the profile or via the reset mail.

Passwordless sign-up does not verify the email address, just like password
sign-up. A password reset therefore **ends every existing session**
(`users.sessions_valid_after`, compared with the session JWT's `iat`) and
**revokes every passkey that existed when the reset link was requested**: the
reset proves control of the address, and someone who signed up with another
person's address must keep neither a working passkey nor a session to add a
new one with after the owner recovers the account. Passkeys added after the
link was requested stay; other devices have to sign in again. A Google
account linked from the profile before the request is unlinked too
(`users.google_linked_at`); accounts created by Google sign-in keep theirs. Live Connect
WebSockets and unused Connect tickets of the account are closed as well.
Read-only event streams (social, playlist, party SSE) opened before the reset
are not cut; they authenticate again when they reconnect.

Rule for every sign-in method: **only a signed-in user adds one, from the
profile**; afterwards each method signs in to that account. Sign-up refuses
an email that already has an account (`409`), and Google sign-in never links
an existing account by email any more: it fails with
`oauth_error=google_link_required`, and the user signs in with password or
passkey and uses "Mit Google verknüpfen" in the profile
(`/api/auth/google/link/start` on the web, `/api/auth/google/mobile/link/*`
in the app). Unlinking Google is not available yet.

Sign-in errors: `404` from `/api/auth/passkeys/login/verify` means no account
on this server has the passkey (clients suggest removing it from the password
manager); `401` means a known passkey failed verification (origin, RP ID,
signature, counter) and carries the cause in `detail`.

## Server configuration

Nothing new to set. Passkeys are on whenever `PUBLIC_APP_URL` is a secure
origin (`https://…`, or `http://localhost:<port>` for development):

- RP ID = host of `PUBLIC_APP_URL`, accepted browser origin = its origin.
  A passkey made for `https://music.example.com` only works there.
- `/api/auth/providers` reports `passkey: true|false`; clients show the
  passkey actions only then.

Ceremonies are single-use rows in `passkey_challenges` (10 min TTL, the client
holds a random token, the DB stores its SHA-256). Credentials live in
`passkeys`; each user gets a random 32-byte WebAuthn user handle
(`users.webauthn_user_handle`, added by the startup column migration).
Verification is done by [py_webauthn](https://github.com/duo-labs/py_webauthn)
with user verification required.

## Android

The app (`modules/loggerythm-passkeys`) calls Android's Credential Manager
(`androidx.credentials` 1.5.0, Play services provider for Android ≤ 13) with
the server's JSON options and posts the JSON response back unchanged.

Credential Manager only lets the app use a server's passkeys when
`https://<RP ID>/.well-known/assetlinks.json` vouches for the app. The API
serves that file (the Next.js server proxies the path to FastAPI) with
`delegate_permission/common.get_login_creds` for package
`top.logge.loggerythm` and the fingerprints in
`api/app/config.py:ANDROID_APP_CERT_SHA256`. The server also accepts the
matching `android:apk-key-hash:` origins.

- The CI APK is signed with the public React Native debug keystore
  (`ALLOW_DEBUG_RELEASE_SIGNING`), so that fingerprint is what is listed.
  Anyone can sign an APK with that key; this is the same trust the in-app
  updater already places in it. Moving to a private release key means adding
  its SHA-256 fingerprint to `ANDROID_APP_CERT_SHA256` (keep the old one until
  every installed app has updated).
- A self-hosted server works in the app as long as it runs this code on an
  HTTPS `PUBLIC_APP_URL`; otherwise Android rejects the request and the app
  explains that the server's Digital Asset Links are missing.
- Google caches Digital Asset Links; after first deploying the file it can
  take a while until Android accepts it.
