"""Passkey (WebAuthn) sign-in, passwordless sign-up, and passkey management."""
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from ..auth import create_token, get_current_session_user, has_password, set_session_cookie
from ..db.models import Passkey, PasskeyChallenge, User
from ..db.session import get_db
from ..email_identity import normalize_email
from ..schemas.auth import UserOut
from ..schemas.passkeys import (
    PasskeyCeremonyOut,
    PasskeyLoginVerifyRequest,
    PasskeyOut,
    PasskeyRegisterVerifyRequest,
    PasskeyRename,
    PasskeySignupOptionsRequest,
)
from ..services import passkeys
from .auth import _user_out, check_signup, create_account, notify_pending_registration

router = APIRouter(prefix="/api/auth/passkeys", tags=["auth"])
well_known_router = APIRouter(include_in_schema=False)

_NOT_CONFIGURED = "Passkeys sind auf diesem Server nicht eingerichtet."
_CHALLENGE_INVALID = (
    "Die Passkey-Anfrage ist abgelaufen oder wurde schon benutzt. Bitte versuch es noch einmal."
)
_UNKNOWN_PASSKEY = "Dieser Passkey ist für kein Konto auf diesem Server registriert."
_LAST_METHOD = (
    "Das ist deine letzte Anmeldemethode. Lege zuerst ein Passwort oder einen "
    "weiteren Passkey an, bevor du diesen entfernst."
)
_NOT_CONFIGURED_RESPONSES = {
    503: {"description": "Passkeys are not configured on this server (PUBLIC_APP_URL)."}
}


def _utcnow_naive() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _as_naive_utc(value: datetime) -> datetime:
    return value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value


def _require_configured() -> None:
    if not passkeys.configured():
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=_NOT_CONFIGURED)


def _passkey_out(row: Passkey) -> PasskeyOut:
    return PasskeyOut(
        id=row.id,
        name=row.name,
        created_at=row.created_at,
        last_used_at=row.last_used_at,
        backed_up=row.backed_up,
    )


def _clean_name(raw: str) -> str:
    name = raw.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Der Passkey braucht einen Namen.")
    return name


def _start_ceremony(
    db: Session,
    response: Response,
    *,
    purpose: str,
    challenge: str,
    options: dict,
    user_id: int | None = None,
    user_handle: str | None = None,
    email: str | None = None,
    display_name: str | None = None,
    invite_code: str | None = None,
) -> PasskeyCeremonyOut:
    now = _utcnow_naive()
    db.execute(delete(PasskeyChallenge).where(PasskeyChallenge.expires_at < now - timedelta(hours=1)))
    token = secrets.token_urlsafe(32)
    db.add(
        PasskeyChallenge(
            token_hash=passkeys.hash_token(token),
            purpose=purpose,
            challenge=challenge,
            user_id=user_id,
            user_handle=user_handle,
            email=email,
            display_name=display_name,
            invite_code=invite_code,
            created_at=now,
            expires_at=now + passkeys.CHALLENGE_TTL,
        )
    )
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return PasskeyCeremonyOut(
        challenge_id=token,
        options=options,
        expires_in_sec=int(passkeys.CHALLENGE_TTL.total_seconds()),
    )


def _claim_ceremony(db: Session, token: str, purpose: str) -> PasskeyChallenge:
    """Mark a ceremony used (exactly once) and return it, or raise 400."""
    row = db.scalar(
        select(PasskeyChallenge).where(PasskeyChallenge.token_hash == passkeys.hash_token(token))
    )
    now = _utcnow_naive()
    if (
        row is None
        or row.purpose != purpose
        or row.used_at is not None
        or _as_naive_utc(row.expires_at) <= now
    ):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=_CHALLENGE_INVALID)
    claimed = db.execute(
        update(PasskeyChallenge)
        .where(PasskeyChallenge.id == row.id, PasskeyChallenge.used_at.is_(None))
        .values(used_at=now)
    )
    if claimed.rowcount != 1:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=_CHALLENGE_INVALID)
    # Commit the claim on its own: a failed verification must still burn it.
    db.commit()
    return row


def _verify_new_passkey(
    db: Session, credential: dict, challenge: str
) -> passkeys.VerifiedPasskey:
    try:
        verified = passkeys.verify_registration(credential=credential, challenge=challenge)
    except passkeys.PasskeyError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=exc.detail) from exc
    taken = db.scalar(select(Passkey.id).where(Passkey.credential_id == verified.credential_id))
    if taken is not None:
        raise HTTPException(status_code=409, detail="Dieser Passkey ist bereits registriert.")
    return verified


def _store_passkey(
    db: Session, user_id: int, verified: passkeys.VerifiedPasskey, name: str
) -> Passkey:
    row = Passkey(
        user_id=user_id,
        credential_id=verified.credential_id,
        public_key=verified.public_key,
        sign_count=verified.sign_count,
        transports_json=passkeys.encode_transports(verified.transports),
        aaguid=verified.aaguid,
        backed_up=verified.backed_up,
        device_type=verified.device_type,
        name=name,
        created_at=_utcnow_naive(),
    )
    db.add(row)
    return row


# --- sign-in --------------------------------------------------------------
@router.post(
    "/login/options", response_model=PasskeyCeremonyOut, responses=_NOT_CONFIGURED_RESPONSES
)
def login_options(response: Response, db: Session = Depends(get_db)) -> PasskeyCeremonyOut:
    """Start a discoverable-passkey sign-in (no email needed)."""
    _require_configured()
    challenge = passkeys.new_challenge()
    return _start_ceremony(
        db,
        response,
        purpose="login",
        challenge=challenge,
        options=passkeys.authentication_options(challenge=challenge),
    )


@router.post(
    "/login/verify",
    response_model=UserOut,
    responses={
        **_NOT_CONFIGURED_RESPONSES,
        401: {"description": "The passkey's signature, origin or counter did not verify."},
        404: {"description": "No account on this server has this passkey."},
    },
)
def login_verify(
    body: PasskeyLoginVerifyRequest,
    response: Response,
    db: Session = Depends(get_db),
) -> UserOut:
    """Finish a passkey sign-in and set the session cookie."""
    _require_configured()
    ceremony = _claim_ceremony(db, body.challenge_id, "login")
    try:
        credential_id = passkeys.credential_id_of(body.credential)
        user_handle = passkeys.user_handle_of(body.credential)
    except passkeys.PasskeyError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=exc.detail) from exc
    row = db.scalar(select(Passkey).where(Passkey.credential_id == credential_id))
    # 404 (not 401) so clients can tell "unknown passkey, remove it from the
    # password manager" apart from a failed verification of a known one.
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=_UNKNOWN_PASSKEY)
    user = db.get(User, row.user_id)
    if user is None:
        raise RuntimeError(f"Passkey {row.id} points to missing user {row.user_id}")
    if user_handle is not None and user_handle != user.webauthn_user_handle:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=_UNKNOWN_PASSKEY)
    try:
        verified = passkeys.verify_authentication(
            credential=body.credential,
            challenge=ceremony.challenge,
            public_key=row.public_key,
            sign_count=row.sign_count,
        )
    except passkeys.PasskeyError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=exc.detail) from exc
    row.sign_count = verified.new_sign_count
    row.backed_up = verified.backed_up
    row.last_used_at = _utcnow_naive()
    db.commit()
    db.refresh(user)
    response.headers["Cache-Control"] = "no-store"
    set_session_cookie(response, create_token(user.id))
    return _user_out(user)


# --- passwordless sign-up -------------------------------------------------
@router.post(
    "/signup/options",
    response_model=PasskeyCeremonyOut,
    responses={
        **_NOT_CONFIGURED_RESPONSES,
        400: {"description": "Invalid or already used invite code."},
        409: {"description": "Email already registered."},
    },
)
def signup_options(
    body: PasskeySignupOptionsRequest,
    response: Response,
    db: Session = Depends(get_db),
) -> PasskeyCeremonyOut:
    """Start creating a passwordless account whose first sign-in method is a passkey."""
    _require_configured()
    email = normalize_email(str(body.email))
    display_name = (body.display_name or "").strip() or None
    invite = (body.invite or "").strip() or None
    # Reject a taken email or bad invite before the passkey prompt;
    # create_account checks again and claims the invite on verify.
    check_signup(db, email=email, invite_code=invite)
    user_handle = passkeys.new_user_handle()
    challenge = passkeys.new_challenge()
    return _start_ceremony(
        db,
        response,
        purpose="signup",
        challenge=challenge,
        options=passkeys.registration_options(
            challenge=challenge,
            user_handle=user_handle,
            user_name=email,
            user_display_name=display_name or email,
            exclude_credential_ids=[],
        ),
        user_handle=user_handle,
        email=email,
        display_name=display_name,
        invite_code=invite,
    )


@router.post(
    "/signup/verify",
    response_model=UserOut,
    responses={
        **_NOT_CONFIGURED_RESPONSES,
        400: {"description": "Expired ceremony, invalid passkey, or invalid invite code."},
        409: {"description": "Email or passkey already registered."},
    },
)
def signup_verify(
    body: PasskeyRegisterVerifyRequest,
    response: Response,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> UserOut:
    """Create the passwordless account with its first passkey and sign it in."""
    _require_configured()
    name = _clean_name(body.name)
    ceremony = _claim_ceremony(db, body.challenge_id, "signup")
    if ceremony.email is None or ceremony.user_handle is None:
        raise RuntimeError(f"Passkey sign-up ceremony {ceremony.id} lacks email or user handle")
    verified = _verify_new_passkey(db, body.credential, ceremony.challenge)
    user = create_account(
        db,
        email=ceremony.email,
        password_hash="",
        display_name=ceremony.display_name,
        invite_code=ceremony.invite_code,
        webauthn_user_handle=ceremony.user_handle,
    )
    _store_passkey(db, user.id, verified, name)
    db.commit()
    db.refresh(user)
    notify_pending_registration(db, user, background_tasks)
    response.headers["Cache-Control"] = "no-store"
    set_session_cookie(response, create_token(user.id))
    return _user_out(user)


# --- management (signed in) -----------------------------------------------
@router.get("", response_model=list[PasskeyOut])
def list_passkeys(
    user: User = Depends(get_current_session_user),
    db: Session = Depends(get_db),
) -> list[PasskeyOut]:
    rows = db.scalars(
        select(Passkey).where(Passkey.user_id == user.id).order_by(Passkey.created_at, Passkey.id)
    ).all()
    return [_passkey_out(row) for row in rows]


@router.post(
    "/register/options", response_model=PasskeyCeremonyOut, responses=_NOT_CONFIGURED_RESPONSES
)
def register_options(
    response: Response,
    user: User = Depends(get_current_session_user),
    db: Session = Depends(get_db),
) -> PasskeyCeremonyOut:
    """Start adding a passkey to the signed-in account."""
    _require_configured()
    if user.webauthn_user_handle is None:
        user.webauthn_user_handle = passkeys.new_user_handle()
        db.commit()
    existing = list(db.scalars(select(Passkey.credential_id).where(Passkey.user_id == user.id)))
    challenge = passkeys.new_challenge()
    return _start_ceremony(
        db,
        response,
        purpose="register",
        challenge=challenge,
        options=passkeys.registration_options(
            challenge=challenge,
            user_handle=user.webauthn_user_handle,
            user_name=user.email,
            user_display_name=user.display_name or user.email,
            exclude_credential_ids=existing,
        ),
        user_id=user.id,
    )


@router.post(
    "/register/verify",
    response_model=PasskeyOut,
    responses={
        **_NOT_CONFIGURED_RESPONSES,
        400: {"description": "Expired ceremony or invalid passkey."},
        409: {"description": "Passkey already registered."},
    },
)
def register_verify(
    body: PasskeyRegisterVerifyRequest,
    user: User = Depends(get_current_session_user),
    db: Session = Depends(get_db),
) -> PasskeyOut:
    """Store a new passkey for the signed-in account."""
    _require_configured()
    name = _clean_name(body.name)
    ceremony = _claim_ceremony(db, body.challenge_id, "register")
    if ceremony.user_id != user.id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=_CHALLENGE_INVALID)
    verified = _verify_new_passkey(db, body.credential, ceremony.challenge)
    row = _store_passkey(db, user.id, verified, name)
    db.commit()
    db.refresh(row)
    return _passkey_out(row)


def _own_passkey(db: Session, user: User, passkey_id: int) -> Passkey:
    row = db.get(Passkey, passkey_id)
    if row is None or row.user_id != user.id:
        raise HTTPException(status_code=404, detail="Passkey nicht gefunden.")
    return row


@router.patch("/{passkey_id}", response_model=PasskeyOut)
def rename_passkey(
    passkey_id: int,
    body: PasskeyRename,
    user: User = Depends(get_current_session_user),
    db: Session = Depends(get_db),
) -> PasskeyOut:
    row = _own_passkey(db, user, passkey_id)
    row.name = _clean_name(body.name)
    db.commit()
    db.refresh(row)
    return _passkey_out(row)


@router.delete(
    "/{passkey_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={409: {"description": "The passkey is the account's last sign-in method."}},
)
def delete_passkey(
    passkey_id: int,
    user: User = Depends(get_current_session_user),
    db: Session = Depends(get_db),
) -> Response:
    row = _own_passkey(db, user, passkey_id)
    others = db.scalar(
        select(Passkey.id).where(Passkey.user_id == user.id, Passkey.id != row.id).limit(1)
    )
    if others is None and not has_password(user.password_hash) and not user.google_sub:
        raise HTTPException(status_code=409, detail=_LAST_METHOD)
    db.delete(row)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- Android Digital Asset Links -------------------------------------------
@well_known_router.get("/.well-known/assetlinks.json")
def assetlinks() -> JSONResponse:
    """Let the LoggeRythm Android app use this server's passkeys."""
    if not passkeys.configured():
        raise HTTPException(status_code=404, detail=_NOT_CONFIGURED)
    return JSONResponse(passkeys.assetlinks(), headers={"Cache-Control": "public, max-age=3600"})

