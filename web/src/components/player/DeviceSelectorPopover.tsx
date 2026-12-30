"use client";

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { exitPartySession } from "@/lib/partyExit";
import { partyStrings } from "@/lib/partyStrings";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { useStrings } from "@/hooks/useStrings";
import ConfirmDialog from "@/components/ConfirmDialog";
import EqualizerBars from "@/components/EqualizerBars";
import { DeviceTypeIcon } from "@/components/player/DeviceSelector";
import { deviceStrings } from "@/components/player/deviceStrings";
import {
  CheckIcon,
  CloseIcon,
  EditIcon,
  RefreshIcon,
  SpinnerIcon,
  UsersIcon,
} from "@/components/icons";
import {
  isControllingRemoteDevice,
  useConnectStore,
} from "@/store/connect";
import { usePartyStore } from "@/store/party";
import { usePlayerStore } from "@/store/player";
import { toast } from "@/store/toast";
import type { ConnectDevice, DeviceType } from "@/types";
import { userMessage } from "@/lib/userMessage";
import Switch from "@/components/ui/Switch";

function deviceTypeLabel(type: DeviceType): string {
  switch (type) {
    case "web":
      return deviceStrings.types.web;
    case "mobile":
      return deviceStrings.types.mobile;
    case "tablet":
      return deviceStrings.types.tablet;
    case "desktop":
      return deviceStrings.types.desktop;
    case "tv":
      return deviceStrings.types.tv;
    case "speaker":
      return deviceStrings.types.speaker;
    default:
      return deviceStrings.types.unknown;
  }
}

/**
 * Single workspace-level host for the DeviceSelector popover. Guarantees at
 * most one `role="dialog"` `device-selector-popover` exists in `document.body`
 * regardless of how many triggers are mounted across responsive chrome.
 */
export function DeviceSelectorHost() {
  const selectorOpen = useConnectStore((s) => s.selectorOpen);
  const selectorAnchor = useConnectStore((s) => s.selectorAnchor);
  const setSelectorOpen = useConnectStore((s) => s.setSelectorOpen);

  if (!selectorOpen) return null;
  return (
    <DeviceSelectorPopover
      anchorElement={selectorAnchor}
      onClose={() => setSelectorOpen(false)}
    />
  );
}

function DeviceSelectorPopover({
  anchorElement,
  onClose,
}: {
  anchorElement: HTMLElement | null;
  onClose: () => void;
}) {
  const strings = useStrings(deviceStrings);
  const router = useRouter();
  const queryClient = useQueryClient();
  const enabled = useConnectStore((s) => s.enabled);
  const status = useConnectStore((s) => s.status);
  const error = useConnectStore((s) => s.error);
  const deviceId = useConnectStore((s) => s.deviceId);
  const deviceName = useConnectStore((s) => s.deviceName);
  const activeDeviceId = useConnectStore((s) => s.activeDeviceId);
  const devices = useConnectStore((s) => s.devices);
  const playback = useConnectStore((s) => s.playback);
  const transferringToId = useConnectStore((s) => s.transferringToId);
  const actions = useConnectStore((s) => s.actions);
  const setEnabled = useConnectStore((s) => s.setEnabled);

  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const partyActive = usePartyStore((s) => s.active);
  const partyCode = usePartyStore((s) => s.code);
  const partyName = usePartyStore((s) => s.name);
  const partyIsHost = usePartyStore((s) => s.isHost);
  const partyMembersCount = usePartyStore((s) => s.members.length);

  const panelRef = useRef<HTMLDivElement>(null);
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(deviceName);
  const [joinCode, setJoinCode] = useState("");
  const [startingJam, setStartingJam] = useState(false);
  const [leavingJam, setLeavingJam] = useState(false);
  const [pendingJamTransfer, setPendingJamTransfer] = useState<ConnectDevice | null>(null);
  const [leavingForTransfer, setLeavingForTransfer] = useState(false);

  useDialogFocus(true, panelRef, onClose);

  // Measure and anchor above the opening trigger on wide viewports (re-aligns on resize).
  useLayoutEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const position = () => {
      if (window.innerWidth < 640) {
        el.style.left = "";
        el.style.top = "";
        return;
      }
      const { width, height } = el.getBoundingClientRect();
      const pad = 12;
      const rect =
        anchorElement && anchorElement.isConnected
          ? anchorElement.getBoundingClientRect()
          : null;
      const hasVisibleAnchor = Boolean(rect && (rect.width > 0 || rect.height > 0));
      const left = hasVisibleAnchor && rect
        ? Math.max(pad, Math.min(rect.right - width, window.innerWidth - width - pad))
        : Math.max(pad, window.innerWidth - width - pad);
      const preferredTop =
        hasVisibleAnchor && rect
          ? rect.top - height - 10
          : window.innerHeight - height - 96;
      const top =
        preferredTop >= pad
          ? preferredTop
          : hasVisibleAnchor && rect
            ? Math.max(pad, Math.min(rect.bottom + 8, window.innerHeight - height - pad))
            : pad;
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
    };
    position();
    window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  }, [anchorElement, devices.length, error, editingName, partyActive]);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (anchorElement?.contains(target)) return;
      onClose();
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [onClose, anchorElement]);

  if (typeof document === "undefined") return null;

  const selfDevice = devices.find((d) => d.device_id === deviceId) ?? null;
  const activeDevice =
    devices.find((d) => d.device_id === activeDeviceId) ?? selfDevice;
  const otherDevices = devices.filter((d) => d.device_id !== activeDevice?.device_id);
  const controllingRemote = isControllingRemoteDevice({
    enabled,
    status,
    activeDeviceId,
    deviceId,
  });

  const executeTransfer = async (target: ConnectDevice) => {
    if (!actions) {
      toast.error(deviceStrings.notConnected);
      return;
    }
    try {
      await actions.transferTo(target.device_id);
      toast.success(deviceStrings.moved(target.name));
    } catch (cause) {
      toast.error(deviceStrings.moveFailed(userMessage(cause)));
    }
  };

  const handleSelectDevice = (target: ConnectDevice) => {
    if (target.device_id === activeDeviceId) return;
    if (!target.capabilities.can_play_audio) {
      toast.error(deviceStrings.cannotPlay(target.name));
      return;
    }
    if (partyActive && target.device_id !== deviceId) {
      setPendingJamTransfer(target);
      return;
    }
    void executeTransfer(target);
  };

  const confirmLeaveJamAndTransfer = async () => {
    const target = pendingJamTransfer;
    if (!target || !partyCode) return;
    setLeavingForTransfer(true);
    try {
      await exitPartySession(partyCode, partyIsHost ? "end" : "leave", { queryClient });
      setPendingJamTransfer(null);
      await executeTransfer(target);
    } catch (cause) {
      toast.error(deviceStrings.leaveBeforeMoveFailed(userMessage(cause)));
    } finally {
      setLeavingForTransfer(false);
    }
  };

  const handleLeaveJam = async () => {
    if (!partyCode || leavingJam) return;
    setLeavingJam(true);
    try {
      await exitPartySession(partyCode, "leave", { queryClient });
      onClose();
    } catch (cause) {
      toast.error(deviceStrings.leaveJamFailed(userMessage(cause)));
    } finally {
      setLeavingJam(false);
    }
  };

  const handleRename = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = draftName.trim();
    if (!trimmed) return;
    try {
      if (actions) await actions.renameDevice(trimmed);
      else useConnectStore.getState().setDeviceNameLocal(trimmed);
      setEditingName(false);
      toast.success(deviceStrings.nameSaved);
    } catch (cause) {
      toast.error(userMessage(cause));
    }
  };

  const handleStartJam = async () => {
    setStartingJam(true);
    try {
      const party = await api.createParty(undefined, usePlayerStore.getState().partyStartSnapshot());
      try {
        usePlayerStore.getState().adoptPartyQueue(
          party.tracks.map((entry) => entry.deezer_id),
          party.tracks.map((entry) => entry.id),
        );
      } finally {
        usePartyStore.getState().setActiveCode(party.code);
        usePartyStore.getState().applyPartyState(party);
        onClose();
        router.push(`/party/${party.code}`);
      }
    } catch (cause) {
      toast.error(partyStrings.startFailed(userMessage(cause)));
    } finally {
      setStartingJam(false);
    }
  };

  const handleJoinJam = (event: FormEvent) => {
    event.preventDefault();
    const cleaned = joinCode.trim().toUpperCase();
    if (!cleaned) return;
    onClose();
    router.push(`/party/${encodeURIComponent(cleaned)}`);
  };

  return createPortal(
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 z-[125] bg-black/50 sm:hidden"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={strings.title}
        data-testid="device-selector-popover"
        className="pop-in scroll-area fixed inset-x-0 bottom-0 z-[130] flex max-h-[82dvh] flex-col overflow-y-auto rounded-t-[var(--radius-panel)] border border-hairline bg-panel p-4 shadow-[0_24px_60px_rgb(0_0_0/0.65)] sm:inset-auto sm:w-[22.5rem] sm:rounded-[var(--radius-panel)]"
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-extrabold tracking-tight text-foreground">
              {strings.heading}
            </h2>
            <p className="label-mono mt-0.5 text-[10px]">
              {status === "connected"
                ? strings.online(devices.length)
                : status === "connecting"
                  ? strings.connecting
                  : status === "reconnecting"
                    ? strings.reconnecting
                    : status === "disabled"
                      ? strings.disabled
                      : strings.connectionError}
            </p>
          </div>
          <button
            data-dialog-autofocus
            type="button"
            onClick={onClose}
            aria-label={strings.close}
            className="action-icon h-9 w-9"
          >
            <CloseIcon width={18} height={18} />
          </button>
        </div>

        {(status === "error" || status === "reconnecting") && error && (
          <div role="alert" className="error-panel mb-3 space-y-2 p-3 text-xs">
            <p>{error}</p>
            {actions && (
              <button
                type="button"
                onClick={actions.reconnect}
                className="action-secondary min-h-8 gap-1.5 px-3 text-xs"
              >
                <RefreshIcon width={14} height={14} />
                {strings.reconnect}
              </button>
            )}
          </div>
        )}

        {/* Active device card */}
        {enabled && activeDevice && (
          <div className="mb-3 rounded-[var(--radius-card)] border border-accent/30 bg-[color-mix(in_srgb,var(--accent)_10%,var(--background))] p-3">
            <div className="flex items-center gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-accent/15 text-accent">
                <DeviceTypeIcon type={activeDevice.device_type} width={20} height={20} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="label-mono flex items-center gap-1.5 text-[10px] text-accent">
                  <EqualizerBars height={10} isPlaying={isPlaying && status === "connected"} />
                  <span>{status !== "connected" ? strings.lastConnected : activeDevice.device_id === deviceId ? strings.currentDevice : strings.playingOn}</span>
                </p>
                <p className="mt-0.5 truncate text-sm font-bold text-foreground">
                  {activeDevice.name}
                </p>
                <p className="text-[11px] text-muted">
                  {deviceTypeLabel(activeDevice.device_type)}
                  {activeDevice.party_code ? strings.inJam(activeDevice.party_code) : ""}
                </p>
              </div>
              {activeDevice.device_id === deviceId && (
                <CheckIcon width={18} height={18} className="shrink-0 text-accent" aria-hidden="true" />
              )}
            </div>
            {controllingRemote && !activeDevice.capabilities.can_control_volume && (
              <p className="mt-2 border-t border-hairline pt-2 text-[11px] text-muted">
                {strings.volumeOnTarget}
              </p>
            )}
          </div>
        )}

        {/* Async Connect continuity: resume server-persisted session when no device is currently active */}
        {enabled &&
          activeDeviceId === null &&
          playback &&
          playback.queue.length > 0 &&
          playback.current_index >= 0 &&
          playback.current_index < playback.queue.length && (
            <div className="mb-4 rounded-[var(--radius-card)] border border-accent/35 bg-accent/10 p-3">
              <p className="label-mono text-[10px] text-accent">{strings.lastSession}</p>
              <p className="mt-1 truncate text-sm font-semibold text-foreground">
                {playback.queue[playback.current_index].title}
              </p>
              <p className="truncate text-xs text-muted">
                {playback.queue[playback.current_index].artist} · {strings.tracks(playback.queue.length)}
              </p>
              <button
                type="button"
                onClick={() => {
                  usePlayerStore.getState().activateConnectPlayback({ ...playback, is_playing: true });
                  onClose();
                }}
                className="action-primary mt-2.5 min-h-9 w-full justify-center text-xs"
              >
                {strings.resumeHere}
              </button>
            </div>
          )}

        {/* Other connected devices */}
        {enabled && (
          <div className="mb-4">
            <p className="label-mono mb-2 text-[10px]">{strings.chooseOther}</p>
            {otherDevices.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border px-3 py-3 text-xs leading-relaxed text-muted">
                {strings.noOthers}
              </p>
            ) : (
              <ul className="flex flex-col gap-1">
                {otherDevices.map((device) => {
                  const isSelf = device.device_id === deviceId;
                  const busy = transferringToId === device.device_id;
                  return (
                    <li key={device.device_id}>
                      <button
                        type="button"
                        disabled={status !== "connected" || Boolean(transferringToId) || !device.capabilities.can_play_audio}
                        onClick={() => handleSelectDevice(device)}
                        className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-foreground/[0.07] disabled:opacity-50"
                      >
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-foreground/[0.06] text-muted">
                          {busy ? (
                            <SpinnerIcon width={16} height={16} className="animate-spin text-accent" />
                          ) : (
                            <DeviceTypeIcon type={device.device_type} width={18} height={18} />
                          )}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-foreground">
                            {device.name}
                          </span>
                          <span className="block truncate text-[11px] text-muted">
                            {isSelf ? strings.thisDevice : deviceTypeLabel(device.device_type)}
                            {device.party_code ? strings.inJam(device.party_code) : ""}
                            {!device.capabilities.can_play_audio ? strings.remoteOnly : ""}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}

        {/* Collaborative Jam section */}
        <div className="border-t border-hairline pt-3">
          <p className="label-mono mb-2 text-[10px]">{strings.listenTogether}</p>
          {partyActive && partyCode ? (
            <div className="space-y-2 rounded-lg border border-accent/25 bg-accent/10 px-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-foreground">{partyName || partyCode}</p>
                <p className="text-[11px] text-muted">
                  {strings.code(partyCode)} · {strings.people(partyMembersCount)}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    router.push(`/party/${encodeURIComponent(partyCode)}`);
                  }}
                  className="action-primary min-h-9 flex-1 px-3 text-xs"
                >
                  {strings.openJam}
                </button>
                <button
                  type="button"
                  disabled={leavingJam}
                  onClick={() => void handleLeaveJam()}
                  className="action-secondary min-h-9 px-3 text-xs"
                >
                  {leavingJam ? strings.leaving : strings.leave}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <button
                type="button"
                disabled={startingJam}
                onClick={() => void handleStartJam()}
                className="action-secondary min-h-9 w-full justify-center text-xs"
              >
                <UsersIcon width={15} height={15} />
                {startingJam ? strings.startingJam : strings.startJam}
              </button>
              <form onSubmit={handleJoinJam} className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value)}
                  placeholder={strings.enterCodeHint}
                  aria-label={strings.enterCode}
                  maxLength={16}
                  className="field-input min-h-9 flex-1 px-3 py-1.5 font-mono text-xs uppercase"
                />
                <button
                  type="submit"
                  disabled={!joinCode.trim()}
                  className="action-secondary min-h-9 px-3 text-xs"
                >
                  {strings.join}
                </button>
              </form>
            </div>
          )}
        </div>

        {/* Device name + Connect mode switch */}
        <div className="mt-3 space-y-2.5 border-t border-hairline pt-3">
          {editingName ? (
            <form onSubmit={(e) => void handleRename(e)} className="flex items-center gap-1.5">
              <input
                type="text"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                maxLength={60}
                autoFocus
                aria-label={strings.nameLabel}
                className="field-input min-h-9 flex-1 px-3 py-1.5 text-xs"
              />
              <button type="submit" disabled={!draftName.trim()} className="action-primary min-h-9 px-3 text-xs">
                {strings.ok}
              </button>
              <button type="button" onClick={() => setEditingName(false)} className="action-icon h-9 w-9">
                <CloseIcon width={15} height={15} />
              </button>
            </form>
          ) : (
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="min-w-0 truncate text-muted">
                {strings.thisDeviceBefore}<strong className="text-foreground">{deviceName}</strong>
              </span>
              <button
                type="button"
                onClick={() => {
                  setDraftName(deviceName);
                  setEditingName(true);
                }}
                aria-label={strings.rename}
                className="action-icon h-8 w-8"
              >
                <EditIcon width={14} height={14} />
              </button>
            </div>
          )}

          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="text-muted">{strings.multiDevice}</span>
            <Switch label={strings.multiDevice} checked={enabled} onChange={setEnabled} />
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={pendingJamTransfer !== null}
        title={
          pendingJamTransfer
            ? strings.leaveAndSwitchTitle(pendingJamTransfer.name)
            : strings.switchTitle
        }
        confirmLabel={strings.switchDevice}
        cancelLabel={strings.cancel}
        busy={leavingForTransfer}
        onCancel={() => setPendingJamTransfer(null)}
        onConfirm={() => void confirmLeaveJamAndTransfer()}
      >
        {partyIsHost ? strings.switchEndsJam : strings.switchLeavesJam}
      </ConfirmDialog>
    </>,
    document.body,
  );
}
