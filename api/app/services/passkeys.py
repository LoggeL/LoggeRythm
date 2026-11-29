"""Passkey (WebAuthn) relying-party helpers built on py_webauthn.

The relying party is derived from ``PUBLIC_APP_URL``: its host is the RP ID and
its origin the accepted browser origin. The Android app signs with an
``android:apk-key-hash:`` origin derived from its signing certificate.
"""
from __future__ import annotations

import base64
import hashlib
import json
import secrets
from dataclasses import dataclass
from datetime import timedelta
from typing import Any
from urllib.parse import urlsplit

from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import (
    base64url_to_bytes,
    bytes_to_base64url,
    generate_challenge,
    options_to_json_dict,
)
from webauthn.helpers.exceptions import (
    InvalidAuthenticationResponse,
    InvalidJSONStructure,
    InvalidRegistrationResponse,
)
from webauthn.helpers.structs import (
    AttestationConveyancePreference,
    AuthenticatorSelectionCriteria,
    AuthenticatorTransport,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from .. import config as cfg

RP_NAME = "LoggeRythm"
# How long a ceremony may take. Conditional (autofill) sign-in keeps one
# challenge open while the login page is visible, so the window is generous.
CHALLENGE_TTL = timedelta(minutes=10)
_CEREMONY_TIMEOUT_MS = int(CHALLENGE_TTL.total_seconds() * 1000)

_KNOWN_TRANSPORTS = {t.value for t in AuthenticatorTransport}


class PasskeyError(Exception):
    """A passkey ceremony was rejected; ``detail`` is safe to show to the user."""

    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail


class PasskeysNotConfigured(RuntimeError):
    pass


@dataclass(frozen=True)
class RelyingParty:
    rp_id: str
    web_origin: str
    android_origins: tuple[str, ...]

    @property
    def expected_origins(self) -> list[str]:
        return [self.web_origin, *self.android_origins]


def _secure_web_origin(url: str) -> tuple[str, str] | None:
    """Return (rp_id, origin) when ``url`` is a WebAuthn-capable origin."""
    if not url:
        return None
    parts = urlsplit(url)
    host = parts.hostname
    if not host:
        return None
    # Browsers treat http://localhost as a secure context; IP addresses are
    # never valid RP IDs.
    if not (parts.scheme == "https" or (parts.scheme == "http" and host == "localhost")):
        return None
    origin = f"{parts.scheme}://{parts.netloc}"
    return host, origin


def android_origin(cert_sha256: str) -> str:
    """``android:apk-key-hash:`` origin for a colon-separated SHA-256 fingerprint."""
    raw = bytes.fromhex(cert_sha256.replace(":", ""))
    if len(raw) != 32:
        raise RuntimeError(
            f"ANDROID_APP_CERT_SHA256 entry {cert_sha256!r} is not a SHA-256 fingerprint"
        )
    return "android:apk-key-hash:" + base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def configured() -> bool:
    return _secure_web_origin(cfg.PUBLIC_APP_URL) is not None


def relying_party() -> RelyingParty:
    resolved = _secure_web_origin(cfg.PUBLIC_APP_URL)
    if resolved is None:
        raise PasskeysNotConfigured(
            "Passkeys need PUBLIC_APP_URL to be an https origin (or http://localhost "
            f"for development); got {cfg.PUBLIC_APP_URL!r}."
        )
    rp_id, origin = resolved
    return RelyingParty(
        rp_id=rp_id,
        web_origin=origin,
        android_origins=tuple(android_origin(fp) for fp in cfg.ANDROID_APP_CERT_SHA256),
    )


def assetlinks() -> list[dict[str, Any]]:
    """Digital Asset Links statement that lets the Android app use this RP's passkeys."""
    return [
        {
            # Only credential sharing: handle_all_urls would turn on verified
            # App Links for this host and change how web links open.
            "relation": ["delegate_permission/common.get_login_creds"],
            "target": {
                "namespace": "android_app",
                "package_name": cfg.ANDROID_APP_PACKAGE,
                "sha256_cert_fingerprints": list(cfg.ANDROID_APP_CERT_SHA256),
            },
        }
    ]


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def new_user_handle() -> str:
    # 32 random bytes; WebAuthn user handles must not contain personal data.
    return bytes_to_base64url(secrets.token_bytes(32))


def new_challenge() -> str:
    return bytes_to_base64url(generate_challenge())


def _descriptors(credential_ids: list[str]) -> list[PublicKeyCredentialDescriptor]:
    return [PublicKeyCredentialDescriptor(id=base64url_to_bytes(cid)) for cid in credential_ids]


def registration_options(
    *,
    challenge: str,
    user_handle: str,
    user_name: str,
    user_display_name: str,
    exclude_credential_ids: list[str],
) -> dict[str, Any]:
    rp = relying_party()
    options = generate_registration_options(
        rp_id=rp.rp_id,
        rp_name=RP_NAME,
        user_id=base64url_to_bytes(user_handle),
        user_name=user_name,
        user_display_name=user_display_name,
        challenge=base64url_to_bytes(challenge),
        timeout=_CEREMONY_TIMEOUT_MS,
        attestation=AttestationConveyancePreference.NONE,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,
            user_verification=UserVerificationRequirement.REQUIRED,
        ),
        exclude_credentials=_descriptors(exclude_credential_ids),
    )
    return options_to_json_dict(options)


def authentication_options(*, challenge: str) -> dict[str, Any]:
    rp = relying_party()
    # No allowCredentials: the authenticator offers its discoverable passkeys
    # for this RP, which is what lets sign-in work without typing an email.
    options = generate_authentication_options(
        rp_id=rp.rp_id,
        challenge=base64url_to_bytes(challenge),
        timeout=_CEREMONY_TIMEOUT_MS,
        user_verification=UserVerificationRequirement.REQUIRED,
    )
    return options_to_json_dict(options)


@dataclass(frozen=True)
class VerifiedPasskey:
    credential_id: str
    public_key: bytes
    sign_count: int
    transports: list[str]
    aaguid: str
    backed_up: bool
    device_type: str


def credential_id_of(credential: dict[str, Any]) -> str:
    raw_id = credential.get("rawId", credential.get("id"))
    if not isinstance(raw_id, str) or not raw_id:
        raise PasskeyError("Die Passkey-Antwort enthält keine Credential-ID.")
    return raw_id


def user_handle_of(credential: dict[str, Any]) -> str | None:
    response = credential.get("response")
    if not isinstance(response, dict):
        raise PasskeyError("Die Passkey-Antwort ist unvollständig.")
    handle = response.get("userHandle")
    if handle is None or handle == "":
        return None
    if not isinstance(handle, str):
        raise PasskeyError("Die Passkey-Antwort enthält einen ungültigen userHandle.")
    return handle


def verify_registration(*, credential: dict[str, Any], challenge: str) -> VerifiedPasskey:
    rp = relying_party()
    try:
        verified = verify_registration_response(
            credential=credential,
            expected_challenge=base64url_to_bytes(challenge),
            expected_rp_id=rp.rp_id,
            expected_origin=rp.expected_origins,
            require_user_verification=True,
        )
    except (InvalidRegistrationResponse, InvalidJSONStructure) as exc:
        raise PasskeyError(f"Der Passkey konnte nicht geprüft werden: {exc}") from exc
    response = credential.get("response")
    raw_transports = response.get("transports") if isinstance(response, dict) else None
    transports = (
        [t for t in raw_transports if isinstance(t, str) and t in _KNOWN_TRANSPORTS]
        if isinstance(raw_transports, list)
        else []
    )
    return VerifiedPasskey(
        credential_id=bytes_to_base64url(verified.credential_id),
        public_key=verified.credential_public_key,
        sign_count=verified.sign_count,
        transports=transports,
        aaguid=verified.aaguid,
        backed_up=verified.credential_backed_up,
        device_type=verified.credential_device_type.value,
    )


@dataclass(frozen=True)
class VerifiedAssertion:
    new_sign_count: int
    backed_up: bool


def verify_authentication(
    *,
    credential: dict[str, Any],
    challenge: str,
    public_key: bytes,
    sign_count: int,
) -> VerifiedAssertion:
    rp = relying_party()
    try:
        verified = verify_authentication_response(
            credential=credential,
            expected_challenge=base64url_to_bytes(challenge),
            expected_rp_id=rp.rp_id,
            expected_origin=rp.expected_origins,
            credential_public_key=public_key,
            credential_current_sign_count=sign_count,
            require_user_verification=True,
        )
    except (InvalidAuthenticationResponse, InvalidJSONStructure) as exc:
        raise PasskeyError(f"Der Passkey konnte nicht geprüft werden: {exc}") from exc
    return VerifiedAssertion(
        new_sign_count=verified.new_sign_count,
        backed_up=verified.credential_backed_up,
    )


def encode_transports(transports: list[str]) -> str:
    return json.dumps(transports)
