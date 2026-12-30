/**
 * Image loading for the exhibition. Every cover and portrait goes through the
 * authenticated artwork proxy; failures are collected by URL and surfaced in the
 * Werkschild footnotes and the Finissage note — never replaced silently.
 */
import type { WrappedExhibition } from "./contract";
import { exhibitionErrorStrings } from "./exhibitionErrorStrings";
import type { ImageBank } from "./scene";

export function artworkProxyUrl(url: string): string {
  if (typeof url !== "string" || url.trim().length === 0) {
    throw new Error("Exhibition: an image URL must not be empty.");
  }
  return `/api/me/stats/wrapped/artwork?url=${encodeURIComponent(url.trim())}`;
}

/** Every image URL any painter may draw. */
export function collectImageUrls(data: WrappedExhibition): string[] {
  const urls = new Set<string>();
  const addTrack = (index: number | null | undefined) => {
    if (index === null || index === undefined) return;
    const cover = data.tracks[index].cover;
    if (cover) urls.add(cover);
  };
  addTrack(data.erster_ton.first.track);
  data.pigment?.tiles.forEach((tile) => addTrack(tile.track));
  data.palette.pigments.forEach((p) => addTrack(p.top_cover_track));
  data.months.forEach((m) => addTrack(m.top[0]?.track));
  data.die_fuenf?.entries.forEach((e) => addTrack(e.track));
  if (data.ohrwurm) addTrack(data.ohrwurm.track);
  if (data.plattenregal?.albums[0].cover) urls.add(data.plattenregal.albums[0].cover);
  data.salon?.artists.forEach((a) => {
    if (a.picture) urls.add(a.picture);
  });
  // The Finissage summary: portraits of the top artists, covers of the top songs.
  data.finissage.summary.top_artists.forEach((a) => {
    if (a.picture) urls.add(a.picture);
  });
  data.finissage.summary.top_tracks.forEach((tr) => addTrack(tr.track));
  return [...urls];
}

class LoadedImageBank implements ImageBank {
  private readonly images: Map<string, CanvasImageSource>;
  private readonly errors: Map<string, string>;
  readonly failures: readonly { url: string; error: string }[];

  constructor(images: Map<string, CanvasImageSource>, errors: Map<string, string>) {
    this.images = images;
    this.errors = errors;
    this.failures = [...errors.entries()].map(([url, error]) => ({ url, error }));
  }

  private closed = false;

  get(url: string): CanvasImageSource | null {
    if (this.closed) throw new Error(`Exhibition: image ${url} requested from a closed scene.`);
    const image = this.images.get(url);
    if (image) return image;
    if (this.errors.has(url)) return null;
    throw new Error(`Exhibition: image ${url} was never requested (collectImageUrls is incomplete).`);
  }

  failure(url: string): string | null {
    if (this.closed) throw new Error(`Exhibition: state of image ${url} requested from a closed scene.`);
    if (this.errors.has(url)) return this.errors.get(url) ?? null;
    if (this.images.has(url)) return null;
    throw new Error(`Exhibition: image ${url} was never requested (collectImageUrls is incomplete).`);
  }

  close(): void {
    this.closed = true;
    for (const image of this.images.values()) {
      if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) image.close();
    }
    this.images.clear();
  }
}

async function loadOne(url: string, signal?: AbortSignal): Promise<CanvasImageSource> {
  const res = await fetch(artworkProxyUrl(url), { credentials: "include", signal });
  if (!res.ok) {
    const body = await res.text();
    let detail = body.slice(0, 160);
    try {
      const parsed = JSON.parse(body) as { detail?: unknown };
      if (typeof parsed.detail === "string") detail = parsed.detail;
    } catch {
      // Not JSON: the raw body excerpt above is the detail.
    }
    throw new Error(`HTTP ${res.status}${detail ? ` – ${detail}` : ""}`);
  }
  const type = res.headers.get("content-type") ?? "";
  if (!type.startsWith("image/")) throw new Error(exhibitionErrorStrings.notAnImage(type));
  const blob = await res.blob();
  return createImageBitmap(blob);
}

/** Load every URL; resolves with a bank that knows which ones failed and why. */
export async function loadImageBank(urls: string[], signal?: AbortSignal): Promise<ImageBank> {
  const settled = await Promise.allSettled(urls.map((url) => loadOne(url, signal)));
  const images = new Map<string, CanvasImageSource>();
  const errors = new Map<string, string>();
  settled.forEach((result, i) => {
    if (result.status === "fulfilled") images.set(urls[i], result.value);
    else {
      const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
      errors.set(urls[i], reason);
      console.error(`Hörjahr: Bild nicht ladbar (${urls[i]}): ${reason}`);
    }
  });
  if (signal?.aborted) {
    new LoadedImageBank(images, errors).close();
    throw signal.reason instanceof Error ? signal.reason : new Error("Exhibition: image loading was canceled.");
  }
  return new LoadedImageBank(images, errors);
}

/** Image bank for tests/environments without images: every URL counts as failed with `reason`. */
export function failedImageBank(urls: string[], reason: string): ImageBank {
  return new LoadedImageBank(new Map(), new Map(urls.map((u) => [u, reason])));
}
