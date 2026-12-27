import type { ReactNode } from "react";
import Shelf from "@/components/browse/Shelf";

export type ResultLayout = "shelf" | "grid";

/** Cards as one scrolling row (combined view) or as the full grid (one type). */
export default function ResultCards({
  label,
  layout,
  children,
}: {
  label: string;
  layout: ResultLayout;
  children: ReactNode;
}) {
  if (layout === "shelf") return <Shelf label={label}>{children}</Shelf>;
  return <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 sm:gap-2 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">{children}</div>;
}
