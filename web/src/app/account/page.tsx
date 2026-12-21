"use client";

import Link from "next/link";
import { Suspense, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useMe } from "@/hooks/useAuth";
import EmptyState from "@/components/ui/EmptyState";
import { useActiveTabScroll } from "@/components/ui/useActiveTabScroll";
import { ClockIcon, DownloadIcon, LockIcon, StatusIcon, UserIcon, VisualizerIcon } from "@/components/icons";
import ListeningStats from "@/components/profile/ListeningStats";
import { handleGoogleLinkReturn, readGoogleLinkReturn } from "@/lib/googleAuth";
import { userMessage } from "@/lib/userMessage";
import { toast } from "@/store/toast";
import AdministrationTab from "./AdministrationTab";
import DownloadsTab from "./DownloadsTab";
import PlaybackTab from "./PlaybackTab";
import ProfileHeader from "./ProfileHeader";
import ProfileTab from "./ProfileTab";

type AccountTab = "stats" | "playback" | "downloads" | "profile" | "admin";

const TABS: { key: AccountTab; label: string; icon: ReactNode; adminOnly?: boolean }[] = [
  { key: "stats", label: "Hörprofil", icon: <VisualizerIcon width={16} height={16} /> },
  { key: "playback", label: "Wiedergabe", icon: <ClockIcon width={16} height={16} /> },
  { key: "downloads", label: "Downloads", icon: <DownloadIcon width={16} height={16} /> },
  { key: "profile", label: "Profil", icon: <UserIcon width={16} height={16} /> },
  { key: "admin", label: "Verwaltung", icon: <StatusIcon width={16} height={16} />, adminOnly: true },
];

function AccountSkeleton() {
  return (
    <div role="status" aria-label="Konto wird geladen" className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <div className="flex items-center gap-4 sm:items-end sm:gap-5">
        <span className="skeleton h-16 w-16 shrink-0 rounded-full sm:h-28 sm:w-28" />
        <span className="flex-1">
          <span className="skeleton mb-3 hidden h-3 w-16 rounded sm:block" />
          <span className="skeleton mb-2 block h-7 w-2/3 max-w-sm rounded-lg sm:mb-3 sm:h-10" />
          <span className="skeleton block h-4 w-1/3 max-w-48 rounded" />
        </span>
      </div>
      <span className="skeleton block h-10 w-full max-w-md rounded-full" />
      <span className="skeleton block h-64 rounded-[var(--radius-panel)]" />
    </div>
  );
}

function AccountContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: me, isLoading, error, refetch, isFetching } = useMe();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const qc = useQueryClient();

  // The Google link flow returns full-page to /account?google_linked=1 or
  // /account?oauth_error=<code>. Keep an error visible on the profile tab after
  // the parameters are removed from the URL (so a reload does not repeat it).
  const query = searchParams.toString();
  const linkReturn = readGoogleLinkReturn(searchParams);
  const [linkError, setLinkError] = useState<{ query: string; message: string | null } | null>(null);
  if (linkReturn && !linkReturn.ok && linkError?.query !== query) {
    setLinkError({ query, message: linkReturn.message });
  }
  const handledLinkReturn = useRef<string | null>(null);
  useEffect(() => {
    if (handledLinkReturn.current === query) return;
    const handled = handleGoogleLinkReturn(query, {
      success: (message) => toast.success(message),
      invalidateMe: () => void qc.invalidateQueries({ queryKey: ["me"] }),
      replace: (href) => router.replace(href, { scroll: false }),
    });
    if (handled) handledLinkReturn.current = query;
  }, [query, qc, router]);

  const tabs = TABS.filter((item) => !item.adminOnly || me?.is_admin);
  const requested = searchParams.get("tab");
  const deniedAdmin = requested === "admin" && !me?.is_admin;
  const tab: AccountTab = deniedAdmin
    ? "admin"
    : linkReturn
      ? "profile"
      : (tabs.find((item) => item.key === requested)?.key ?? "stats");
  const tabStrip = useActiveTabScroll(deniedAdmin ? null : tab);

  if (isLoading) return <AccountSkeleton />;

  if (error && !me) {
    return (
      <section role="alert" className="error-panel mx-auto flex max-w-xl flex-col items-start gap-3">
        <h1 className="text-xl font-semibold text-foreground">Konto konnte nicht geladen werden</h1>
        <p className="[overflow-wrap:anywhere]">{userMessage(error)}</p>
        <button type="button" onClick={() => void refetch()} disabled={isFetching} className="action-secondary">
          {isFetching ? "Wird geladen…" : "Erneut versuchen"}
        </button>
      </section>
    );
  }

  if (!me) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col gap-4">
        {linkError?.message && (
          <p role="alert" className="error-panel [overflow-wrap:anywhere]">
            {linkError.message}
          </p>
        )}
        <EmptyState
          icon={<UserIcon />}
          title="Du bist nicht angemeldet"
          action={
            <Link href="/login" className="action-primary">
              Anmelden
            </Link>
          }
        >
          Melde dich an, um dein Profil, deinen Hörverlauf und deine Einstellungen zu öffnen.
        </EmptyState>
      </div>
    );
  }

  function selectTab(next: AccountTab) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", next);
    if (next !== "admin") {
      params.delete("section");
      params.delete("range");
      params.delete("user");
    }
    router.replace(`/account?${params.toString()}`, { scroll: false });
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const nextIndex =
      event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    selectTab(tabs[nextIndex].key);
    tabRefs.current[nextIndex]?.focus();
  }

  const wideLayout = tab === "admin" && !deniedAdmin;

  return (
    <div className={`mx-auto flex w-full min-w-0 flex-col gap-5 sm:gap-7 ${wideLayout ? "max-w-6xl" : "max-w-5xl"}`}>
      <ProfileHeader me={me} listeningTab={!deniedAdmin && tab === "stats"} />

      {error && (
        <div role="alert" className="error-panel flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 [overflow-wrap:anywhere]">Dein Profil konnte nicht aktualisiert werden: {userMessage(error)}</p>
          <button type="button" onClick={() => void refetch()} disabled={isFetching} className="action-secondary min-h-9 px-4 text-xs">
            {isFetching ? "Wird geladen…" : "Erneut versuchen"}
          </button>
        </div>
      )}

      <div ref={tabStrip} role="tablist" aria-label="Kontobereiche" className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:px-0 motion-safe:scroll-smooth">
        {tabs.map((item, index) => {
          const selected = !deniedAdmin && tab === item.key;
          return (
            <button
              key={item.key}
              ref={(element) => {
                tabRefs.current[index] = element;
              }}
              id={`account-tab-${item.key}`}
              data-tab={item.key}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls="account-panel"
              tabIndex={selected || (deniedAdmin && index === 0) ? 0 : -1}
              onClick={() => selectTab(item.key)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
              className="filter-chip min-h-11 shrink-0 px-4 sm:min-h-10"
            >
              {item.icon}
              {item.label}
            </button>
          );
        })}
      </div>

      <section
        id="account-panel"
        role={deniedAdmin ? undefined : "tabpanel"}
        aria-labelledby={deniedAdmin ? undefined : `account-tab-${tab}`}
        tabIndex={-1}
        className="order-2 min-w-0 outline-none sm:order-none"
      >
        <div key={tab} className="animate-in">
          {deniedAdmin ? (
            <EmptyState
              className="mx-auto max-w-xl"
              icon={<LockIcon />}
              title="Nur für Administratoren"
              action={
                <button type="button" onClick={() => selectTab("stats")} className="action-primary">
                  Zum Hörprofil
                </button>
              }
            >
              Die Verwaltung ist ausschließlich für Administratoren zugänglich.
            </EmptyState>
          ) : (
            <>
              {tab === "stats" && <ListeningStats />}
              {tab === "playback" && <PlaybackTab />}
              {tab === "downloads" && <DownloadsTab />}
              {tab === "profile" && (
                <ProfileTab
                  me={me}
                  googleLinkError={linkError?.message ?? null}
                  onDismissGoogleLinkError={() => setLinkError((current) => current && { ...current, message: null })}
                />
              )}
              {tab === "admin" && <AdministrationTab />}
            </>
          )}
        </div>
      </section>
    </div>
  );
}

export default function AccountPage() {
  return (
    <Suspense fallback={<AccountSkeleton />}>
      <AccountContent />
    </Suspense>
  );
}
