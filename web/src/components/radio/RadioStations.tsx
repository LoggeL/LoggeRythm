"use client";

import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { usePlayerStore } from "@/store/player";
import { trackArtistLabel } from "@/lib/trackArtists";
import { useRecentTracks } from "@/hooks/useRecentTracks";
import { ChevronRightIcon, PauseIcon, RadioIcon } from "@/components/icons";
import Shelf from "@/components/browse/Shelf";
import QueryState, { type StatefulQuery } from "@/components/browse/QueryState";
import { BROWSE_TONES, TileTitleWords } from "@/components/browse/BrowseTile";
import Cover from "@/components/ui/Cover";
import EmptyState from "@/components/ui/EmptyState";
import SectionHeader from "@/components/ui/SectionHeader";
import type { Genre } from "@/types";
import { MOOD_STATIONS, radioHref, rememberRadioSong } from "@/lib/radioStation";
import { radioStationStrings } from "@/lib/radioStationStrings";
import { useStrings } from "@/hooks/useStrings";
import { radioStationsStrings } from "./radioStationsStrings";

const GENRE_GRID = "grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(12.5rem,1fr))] sm:gap-3";

function useOnAirStation() {
  const label = usePlayerStore((s) => s.radioActive ? s.queueContext : null);
  const path = usePlayerStore((s) => s.radioStation);
  const playing = usePlayerStore((s) => s.isPlaying);
  return label === null ? null : { label, path, playing };
}

function EqualizerBars({ className = "" }: { className?: string }) {
  return (
    <span aria-hidden="true" className={`flex items-end gap-[3px] ${className}`}>
      {[0, 1, 2].map((bar) => (
        <span key={bar} className="eq-bar h-full w-[3px] rounded-full bg-current" style={{ animationDelay: `${bar * 0.18}s` }} />
      ))}
    </span>
  );
}

function StationSignal({ live, playing, className }: { live: boolean; playing: boolean; className: string }) {
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-full ${live ? "bg-accent text-on-accent" : "bg-black/25 text-foreground"} ${className}`}>
      {live ? playing ? <EqualizerBars className="h-4" /> : <PauseIcon width={16} height={16} /> : <ChevronRightIcon width={18} height={18} />}
    </span>
  );
}

export function OnAirStatus() {
  const s = useStrings(radioStationsStrings);
  const onAir = useOnAirStation();
  if (!onAir) return null;
  const content = (
    <>
      {onAir.playing ? <EqualizerBars className="h-3.5" /> : <PauseIcon aria-hidden="true" width={14} height={14} />}
      <span className="truncate">
        <span className="text-[11px] font-semibold uppercase tracking-[0.12em]">{onAir.playing ? s.onAir : s.paused}</span>
        <span aria-hidden="true"> · </span>
        <span className="font-semibold text-foreground">{onAir.label}</span>
      </span>
    </>
  );
  const style = "mt-5 inline-flex min-h-9 max-w-full items-center gap-2.5 rounded-full bg-accent/10 pl-3 pr-4 text-sm text-accent-soft";
  return onAir.path ? (
    <Link href={onAir.path} className={`${style} hover:bg-accent/15`}>{content}<ChevronRightIcon width={16} height={16} /></Link>
  ) : <p className={style}>{content}</p>;
}

export function PersonalStations() {
  const s = useStrings(radioStationsStrings);
  const client = useQueryClient();
  const recent = useRecentTracks();
  const onAir = useOnAirStation();
  const personal = recent.slice(0, 12);
  return (
    <section id="fuer-dich" aria-labelledby="personal-radio-title" className="scroll-mt-20">
      <SectionHeader id="personal-radio-title" title={s.personal.title} description={s.personal.description} />
      {personal.length === 0 ? (
        <EmptyState
          icon={<RadioIcon width={24} height={24} />}
          title={s.personal.empty}
          action={
            <Link href="/search" className="action-secondary">
              {s.personal.search}
            </Link>
          }
        >
          {s.personal.emptyBody}
        </EmptyState>
      ) : (
        <Shelf label={s.personal.shelf}>
          {personal.map((track) => {
            const href = radioHref("song", track.id);
            const live = onAir?.path === href;
            return (
              <Link
                key={track.id}
                href={href}
                onClick={() => rememberRadioSong(client, track)}
                className="music-card group block w-full p-1.5 text-left sm:p-2"
              >
                <span className="relative mb-3 block">
                  <Cover src={track.cover} className={`aspect-square w-full rounded-art ${live ? "ring-2 ring-accent-soft" : ""}`} />
                  <StationSignal live={live} playing={!!onAir?.playing} className="absolute bottom-2 right-2 h-9 w-9 backdrop-blur-md" />
                </span>
                <span className="block truncate text-[0.9375rem] font-[650] leading-[1.35] tracking-[-0.01em]">{track.title}</span>
                <span className={`mt-[0.2rem] block truncate text-[0.8125rem] leading-[1.35] ${live ? "text-accent-soft" : "text-muted"}`}>
                  {live ? onAir.playing ? s.playing : s.paused : s.by(trackArtistLabel(track))}
                </span>
                <span className="sr-only">{live ? s.openRadioWith(trackArtistLabel(track)) : s.open}</span>
              </Link>
            );
          })}
        </Shelf>
      )}
    </section>
  );
}

export function MoodStations() {
  const s = useStrings(radioStationsStrings);
  const { moods } = useStrings(radioStationStrings);
  const onAir = useOnAirStation();
  return (
    <section id="stimmungen" aria-labelledby="mood-radio-title" className="scroll-mt-20">
      <SectionHeader id="mood-radio-title" title={s.moods} />
      <div className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
        {MOOD_STATIONS.map((station) => {
          const href = radioHref("mood", station.tag);
          const live = onAir?.path === href;
          return (
            <Link
              key={station.tag}
              href={href}
              className={`group press relative flex min-h-32 flex-col items-start overflow-hidden rounded-xl p-3.5 text-left sm:p-4 ${station.tone} ${live ? "ring-2 ring-accent-soft" : ""}`}
            >
              <span aria-hidden="true" className="absolute -right-5 -top-5 text-foreground/[0.07] transition-transform duration-300 group-hover:rotate-6">
                <RadioIcon width={120} height={120} />
              </span>
              <span className="relative text-lg font-bold tracking-tight sm:text-xl">{moods[station.tag].title}</span>
              <span className="relative mt-1 text-xs leading-snug text-foreground/75 sm:text-sm">{moods[station.tag].hint}</span>
              <span className="relative mt-auto flex w-full items-center justify-between gap-2 pt-4">
                <span className="text-xs font-semibold text-foreground/85">
                  {live ? onAir.playing ? s.onAir : s.paused : s.openRadio}
                </span>
                <StationSignal live={live} playing={!!onAir?.playing} className="h-9 w-9 transition-transform group-hover:scale-105 sm:h-10 sm:w-10" />
              </span>
            </Link>
          );
        })}
      </div>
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

function GenreStationCard({ genre, index, active, playing }: { genre: Genre; index: number; active?: string | null; playing: boolean }) {
  const s = useStrings(radioStationsStrings);
  const href = radioHref("genre", genre.id);
  const live = active === href;
  return (
    <li className="relative transition-transform duration-200 ease-out hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:hover:translate-y-0">
      <Link
        href={href}
        className={`group/station relative flex h-32 w-full flex-col items-start overflow-hidden rounded-[var(--radius-card)] p-3.5 text-left shadow-[0_10px_26px_rgb(0_0_0/0.28)] sm:h-40 sm:p-4 ${BROWSE_TONES[index % BROWSE_TONES.length]} ${live ? "ring-2 ring-accent-soft" : ""}`}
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
        <span className={`relative max-w-full truncate pr-10 text-[10px] font-bold uppercase tracking-[0.14em] sm:pr-9 ${live ? "text-accent-soft" : "text-foreground/75"}`}>
          {live ? playing ? s.onAir : s.paused : s.radio}
        </span>
        <span title={genre.name} className="font-display relative mt-0.5 line-clamp-2 max-w-full pr-10 text-lg font-extrabold leading-tight tracking-[-0.03em] sm:pr-8 sm:text-[1.375rem]">
          <TileTitleWords title={genre.name} />
        </span>
        <span className="sr-only">{live ? s.openRadio : s.open}</span>
        <span aria-hidden="true" className="relative mt-auto grid h-9 w-9 place-items-center rounded-full bg-black/25">
          {live && playing ? <EqualizerBars className="h-4" /> : <RadioIcon width={19} height={19} />}
        </span>
      </Link>
      <Link
        href={`/genre/${genre.id}`}
        aria-label={s.genres.open(genre.name)}
        title={s.genres.discover(genre.name)}
        className="absolute right-1 top-1 grid h-11 w-11 place-items-center rounded-full bg-black/25 text-foreground/80 backdrop-blur-sm transition-colors hover:bg-black/50 hover:text-foreground sm:right-2 sm:top-2 sm:h-9 sm:w-9"
      >
        <ChevronRightIcon width={16} height={16} />
      </Link>
    </li>
  );
}

export function GenreStations({ genres }: { genres: StatefulQuery<Genre[]> }) {
  const s = useStrings(radioStationsStrings);
  const onAir = useOnAirStation();
  return (
    <section id="genre-radios" aria-labelledby="genre-radio-title" aria-busy={genres.isLoading} className="scroll-mt-20">
      <SectionHeader id="genre-radio-title" title={s.genres.title} />
      <QueryState
        query={genres}
        label={s.genres.title}
        skeleton={<GenreGridSkeleton />}
        empty={
          <EmptyState icon={<RadioIcon width={24} height={24} />} title={s.genres.empty}>
            {s.genres.emptyBody}
          </EmptyState>
        }
      >
        {(items) => (
          <ul className={GENRE_GRID}>
            {items.map((genre, index) => (
              <GenreStationCard key={genre.id} genre={genre} index={index} active={onAir?.path} playing={!!onAir?.playing} />
            ))}
          </ul>
        )}
      </QueryState>
    </section>
  );
}
