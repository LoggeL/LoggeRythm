"use client";

import Cover from "@/components/ui/Cover";
import { PauseIcon, PlayIcon } from "@/components/icons";
import { browseStrings } from "@/components/browse/browseStrings";
import { useStrings } from "@/hooks/useStrings";
import { formatTime } from "@/lib/format";
import { currentTrack, usePlayerStore } from "@/store/player";

type QuickTileProps = {
  trackId: string;
  title: string;
  subtitle: string;
  cover?: string | null;
  onPlay: () => void;
};

export default function QuickTile({ trackId, title, subtitle, cover, onPlay }: QuickTileProps) {
  const s = useStrings(browseStrings);
  // Only a paused local track needs a timestamp. Playing tiles never subscribe to clock ticks.
  function playback(state: ReturnType<typeof usePlayerStore.getState>) {
    if (state.partyBridge || state.remoteBridge || state.karaokeAudioOwned || currentTrack(state)?.id !== trackId) return null;
    return state.isPlaying ? "playing" : Math.floor(state.currentTime);
  }

  const active = usePlayerStore(playback);
  const playing = active === "playing";
  const time = typeof active === "number" && active > 0 ? formatTime(active) : null;
  const label = playing ? s.pause(title, subtitle) : time ? s.resume(title, subtitle, time) : s.play(title, subtitle);
  const status = playing ? s.playing : time ? s.from(time) : null;
  const Icon = playing ? PauseIcon : PlayIcon;

  function activate() {
    // Recheck on click because playback can move to another track while the tile is focused.
    const state = usePlayerStore.getState();
    if (playback(state) !== null) state.toggle();
    else onPlay();
  }

  return (
    <button
      type="button"
      onClick={activate}
      aria-label={label}
      className="group press flex h-12 min-w-0 items-center gap-3 overflow-hidden min-[360px]:h-14 rounded-[var(--radius-art)] border border-hairline bg-foreground/[0.04] pr-2 text-left hover:border-foreground/20 hover:bg-foreground/[0.09] sm:h-16 sm:pr-3"
    >
      <Cover src={cover} className="size-12 min-[360px]:size-14 sm:size-16" />
      <span className="min-w-0 flex-1">
        <span className={`font-display text-[13px] font-bold leading-snug tracking-tight sm:text-[15px] ${status ? "block truncate" : "line-clamp-2 wrap-anywhere sm:line-clamp-1"}`}>{title}</span>
        <span className={`items-center gap-1.5 text-xs text-muted max-[359px]:flex sm:flex ${status ? "flex" : "hidden"}`}>
          {status && <span className="shrink-0 font-medium tabular-nums text-accent">{status}</span>}
          <span className="hidden truncate max-[359px]:block sm:block">{status && <span aria-hidden="true">· </span>}{subtitle}</span>
        </span>
      </span>
      <span aria-hidden="true" className={`play-fab hidden h-10 w-10 transition-opacity sm:grid ${status ? "" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"}`}>
        <Icon width={18} height={18} />
      </span>
    </button>
  );
}
