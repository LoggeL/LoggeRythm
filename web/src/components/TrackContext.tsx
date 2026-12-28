"use client";

import { useState } from "react";
import type { Track } from "@/types";
import { TrackActionsMenu } from "@/components/TrackMenu";

/**
 * Wraps children with a right-click track context menu. Rendered per track,
 * e.g. for every row of the queue; the menu itself exists only while open.
 */
export default function TrackContext({
  track,
  onRemove,
  removeLabel,
  children,
  className,
  disabled = false,
}: {
  track: Track;
  onRemove?: () => void;
  removeLabel?: string;
  children: React.ReactNode;
  className?: string;
  disabled?: boolean;
}) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  if (disabled) return <div className={className}>{children}</div>;
  return (
    <div
      className={className}
      onContextMenu={(e) => {
        e.preventDefault();
        setPos({ x: e.clientX, y: e.clientY });
      }}
    >
      {children}
      {pos && (
        <TrackActionsMenu
          track={track}
          onRemove={onRemove}
          removeLabel={removeLabel}
          x={pos.x}
          y={pos.y}
          onClose={() => setPos(null)}
        />
      )}
    </div>
  );
}
