import { androidReleaseStrings } from "./androidReleaseStrings";

const RELEASE_API = "https://api.github.com/repos/LoggeL/LoggeRythm/releases/latest";

type AndroidApk = { version: string; url: string; sizeBytes: number };

function decodeRelease(value: unknown): AndroidApk {
  const release = value as {
    tag_name?: unknown;
    assets?: { name?: unknown; browser_download_url?: unknown; size?: unknown }[];
  } | null;
  if (typeof release?.tag_name !== "string" || !release.tag_name.trim() || !Array.isArray(release.assets)) {
    throw new Error(androidReleaseStrings.incomplete);
  }
  const apks = release.assets.filter((item) => typeof item?.name === "string" && item.name.endsWith(".apk"));
  if (apks.length !== 1) throw new Error(androidReleaseStrings.noSingleApk);
  const [{ browser_download_url: url, size }] = apks;
  if (typeof url !== "string" || !/^https:\/\/github\.com\/LoggeL\/LoggeRythm\/releases\/download\/.+\.apk$/i.test(url)
    || typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) {
    throw new Error(androidReleaseStrings.invalidDownload);
  }
  return { version: release.tag_name.replace(/^v/, ""), url, sizeBytes: size };
}

/** Bound both the HTTP request and the body read. A closed tab cancels
 * the lookup through TanStack Query's signal. */
export async function fetchLatestApk({ signal }: { signal: AbortSignal }): Promise<AndroidApk> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  const cancel = () => {
    clearTimeout(timer);
    controller.abort(signal.reason);
  };
  signal.addEventListener("abort", cancel, { once: true });
  let release: unknown;
  try {
    signal.throwIfAborted();
    const response = await fetch(RELEASE_API, {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
    release = await response.json();
  } catch (cause) {
    signal.throwIfAborted();
    if (controller.signal.aborted) {
      throw new Error(androidReleaseStrings.timeout, { cause });
    }
    throw new Error(androidReleaseStrings.unavailable, { cause });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
  return decodeRelease(release);
}
