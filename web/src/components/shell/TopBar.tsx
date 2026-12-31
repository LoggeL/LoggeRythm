"use client";

import Link from "next/link";
import { NAV_LATERAL } from "@/lib/morph";
import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useMe } from "@/hooks/useAuth";
import Avatar from "@/components/Avatar";
import Logo from "@/components/Logo";
import { ChevronLeftIcon, ChevronRightIcon, SlidersIcon } from "@/components/icons";
import SearchField from "@/components/SearchField";
import { shellStrings } from "@/components/shell/shellStrings";
import { useSearchNavigation } from "@/hooks/useSearchNavigation";
import { useStrings } from "@/hooks/useStrings";

/** Sticky header: history, global search, quick search and the account pill. */
export default function TopBar() {
  const s = useStrings(shellStrings);
  const router = useRouter();
  const pathname = usePathname();
  const { data: me } = useMe();
  const search = useSearchNavigation();
  const inputRef = useRef<HTMLInputElement>(null);
  const searchPage = pathname === "/search";
  useEffect(() => {
    if (searchPage) inputRef.current?.focus({ preventScroll: true });
  }, [searchPage]);

  return (
    <header className="vt-topbar sticky top-0 z-30 flex h-16 items-center gap-2 px-4 sm:gap-3 sm:px-6 lg:px-10">
      {/* Blurred backing fades in over scrolled content without a hard edge. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 bg-background/80 backdrop-blur-xl [mask-image:linear-gradient(to_bottom,black_70%,transparent)]" />
      <Link href="/" transitionTypes={NAV_LATERAL} className={`shrink-0 lg:hidden ${searchPage ? "max-[360px]:hidden" : ""}`} aria-label={s.nav.home}>
        <Logo size={30} />
      </Link>
      <div className="hidden items-center gap-1.5 lg:flex">
        <button type="button" onClick={() => router.back()} aria-label={s.back} className="action-icon h-9 min-h-0 w-9 border-hairline">
          <ChevronLeftIcon width={18} height={18} />
        </button>
        <button type="button" onClick={() => router.forward()} aria-label={s.forward} className="action-icon h-9 min-h-0 w-9 border-hairline">
          <ChevronRightIcon width={18} height={18} />
        </button>
      </div>
      <div className="flex min-w-0 flex-1 items-center">
        <SearchField
          value={search.input}
          onValueChange={search.setInput}
          onSubmit={() => search.submit()}
          onClear={search.clear}
          inputRef={inputRef}
          placeholder={search.tab === "lyrics" ? s.searchLine : s.searchMusic}
          className="w-full max-w-xl max-sm:gap-2 max-sm:px-3"
          inputProps={{
            "data-global-search-input": "",
            className: "max-sm:text-base",
            enterKeyHint: "search",
            onCompositionStart: () => search.setComposing(true),
            onCompositionEnd: () => search.setComposing(false),
          } as React.InputHTMLAttributes<HTMLInputElement>}
          trailing={
            <button
              type="button"
              onClick={() => window.dispatchEvent(new Event("open-command-palette"))}
              title={s.quickSearchHint}
              aria-keyshortcuts="Meta+K Control+K"
              className="hidden min-h-6 shrink-0 rounded-[5px] border border-border px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-subtle transition-colors hover:text-foreground sm:block"
            >
              <span className="sr-only">{s.openQuickSearch} </span>
              ⌘K
            </button>
          }
        />
      </div>
      {me ? (
        <AccountPill me={me} pathname={pathname} />
      ) : (
        <Link
          href="/account"
          transitionTypes={NAV_LATERAL}
          aria-label={s.account}
          className="ml-auto flex shrink-0 items-center rounded-full border border-hairline bg-panel/75 p-1 transition-colors hover:border-foreground/25"
        >
          <Avatar size={30} />
        </Link>
      )}
    </header>
  );
}

/**
 * Two-part segmented Profile & Account pill:
 * - Left: direct link to the public profile (`/users/{id}`) with avatar + name.
 * - Right: direct link to `/account` (stats, playback, downloads, settings, admin).
 */
function AccountPill({
  me,
  pathname,
}: {
  me: NonNullable<ReturnType<typeof useMe>["data"]>;
  pathname: string;
}) {
  const s = useStrings(shellStrings);
  const profileHref = `/users/${encodeURIComponent(String(me.id))}`;
  const profileActive = pathname === profileHref || pathname.startsWith(`${profileHref}/`);
  const accountActive = pathname === "/account" || pathname.startsWith("/account/");

  return (
    <nav
      aria-label={s.profileAndAccount}
      className="ml-auto flex shrink-0 items-center rounded-full border border-hairline bg-panel/75 p-1 shadow-[0_6px_20px_rgb(0_0_0/0.28)] backdrop-blur-md transition-colors hover:border-foreground/20"
    >
      <Link
        href={profileHref}
        transitionTypes={NAV_LATERAL}
        aria-current={profileActive ? "page" : undefined}
        title={me.display_name}
        className={`flex min-h-8 items-center gap-2 rounded-full py-0.5 pl-0.5 pr-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:pr-3 ${
          profileActive
            ? "bg-accent/12 text-accent"
            : "text-foreground hover:bg-foreground/[0.06]"
        }`}
      >
        <span
          className={`inline-flex shrink-0 rounded-full transition-shadow ${
            profileActive ? "ring-2 ring-accent/80 ring-offset-1 ring-offset-panel" : ""
          }`}
        >
          <Avatar src={me.avatar_url} name={me.display_name} size={30} />
        </span>
        <span className="hidden max-w-[130px] truncate text-[13px] font-semibold tracking-tight sm:inline sm:max-w-[160px]">
          {me.display_name}
        </span>
        <span className="sr-only"> {s.myProfile}</span>
      </Link>

      <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-hairline" />

      <Link
        href="/account"
        transitionTypes={NAV_LATERAL}
        aria-label={s.account}
        aria-current={accountActive ? "page" : undefined}
        title={s.accountAndSettings}
        className={`flex min-h-8 items-center gap-1.5 rounded-full px-2.5 py-1 text-[13px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:px-3 ${
          accountActive
            ? "bg-accent text-background shadow-[0_0_16px_rgb(214_255_75/0.28)]"
            : "text-muted hover:bg-foreground/[0.06] hover:text-foreground"
        }`}
      >
        <SlidersIcon width={15} height={15} aria-hidden="true" />
        <span className="hidden sm:inline">{s.account}</span>
      </Link>
    </nav>
  );
}
