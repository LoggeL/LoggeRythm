import { exhibitionStringsJson } from '../localization/wrappedExhibitionStrings';
import {
  BACKGROUND_FAILURE_CODES,
  boundedDiagnosticText,
} from '../diagnostics/backgroundFailure';
import {
  recordBackgroundDiagnostic,
  loadWrappedExhibitionNative,
  releaseWrappedNative,
  renderWrappedFramesNative,
  shareWrappedPostersNative,
} from '../player/nativeAudioCraft';
import type { RenderOptions } from './exhibitionModel';

/**
 * Typed, strictly decoded access to the native Hörjahr renderer (§6.1). Every native answer is a
 * JSON string; anything unexpected throws with the field that broke. Image failures are not
 * errors of the render (the frame shows „COVER FEHLT“) but are recorded in the durable
 * diagnostics outbox once per URL, never only logged.
 */

export interface ImageFailure {
  url: string;
  error: string;
}

export interface RenderedFrames {
  frames: string[];
  imageFailures: ImageFailure[];
  alt: string;
  finalArt: string | null;
  finalText: string | null;
}

export interface PosterRequest {
  id: string;
  step?: number;
}

function fail(path: string, problem: string): never {
  throw new Error(`Hörjahr native ${path}: ${problem}`);
}

function parseObject(raw: unknown, path: string): Record<string, unknown> {
  if (typeof raw !== 'string') fail(path, `expected a JSON string, got ${typeof raw}`);
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    fail(path, `not JSON (${error instanceof Error ? error.message : String(error)})`);
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(path, 'expected an object');
  return value as Record<string, unknown>;
}

function fileUri(value: unknown, path: string): string {
  if (typeof value !== 'string' || !value.startsWith('file:///')) fail(path, `expected a file:// URI, got ${String(value)}`);
  return value;
}

function decodeFailures(value: unknown, path: string): ImageFailure[] {
  if (!Array.isArray(value)) fail(path, 'expected an array');
  return value.map((entry: unknown, i) => {
    if (entry === null || typeof entry !== 'object') fail(`${path}[${i}]`, 'expected an object');
    const { url, error } = entry as Record<string, unknown>;
    if (typeof url !== 'string' || url.length === 0) fail(`${path}[${i}].url`, 'expected a non-empty string');
    if (typeof error !== 'string' || error.length === 0) fail(`${path}[${i}].error`, 'expected a non-empty string');
    return { url, error };
  });
}

export function decodeRenderedFrames(raw: unknown): RenderedFrames {
  const o = parseObject(raw, 'wrappedRenderFrames');
  const keys = Object.keys(o).sort().join(',');
  if (keys !== 'alt,finalArt,finalText,frames,imageFailures') fail('wrappedRenderFrames', `unexpected keys ${keys}`);
  if (!Array.isArray(o.frames) || o.frames.length === 0) fail('wrappedRenderFrames.frames', 'expected a non-empty array');
  const frames = o.frames.map((frame: unknown, i) => fileUri(frame, `wrappedRenderFrames.frames[${i}]`));
  if (typeof o.alt !== 'string' || o.alt.length === 0) fail('wrappedRenderFrames.alt', 'expected a non-empty string');
  const finalArt = o.finalArt === null ? null : fileUri(o.finalArt, 'wrappedRenderFrames.finalArt');
  const finalText = o.finalText === null ? null : fileUri(o.finalText, 'wrappedRenderFrames.finalText');
  if ((finalArt === null) !== (finalText === null)) fail('wrappedRenderFrames', 'finalArt and finalText must come together');
  return { frames, imageFailures: decodeFailures(o.imageFailures, 'wrappedRenderFrames.imageFailures'), alt: o.alt, finalArt, finalText };
}

export function decodeSharedPosters(raw: unknown): { shared: number; imageFailures: ImageFailure[] } {
  const o = parseObject(raw, 'wrappedSharePosters');
  if (typeof o.shared !== 'number' || !Number.isInteger(o.shared) || o.shared < 1) {
    fail('wrappedSharePosters.shared', `expected a positive integer, got ${String(o.shared)}`);
  }
  return { shared: o.shared, imageFailures: decodeFailures(o.imageFailures, 'wrappedSharePosters.imageFailures') };
}

const reportedImageFailures = new Set<string>();

/** Records each failed image once per app run in the diagnostics outbox (kind background). */
export function reportImageFailures(failures: readonly ImageFailure[]): void {
  for (const failure of failures) {
    if (reportedImageFailures.has(failure.url)) continue;
    reportedImageFailures.add(failure.url);
    const code = BACKGROUND_FAILURE_CODES.wrappedImage;
    // Which public picture is missing is the point here; a query could carry a signature.
    const message = boundedDiagnosticText(`${failure.error} ${failure.url.split('?')[0]}`);
    console.error(`[LoggeRythm] Hörjahr image failed (${code}): ${failure.error} ${failure.url}`);
    void Promise.resolve()
      .then(() => recordBackgroundDiagnostic(code, { message }))
      .catch((recordError: unknown) => {
        console.error(`[LoggeRythm] Recording diagnostic ${code} failed; the failure above is only in this log:`, recordError);
      });
  }
}

/** Test hook: forget which image failures were already recorded. */
export function resetReportedImageFailuresForTest(): void {
  reportedImageFailures.clear();
}

export async function loadExhibitionNative(payloadJson: string): Promise<string> {
  const snapshotId = await loadWrappedExhibitionNative(payloadJson, exhibitionStringsJson());
  if (typeof snapshotId !== 'string' || snapshotId.length === 0) {
    fail('wrappedLoadExhibition', `expected the snapshot id, got ${String(snapshotId)}`);
  }
  return snapshotId;
}

export async function renderExhibitFrames(input: {
  snapshotId: string;
  itemId: string;
  width: number;
  height: number;
  frameCount: number;
  options: RenderOptions;
}): Promise<RenderedFrames> {
  const raw = await renderWrappedFramesNative(
    input.snapshotId,
    input.itemId,
    Math.round(input.width),
    Math.round(input.height),
    input.frameCount,
    JSON.stringify(input.options),
  );
  const result = decodeRenderedFrames(raw);
  reportImageFailures(result.imageFailures);
  return result;
}

export async function sharePosters(input: {
  snapshotId: string;
  posters: readonly PosterRequest[];
  options: RenderOptions;
  shareText: string;
  chooserTitle: string;
}): Promise<number> {
  if (input.posters.length === 0) throw new Error('Hörjahr: kein Exponat ausgewählt');
  const raw = await shareWrappedPostersNative(
    input.snapshotId,
    JSON.stringify(input.posters),
    JSON.stringify(input.options),
    input.shareText,
    input.chooserTitle,
  );
  const result = decodeSharedPosters(raw);
  reportImageFailures(result.imageFailures);
  return result.shared;
}

export function releaseExhibitionNative(): Promise<null> {
  return releaseWrappedNative();
}
