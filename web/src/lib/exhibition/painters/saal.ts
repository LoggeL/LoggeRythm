import { win } from "../timeline";
import { t } from "../strings";
import { exhibitNo, hallRoman } from "../format";
import { displayText, mono, setFont } from "../draw";
import { fontSpec } from "../layout";
import type { HallId } from "../contract";
import type { PaintEnv } from "../scene";
import type { Painter } from "./common";

export function hallNumbers(env: PaintEnv, hall: HallId): number[] {
  return env.data.exhibits.filter((s) => s.available && s.hall === hall).map((s) => s.number);
}

export function hallRange(numbers: number[]): string {
  if (numbers.length === 0) throw new Error("Hörjahr: Saal ohne verfügbare Exponate wird nicht gezeigt.");
  if (numbers.length === 1) return t("saal.single", { a: exhibitNo(numbers[0]) });
  return t("saal.range", { a: exhibitNo(numbers[0]), b: exhibitNo(numbers[numbers.length - 1]) });
}

export function saalPainter(hall: HallId): Painter {
  return {
    copy(env) {
      const title = t(`saal.${hall}`);
      const range = hallRange(hallNumbers(env, hall));
      return {
        number: 0,
        werkTitle: title,
        eyebrow: null,
        display: null,
        title: null,
        subtitle: null,
        lead: null,
        notes: [],
        material: "",
        masse: "",
        footnotes: [],
        windows: {},
        canvasText: true,
        alt: t("alt.hall", { hall: title, range }),
      };
    },
    paint(ctx, env, p) {
      const { frame, u, colors } = env;
      const { B } = frame;
      const [head, name] = t(`saal.${hall}`).split(" · ");
      const cx = B.x + B.w / 2;
      const cy = B.y + B.h / 2;
      const lines = [head, name];
      const baseSize = 160;
      lines.forEach((lineText, li) => {
        let size = baseSize * u;
        setFont(ctx, env, fontSpec("title", u, size));
        const w = ctx.measureText(lineText).width;
        if (w > B.w) size = (size * B.w) / w;
        const y = cy + (li === 0 ? -0.15 : 0.85) * size;
        // letter stagger: alpha by letter index across 0–0.6
        setFont(ctx, env, fontSpec("title", u, size));
        const total = ctx.measureText(lineText).width;
        let x = cx - total / 2;
        const chars = [...lineText];
        chars.forEach((ch, i) => {
          const t0 = (0.45 * (i + li * chars.length * 0.5)) / Math.max(1, chars.length * 1.5);
          const a = win(p, t0, t0 + 0.15);
          const cw = ctx.measureText(ch).width;
          if (a > 0) {
            ctx.save();
            ctx.globalAlpha = a;
            displayText(ctx, env, ch, x, y + (1 - a) * 14 * u, { size: size / u, weight: 700, color: li === 0 ? colors.muted : colors.ink, tracking: -0.02 });
            ctx.restore();
          }
          x += cw;
        });
      });
      mono(ctx, env, hallRange(hallNumbers(env, hall)), cx, cy + 1.35 * baseSize * u, { size: 28, color: colors.pigText(0), align: "center", alpha: win(p, 0.5, 1), tracking: 0.2 });
      mono(ctx, env, `SAAL ${hallRoman(hall)}`, cx, B.y + 40 * u, { size: 20, color: colors.muted, align: "center", alpha: win(p, 0.5, 1) });
    },
  };
}
