"use client";

import Link from "next/link";
import { Suspense, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import EmptyState from "@/components/ui/EmptyState";
import { MusicNoteIcon, PlayIcon, UserIcon } from "@/components/icons";
import ExhibitionStory from "@/components/wrapped/exhibition/ExhibitionStory";
import PosterStudio from "@/components/wrapped/exhibition/PosterStudio";
import Rundgang from "@/components/wrapped/exhibition/Rundgang";
import { storyPosterUrl } from "@/components/wrapped/exhibition/thumbnails";
import {
  localTimeZone,
  useExhibitionScene,
  usePrefersReducedMotion,
  useWrappedExhibition,
  useWrappedYears,
} from "@/components/wrapped/exhibition/useExhibition";
import { useMe } from "@/hooks/useAuth";
import { ApiError } from "@/lib/api";
import { EXHIBIT_IDS, type ExhibitId, type WrappedExhibition } from "@/lib/exhibition/contract";
import { dateOfLocal, editionLabel, exhibitNo, fmtDateMono, fmtInt, fmtListening } from "@/lib/exhibition/format";
import { availableExhibits, displayNumber, isShown, SHOWN_HALLS } from "@/lib/exhibition/timeline";
import type { Scene } from "@/lib/exhibition/scene";
import { EXHIBIT_PLAIN, EXHIBIT_TITLES, t, tn } from "@/lib/exhibition/strings";

type Mode = "story" | "rundgang" | "studio";
const MODES: readonly Mode[] = ["story", "rundgang", "studio"];

const noopSubscribe = () => () => {};

function useTimeZone(): string | null {
  return useSyncExternalStore(noopSubscribe, localTimeZone, () => null);
}

function useCurrentYear(): number | null {
  return useSyncExternalStore(noopSubscribe, () => new Date().getFullYear(), () => null);
}

interface ParsedParams {
  year: number | null;
  mode: Mode | null;
  exhibit: ExhibitId | null;
  freeze: boolean;
  problem: string | null;
}

function parseParams(params: URLSearchParams, currentYear: number | null): ParsedParams {
  const out: ParsedParams = { year: currentYear, mode: null, exhibit: null, freeze: params.get("freeze") === "1", problem: null };
  const rawYear = params.get("year");
  if (rawYear !== null) {
    const year = Number(rawYear);
    if (!/^\d{4}$/.test(rawYear) || !Number.isInteger(year)) out.problem = `Ungültiges Jahr „${rawYear}“ in der Adresse.`;
    else out.year = year;
  }
  const rawMode = params.get("mode");
  if (rawMode !== null) {
    if ((MODES as readonly string[]).includes(rawMode)) out.mode = rawMode as Mode;
    else out.problem = `Unbekannte Ansicht „${rawMode}“ in der Adresse.`;
  }
  const rawExhibit = params.get("exponat");
  if (rawExhibit !== null) {
    if (!(EXHIBIT_IDS as readonly string[]).includes(rawExhibit)) out.problem = `Unbekanntes Bild „${rawExhibit}“ in der Adresse.`;
    else if (!isShown(rawExhibit as ExhibitId)) out.problem = `Das Bild „${rawExhibit}“ wird nicht mehr ausgestellt.`;
    else out.exhibit = rawExhibit as ExhibitId;
  }
  return out;
}

function PageSkeleton() {
  return (
    <div role="status" aria-label="Hörjahr wird geladen" className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex flex-col gap-3">
        <span className="skeleton h-3 w-44 rounded" />
        <span className="skeleton h-12 w-72 rounded-lg" />
      </div>
      <div className="grid gap-8 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
        <div className="skeleton aspect-[9/16] w-full max-w-[420px] rounded-[var(--radius-panel)]" />
        <div className="flex flex-col gap-3">
          <span className="skeleton h-5 w-3/4 rounded" />
          <span className="skeleton h-5 w-2/3 rounded" />
          <span className="skeleton mt-4 h-11 w-56 rounded-full" />
        </div>
      </div>
    </div>
  );
}

function ErrorPanel({ title, message, onRetry, retrying }: { title: string; message: string; onRetry?: () => void; retrying?: boolean }) {
  return (
    <section role="alert" className="error-panel mx-auto flex w-full max-w-2xl flex-col items-start gap-3">
      <h2 className="text-lg font-semibold text-foreground">{title}</h2>
      <p className="[overflow-wrap:anywhere]">{message}</p>
      {onRetry && (
        <button type="button" onClick={onRetry} disabled={retrying} className="action-secondary">
          {retrying ? "Wird geladen…" : "Erneut versuchen"}
        </button>
      )}
    </section>
  );
}

function detailOf(error: Error): string {
  if (error instanceof ApiError && error.body && typeof error.body === "object" && "detail" in error.body && typeof error.body.detail === "string") {
    return error.body.detail;
  }
  return error.message;
}

function HeroPoster({ scene }: { scene: Scene }) {
  const [state, setState] = useState<{ scene: Scene; url: string } | { scene: Scene; error: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    storyPosterUrl(scene, "finissage", 840).then(
      (url) => {
        if (!cancelled) setState({ scene, url });
      },
      (error: unknown) => {
        console.error("Hörjahr: Übersichts-Poster konnte nicht gerendert werden:", error);
        if (!cancelled) setState({ scene, error: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [scene]);
  const current = state && state.scene === scene ? state : null;
  const colors = scene.data.palette.walls[scene.data.palette.default_wall];
  return (
    <div
      className="relative flex items-center justify-center overflow-hidden rounded-[var(--radius-panel)] px-6 pb-10 pt-12 sm:px-10"
      style={{ background: `radial-gradient(70% 45% at 50% 0%, rgba(255,244,226,0.10), transparent 70%), ${colors.bg}` }}
    >
      <div className="relative aspect-[9/16] w-full max-w-[380px]" style={{ boxShadow: "0 40px 100px rgba(0,0,0,0.55), 0 3px 10px rgba(0,0,0,0.35)" }}>
        {current && "url" in current ? (
          // eslint-disable-next-line @next/next/no-img-element -- generated object URL
          <img
            src={current.url}
            alt={`Dein Hörjahr ${scene.data.year} auf einen Blick.`}
            className="h-full w-full"
            draggable={false}
          />
        ) : current && "error" in current ? (
          <p role="alert" className="error-panel absolute inset-0 m-0 text-sm">
            Übersicht nicht darstellbar: {current.error}
          </p>
        ) : (
          <span className="skeleton block h-full w-full" />
        )}
      </div>
    </div>
  );
}

function Catalogue({ data, onOpen }: { data: WrappedExhibition; onOpen: (id: ExhibitId) => void }) {
  return (
    <ol className="grid gap-x-8 gap-y-5 sm:grid-cols-3">
      {SHOWN_HALLS.map(({ hall, ids }) => {
        const [head, name] = t(`saal.${hall}`).split(" · ");
        return (
          <li key={hall} className="flex flex-col gap-2">
            <p className="label-mono text-[10px] tracking-[0.16em]">
              {head} · <span className="text-foreground">{name}</span>
            </p>
            <ul className="flex flex-col">
              {ids.map((id) => {
                const state = data.exhibits.find((s) => s.id === id);
                if (!state) throw new Error(`Hörjahr: Exponat ${id} fehlt in der Antwort.`);
                return (
                  <li key={id}>
                    <button
                      type="button"
                      onClick={() => onOpen(id)}
                      className="group flex w-full items-baseline gap-2 border-b border-hairline py-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <span className="font-mono text-[11px] tabular-nums text-muted">{exhibitNo(displayNumber(id))}</span>
                      <span className={state.available ? "text-foreground group-hover:underline" : "text-muted line-through decoration-hairline"}>{EXHIBIT_PLAIN[id]}</span>
                      <span className="truncate font-mono text-[9px] uppercase tracking-[0.12em] text-muted">{EXHIBIT_TITLES[id]}</span>
                      {!state.available && <span className="ml-auto font-mono text-[9px] uppercase tracking-[0.12em] text-muted">Fehlt</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          </li>
        );
      })}
    </ol>
  );
}

function HoerjahrContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tz = useTimeZone();
  const currentYear = useCurrentYear();
  const prefersReduced = usePrefersReducedMotion();
  const { data: me, isLoading: meLoading, error: meError, refetch: refetchMe, isFetching: meFetching } = useMe();
  const params = useMemo(() => parseParams(new URLSearchParams(searchParams.toString()), currentYear), [searchParams, currentYear]);
  const year = params.year;
  const ready = Boolean(me && tz && year !== null && params.problem === null);

  const yearsQuery = useWrappedYears(tz ?? "", ready);
  const exhibitionQuery = useWrappedExhibition(year ?? 0, tz ?? "", ready);
  const [sceneAttempt, setSceneAttempt] = useState(0);
  const { scene, error: sceneError } = useExhibitionScene(exhibitionQuery.data, sceneAttempt);

  const setParams = useCallback(
    (patch: Partial<Record<"year" | "mode" | "exponat", string | null>>, push = false) => {
      const next = new URLSearchParams(searchParams.toString());
      for (const [key, value] of Object.entries(patch)) {
        if (value === null || value === undefined) next.delete(key);
        else next.set(key, value);
      }
      const query = next.toString();
      const href = query ? `/wrapped?${query}` : "/wrapped";
      if (push) router.push(href, { scroll: false });
      else router.replace(href, { scroll: false });
    },
    [router, searchParams],
  );

  const openMode = (mode: Mode | null, exhibit: ExhibitId | null = null) => setParams({ mode, exponat: exhibit }, mode !== null);

  if (meLoading || tz === null || currentYear === null) return <PageSkeleton />;
  if (meError && !me) {
    return <ErrorPanel title="Konto konnte nicht geladen werden" message={meError.message} onRetry={() => void refetchMe()} retrying={meFetching} />;
  }
  if (!me) {
    return (
      <EmptyState
        className="mx-auto max-w-xl"
        icon={<UserIcon />}
        title="Du bist nicht angemeldet"
        action={
          <Link href="/login?next=/wrapped" className="action-primary">
            Anmelden
          </Link>
        }
      >
        Melde dich an, um dein Hörjahr zu öffnen.
      </EmptyState>
    );
  }
  if (params.problem || year === null) {
    return (
      <div className="flex flex-col items-start gap-4">
        <ErrorPanel title="Diese Adresse passt nicht" message={params.problem ?? "Kein Jahr gewählt."} />
        <Link href="/wrapped" className="action-secondary">
          Zum aktuellen Hörjahr
        </Link>
      </div>
    );
  }

  const data = exhibitionQuery.data;
  const years = yearsQuery.data?.years ?? [];
  const chipYears = years.includes(year) ? years : [...years, year].sort((a, b) => b - a);
  const edition = data ? editionLabel(data.edition, data.cutoff_local, data.year) : null;
  const error = exhibitionQuery.error;
  const isEmptyYear = error instanceof ApiError && error.status === 409;
  const reduced = prefersReduced || params.freeze;

  const yearChips = (
    <div role="group" aria-label="Jahr wählen" className="flex flex-wrap items-center gap-1.5">
      {chipYears.map((y) => (
        <button
          key={y}
          type="button"
          aria-pressed={y === year}
          onClick={() => setParams({ year: String(y), mode: null, exponat: null })}
          className="filter-chip min-h-9 px-3.5 font-mono text-xs tabular-nums"
        >
          {y}
        </button>
      ))}
      {yearsQuery.isError && (
        <span role="alert" className="text-xs text-danger [overflow-wrap:anywhere]">
          Jahre nicht ladbar: {yearsQuery.error.message}{" "}
          <button type="button" className="underline" onClick={() => void yearsQuery.refetch()}>
            Erneut versuchen
          </button>
        </span>
      )}
    </div>
  );

  const header = (
    <header className="page-header mb-0 items-end">
      <div className="min-w-0">
        <p className="page-eyebrow font-mono tracking-[0.16em]">
          Die Ausstellung{edition ? ` · ${edition}` : ""}
        </p>
        <h1 className="page-title">Dein Hörjahr {year}</h1>
      </div>
      {yearChips}
    </header>
  );

  let body: React.ReactNode;
  if (exhibitionQuery.isLoading) body = <PageSkeleton />;
  else if (error && isEmptyYear) {
    body = (
      <EmptyState
        icon={<MusicNoteIcon />}
        title={detailOf(error)}
        action={
          <Link href="/search" className="action-primary">
            Musik entdecken
          </Link>
        }
      >
        Sobald du in diesem Jahr Musik hörst, entsteht hier deine Ausstellung.
      </EmptyState>
    );
  } else if (error) {
    body = <ErrorPanel title="Die Ausstellung konnte nicht geladen werden" message={error.message} onRetry={() => void exhibitionQuery.refetch()} retrying={exhibitionQuery.isFetching} />;
  } else if (sceneError) {
    body = <ErrorPanel title="Die Ausstellung konnte nicht aufgebaut werden" message={sceneError.message} onRetry={() => setSceneAttempt((n) => n + 1)} />;
  } else if (!data || !scene) body = <PageSkeleton />;
  else {
    const availableCount = availableExhibits(data).length;
    const overviewEyebrow = data.edition === "vorpremiere"
      ? t("overview.eyebrow", { n: availableCount, date: fmtDateMono(dateOfLocal(data.cutoff_local), data.year) })
      : t("overview.eyebrowFinal", { n: availableCount });
    const tabs: { mode: Mode | null; label: string }[] = [
      { mode: null, label: "Übersicht" },
      { mode: "rundgang", label: t("finissage.actionRundgang") },
      { mode: "studio", label: "Druckstudio" },
    ];
    const tabMode = params.mode === "story" ? null : params.mode;
    const wanted = params.exhibit ? data.exhibits.find((s) => s.id === params.exhibit) : null;
    // A link to a picture missing this year (stale bookmark, other year) shows why, in story and studio alike.
    const exhibitBlocker = wanted && !wanted.available ? `${EXHIBIT_TITLES[wanted.id]}: ${wanted.detail_de ?? ""}` : null;
    body = (
      <>
        <nav aria-label="Ansicht" className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => openMode("story")} className="action-primary gap-2">
            <PlayIcon width={15} height={15} />
            {t("overview.open")}
          </button>
          <div className="flex items-center gap-1 rounded-full border border-hairline p-1">
            {tabs.map((tab) => (
              <button
                key={tab.label}
                type="button"
                aria-current={tabMode === tab.mode ? "page" : undefined}
                onClick={() => setParams({ mode: tab.mode, exponat: null }, false)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors ${tabMode === tab.mode ? "bg-foreground text-background" : "text-muted hover:text-foreground"}`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </nav>

        {tabMode === null && (
          <section aria-label="Übersicht" className="grid gap-8 lg:grid-cols-[minmax(0,440px)_minmax(0,1fr)] lg:items-center">
            <HeroPoster scene={scene} />
            <div className="flex min-w-0 flex-col gap-6">
              <div className="flex flex-col gap-3">
                <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                  {overviewEyebrow}
                </p>
                <p className="font-display text-3xl font-bold leading-[1.05] tracking-[-0.025em] text-foreground sm:text-4xl">
                  {t("overview.headline", { amount: fmtListening(data.totals.listening_sec), times: tn("count.times", data.totals.play_count, { n: fmtInt(data.totals.play_count) }) })}
                </p>
                <p className="max-w-xl text-[15px] leading-relaxed text-muted">{t("overview.body", { n: availableCount })}</p>
              </div>
              <div className="flex flex-wrap gap-2.5">
                <button type="button" onClick={() => openMode("story")} className="action-primary gap-2">
                  <PlayIcon width={15} height={15} />
                  {t("overview.open")}
                </button>
                <button type="button" onClick={() => openMode("rundgang")} className="action-secondary">
                  {t("finissage.actionRundgang")}
                </button>
                <button type="button" onClick={() => openMode("studio")} className="action-secondary">
                  Druckstudio
                </button>
              </div>
              <Catalogue data={data} onOpen={(id) => openMode(data.exhibits.find((s) => s.id === id)?.available ? "story" : "rundgang", id)} />
            </div>
          </section>
        )}

        {tabMode === "rundgang" && (
          <Rundgang
            scene={scene}
            focusExhibit={params.exhibit}
            onEnter={(id) => openMode("story", id)}
            onPrint={(id) => openMode("studio", id)}
          />
        )}

        {tabMode === "studio" && !exhibitBlocker && <PosterStudio key={`${data.snapshot_id}-${params.exhibit ?? ""}`} scene={scene} initialExhibit={params.exhibit} />}

        {(params.mode === "story" || params.mode === "studio") && exhibitBlocker && (
          <ErrorPanel title="Dieses Bild fehlt dieses Jahr" message={exhibitBlocker} />
        )}

        {params.mode === "story" && !exhibitBlocker && (
          <ExhibitionStory
            key={`${data.snapshot_id}-${params.exhibit ?? ""}`}
            scene={scene}
            startExhibit={params.exhibit}
            reducedMotion={reduced}
            onClose={() => setParams({ mode: null, exponat: null })}
            onOpenStudio={(id) => setParams({ mode: "studio", exponat: id })}
            onOpenRundgang={() => setParams({ mode: "rundgang", exponat: null })}
          />
        )}
      </>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-6xl min-w-0 flex-col gap-7">
      {header}
      {body}
    </div>
  );
}

export default function HoerjahrPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <HoerjahrContent />
    </Suspense>
  );
}
