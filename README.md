# LoggeRythm

A self-hosted, private Spotify-style music app: a FastAPI backend, a Next.js web player and a native Android app. Full tracks are streamed from Deezer with an account ARL and decrypted server-side.

> **Private use only.** Streaming this way sits in a legal grey area under Deezer's terms. Do not host it publicly, distribute it or use it commercially.

| Two-level queue | Fullscreen player | Offline markers |
|---|---|---|
| [![Queue](docs/screenshots/01-queue.png)](docs/screenshots/01-queue.png) | [![Player](docs/screenshots/02-now-playing.png)](docs/screenshots/02-now-playing.png) | [![Downloads](docs/screenshots/03-downloads.png)](docs/screenshots/03-downloads.png) |

## Features

- **Playback:** full tracks, a two-level queue (your own picks play before the playlist or radio), crossfade and [DJ transitions](docs/DJ_TRANSITIONS.md), loudness normalization, and synced lyrics from LRCLIB with [local, word-timed vocal recognition](docs/VOCAL_RECOGNITION.md).
- **Discovery:** everything comes from Deezer.
  - Song radio and the weekly mix use Deezer's Track mix.
  - Mood shelves come from Deezer's editorial playlists.
  - "Weil du … gehört hast" uses related artists.
  - Artist bios come from Deezer's artist pages.
- **Library:** playlists (covers, visibility, ZIP export), likes, offline downloads, and Spotify-link import matched to Deezer.
- **Social:** follows, profiles, taste blends, and party/Jam with a shared queue (members listen on their own device or at the host). Also listening stats and Wrapped.
- **Accounts:** email/password, passkeys and Google sign-in. Admin approval or single-use invites. Opt-in [client diagnostics](docs/CLIENT_DIAGNOSTICS.md).
- **Agents:** the `loggerythm` CLI and `/api/agent`, `/api/openapi.json` and `/api/docs`; see [docs/AGENT_CLI.md](docs/AGENT_CLI.md).

## Layout

| Path | What |
|---|---|
| `api/` | FastAPI, SQLAlchemy (SQLite by default), the Deezer adapter, a track cache with retention, and the DJ analysis worker |
| `web/` | Next.js 16 (App Router, Tailwind v4, Zustand, TanStack Query); proxies `/api/*` to `127.0.0.1:8000` |
| `mobile/` | Android app built with Expo/React Native and a Kotlin Media3 playback service, with Android Auto; see [mobile/README.md](mobile/README.md) |
| `cli/` | `loggerythm` CLI |
| `Dockerfile`, `docker/` | Single container (API and web) for Dokploy |

## Run locally

```bash
cd api && python -m venv .venv && .venv/bin/pip install -r requirements.txt
cp .env.example .env   # set DEEZER_ARL at least
.venv/bin/python -m uvicorn app.main:app --port 8000
```

```bash
cd web && npm install && npm run dev   # http://localhost:3000
```

The API needs `ffmpeg` on the `PATH` and refuses to start without it (macOS: `brew install ffmpeg`).

On first start the API creates the database, runs migrations and configures the Deezer session locally. A missing or blank `DEEZER_ARL` stops startup. The first uncached audio request checks playback access. If Deezer rejects the session, login, the library and stored audio remain available. Check `/api/version` for API availability and `/api/health/deezer` for live provider access. The **first registered user becomes admin**. Everyone after needs approval or an invite.

Admins can replace the server ARL under Account → Administration → Systemstatus → Deezer. The API checks playback rights before saving and switching the running session. The encrypted override lives beside the media directory (`/data/.deezer-arl.enc` in Docker) and takes precedence over `DEEZER_ARL` on restart. It requires a private `JWT_SECRET`. After changing that secret, re-enter the ARL in the admin panel. An unreadable override disables remote playback until repaired. To return to the environment setting, move the override out of the way and restart the API.

Tests: `cd api && .venv/bin/python -m unittest discover -s tests`. The OpenAPI contract is checked with `python -m app.openapi_contract check`.

## Configuration (`api/.env`)

| Variable | Default | Purpose |
|---|---|---|
| `DEEZER_ARL` | **required** | Deezer ARL cookie (secret) |
| `DEEZER_QUALITY` | `mp3` | Stream format |
| `DATABASE_URL` | `sqlite:///./spotifrei.db` | SQLAlchemy URL |
| `STORAGE_DIR` / `STORAGE_RETENTION_DAYS` | `storage` / `30` | Track cache and its retention (`0` = keep forever) |
| `JWT_SECRET` | dev value | Session signing; **set in production** |
| `COOKIE_SECURE` / `COOKIE_SAMESITE` | `false` / `lax` | Session cookie |
| `PUBLIC_APP_URL` | — | Public origin; required for mail and Google OAuth |
| `SPOTIFY_CLIENT_ID` / `_SECRET` | — | Enables Spotify import |
| `SPOTIFY_RESOLVE_LIMIT` / `SPOTIFY_IMPORT_JOB_LIMIT` | `200` / `10000` | Track caps for sync resolve and import jobs |
| `KARAOKE_SEPARATION_DEVICE` | `auto` | Full karaoke stems on CPU, Apple MPS or the [optional isolated Radeon worker](docs/KARAOKE_RADEON.md) |
| `KARAOKE_ASR_MODEL` | `/opt/asr/vocals.gguf` in Docker | Local Cohere Transcribe 2 model for lyrics and karaoke |
| `KARAOKE_ASR_BACKEND` | `cpu` | Use `vulkan` only with the [Radeon build and render device](docs/VOCAL_RECOGNITION.md#optional-radeon-build) |
| `KARAOKE_LYRICS_SEPARATOR` | `/opt/asr/inst.xml` in Docker | UVR-MDX-NET-Inst_HQ_4 for recognition when no stem exists |
| `GROQ_API_KEY` | — | Optional translation and prompt mixes |
| `GROQ_TRANSLATION_MODEL` | `openai/gpt-oss-120b` | Groq chat model for line-by-line lyrics translation (needs `GROQ_API_KEY`) |
| `GROQ_MIX_MODEL` | `openai/gpt-oss-120b` | Groq chat model for „Mix beschreiben“ (playlist from a free-text description; needs `GROQ_API_KEY`) |
| `RESEND_API_KEY` / `MAIL_FROM` | — | Outgoing mail |
| `GOOGLE_CLIENT_ID` / `_SECRET` | — | Google sign-in; redirect URI `{PUBLIC_APP_URL}/api/auth/google/callback` |
| `LASTFM_API_KEY` | — | Optional; Last.fm needs a Pro key, so only the track-plays counter uses it |

## Deploy

- **Server:** a push to `master` makes Dokploy rebuild the container from the `Dockerfile`, which takes about 3 minutes.
- **Android:** a GitHub release `vX.Y.Z` carrying the APK built by the `Native Android QA` workflow on `master`.
  - The release body must contain the line `Android-Versioncode: <n>`.
  - The in-app updater reads the latest release.
  - Details are in [mobile/README.md](mobile/README.md).
