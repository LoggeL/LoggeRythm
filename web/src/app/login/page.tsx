"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { startAuthentication } from "@simplewebauthn/browser";
import AuthCard from "@/components/AuthCard";
import AuthDivider from "@/components/AuthDivider";
import { PasswordField, SubmitButton, TextField, emailError } from "@/components/AuthFields";
import GoogleAuthButton from "@/components/GoogleAuthButton";
import { PasskeyIcon, SpinnerIcon } from "@/components/icons";
import { useAuthProviders } from "@/hooks/useAuth";
import { buildAuthHref, sanitizeNextPath } from "@/lib/authRedirect";
import { googleOAuthErrorMessage } from "@/lib/googleAuth";
import { usePasskeySupport } from "@/hooks/usePasskeySupport";
import {
  browserSupportsWebAuthnAutofill,
  cancelPasskeyCeremony,
  isPasskeyAborted,
  passkeyErrorMessage,
  signInWithPasskey,
} from "@/lib/passkeys";
import { shouldRemoveQueryForUserChange } from "@/lib/queryPersistence";
import { userMessage } from "@/lib/userMessage";
import { authStrings } from "@/components/authStrings";
import { useStrings } from "@/hooks/useStrings";
import type { User } from "@/types";

type FieldErrors = { email: string | null; password: string | null };
const NO_ERRORS: FieldErrors = { email: null, password: null };

function LoginForm() {
  const s = useStrings(authStrings);
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = sanitizeNextPath(searchParams.get("next"));
  const oauthError = googleOAuthErrorMessage(searchParams.get("oauth_error"));
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>(NO_ERRORS);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  // Bumped after a button sign-in fails so the autofill suggestion is offered again.
  const [autofillRound, setAutofillRound] = useState(0);
  const inFlight = useRef(false);
  const providers = useAuthProviders();
  const passkeySupported = usePasskeySupport();
  const passkeysOffered = providers.data?.passkey === true && passkeySupported;

  const finishSignIn = useCallback(
    (user: User) => {
      qc.removeQueries({ predicate: (query) => shouldRemoveQueryForUserChange(query.queryKey, String(user.id)) });
      qc.setQueryData(["me"], user);
      router.push(nextPath ?? "/");
    },
    [qc, router, nextPath],
  );

  // Conditional UI: offer saved passkeys in the email field's autofill. The
  // request stays open while the page is visible; it is renewed shortly before
  // the server-side challenge expires and cancelled on unmount.
  useEffect(() => {
    if (!passkeysOffered) return;
    let stopped = false;
    let renewing = false;
    let renewTimer: ReturnType<typeof setTimeout> | undefined;
    async function arm() {
      if (!(await browserSupportsWebAuthnAutofill())) return;
      while (!stopped) {
        renewing = false;
        // Only the autofill path that reached verification owns the busy
        // state; a pending suggestion aborted by the passkey button must not
        // reset the button's spinner and in-flight guard.
        let verifying = false;
        try {
          const ceremony = await api.passkeyLoginOptions();
          if (stopped) return;
          renewTimer = setTimeout(() => {
            renewing = true;
            cancelPasskeyCeremony();
          }, Math.max(ceremony.expires_in_sec - 30, 30) * 1000);
          const credential = await startAutofill(ceremony.options);
          clearTimeout(renewTimer);
          if (stopped) return;
          verifying = true;
          setPasskeyLoading(true);
          inFlight.current = true;
          setError(null);
          const user = await api.passkeyLoginVerify(ceremony.challenge_id, credential);
          finishSignIn(user);
          return;
        } catch (err) {
          clearTimeout(renewTimer);
          if (verifying) {
            inFlight.current = false;
            setPasskeyLoading(false);
          }
          if (isPasskeyAborted(err)) {
            if (renewing && !stopped) continue;
            return; // unmounted, or the passkey button took over
          }
          if (!stopped) setError(passkeyErrorMessage(err));
          return;
        }
      }
    }
    void arm();
    return () => {
      stopped = true;
      clearTimeout(renewTimer);
      cancelPasskeyCeremony();
    };
  }, [passkeysOffered, autofillRound, finishSignIn]);

  async function signInWithPasskeyButton() {
    if (inFlight.current) return;
    inFlight.current = true;
    setPasskeyLoading(true);
    setError(null);
    try {
      finishSignIn(await signInWithPasskey());
    } catch (err) {
      setError(passkeyErrorMessage(err));
      setAutofillRound((round) => round + 1);
    } finally {
      inFlight.current = false;
      setPasskeyLoading(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    const invalid: FieldErrors = { email: emailError(email), password: password ? null : s.passwordMissing };
    setFieldErrors(invalid);
    setError(null);
    if (invalid.email || invalid.password) return;
    inFlight.current = true;
    setLoading(true);
    try {
      finishSignIn(await api.login(email, password));
    } catch (err) {
      setError(userMessage(err));
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }

  const shownError = error ?? oauthError;
  return (
    <AuthCard
      title={s.login.title}
      footer={
        <>
          <span>{s.login.noAccount}</span>
          <Link href={buildAuthHref("/register", nextPath)} className="action-secondary min-h-11">
            {s.signUp}
          </Link>
        </>
      }
    >
      <form onSubmit={submit} noValidate aria-busy={loading} className="flex flex-col gap-5">
        <TextField
          label={s.email}
          type="email"
          name="email"
          // "webauthn" lets the browser offer saved passkeys in this field's autofill.
          autoComplete={passkeysOffered ? "username webauthn" : "email"}
          inputMode="email"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoFocus
          disabled={loading || passkeyLoading}
          required
          value={email}
          error={fieldErrors.email}
          onChange={(e) => {
            setEmail(e.target.value);
            setFieldErrors((current) => ({ ...current, email: null }));
          }}
        />
        <PasswordField
          label={s.password}
          hint={
            <Link href="/forgot-password" className="inline-flex min-h-11 items-center underline underline-offset-2">
              {s.login.forgot}
            </Link>
          }
          name="password"
          autoComplete="current-password"
          enterKeyHint="go"
          disabled={loading || passkeyLoading}
          required
          value={password}
          error={fieldErrors.password}
          onChange={(e) => {
            setPassword(e.target.value);
            setFieldErrors((current) => ({ ...current, password: null }));
          }}
        />
        {shownError && (
          <p role="alert" className="error-panel">
            {s.login.failed(shownError)}
          </p>
        )}
        <SubmitButton loading={loading} loadingLabel={s.login.busy}>
          {s.signIn}
        </SubmitButton>
      </form>
      <GoogleAuthButton mode="login" origin="/login" nextPath={nextPath} disabled={loading || passkeyLoading} />
      {passkeysOffered && (
        <>
          {!providers.data?.google && <AuthDivider />}
          <button
            type="button"
            onClick={() => void signInWithPasskeyButton()}
            disabled={loading || passkeyLoading}
            aria-busy={passkeyLoading}
            className={`action-secondary min-h-12 w-full text-[15px] disabled:opacity-60 ${providers.data?.google ? "mt-3" : ""}`}
          >
            {passkeyLoading ? (
              <SpinnerIcon width={18} height={18} aria-hidden className="animate-spin motion-reduce:animate-none" />
            ) : (
              <PasskeyIcon width={18} height={18} aria-hidden />
            )}
            {passkeyLoading ? s.login.passkeyBusy : s.login.passkey}
          </button>
        </>
      )}

    </AuthCard>
  );
}

function startAutofill(optionsJSON: Parameters<typeof startAuthentication>[0]["optionsJSON"]) {
  return startAuthentication({ optionsJSON, useBrowserAutofill: true });
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
