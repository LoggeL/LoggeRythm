"use client";

import { Suspense, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import AuthCard from "@/components/AuthCard";
import { PasswordField, SubmitButton, TextField, emailError } from "@/components/AuthFields";
import GoogleAuthButton from "@/components/GoogleAuthButton";
import { CheckCircleIcon } from "@/components/feedbackIcons";
import { PasskeyIcon } from "@/components/icons";
import { useAuthProviders } from "@/hooks/useAuth";
import { usePasskeySupport } from "@/hooks/usePasskeySupport";
import { buildAuthHref, sanitizeNextPath } from "@/lib/authRedirect";
import { googleOAuthErrorMessage } from "@/lib/googleAuth";
import { passkeyErrorMessage, signUpWithPasskey } from "@/lib/passkeys";
import { shouldRemoveQueryForUserChange } from "@/lib/queryPersistence";
import { userMessage } from "@/lib/userMessage";
import { authStrings } from "@/components/authStrings";
import { useStrings } from "@/hooks/useStrings";

const PASSWORD_MIN = 8;
type FieldErrors = { displayName: string | null; email: string | null; password: string | null };
const NO_ERRORS: FieldErrors = { displayName: null, email: null, password: null };
type Method = "password" | "passkey";
const METHODS: Method[] = ["password", "passkey"];

function RegisterForm() {
  const s = useStrings(authStrings);
  const router = useRouter();
  const qc = useQueryClient();
  const searchParams = useSearchParams();
  const invite = searchParams.get("invite");
  const nextPath = sanitizeNextPath(searchParams.get("next"));
  const oauthError = googleOAuthErrorMessage(searchParams.get("oauth_error"));
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>(NO_ERRORS);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [chosenMethod, setMethod] = useState<Method>("password");
  const inFlight = useRef(false);
  const providers = useAuthProviders();
  const passkeySupported = usePasskeySupport();
  const passkeysOffered = providers.data?.passkey === true && passkeySupported;
  const method: Method = passkeysOffered ? chosenMethod : "password";
  const clearError = (field: keyof FieldErrors) => setFieldErrors((current) => ({ ...current, [field]: null }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    const invalid: FieldErrors = {
      displayName: displayName.trim() ? null : s.register.displayNameMissing,
      email: emailError(email),
      password:
        method === "passkey" || password.length >= PASSWORD_MIN
          ? null
          : s.passwordTooShort(PASSWORD_MIN),
    };
    setFieldErrors(invalid);
    setError(null);
    if (invalid.displayName || invalid.email || invalid.password) return;
    inFlight.current = true;
    setLoading(true);
    try {
      const user =
        method === "passkey"
          ? await signUpWithPasskey({ email, displayName, invite: invite ?? undefined })
          : await api.register(email, password, displayName, invite ?? undefined);
      qc.removeQueries({ predicate: (query) => shouldRemoveQueryForUserChange(query.queryKey, String(user.id)) });
      qc.setQueryData(["me"], user);
      router.push(nextPath ?? "/");
    } catch (err) {
      setError(method === "passkey" ? passkeyErrorMessage(err) : userMessage(err));
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }

  const shownError = error ?? oauthError;
  return (
    <AuthCard
      title={s.createAccount}
      subtitle={invite ? undefined : s.register.subtitle}
      footer={
        <>
          <span>{s.register.hasAccount}</span>
          <Link href={buildAuthHref("/login", nextPath)} className="action-secondary min-h-11">
            {s.signIn}
          </Link>
        </>
      }
    >
      {invite && (
        <p className="mb-7 flex items-start gap-2.5 border-l-2 border-success pl-3.5 text-sm leading-relaxed">
          <CheckCircleIcon aria-hidden className="mt-0.5 shrink-0 text-success" />
          {s.register.invited}
        </p>
      )}
      <form onSubmit={submit} noValidate aria-busy={loading} className="flex flex-col gap-5">
        <TextField
          label={s.register.displayName}
          type="text"
          name="display_name"
          autoComplete="nickname"
          maxLength={120}
          autoFocus
          disabled={loading}
          required
          value={displayName}
          error={fieldErrors.displayName}
          hint={s.register.displayNameHint}
          onChange={(e) => {
            setDisplayName(e.target.value);
            clearError("displayName");
          }}
        />
        <TextField
          label={s.email}
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          disabled={loading}
          required
          value={email}
          error={fieldErrors.email}
          onChange={(e) => {
            setEmail(e.target.value);
            clearError("email");
          }}
        />
        {passkeysOffered && (
          <fieldset className="flex flex-col gap-2">
            <legend className="label-mono mb-2">{s.register.method}</legend>
            <div className="grid grid-cols-2 gap-1 rounded-full bg-white/[0.06] p-1">
              {METHODS.map((option) => (
                <label
                  key={option}
                  className={`flex min-h-10 cursor-pointer items-center justify-center gap-2 rounded-full text-sm font-semibold transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent-soft ${
                    method === option ? "bg-foreground text-background" : "text-muted hover:text-foreground"
                  }`}
                >
                  <input
                    type="radio"
                    name="method"
                    value={option}
                    checked={method === option}
                    disabled={loading}
                    onChange={() => {
                      setMethod(option);
                      clearError("password");
                      setError(null);
                    }}
                    className="sr-only"
                  />
                  {option === "passkey" && <PasskeyIcon width={16} height={16} aria-hidden />}
                  {s.register.methods[option]}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {method === "password" ? (
          <PasswordField
            label={s.password}
            name="password"
            autoComplete="new-password"
            enterKeyHint="go"
            disabled={loading}
            required
            minLength={PASSWORD_MIN}
            maxLength={128}
            value={password}
            error={fieldErrors.password}
            hint={s.passwordHint(PASSWORD_MIN)}
            onChange={(e) => {
              setPassword(e.target.value);
              clearError("password");
            }}
          />
        ) : (
          <p className="text-[13px] leading-relaxed text-muted">
            {s.register.passkeyBody}
          </p>
        )}
        {shownError && (
          <p role="alert" className="error-panel">
            {s.register.failed(shownError)}
          </p>
        )}
        <SubmitButton loading={loading} loadingLabel={method === "passkey" ? s.register.passkeyBusy : s.register.busy}>
          {method === "passkey" ? s.register.passkeySubmit : s.signUp}
        </SubmitButton>
      </form>
      <GoogleAuthButton
        mode="register"
        origin="/register"
        nextPath={nextPath}
        invite={invite}
        disabled={loading}
      />
    </AuthCard>
  );
}

export default function RegisterPage() {
  return (
    <Suspense>
      <RegisterForm />
    </Suspense>
  );
}
