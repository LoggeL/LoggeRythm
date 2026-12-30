"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { userMessage } from "@/lib/userMessage";
import { authStrings } from "@/components/authStrings";
import { useStrings } from "@/hooks/useStrings";
import AuthCard from "@/components/AuthCard";
import { SubmitButton, TextField, emailError } from "@/components/AuthFields";

export default function ForgotPasswordPage() {
  const s = useStrings(authStrings);
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const inFlight = useRef(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    const invalid = emailError(email);
    setFieldError(invalid);
    setError(null);
    if (invalid) return;
    inFlight.current = true;
    setLoading(true);
    try {
      await api.forgotPassword(email);
      setSentTo(email.trim());
    } catch (err) {
      setError(userMessage(err));
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }

  return (
    <AuthCard
      title={s.forgot.title}
      subtitle={s.forgot.subtitle}
      footer={
        <>
          <span>{s.forgot.remembered}</span>
          <Link href="/login" className="action-secondary min-h-11">
            {s.signIn}
          </Link>
        </>
      }
    >
      {sentTo ? (
        <p role="status" className="text-sm leading-relaxed">
          {s.forgot.sentBefore}
          <strong className="[overflow-wrap:anywhere]">{sentTo}</strong>
          {s.forgot.sentAfter}
        </p>
      ) : (
        <form onSubmit={submit} noValidate aria-busy={loading} className="flex flex-col gap-5">
          <TextField
            label={s.email}
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
            disabled={loading}
            required
            value={email}
            error={fieldError}
            onChange={(e) => {
              setEmail(e.target.value);
              setFieldError(null);
            }}
          />
          {error && (
            <p role="alert" className="error-panel">
              {s.forgot.failed(error)}
            </p>
          )}
          <SubmitButton loading={loading} loadingLabel={s.forgot.busy}>
            {s.forgot.submit}
          </SubmitButton>
        </form>
      )}
    </AuthCard>
  );
}
