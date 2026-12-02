"use client";

import Link from "next/link";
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

const GENRE_GRID = "grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(12.5rem,1fr))] sm:gap-3";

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
  // A quiet signal waits as frosted glass and lights up on hover, so a grid of
  // stations does not shout with a dozen accent buttons at once.
  const tone = quiet && !busy && !live ? "bg-black/30 text-foreground shadow-none backdrop-blur-sm group-hover:bg-accent group-hover:text-on-accent group-focus-within:bg-accent group-focus-within:text-on-accent" : "";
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

/** The pill under the Entdecken title naming the station that is loaded. */
export function OnAirStatus() {
  const onAir = useOnAirStation();
  if (onAir === null) return null;
  return (
    <p
      className={`mt-5 inline-flex max-w-full items-center gap-2.5 rounded-full py-1.5 pl-3 pr-4 text-sm ${
        onAir.playing ? "bg-accent/[0.14] text-accent-soft" : "bg-white/[0.06] text-muted"
      }`}
    >
      {onAir.playing ? <EqualizerBars className="h-3.5" /> : <PauseIcon aria-hidden="true" width={14} height={14} />}
      <span className="min-w-0 truncate">
        <span className="font-semibold uppercase tracking-[0.12em] text-[11px]">{onAir.playing ? "On Air" : "Pausiert"}</span>
        <span aria-hidden="true"> · </span>
        <span className="font-semibold text-foreground">{onAir.label}</span>
      </span>
    </p>
  );
}

/** "Station could not start", shown on the shelf whose tile was tapped. */
function StartErrorBanner({ radio, shelf }: { radio: RadioStations; shelf: RadioShelf }) {
  if (radio.startError === null || radio.startError.shelf !== shelf) return null;
  return (
    <div role="alert" className="error-panel mt-4 flex items-start justify-between gap-3">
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
              <h3 className="relative flex flex-wrap items-center gap-2 text-lg font-bold tracking-tight sm:text-xl">
                {station.title}
                {live && <LiveBadge />}
              </h3>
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
    <li className={`group hover-lift relative ${dimmed ? "opacity-60" : ""}`}>
      <button
        type="button"
        disabled={blocked}
        aria-label={`${stationLabel.genre(genre)} starten`}
        aria-busy={busy}
        aria-pressed={live}
        onClick={() => radio.startGenre(genre)}
        className={`relative flex h-32 w-full flex-col items-start overflow-hidden rounded-[var(--radius-card)] p-3.5 text-left shadow-[0_10px_26px_rgb(0_0_0/0.28)] disabled:cursor-wait sm:h-40 sm:p-4 ${BROWSE_TONES[index % BROWSE_TONES.length]} ${live ? "ring-2 ring-accent-soft" : failed ? "ring-2 ring-danger/70" : ""}`}
      >
        {genre.picture ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={genre.picture}
            alt=""
            loading="lazy"
            decoding="async"
            className="absolute -bottom-4 -right-4 h-24 w-24 rotate-[18deg] rounded-lg object-cover shadow-[0_12px_28px_rgb(0_0_0/0.45)] transition-transform duration-300 group-hover:rotate-[12deg] group-hover:scale-105 motion-reduce:transition-none sm:h-28 sm:w-28"
          />
        ) : (
          <span aria-hidden="true" className="absolute -bottom-2 -right-2 text-foreground/25">
            <RadioIcon width={88} height={88} />
          </span>
        )}
        <span className={`relative max-w-full truncate pr-9 text-[10px] font-bold uppercase tracking-[0.14em] ${failed ? "text-danger" : live ? "text-accent-soft" : "text-foreground/65"}`}>
          {busy ? "Wird gestartet…" : failed ? "Fehlgeschlagen" : live ? "Läuft gerade" : "Radio"}
        </span>
        <span title={genre.name} className="font-display relative mt-0.5 line-clamp-2 max-w-full pr-8 text-lg font-extrabold leading-tight tracking-[-0.03em] sm:text-[1.375rem]">
          <TileTitleWords title={genre.name} />
        </span>
        <StationSignal busy={busy} live={live} quiet className="relative mt-auto h-9 w-9 sm:h-10 sm:w-10" />
      </button>
      <Link
        href={`/genre/${genre.id}`}
        aria-label={`Genre ${genre.name} öffnen`}
        title={`${genre.name} entdecken`}
        className="absolute right-1.5 top-1.5 grid h-9 w-9 place-items-center rounded-full bg-black/25 text-foreground/80 backdrop-blur-sm transition-colors hover:bg-black/50 hover:text-foreground sm:right-2 sm:top-2"
      >
        <ChevronRightIcon width={16} height={16} />
      </Link>
    </li>
  );
}

/** "Genre-Radios": one station per Deezer genre. */
export function GenreStations({ radio, genres }: { radio: RadioStations; genres: StatefulQuery<Genre[]> }) {
  const onAir = useOnAirStation();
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
              <GenreStationCard key={String(genre.id)} genre={genre} index={index} radio={radio} live={onAir?.label === stationLabel.genre(genre)} />
            ))}
          </ul>
        )}
      </QueryState>
      <StartErrorBanner radio={radio} shelf="genre" />
    </section>
  );
}
