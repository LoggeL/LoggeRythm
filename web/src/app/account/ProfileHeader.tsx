"use client";

import { useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { currentTrack, usePlayerStore } from "@/store/player";
import { useStrings } from "@/hooks/useStrings";
import { api } from "@/lib/api";
import { decodeListeningStats } from "@/lib/listeningStats";
import { toast } from "@/store/toast";
import Avatar from "@/components/Avatar";
import Cover from "@/components/ui/Cover";
import { EditIcon } from "@/components/icons";
import type { User, UserStats } from "@/types";
import { userMessage } from "@/lib/userMessage";
import { accountStrings } from "./accountStrings";
import { Badge, formatCount, Metric, SectionError, StatusBadge } from "./presentation";

/**
 * Identity (avatar: click to replace) and listening summary, two siblings in the
 * page's flex column. On phones the identity is one compact row and the summary
 * moves below the tabs, on the Hörprofil only, so settings start on the first screen.
 */
export default function ProfileHeader({ me, listeningTab }: { me: User; listeningTab: boolean }) {
  const s = useStrings(accountStrings);
  const qc = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const liveTrack = usePlayerStore(currentTrack);
  const isPlaying = usePlayerStore((state) => state.isPlaying);

  // Shares the validated query with the detailed listening statistics.
  const stats = useQuery<UserStats>({
    queryKey: ["stats"],
    queryFn: async () => decodeListeningStats(await api.stats()),
  });
  const signalTrack = liveTrack ?? stats.data?.recent[0] ?? null;

  const uploadAvatar = useMutation({
    mutationFn: (file: File) => api.uploadAvatar(file),
    onSuccess: () => {
      toast.success(accountStrings.header.photoUpdated);
      qc.invalidateQueries({ queryKey: ["me"] });
    },
    onError: (err) => toast.error(accountStrings.header.photoFailed(userMessage(err))),
  });

  function handleAvatarFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) uploadAvatar.mutate(file);
  }

  return (
    <>
      <header aria-label={s.header.label} className="flex items-center gap-4 sm:items-end sm:gap-5">
        <input ref={fileInput} type="file" accept="image/*" tabIndex={-1} aria-hidden="true" onChange={handleAvatarFile} className="hidden" />
        <button
          type="button"
          onClick={() => fileInput.current?.click()}
          disabled={uploadAvatar.isPending}
          aria-label={s.header.changePhoto}
          title={s.header.changePhoto}
          className="group relative shrink-0 rounded-full disabled:opacity-60"
        >
          <Avatar src={me.avatar_url} name={me.display_name} size={112} className="cover-shadow max-sm:h-16! max-sm:w-16! max-sm:text-[27px]!" />
          <span
            aria-hidden="true"
            className="absolute bottom-0 right-0 grid h-9 w-9 place-items-center rounded-full border-4 max-sm:-bottom-1 max-sm:-right-1 max-sm:h-7 max-sm:w-7 max-sm:border-[3px] border-background bg-foreground text-backdrop transition-transform group-hover:scale-110 motion-reduce:transition-none"
          >
            <EditIcon className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
          </span>
        </button>
        <div className="min-w-0 flex-1">
          <p className="page-eyebrow max-sm:hidden">{s.header.eyebrow}</p>
          <h1 className="page-title max-sm:text-[1.625rem]!">{me.display_name}</h1>
          <p className="mt-1 text-xs sm:mt-2 sm:text-sm text-muted [overflow-wrap:anywhere]">{me.email}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2 sm:mt-3">
            <StatusBadge approved={!!me.is_approved} />
            {me.is_admin && <Badge tone="accent">{s.admin}</Badge>}
            {uploadAvatar.isPending && (
              <span role="status" className="text-xs text-muted">
                {s.header.photoUploading}
              </span>
            )}
          </div>
        </div>
      </header>

      <div className={`@container order-1 flex flex-col gap-4 sm:order-none sm:gap-6 ${listeningTab ? "" : "max-sm:hidden"}`}>
        {stats.error && <SectionError label={s.header.stats} error={stats.error} retrying={stats.isFetching} onRetry={() => void stats.refetch()} />}
        {stats.isLoading && (
          <div role="status" aria-label={s.header.statsLoading} className="grid grid-cols-2 gap-x-6 gap-y-4 border-y border-hairline py-4 @4xl:grid-cols-3">
            {Array.from({ length: 3 }).map((_, index) => (
              <span key={index} className="skeleton block h-[4.5rem] rounded-[var(--radius-card)] last:col-span-2 @4xl:h-20 @4xl:last:col-span-1" />
            ))}
          </div>
        )}
        {stats.data && (
          <dl aria-label={s.header.figures} className="grid grid-cols-2 border-y border-hairline py-4 @4xl:grid-cols-[auto_auto_minmax(0,1fr)]">
            <Metric size="lg" value={formatCount(stats.data.total_plays)} label={s.header.totalPlays} className="py-1 pr-4 @4xl:pr-7" />
            <Metric
              size="lg"
              value={formatCount(stats.data.total_plays_month)}
              label={s.header.recentPlays}
              className="border-l border-hairline py-1 pl-4 @4xl:px-7"
            />
            <Metric
              size="lg"
              truncate
              value={stats.data.top_artists[0]?.label ?? "–"}
              label={s.header.topArtist}
              className="col-span-2 mt-4 border-t border-hairline pt-4 @4xl:col-span-1 @4xl:mt-0 @4xl:border-l @4xl:border-t-0 @4xl:py-1 @4xl:pl-7"
            />
          </dl>
        )}

        {signalTrack && (
          <div className="flex w-fit max-w-full items-center gap-3 rounded-full bg-white/[0.06] py-1.5 pl-1.5 pr-4">
            <Cover src={signalTrack.cover} className="h-9 w-9 rounded-full" />
            <p className="min-w-0 truncate text-sm">
              <span className="text-muted">{isPlaying && liveTrack ? s.header.nowPlaying : s.header.lastPlayed} · </span>
              <span className="font-semibold">{signalTrack.title}</span>
              <span className="text-muted"> · {signalTrack.artist}</span>
            </p>
          </div>
        )}
      </div>
    </>
  );
}
