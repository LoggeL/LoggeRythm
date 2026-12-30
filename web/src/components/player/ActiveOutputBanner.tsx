"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { privateSessionRemainingLabel, privateSessionRemainingMs } from "@/lib/privateSession";
import { exitPartySession } from "@/lib/partyExit";
import { partyStrings } from "@/lib/partyStrings";
import { partyFailureMessage } from "@/app/party/requests";
import { useStrings } from "@/hooks/useStrings";
import { useConnectStore } from "@/store/connect";
import { usePartyStore } from "@/store/party";
import { useUiModalsStore } from "@/store/uiModals";
import { LockIcon, UsersIcon } from "@/components/icons";
import { DeviceTypeIcon } from "@/components/player/DeviceSelector";
import { deviceStrings } from "@/components/player/deviceStrings";
import { toast } from "@/store/toast";

function PrivateSessionTimer({ until, inline }: { until: string; inline: boolean }) {
  const strings = useStrings(deviceStrings);
  const [now, setNow] = useState(() => Date.now());
  const remaining = privateSessionRemainingMs(until, now);
  useEffect(() => {
    if (remaining === null) return;
    // Wake at the next change of the rounded label, including the exact expiry.
    const timer = window.setTimeout(() => setNow(Date.now()), ((remaining - 1) % 60_000) + 1);
    return () => window.clearTimeout(timer);
  }, [remaining]);
  if (remaining === null) return null;

  const label = strings.private(privateSessionRemainingLabel(remaining));
  return (
    <div role="status" className={inline ? "shrink-0" : "flex justify-center border-t border-hairline"}>
      <button
        type="button"
        data-audio-effects-trigger=""
        aria-haspopup="dialog"
        aria-label={strings.managePrivate(label)}
        title={label}
        onClick={(event) => useUiModalsStore.getState().setAudioEffectsOpen(true, event.currentTarget)}
        className="flex min-h-8 min-w-8 items-center justify-center gap-1.5 rounded-lg px-1 text-xs font-medium text-accent hover:underline"
      >
        <LockIcon width={14} height={14} aria-hidden="true" />
        <span className={inline ? "hidden sm:inline" : undefined}>{label}</span>
      </button>
    </div>
  );
}

function PrivateSessionIndicator({ inline = false }: { inline?: boolean }) {
  // PlaybackEngine owns the request. The responsive banners only observe it.
  const { data: until } = useQuery({
    queryKey: ["playback-settings"],
    queryFn: api.settings,
    enabled: false,
    select: (settings) => settings.private_session_until,
  });
  if (until == null) return null;
  return <PrivateSessionTimer key={until} until={until} inline={inline} />;
}

/**
 * Spotify-style slim output bar rendered in PlayerBar and NowPlaying when:
 * - Controlling playback on another personal Connect device ("Wiedergabe auf <Device>")
 * - Participating in an active collaborative Jam ("Jam: <Name> · Host ...")
 */
export default function ActiveOutputBanner({
  compact = false,
  onNavigate,
}: {
  compact?: boolean;
  onNavigate?: () => void;
}) {
  const strings = useStrings(deviceStrings);
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const [leavingJam, setLeavingJam] = useState(false);

  const enabled = useConnectStore((s) => s.enabled);
  const status = useConnectStore((s) => s.status);
  const activeDeviceId = useConnectStore((s) => s.activeDeviceId);
  const deviceId = useConnectStore((s) => s.deviceId);
  const devices = useConnectStore((s) => s.devices);
  const transferringToId = useConnectStore((s) => s.transferringToId);
  const actions = useConnectStore((s) => s.actions);
  const setSelectorOpen = useConnectStore((s) => s.setSelectorOpen);

  const partyActive = usePartyStore((s) => s.active);
  const partyCode = usePartyStore((s) => s.code);
  const partyName = usePartyStore((s) => s.name);
  const partyHostName = usePartyStore((s) => s.hostName);
  const partyIsHost = usePartyStore((s) => s.isHost);
  const partyMembers = usePartyStore((s) => s.members);
  const partyDetached = usePartyStore((s) => s.detached);
  const listenLocally = usePartyStore((s) => s.listenLocally);
  const setDetached = usePartyStore((s) => s.setDetached);

  if (partyActive && partyCode) {
    const leaveActiveJam = async () => {
      if (leavingJam) return;
      setLeavingJam(true);
      try {
        await exitPartySession(partyCode, "leave", { queryClient });
        if (pathname?.startsWith("/party/")) {
          router.push("/");
        }
      } catch (cause) {
        toast.error(partyFailureMessage(partyStrings.leaveFailed, cause));
      } finally {
        setLeavingJam(false);
      }
    };

    return (
      <div
        data-testid="jam-output-banner"
        className={`flex items-center justify-between gap-3 border-t border-accent/25 bg-[color-mix(in_srgb,var(--accent)_11%,var(--panel))] px-4 text-xs text-foreground ${
          compact ? "mx-2 mb-1.5 rounded-lg border py-1.5" : "py-1.5"
        }`}
      >
        <Link
          href={`/party/${encodeURIComponent(partyCode)}`}
          onClick={onNavigate}
          className="flex min-w-0 flex-1 items-center gap-2 hover:underline"
        >
          <UsersIcon width={14} height={14} className="shrink-0 text-accent" aria-hidden="true" />
          <span className="truncate" aria-live="polite">
            <span className="font-semibold text-accent">{strings.jam}</span>{" "}
            <span className="font-semibold">{partyName || partyCode}</span>
            <span className="text-muted">
              {" "}
              · {partyIsHost ? strings.youAreHost : strings.host(partyHostName)} · {strings.people(partyMembers.length)}
              {partyDetached ? strings.detached : !partyIsHost && !listenLocally ? strings.controlOnly : ""}
            </span>
          </span>
        </Link>
        <PrivateSessionIndicator inline />
        <div className="flex shrink-0 items-center gap-3">
          {partyDetached && (
            <button
              type="button"
              onClick={() => setDetached(false)}
              className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-accent hover:underline"
            >
              {strings.reattach}
            </button>
          )}
          <Link
            href={`/party/${encodeURIComponent(partyCode)}`}
            onClick={onNavigate}
            className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-accent hover:underline"
          >
            {strings.toJam}
          </Link>
          <button
            type="button"
            disabled={leavingJam}
            onClick={() => void leaveActiveJam()}
            className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-muted hover:text-danger disabled:opacity-50"
          >
            {leavingJam ? "…" : strings.leave}
          </button>
        </div>
      </div>
    );
  }

  // Keep the last target visible while the socket reconnects. It cannot
  // receive commands until Connect has acknowledged our new registration.
  const remote = enabled && status !== "disabled" && activeDeviceId !== deviceId
    ? devices.find((device) => device.device_id === activeDeviceId)
    : null;
  if (!remote) return <PrivateSessionIndicator />;
  const connected = status === "connected";
  const targetLabel = connected ? strings.playingOn : status === "error" ? strings.disconnectedFrom : strings.reconnectingTo;

  const pullHere = () => {
    if (!actions || !deviceId) {
      toast.error(deviceStrings.notConnected);
      return;
    }
    void actions.transferTo(deviceId).catch((cause: unknown) => {
      toast.error(deviceStrings.pullFailed(cause instanceof Error ? cause.message : String(cause)));
    });
  };

  return (
    <div
      data-testid="remote-output-banner"
      className={`flex items-center justify-between gap-3 border-t border-accent/35 bg-[color-mix(in_srgb,var(--accent)_16%,var(--panel))] px-4 text-xs text-foreground ${
        compact ? "mx-2 mb-1.5 rounded-lg border py-1.5" : "py-1.5"
      }`}
    >
      <button
        type="button"
        onClick={(event) => setSelectorOpen(true, event.currentTarget)}
        className="flex min-w-0 flex-1 items-center gap-2 text-left hover:underline"
      >
        <DeviceTypeIcon type={remote.device_type} width={14} height={14} className="shrink-0 text-accent" />
        <span className="min-w-0 sm:truncate" aria-live="polite" aria-atomic="true">
          <span className="block truncate text-[11px] sm:inline sm:text-xs">{targetLabel}</span>{" "}
          <strong className="block truncate font-semibold text-accent sm:inline">{remote.name}</strong>
        </span>
      </button>
      <PrivateSessionIndicator inline />
      <button
        type="button"
        disabled={!connected || transferringToId === deviceId}
        onClick={pullHere}
        className="shrink-0 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-accent hover:underline disabled:opacity-50"
      >
        {transferringToId === deviceId ? strings.transferring : strings.playHere}
      </button>
    </div>
  );
}
