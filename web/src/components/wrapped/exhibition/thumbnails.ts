"use client";

/**
 * Story posters at p = 1 as object URLs, rendered once per scene and language and shared by the
 * hero, the Rundgang and the Druckstudio picker. Rendering is queued one poster per
 * task so the page stays responsive; a failed render is reported per exhibit.
 */
import { useEffect, useState } from "react";
import { useLocale } from "@/hooks/useStrings";
import type { ExhibitId } from "@/lib/exhibition/contract";
import { canvasToPng, renderPosterCanvas } from "@/lib/exhibition/poster";
import { defaultOptions, type Scene } from "@/lib/exhibition/scene";
import { getLocale, type AppLocale } from "@/lib/i18n";

type Entry = Promise<string>;

const caches = new WeakMap<Scene, Map<string, Entry>>();
/** Scenes whose posters were released: their object URLs are revoked and no new ones are made. */
const released = new WeakSet<Scene>();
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
  if (released.has(scene)) throw new Error(`Exhibition: poster ${id} was requested for a released scene.`);
  const cache = cacheOf(scene);
  const locale = getLocale();
  const key = `${id}@${width}@${locale}`;
  const existing = cache.get(key);
  if (existing) return existing;
  const job = queue.then(async () => {
    await nextTask();
    if (released.has(scene)) throw new Error(`Exhibition: poster ${id} is no longer needed (scene replaced).`);
    if (getLocale() !== locale) throw new Error(`Exhibition: poster ${id} is no longer needed (language changed).`);
    const canvas = renderPosterCanvas(scene, id, "story", defaultOptions(scene.data, { mode: "poster" }), width);
    const blob = await canvasToPng(canvas);
    const url = URL.createObjectURL(blob);
    // Released while encoding: nobody will show it.
    if (released.has(scene)) URL.revokeObjectURL(url);
    return url;
  });
  // Keep the queue going after a failure; the failure itself stays on `job`.
  queue = job.catch(() => undefined);
  // A failed render is not cached: the next request (remount) renders again.
  job.catch(() => {
    if (cache.get(key) === job) cache.delete(key);
  });
  cache.set(key, job);
  return job;
}

/**
 * Free every poster of a scene that is being replaced (year switch, retry,
 * page left): revoke its object URLs so the PNGs do not pile up.
 */
export function releaseScenePosters(scene: Scene): void {
  released.add(scene);
  const cache = caches.get(scene);
  caches.delete(scene);
  if (!cache) return;
  for (const job of cache.values()) {
    job.then(
      (url) => URL.revokeObjectURL(url),
      () => undefined, // Already reported to whoever requested it.
    );
  }
}

export type ThumbState = { url: string } | { error: string };

/** Progressive thumbnails for `ids` (state fills as each poster is ready). */
export function useStoryThumbnails(scene: Scene | null, ids: readonly ExhibitId[], width: number): Partial<Record<ExhibitId, ThumbState>> {
  const locale = useLocale();
  const [state, setState] = useState<{ scene: Scene | null; locale: AppLocale; thumbs: Partial<Record<ExhibitId, ThumbState>> }>({ scene: null, locale, thumbs: {} });
  const idsKey = ids.join(",");

  useEffect(() => {
    if (!scene) return;
    let cancelled = false;
    const add = (id: ExhibitId, thumb: ThumbState) =>
      setState((prev) => ({ scene, locale, thumbs: { ...(prev.scene === scene && prev.locale === locale ? prev.thumbs : {}), [id]: thumb } }));
    for (const id of idsKey.split(",").filter(Boolean) as ExhibitId[]) {
      storyPosterUrl(scene, id, width).then(
        (url) => {
          if (!cancelled) add(id, { url });
        },
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`Hörjahr: Poster ${id} konnte nicht gerendert werden:`, error);
          if (!cancelled) add(id, { error: message });
        },
      );
    }
    return () => {
      cancelled = true;
    };
  }, [scene, idsKey, width, locale]);

  return state.scene === scene && state.locale === locale ? state.thumbs : {};
}
