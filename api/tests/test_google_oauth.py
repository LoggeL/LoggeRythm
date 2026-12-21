from datetime import datetime, timedelta, timezone
import html
import json
import re
import sqlite3
import tempfile
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlparse

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import FastAPI
from fastapi.testclient import TestClient
from jose import jwk, jwt
from sqlalchemy import create_engine, delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

from support import memory_engine
from app import config as cfg
from app.auth import verify_password
from app.db.models import InviteCode, OAuthExchangeCode, OAuthState, PasswordResetToken, User
from app.db.session import get_db
from app.main import _run_column_migrations
from app.routers import admin as admin_router
from app.routers import auth as auth_router
from app.routers import profile as profile_router
from app.schemas.auth import LoginRequest, PasswordResetRequest
from app.services import auth_mail, google_oauth, mail


def _make_rsa_jwk(kid: str):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    priv_pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    pub_pem = key.public_key().public_bytes(
        serialization.Encoding.PEM,
        serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    jwk_dict = jwk.construct(pub_pem, algorithm="RS256").to_dict()
    jwk_dict["kid"] = kid
    jwk_dict["use"] = "sig"
    jwk_dict["alg"] = "RS256"
    return priv_pem, jwk_dict


class GoogleOAuthTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.priv_k1, cls.jwk_k1 = _make_rsa_jwk("k1")
        cls.priv_k2, cls.jwk_k2 = _make_rsa_jwk("k2")

    def setUp(self) -> None:
        google_oauth.clear_jwks_cache()
        self.engine = memory_engine(foreign_keys=True)
        self.SessionFactory = sessionmaker(
            bind=self.engine, autoflush=False, expire_on_commit=False
        )

        test_app = FastAPI()
        test_app.include_router(auth_router.router)
        test_app.include_router(profile_router.router)
        test_app.include_router(admin_router.router)

        def override_get_db():
            db = self.SessionFactory()
            try:
                yield db
            finally:
                db.close()

        test_app.dependency_overrides[get_db] = override_get_db
        self.client = TestClient(test_app)

        self.enterContext(patch.object(cfg, "GOOGLE_CLIENT_ID", "google-client-id"))
        self.enterContext(patch.object(cfg, "GOOGLE_CLIENT_SECRET", "google-client-secret"))
        self.enterContext(patch.object(cfg, "PUBLIC_APP_URL", "https://music.example.com"))
        self.enterContext(patch.object(cfg, "COOKIE_SECURE", False))
        self.enterContext(patch.object(mail, "configured", return_value=False))

    def tearDown(self) -> None:
        google_oauth.clear_jwks_cache()
        self.engine.dispose()

    def db_session(self) -> Session:
        return self.SessionFactory()

    def sign_id_token(
        self,
        *,
        sub: str = "google-sub-1",
        email: str = "Listener@Example.COM",
        email_verified: object = True,
        name: str | None = "Test Listener",
        nonce: str = "nonce-1",
        aud: str = "google-client-id",
        iss: str = "https://accounts.google.com",
        exp_offset: timedelta = timedelta(minutes=15),
        kid: str = "k1",
        priv_pem: bytes | None = None,
    ) -> str:
        now = datetime.now(timezone.utc)
        claims: dict[str, object] = {
            "sub": sub,
            "email": email,
            "nonce": nonce,
            "aud": aud,
            "iss": iss,
            "iat": int(now.timestamp()),
            "exp": int((now + exp_offset).timestamp()),
            "at_hash": "dummy-at-hash",
        }
        if email_verified is not None:
            claims["email_verified"] = email_verified
        if name is not None:
            claims["name"] = name
        return jwt.encode(
            claims,
            priv_pem or self.priv_k1,
            algorithm="RS256",
            headers={"kid": kid},
        )

    def mock_jwks_and_token(
        self,
        *,
        keys: list[dict] | None = None,
        token_builder=None,
    ):
        active_keys = keys if keys is not None else [self.jwk_k1]
        jwks_response = Mock(
            status_code=200,
            headers={"Cache-Control": "public, max-age=300"},
            json=Mock(return_value={"keys": active_keys}),
        )

        def post_side_effect(url, **kwargs):
            code = kwargs["data"]["code"]
            if callable(token_builder):
                id_tok = token_builder(code)
            else:
                id_tok = code
            return Mock(status_code=200, json=Mock(return_value={"id_token": id_tok}))

        return (
            patch.object(google_oauth.requests, "get", return_value=jwks_response),
            patch.object(google_oauth.requests, "post", side_effect=post_side_effect),
        )

    def _start_web(self, **params) -> tuple[str, str]:
        res = self.client.get("/api/auth/google/start", params=params, follow_redirects=False)
        self.assertEqual(res.status_code, 302)
        location = res.headers["location"]
        query = parse_qs(urlparse(location).query)
        state = query["state"][0]
        nonce = query["nonce"][0]
        self.assertIn("code_challenge", query)
        self.assertEqual(query["code_challenge_method"], ["S256"])
        self.assertEqual(query["redirect_uri"], ["https://music.example.com/api/auth/google/callback"])
        return state, nonce

    def test_runtime_config_validation_for_google_oauth(self) -> None:
        cfg.validate_runtime_config()

        with patch.object(cfg, "GOOGLE_CLIENT_ID", ""), patch.object(cfg, "GOOGLE_CLIENT_SECRET", ""):
            cfg.validate_runtime_config()

        with patch.object(cfg, "GOOGLE_CLIENT_SECRET", ""):
            with self.assertRaisesRegex(RuntimeError, "GOOGLE_CLIENT_SECRET"):
                cfg.validate_runtime_config()

        with patch.object(cfg, "PUBLIC_APP_URL", ""):
            with self.assertRaisesRegex(RuntimeError, "PUBLIC_APP_URL"):
                cfg.validate_runtime_config()

        with patch.object(cfg, "PUBLIC_APP_URL", "music.example.com"):
            with self.assertRaisesRegex(RuntimeError, "absolute http"):
                cfg.validate_runtime_config()

    def test_auth_providers_and_admin_status_reflect_google_config(self) -> None:
        self.assertEqual(self.client.get("/api/auth/providers").json(), {"google": True, "passkey": True})
        with patch.object(cfg, "GOOGLE_CLIENT_SECRET", ""):
            self.assertEqual(self.client.get("/api/auth/providers").json(), {"google": False, "passkey": True})

        with self.db_session() as db:
            admin = User(email="admin@example.com", password_hash="", is_admin=True, is_approved=True)
            db.add(admin)
            db.commit()
            with patch.object(admin_router.deezer_client, "health", return_value=False):
                status_out = admin_router.system_status(_admin=admin, db=db)
        self.assertTrue(status_out.integrations.google_oauth_configured)

    def test_web_first_user_becomes_approved_admin_without_password(self) -> None:
        state, nonce = self._start_web(next="/library?tab=playlists")
        id_token = self.sign_id_token(sub="sub-first", email="First.User@Example.COM", nonce=nonce)

        get_patch, post_patch = self.mock_jwks_and_token()
        with get_patch, post_patch:
            cb = self.client.get(
                "/api/auth/google/callback",
                params={"code": id_token, "state": state},
                follow_redirects=False,
            )

        self.assertEqual(cb.status_code, 303)
        self.assertEqual(cb.headers["location"], "/library?tab=playlists")
        self.assertIn("sf_session=", cb.headers.get("set-cookie", ""))

        me = self.client.get("/api/auth/me")
        self.assertEqual(me.status_code, 200)
        self.assertEqual(
            me.json(),
            {
                "id": 1,
                "email": "first.user@example.com",
                "display_name": "Test Listener",
                "is_admin": True,
                "is_approved": True,
                "avatar_url": None,
                "has_password": False,
                "google_linked": True,
            },
        )
        with self.db_session() as db:
            stored = db.get(User, 1)
            self.assertIsNotNone(stored)
            self.assertEqual(stored.password_hash, "")
            self.assertEqual(stored.google_sub, "sub-first")

    def test_web_subsequent_user_pending_notifies_admin_and_invite_auto_approves(self) -> None:
        with self.db_session() as db:
            admin = User(
                email="admin@example.com",
                password_hash="",
                google_sub="sub-admin",
                is_admin=True,
                is_approved=True,
            )
            db.add(admin)
            db.flush()
            invite = InviteCode(code="INV12345", created_by=admin.id)
            db.add(invite)
            db.commit()

        # Without invite -> pending approval + admin mail scheduled.
        state1, nonce1 = self._start_web(origin="/login")
        tok1 = self.sign_id_token(sub="sub-pending", email="pending@example.com", nonce=nonce1)
        get_p, post_p = self.mock_jwks_and_token()
        with (
            patch.object(mail, "configured", return_value=True),
            patch.object(auth_mail, "send_pending_registration_notice") as send_notice,
            get_p,
            post_p,
        ):
            cb1 = self.client.get(
                "/api/auth/google/callback",
                params={"code": tok1, "state": state1},
                follow_redirects=False,
            )
        self.assertEqual(cb1.status_code, 303)
        send_notice.assert_called_once_with(["admin@example.com"], "pending@example.com")
        self.assertFalse(self.client.get("/api/auth/me").json()["is_approved"])

        # With valid invite -> approved and invite atomically consumed.
        self.client.cookies.clear()
        state2, nonce2 = self._start_web(origin="/register", invite="INV12345")
        tok2 = self.sign_id_token(sub="sub-invited", email="invited@example.com", nonce=nonce2)
        get_p, post_p = self.mock_jwks_and_token()
        with get_p, post_p:
            cb2 = self.client.get(
                "/api/auth/google/callback",
                params={"code": tok2, "state": state2},
                follow_redirects=False,
            )
        self.assertEqual(cb2.status_code, 303)
        me2 = self.client.get("/api/auth/me").json()
        self.assertTrue(me2["is_approved"])
        with self.db_session() as db:
            consumed = db.get(InviteCode, "INV12345")
            self.assertEqual(consumed.used_by, me2["id"])
            self.assertIsNotNone(consumed.used_at)

        # Reused invite fails cleanly without creating user.
        self.client.cookies.clear()
        state3, nonce3 = self._start_web(origin="/register", invite="INV12345")
        tok3 = self.sign_id_token(sub="sub-bad-inv", email="badinv@example.com", nonce=nonce3)
        get_p, post_p = self.mock_jwks_and_token()
        with get_p, post_p:
            cb3 = self.client.get(
                "/api/auth/google/callback",
                params={"code": tok3, "state": state3},
                follow_redirects=False,
            )
        self.assertEqual(cb3.status_code, 303)
        self.assertIn("oauth_error=invalid_invite", cb3.headers["location"])
        with self.db_session() as db:
            self.assertIsNone(
                db.scalar(select(User).where(User.email == "badinv@example.com"))
            )

    def _google_callback(self, state: str, token: str):
        get_p, post_p = self.mock_jwks_and_token()
        with get_p, post_p:
            return self.client.get(
                "/api/auth/google/callback",
                params={"code": token, "state": state},
                follow_redirects=False,
            )

    def _add_password_user(self, email: str = "existing@example.com") -> int:
        with self.db_session() as db:
            existing = User(
                email=email,
                password_hash=auth_router.hash_password("secret-pw-123"),
                display_name="Existing User",
                is_admin=True,
                is_approved=True,
            )
            db.add(existing)
            db.commit()
            return existing.id

    def _password_login(self, email: str = "existing@example.com") -> None:
        res = self.client.post(
            "/api/auth/login", json={"email": email, "password": "secret-pw-123"}
        )
        self.assertEqual(res.status_code, 200, res.text)

    def _start_web_link(self) -> tuple[str, str]:
        res = self.client.get("/api/auth/google/link/start", follow_redirects=False)
        self.assertEqual(res.status_code, 302, res.text)
        query = parse_qs(urlparse(res.headers["location"]).query)
        return query["state"][0], query["nonce"][0]

    def test_google_sign_in_never_links_an_existing_account_by_email(self) -> None:
        existing_id = self._add_password_user()

        state, nonce = self._start_web()
        cb = self._google_callback(
            state,
            self.sign_id_token(sub="sub-squat", email="EXISTING@Example.com", nonce=nonce),
        )
        self.assertEqual(cb.status_code, 303)
        self.assertEqual(cb.headers["location"], "/login?oauth_error=google_link_required")
        self.assertNotIn("sf_session", self.client.cookies)
        with self.db_session() as db:
            self.assertIsNone(db.get(User, existing_id).google_sub)
            self.assertEqual(db.scalar(select(func.count()).select_from(User)), 1)

    def test_signed_in_user_links_google_from_the_profile(self) -> None:
        existing_id = self._add_password_user()

        # Not signed in: the link flow sends the browser to the login page.
        anonymous = self.client.get("/api/auth/google/link/start", follow_redirects=False)
        self.assertEqual(anonymous.status_code, 302)
        self.assertEqual(anonymous.headers["location"], "/login?next=%2Faccount")

        self._password_login()
        session_before = self.client.cookies.get("sf_session")
        state, nonce = self._start_web_link()
        # The Google account may use another address than the LoggeRythm account.
        cb = self._google_callback(
            state, self.sign_id_token(sub="sub-linked", email="me@gmail.example", nonce=nonce)
        )
        self.assertEqual(cb.status_code, 303)
        self.assertEqual(cb.headers["location"], "/account?google_linked=1")
        self.assertEqual(self.client.cookies.get("sf_session"), session_before)
        me = self.client.get("/api/auth/me").json()
        self.assertEqual(me["id"], existing_id)
        self.assertTrue(me["google_linked"])
        self.assertTrue(me["has_password"])

        # From now on Google signs in to this account; the password still works.
        self.client.cookies.clear()
        state2, nonce2 = self._start_web(origin="/register", invite="IGNORED_FOR_EXISTING")
        cb2 = self._google_callback(
            state2, self.sign_id_token(sub="sub-linked", email="other@example.com", nonce=nonce2)
        )
        self.assertEqual(cb2.headers["location"], "/")
        self.assertEqual(self.client.get("/api/auth/me").json()["id"], existing_id)
        self.client.cookies.clear()
        self._password_login()

        # Another Google account for the same email is a conflict at sign-in.
        self.client.cookies.clear()
        state3, nonce3 = self._start_web()
        cb3 = self._google_callback(
            state3, self.sign_id_token(sub="sub-intruder", email="existing@example.com", nonce=nonce3)
        )
        self.assertIn("oauth_error=google_account_conflict", cb3.headers["location"])

    def test_link_rejects_used_google_accounts_and_foreign_sessions(self) -> None:
        self._add_password_user("a@example.com")
        self._add_password_user("b@example.com")
        with self.db_session() as db:
            db.execute(update(User).where(User.email == "b@example.com").values(google_sub="sub-b"))
            db.commit()

        self._password_login("a@example.com")
        state, nonce = self._start_web_link()
        taken = self._google_callback(
            state, self.sign_id_token(sub="sub-b", email="b@gmail.example", nonce=nonce)
        )
        self.assertEqual(taken.headers["location"], "/account?oauth_error=google_account_in_use")

        # The callback must come back to the session that started the link.
        state2, nonce2 = self._start_web_link()
        oauth_cookie = self.client.cookies.get("sf_oauth_state", path="/api/auth/google/callback")
        self.client.cookies.clear()
        self._password_login("b@example.com")
        self.client.cookies.set("sf_oauth_state", oauth_cookie, path="/api/auth/google/callback")
        foreign = self._google_callback(
            state2, self.sign_id_token(sub="sub-a", email="a@gmail.example", nonce=nonce2)
        )
        self.assertEqual(foreign.headers["location"], "/account?oauth_error=invalid_state")
        with self.db_session() as db:
            self.assertIsNone(
                db.scalar(select(User.google_sub).where(User.email == "a@example.com"))
            )

    def _reset_password(self, user_id: int, requested_at: datetime) -> None:
        token = "reset-token-for-the-google-link-test"
        with self.db_session() as db:
            db.add(
                PasswordResetToken(
                    user_id=user_id,
                    token_hash=auth_router._hash_reset_token(token),
                    created_at=requested_at,
                    expires_at=requested_at + timedelta(hours=1),
                )
            )
            db.commit()
        res = self.client.post(
            "/api/auth/password/reset", json={"token": token, "password": "the owners password"}
        )
        self.assertEqual(res.status_code, 200, res.text)

    def test_password_reset_removes_a_profile_google_link_made_before_it(self) -> None:
        squatted_id = self._add_password_user()
        self._password_login()
        state, nonce = self._start_web_link()
        self._google_callback(
            state, self.sign_id_token(sub="sub-squatter", email="squatter@gmail.example", nonce=nonce)
        )
        self.assertTrue(self.client.get("/api/auth/me").json()["google_linked"])

        self.client.cookies.clear()
        self._reset_password(squatted_id, auth_router._utcnow_naive())
        me = self.client.get("/api/auth/me").json()
        self.assertFalse(me["google_linked"])

        # The squatter's Google account no longer signs in to the account.
        self.client.cookies.clear()
        state2, nonce2 = self._start_web()
        cb = self._google_callback(
            state2, self.sign_id_token(sub="sub-squatter", email="squatter@gmail.example", nonce=nonce2)
        )
        # It only reaches a separate new (pending) account for its own address.
        self.assertEqual(cb.status_code, 303)
        me_after = self.client.get("/api/auth/me").json()
        self.assertNotEqual(me_after["id"], squatted_id)
        self.assertEqual(me_after["email"], "squatter@gmail.example")

    def test_password_reset_keeps_google_links_it_cannot_doubt(self) -> None:
        # Linked after the reset was requested (by the owner), or a link
        # without a date (account created by Google / former email match).
        later_id = self._add_password_user("later@example.com")
        legacy_id = self._add_password_user("legacy@example.com")
        requested_at = auth_router._utcnow_naive()
        with self.db_session() as db:
            db.execute(
                update(User)
                .where(User.id == later_id)
                .values(google_sub="sub-later", google_linked_at=requested_at + timedelta(seconds=5))
            )
            db.execute(update(User).where(User.id == legacy_id).values(google_sub="sub-legacy"))
            db.commit()
        self._reset_password(later_id, requested_at)
        with self.db_session() as db:
            db.execute(delete(PasswordResetToken))
            db.commit()
        self.client.cookies.clear()
        self._reset_password(legacy_id, requested_at)
        with self.db_session() as db:
            self.assertEqual(db.get(User, later_id).google_sub, "sub-later")
            self.assertEqual(db.get(User, legacy_id).google_sub, "sub-legacy")

    def test_mobile_link_needs_the_signed_in_user_and_its_handoff_secret(self) -> None:
        self.assertEqual(self.client.post("/api/auth/google/mobile/link/start").status_code, 401)
        existing_id = self._add_password_user()
        self._password_login()
        started = self.client.post("/api/auth/google/mobile/link/start")
        self.assertEqual(started.status_code, 200, started.text)
        body = started.json()
        query = parse_qs(urlparse(body["auth_url"]).query)
        cb = self._google_callback(
            query["state"][0],
            self.sign_id_token(sub="sub-mobile-link", email="x@gmail.example", nonce=query["nonce"][0]),
        )
        self.assertTrue(self._extract_mobile_handoff_url(cb).startswith("loggerythm://auth/google/callback?code="))
        code = parse_qs(urlparse(self._extract_mobile_handoff_url(cb)).query)["code"][0]
        with self.db_session() as db:
            self.assertIsNone(db.get(User, existing_id).google_sub)  # not before the exchange

        # A link code never signs anyone in.
        as_login = self.client.post(
            "/api/auth/google/mobile/exchange",
            json={"code": code, "handoff_secret": body["handoff_secret"]},
        )
        self.assertEqual(as_login.status_code, 400)
        wrong_secret = self.client.post(
            "/api/auth/google/mobile/link/exchange",
            json={"code": code, "handoff_secret": "x" * 32},
        )
        self.assertEqual(wrong_secret.status_code, 400)
        linked = self.client.post(
            "/api/auth/google/mobile/link/exchange",
            json={"code": code, "handoff_secret": body["handoff_secret"]},
        )
        self.assertEqual(linked.status_code, 200, linked.text)
        self.assertTrue(linked.json()["google_linked"])
        replay = self.client.post(
            "/api/auth/google/mobile/link/exchange",
            json={"code": code, "handoff_secret": body["handoff_secret"]},
        )
        self.assertEqual(replay.status_code, 400)

        # Linking a second, different Google account is refused with 409.
        started2 = self.client.post("/api/auth/google/mobile/link/start").json()
        q2 = parse_qs(urlparse(started2["auth_url"]).query)
        cb2 = self._google_callback(
            q2["state"][0],
            self.sign_id_token(sub="sub-other", email="y@gmail.example", nonce=q2["nonce"][0]),
        )
        code2 = parse_qs(urlparse(self._extract_mobile_handoff_url(cb2)).query)["code"][0]
        second = self.client.post(
            "/api/auth/google/mobile/link/exchange",
            json={"code": code2, "handoff_secret": started2["handoff_secret"]},
        )
        self.assertEqual(second.status_code, 409)
        self.assertIn("anderen Google-Konto", second.json()["detail"])

        # A sign-in code cannot be redeemed as a link.
        self.client.cookies.clear()
        login_start = self.client.post("/api/auth/google/mobile/start", json={"invite": None}).json()
        q3 = parse_qs(urlparse(login_start["auth_url"]).query)
        cb3 = self._google_callback(
            q3["state"][0],
            self.sign_id_token(sub="sub-mobile-link", email="x@gmail.example", nonce=q3["nonce"][0]),
        )
        login_code = parse_qs(urlparse(self._extract_mobile_handoff_url(cb3)).query)["code"][0]
        self._password_login()
        as_link = self.client.post(
            "/api/auth/google/mobile/link/exchange",
            json={"code": login_code, "handoff_secret": login_start["handoff_secret"]},
        )
        self.assertEqual(as_link.status_code, 400)

    def test_id_token_validation_and_jwks_key_rotation(self) -> None:
        # Unverified email rejected.
        for bad_verified in (False, "true", None):
            tok = self.sign_id_token(email_verified=bad_verified, nonce="n1")
            get_p, _ = self.mock_jwks_and_token()
            with get_p, self.assertRaises(google_oauth.GoogleOAuthError) as ctx:
                google_oauth.verify_id_token(tok, expected_nonce="n1")
            self.assertEqual(ctx.exception.code, "google_email_unverified")

        # Bad aud / iss / nonce / expired exp / unknown kid rejected.
        for label, kwargs in (
            ("aud", {"aud": "other-client"}),
            ("iss", {"iss": "https://evil.example"}),
            ("nonce", {"nonce": "wrong-nonce"}),
            ("exp", {"exp_offset": timedelta(minutes=-5)}),
            ("kid", {"kid": "unknown-kid"}),
        ):
            tok = self.sign_id_token(**kwargs) if label != "nonce" else self.sign_id_token(nonce="wrong")
            get_p, _ = self.mock_jwks_and_token()
            with self.subTest(case=label), get_p, self.assertRaises(google_oauth.GoogleOAuthError) as ctx:
                google_oauth.verify_id_token(tok, expected_nonce="nonce-1")
            self.assertEqual(ctx.exception.code, "google_invalid_token")

        # Key rotation: first fetch caches k1, then k2 arrives and triggers a refresh.
        google_oauth.clear_jwks_cache()
        tok_k1 = self.sign_id_token(kid="k1", priv_pem=self.priv_k1, nonce="n-rot")
        tok_k2 = self.sign_id_token(kid="k2", priv_pem=self.priv_k2, nonce="n-rot")
        resp1 = Mock(status_code=200, headers={}, json=Mock(return_value={"keys": [self.jwk_k1]}))
        resp2 = Mock(status_code=200, headers={}, json=Mock(return_value={"keys": [self.jwk_k1, self.jwk_k2]}))
        with patch.object(google_oauth.requests, "get", side_effect=[resp1, resp2]) as get_mock:
            id1 = google_oauth.verify_id_token(tok_k1, expected_nonce="n-rot")
            id2 = google_oauth.verify_id_token(tok_k2, expected_nonce="n-rot")
        self.assertEqual(id1.sub, id2.sub)
        self.assertEqual(get_mock.call_count, 2)

    def test_state_binding_replay_expiry_and_cancel_redirect(self) -> None:
        # Missing state -> invalid_state
        missing = self.client.get("/api/auth/google/callback", follow_redirects=False)
        self.assertEqual(missing.status_code, 303)
        self.assertEqual(missing.headers["location"], "/login?oauth_error=invalid_state")

        # Missing/tampered cookie -> invalid_state
        state, _ = self._start_web()
        self.client.cookies.set(google_oauth.STATE_COOKIE, "wrong-cookie")
        bad_cookie = self.client.get(
            "/api/auth/google/callback",
            params={"state": state, "code": "abc"},
            follow_redirects=False,
        )
        self.assertEqual(bad_cookie.headers["location"], "/login?oauth_error=invalid_state")

        # Replay of same state fails cleanly.
        replay = self.client.get(
            "/api/auth/google/callback",
            params={"state": state, "code": "abc"},
            follow_redirects=False,
        )
        self.assertEqual(replay.headers["location"], "/login?oauth_error=invalid_state")

        # Cancel preserves origin_path, next, and invite.
        self.client.cookies.clear()
        cancel_state, _ = self._start_web(
            origin="/register", next="/library", invite="INV99"
        )
        cancel_res = self.client.get(
            "/api/auth/google/callback",
            params={"state": cancel_state, "error": "access_denied"},
            follow_redirects=False,
        )
        self.assertEqual(cancel_res.status_code, 303)
        parsed = urlparse(cancel_res.headers["location"])
        self.assertEqual(parsed.path, "/register")
        self.assertEqual(
            parse_qs(parsed.query),
            {"oauth_error": ["access_denied"], "next": ["/library"], "invite": ["INV99"]},
        )

        # Expired state fails cleanly.
        exp_state, _ = self._start_web()
        with self.db_session() as db:
            row = db.scalar(
                select(OAuthState).where(
                    OAuthState.state_hash == google_oauth.hash_secret(exp_state)
                )
            )
            row.expires_at = auth_router._utcnow_naive() - timedelta(seconds=1)
            db.commit()
        exp_res = self.client.get(
            "/api/auth/google/callback",
            params={"state": exp_state, "code": "abc"},
            follow_redirects=False,
        )
        self.assertEqual(exp_res.headers["location"], "/login?oauth_error=invalid_state")

    def test_google_only_user_cannot_login_with_password_until_password_set(self) -> None:
        self.assertFalse(verify_password("anything", ""))

        state, nonce = self._start_web()
        tok = self.sign_id_token(sub="sub-nopw", email="nopw@example.com", nonce=nonce)
        get_p, post_p = self.mock_jwks_and_token()
        with get_p, post_p:
            self.client.get(
                "/api/auth/google/callback",
                params={"code": tok, "state": state},
                follow_redirects=False,
            )

        self.client.cookies.clear()
        failed_login = self.client.post(
            "/api/auth/login",
            json={"email": "nopw@example.com", "password": "some-password"},
        )
        self.assertEqual(failed_login.status_code, 401)

        # Set a password via PATCH /api/me (or reset_password) and verify password login then succeeds.
        state2, nonce2 = self._start_web()
        tok2 = self.sign_id_token(sub="sub-nopw", email="nopw@example.com", nonce=nonce2)
        get_p, post_p = self.mock_jwks_and_token()
        with get_p, post_p:
            self.client.get(
                "/api/auth/google/callback",
                params={"code": tok2, "state": state2},
                follow_redirects=False,
            )
        patched = self.client.patch("/api/me", json={"password": "new-secure-password"})
        self.assertEqual(patched.status_code, 200)
        self.assertTrue(patched.json()["has_password"])
        self.assertTrue(patched.json()["google_linked"])

        self.client.cookies.clear()
        ok_login = self.client.post(
            "/api/auth/login",
            json={"email": "nopw@example.com", "password": "new-secure-password"},
        )
        self.assertEqual(ok_login.status_code, 200)

    def _extract_mobile_handoff_url(self, response) -> str:
        self.assertEqual(response.status_code, 200)
        headers = {k.lower(): v for k, v in response.headers.items()}
        self.assertNotIn("set-cookie", headers)
        self.assertNotIn("location", headers)
        self.assertTrue(headers.get("content-type", "").startswith("text/html"))
        self.assertEqual(headers.get("cache-control"), "no-store")
        self.assertEqual(headers.get("referrer-policy"), "no-referrer")
        self.assertEqual(headers.get("x-frame-options"), "DENY")
        csp = headers.get("content-security-policy", "")
        nonce_match = re.search(r"script-src 'nonce-([^']+)'", csp)
        self.assertIsNotNone(nonce_match, f"Missing CSP nonce in {csp!r}")
        nonce = nonce_match.group(1)

        href_match = re.search(r'<a id="open-app"[^>]*href="([^"]+)"', response.text)
        self.assertIsNotNone(href_match, f"Missing open-app button in {response.text!r}")
        href_url = html.unescape(href_match.group(1))

        script_match = re.search(
            rf'<script nonce="{re.escape(nonce)}">window\.location\.replace\(("[^"]+")\);</script>',
            response.text,
        )
        self.assertIsNotNone(script_match, f"Missing nonced redirect script in {response.text!r}")
        script_url = json.loads(script_match.group(1))
        self.assertEqual(script_url, href_url)
        return href_url

    def test_mobile_google_oauth_flow_start_callback_exchange_and_errors(self) -> None:
        with patch.object(cfg, "GOOGLE_CLIENT_SECRET", ""):
            disabled = self.client.post("/api/auth/google/mobile/start", json={"invite": None})
            self.assertEqual(disabled.status_code, 503)

        started = self.client.post("/api/auth/google/mobile/start", json={"invite": None})
        self.assertEqual(started.status_code, 200)
        body = started.json()
        handoff_secret = body["handoff_secret"]
        self.assertEqual(body["expires_in_sec"], 600)
        query = parse_qs(urlparse(body["auth_url"]).query)
        state = query["state"][0]
        nonce = query["nonce"][0]

        tok = self.sign_id_token(sub="sub-mobile", email="mobile@example.com", nonce=nonce)
        get_p, post_p = self.mock_jwks_and_token()
        with get_p, post_p:
            cb = self.client.get(
                "/api/auth/google/callback",
                params={"code": tok, "state": state},
                follow_redirects=False,
            )
        cb_target = self._extract_mobile_handoff_url(cb)
        cb_url = urlparse(cb_target)
        self.assertEqual(cb_url.scheme, "loggerythm")
        self.assertEqual(cb_url.netloc, "auth")
        self.assertEqual(cb_url.path, "/google/callback")
        exchange_code = parse_qs(cb_url.query)["code"][0]

        # Reloading/replaying the already-used mobile callback must stay in the
        # mobile handoff (error=invalid_state) instead of opening the web /login page.
        replayed_cb = self.client.get(
            "/api/auth/google/callback",
            params={"code": tok, "state": state},
            follow_redirects=False,
        )
        self.assertEqual(
            self._extract_mobile_handoff_url(replayed_cb),
            "loggerythm://auth/google/callback?error=invalid_state",
        )

        # Wrong handoff secret fails without consuming or leaking session.
        bad_secret = self.client.post(
            "/api/auth/google/mobile/exchange",
            json={"code": exchange_code, "handoff_secret": "x" * 32},
        )
        self.assertEqual(bad_secret.status_code, 400)

        # Valid exchange sets sf_session and returns UserOut.
        exchanged = self.client.post(
            "/api/auth/google/mobile/exchange",
            json={"code": exchange_code, "handoff_secret": handoff_secret},
        )
        self.assertEqual(exchanged.status_code, 200)
        self.assertIn("sf_session=", exchanged.headers.get("set-cookie", ""))
        self.assertEqual(exchanged.json()["has_password"], False)
        self.assertEqual(exchanged.json()["google_linked"], True)

        # Replay of same exchange code returns 400.
        replay = self.client.post(
            "/api/auth/google/mobile/exchange",
            json={"code": exchange_code, "handoff_secret": handoff_secret},
        )
        self.assertEqual(replay.status_code, 400)

        # Mobile cancel returns the mobile handoff page with error=access_denied.
        started2 = self.client.post("/api/auth/google/mobile/start", json={"invite": None}).json()
        state2 = parse_qs(urlparse(started2["auth_url"]).query)["state"][0]
        cancel_cb = self.client.get(
            "/api/auth/google/callback",
            params={"state": state2, "error": "access_denied"},
            follow_redirects=False,
        )
        self.assertEqual(
            self._extract_mobile_handoff_url(cancel_cb),
            "loggerythm://auth/google/callback?error=access_denied",
        )

        # Expired mobile state returns mobile handoff with error=invalid_state, never web /login.
        expired_start = self.client.post("/api/auth/google/mobile/start", json={"invite": None}).json()
        expired_state = parse_qs(urlparse(expired_start["auth_url"]).query)["state"][0]
        with self.db_session() as db:
            row = db.scalar(
                select(OAuthState).where(
                    OAuthState.state_hash == google_oauth.hash_secret(expired_state)
                )
            )
            row.expires_at = auth_router._utcnow_naive() - timedelta(seconds=1)
            db.commit()
        expired_cb = self.client.get(
            "/api/auth/google/callback",
            params={"state": expired_state, "code": "abc"},
            follow_redirects=False,
        )
        self.assertEqual(
            self._extract_mobile_handoff_url(expired_cb),
            "loggerythm://auth/google/callback?error=invalid_state",
        )

        # Expired exchange code returns 400.
        started3 = self.client.post("/api/auth/google/mobile/start", json={"invite": None}).json()
        q3 = parse_qs(urlparse(started3["auth_url"]).query)
        tok3 = self.sign_id_token(sub="sub-mobile", email="mobile@example.com", nonce=q3["nonce"][0])
        get_p, post_p = self.mock_jwks_and_token()
        with get_p, post_p:
            cb3 = self.client.get(
                "/api/auth/google/callback",
                params={"code": tok3, "state": q3["state"][0]},
                follow_redirects=False,
            )
        exp_code = parse_qs(urlparse(self._extract_mobile_handoff_url(cb3)).query)["code"][0]
        with self.db_session() as db:
            row = db.scalar(
                select(OAuthExchangeCode).where(
                    OAuthExchangeCode.code_hash == google_oauth.hash_secret(exp_code)
                )
            )
            row.expires_at = auth_router._utcnow_naive() - timedelta(seconds=1)
            db.commit()
        exp_exchange = self.client.post(
            "/api/auth/google/mobile/exchange",
            json={"code": exp_code, "handoff_secret": started3["handoff_secret"]},
        )
        self.assertEqual(exp_exchange.status_code, 400)

        # Helpers fail loudly on invalid arguments.
        with self.assertRaises(ValueError):
            google_oauth.build_mobile_callback_url()
        with self.assertRaises(ValueError):
            google_oauth.build_mobile_callback_url(code="abc", error="err")
        with self.assertRaises(ValueError):
            google_oauth.build_mobile_callback_url(code="   ")
        with self.assertRaises(ValueError):
            google_oauth.render_mobile_callback_html("https://evil.example/cb?code=1")

    def test_legacy_sqlite_migration_adds_google_sub_and_partial_unique_index(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = f"{tmpdir}/legacy.db"
            conn = sqlite3.connect(db_path)
            conn.executescript(
                """
                CREATE TABLE users (
                    id INTEGER PRIMARY KEY,
                    email VARCHAR(320) NOT NULL UNIQUE,
                    password_hash VARCHAR(255) NOT NULL,
                    display_name VARCHAR(120),
                    created_at DATETIME
                );
                INSERT INTO users (id, email, password_hash, display_name)
                VALUES (1, 'a@example.com', 'h1', 'A'), (2, 'b@example.com', 'h2', 'B');
                """
            )
            conn.close()

            legacy_engine = create_engine(f"sqlite+pysqlite:///{db_path}", future=True)
            try:
                _run_column_migrations(legacy_engine)
                with Session(legacy_engine) as session:
                    users = list(session.scalars(select(User).order_by(User.id)))
                    self.assertEqual([u.google_sub for u in users], [None, None])
                    users[0].google_sub = "shared-sub"
                    session.commit()
                    users[1].google_sub = "shared-sub"
                    with self.assertRaises(IntegrityError):
                        session.commit()
                    session.rollback()
            finally:
                legacy_engine.dispose()


if __name__ == "__main__":
    unittest.main()
