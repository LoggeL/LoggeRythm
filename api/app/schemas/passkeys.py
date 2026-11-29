"""Passkey (WebAuthn) request/response schemas."""
from datetime import datetime
from typing import Any

from pydantic import BaseModel, EmailStr, Field


class PasskeyCeremonyOut(BaseModel):
    """Options for navigator.credentials / Credential Manager plus the token to finish with."""

    challenge_id: str
    # PublicKeyCredentialCreationOptionsJSON or PublicKeyCredentialRequestOptionsJSON.
    options: dict[str, Any]
    expires_in_sec: int


class PasskeySignupOptionsRequest(BaseModel):
    email: EmailStr
    display_name: str | None = Field(default=None, max_length=120)
    invite: str | None = Field(default=None, max_length=64)


class PasskeyLoginVerifyRequest(BaseModel):
    challenge_id: str = Field(min_length=20, max_length=200)
    # The PublicKeyCredential serialized with toJSON() / Credential Manager's responseJson.
    credential: dict[str, Any]


class PasskeyRegisterVerifyRequest(BaseModel):
    challenge_id: str = Field(min_length=20, max_length=200)
    credential: dict[str, Any]
    name: str = Field(min_length=1, max_length=80)


class PasskeyRename(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class PasskeyOut(BaseModel):
    id: int
    name: str
    created_at: datetime
    last_used_at: datetime | None = None
    # True for synced passkeys (password manager / cloud keychain).
    backed_up: bool
