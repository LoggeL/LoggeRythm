"use client";

import Modal from "@/components/Modal";
import { useUiModalsStore } from "@/store/uiModals";
import { useStrings } from "@/hooks/useStrings";
import { keyboardShortcutsStrings } from "./keyboardShortcutsStrings";

interface ShortcutItem {
  keys: string[];
  label: string;
}

function shortcutGroups(s: typeof keyboardShortcutsStrings): { title: string; items: ShortcutItem[] }[] {
  const { playback, views, search } = s;
  return [
    {
      title: playback.title,
      items: [
        { keys: [s.spaceBar], label: playback.playPause },
        { keys: ["Shift", "N"], label: playback.next },
        { keys: ["Shift", "P"], label: playback.previous },
        { keys: ["←", "→"], label: playback.seek },
        { keys: ["0", "–", "9"], label: playback.jump },
        { keys: ["↑", "↓"], label: playback.volume },
        { keys: ["M"], label: playback.mute },
        { keys: ["S"], label: playback.shuffle },
        { keys: ["R"], label: playback.repeat },
      ],
    },
    {
      title: views.title,
      items: [
        { keys: ["L"], label: views.like },
        { keys: ["A"], label: views.addToPlaylist },
        { keys: ["Q"], label: views.queue },
        { keys: ["T"], label: views.lyrics },
        { keys: ["F"], label: views.fullscreen },
        { keys: ["V"], label: views.visualizer },
        { keys: ["C"], label: views.partyMode },
        { keys: ["D"], label: views.devices },
      ],
    },
    {
      title: search.title,
      items: [
        { keys: ["⌘", "K"], label: search.palette },
        { keys: [">"], label: search.commandsOnly },
        { keys: ["Shift", "↵"], label: search.playNext },
        { keys: ["Alt", "↵"], label: search.queue },
        { keys: ["/"], label: search.focus },
        { keys: ["?"], label: search.overview },
      ],
    },
  ];
}

const KBD =
  "inline-grid min-h-[22px] min-w-[24px] place-items-center rounded-[5px] border border-border bg-foreground/[0.05] px-1.5 font-mono text-[11px] font-medium leading-none text-foreground";

export default function KeyboardShortcutsModal() {
  const s = useStrings(keyboardShortcutsStrings);
  const open = useUiModalsStore((s) => s.shortcutsOpen);
  const setOpen = useUiModalsStore((s) => s.setShortcutsOpen);

  if (!open) return null;

  return (
    <Modal
      open={open}
      size="md"
      onClose={() => setOpen(false)}
      title={s.title}
      description={s.description}
      footer={
        <button data-dialog-autofocus type="button" onClick={() => setOpen(false)} className="action-secondary">
          {s.close}
        </button>
      }
    >
      <div className="space-y-6">
        {shortcutGroups(s).map((group) => (
          <section key={group.title} aria-label={group.title}>
            <h3 className="label-mono mb-2 border-b border-hairline pb-1.5">{group.title}</h3>
            <dl className="divide-y divide-hairline">
              {group.items.map((item) => (
                <div key={item.label} className="flex items-center justify-between gap-4 py-2 text-sm">
                  <dt className="min-w-0 text-muted">{item.label}</dt>
                  <dd className="flex shrink-0 items-center gap-1">
                    {item.keys.map((token, idx) => (
                      <kbd key={`${token}-${idx}`} className={KBD}>
                        {token}
                      </kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
