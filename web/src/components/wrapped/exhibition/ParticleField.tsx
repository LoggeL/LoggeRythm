"use client";

/**
 * „Kondensieren“ (spec §7.2): every play of the year is one WebGL2 point. Between
 * chapters the points fly on seeded quadratic Bézier curves into the next state —
 * the Signatur spiral, the five pigment fields or slowly drifting dust.
 */
import { useEffect, useRef } from "react";
import { flightControl, type ParticleTargets } from "@/lib/exhibition/particles";
import { MOTION } from "@/lib/exhibition/timeline";

export const PARTICLE_UNAVAILABLE = "Partikelfeld nicht verfügbar: WebGL2 fehlt.";

const FLOATS = 18; // from2 ctrl2 to2 c0(4) c1(4) size2 drift index
const FLIGHT_MS = MOTION.chapterTransitionMs - MOTION.particleDelaySpreadMs;
const DRIFT_AMP = 70;

const VERT = `#version 300 es
in vec2 a_from;
in vec2 a_ctrl;
in vec2 a_to;
in vec4 a_c0;
in vec4 a_c1;
in vec2 a_size;
in float a_drift;
in float a_index;
uniform float u_t;
uniform float u_n;
uniform float u_flight;
uniform float u_spread;
uniform float u_time;
uniform float u_visible;
uniform vec2 u_frame;
uniform float u_px;
out vec4 v_color;
out float v_size;
float settle(float x) { float k = 1.0 - x; return 1.0 - k * k * k * k; }
vec2 driftAt(float t, float i) {
  float ph = fract(i * 0.6180339887) * 6.2831853;
  float ph2 = fract(i * 0.7548776662) * 6.2831853;
  return vec2(sin(t * 0.05 + ph) + 0.5 * sin(t * 0.11 + ph2 * 2.0),
              cos(t * 0.043 + ph2) + 0.5 * cos(t * 0.09 + ph * 3.0)) * ${DRIFT_AMP.toFixed(1)};
}
void main() {
  float delay = a_index / max(u_n, 1.0) * u_spread;
  float e = settle(clamp((u_t - delay) / u_flight, 0.0, 1.0));
  vec2 p = mix(mix(a_from, a_ctrl, e), mix(a_ctrl, a_to, e), e);
  p += driftAt(u_time, a_index) * a_drift * e;
  vec4 c = mix(a_c0, a_c1, e);
  float size = mix(a_size.x, a_size.y, e);
  float front = u_visible - a_index;
  if (front <= 0.0) c.a = 0.0;
  float glow = (u_visible < u_n && front > 0.0 && front < 28.0) ? 1.0 - front / 28.0 : 0.0;
  size *= 1.0 + glow * 1.8;
  c.rgb = mix(c.rgb, vec3(1.0, 0.97, 0.9), glow * 0.55);
  c.a = min(1.0, c.a + glow * 0.3 * step(0.0, front));
  gl_Position = vec4(p.x / u_frame.x * 2.0 - 1.0, 1.0 - p.y / u_frame.y * 2.0, 0.0, 1.0);
  gl_PointSize = max(1.0, size * u_px);
  v_color = c;
  v_size = gl_PointSize;
}`;

const FRAG = `#version 300 es
precision mediump float;
in vec4 v_color;
in float v_size;
out vec4 o;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float aa = min(0.9, 2.0 / max(v_size, 1.0));
  float a = v_color.a * (1.0 - smoothstep(1.0 - aa, 1.0, r));
  if (a <= 0.002) discard;
  o = vec4(v_color.rgb * a, a);
}`;

/** CPU twin of the vertex shader's flight (used to start a new flight mid-air). */
function settle(x: number): number {
  const k = 1 - x;
  return 1 - k * k * k * k;
}

function driftAt(t: number, i: number): [number, number] {
  const fr = (v: number) => v - Math.floor(v);
  const ph = fr(i * 0.6180339887) * Math.PI * 2;
  const ph2 = fr(i * 0.7548776662) * Math.PI * 2;
  return [
    (Math.sin(t * 0.05 + ph) + 0.5 * Math.sin(t * 0.11 + ph2 * 2)) * DRIFT_AMP,
    (Math.cos(t * 0.043 + ph2) + 0.5 * Math.cos(t * 0.09 + ph * 3)) * DRIFT_AMP,
  ];
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Hörjahr: WebGL-Shader konnte nicht angelegt werden.");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(`Hörjahr: Partikel-Shader kompiliert nicht: ${gl.getShaderInfoLog(shader) ?? "ohne Log"}`);
  }
  return shader;
}

interface GlState {
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  buffer: WebGLBuffer;
  vao: WebGLVertexArrayObject;
  uniforms: Record<string, WebGLUniformLocation>;
}

function setupGl(canvas: HTMLCanvasElement): GlState {
  const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, alpha: true, antialias: false });
  if (!gl) throw new Error(PARTICLE_UNAVAILABLE);
  const program = gl.createProgram();
  if (!program) throw new Error("Hörjahr: WebGL-Programm konnte nicht angelegt werden.");
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`Hörjahr: Partikel-Programm linkt nicht: ${gl.getProgramInfoLog(program) ?? "ohne Log"}`);
  }
  const buffer = gl.createBuffer();
  const vao = gl.createVertexArray();
  if (!buffer || !vao) throw new Error("Hörjahr: WebGL-Puffer konnte nicht angelegt werden.");
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const attrs: [string, number, number][] = [
    ["a_from", 2, 0], ["a_ctrl", 2, 2], ["a_to", 2, 4], ["a_c0", 4, 6], ["a_c1", 4, 10],
    ["a_size", 2, 14], ["a_drift", 1, 16], ["a_index", 1, 17],
  ];
  for (const [name, size, offset] of attrs) {
    const loc = gl.getAttribLocation(program, name);
    if (loc < 0) throw new Error(`Hörjahr: Shader-Attribut ${name} fehlt.`);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, FLOATS * 4, offset * 4);
  }
  gl.bindVertexArray(null);
  const uniforms: Record<string, WebGLUniformLocation> = {};
  for (const name of ["u_t", "u_n", "u_flight", "u_spread", "u_time", "u_visible", "u_frame", "u_px"]) {
    const loc = gl.getUniformLocation(program, name);
    if (!loc) throw new Error(`Hörjahr: Shader-Uniform ${name} fehlt.`);
    uniforms[name] = loc;
  }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  return { gl, program, buffer, vao, uniforms };
}

export interface ParticleFieldProps {
  /** Frame size the targets are expressed in (1080 × 1920). */
  frameW: number;
  frameH: number;
  /** CSS size of the stage. */
  cssW: number;
  cssH: number;
  targets: ParticleTargets;
  /** Fly to the targets (false: appear there at once — first item, reduced motion). */
  animate: boolean;
  /** Visible particle count right now (Vernissage reveal); N when everything shows. */
  visibleCount: () => number;
  /** Drift advances (false: static dust). */
  moving: boolean;
  /** The stage clock is paused: flight and drift hold still. */
  paused: () => boolean;
  seed: number;
  onUnavailable: (message: string) => void;
}

export default function ParticleField(props: ParticleFieldProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<GlState | null>(null);
  const dataRef = useRef<Float32Array | null>(null);
  const flightStartRef = useRef(0);
  const propsRef = useRef(props);
  const timeOriginRef = useRef(0);
  const frozenTimeRef = useRef(0);
  /** Bumped whenever new particle data is uploaded (forces a redraw). */
  const dataVersionRef = useRef(0);
  /** Any particle drifts in the current state (spiral and pigment do not). */
  const hasDriftRef = useRef(false);
  const n = props.targets.n;

  useEffect(() => {
    propsRef.current = props;
  });

  // Context, program and render loop.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) throw new Error("Hörjahr: Partikel-Canvas fehlt.");
    let state: GlState;
    try {
      state = setupGl(canvas);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Hörjahr: ${message}`, error);
      propsRef.current.onUnavailable(message.startsWith("Partikelfeld") ? message : `${PARTICLE_UNAVAILABLE} (${message})`);
      return;
    }
    glRef.current = state;
    timeOriginRef.current = performance.now();
    const onLost = (event: Event) => {
      event.preventDefault();
      console.error("Hörjahr: WebGL-Kontext des Partikelfelds verloren.");
      glRef.current = null;
      propsRef.current.onUnavailable("Partikelfeld nicht verfügbar: WebGL-Kontext verloren.");
    };
    canvas.addEventListener("webglcontextlost", onLost);

    let raf = 0;
    let lastNow = performance.now();
    // What the canvas shows right now; an unchanged signature skips the redraw
    // (static dust under reduced motion, settled spiral/pigment, paused stage).
    let drawn = "";
    const frame = () => {
      raf = 0;
      const now = performance.now();
      const dt = now - lastNow;
      lastNow = now;
      const s = glRef.current;
      const data = dataRef.current;
      if (s && data) {
        const p = propsRef.current;
        const count = data.length / FLOATS;
        const paused = p.paused();
        // A paused stage holds flight and drift where they are.
        if (paused) flightStartRef.current += dt;
        if (paused || !p.moving) timeOriginRef.current += dt;
        else frozenTimeRef.current = (now - timeOriginRef.current) / 1000;
        const flightT = Math.min(now - flightStartRef.current, FLIGHT_MS + MOTION.particleDelaySpreadMs);
        const visible = Math.min(count, p.visibleCount());
        const signature = [
          dataVersionRef.current, canvas.width, canvas.height, flightT, visible,
          hasDriftRef.current ? frozenTimeRef.current : 0, p.frameW, p.frameH,
        ].join("|");
        if (signature !== drawn) {
          drawn = signature;
          draw(s, data, p, flightT, visible);
        }
      }
      if (!document.hidden) raf = requestAnimationFrame(frame);
    };
    const draw = (s: GlState, data: Float32Array, p: ParticleFieldProps, flightT: number, visible: number) => {
      const { gl, uniforms } = s;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(s.program);
      gl.uniform1f(uniforms.u_t, flightT);
      gl.uniform1f(uniforms.u_n, data.length / FLOATS);
      gl.uniform1f(uniforms.u_flight, FLIGHT_MS);
      gl.uniform1f(uniforms.u_spread, MOTION.particleDelaySpreadMs);
      gl.uniform1f(uniforms.u_time, frozenTimeRef.current);
      gl.uniform1f(uniforms.u_visible, visible);
      gl.uniform2f(uniforms.u_frame, p.frameW, p.frameH);
      gl.uniform1f(uniforms.u_px, canvas.width / p.frameW);
      gl.bindVertexArray(s.vao);
      gl.drawArrays(gl.POINTS, 0, data.length / FLOATS);
      gl.bindVertexArray(null);
    };
    const onVisibility = () => {
      if (!document.hidden && raf === 0) {
        lastNow = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    raf = requestAnimationFrame(frame);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("webglcontextlost", onLost);
      const s = glRef.current;
      if (s) {
        s.gl.deleteBuffer(s.buffer);
        s.gl.deleteVertexArray(s.vao);
        s.gl.deleteProgram(s.program);
      }
      glRef.current = null;
    };
  }, []);

  // Backing store size (DPR capped at 1.5).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(props.cssW * dpr));
    canvas.height = Math.max(1, Math.round(props.cssH * dpr));
  }, [props.cssW, props.cssH]);

  // New targets: start a flight from wherever every particle is right now.
  const { targets, animate, frameW, frameH, seed } = props;
  useEffect(() => {
    const now = performance.now();
    const prev = dataRef.current;
    const next = new Float32Array(n * FLOATS);
    const tNow = now - flightStartRef.current;
    const time = frozenTimeRef.current;
    for (let j = 0; j < n; j++) {
      const o = j * FLOATS;
      let fx = targets.x[j];
      let fy = targets.y[j];
      let c0: ArrayLike<number> = targets.color.subarray(j * 4, j * 4 + 4);
      let s0 = targets.size[j];
      if (prev && animate) {
        const delay = (j / n) * MOTION.particleDelaySpreadMs;
        const e = settle(Math.min(1, Math.max(0, (tNow - delay) / FLIGHT_MS)));
        const ax = prev[o] + (prev[o + 2] - prev[o]) * e;
        const ay = prev[o + 1] + (prev[o + 3] - prev[o + 1]) * e;
        const bx = prev[o + 2] + (prev[o + 4] - prev[o + 2]) * e;
        const by = prev[o + 3] + (prev[o + 5] - prev[o + 3]) * e;
        const [dx, dy] = driftAt(time, j);
        fx = ax + (bx - ax) * e + dx * prev[o + 16] * e;
        fy = ay + (by - ay) * e + dy * prev[o + 16] * e;
        const c = new Float32Array(4);
        for (let k = 0; k < 4; k++) c[k] = prev[o + 6 + k] + (prev[o + 10 + k] - prev[o + 6 + k]) * e;
        c0 = c;
        s0 = prev[o + 14] + (prev[o + 15] - prev[o + 14]) * e;
      }
      const [cx, cy] = prev && animate ? flightControl(fx, fy, targets.x[j], targets.y[j], j, frameW, frameH, seed) : [fx, fy];
      next[o] = fx;
      next[o + 1] = fy;
      next[o + 2] = cx;
      next[o + 3] = cy;
      next[o + 4] = targets.x[j];
      next[o + 5] = targets.y[j];
      next.set(c0, o + 6);
      next.set(targets.color.subarray(j * 4, j * 4 + 4), o + 10);
      next[o + 14] = s0;
      next[o + 15] = targets.size[j];
      next[o + 16] = targets.drift[j];
      next[o + 17] = j;
    }
    dataRef.current = next;
    dataVersionRef.current += 1;
    hasDriftRef.current = targets.drift.some((d) => d !== 0);
    // Without a flight the particles are already at their targets.
    flightStartRef.current = prev && animate ? now : now - FLIGHT_MS - MOTION.particleDelaySpreadMs;
    const s = glRef.current;
    if (s) {
      s.gl.bindBuffer(s.gl.ARRAY_BUFFER, s.buffer);
      s.gl.bufferData(s.gl.ARRAY_BUFFER, next, s.gl.DYNAMIC_DRAW);
    }
  }, [targets, animate, frameW, frameH, seed, n]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
}
