"use client";

/**
 * Story posters at p = 1 as object URLs, rendered once per scene and shared by the
 * hero, the Rundgang and the Druckstudio picker. Rendering is queued one poster per
 * task so the page stays responsive; a failed render is reported per exhibit.
 */
import { useEffect, useState } from "react";
import type { ExhibitId } from "@/lib/exhibition/contract";
import { canvasToPng, renderPosterCanvas } from "@/lib/exhibition/poster";
import { defaultOptions, type Scene } from "@/lib/exhibition/scene";

type Entry = Promise<string>;

const caches = new WeakMap<Scene, Map<string, Entry>>();
let queue: Promise<unknown> = Promise.resolve();

function cacheOf(scene: Scene): Map<string, Entry> {
  let cache = caches.get(scene);
  if (!cache) {
    cache = new Map();
    caches.set(scene, cache);
  }
  return cache;
}

const nextTask = () => new Promise<void>((resolve) => window.setTimeout(resolve, 0));

/** Object URL of the default story poster of `id` at `width` px. */
export function storyPosterUrl(scene: Scene, id: ExhibitId, width: number): Promise<string> {
  const cache = cacheOf(scene);
  const key = `${id}@${width}`;
  const existing = cache.get(key);
  if (existing) return existing;
  const job = queue.then(async () => {
    await nextTask();
    const canvas = renderPosterCanvas(scene, id, "story", defaultOptions(scene.data, { mode: "poster" }), width);
    const blob = await canvasToPng(canvas);
    return URL.createObjectURL(blob);
  });
  // Keep the queue going after a failure; the failure itself stays on `job`.
  queue = job.catch(() => undefined);
  cache.set(key, job);
  return job;
}

export type ThumbState = { url: string } | { error: string };

/** Progressive thumbnails for `ids` (state fills as each poster is ready). */
export function useStoryThumbnails(scene: Scene | null, ids: readonly ExhibitId[], width: number): Partial<Record<ExhibitId, ThumbState>> {
  const [state, setState] = useState<{ scene: Scene | null; thumbs: Partial<Record<ExhibitId, ThumbState>> }>({ scene: null, thumbs: {} });
  const idsKey = ids.join(",");

  useEffect(() => {
    if (!scene) return;
    let cancelled = false;
    for (const id of idsKey.split(",").filter(Boolean) as ExhibitId[]) {
      storyPosterUrl(scene, id, width).then(
        (url) => {
          if (!cancelled) setState((prev) => ({ scene, thumbs: { ...(prev.scene === scene ? prev.thumbs : {}), [id]: { url } } }));
        },
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`Hörjahr: Poster ${id} konnte nicht gerendert werden:`, error);
          if (!cancelled) setState((prev) => ({ scene, thumbs: { ...(prev.scene === scene ? prev.thumbs : {}), [id]: { error: message } } }));
        },
      );
    }
    return () => {
      cancelled = true;
    };
  }, [scene, idsKey, width]);

  return state.scene === scene ? state.thumbs : {};
}
