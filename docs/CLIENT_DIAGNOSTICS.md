# Client diagnostics

The Android app records transition failures (Smart crossfade alignment failures, declined DJ transitions) and mixer problems (underrun bursts, clipping) as structured events in a durable outbox. Listeners never see them. The app uploads them in batches with the user's normal session, but only for the categories the user enabled. An admin can then query them.

## Consent: privacy settings

The settings are stored on the account and grouped as `privacy` in `GET /api/me/settings` and `PATCH /api/me/settings`. All of them default to off (opt-in). In a PATCH, an omitted or `null` field stays unchanged. An unknown field in `privacy` returns 422.

| Field | Allows | Turning it off |
|---|---|---|
| `diagnostics_transitions` | events of kind `smart` and `dj` | deletes the account's stored `smart`/`dj` events in the same request |
| `diagnostics_audio_performance` | events of kind `mixer` | deletes the account's stored `mixer` events in the same request |
| `diagnostics_include_tracks` | `from_track_id`/`to_track_id` in events | removes track ids from the account's stored events |
| `share_listening_activity` | friends see the current track | same as before |

`share_listening_activity` also stays at the top level, because older app versions read and write it there. Both places hold the same value. A PATCH that sends both with different values returns 422.

Where you set them:
- Web: Konto → Profil → Privatsphäre. This card also has "Diagnosedaten löschen".
- Android: built in the app branch.

## Upload

`POST /api/diagnostics/events` needs a session cookie, like other user endpoints.

```json
{"events": [{
  "event_id": "0c7e6a4e-8a4f-4a39-9a0e-3f0f1a2b3c4d",
  "created_at_ms": 1790000000000,
  "kind": "smart",
  "code": "alignment-failed",
  "detail": {"reason": "no_beats", "confidence": 0.12, "fallback": true},
  "from_track_id": null,
  "to_track_id": null,
  "app_version": "1.0.36",
  "device_model": "Pixel 8",
  "android_sdk": 35
}]}
```

Validation is strict. Any mismatch returns 422, and the message names the field.
- A request has 1 to 200 events.
- Unknown fields are rejected.
- Values are not coerced, so `"35"` is not accepted as an integer.
- `event_id` is a UUID. The same `event_id` twice in one request is rejected.
- `created_at_ms` is epoch milliseconds from 2001 to 2100.
- `kind` is `smart`, `dj` or `mixer`.
- `code` is kebab-case, `^[a-z0-9]+(-[a-z0-9]+)*$`, 1 to 80 characters.
- `detail` has at most 32 keys matching `^[a-z][a-z0-9_]{0,39}$`. Values are numbers (finite), booleans or strings of at most 200 characters. Values cannot be nested or `null`.
- `from_track_id` and `to_track_id` are required keys and may be `null`.
- `app_version` is 1 to 64 characters, `device_model` is 1 to 120 characters, and `android_sdk` is between 1 and 1000.

Consent is read from the account inside the upload's write transaction, with the user row locked, not from the state loaded at authentication. A revocation or account deletion that commits while an upload is in flight therefore wins: the upload is refused (403, or 401 if the account is gone) and nothing is stored. If the upload commits first, the revocation deletes its rows.

Consent violations return 403, and the whole request is refused with nothing stored. The client has to filter events before it uploads, so a violation is a client bug. The message names the event index and the setting (for example `privacy.diagnostics_audio_performance`). Track ids sent while `diagnostics_include_tracks` is off are refused the same way.

The upload is idempotent per `(user, event_id)`. A unique index enforces this. Events that are sent again count as duplicates and are not stored twice. The response is `{"accepted": <new>, "duplicates": <already stored>}`. If two concurrent uploads of the same events collide on the index, the request is retried once and the colliding events count as duplicates.

Rate guard: at most 2000 stored events per user in a rolling 24-hour window. The server counts stored rows to enforce this. A request that would go over the limit returns 429 with `Retry-After`, which is the time until enough rows leave the window for this batch. Requests that contain only duplicates are always acknowledged.

`DELETE /api/diagnostics/events` deletes all of the caller's events and returns `{"deleted": n}`. Deleting the account (`DELETE /api/me` or admin deletion) also deletes the user's events.

## Storage and retention

Events are stored in the table `diagnostic_events`, which `create_all` creates at startup. The privacy flags are columns on `users`, added by `_PORTABLE_COLUMN_MIGRATIONS` in `api/app/main.py`. Each row keeps the device time (`created_at_ms`) and the server time (`received_at`, naive UTC).

Retention is 90 days by `received_at`:
- The periodic cleanup daemon (`_cleanup_loop`, every 6 hours, next to the track storage cleanup) deletes all expired rows. If it fails, it stops and `/api/admin/status` reports the failure, as for track cleanup.
- API startup deletes all expired rows as well.
- Every upload also deletes up to 1000 expired rows in its own transaction.
- Admin views never return rows older than the retention window, even before they are pruned.

## Admin views

Both endpoints are admin-only (`require_admin`): a non-admin gets 403. They contain only events that users uploaded with consent. The server refuses everything else, and revoking consent deletes it. Responses contain user id and display name, never email.

- `GET /api/admin/diagnostics?days=N` (1 to 90, default 7) returns aggregates per `(kind, code)`:
  - `count` and distinct `users`
  - `devices`: distinct `(user, device_model)` pairs, because the app sends no device id
  - `first_seen` and `last_seen` by `received_at`
  - the top 3 `app_version`s
- `GET /api/admin/diagnostics/events?kind=&code=&limit=&before=` returns the newest events with `detail`. `limit` is 1 to 200 (default 50). For the next page, pass the response's `next_before` as `before`. It is an event row id, and `null` means there are no more pages.

On the web, the admin view is in Konto → Verwaltung → Diagnose (short URL `/admin/diagnostics`). It shows a table of codes with counts, and each row expands to its recent events with their detail.
