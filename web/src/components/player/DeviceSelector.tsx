"use client";

import { useRef } from "react";
import { DevicesIcon, LaptopIcon, PhoneIcon, SpeakerIcon, TabletIcon, TvIcon, UsersIcon } from "@/components/icons";
import { useStrings } from "@/hooks/useStrings";
import { deviceStrings } from "@/components/player/deviceStrings";
import { activeRemoteDevice, shouldShowPlayerBarDeviceSelector, useConnectStore } from "@/store/connect";
import { usePartyStore } from "@/store/party";
import type { DeviceType } from "@/types";

export function DeviceTypeIcon({
  type,
  width = 18,
  height = 18,
  className = "",
}: {
  type: DeviceType;
  width?: number;
  height?: number;
  className?: string;
}) {
  switch (type) {
    case "mobile":
      return <PhoneIcon width={width} height={height} className={className} aria-hidden="true" />;
    case "tablet":
      return <TabletIcon width={width} height={height} className={className} aria-hidden="true" />;
    case "tv":
      return <TvIcon width={width} height={height} className={className} aria-hidden="true" />;
    case "speaker":
      return <SpeakerIcon width={width} height={height} className={className} aria-hidden="true" />;
    case "web":
    case "desktop":
      return <LaptopIcon width={width} height={height} className={className} aria-hidden="true" />;
    default:
      return <DevicesIcon width={width} height={height} className={className} aria-hidden="true" />;
  }
}

/**
 * Spotify-like device selector trigger button for PlayerBar & NowPlaying.
 * Pure button: the popover itself is rendered ONCE globally by
 * `<DeviceSelectorHost />` so responsive triggers (DesktopBar + MiniPlayer +
 * NowPlaying) never portal duplicate dialogs into `document.body`.
 */
export function DeviceSelectorTrigger({
  forceVisible = false,
  compact = false,
  className = "",
}: {
  forceVisible?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const strings = useStrings(deviceStrings);
  const enabled = useConnectStore((s) => s.enabled);
  const status = useConnectStore((s) => s.status);
  const activeDeviceId = useConnectStore((s) => s.activeDeviceId);
  const deviceId = useConnectStore((s) => s.deviceId);
  const devices = useConnectStore((s) => s.devices);
  const selectorOpen = useConnectStore((s) => s.selectorOpen);
  const setSelectorOpen = useConnectStore((s) => s.setSelectorOpen);
  const partyActive = usePartyStore((s) => s.active);

  const buttonRef = useRef<HTMLButtonElement>(null);

  const connectSlice = { enabled, status, activeDeviceId, deviceId, devices };
  const visible = forceVisible || shouldShowPlayerBarDeviceSelector(connectSlice, partyActive);
  const remote = activeRemoteDevice(connectSlice);
  const highlighted = Boolean(remote || partyActive || selectorOpen);

  if (!visible) return null;

  const label = remote
    ? strings.titlePlayingOn(remote.name)
    : partyActive
      ? strings.titleJam
      : status === "connected"
        ? strings.titleConnected(devices.length)
        : strings.title;

  const handleToggle = () => {
    setSelectorOpen(!selectorOpen, buttonRef.current);
  };

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={handleToggle}
      data-testid="device-selector-trigger"
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={selectorOpen}
      aria-pressed={highlighted}
      title={label}
      className={`action-icon relative ${compact ? "h-10 w-10" : "h-9 w-9"} ${
        highlighted ? "text-accent" : ""
      } ${className}`}
    >
      {partyActive && devices.length <= 1 ? (
        <UsersIcon width={18} height={18} />
      ) : (
        <DevicesIcon width={18} height={18} />
      )}
      {status === "connected" && devices.length > 1 && !compact && (
        <span
          aria-hidden="true"
          className="absolute -right-0.5 -top-0.5 grid min-h-4 min-w-4 place-items-center rounded-full bg-accent px-1 font-mono text-[9.5px] font-bold leading-none text-on-accent"
        >
          {devices.length}
        </span>
      )}
      {highlighted && (
        <span
          aria-hidden="true"
          className="absolute bottom-1 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-accent-soft"
        />
      )}
    </button>
  );
}
