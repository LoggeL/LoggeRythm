"use client";

import { useEffect, useRef, useState } from "react";
import { subscribeAudioSpectrum } from "@/lib/audioSpectrum";
import { rippleAt } from "@/lib/poster";
import BassReactiveArtwork from "@/components/BassReactiveArtwork";
import CoverPlaceholder from "@/components/CoverPlaceholder";
import { useStrings } from "@/hooks/useStrings";
import { nowPlayingStrings } from "./nowPlayingStrings";
import styles from "./fullscreen.module.css";

/** Dots per side of the raster. */
const CELLS = 52;
/** Spectrum frames (~30/s) a ripple needs from the centre to the corners. */
const TRAVEL = 14;

/** The cover reduced to one colour per dot. */
function sampleCover(image: HTMLImageElement): string[] {
  const canvas = document.createElement("canvas");
  canvas.width = CELLS;
  canvas.height = CELLS;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error(nowPlayingStrings.noCanvas);
  context.drawImage(image, 0, 0, CELLS, CELLS);
  const { data } = context.getImageData(0, 0, CELLS, CELLS);
  return Array.from({ length: CELLS * CELLS }, (_, i) => `rgb(${data[i * 4]},${data[i * 4 + 1]},${data[i * 4 + 2]})`);
}

function drawRaster(canvas: HTMLCanvasElement, colours: readonly string[], history: readonly number[]) {
  const context = canvas.getContext("2d");
  if (!context) throw new Error(nowPlayingStrings.noCanvas);
  const side = canvas.width;
  const cell = side / CELLS;
  const centre = side / 2;
  const corner = Math.SQRT2 * centre;
  context.fillStyle = "#0b0a0d";
  context.fillRect(0, 0, side, side);
  for (let row = 0; row < CELLS; row += 1) {
    for (let column = 0; column < CELLS; column += 1) {
      const dx = (column + 0.5) * cell - centre;
      const dy = (row + 0.5) * cell - centre;
      const wave = rippleAt(history, Math.hypot(dx, dy) / corner);
      // The dots swell and are pushed outwards, like paper on a speaker cone.
      const push = 1 + wave * 0.035;
      context.fillStyle = colours[row * CELLS + column];
      context.beginPath();
      context.arc(centre + dx * push, centre + dy * push, cell * (0.4 + wave * 0.32), 0, Math.PI * 2);
      context.fill();
    }
  }
}

/**
 * The record sleeve on the poster. Silent or paused it is the plain cover; while
 * music is audible here it is printed as a dot raster the bass ripples through.
 */
export default function RasterSleeve({ src, alt, reacting }: { src: string; alt: string; reacting: boolean }) {
  const s = useStrings(nowPlayingStrings);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [sample, setSample] = useState<{ src: string; colours: string[] } | null>(null);
  const [failure, setFailure] = useState<{ src: string; reason: "unreadable" | "unavailable" } | null>(null);
  const colours = sample?.src === src ? sample.colours : null;
  const failed = failure?.src === src ? failure.reason : null;

  useEffect(() => {
    if (!src) return;
    let cancelled = false;
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      if (cancelled) return;
      try {
        setSample({ src, colours: sampleCover(image) });
      } catch (cause) {
        console.error("Cover-Raster:", cause);
        setFailure({ src, reason: "unreadable" });
      }
    };
    image.onerror = () => {
      if (!cancelled) setFailure({ src, reason: "unavailable" });
    };
    image.src = src;
    return () => {
      cancelled = true;
    };
  }, [src]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !colours || !reacting) return;
    const history: number[] = new Array(TRAVEL).fill(0);
    const unsubscribe = subscribeAudioSpectrum((spectrum) => {
      // No local signal (paused, or another device plays): show the plain cover.
      canvas.dataset.live = spectrum.active ? "true" : "false";
      if (!spectrum.active) return;
      history.unshift(Math.min(1, spectrum.bass * 0.85 + spectrum.onset * 0.6));
      history.length = TRAVEL;
      const side = Math.round(Math.min(1400, canvas.clientWidth * Math.min(2, window.devicePixelRatio || 1)));
      if (side <= 0) return;
      if (canvas.width !== side) {
        canvas.width = side;
        canvas.height = side;
      }
      drawRaster(canvas, colours, history);
    });
    return () => {
      unsubscribe();
      canvas.dataset.live = "false";
    };
  }, [colours, reacting]);

  return (
    <BassReactiveArtwork className={styles.sleevePrint}>
      <div className="relative h-full w-full">
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt={alt} className="h-full w-full object-cover" draggable={false} />
        ) : (
          <CoverPlaceholder className="h-full w-full" />
        )}
        <canvas ref={canvasRef} aria-hidden="true" data-live="false" className={styles.raster} />
        {failed && (
          <p role="status" className={styles.sleeveNote}>
            {s.rasterOff[failed]}
          </p>
        )}
      </div>
    </BassReactiveArtwork>
  );
}
