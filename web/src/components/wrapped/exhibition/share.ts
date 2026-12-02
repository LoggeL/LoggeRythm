/** Saving and sharing posters: download, clipboard and Web Share with files. */

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke after the browser has picked the download up.
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Web Share with files is offered only when the browser says it can share this kind of file. */
export function canShareFiles(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.canShare !== "function" || typeof File === "undefined") return false;
  const probe = new File([new Uint8Array([137, 80, 78, 71])], "probe.png", { type: "image/png" });
  return navigator.canShare({ files: [probe] });
}

/** Share files; resolves `false` when the person closed the share sheet (AbortError), throws on every other failure. */
export async function shareFiles(files: File[], title: string): Promise<boolean> {
  if (!navigator.canShare({ files })) throw new Error("Dieser Browser kann diese Dateien nicht teilen.");
  try {
    await navigator.share({ files, title });
    return true;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return false;
    throw error;
  }
}

export function canCopyImages(): boolean {
  return typeof ClipboardItem !== "undefined" && typeof navigator !== "undefined" && typeof navigator.clipboard?.write === "function";
}

export async function copyPng(blob: Promise<Blob>): Promise<void> {
  if (!canCopyImages()) throw new Error("Dieser Browser kann keine Bilder in die Zwischenablage kopieren.");
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
