"use client";

import { useEffect, useState } from "react";
import PartView, { type Part } from "@/components/Part";
import {
  addToPlaylistPart,
  audioEffectsPart,
  deviceSelectorPart,
  nowPlayingPart,
  palettePart,
  saveAsPlaylistPart,
  shortcutsPart,
} from "@/components/shell/parts";
import { useAddToPlaylistStore } from "@/store/addToPlaylist";
import { useConnectStore } from "@/store/connect";
import { useSaveAsPlaylistStore } from "@/store/saveAsPlaylist";
import { useUiModalsStore } from "@/store/uiModals";

const PRELOAD_AFTER_MS = 2_000;

/** Fetches the parts once the page has settled, so opening one does not wait. */
function usePreloadedParts(parts: readonly Pick<Part<never>, "label" | "load">[]): void {
  useEffect(() => {
    const timer = window.setTimeout(() => {
      for (const { label, load } of parts) {
        // Nobody asked for it yet. Opening it tries again and shows the error.
        load().catch((cause: unknown) => console.error(`[part] preloading ${label} failed`, cause));
      }
    }, PRELOAD_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [parts]);
}

/** A dialog that renders nothing while closed and keeps its state after the first use. */
function Overlay({ part, open, onDismiss }: { part: Part<object>; open: boolean; onDismiss: () => void }) {
  const [used, setUsed] = useState(open);
  if (open && !used) setUsed(true);
  if (!used || (!open && !part.component)) return null;
  return <PartView part={part} onDismiss={onDismiss}>{(Dialog) => <Dialog />}</PartView>;
}

const PLAYER_PARTS = [nowPlayingPart, audioEffectsPart, shortcutsPart];

/** Overlays that also work without a connection. */
export function PlayerOverlays() {
  usePreloadedParts(PLAYER_PARTS);
  const effectsOpen = useUiModalsStore((s) => s.audioEffectsOpen);
  const setEffectsOpen = useUiModalsStore((s) => s.setAudioEffectsOpen);
  const shortcutsOpen = useUiModalsStore((s) => s.shortcutsOpen);
  const setShortcutsOpen = useUiModalsStore((s) => s.setShortcutsOpen);
  return (
    <>
      <Overlay part={audioEffectsPart} open={effectsOpen} onDismiss={() => setEffectsOpen(false)} />
      <Overlay part={shortcutsPart} open={shortcutsOpen} onDismiss={() => setShortcutsOpen(false)} />
    </>
  );
}

function CommandPalette() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((value) => !value);
      }
    }
    function onOpenEvent() { setOpen(true); }
    window.addEventListener("keydown", onKey);
    window.addEventListener("open-command-palette", onOpenEvent);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("open-command-palette", onOpenEvent);
    };
  }, []);
  if (!open) return null;
  const close = () => setOpen(false);
  return <PartView part={palettePart} onDismiss={close}>{(PaletteDialog) => <PaletteDialog onClose={close} />}</PartView>;
}

const WORKSPACE_PARTS = [palettePart, deviceSelectorPart, addToPlaylistPart, saveAsPlaylistPart];

/** Overlays that need the signed-in workspace. */
export function WorkspaceOverlays() {
  usePreloadedParts(WORKSPACE_PARTS);
  const devicesOpen = useConnectStore((s) => s.selectorOpen);
  const setDevicesOpen = useConnectStore((s) => s.setSelectorOpen);
  const adding = useAddToPlaylistStore((s) => s.track !== null);
  const closeAdding = useAddToPlaylistStore((s) => s.close);
  const saving = useSaveAsPlaylistStore((s) => s.draft !== null);
  const closeSaving = useSaveAsPlaylistStore((s) => s.close);
  return (
    <>
      <CommandPalette />
      <Overlay part={addToPlaylistPart} open={adding} onDismiss={closeAdding} />
      <Overlay part={saveAsPlaylistPart} open={saving} onDismiss={closeSaving} />
      <Overlay part={deviceSelectorPart} open={devicesOpen} onDismiss={() => setDevicesOpen(false)} />
    </>
  );
}
