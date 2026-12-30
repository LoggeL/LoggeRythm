"use client";

import { use, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import AuthCard from "@/components/AuthCard";
import { PasswordField, SubmitButton } from "@/components/AuthFields";
import { shouldRemoveQueryForUserChange } from "@/lib/queryPersistence";
import { userMessage } from "@/lib/userMessage";
import { authStrings } from "@/components/authStrings";
import { useStrings } from "@/hooks/useStrings";

const PASSWORD_MIN = 8;
type FieldErrors = { password: string | null; confirm: string | null };
const NO_ERRORS: FieldErrors = { password: null, confirm: null };

export default function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  const s = useStrings(authStrings);
  const { token } = use(searchParams);
  const resetToken = typeof token === "string" ? token.trim() : "";

  if (!resetToken) {
    return (
      <AuthCard
        eyebrow={s.reset.eyebrow}
        title={s.reset.incompleteTitle}
        footer={
          <Link href="/forgot-password" className="action-secondary min-h-11">
            {s.reset.newLink}
          </Link>
        }
      >
        <p role="alert" className="error-panel">
          {s.reset.incompleteBody}
        </p>
      </AuthCard>
    );
  }
  return <ResetPasswordForm token={resetToken} />;
}

function ResetPasswordForm({ token }: { token: string }) {
  const s = useStrings(authStrings);
  const router = useRouter();
  const qc = useQueryClient();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>(NO_ERRORS);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const inFlight = useRef(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    const invalid: FieldErrors = {
      password: password.length < PASSWORD_MIN ? s.passwordTooShort(PASSWORD_MIN) : null,
      confirm: confirm !== password ? s.reset.mismatch : null,
    };
    setFieldErrors(invalid);
    setError(null);
    if (invalid.password || invalid.confirm) return;
    inFlight.current = true;
    setLoading(true);
    try {
      const user = await api.resetPassword(token, password);
      qc.removeQueries({ predicate: (query) => shouldRemoveQueryForUserChange(query.queryKey, String(user.id)) });
      qc.setQueryData(["me"], user);
      router.push("/");
    } catch (err) {
      setError(userMessage(err));
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }

  return (
    <AuthCard
      title={s.reset.title}
      subtitle={s.reset.subtitle}
      footer={
        <Link href="/forgot-password" className="action-secondary min-h-11">
          {s.reset.newLink}
        </Link>
      }
    >
      <form onSubmit={submit} noValidate aria-busy={loading} className="flex flex-col gap-5">
        <PasswordField
          label={s.reset.newPassword}
          name="new-password"
          autoComplete="new-password"
          autoFocus
          minLength={PASSWORD_MIN}
          maxLength={128}
          disabled={loading}
          required
          value={password}
          error={fieldErrors.password}
          hint={s.passwordHint(PASSWORD_MIN)}
          onChange={(e) => {
            setPassword(e.target.value);
            setFieldErrors((current) => ({ ...current, password: null }));
          }}
        />
        <PasswordField
          label={s.reset.repeat}
          name="confirm-password"
          autoComplete="new-password"
          enterKeyHint="go"
          maxLength={128}
          disabled={loading}
          required
          value={confirm}
          error={fieldErrors.confirm}
          onChange={(e) => {
            setConfirm(e.target.value);
            setFieldErrors((current) => ({ ...current, confirm: null }));
          }}
        />
        {error && (
          <p role="alert" className="error-panel">
            {s.reset.failed(error)}
          </p>
        )}
        <SubmitButton loading={loading} loadingLabel={s.reset.busy}>
          {s.reset.submit}
        </SubmitButton>
      </form>
    </AuthCard>
  );
}
