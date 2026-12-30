"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { toast } from "@/store/toast";
import ConfirmDialog from "@/components/ConfirmDialog";
import type { StorageInfo } from "@/types";
import { formatBytes, formatCount, Metric, SectionError, SettingsCard } from "@/app/account/presentation";
import { HeartIcon } from "@/components/icons";
import type { LikesDeduplicationResult } from "@/types";
import { useStrings } from "@/hooks/useStrings";
import { serverText } from "@/lib/serverStrings";
import { userMessage } from "@/lib/userMessage";
import { DiskIcon } from "./statusIcons";
import { storageStrings } from "./storageStrings";

/** "Speicher" admin section: cache metrics, disk utilization and manual cleanup. */
export default function StorageSection() {
  const s = useStrings(storageStrings);
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const { data, isLoading, isFetching, error, refetch } = useQuery<StorageInfo>({
    queryKey: ["admin-storage"],
    queryFn: api.adminStorage,
  });
  const cleanup = useMutation({
    mutationFn: api.adminStorageCleanup,
    onSuccess: (result) => {
      const text = storageStrings.cleanup;
      toast.success(result.removed ? text.done(result.removed, formatBytes(result.freed_bytes)) : text.nothing);
      setConfirming(false);
      qc.invalidateQueries({ queryKey: ["admin-storage"] });
      qc.invalidateQueries({ queryKey: ["admin-usage"] });
    },
    onError: (err) => toast.error(storageStrings.cleanup.failed(userMessage(err))),
  });
  const usedPct = data && data.disk_total > 0 ? (data.disk_used / data.disk_total) * 100 : null;

  return (
    <SettingsCard
      title={s.title}
      description={
        data
          ? data.retention_days > 0
            ? s.retention(data.retention_days)
            : s.noRetention
          : s.description
      }
      icon={<DiskIcon width={18} height={18} />}
      action={
        <button
          type="button"
          onClick={() => setConfirming(true)}
          disabled={cleanup.isPending || !data}
          className="action-secondary"
        >
          {s.cleanup.action}
        </button>
      }
    >
      <ConfirmDialog
        open={confirming}
        title={s.cleanup.title}
        confirmLabel={s.cleanup.confirm}
        destructive
        busy={cleanup.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() => cleanup.mutate()}
      >
        {s.cleanup.body}
      </ConfirmDialog>

      {isLoading && (
        <div role="status" aria-label={s.loading} className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <span key={index} className="skeleton block h-12 rounded-lg" />
          ))}
        </div>
      )}
      {error && (
        <SectionError
          label={s.data}
          error={error}
          retrying={isFetching}
          onRetry={() => void refetch()}
        />
      )}
      {data && (
        <>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Metric value={formatCount(data.track_count)} label={s.tracks} />
            <Metric value={formatBytes(data.total_bytes)} label={s.usedByTracks} />
            <Metric value={formatBytes(data.disk_free)} label={s.free} />
            <Metric value={formatBytes(data.disk_total)} label={s.total} />
          </dl>
          {usedPct !== null && (
            <div className="mt-5">
              <div
                role="progressbar"
                aria-label={s.usage}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(usedPct)}
                className="h-1.5 overflow-hidden rounded-full bg-white/10"
              >
                <div
                  className={`h-full rounded-full ${usedPct >= 90 ? "bg-danger" : "bg-accent"}`}
                  style={{ width: `${Math.min(100, usedPct)}%` }}
                />
              </div>
              <p className="mt-2 text-xs text-muted">
                {s.usedOf(formatBytes(data.disk_used), formatBytes(data.disk_total), formatBytes(data.disk_free))}
              </p>
            </div>
          )}
        </>
      )}
    </SettingsCard>
  );
}

export function LikesDeduplicationSection() {
  const s = useStrings(storageStrings).duplicates;
  const qc = useQueryClient();
  const [lastResult, setLastResult] = useState<LikesDeduplicationResult | null>(null);
  const run = useMutation({
    mutationFn: api.adminDeduplicateLikes,
    onSuccess: (result) => {
      setLastResult(result);
      qc.invalidateQueries({ queryKey: ["likes"] });
      qc.invalidateQueries({ queryKey: ["playlists"] });
      const text = storageStrings.duplicates;
      if (result.errors.length > 0) {
        toast.error(text.doneWithErrors(result.errors.length, result.likes_removed));
      } else if (result.likes_removed > 0) {
        toast.success(text.done(result.likes_removed, result.duplicate_groups_merged));
      } else {
        toast.success(text.nothing);
      }
    },
    onError: (err) => toast.error(storageStrings.duplicates.failed(userMessage(err))),
  });

  return (
    <SettingsCard
      title={s.title}
      description={s.description}
      icon={<HeartIcon width={18} height={18} />}
      action={
        <button type="button" onClick={() => run.mutate()} disabled={run.isPending} className="action-secondary">
          {run.isPending ? s.busy : s.action}
        </button>
      }
    >
      {lastResult && (
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Metric value={formatCount(lastResult.likes_scanned)} label={s.scanned} />
          <Metric value={formatCount(lastResult.likes_removed)} label={s.removed} />
          <Metric value={formatCount(lastResult.isrc_backfilled)} label={s.likesBackfilled} />
          <Metric value={formatCount(lastResult.playlist_tracks_backfilled)} label={s.playlistsBackfilled} />
        </dl>
      )}
      {lastResult && lastResult.errors.length > 0 && (
        <p role="alert" className="mt-3 text-xs text-danger">
          {s.errors(lastResult.errors.length, serverText(lastResult.errors[0]))}
        </p>
      )}
    </SettingsCard>
  );
}

/** "Verwaltung" tab (admins only): usage dashboard, system status, users, storage and invites. */
