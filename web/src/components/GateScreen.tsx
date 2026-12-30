"use client";

import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMe, useLogout } from "@/hooks/useAuth";
import { AuthShell } from "@/components/AuthCard";
import { authStrings } from "@/components/authStrings";
import { useStrings } from "@/hooks/useStrings";
import GoogleAuthButton from "@/components/GoogleAuthButton";
import { ClockIcon, SpinnerIcon } from "@/components/icons";
import { CheckCircleIcon } from "@/components/feedbackIcons";
import { buildAuthHref, landingReturnPath } from "@/lib/authRedirect";
import { userMessage } from "@/lib/userMessage";
import { toast } from "@/store/toast";

/** Shown to logged-out visitors — the app is otherwise fully locked. */
export function LandingScreen({ pathname }: { pathname: string }) {
  const s = useStrings(authStrings);
  const nextPath = landingReturnPath(pathname, useSearchParams());
  const loginHref = buildAuthHref("/login", nextPath);
  const registerHref = buildAuthHref("/register", nextPath);
  return (
    <div className="h-full overflow-y-auto bg-background">
      <AuthShell claimHeading>
        <section aria-labelledby="landing-access">
          <h2 id="landing-access" className="text-[clamp(1.75rem,4vw,2.25rem)] font-extrabold leading-none tracking-[-0.04em]">
            {s.landing.title}
          </h2>
          <p className="mt-3 text-[15px] leading-relaxed text-muted">{s.landing.body}</p>
          <div className="mt-8 flex flex-col gap-3">
            <Link href={loginHref} className="action-primary min-h-12 w-full text-[15px]">
              {s.signIn}
            </Link>
            <Link href={registerHref} className="action-secondary min-h-12 w-full text-[15px]">
              {s.createAccount}
            </Link>
            <GoogleAuthButton mode="continue" origin="/login" nextPath={nextPath} showDivider={false} />
          </div>
        </section>
      </AuthShell>
    </div>
  );
}

/** Shown to logged-in but not-yet-approved users. */
export function PendingScreen() {
  const s = useStrings(authStrings);
  const me = useMe();
  const logout = useLogout();
  const [loggingOut, setLoggingOut] = useState(false);
  const name = me.data?.display_name;

  async function signOut() {
    setLoggingOut(true);
    try {
      await logout();
    } catch (error) {
      toast.error(authStrings.pending.signOutFailed(userMessage(error)));
      setLoggingOut(false);
    }
  }

  return (
    <div className="h-full overflow-y-auto bg-background">
      <AuthShell compact>
        <section aria-labelledby="pending-title">
          <h1 id="pending-title" className="text-[clamp(2rem,5vw,2.75rem)] font-extrabold leading-none tracking-[-0.04em] [overflow-wrap:anywhere] [text-wrap:balance]">
            {s.pending.title(name)}
          </h1>
          <p className="mt-3 text-[15px] leading-relaxed text-muted">{s.pending.body}</p>
          <dl className="mt-8 border-t border-hairline">
            <div className="flex min-h-12 items-center justify-between gap-4 border-b border-hairline">
              <dt className="label-mono">{s.pending.account}</dt>
              <dd className="flex items-center gap-2 text-sm font-semibold">
                <CheckCircleIcon width={16} height={16} aria-hidden className="shrink-0 text-success" />
                {s.pending.accountCreated}
              </dd>
            </div>
            <div className="flex min-h-12 items-center justify-between gap-4 border-b border-hairline">
              <dt className="label-mono">{s.pending.approval}</dt>
              <dd className="flex items-center gap-2 text-sm font-semibold">
                <ClockIcon width={16} height={16} aria-hidden className="shrink-0 text-muted" />
                {s.pending.approvalPending}
              </dd>
            </div>
          </dl>
          {me.isError && (
            <p role="alert" className="error-panel mt-5">
              {s.pending.checkFailed(userMessage(me.error))}
            </p>
          )}
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <button type="button" onClick={() => void me.refetch()} disabled={me.isFetching} aria-busy={me.isFetching} className="action-primary min-h-12 flex-1 text-[15px]">
              {me.isFetching && <SpinnerIcon width={18} height={18} aria-hidden className="animate-spin motion-reduce:animate-none" />}
              {me.isFetching ? s.pending.checking : s.pending.check}
            </button>
            <button type="button" onClick={signOut} disabled={loggingOut} className="action-secondary min-h-12 flex-1 text-[15px]">
              {loggingOut ? s.pending.signingOut : s.pending.signOut}
            </button>
          </div>
        </section>
      </AuthShell>
    </div>
  );
}
