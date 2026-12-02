/** Painter interface and copy helpers shared by all exhibits. */
import type { ExhibitId } from "../contract";
import type { Ctx } from "../draw";
import type { ExhibitCopy } from "../layout";
import type { PaintEnv } from "../scene";
import { EXHIBIT_TITLES, t } from "../strings";
import { exhibitNo } from "../format";
import { displayNumber } from "../timeline";

export interface Hit {
  key: string;
  lines: string[];
  x: number;
  y: number;
}

export interface Painter {
  copy(env: PaintEnv): ExhibitCopy;
  /** Draw the art for linear progress p ∈ [0,1]. */
  paint(ctx: Ctx, env: PaintEnv, p: number): void;
  /** Web interaction: what lies under (x, y) in frame pixels. */
  hit?(env: PaintEnv, x: number, y: number): Hit | null;
  /** Keeps animating after p = 1 (Der Fluss flow lines). */
  ambient?: boolean;
  /** Story-only CSS tilt after p = 1 (Tempo-Relief). */
  tilt?: boolean;
  /** Gold passe-partout (Ohrwurm). */
  goldFrame?: boolean;
}

export function baseCopy(
  id: ExhibitId,
): Pick<ExhibitCopy, "id" | "werkTitle" | "eyebrow" | "display" | "title" | "subtitle" | "lead" | "notes" | "legend" | "footnotes" | "windows"> {
  return {
    id,
    werkTitle: EXHIBIT_TITLES[id],
    eyebrow: null,
    display: null,
    title: null,
    subtitle: null,
    lead: null,
    notes: [],
    legend: null,
    footnotes: [],
    windows: {},
  };
}

/** „Bild 04, Bohrkern: …“ — numbered by the shown walk ({@link displayNumber}). */
export function altText(id: ExhibitId, parts: (string | null | undefined)[]): string {
  return t("alt.exhibit", {
    nn: exhibitNo(displayNumber(id)),
    title: EXHIBIT_TITLES[id],
    text: parts.filter((p): p is string => Boolean(p && p.trim())).join(" "),
  });
}

/** Payload of an available exhibit; throws if the server sent none. */
export function need<T>(value: T | null, id: ExhibitId): T {
  if (value === null) throw new Error(`Hörjahr: Exponat ${id} wird gemalt, hat aber keine Daten (nicht verfügbar).`);
  return value;
}

/** Footnote listing failed images among `items` (track/album titles). */
export function imageFailureFootnote(env: PaintEnv, items: { url: string | null; label: string }[]): string | null {
  if (env.opts.abstrakt) return null;
  const failed = items.filter((item) => item.url === null || env.scene.images.failure(item.url) !== null);
  if (failed.length === 0) return null;
  const labels = [...new Set(failed.map((f) => f.label))];
  return t("werk.footCovers", { titles: labels.slice(0, 3).join(", ").toUpperCase() + (labels.length > 3 ? " …" : "") });
}

/** Distance helper for hit tests. */
export function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

export function inRect(x: number, y: number, r: { x: number; y: number; w: number; h: number }): boolean {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}
