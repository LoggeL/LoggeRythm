"use client";

import { uiStrings } from "@/components/ui/uiStrings";
import { useStrings } from "@/hooks/useStrings";

/** Accessible on/off switch. The whole 44px-high label is the hit target. */
export default function Switch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Accessible name; the visible text shows the current state. */
  label: string;
  disabled?: boolean;
}) {
  const s = useStrings(uiStrings);
  return (
    <label className={`relative inline-flex min-h-11 shrink-0 items-center gap-3 text-sm text-muted ${disabled ? "opacity-50" : "cursor-pointer"}`}>
      <span aria-hidden="true" className="min-w-8 text-right">{checked ? s.on : s.off}</span>
      <input
        type="checkbox"
        role="switch"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden="true"
        className="relative h-6 w-11 shrink-0 rounded-full bg-white/15 transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-foreground after:transition-transform peer-checked:bg-accent peer-checked:after:translate-x-5 peer-checked:after:bg-on-accent peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent-soft motion-reduce:transition-none motion-reduce:after:transition-none"
      />
    </label>
  );
}
