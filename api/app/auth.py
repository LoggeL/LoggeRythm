"""Authentication: argon2 password hashing, JWT in an httpOnly cookie."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from fastapi import Cookie, Depends, HTTPException, Response, Security, status
from fastapi.security import APIKeyCookie
from jose import JWTError, jwt
from passlib.context import CryptContext
from sqlalchemy.orm import Session

from .config import (
    COOKIE_MAX_AGE,
    COOKIE_SAMESITE,
    COOKIE_SECURE,
    JWT_ALGORITHM,
    JWT_EXPIRE_DAYS,
    JWT_SECRET,
    SESSION_COOKIE,
)
from .db.models import User
from .db.session import get_db

_pwd = CryptContext(schemes=["argon2"], deprecated="auto")

# A required endpoint must expose the browser/mobile session as an OpenAPI
# security scheme, not as an ordinary cookie parameter.  ``auto_error=False``
# deliberately leaves the 401 body under our control (and lets us distinguish
# an unapproved account with 403 below).
_session_cookie_scheme = APIKeyCookie(
    name=SESSION_COOKIE,
    scheme_name=SESSION_COOKIE,
    description=(
        "HttpOnly JWT session cookie set by the login or registration endpoint."
    ),
    auto_error=False,
)


# --- password hashing -----------------------------------------------------
def hash_password(password: str) -> str:
    return _pwd.hash(password)


def has_password(password_hash: str) -> bool:
    return bool(password_hash)


def verify_password(password: str, password_hash: str) -> bool:
    if not password_hash:
        return False
    return _pwd.verify(password, password_hash)


# --- JWT ------------------------------------------------------------------
def create_token(user_id: int) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "iat": now,
        "exp": now + timedelta(days=JWT_EXPIRE_DAYS),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


@dataclass(frozen=True)
class SessionClaims:
    user_id: int
    issued_at: int  # JWT ``iat``, whole seconds since the epoch


def _decode_session(token: str) -> SessionClaims | None:
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        sub = payload.get("sub")
        iat = payload.get("iat")
        if sub is None or iat is None:
            return None
        return SessionClaims(user_id=int(sub), issued_at=int(iat))
    except (JWTError, ValueError, TypeError):
        return None


def session_is_current(user: User, issued_at: int) -> bool:
    """False for sessions issued before the account's last revocation (password reset or change)."""
    cutoff = user.sessions_valid_after
    if cutoff is None:
        return True
    return issued_at >= int(cutoff.replace(tzinfo=timezone.utc).timestamp())


def revoke_sessions(user: User) -> None:
    """End every session issued so far; tokens created from now on stay valid.

    Stored with whole seconds because ``iat`` has whole seconds: a token made
    in the same request (same second) must not be revoked with the rest.
    """
    user.sessions_valid_after = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)


def user_for_session(db: Session, token: str | None) -> User | None:
    """The account a session cookie belongs to, or None if it is invalid or revoked."""
    claims = _decode_session(token) if token else None
    if claims is None:
        return None
    user = db.get(User, claims.user_id)
    if user is None or not session_is_current(user, claims.issued_at):
        return None
    return user


# --- cookie helpers -------------------------------------------------------
def set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=SESSION_COOKIE,
        value=token,
        max_age=COOKIE_MAX_AGE,
        httponly=True,
        secure=COOKIE_SECURE,
        samesite=COOKIE_SAMESITE,
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    # Mirror secure/samesite so the browser matches and actually clears it.
    response.delete_cookie(
        key=SESSION_COOKIE,
        path="/",
        secure=COOKIE_SECURE,
        samesite=COOKIE_SAMESITE,
    )


# --- dependencies ---------------------------------------------------------
def get_current_user_optional(
    sf_session: str | None = Cookie(default=None),
    db: Session = Depends(get_db),
) -> User | None:
    """Return the authenticated user or None (anonymous browse allowed)."""
    return user_for_session(db, sf_session)


def get_current_user(
    sf_session: str | None = Security(_session_cookie_scheme),
    db: Session = Depends(get_db),
) -> User:
    """Return an approved authenticated user or raise 401/403."""
    user = user_for_session(db, sf_session)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated"
        )
    if not user.is_approved and not user.is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Dein Konto wartet noch auf Freigabe durch einen Admin.",
        )
    return user


def get_current_session_user(
    sf_session: str | None = Security(_session_cookie_scheme),
    db: Session = Depends(get_db),
) -> User:
    """Return the cookie user, including pending accounts, or raise 401."""
    user = user_for_session(db, sf_session)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated"
        )
    return user
