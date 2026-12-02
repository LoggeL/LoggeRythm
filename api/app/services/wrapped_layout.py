"""Precomputed layouts for „Hörjahr – Die Ausstellung“ (pure numpy, deterministic).

* :func:`stream_layout` — inside-out ordered streamgraph baseline for „Der Fluss“.
* :func:`force_layout` — Fruchterman–Reingold for the artist „Sternbild“.

Clients draw from these numbers directly, so web and Android never run their
own (and possibly diverging) layout code.
"""
from __future__ import annotations

import math

import numpy as np

FR_ITERATIONS = 300
FR_T_START = 0.1
FR_T_END = 0.001
FR_GRAVITY = 0.05
LAYOUT_MIN = 0.08
LAYOUT_MAX = 0.92


def inside_out_order(series: list[list[int]]) -> list[int]:
    """Stack order (bottom → top) for streamgraph layers.

    Layers are sorted by the month of their maximum (first occurrence; ties
    keep the input order, i.e. rank) and then alternately placed at the
    bottom and on top of the stack, so early peaks sit in the middle of the
    river and late ones on its banks.
    """
    by_peak = sorted(range(len(series)), key=lambda i: (int(np.argmax(series[i])), i))
    stack: list[int] = []
    for n, i in enumerate(by_peak):
        if n % 2 == 0:
            stack.insert(0, i)  # bottom
        else:
            stack.append(i)  # top
    return stack


def stream_baselines(stacked: list[list[int]]) -> tuple[list[list[float]], float, float]:
    """Per-layer lower edges for an already ordered stack f_1..f_k (bottom → top).

    ``g0[m] = -1/(k+1) · Σ_i (k-i+1)·f_i[m]`` and ``y0_i[m] = g0[m] + Σ_{j<i} f_j[m]``.
    Returns ``(y0 per layer, y_min, y_max)``.
    """
    f = np.asarray(stacked, dtype=float)
    k, months = f.shape
    weights = np.array([k - i + 1 for i in range(1, k + 1)], dtype=float)
    g0 = -(weights[:, None] * f).sum(axis=0) / (k + 1)
    below = np.vstack([np.zeros(months), np.cumsum(f, axis=0)[:-1]])
    y0 = g0[None, :] + below
    y_min = float(y0.min())
    y_max = float((y0 + f).max())
    return [[round(float(v), 4) for v in row] for row in y0], round(y_min, 4), round(y_max, 4)


def force_layout(n: int, edges: list[tuple[int, int, int]], seed: int) -> list[tuple[float, float]]:
    """Fruchterman–Reingold layout in the unit square, normalised to [0.08, 0.92]².

    ``pos ~ U[0,1]²`` from ``default_rng(seed)``; ``k = sqrt(1/n)``; 300
    iterations with temperature falling linearly 0.1 → 0.001; repulsion
    ``k²/d``, weighted attraction ``(d²/k)·(w/max_w)``, gravity
    ``0.05·k·(0.5 − pos)``; each displacement clamped to the temperature.
    """
    if n <= 0:
        return []
    rng = np.random.default_rng(seed)
    pos = rng.random((n, 2))
    if n == 1:
        return [(0.5, 0.5)]
    k = math.sqrt(1.0 / n)
    weight = np.zeros((n, n))
    for a, b, w in edges:
        weight[a, b] = weight[b, a] = float(w)
    max_w = float(weight.max()) or 1.0
    attraction_scale = weight / max_w
    eye = np.eye(n, dtype=bool)
    for it in range(FR_ITERATIONS):
        t = FR_T_START + (FR_T_END - FR_T_START) * it / (FR_ITERATIONS - 1)
        delta = pos[:, None, :] - pos[None, :, :]
        dist = np.sqrt((delta**2).sum(axis=2))
        dist = np.where(eye, 1.0, np.maximum(dist, 1e-9))
        unit = delta / dist[:, :, None]
        repulse = np.where(eye, 0.0, k * k / dist)
        attract = (dist * dist / k) * attraction_scale
        disp = (unit * (repulse - attract)[:, :, None]).sum(axis=1)
        disp += FR_GRAVITY * k * (0.5 - pos)
        length = np.sqrt((disp**2).sum(axis=1))
        scale = np.minimum(length, t) / np.maximum(length, 1e-12)
        pos = pos + disp * scale[:, None]
    lo = pos.min(axis=0)
    hi = pos.max(axis=0)
    span = float((hi - lo).max())
    centre = (lo + hi) / 2
    if span < 1e-12:
        normalised = np.full((n, 2), 0.5)
    else:
        normalised = (pos - centre) * ((LAYOUT_MAX - LAYOUT_MIN) / span) + 0.5
    normalised = np.clip(np.round(normalised, 4), LAYOUT_MIN, LAYOUT_MAX)
    return [(float(x), float(y)) for x, y in normalised]
