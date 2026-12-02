"use client";

import Link from "next/link";
import { Fragment } from "react";
import { trackArtistLabel } from "@/lib/trackArtists";
import { useRecentTracks } from "@/hooks/useRecentTracks";
import { ChevronRightIcon, CloseIcon, PauseIcon, PlayIcon, RadioIcon, SpinnerIcon } from "@/components/icons";
import Shelf from "@/components/browse/Shelf";
import QueryState, { type StatefulQuery } from "@/components/browse/QueryState";
import { BROWSE_TONES, TileTitleWords } from "@/components/browse/BrowseTile";
import Cover from "@/components/ui/Cover";
import EmptyState from "@/components/ui/EmptyState";
import SectionHeader from "@/components/ui/SectionHeader";
import type { Genre } from "@/types";
import {
  MOOD_STATIONS,
  stationKey,
  stationLabel,
  useOnAirStation,
  type RadioShelf,
  type RadioStations,
} from "./useRadioStations";

/*
 * The radio shelves of Entdecken. Each shelf takes the `useRadioStations()`
 * state from the page, so one hook owns the single-flight start across all
 * three. The on-air state is read inside the shelves, so player updates
 * re-render the station tiles and never the catalog shelves between them.
 */

// `dense` lets the cards after a failed station fill its row, so the
// full-width error under that row never moves a card out of its place.
const GENRE_GRID = "grid grid-flow-row-dense grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(12.5rem,1fr))] sm:gap-3";

function EqualizerBars({ className = "" }: { className?: string }) {
  return (
    <span aria-hidden="true" className={`flex items-end gap-[3px] ${className}`}>
      {[0, 1, 2].map((bar) => (
        <span key={bar} className="eq-bar h-full w-[3px] rounded-full bg-current" style={{ animationDelay: `${bar * 0.18}s` }} />
      ))}
    </span>
  );
}

/** The round state indicator of a station: play, starting, or on air. */
function StationSignal({ busy, live, quiet = false, className = "" }: { busy: boolean; live: boolean; quiet?: boolean; className?: string }) {
  // A quiet signal waits as frosted glass and lights up when its own start
  // button (`group/station`) is hovered or focused, so a grid of stations does
  // not shout with a dozen accent buttons at once.
  const tone =
    quiet && !busy && !live
      ? "bg-black/30 text-foreground shadow-none backdrop-blur-sm group-hover/station:bg-accent group-hover/station:text-on-accent group-focus-visible/station:bg-accent group-focus-visible/station:text-on-accent"
      : "";
  return (
    <span aria-hidden="true" className={`play-fab ${tone} ${className}`}>
      {busy ? <SpinnerIcon className="animate-spin" width={18} height={18} /> : live ? <EqualizerBars className="h-4" /> : <PlayIcon width={18} height={18} />}
    </span>
  );
}

function LiveBadge() {
  return <span className="rounded-full bg-accent px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.1em] text-on-accent">Läuft gerade</span>;
}

function stationState(radio: RadioStations, key: string) {
  const busy = radio.startingKey === key;
  return {
    busy,
    blocked: radio.startingKey !== null,
    dimmed: radio.startingKey !== null && !busy,
    // The tapped tile names its failure itself; the shelf banner carries the cause.
    failed: radio.startError?.key === key,
  };
}

/**
 * The line under the Entdecken title naming the station that is loaded, the
 * one that is starting, or that none is on. Its slot always has the same
 * height, so starting or switching a station never moves the page.
 */
export function OnAirStatus({ radio }: { radio: RadioStations }) {
  const onAir = useOnAirStation();
  const state =
    radio.startingLabel !== null
      ? { kicker: "Startet", label: radio.startingLabel, tone: "bg-accent/[0.08] text-accent-soft", icon: <SpinnerIcon aria-hidden="true" className="animate-spin" width={14} height={14} /> }
      : onAir === null
        ? { kicker: "Radio aus", label: null, tone: "text-muted ring-1 ring-inset ring-white/[0.08]", icon: <RadioIcon aria-hidden="true" width={14} height={14} /> }
        : onAir.playing
          ? { kicker: "On Air", label: onAir.label, tone: "bg-accent/[0.14] text-accent-soft", icon: <EqualizerBars className="h-3.5" /> }
          : { kicker: "Pausiert", label: onAir.label, tone: "bg-white/[0.06] text-muted", icon: <PauseIcon aria-hidden="true" width={14} height={14} /> };
  return (
    <div className="mt-5 flex h-8">
      <p className={`inline-flex h-8 max-w-full items-center gap-2.5 rounded-full pl-3 pr-4 text-sm ${state.tone}`}>
        {state.icon}
        <span className="min-w-0 truncate">
          <span className="text-[11px] font-semibold uppercase tracking-[0.12em]">{state.kicker}</span>
          <span aria-hidden="true"> · </span>
          {state.label === null ? (
            <span>Wähle unten eine Station</span>
          ) : (
            <span className="font-semibold text-foreground">{state.label}</span>
          )}
        </span>
      </p>
    </div>
  );
}

/** "Station could not start", shown on the shelf whose tile was tapped. */
function StartErrorBanner({ radio, shelf, className = "mt-4" }: { radio: RadioStations; shelf: RadioShelf; className?: string }) {
  if (radio.startError === null || radio.startError.shelf !== shelf) return null;
  return (
    <div role="alert" className={`error-panel flex items-start justify-between gap-3 ${className}`}>
      <p className="min-w-0">{radio.startError.message}</p>
      <button
        type="button"
        onClick={radio.dismissStartError}
        aria-label="Radio-Fehler schließen"
        className="-my-1.5 -mr-2 grid h-9 w-9 shrink-0 place-items-center rounded-full text-current hover:bg-white/[0.08]"
      >
        <CloseIcon width={16} height={16} />
      </button>
    </div>
  );
}

/** "Für dich gemacht": track radios seeded from this device's listening history. */
export function PersonalStations({ radio }: { radio: RadioStations }) {
  const recent = useRecentTracks();
  const onAir = useOnAirStation();
  const personal = recent.slice(0, 12);
  return (
    <section id="fuer-dich" aria-labelledby="personal-radio-title" className="scroll-mt-20">
      <SectionHeader id="personal-radio-title" title="Für dich gemacht" description="Radios auf Basis deiner zuletzt gehörten Titel." />
      {personal.length === 0 ? (
        <EmptyState
          icon={<RadioIcon width={24} height={24} />}
          title="Dein persönliches Radio beginnt mit einem Song."
          action={
            <Link href="/search" className="action-secondary">
              Musik suchen
            </Link>
          }
        >
          Sobald du Musik hörst, findest du hier passende Stationen.
        </EmptyState>
      ) : (
        <Shelf label="Radios zu deinen letzten Songs">
          {personal.map((track) => {
            const { busy, blocked, dimmed, failed } = stationState(radio, stationKey.personal(track));
            const live = onAir?.label === stationLabel.personal(track);
            return (
              <button
                key={track.id}
                type="button"
                disabled={blocked}
                aria-label={`Radio mit ${track.title} von ${trackArtistLabel(track)} starten`}
                aria-busy={busy}
                aria-pressed={live}
                onClick={() => radio.startPersonal(track)}
                className={`music-card group block w-full p-1.5 text-left disabled:cursor-wait sm:p-2 ${dimmed ? "opacity-60" : ""}`}
              >
                <span className="relative mb-3 block">
                  <Cover src={track.cover} className={`aspect-square w-full rounded-art ${live ? "ring-2 ring-accent-soft" : ""}`} />
                  <StationSignal
                    busy={busy}
                    live={live}
                    className={`absolute bottom-2 right-2 h-10 w-10 transition-opacity ${busy || live ? "" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-100"}`}
                  />
                </span>
                <span className="block truncate text-[0.9375rem] font-[650] leading-[1.35] tracking-[-0.01em]">{track.title}</span>
                <span className={`mt-[0.2rem] block truncate text-[0.8125rem] leading-[1.35] ${failed ? "text-danger" : live ? "text-accent-soft" : "text-muted"}`}>
                  {failed ? "Start fehlgeschlagen" : live ? "Läuft gerade" : `Radio · ${trackArtistLabel(track)}`}
                </span>
              </button>
            );
          })}
        </Shelf>
      )}
      <StartErrorBanner radio={radio} shelf="personal" />
    </section>
  );
}

/** "Stimmungs-Radios": the fixed mood stations. */
export function MoodStations({ radio }: { radio: RadioStations }) {
  const onAir = useOnAirStation();
  return (
    <section id="stimmungen" aria-labelledby="mood-radio-title" className="scroll-mt-20">
      <SectionHeader id="mood-radio-title" title="Stimmungs-Radios" />
      <div className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
        {MOOD_STATIONS.map((station) => {
          const { busy, blocked, dimmed, failed } = stationState(radio, stationKey.mood(station));
          const live = onAir?.label === stationLabel.mood(station);
          return (
            <button
              key={station.tag}
              type="button"
              disabled={blocked}
              aria-busy={busy}
              aria-pressed={live}
              onClick={() => radio.startMood(station)}
              className={`group press relative flex min-h-32 flex-col items-start overflow-hidden rounded-xl p-3.5 text-left disabled:cursor-wait sm:min-h-44 sm:p-5 ${station.tone} ${dimmed ? "opacity-60" : ""} ${live ? "ring-2 ring-accent-soft" : failed ? "ring-2 ring-danger/70" : ""}`}
            >
              <span aria-hidden="true" className="absolute -right-5 -top-5 text-foreground/[0.07] transition-transform duration-300 group-hover:scale-110 motion-reduce:transition-none">
                <RadioIcon width={120} height={120} />
              </span>
              <span className="relative flex flex-wrap items-center gap-2 text-lg font-bold tracking-tight sm:text-xl">
                {station.title}
                {live && <LiveBadge />}
              </span>
              <span className="relative mt-1 text-xs leading-snug text-foreground/75 sm:text-sm">{station.hint}</span>
              <span className="relative mt-auto flex w-full items-center justify-between gap-3 pt-4">
                <span className={`text-xs font-semibold ${failed ? "text-danger" : "text-foreground/85"}`}>
                  {busy ? "Wird gestartet…" : failed ? "Start fehlgeschlagen" : live ? "Neu starten" : "Radio starten"}
                </span>
                <StationSignal busy={busy} live={live} className="h-10 w-10 transition-transform group-hover:scale-105 sm:h-11 sm:w-11" />
              </span>
            </button>
          );
        })}
      </div>
      <StartErrorBanner radio={radio} shelf="mood" />
    </section>
  );
}

function GenreGridSkeleton() {
  return (
    <div aria-hidden="true" className={GENRE_GRID}>
      {Array.from({ length: 10 }, (_, index) => (
        <div key={index} className="skeleton h-32 rounded-[var(--radius-card)] sm:h-40" />
      ))}
    </div>
  );
}

/**
 * One genre station: the whole card starts the radio, the round corner link
 * opens the genre page with its charts, albums and artists.
 */
function GenreStationCard({ genre, index, radio, live }: { genre: Genre; index: number; radio: RadioStations; live: boolean }) {
  const { busy, blocked, dimmed, failed } = stationState(radio, stationKey.genre(genre));
  return (
    // Only the start button lifts the card and lights the play signal; the
    // corner link opens the genre page and must not look like a radio start.
    <li
      className={`relative transition-transform duration-200 ease-out has-[>button:hover]:-translate-y-0.5 motion-reduce:transition-none motion-reduce:has-[>button:hover]:translate-y-0 ${dimmed ? "opacity-60" : ""}`}
    >
      <button
        type="button"
        disabled={blocked}
        aria-label={`${stationLabel.genre(genre)} starten`}
        aria-busy={busy}
        aria-pressed={live}
        onClick={() => radio.startGenre(genre)}
        className={`group/station relative flex h-32 w-full flex-col items-start overflow-hidden rounded-[var(--radius-card)] p-3.5 text-left shadow-[0_10px_26px_rgb(0_0_0/0.28)] disabled:cursor-wait sm:h-40 sm:p-4 ${BROWSE_TONES[index % BROWSE_TONES.length]} ${live ? "ring-2 ring-accent-soft" : failed ? "ring-2 ring-danger/70" : ""}`}
      >
        {genre.picture ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={genre.picture}
            alt=""
            loading="lazy"
            decoding="async"
            className="absolute -bottom-4 -right-4 h-24 w-24 rotate-[18deg] rounded-lg object-cover shadow-[0_12px_28px_rgb(0_0_0/0.45)] transition-transform duration-300 group-hover/station:rotate-[12deg] group-hover/station:scale-105 motion-reduce:transition-none sm:h-28 sm:w-28"
          />
        ) : (
          <span aria-hidden="true" className="absolute -bottom-2 -right-2 text-foreground/25">
            <RadioIcon width={88} height={88} />
          </span>
        )}
        {/* Short states: two phone columns leave about 90px beside the corner link. */}
        <span className={`relative max-w-full truncate pr-10 text-[10px] font-bold uppercase tracking-[0.14em] sm:pr-9 ${failed ? "text-danger" : live ? "text-accent-soft" : "text-foreground/65"}`}>
          {busy ? "Startet…" : failed ? "Fehler" : live ? "On Air" : "Radio"}
        </span>
        <span title={genre.name} className="font-display relative mt-0.5 line-clamp-2 max-w-full pr-10 text-lg font-extrabold leading-tight tracking-[-0.03em] sm:pr-8 sm:text-[1.375rem]">
          <TileTitleWords title={genre.name} />
        </span>
        <StationSignal busy={busy} live={live} quiet className="relative mt-auto h-9 w-9 sm:h-10 sm:w-10" />
      </button>
      <Link
        href={`/genre/${genre.id}`}
        aria-label={`Genre ${genre.name} öffnen`}
        title={`${genre.name} entdecken`}
        className="absolute right-1 top-1 grid h-11 w-11 place-items-center rounded-full bg-black/25 text-foreground/80 backdrop-blur-sm transition-colors hover:bg-black/50 hover:text-foreground sm:right-2 sm:top-2 sm:h-9 sm:w-9"
      >
        <ChevronRightIcon width={16} height={16} />
      </Link>
    </li>
  );
}

/** "Genre-Radios": one station per Deezer genre. */
export function GenreStations({ radio, genres }: { radio: RadioStations; genres: StatefulQuery<Genre[]> }) {
  const onAir = useOnAirStation();
  // A failure is told right under the row of the tapped card, not below a
  // grid that is screens long on a phone.
  const failedKey = radio.startError?.shelf === "genre" ? radio.startError.key : null;
  const failedInline = failedKey !== null && !genres.isLoading && (genres.data ?? []).some((genre) => stationKey.genre(genre) === failedKey);
  return (
    <section id="genre-radios" aria-labelledby="genre-radio-title" aria-busy={genres.isLoading} className="scroll-mt-20">
      <SectionHeader id="genre-radio-title" title="Genre-Radios" />
      <QueryState
        query={genres}
        label="Genre-Radios"
        skeleton={<GenreGridSkeleton />}
        empty={
          <EmptyState icon={<RadioIcon width={24} height={24} />} title="Zurzeit sind keine Genres verfügbar.">
            Die Stimmungs-Radios weiter oben funktionieren trotzdem.
          </EmptyState>
        }
      >
        {(items) => (
          <ul className={GENRE_GRID}>
            {items.map((genre, index) => (
              <Fragment key={String(genre.id)}>
                <GenreStationCard genre={genre} index={index} radio={radio} live={onAir?.label === stationLabel.genre(genre)} />
                {stationKey.genre(genre) === failedKey && (
                  <li className="col-span-full">
                    <StartErrorBanner radio={radio} shelf="genre" className="" />
                  </li>
                )}
              </Fragment>
            ))}
          </ul>
        )}
      </QueryState>
      {/* No card of the tapped genre on screen (the list changed): the cause still shows. */}
      {failedKey !== null && !failedInline && <StartErrorBanner radio={radio} shelf="genre" />}
    </section>
  );
}
