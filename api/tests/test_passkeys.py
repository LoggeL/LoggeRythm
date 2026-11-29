"""Passkey (WebAuthn) sign-in, passwordless sign-up and management.

A small software authenticator below produces real P-256 attestations and
assertions, so py_webauthn verifies genuine signatures, origins and RP IDs.
"""
import base64
import hashlib
import json
import os
import sqlite3
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import cbor2
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI
from fastapi.testclient import TestClient
from jose import jwt as jose_jwt
from sqlalchemy import create_engine, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import config as cfg
from app import auth as app_auth
from app.auth import hash_password
from app.db.models import InviteCode, Passkey, PasskeyChallenge, PasswordResetToken, User
from app.db.session import Base, get_db
from app.main import _run_column_migrations
from app.routers import auth as auth_router
from app.routers import passkeys as passkeys_router
from app.routers import profile as profile_router
from app.services import connect_hub, mail, passkeys

WEB_ORIGIN = "https://music.example.com"
RP_ID = "music.example.com"


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def b64url_decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


class SoftAuthenticator:
    """Discoverable-credential authenticator holding one ES256 passkey per instance."""

    def __init__(self) -> None:
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.credential_id = os.urandom(32)
        self.user_handle: str | None = None
        self.sign_count = 0

    def _cose_public_key(self) -> bytes:
        numbers = self.key.public_key().public_numbers()
        return cbor2.dumps(
            {
                1: 2,  # kty: EC2
                3: -7,  # alg: ES256
                -1: 1,  # crv: P-256
                -2: numbers.x.to_bytes(32, "big"),
                -3: numbers.y.to_bytes(32, "big"),
            }
        )

    def create(self, options: dict, *, origin: str = WEB_ORIGIN, rp_id: str | None = None) -> dict:
        rp = rp_id or options["rp"]["id"]
        self.user_handle = options["user"]["id"]
        client_data = json.dumps(
            {
                "type": "webauthn.create",
                "challenge": options["challenge"],
                "origin": origin,
                "crossOrigin": False,
            }
        ).encode()
        flags = 0x01 | 0x04 | 0x08 | 0x10 | 0x40  # UP, UV, BE, BS, AT
        auth_data = (
            hashlib.sha256(rp.encode()).digest()
            + bytes([flags])
            + self.sign_count.to_bytes(4, "big")
            + bytes(16)  # aaguid
            + len(self.credential_id).to_bytes(2, "big")
            + self.credential_id
            + self._cose_public_key()
        )
        attestation = cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": auth_data})
        cid = b64url(self.credential_id)
        return {
            "id": cid,
            "rawId": cid,
            "type": "public-key",
            "response": {
                "clientDataJSON": b64url(client_data),
                "attestationObject": b64url(attestation),
                "transports": ["internal", "hybrid", "not-a-transport"],
            },
            "clientExtensionResults": {},
            "authenticatorAttachment": "platform",
        }

    def get(
        self,
        options: dict,
        *,
        origin: str = WEB_ORIGIN,
        rp_id: str | None = None,
        user_handle: str | None = "default",
    ) -> dict:
        rp = rp_id or options["rpId"]
        self.sign_count += 1
        client_data = json.dumps(
            {
                "type": "webauthn.get",
                "challenge": options["challenge"],
                "origin": origin,
                "crossOrigin": False,
            }
        ).encode()
        auth_data = (
            hashlib.sha256(rp.encode()).digest()
            + bytes([0x01 | 0x04 | 0x08 | 0x10])
            + self.sign_count.to_bytes(4, "big")
        )
        signature = self.key.sign(
            auth_data + hashlib.sha256(client_data).digest(), ec.ECDSA(hashes.SHA256())
        )
        cid = b64url(self.credential_id)
        handle = self.user_handle if user_handle == "default" else user_handle
        return {
            "id": cid,
            "rawId": cid,
            "type": "public-key",
            "response": {
                "clientDataJSON": b64url(client_data),
                "authenticatorData": b64url(auth_data),
                "signature": b64url(signature),
                "userHandle": handle,
            },
            "clientExtensionResults": {},
            "authenticatorAttachment": "platform",
        }


class PasskeyTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine(
            "sqlite+pysqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
            future=True,
        )
        Base.metadata.create_all(self.engine)
        self.SessionFactory = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)

        test_app = FastAPI()
        test_app.include_router(auth_router.router)
        test_app.include_router(passkeys_router.router)
        test_app.include_router(passkeys_router.well_known_router)
        test_app.include_router(profile_router.router)

        def override_get_db():
            db = self.SessionFactory()
            try:
                yield db
            finally:
                db.close()

        test_app.dependency_overrides[get_db] = override_get_db
        self.client = TestClient(test_app, base_url=WEB_ORIGIN)
        self.enterContext(patch.object(cfg, "PUBLIC_APP_URL", WEB_ORIGIN))
        self.enterContext(patch.object(cfg, "COOKIE_SECURE", False))
        self.enterContext(patch.object(mail, "configured", return_value=False))

    def tearDown(self) -> None:
        self.engine.dispose()

    def db(self) -> Session:
        return self.SessionFactory()

    # --- helpers ---------------------------------------------------------
    def signup(self, authenticator: SoftAuthenticator, email: str, **extra) -> dict:
        start = self.client.post(
            "/api/auth/passkeys/signup/options", json={"email": email, **extra}
        )
        self.assertEqual(start.status_code, 200, start.text)
        body = start.json()
        finish = self.client.post(
            "/api/auth/passkeys/signup/verify",
            json={
                "challenge_id": body["challenge_id"],
                "credential": authenticator.create(body["options"]),
                "name": "Laptop",
            },
        )
        self.assertEqual(finish.status_code, 200, finish.text)
        return finish.json()

    def login(self, authenticator: SoftAuthenticator, **get_kwargs):
        start = self.client.post("/api/auth/passkeys/login/options")
        self.assertEqual(start.status_code, 200, start.text)
        body = start.json()
        return self.client.post(
            "/api/auth/passkeys/login/verify",
            json={
                "challenge_id": body["challenge_id"],
                "credential": authenticator.get(body["options"], **get_kwargs),
            },
        )

    def add_password_user(self, email: str = "pw@example.com") -> None:
        with self.db() as db:
            db.add(
                User(
                    email=email,
                    password_hash=hash_password("correct horse"),
                    is_admin=False,
                    is_approved=True,
                )
            )
            db.commit()

    def password_login(self, email: str = "pw@example.com") -> None:
        res = self.client.post(
            "/api/auth/login", json={"email": email, "password": "correct horse"}
        )
        self.assertEqual(res.status_code, 200, res.text)

    # --- configuration ---------------------------------------------------
    def test_providers_report_passkeys_from_public_app_url(self) -> None:
        self.assertTrue(self.client.get("/api/auth/providers").json()["passkey"])
        for url, expected in (
            ("", False),
            ("http://music.example.com", False),
            ("http://127.0.0.1:3000", False),
            ("http://localhost:3000", True),
        ):
            with patch.object(cfg, "PUBLIC_APP_URL", url):
                self.assertEqual(
                    self.client.get("/api/auth/providers").json()["passkey"], expected, url
                )
        with patch.object(cfg, "PUBLIC_APP_URL", ""):
            res = self.client.post("/api/auth/passkeys/login/options")
            self.assertEqual(res.status_code, 503)
            self.assertIn("nicht eingerichtet", res.json()["detail"])

    def test_options_shape_requires_discoverable_user_verified_passkeys(self) -> None:
        body = self.client.post(
            "/api/auth/passkeys/signup/options",
            json={"email": "New@Example.com", "display_name": "Neu"},
        ).json()
        options = body["options"]
        self.assertEqual(options["rp"], {"id": RP_ID, "name": "LoggeRythm"})
        self.assertEqual(options["user"]["name"], "new@example.com")
        self.assertEqual(options["user"]["displayName"], "Neu")
        self.assertEqual(len(b64url_decode(options["user"]["id"])), 32)
        self.assertEqual(options["authenticatorSelection"]["residentKey"], "required")
        self.assertEqual(options["authenticatorSelection"]["userVerification"], "required")
        self.assertEqual(options["attestation"], "none")
        self.assertEqual(body["expires_in_sec"], 600)

        login = self.client.post("/api/auth/passkeys/login/options").json()["options"]
        self.assertEqual(login["rpId"], RP_ID)
        self.assertEqual(login.get("allowCredentials", []), [])
        self.assertEqual(login["userVerification"], "required")

    def test_assetlinks_lets_the_android_app_use_passkeys(self) -> None:
        res = self.client.get("/.well-known/assetlinks.json")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(
            res.json(),
            [
                {
                    "relation": ["delegate_permission/common.get_login_creds"],
                    "target": {
                        "namespace": "android_app",
                        "package_name": "top.logge.loggerythm",
                        "sha256_cert_fingerprints": list(cfg.ANDROID_APP_CERT_SHA256),
                    },
                }
            ],
        )
        with patch.object(cfg, "PUBLIC_APP_URL", ""):
            self.assertEqual(self.client.get("/.well-known/assetlinks.json").status_code, 404)

    def test_android_origin_is_the_base64url_certificate_hash(self) -> None:
        fp = cfg.ANDROID_APP_CERT_SHA256[0]
        expected = b64url(bytes.fromhex(fp.replace(":", "")))
        self.assertEqual(passkeys.android_origin(fp), f"android:apk-key-hash:{expected}")
        with self.assertRaises(RuntimeError):
            passkeys.android_origin("AB:CD")

    # --- passwordless sign-up and sign-in --------------------------------
    def test_first_passwordless_signup_is_admin_and_can_sign_in_again(self) -> None:
        authenticator = SoftAuthenticator()
        user = self.signup(authenticator, "first@example.com", display_name="Erste")
        self.assertTrue(user["is_admin"])
        self.assertTrue(user["is_approved"])
        self.assertFalse(user["has_password"])
        self.assertEqual(self.client.get("/api/auth/me").json()["email"], "first@example.com")

        listed = self.client.get("/api/auth/passkeys").json()
        self.assertEqual(len(listed), 1)
        self.assertEqual(listed[0]["name"], "Laptop")
        self.assertTrue(listed[0]["backed_up"])
        self.assertIsNone(listed[0]["last_used_at"])

        self.client.post("/api/auth/logout")
        self.client.cookies.clear()
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)

        res = self.login(authenticator)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["email"], "first@example.com")
        self.assertIn("sf_session", res.cookies)
        self.assertEqual(self.client.get("/api/auth/me").status_code, 200)
        with self.db() as db:
            row = db.scalar(select(Passkey))
            self.assertEqual(row.sign_count, 1)
            self.assertIsNotNone(row.last_used_at)
            self.assertEqual(json.loads(row.transports_json), ["internal", "hybrid"])
            # A passwordless account cannot be entered with any password.
            self.assertEqual(db.scalar(select(User)).password_hash, "")
        self.assertEqual(
            self.client.post(
                "/api/auth/login", json={"email": "first@example.com", "password": "x"}
            ).status_code,
            401,
        )

    def test_second_signup_waits_for_approval_unless_invited(self) -> None:
        self.signup(SoftAuthenticator(), "admin@example.com")
        self.client.cookies.clear()
        pending = self.signup(SoftAuthenticator(), "pending@example.com")
        self.assertFalse(pending["is_approved"])
        self.client.cookies.clear()

        with self.db() as db:
            admin = db.scalar(select(User).where(User.email == "admin@example.com"))
            db.add(InviteCode(code="WELCOME1", created_by=admin.id))
            db.commit()
        invited = self.signup(SoftAuthenticator(), "invited@example.com", invite="WELCOME1")
        self.assertTrue(invited["is_approved"])
        with self.db() as db:
            code = db.get(InviteCode, "WELCOME1")
            self.assertIsNotNone(code.used_by)

    def test_signup_rejects_taken_email_and_bad_invite_before_the_prompt(self) -> None:
        self.signup(SoftAuthenticator(), "admin@example.com")
        self.client.cookies.clear()
        taken = self.client.post(
            "/api/auth/passkeys/signup/options", json={"email": "ADMIN@example.com"}
        )
        self.assertEqual(taken.status_code, 409)
        bad = self.client.post(
            "/api/auth/passkeys/signup/options",
            json={"email": "x@example.com", "invite": "NOPE"},
        )
        self.assertEqual(bad.status_code, 400)
        with self.db() as db:
            self.assertEqual(len(db.scalars(select(User)).all()), 1)

    def test_signup_verify_rechecks_email_taken_meanwhile(self) -> None:
        start = self.client.post(
            "/api/auth/passkeys/signup/options", json={"email": "race@example.com"}
        ).json()
        self.add_password_user("race@example.com")
        res = self.client.post(
            "/api/auth/passkeys/signup/verify",
            json={
                "challenge_id": start["challenge_id"],
                "credential": SoftAuthenticator().create(start["options"]),
                "name": "Phone",
            },
        )
        self.assertEqual(res.status_code, 409)
        with self.db() as db:
            self.assertIsNone(db.scalar(select(Passkey)))

    def test_android_app_origin_signs_in(self) -> None:
        authenticator = SoftAuthenticator()
        start = self.client.post(
            "/api/auth/passkeys/signup/options", json={"email": "droid@example.com"}
        ).json()
        android = passkeys.android_origin(cfg.ANDROID_APP_CERT_SHA256[0])
        created = self.client.post(
            "/api/auth/passkeys/signup/verify",
            json={
                "challenge_id": start["challenge_id"],
                "credential": authenticator.create(start["options"], origin=android),
                "name": "Pixel",
            },
        )
        self.assertEqual(created.status_code, 200, created.text)
        self.client.cookies.clear()
        self.assertEqual(self.login(authenticator, origin=android).status_code, 200)

    def test_sign_in_rejects_foreign_origin_rp_unknown_key_and_handle_mismatch(self) -> None:
        authenticator = SoftAuthenticator()
        self.signup(authenticator, "me@example.com")
        self.client.cookies.clear()

        phish = self.login(authenticator, origin="https://music.example.com.evil.test")
        self.assertEqual(phish.status_code, 401)
        self.assertIn("geprüft", phish.json()["detail"])
        self.assertEqual(self.login(authenticator, rp_id="evil.test").status_code, 401)
        # Unknown keys are 404 so clients can tell them apart from failed checks.
        unknown = self.login(SoftAuthenticator())
        self.assertEqual(unknown.status_code, 404)
        self.assertIn("kein Konto", unknown.json()["detail"])
        self.assertEqual(
            self.login(authenticator, user_handle=b64url(os.urandom(32))).status_code, 404
        )
        self.assertNotIn("sf_session", self.client.cookies)
        # A response without userHandle is still matched by credential ID.
        self.assertEqual(self.login(authenticator, user_handle=None).status_code, 200)

    def test_ceremonies_are_single_use_purpose_bound_and_expire(self) -> None:
        authenticator = SoftAuthenticator()
        self.signup(authenticator, "me@example.com")
        self.client.cookies.clear()

        start = self.client.post("/api/auth/passkeys/login/options").json()
        payload = {
            "challenge_id": start["challenge_id"],
            "credential": authenticator.get(start["options"]),
        }
        self.assertEqual(
            self.client.post("/api/auth/passkeys/login/verify", json=payload).status_code, 200
        )
        replay = self.client.post("/api/auth/passkeys/login/verify", json=payload)
        self.assertEqual(replay.status_code, 400)
        self.assertIn("abgelaufen", replay.json()["detail"])

        signup = self.client.post(
            "/api/auth/passkeys/signup/options", json={"email": "other@example.com"}
        ).json()
        wrong_purpose = self.client.post(
            "/api/auth/passkeys/login/verify",
            json={"challenge_id": signup["challenge_id"], "credential": payload["credential"]},
        )
        self.assertEqual(wrong_purpose.status_code, 400)

        start = self.client.post("/api/auth/passkeys/login/options").json()
        with self.db() as db:
            db.execute(
                update(PasskeyChallenge).values(
                    expires_at=datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(seconds=1)
                )
            )
            db.commit()
        expired = self.client.post(
            "/api/auth/passkeys/login/verify",
            json={
                "challenge_id": start["challenge_id"],
                "credential": authenticator.get(start["options"]),
            },
        )
        self.assertEqual(expired.status_code, 400)

    def test_failed_verification_still_burns_the_ceremony(self) -> None:
        authenticator = SoftAuthenticator()
        self.signup(authenticator, "me@example.com")
        self.client.cookies.clear()
        start = self.client.post("/api/auth/passkeys/login/options").json()
        bad = authenticator.get(start["options"], origin="https://evil.test")
        self.assertEqual(
            self.client.post(
                "/api/auth/passkeys/login/verify",
                json={"challenge_id": start["challenge_id"], "credential": bad},
            ).status_code,
            401,
        )
        good = authenticator.get(start["options"])
        self.assertEqual(
            self.client.post(
                "/api/auth/passkeys/login/verify",
                json={"challenge_id": start["challenge_id"], "credential": good},
            ).status_code,
            400,
        )

    # --- management ------------------------------------------------------
    def test_password_user_adds_renames_and_removes_passkeys(self) -> None:
        self.add_password_user()
        self.assertEqual(self.client.post("/api/auth/passkeys/register/options").status_code, 401)
        self.password_login()

        first = SoftAuthenticator()
        start = self.client.post("/api/auth/passkeys/register/options").json()
        self.assertEqual(start["options"]["excludeCredentials"], [])
        added = self.client.post(
            "/api/auth/passkeys/register/verify",
            json={
                "challenge_id": start["challenge_id"],
                "credential": first.create(start["options"]),
                "name": "  MacBook  ",
            },
        )
        self.assertEqual(added.status_code, 200, added.text)
        self.assertEqual(added.json()["name"], "MacBook")

        # The same handle is reused and the existing passkey is excluded.
        again = self.client.post("/api/auth/passkeys/register/options").json()
        self.assertEqual(again["options"]["user"]["id"], start["options"]["user"]["id"])
        self.assertEqual(
            [c["id"] for c in again["options"]["excludeCredentials"]],
            [b64url(first.credential_id)],
        )
        duplicate = self.client.post(
            "/api/auth/passkeys/register/verify",
            json={
                "challenge_id": again["challenge_id"],
                "credential": first.create(again["options"]),
                "name": "MacBook again",
            },
        )
        self.assertEqual(duplicate.status_code, 409)

        passkey_id = added.json()["id"]
        renamed = self.client.patch(f"/api/auth/passkeys/{passkey_id}", json={"name": "Arbeit"})
        self.assertEqual(renamed.json()["name"], "Arbeit")
        self.assertEqual(
            self.client.patch(f"/api/auth/passkeys/{passkey_id}", json={"name": "   "}).status_code,
            422,
        )

        self.client.cookies.clear()
        self.assertEqual(self.login(first).json()["email"], "pw@example.com")

        # With a password left, the only passkey may go.
        self.assertEqual(self.client.delete(f"/api/auth/passkeys/{passkey_id}").status_code, 204)
        self.assertEqual(self.client.get("/api/auth/passkeys").json(), [])

    def test_register_ceremony_is_bound_to_the_signed_in_user(self) -> None:
        self.add_password_user("a@example.com")
        self.add_password_user("b@example.com")
        self.password_login("a@example.com")
        start = self.client.post("/api/auth/passkeys/register/options").json()
        self.client.cookies.clear()
        self.password_login("b@example.com")
        res = self.client.post(
            "/api/auth/passkeys/register/verify",
            json={
                "challenge_id": start["challenge_id"],
                "credential": SoftAuthenticator().create(start["options"]),
                "name": "Stolen",
            },
        )
        self.assertEqual(res.status_code, 400)
        with self.db() as db:
            self.assertIsNone(db.scalar(select(Passkey)))

    def test_last_sign_in_method_cannot_be_removed(self) -> None:
        self.signup(SoftAuthenticator(), "solo@example.com")
        only = self.client.get("/api/auth/passkeys").json()[0]["id"]
        refused = self.client.delete(f"/api/auth/passkeys/{only}")
        self.assertEqual(refused.status_code, 409)
        self.assertIn("letzte Anmeldemethode", refused.json()["detail"])

        second = SoftAuthenticator()
        start = self.client.post("/api/auth/passkeys/register/options").json()
        self.client.post(
            "/api/auth/passkeys/register/verify",
            json={
                "challenge_id": start["challenge_id"],
                "credential": second.create(start["options"]),
                "name": "Backup",
            },
        )
        self.assertEqual(self.client.delete(f"/api/auth/passkeys/{only}").status_code, 204)

    def test_passkeys_of_other_users_are_invisible(self) -> None:
        self.signup(SoftAuthenticator(), "owner@example.com")
        theirs = self.client.get("/api/auth/passkeys").json()[0]["id"]
        self.client.cookies.clear()
        self.add_password_user()
        self.password_login()
        self.assertEqual(self.client.get("/api/auth/passkeys").json(), [])
        self.assertEqual(self.client.delete(f"/api/auth/passkeys/{theirs}").status_code, 404)
        self.assertEqual(
            self.client.patch(f"/api/auth/passkeys/{theirs}", json={"name": "x"}).status_code, 404
        )

    def test_password_reset_revokes_passkeys_that_predate_the_reset_link(self) -> None:
        squatter = SoftAuthenticator()
        self.signup(squatter, "victim@example.com")
        self.client.cookies.clear()
        requested_at = datetime.now(timezone.utc).replace(tzinfo=None)
        with self.db() as db:
            victim_id = db.scalar(select(User.id).where(User.email == "victim@example.com"))
        # The squatter's sign-up session, issued a minute before the reset
        # (iat has whole seconds, so it must be at least a second older).
        squatter_session = jose_jwt.encode(
            {
                "sub": str(victim_id),
                "iat": datetime.now(timezone.utc) - timedelta(minutes=1),
                "exp": datetime.now(timezone.utc) + timedelta(days=1),
            },
            app_auth.JWT_SECRET,
            algorithm=app_auth.JWT_ALGORITHM,
        )
        with self.db() as db:
            user_id = db.scalar(select(User.id).where(User.email == "victim@example.com"))
            db.add(
                PasswordResetToken(
                    user_id=user_id,
                    token_hash=auth_router._hash_reset_token("reset-token-for-the-squatted-account"),
                    created_at=requested_at,
                    expires_at=requested_at + timedelta(hours=1),
                )
            )
            # A passkey the owner adds after requesting the link is theirs.
            db.add(
                Passkey(
                    user_id=user_id,
                    credential_id="added-after-request",
                    public_key=b"k",
                    aaguid="00000000-0000-0000-0000-000000000000",
                    sign_count=0,
                    transports_json="[]",
                    backed_up=False,
                    device_type="single_device",
                    name="Neu",
                    created_at=requested_at + timedelta(seconds=1),
                )
            )
            db.commit()

        stale_ticket, _ = connect_hub.hub.issue_ticket(victim_id)
        with patch.object(
            connect_hub.hub, "evict_user", wraps=connect_hub.hub.evict_user
        ) as evict:
            reset = self.client.post(
                "/api/auth/password/reset",
                json={"token": "reset-token-for-the-squatted-account", "password": "a new strong password"},
            )
        evict.assert_called_once()
        self.assertEqual(evict.call_args.args, (victim_id,))
        # Connect tickets issued for the revoked sessions are gone.
        self.assertIsNone(connect_hub.hub.consume_ticket(stale_ticket))

        self.assertEqual(reset.status_code, 200, reset.text)
        self.assertTrue(reset.json()["has_password"])
        with self.db() as db:
            names = [row.name for row in db.scalars(select(Passkey))]
        self.assertEqual(names, ["Neu"])
        # The new session works; the squatter's earlier one is revoked, so it
        # can neither use the account nor add a fresh passkey.
        self.assertEqual(self.client.get("/api/auth/me").status_code, 200)
        self.client.cookies.clear()
        self.client.cookies.set("sf_session", squatter_session)
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)
        self.assertEqual(self.client.post("/api/auth/passkeys/register/options").status_code, 401)
        self.client.cookies.clear()
        self.assertEqual(self.login(squatter).status_code, 404)

    def test_account_deletion_removes_passkeys_and_ceremonies(self) -> None:
        self.signup(SoftAuthenticator(), "admin@example.com")
        self.client.cookies.clear()
        self.signup(SoftAuthenticator(), "leaver@example.com")
        with self.db() as db:
            db.execute(update(User).where(User.email == "leaver@example.com").values(is_approved=True))
            db.commit()
        self.client.post("/api/auth/passkeys/register/options")
        self.assertEqual(self.client.delete("/api/me").status_code, 204)
        with self.db() as db:
            leaver_ids = {
                row.user_id for row in db.scalars(select(Passkey))
            } | {row.user_id for row in db.scalars(select(PasskeyChallenge)) if row.user_id}
            self.assertEqual(len(db.scalars(select(Passkey)).all()), 1)
            self.assertEqual(len(leaver_ids), 1)

    def test_legacy_sqlite_migration_adds_unique_webauthn_user_handle(self) -> None:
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
                    self.assertEqual([u.webauthn_user_handle for u in users], [None, None])
                    users[0].webauthn_user_handle = "same"
                    session.commit()
                    users[1].webauthn_user_handle = "same"
                    with self.assertRaises(IntegrityError):
                        session.commit()
            finally:
                legacy_engine.dispose()


if __name__ == "__main__":
    unittest.main()
