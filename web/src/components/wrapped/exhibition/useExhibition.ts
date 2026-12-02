"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import type { WrappedExhibition, WrappedYears } from "@/lib/exhibition/contract";
import { collectImageUrls, loadImageBank } from "@/lib/exhibition/images";
import { readFontFamilies, type FontFamilies, type Scene } from "@/lib/exhibition/scene";
import { releaseScenePosters } from "./thumbnails";

/** The browser's IANA time zone; the exhibition is computed in it. */
export function localTimeZone(): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!tz) throw new Error("Hörjahr: Der Browser nennt keine Zeitzone (Intl.DateTimeFormat).");
  return tz;
}

function noRetryOnClientError(failureCount: number, error: Error): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  // A decoded 200 that broke the contract will not heal by retrying.
  if (error instanceof ApiError && error.status === 200) return false;
  return failureCount < 2;
}

export function useWrappedYears(tz: string, enabled: boolean) {
  return useQuery<WrappedYears, Error>({
    queryKey: ["stats-wrapped-years", tz],
    queryFn: () => api.statsWrappedYears(tz),
    enabled,
    staleTime: 10 * 60_000,
    retry: noRetryOnClientError,
  });
}

export function useWrappedExhibition(year: number, tz: string, enabled: boolean) {
  return useQuery<WrappedExhibition, Error>({
    queryKey: ["stats-wrapped-exhibition", year, tz],
    queryFn: () => api.statsWrappedExhibition(year, tz),
    enabled,
    staleTime: 5 * 60_000,
    retry: noRetryOnClientError,
  });
}

/** Weights/stretches the painters use; each must be loaded before a canvas draws text. */
function fontLoads(f: FontFamilies): string[] {
  return [
    `300 100px ${f.display}`,
    `condensed 300 100px ${f.display}`,
    `700 100px ${f.display}`,
    `400 40px ${f.sans}`,
    `500 40px ${f.sans}`,
    `400 30px ${f.mono}`,
    `500 30px ${f.mono}`,
  ];
}

async function loadFonts(f: FontFamilies): Promise<void> {
  const results = await Promise.all(fontLoads(f).map((spec) => document.fonts.load(spec, "Hörjahr 0123456789")));
  results.forEach((faces, i) => {
    if (faces.length === 0) throw new Error(`Hörjahr: Schrift „${fontLoads(f)[i]}“ konnte nicht geladen werden.`);
  });
  await document.fonts.ready;
}

interface SceneState {
  data: WrappedExhibition | null;
  attempt: number;
  scene: Scene | null;
  error: Error | null;
}

/**
 * Fonts + every cover/portrait, decoded once per payload. Image failures are part of
 * the scene (shown as „COVER FEHLT“ and in the footnotes); a font failure is an error.
 */
function releaseScene(scene: Scene): void {
  releaseScenePosters(scene);
  scene.images.close();
}

export function useExhibitionScene(data: WrappedExhibition | undefined, attempt: number): { scene: Scene | null; error: Error | null } {
  const [state, setState] = useState<SceneState>({ data: null, attempt: -1, scene: null, error: null });

  useEffect(() => {
    if (!data) return;
    const controller = new AbortController();
    let cancelled = false;
    let built: Scene | null = null;
    (async () => {
      const fonts = readFontFamilies();
      await loadFonts(fonts);
      const images = await loadImageBank(collectImageUrls(data), controller.signal);
      return { data, images, fonts } satisfies Scene;
    })().then(
      (scene) => {
        if (cancelled) {
          releaseScene(scene);
          return;
        }
        built = scene;
        setState({ data, attempt, scene, error: null });
      },
      (error: unknown) => {
        if (cancelled) return;
        const err = error instanceof Error ? error : new Error(String(error));
        console.error("Hörjahr: Ausstellung konnte nicht vorbereitet werden:", err);
        setState({ data, attempt, scene: null, error: err });
      },
    );
    return () => {
      cancelled = true;
      controller.abort(new Error("Hörjahr: Bildladen abgebrochen (Seite verlassen)."));
      // The scene is replaced (year switch, retry) or the page is left: free its bitmaps and poster URLs.
      if (built) releaseScene(built);
    };
  }, [data, attempt]);

  if (!data || state.data !== data || state.attempt !== attempt) return { scene: null, error: null };
  return { scene: state.scene, error: state.error };
}

function subscribeMedia(query: string) {
  return (callback: () => void) => {
    const mq = window.matchMedia(query);
    mq.addEventListener("change", callback);
    return () => mq.removeEventListener("change", callback);
  };
}

export function useMediaQuery(query: string, serverValue = false): boolean {
  const subscribe = useMemo(() => subscribeMedia(query), [query]);
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}

export function usePrefersReducedMotion(): boolean {
  return useMediaQuery("(prefers-reduced-motion: reduce)");
}
