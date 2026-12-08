"""Central application configuration, sourced from environment variables."""
import os

from dotenv import load_dotenv

# ``utf-8-sig`` strips a leading UTF-8 BOM if the .env was saved with one
# (common on Windows editors). Without this the first key is read as
# ``﻿DEEZER_ARL`` and silently goes missing.
load_dotenv(encoding="utf-8-sig")

# --- Deezer ---
DEEZER_ARL: str = os.getenv("DEEZER_ARL", "")
DEEZER_QUALITY: str = os.getenv("DEEZER_QUALITY", "mp3")
STORAGE_DIR: str = os.getenv("STORAGE_DIR", "storage")
# Stored tracks not played within this many days are evicted (0 = keep forever).
STORAGE_RETENTION_DAYS: int = int(os.getenv("STORAGE_RETENTION_DAYS", "30"))

# --- Database ---
DATABASE_URL: str = os.getenv("DATABASE_URL", "sqlite:///./spotifrei.db")
APP_ENV: str = os.getenv("APP_ENV", "development").lower()

# --- Auth ---
_DEV_JWT_SECRETS = {"", "dev-secret-change-me-in-production", "change-me-in-production"}
JWT_SECRET: str = os.getenv("JWT_SECRET", "dev-secret-change-me-in-production")
JWT_ALGORITHM: str = "HS256"
JWT_EXPIRE_DAYS: int = 30
SESSION_COOKIE: str = "sf_session"
COOKIE_MAX_AGE: int = JWT_EXPIRE_DAYS * 24 * 60 * 60
# Secure cookie over HTTPS only. Default off for localhost dev; enable in prod.
COOKIE_SECURE: bool = os.getenv("COOKIE_SECURE", "false").lower() in ("1", "true", "yes")
COOKIE_SAMESITE: str = os.getenv("COOKIE_SAMESITE", "lax")

# --- CORS ---
CORS_ORIGINS: list[str] = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
]

# --- Public Deezer API ---
DEEZER_PUBLIC_API: str = "https://api.deezer.com"

# --- Last.fm (external song-similarity source for the radio) ---
# Free API key from https://www.last.fm/api/account/create — optional; the radio
# falls back to Deezer's own artist mix when this is empty.
LASTFM_API_KEY: str = os.getenv("LASTFM_API_KEY", "")

# --- Spotify (metadata / link resolution via Client Credentials) ---
SPOTIFY_CLIENT_ID: str = os.getenv("SPOTIFY_CLIENT_ID", "")
SPOTIFY_CLIENT_SECRET: str = os.getenv("SPOTIFY_CLIENT_SECRET", "")
# Cap how many tracks we resolve from one Spotify playlist/album.
SPOTIFY_RESOLVE_LIMIT: int = int(os.getenv("SPOTIFY_RESOLVE_LIMIT", "200"))
# Cap for background import jobs (/api/resolve/jobs). They run detached from
# the HTTP request, so they can work through much larger playlists.
SPOTIFY_IMPORT_JOB_LIMIT: int = int(os.getenv("SPOTIFY_IMPORT_JOB_LIMIT", "10000"))

# --- Groq (optional lyrics transcription fallback) ---
GROQ_API_KEY: str = os.getenv("GROQ_API_KEY", "")
GROQ_TRANSCRIPTION_MODEL: str = os.getenv(
    "GROQ_TRANSCRIPTION_MODEL", "whisper-large-v3"
)
# Chat model for line-by-line lyrics translation (/api/lyrics/translation).
GROQ_TRANSLATION_MODEL: str = os.getenv(
    "GROQ_TRANSLATION_MODEL", "openai/gpt-oss-120b"
).strip()
# Chat model that turns a free-text mood/scene into a track list
# („Mix beschreiben", POST /api/me/prompt-mix).
GROQ_MIX_MODEL: str = os.getenv("GROQ_MIX_MODEL", "openai/gpt-oss-120b").strip()

# --- Karaoke (on-demand vocal separation, vocal-stem alignment, SingStar pitch) ---
KARAOKE_SEPARATION_OVERLAP: float = float(os.getenv("KARAOKE_SEPARATION_OVERLAP", "1.5"))
KARAOKE_THREADS: int = int(os.getenv("KARAOKE_THREADS", "8"))
KARAOKE_TIMEOUT_SEC: int = int(os.getenv("KARAOKE_TIMEOUT_SEC", "900"))

# --- Resend (optional transactional mail: password reset, admin notices) ---
# Without RESEND_API_KEY mail features are off: password reset answers 503 and
# the admin status page reports mail as not configured.
RESEND_API_KEY: str = os.getenv("RESEND_API_KEY", "").strip()
# Sender on a domain verified in Resend, e.g. "LoggeRythm <loggerythm@example.com>"
# (Resend advises against "no-reply" addresses).
MAIL_FROM: str = os.getenv("MAIL_FROM", "").strip()
# Public web origin used for links inside mails and OAuth callbacks, e.g. "https://music.example.com".
PUBLIC_APP_URL: str = os.getenv("PUBLIC_APP_URL", "").strip().rstrip("/")

# --- Google OAuth 2.0 (optional) ---
# When both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (plus PUBLIC_APP_URL) are
# set, web and mobile users can sign in with Google.
GOOGLE_CLIENT_ID: str = os.getenv("GOOGLE_CLIENT_ID", "").strip()
GOOGLE_CLIENT_SECRET: str = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()

# --- Passkeys (WebAuthn) ---
# Passkeys are available whenever PUBLIC_APP_URL is a secure origin (https, or
# http on localhost for development). Its host is the WebAuthn relying-party ID
# and its origin the only accepted browser origin, so a passkey created on
# https://music.example.com only works there.
#
# The Android app signs passkey requests as ``android:apk-key-hash:<sha256 of
# its signing certificate>``. The server accepts those origins and publishes
# /.well-known/assetlinks.json so Android's Credential Manager lets this app use
# the server's passkeys. These describe the app this repository builds: the CI
# APK is signed with the React Native debug keystore (see
# .github/workflows/mobile-android.yml, ALLOW_DEBUG_RELEASE_SIGNING). Switching
# to a dedicated release key means adding its fingerprint here.
ANDROID_APP_PACKAGE: str = "top.logge.loggerythm"
ANDROID_APP_CERT_SHA256: tuple[str, ...] = (
    "FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C",
)


def validate_runtime_config() -> None:
    if APP_ENV in {"prod", "production"} and JWT_SECRET in _DEV_JWT_SECRETS:
        raise RuntimeError(
            "JWT_SECRET must be set to a strong unique value when APP_ENV=production."
        )
    if RESEND_API_KEY:
        missing = [
            name
            for name, value in (("MAIL_FROM", MAIL_FROM), ("PUBLIC_APP_URL", PUBLIC_APP_URL))
            if not value
        ]
        if missing:
            raise RuntimeError(
                f"RESEND_API_KEY is set but {', '.join(missing)} is missing; "
                "mail needs a verified sender and the public web URL for links."
            )
    if GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET:
        missing = [
            name
            for name, value in (
                ("GOOGLE_CLIENT_ID", GOOGLE_CLIENT_ID),
                ("GOOGLE_CLIENT_SECRET", GOOGLE_CLIENT_SECRET),
                ("PUBLIC_APP_URL", PUBLIC_APP_URL),
            )
            if not value
        ]
        if missing:
            raise RuntimeError(
                f"Google OAuth is partially configured; missing {', '.join(missing)}."
            )
    if (RESEND_API_KEY or GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET) and not PUBLIC_APP_URL.startswith(
        ("https://", "http://")
    ):
        raise RuntimeError(
            f"PUBLIC_APP_URL must be an absolute http(s) URL, got {PUBLIC_APP_URL!r}."
        )
    if KARAOKE_SEPARATION_OVERLAP < 1.0:
        raise RuntimeError(
            f"KARAOKE_SEPARATION_OVERLAP must be >= 1.0, got {KARAOKE_SEPARATION_OVERLAP!r}."
        )
    if KARAOKE_THREADS < 1:
        raise RuntimeError(
            f"KARAOKE_THREADS must be >= 1, got {KARAOKE_THREADS!r}."
        )
    if KARAOKE_TIMEOUT_SEC < 30:
        raise RuntimeError(
            f"KARAOKE_TIMEOUT_SEC must be >= 30, got {KARAOKE_TIMEOUT_SEC!r}."
        )
