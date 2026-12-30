"use client";

/**
 * Das Druckstudio (spec §7.4): pick an exhibit, a format and a wall, decide what the
 * print reveals (Museumsschild, Zahlen, Name, Abstrakt) and take it home — as PNG, via the
 * clipboard, the share sheet, or the whole catalogue at once. Posters carry no URLs or
 * QR codes.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DownloadIcon, ImageIcon, SendIcon } from "@/components/icons";
import { useLocale, useStrings } from "@/hooks/useStrings";
import { WALL_IDS, type ExhibitId, type WallId } from "@/lib/exhibition/contract";
import { rgba } from "@/lib/exhibition/color";
import { exhibitNo } from "@/lib/exhibition/format";
import { FORMAT_SIZE, type Format } from "@/lib/exhibition/grid";
import { exhibitionErrorStrings } from "@/lib/exhibition/exhibitionErrorStrings";
import { canvasToPng, posterFileName, renderPosterCanvas } from "@/lib/exhibition/poster";
import { defaultOptions, type PaintOptions, type Scene } from "@/lib/exhibition/scene";
import { EXHIBIT_TITLES, t } from "@/lib/exhibition/strings";
import { availableExhibits, displayNumber } from "@/lib/exhibition/timeline";
import { canCopyImages, canShareFiles, copyPng, downloadBlob, errorMessage, shareFiles } from "./share";
import { useMediaQuery } from "./useExhibition";
import { useStoryThumbnails } from "./thumbnails";
import { wrappedStrings } from "./wrappedStrings";

const FORMATS: Format[] = ["story", "quadrat", "hochformat", "a4"];

interface Toggle {
  key: "werkschild" | "zahlen" | "name" | "abstrakt";
  label: string;
  hint: string;
}

/** What a studio action says while it runs and when it fails. */
interface ActionText {
  busy: string;
  failed: (message: string) => string;
}

export interface PosterStudioProps {
  scene: Scene;
  initialExhibit: ExhibitId | null;
}

type Status = { kind: "info" | "error"; text: string } | null;

/** Preview width per format (A4 renders at half resolution on screen). */
function previewWidth(format: Format): number {
  return format === "a4" ? FORMAT_SIZE.a4[0] / 2 : FORMAT_SIZE[format][0];
}

export default function PosterStudio({ scene, initialExhibit }: PosterStudioProps) {
  const s = useStrings(wrappedStrings);
  const locale = useLocale();
  const { data } = scene;
  // The shown pictures (Sternbild and Tempo-Relief are retired), in walk order.
  const available: ExhibitId[] = useMemo(() => availableExhibits(data), [data]);
  const coarse = useMediaQuery("(pointer: coarse)");
  const [exhibit, setExhibit] = useState<ExhibitId>(() => {
    const wanted = initialExhibit ?? "finissage";
    if (!available.includes(wanted)) throw new Error(`Exhibition: ${wanted} is not available and cannot be printed.`);
    return wanted;
  });
  const [formatChoice, setFormat] = useState<Format>("story");
  const format: Format = coarse && formatChoice === "a4" ? "story" : formatChoice;
  const [wall, setWall] = useState<WallId>(data.palette.default_wall);
  const [flags, setFlags] = useState({ werkschild: false, zahlen: true, name: true, abstrakt: false });
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const thumbs = useStoryThumbnails(scene, available, 216);
  const [shareable, setShareable] = useState(false);
  const [copyable, setCopyable] = useState(false);
  const [catalog, setCatalog] = useState<{ key: string; files: File[] } | null>(null);

  useEffect(() => {
    // Capabilities are browser-only; read them after mount.
    const id = window.requestAnimationFrame(() => {
      setShareable(canShareFiles());
      setCopyable(canCopyImages());
    });
    return () => window.cancelAnimationFrame(id);
  }, []);

  const opts: PaintOptions = useMemo(
    () => defaultOptions(data, { mode: "poster", wall, ...flags }),
    [data, wall, flags],
  );

  // Live preview.
  useEffect(() => {
    const target = previewRef.current;
    if (!target) return;
    const id = window.requestAnimationFrame(() => {
      try {
        const rendered = renderPosterCanvas(scene, exhibit, format, opts, previewWidth(format));
        target.width = rendered.width;
        target.height = rendered.height;
        const ctx = target.getContext("2d");
        if (!ctx) throw new Error(exhibitionErrorStrings.canvas);
        ctx.drawImage(rendered, 0, 0);
        setPreviewError(null);
      } catch (error) {
        console.error("Hörjahr: Vorschau fehlgeschlagen:", error);
        setPreviewError(errorMessage(error));
      }
    });
    return () => window.cancelAnimationFrame(id);
  }, [scene, exhibit, format, opts, locale]);

  const fileName = posterFileName(data, exhibit, format);
  const render = (id: ExhibitId) => canvasToPng(renderPosterCanvas(scene, id, format, opts));

  const run = async (text: ActionText, task: () => Promise<string | null>) => {
    setBusy(true);
    setStatus({ kind: "info", text: text.busy });
    try {
      const done = await task();
      setStatus(done ? { kind: "info", text: done } : null);
    } catch (error) {
      console.error(`Hörjahr: ${text.busy} fehlgeschlagen:`, error);
      setStatus({ kind: "error", text: text.failed(errorMessage(error)) });
    } finally {
      setBusy(false);
    }
  };

  const download = () =>
    run({ busy: s.creatingPng, failed: s.creatingPngFailed }, async () => {
      downloadBlob(await render(exhibit), fileName);
      return s.saved(fileName);
    });

  const copy = () =>
    run({ busy: s.copying, failed: s.copyingFailed }, async () => {
      await copyPng(render(exhibit));
      return s.copied;
    });

  const share = () =>
    run({ busy: s.preparingShare, failed: s.preparingShareFailed }, async () => {
      const file = new File([await render(exhibit)], fileName, { type: "image/png" });
      return (await shareFiles([file], s.shareTitle(data.year, EXHIBIT_TITLES[exhibit]))) ? s.shared : null;
    });

  // The rendered catalog is valid only for the options and the language it was printed with.
  const catalogKey = `${data.snapshot_id}|${format}|${wall}|${JSON.stringify(flags)}|${locale}`;
  const readyCatalog = catalog && catalog.key === catalogKey ? catalog.files : null;

  const exportCatalog = () =>
    run({ busy: s.printingCatalog, failed: s.printingCatalogFailed }, async () => {
      const files: File[] = [];
      for (const id of available) {
        setStatus({ kind: "info", text: s.printingCatalogStep(files.length + 1, available.length) });
        await new Promise((resolve) => window.setTimeout(resolve, 0));
        files.push(new File([await render(id)], posterFileName(data, id, format), { type: "image/png" }));
      }
      if (shareable && navigator.canShare({ files })) {
        // Web Share needs a fresh user gesture; printing all posters outlasts the
        // one from this tap. Keep the files and let the next tap share them.
        setCatalog({ key: catalogKey, files });
        return s.catalogReady(files.length);
      }
      for (const file of files) {
        downloadBlob(file, file.name);
        // Browsers drop rapid-fire downloads; give each one a moment.
        await new Promise((resolve) => window.setTimeout(resolve, 350));
      }
      return s.catalogSaved(files.length);
    });

  // Called straight from the tap: navigator.share runs before any await.
  const shareCatalog = (files: File[]) =>
    run({ busy: s.sharingCatalog, failed: s.sharingCatalogFailed }, async () => {
      if (!(await shareFiles(files, s.shareCatalogTitle(data.year)))) return null;
      setCatalog(null);
      return s.catalogShared(files.length);
    });

  const colors = data.palette.walls[wall];
  const [fw, fh] = FORMAT_SIZE[format];
  const toggles: Toggle[] = [
    { key: "werkschild", label: t("studio.museumsschild"), hint: t("studio.museumsschildHint") },
    { key: "zahlen", label: s.numbers, hint: t("studio.zahlenHint") },
    { key: "name", label: s.name, hint: s.nameHint },
    { key: "abstrakt", label: s.abstract, hint: s.abstractHint },
  ];

  return (
    <section aria-label={s.studio} className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_400px] lg:items-start">
      <div
        className="relative flex min-h-[420px] items-center justify-center overflow-hidden rounded-[var(--radius-panel)] p-6 sm:p-10 lg:sticky lg:top-6"
        style={{ background: `radial-gradient(70% 60% at 50% 0%, ${rgba(colors.ink, 0.08)}, transparent 70%), ${data.palette.walls[wall].bg}` }}
      >
        <figure className="flex w-full flex-col items-center gap-3">
          <canvas
            ref={previewRef}
            role="img"
            aria-label={s.preview(exhibitNo(displayNumber(exhibit)), EXHIBIT_TITLES[exhibit], s.formats[format])}
            className="block h-auto max-h-[72vh] w-auto max-w-full transition-[aspect-ratio] duration-500"
            style={{ aspectRatio: `${fw} / ${fh}`, boxShadow: "0 30px 90px rgba(0,0,0,0.5), 0 2px 8px rgba(0,0,0,0.3)" }}
          />
          <figcaption className="font-mono text-[10px] uppercase tracking-[0.14em]" style={{ color: colors.muted }}>
            {fileName} · {fw}×{fh}
          </figcaption>
        </figure>
        {previewError && (
          <p role="alert" className="error-panel absolute inset-x-4 bottom-4 text-sm">
            {s.previewFailed(previewError)}
          </p>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-6">
        <Field label={s.pictureField}>
          <div role="radiogroup" aria-label={s.pictureField} className="-mx-1 flex snap-x gap-2.5 overflow-x-auto px-1 pb-2 [scrollbar-width:thin]">
            {available.map((id) => {
              const thumb = thumbs[id];
              const nn = exhibitNo(displayNumber(id));
              const selected = id === exhibit;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={`${nn} ${EXHIBIT_TITLES[id]}`}
                  onClick={() => setExhibit(id)}
                  className={`relative shrink-0 snap-start overflow-hidden rounded-md outline-none transition-[box-shadow,transform] duration-300 focus-visible:ring-2 focus-visible:ring-accent ${selected ? "ring-2 ring-foreground" : "opacity-75 hover:opacity-100"}`}
                  style={{ width: 72, height: 128 }}
                >
                  {thumb && "url" in thumb ? (
                    // eslint-disable-next-line @next/next/no-img-element -- generated object URL
                    <img src={thumb.url} alt="" className="h-full w-full" draggable={false} />
                  ) : thumb && "error" in thumb ? (
                    <span className="flex h-full items-center bg-[#5a1d1d] p-1 font-mono text-[8px] text-white">{s.error}</span>
                  ) : (
                    <span className="skeleton block h-full w-full" />
                  )}
                  <span className="absolute left-1 top-1 rounded bg-black/60 px-1 font-mono text-[9px] text-white">{nn}</span>
                </button>
              );
            })}
          </div>
          <p className="text-sm font-semibold text-foreground">{EXHIBIT_TITLES[exhibit]}</p>
        </Field>

        <Field label={s.format}>
          <Segmented
            label={s.format}
            options={FORMATS.filter((f) => !(coarse && f === "a4")).map((f) => ({ value: f, label: s.formats[f] }))}
            value={format}
            onChange={(v) => setFormat(v as Format)}
          />
        </Field>

        <Field label={s.wall}>
          <div role="radiogroup" aria-label={s.wall} className="flex gap-2">
            {WALL_IDS.map((w) => {
              const c = data.palette.walls[w];
              return (
                <button
                  key={w}
                  type="button"
                  role="radio"
                  aria-checked={wall === w}
                  onClick={() => setWall(w)}
                  className={`flex flex-1 items-center gap-2 rounded-full border px-3 py-2 text-xs font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent ${wall === w ? "border-foreground text-foreground" : "border-hairline text-muted hover:text-foreground"}`}
                >
                  <span aria-hidden="true" className="h-4 w-4 shrink-0 rounded-full border border-white/20" style={{ background: c.bg, boxShadow: `inset 0 0 0 4px ${c.bg}, inset 0 0 0 5px ${c.ink}` }} />
                  {s.walls[w]}
                </button>
              );
            })}
          </div>
        </Field>

        <Field label={s.onThePrint}>
          <div className="grid grid-cols-2 gap-2">
            {toggles.map((toggle) => (
              <button
                key={toggle.key}
                type="button"
                role="switch"
                aria-checked={flags[toggle.key]}
                onClick={() => setFlags((f) => ({ ...f, [toggle.key]: !f[toggle.key] }))}
                className={`flex flex-col items-start gap-0.5 rounded-[var(--radius-card)] border px-3 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent ${flags[toggle.key] ? "border-foreground/60 bg-white/[0.06]" : "border-hairline"}`}
              >
                <span className="flex w-full items-center justify-between text-sm font-semibold text-foreground">
                  {toggle.label}
                  <span aria-hidden="true" className={`relative h-4 w-7 rounded-full transition-colors ${flags[toggle.key] ? "bg-foreground" : "bg-white/15"}`}>
                    <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-background transition-transform ${flags[toggle.key] ? "translate-x-3.5" : "translate-x-0.5"}`} />
                  </span>
                </span>
                <span className="text-[11px] leading-snug text-muted">{toggle.hint}</span>
              </button>
            ))}
          </div>
        </Field>

        <div className="flex flex-col gap-2.5">
          <button type="button" disabled={busy} onClick={() => void download()} className="action-primary justify-center gap-2">
            <DownloadIcon width={16} height={16} />
            {s.downloadPng}
          </button>
          <div className="grid grid-cols-2 gap-2.5">
            {copyable && (
              <button type="button" disabled={busy} onClick={() => void copy()} className="action-secondary justify-center gap-2">
                <ImageIcon width={15} height={15} />
                {s.copyPicture}
              </button>
            )}
            {shareable && (
              <button type="button" disabled={busy} onClick={() => void share()} className="action-secondary justify-center gap-2">
                <SendIcon width={15} height={15} />
                {s.share}
              </button>
            )}
          </div>
          {readyCatalog ? (
            <button type="button" disabled={busy} onClick={() => void shareCatalog(readyCatalog)} className="action-secondary justify-center gap-2">
              <SendIcon width={15} height={15} />
              {s.shareCatalog(readyCatalog.length)}
            </button>
          ) : (
            <button type="button" disabled={busy} onClick={() => void exportCatalog()} className="action-secondary justify-center">
              {s.exportCatalog(available.length)}
            </button>
          )}
          <p role={status?.kind === "error" ? "alert" : "status"} className={`min-h-5 text-sm [overflow-wrap:anywhere] ${status?.kind === "error" ? "text-[#ff8a80]" : "text-muted"}`}>
            {status?.text ?? ""}
          </p>
        </div>
      </div>
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2.5">
      <span className="label-mono text-[10px] tracking-[0.16em]">{label}</span>
      {children}
    </div>
  );
}

function Segmented({ label, options, value, onChange }: { label: string; options: { value: string; label: string }[]; value: string; onChange: (value: string) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-1 rounded-full border border-hairline p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`rounded-full px-2 py-1.5 text-xs font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent ${value === o.value ? "bg-foreground text-background" : "text-muted hover:text-foreground"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
