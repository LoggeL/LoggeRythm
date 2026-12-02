"""Wire schemas for Android client diagnostics (upload + admin views).

The upload contract is strict on purpose: the Android outbox is written
against it, so anything that does not match is a client bug and is rejected
with a 422 that names the offending field instead of being coerced.
"""
from __future__ import annotations

import re
from datetime import datetime
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictFloat,
    StrictInt,
    StrictStr,
    field_validator,
)

DiagnosticKind = Literal["smart", "dj", "mixer", "background", "alarm"]

MAX_EVENTS_PER_UPLOAD = 200
MAX_DETAIL_KEYS = 32
MAX_DETAIL_STRING_LENGTH = 200
CODE_PATTERN = r"^[a-z0-9]+(-[a-z0-9]+)*$"
DETAIL_KEY_PATTERN = r"^[a-z][a-z0-9_]{0,39}$"
UUID_PATTERN = (
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)
# 2100-01-01T00:00:00Z; anything later is a broken device clock or a unit bug
# (seconds vs. milliseconds is caught by the lower bound, 2001-09-09).
_MIN_CREATED_AT_MS = 1_000_000_000_000
_MAX_CREATED_AT_MS = 4_102_444_800_000

_DETAIL_KEY = re.compile(DETAIL_KEY_PATTERN)

DetailValue = Annotated[
    StrictBool
    | StrictInt
    | Annotated[StrictFloat, Field(allow_inf_nan=False)]
    | Annotated[StrictStr, Field(max_length=MAX_DETAIL_STRING_LENGTH)],
    Field(union_mode="left_to_right"),
]
TrackId = Annotated[StrictStr, Field(min_length=1, max_length=64)]


class DiagnosticEventIn(BaseModel):
    """One structured diagnostic event as recorded on the device."""

    model_config = ConfigDict(extra="forbid")

    event_id: Annotated[StrictStr, Field(pattern=UUID_PATTERN)] = Field(
        description="Client-generated UUID; (user, event_id) is the idempotency key."
    )
    created_at_ms: Annotated[
        StrictInt, Field(ge=_MIN_CREATED_AT_MS, le=_MAX_CREATED_AT_MS)
    ] = Field(description="Epoch milliseconds on the device clock.")
    kind: DiagnosticKind
    code: Annotated[StrictStr, Field(min_length=1, max_length=80, pattern=CODE_PATTERN)]
    detail: dict[str, DetailValue] = Field(
        description=(
            f"At most {MAX_DETAIL_KEYS} keys matching {DETAIL_KEY_PATTERN}; values are "
            f"numbers, booleans or strings of at most {MAX_DETAIL_STRING_LENGTH} characters."
        ),
        json_schema_extra={
            "maxProperties": MAX_DETAIL_KEYS,
            "propertyNames": {"pattern": DETAIL_KEY_PATTERN},
        },
    )
    from_track_id: TrackId | None = Field(
        description="Required key; must be null unless privacy.diagnostics_include_tracks is on."
    )
    to_track_id: TrackId | None = Field(
        description="Required key; must be null unless privacy.diagnostics_include_tracks is on."
    )
    app_version: Annotated[StrictStr, Field(min_length=1, max_length=64)]
    device_model: Annotated[StrictStr, Field(min_length=1, max_length=120)]
    android_sdk: Annotated[StrictInt, Field(ge=1, le=1000)]

    @field_validator("detail")
    @classmethod
    def _check_detail_keys(cls, value: dict[str, object]) -> dict[str, object]:
        if len(value) > MAX_DETAIL_KEYS:
            raise ValueError(
                f"detail has {len(value)} keys; at most {MAX_DETAIL_KEYS} are allowed"
            )
        bad = sorted(key for key in value if not _DETAIL_KEY.fullmatch(key))
        if bad:
            raise ValueError(
                f"detail keys {bad!r} do not match {DETAIL_KEY_PATTERN}"
            )
        return value


class DiagnosticEventsUpload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    events: list[DiagnosticEventIn] = Field(
        min_length=1, max_length=MAX_EVENTS_PER_UPLOAD
    )

    @field_validator("events")
    @classmethod
    def _unique_event_ids(cls, value: list[DiagnosticEventIn]) -> list[DiagnosticEventIn]:
        seen: set[str] = set()
        repeated: list[str] = []
        for event in value:
            key = event.event_id.lower()
            if key in seen:
                repeated.append(event.event_id)
            seen.add(key)
        if repeated:
            raise ValueError(
                f"event_id values repeat within one upload: {sorted(set(repeated))!r}"
            )
        return value


class DiagnosticEventsUploadResult(BaseModel):
    accepted: int = Field(description="Events stored by this request.")
    duplicates: int = Field(description="Events already stored earlier (same event_id).")


class DiagnosticEventsDeleted(BaseModel):
    deleted: int


class DiagnosticAppVersionCount(BaseModel):
    app_version: str
    count: int


class DiagnosticCodeSummary(BaseModel):
    kind: DiagnosticKind
    code: str
    count: int
    users: int
    devices: int = Field(
        description="Distinct (user, device_model) pairs; the app sends no device id."
    )
    first_seen: datetime
    last_seen: datetime
    top_app_versions: list[DiagnosticAppVersionCount]


class AdminDiagnosticsOverview(BaseModel):
    days: int
    retention_days: int
    since: datetime
    total_events: int
    codes: list[DiagnosticCodeSummary]


class AdminDiagnosticEvent(BaseModel):
    id: int
    event_id: str
    user_id: int
    user_display_name: str | None = None
    kind: DiagnosticKind
    code: str
    detail: dict[str, bool | int | float | str]
    from_track_id: str | None = None
    to_track_id: str | None = None
    app_version: str
    device_model: str
    android_sdk: int
    created_at_ms: int
    received_at: datetime


class AdminDiagnosticEventsPage(BaseModel):
    events: list[AdminDiagnosticEvent]
    next_before: int | None = Field(
        description="Pass as `before` to load older events; null when this page is the last."
    )
