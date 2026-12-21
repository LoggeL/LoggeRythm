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

const PASSWORD_MIN = 8;
type FieldErrors = { displayName: string | null; email: string | null; password: string | null };
const NO_ERRORS: FieldErrors = { displayName: null, email: null, password: null };
type Method = "password" | "passkey";
const METHODS: { value: Method; label: string }[] = [
  { value: "password", label: "Passwort" },
  { value: "passkey", label: "Passkey" },
];

function RegisterForm() {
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
      displayName: displayName.trim() ? null : "Bitte gib einen Anzeigenamen ein.",
      email: emailError(email),
      password:
        method === "passkey" || password.length >= PASSWORD_MIN
          ? null
          : `Das Passwort braucht mindestens ${PASSWORD_MIN} Zeichen.`,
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

  return (
    <AuthCard
      title="Konto erstellen"
      subtitle={invite ? undefined : "Nach der Registrierung gibt ein Admin dein Konto frei."}
      footer={
        <>
          <span>Bereits ein Konto?</span>
          <Link href={buildAuthHref("/login", nextPath)} className="action-secondary min-h-11">
            Anmelden
          </Link>
        </>
      }
    >
      {invite && (
        <p className="mb-7 flex items-start gap-2.5 border-l-2 border-success pl-3.5 text-sm leading-relaxed">
          <CheckCircleIcon aria-hidden className="mt-0.5 shrink-0 text-success" />
          Du wurdest eingeladen – dein Konto ist sofort freigeschaltet.
        </p>
      )}
      <form onSubmit={submit} noValidate aria-busy={loading} className="flex flex-col gap-5">
        <TextField
          label="Anzeigename"
          type="text"
          name="display_name"
          autoComplete="nickname"
          maxLength={120}
          autoFocus
          disabled={loading}
          required
          value={displayName}
          error={fieldErrors.displayName}
          hint="So sehen dich andere, z. B. in Partys."
          onChange={(e) => {
            setDisplayName(e.target.value);
            clearError("displayName");
          }}
        />
        <TextField
          label="E-Mail"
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
            <legend className="label-mono mb-2">Anmeldung</legend>
            <div className="grid grid-cols-2 gap-1 rounded-full bg-white/[0.06] p-1">
              {METHODS.map((option) => (
                <label
                  key={option.value}
                  className={`flex min-h-10 cursor-pointer items-center justify-center gap-2 rounded-full text-sm font-semibold transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent-soft ${
                    method === option.value ? "bg-foreground text-background" : "text-muted hover:text-foreground"
                  }`}
                >
                  <input
                    type="radio"
                    name="method"
                    value={option.value}
                    checked={method === option.value}
                    disabled={loading}
                    onChange={() => {
                      setMethod(option.value);
                      clearError("password");
                      setError(null);
                    }}
                    className="sr-only"
                  />
                  {option.value === "passkey" && <PasskeyIcon width={16} height={16} aria-hidden />}
                  {option.label}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {method === "password" ? (
          <PasswordField
            label="Passwort"
            name="password"
            autoComplete="new-password"
            enterKeyHint="go"
            disabled={loading}
            required
            minLength={PASSWORD_MIN}
            maxLength={128}
            value={password}
            error={fieldErrors.password}
            hint={`Mindestens ${PASSWORD_MIN} Zeichen.`}
            onChange={(e) => {
              setPassword(e.target.value);
              clearError("password");
            }}
          />
        ) : (
          <p className="text-[13px] leading-relaxed text-muted">
            Ohne Passwort: Dein Gerät oder Passwortmanager speichert einen Passkey. Du meldest dich dann mit
            Fingerabdruck, Gesicht oder Geräte-PIN an.
          </p>
        )}
        {(error ?? oauthError) && (
          <p role="alert" className="error-panel">
            Registrierung fehlgeschlagen: {error ?? oauthError}
          </p>
        )}
        <SubmitButton loading={loading} loadingLabel={method === "passkey" ? "Passkey wird erstellt…" : "Konto wird erstellt…"}>
          {method === "passkey" ? "Mit Passkey registrieren" : "Registrieren"}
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
