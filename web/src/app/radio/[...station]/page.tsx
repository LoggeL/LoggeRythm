"use client";

import { use } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useMe } from "@/hooks/useAuth";
import { api } from "@/lib/api";
import { loadRadio, parseStation, radioHref, type RadioPreview } from "@/lib/radioStation";
import { startTrackListRadio } from "@/lib/radio";
import { usePlayerStore } from "@/store/player";
import TrackRow from "@/components/TrackRow";
import Cover from "@/components/ui/Cover";
import EmptyState from "@/components/ui/EmptyState";
import QueryError from "@/components/ui/QueryError";
import { PauseIcon, PlayIcon, RadioIcon } from "@/components/icons";
import CollectionHero from "@/app/playlist/_components/CollectionHero";
import CollectionTracks from "@/app/playlist/_components/CollectionTracks";
import { CollectionSkeleton, useLoadingPlaceholder } from "@/app/playlist/_components/CollectionPageState";
import { CollectionMenu, useQueueAllItem, useSaveAsPlaylistItem } from "@/app/playlist/_components/CollectionActions";

export default function RadioPage({ params }: { params: Promise<{ station: string[] }> }) {
  const { station: parts } = use(params);
  const station = parseStation(parts);
  const account = useMe();
  const needsAccount = station?.kind === "liked" || station?.kind === "playlist";
  const signedOut = needsAccount && !account.data;
  const query = useQuery({
    queryKey: ["radio-preview", account.data?.id ?? null, ...parts],
    queryFn: ({ client, signal }) => {
      if (!station) throw new Error("Unbekanntes Radio.");
      return loadRadio(station, api, client, signal);
    },
    enabled: !!station && !account.isLoading && (!account.isError || !!account.data) && !signedOut,
    retry: false,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });
  const loading = useLoadingPlaceholder(account.isLoading || query.isLoading);
  if (!station) {
    return (
      <EmptyState heading title="Radio nicht gefunden" action={<Link className="action-secondary" href="/genre">Radios entdecken</Link>}>
        Der Link zu diesem Radio ist ungültig.
      </EmptyState>
    );
  }
  if (loading) return <CollectionSkeleton pageTitle="Radio" />;
  if (account.isError && !account.data) return <QueryError pageTitle="Radio" label="Dein Konto" query={account} />;
  if ((!account.data && account.isPaused) || (!query.data && query.isPaused)) {
    return <EmptyState heading title="Keine Verbindung">Das Radio wird geladen, sobald du wieder online bist.</EmptyState>;
  }
  if (signedOut) {
    return (
      <EmptyState heading title="Melde dich für dieses Radio an" action={<Link href="/login" className="action-primary">Anmelden</Link>}>
        Dieses Radio basiert auf deiner Bibliothek.
      </EmptyState>
    );
  }
  if (!query.data) return <QueryError pageTitle="Radio" label="Das Radio" query={query} />;
  return (
    <div>
      <QueryError label="Dein Konto" query={account} className="mb-4" />
      <QueryError label="Das Radio" query={query} className="mb-4" />
      <StationView key={parts.join("/")} station={query.data} path={station.kind === "liked" ? "/radio/liked" : radioHref(station.kind, station.id)} />
    </div>
  );
}

function StationView({ station, path }: { station: RadioPreview; path: string }) {
  const { tracks, title, type, context, subtitle } = station;
  const active = usePlayerStore((s) => s.radioActive && s.radioStation === path);
  const playing = usePlayerStore((s) => s.isPlaying) && active;
  const toggle = usePlayerStore((s) => s.toggle);
  const save = useSaveAsPlaylistItem(context, tracks, subtitle);
  const enqueue = useQueueAllItem(tracks);
  const cover = station.cover || tracks.find((t) => t.cover)?.cover;
  return (
    <>
      <CollectionHero
        compact
        eyebrow={type}
        title={title}
        description={subtitle}
        metadata={tracks.length ? `${tracks.length} Titel zum Start · Danach geht es automatisch weiter` : undefined}
        coverUrl={cover}
        artwork={
          <div className="relative h-full w-full overflow-hidden rounded-[inherit]">
            <Cover src={cover} eager className="h-full w-full" />
            <span aria-hidden="true" className="absolute inset-x-0 bottom-0 flex items-end justify-start bg-linear-to-t from-black/60 to-transparent px-[8%] py-[7%] pt-[24%] text-white">
              <RadioIcon className="h-auto w-[24%]" />
            </span>
          </div>
        }
        actions={tracks.length ? (
          <>
            <button type="button" className="action-primary min-h-11 gap-2" onClick={() => active ? toggle() : startTrackListRadio(tracks, context, 0, path)}>
              {playing ? <PauseIcon aria-hidden="true" width={18} height={18} /> : <PlayIcon aria-hidden="true" width={18} height={18} />}
              {playing ? "Pausieren" : active ? "Fortsetzen" : "Radio starten"}
            </button>
            <CollectionMenu label="Weitere Optionen für dieses Radio" items={[save, enqueue]} />
          </>
        ) : undefined}
      />
      <CollectionTracks count={tracks.length}>
        {!tracks.length ? (
          <EmptyState title="Keine passenden Titel" action={<Link href="/genre" className="action-secondary">Weitere Radios</Link>}>
            Für dieses Radio gibt es gerade keine Empfehlungen.
          </EmptyState>
        ) : (
          tracks.map((track, i) => <TrackRow key={track.id} track={track} index={i} inCurrentQueue={active} onPlay={() => startTrackListRadio(tracks, context, i, path)} />)
        )}
      </CollectionTracks>
    </>
  );
}
