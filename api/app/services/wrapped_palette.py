"""Colour science for „Hörjahr – Die Ausstellung“: OKLab, cover swatches, pigments.

Everything here is pure and deterministic (numpy only): the five pigments of a
listening year come from a seeded, weighted k-means over the OKLab pixels of
the user's most-heard covers, are named after historical painter pigments, and
are contrast-clamped once per wall so web, Android and posters render the very
same hex values.
"""
from __future__ import annotations

import io
import math
from dataclasses import dataclass

import numpy as np

# --- sRGB ⇄ OKLab (Björn Ottosson, 2020) ------------------------------------

_M1 = np.array(
    [
        [0.4122214708, 0.5363325363, 0.0514459929],
        [0.2119034982, 0.6806995451, 0.1073969566],
        [0.0883024619, 0.2817188376, 0.6299787005],
    ]
)
_M2 = np.array(
    [
        [0.2104542553, 0.7936177850, -0.0040720468],
        [1.9779984951, -2.4285922050, 0.4505937099],
        [0.0259040371, 0.7827717662, -0.8086757660],
    ]
)
_M2_INV = np.array(
    [
        [1.0, 0.3963377774, 0.2158037573],
        [1.0, -0.1055613458, -0.0638541728],
        [1.0, -0.0894841775, -1.2914855480],
    ]
)
_M1_INV = np.array(
    [
        [4.0767416621, -3.3077115913, 0.2309699292],
        [-1.2684380046, 2.6097574011, -0.3413193965],
        [-0.0041960863, -0.7034186147, 1.7076147010],
    ]
)
_GAMUT_EPS = 1e-6


def srgb_to_linear(c: np.ndarray) -> np.ndarray:
    """IEC 61966-2-1 sRGB transfer function, inverse (0..1 → linear)."""
    c = np.asarray(c, dtype=float)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(c: np.ndarray) -> np.ndarray:
    c = np.asarray(c, dtype=float)
    return np.where(c <= 0.0031308, 12.92 * c, 1.055 * np.power(np.maximum(c, 0.0), 1 / 2.4) - 0.055)


def srgb_to_oklab(rgb: np.ndarray) -> np.ndarray:
    """sRGB in 0..1, shape (..., 3) → OKLab (..., 3)."""
    lin = srgb_to_linear(rgb)
    return np.cbrt(lin @ _M1.T) @ _M2.T


def oklab_to_linear_srgb(lab: np.ndarray) -> np.ndarray:
    lms = (np.asarray(lab, dtype=float) @ _M2_INV.T) ** 3
    return lms @ _M1_INV.T


def oklab_to_oklch(lab: np.ndarray) -> tuple[float, float, float]:
    L, a, b = (float(x) for x in lab)
    c = math.hypot(a, b)
    h = math.degrees(math.atan2(b, a)) % 360.0
    return L, c, h


def oklch_to_oklab(L: float, c: float, h: float) -> np.ndarray:
    rad = math.radians(h)
    return np.array([L, c * math.cos(rad), c * math.sin(rad)])


def in_gamut(lab: np.ndarray) -> bool:
    lin = oklab_to_linear_srgb(lab)
    return bool(np.all(lin >= -_GAMUT_EPS) and np.all(lin <= 1 + _GAMUT_EPS))


def fit_gamut(L: float, c: float, h: float) -> np.ndarray:
    """OKLCH → OKLab inside sRGB, bisecting chroma downward when needed."""
    lab = oklch_to_oklab(L, c, h)
    if in_gamut(lab):
        return lab
    lo, hi = 0.0, c
    for _ in range(24):
        mid = (lo + hi) / 2
        if in_gamut(oklch_to_oklab(L, mid, h)):
            lo = mid
        else:
            hi = mid
    return oklch_to_oklab(L, lo, h)


def oklab_to_hex(lab: np.ndarray) -> str:
    rgb = np.clip(linear_to_srgb(np.clip(oklab_to_linear_srgb(lab), 0.0, 1.0)), 0.0, 1.0)
    r, g, b = (int(math.floor(v * 255 + 0.5)) for v in rgb)
    return f"#{r:02X}{g:02X}{b:02X}"


def hex_to_rgb01(hex_color: str) -> np.ndarray:
    if len(hex_color) != 7 or not hex_color.startswith("#"):
        raise ValueError(f"Ungültige Hex-Farbe: {hex_color!r}")
    return np.array([int(hex_color[i : i + 2], 16) / 255 for i in (1, 3, 5)])


def hex_to_oklab(hex_color: str) -> np.ndarray:
    return srgb_to_oklab(hex_to_rgb01(hex_color))


def relative_luminance(hex_color: str) -> float:
    """WCAG relative luminance (sRGB linearised per IEC 61966-2-1)."""
    r, g, b = srgb_to_linear(hex_to_rgb01(hex_color))
    return float(0.2126 * r + 0.7152 * g + 0.0722 * b)


def contrast_ratio(fg_hex: str, bg_hex: str) -> float:
    a, b = relative_luminance(fg_hex), relative_luminance(bg_hex)
    hi, lo = max(a, b), min(a, b)
    return (hi + 0.05) / (lo + 0.05)


# --- lexicon, walls, gold ----------------------------------------------------

PIGMENT_LEXICON: tuple[tuple[str, str, str, str], ...] = (
    ("preussischblau", "Preußischblau", "Prussian Blue", "#003153"),
    ("ultramarin", "Ultramarin", "Ultramarine", "#2A2F8F"),
    ("kobaltblau", "Kobaltblau", "Cobalt Blue", "#0047AB"),
    ("coelinblau", "Coelinblau", "Cerulean", "#007BA7"),
    ("azurit", "Azurit", "Azurite", "#315BA1"),
    ("lapislazuli", "Lapislazuli", "Lapis Lazuli", "#26619C"),
    ("indigo", "Indigo", "Indigo", "#2F3B6B"),
    ("smalte", "Smalte", "Smalt", "#34558B"),
    ("paynes_grau", "Payne's Grau", "Payne's Grey", "#536878"),
    ("kobalttuerkis", "Kobalttürkis", "Cobalt Turquoise", "#00A3A3"),
    ("gruenspan", "Grünspan", "Verdigris", "#43B3AE"),
    ("viridian", "Viridian", "Viridian", "#40826D"),
    ("smaragdgruen", "Smaragdgrün", "Emerald", "#009B77"),
    ("kobaltgruen", "Kobaltgrün", "Cobalt Green", "#3FA66D"),
    ("malachit", "Malachit", "Malachite", "#2E8B57"),
    ("saftgruen", "Saftgrün", "Sap Green", "#507D2A"),
    ("chromoxidgruen", "Chromoxidgrün", "Chromium Oxide Green", "#667C3E"),
    ("gruene_erde", "Grüne Erde", "Terre Verte", "#6F7D5A"),
    ("phthalogruen", "Phthalogrün", "Phthalo Green", "#123524"),
    ("kadmiumgelb", "Kadmiumgelb", "Cadmium Yellow", "#F6C700"),
    ("neapelgelb", "Neapelgelb", "Naples Yellow", "#FADA5E"),
    ("auripigment", "Auripigment", "Orpiment", "#F3C13A"),
    ("gummigutt", "Gummigutt", "Gamboge", "#E49B0F"),
    ("indischgelb", "Indischgelb", "Indian Yellow", "#E3A857"),
    ("ocker", "Ocker", "Ochre", "#CC7722"),
    ("kadmiumorange", "Kadmiumorange", "Cadmium Orange", "#ED872D"),
    ("siena_natur", "Siena natur", "Raw Sienna", "#D68A59"),
    ("siena_gebrannt", "Siena gebrannt", "Burnt Sienna", "#E97451"),
    ("umbra_natur", "Umbra natur", "Raw Umber", "#826644"),
    ("umbra_gebrannt", "Umbra gebrannt", "Burnt Umber", "#8A3324"),
    ("sepia", "Sepia", "Sepia", "#704214"),
    ("bister", "Bister", "Bistre", "#3D2B1F"),
    ("caput_mortuum", "Caput mortuum", "Caput Mortuum", "#592720"),
    ("englischrot", "Englischrot", "English Red", "#AB4B52"),
    ("zinnober", "Zinnober", "Vermilion", "#E34234"),
    ("mennige", "Mennige", "Red Lead", "#F25C2A"),
    ("kadmiumrot", "Kadmiumrot", "Cadmium Red", "#E30022"),
    ("karmin", "Karmin", "Carmine", "#960018"),
    ("krapplack", "Krapplack", "Madder Lake", "#9E1B32"),
    ("krapprosa", "Krapprosa", "Rose Madder", "#E8A0A8"),
    ("purpur", "Purpur", "Tyrian Purple", "#66023C"),
    ("kobaltviolett", "Kobaltviolett", "Cobalt Violet", "#8A4FA3"),
    ("manganviolett", "Manganviolett", "Manganese Violet", "#6C3082"),
    ("ultramarinviolett", "Ultramarinviolett", "Ultramarine Violet", "#5B3A7A"),
    ("elfenbeinschwarz", "Elfenbeinschwarz", "Ivory Black", "#231F20"),
    ("rebschwarz", "Rebschwarz", "Vine Black", "#3A3835"),
    ("davygrau", "Davygrau", "Davy's Grey", "#555555"),
    ("silbergrau", "Silbergrau", "Silver Grey", "#B4B2AD"),
    ("bleiweiss", "Bleiweiß", "Lead White", "#F4F1E8"),
    ("titanweiss", "Titanweiß", "Titanium White", "#FAFAF7"),
)
_LEXICON_LAB = np.array([hex_to_oklab(entry[3]) for entry in PIGMENT_LEXICON])
_LEXICON_INDEX = {entry[0]: i for i, entry in enumerate(PIGMENT_LEXICON)}

ROLES: tuple[str, ...] = ("leit", "gegen", "akzent", "tiefe", "licht")
MONOCHROME_IDS: tuple[str, ...] = ("paynes_grau", "davygrau", "silbergrau", "elfenbeinschwarz", "bleiweiss")
GOLD: tuple[str, str, str] = ("#8A6A12", "#E9C85A", "#B8901C")
NIGHT_PEAK_HOURS = frozenset({21, 22, 23, 0, 1, 2, 3, 4})

WALL_NACHT = {"bg": "#0F0E0C", "ink": "#F1ECE3", "muted": "#A39E94", "grisaille": "#6B6862"}
WALL_TAG = {"bg": "#F1ECE3", "ink": "#1A1815", "muted": "#5E594F", "grisaille": "#8A857B"}
WALL_IDS: tuple[str, ...] = ("nacht", "tag", "pigment")
# Dark walls lift L toward 1 to gain contrast; the light tag wall lowers it.
_DARK_WALLS = frozenset({"nacht", "pigment"})
ON_WALL_MIN_CONTRAST = 3.0
TEXT_MIN_CONTRAST = 4.5

SWATCH_SIDE = 12
SWATCH_PIXELS = SWATCH_SIDE * SWATCH_SIDE
# Decoding cap for one cover (3000×3000): at most ~65 MB per decode, so the
# eight parallel cover workers stay well under a gigabyte even for RGBA.
SWATCH_MAX_SOURCE_PIXELS = 3000 * 3000


# --- weighted k-means ---------------------------------------------------------


def _sq_dist(x: np.ndarray, centers: np.ndarray) -> np.ndarray:
    return ((x[:, None, :] - centers[None, :, :]) ** 2).sum(axis=2)


def weighted_kmeans(
    samples: np.ndarray,
    weights: np.ndarray,
    k: int,
    rng: np.random.Generator,
    iterations: int = 30,
) -> tuple[np.ndarray, np.ndarray]:
    """Weighted k-means (k-means++ init ∝ weight·D², Lloyd iterations).

    Returns ``(centroids (k,3), cluster_weights (k,))``. An empty cluster is
    re-seeded at the sample farthest from its own centroid (deterministic
    argmax), so the result never depends on dict or set ordering.
    """
    n = samples.shape[0]
    if n == 0:
        raise ValueError("k-means braucht mindestens eine Probe.")
    total = float(weights.sum())
    if not total > 0:
        raise ValueError("k-means braucht ein positives Gesamtgewicht.")
    centers = np.empty((k, samples.shape[1]))
    centers[0] = samples[rng.choice(n, p=weights / total)]
    closest = ((samples - centers[0]) ** 2).sum(axis=1)
    for j in range(1, k):
        p = weights * closest
        p_sum = float(p.sum())
        if p_sum <= 0:
            # Every sample coincides with a chosen centre: draw ∝ weight alone.
            p, p_sum = weights, total
        centers[j] = samples[rng.choice(n, p=p / p_sum)]
        closest = np.minimum(closest, ((samples - centers[j]) ** 2).sum(axis=1))

    for _ in range(iterations):
        d = _sq_dist(samples, centers)
        labels = d.argmin(axis=1)
        own = d[np.arange(n), labels]
        for j in range(k):
            mask = labels == j
            wj = float(weights[mask].sum())
            if wj > 0:
                centers[j] = (samples[mask] * weights[mask, None]).sum(axis=0) / wj
            else:
                far = int(own.argmax())
                centers[j] = samples[far]
                own[far] = -1.0
    labels = _sq_dist(samples, centers).argmin(axis=1)
    cluster_weights = np.array([float(weights[labels == j].sum()) for j in range(k)])
    return centers, cluster_weights


# --- cover swatches ------------------------------------------------------------


@dataclass(frozen=True)
class Swatch:
    pixels: np.ndarray  # (144, 3) OKLab, rounded to 4 decimals
    dominant: np.ndarray  # (3,) OKLab, rounded to 4 decimals


def swatch_seed(url_sha256: str) -> int:
    return int(url_sha256[:8], 16)


def compute_swatch(image_bytes: bytes, url_sha256: str) -> Swatch:
    """Decode a cover, box-downsample to 12×12 and measure it in OKLab.

    ``dominant`` is the largest cluster of a seeded 3-means over the 144
    pixels. Raises on undecodable input (PIL errors propagate) and, before
    decoding a single pixel, on covers above :data:`SWATCH_MAX_SOURCE_PIXELS`:
    cover URLs come from the scrobble body, and a few hundred KB of PNG can
    expand to gigabytes once decoded.
    """
    from PIL import Image  # local import: Pillow is only needed when a cover is fetched

    with Image.open(io.BytesIO(image_bytes)) as img:
        width, height = img.size  # header only, nothing decoded yet
        if width * height > SWATCH_MAX_SOURCE_PIXELS:
            raise ValueError(
                f"Cover zu groß für die Farbmessung: {width}×{height} Pixel "
                f"(höchstens {SWATCH_MAX_SOURCE_PIXELS // 1_000_000} Megapixel)."
            )
        img.load()
        small = img.convert("RGB").resize((SWATCH_SIDE, SWATCH_SIDE), Image.Resampling.BOX)
    rgb = np.asarray(small, dtype=float).reshape(SWATCH_PIXELS, 3) / 255.0
    pixels = np.round(srgb_to_oklab(rgb), 4)
    centers, cluster_weights = weighted_kmeans(
        pixels,
        np.ones(SWATCH_PIXELS),
        3,
        np.random.default_rng(swatch_seed(url_sha256)),
    )
    dominant = np.round(centers[int(cluster_weights.argmax())], 4)
    return Swatch(pixels=pixels, dominant=dominant)


# --- palette ---------------------------------------------------------------------


@dataclass(frozen=True)
class PigmentColor:
    idx: int
    role: str
    pigment_id: str
    name_de: str
    name_en: str
    plain_de: str
    plain_en: str
    lab: np.ndarray
    hex: str
    oklch: tuple[float, float, float]
    on_wall: dict[str, str]
    text: dict[str, str]
    clamped: bool
    share: float
    share_pct: int


@dataclass(frozen=True)
class Palette:
    source: str  # "covers" | "monochrome"
    default_wall: str
    walls: dict[str, dict[str, str]]
    pigments: tuple[PigmentColor, ...]
    covers_sampled: int

    def nearest(self, lab: np.ndarray) -> int:
        """Index (0..4) of the pigment centroid nearest to ``lab``."""
        centroids = np.array([p.lab for p in self.pigments])
        return int(((centroids - lab) ** 2).sum(axis=1).argmin())


def largest_remainder_pct(shares: list[float]) -> list[int]:
    """Integer percentages summing to exactly 100 (largest-remainder method)."""
    total = sum(shares)
    if total <= 0:
        raise ValueError("Anteile brauchen eine positive Summe.")
    raw = [100.0 * s / total for s in shares]
    floors = [int(math.floor(r)) for r in raw]
    missing = 100 - sum(floors)
    order = sorted(range(len(raw)), key=lambda i: (-(raw[i] - floors[i]), i))
    for i in order[:missing]:
        floors[i] += 1
    return floors


def assign_roles(centroids: np.ndarray, cluster_weights: np.ndarray) -> list[int]:
    """Cluster indices in pigment order: leit, gegen, akzent, tiefe, licht."""
    k = len(centroids)
    leit = min(range(k), key=lambda j: (-cluster_weights[j], j))
    rest = [j for j in range(k) if j != leit]
    tiefe = min(rest, key=lambda j: (centroids[j][0], j))
    rest.remove(tiefe)
    licht = max(rest, key=lambda j: (centroids[j][0], -j))
    rest.remove(licht)
    chroma = {j: math.hypot(centroids[j][1], centroids[j][2]) for j in rest}
    akzent = max(rest, key=lambda j: (chroma[j], -j))
    gegen = next(j for j in rest if j != akzent)
    return [leit, gegen, akzent, tiefe, licht]


def name_pigments(labs: list[np.ndarray]) -> list[int]:
    """Nearest unused lexicon entry per pigment, resolved in idx order."""
    used: set[int] = set()
    names: list[int] = []
    for lab in labs:
        dist = ((_LEXICON_LAB - lab) ** 2).sum(axis=1)
        for candidate in np.argsort(dist, kind="stable"):
            if int(candidate) not in used:
                used.add(int(candidate))
                names.append(int(candidate))
                break
    return names


# Plain colour words for the copy („Blau“ rather than „Preußischblau“).
_PLAIN_BASES: dict[str, str] = {
    "Weiß": "White",
    "Schwarz": "Black",
    "Grau": "Grey",
    "Rosa": "Rose",
    "Rot": "Red",
    "Braun": "Brown",
    "Beige": "Beige",
    "Orange": "Orange",
    "Oliv": "Olive",
    "Gelb": "Yellow",
    "Grün": "Green",
    "Türkis": "Turquoise",
    "Blau": "Blue",
    "Violett": "Violet",
    "Lila": "Purple",
    "Pink": "Pink",
}
# Modifiers per group size, applied in L-descending order (None = bare base name).
_PLAIN_MODIFIERS: dict[int, tuple[str | None, ...]] = {
    1: (None,),
    2: ("Hell", "Dunkel"),
    3: ("Hell", None, "Dunkel"),
    4: ("Hell", None, "Dunkel", "Tief"),
    5: ("Blass", "Hell", None, "Dunkel", "Tief"),
}
_PLAIN_MODIFIERS_EN = {"Hell": "Light", "Dunkel": "Dark", "Tief": "Deep", "Blass": "Pale"}


def plain_base_name(L: float, c: float, h: float) -> str:
    """German base colour word for an OKLCH colour (L 0–1, C, h in degrees)."""
    if not (0.0 <= L <= 1.0) or c < 0 or not math.isfinite(h):
        raise ValueError(f"Ungültige OKLCH-Farbe für Farbnamen: L={L}, C={c}, h={h}.")
    # Dark colours read as coloured at lower chroma than light ones (navy is blue, not grey).
    if c < (0.04 if L >= 0.45 else 0.025):
        if c >= 0.015 and L >= 0.6 and 40 <= h % 360.0 < 110:
            return "Beige"
        if L >= 0.85:
            return "Weiß"
        if L <= 0.25:
            return "Schwarz"
        return "Grau"
    h = h % 360.0
    if h >= 345 or h < 10:  # pink and crimson
        if L >= 0.6:
            return "Rosa" if c < 0.12 or L >= 0.8 else "Pink"
        if h >= 345 and L >= 0.5 and c >= 0.15:
            return "Pink"
        return "Rot" if c >= 0.08 else "Braun"
    if h < 45:  # reds, browns, salmon
        if L < 0.6 and c < 0.11:
            return "Braun"
        if c < 0.09:
            return "Rosa" if h < 30 else "Beige"
        if h < 38:
            return "Rot"
        return "Braun" if L < 0.55 else "Orange"
    if h < 70:
        if L >= 0.6 and c < 0.09:
            return "Beige"
        return "Braun" if L < 0.55 else "Orange"
    if h < 110:
        return "Oliv" if L < 0.55 else "Gelb"
    if h < 165:
        return "Grün"
    if h < 215:
        return "Türkis"
    if h < 285:
        return "Blau"
    if h < 318:
        return "Violett"
    if L < 0.6:  # purple
        return "Lila"
    return "Rosa" if c < 0.12 or L >= 0.8 else "Pink"


def plain_color_names(oklchs: list[tuple[float, float, float]]) -> list[tuple[str, str]]:
    """(plain_de, plain_en) per colour, unique across the list.

    Colours sharing a base word are ordered by lightness (descending) and get
    the modifiers Hell/Dunkel/Tief/Blass („Hellblau“, „Dunkelblau“).
    """
    bases = [plain_base_name(*c) for c in oklchs]
    names: list[tuple[str, str] | None] = [None] * len(oklchs)
    for base in dict.fromkeys(bases):
        members = sorted(
            (i for i, b in enumerate(bases) if b == base), key=lambda i: (-oklchs[i][0], i)
        )
        modifiers = _PLAIN_MODIFIERS.get(len(members))
        if modifiers is None:
            raise ValueError(f"Zu viele Farben mit dem Grundnamen {base}: {len(members)}.")
        base_en = _PLAIN_BASES[base]
        for i, mod in zip(members, modifiers):
            if mod is None:
                names[i] = (base, base_en)
            else:
                names[i] = (f"{mod}{base.lower()}", f"{_PLAIN_MODIFIERS_EN[mod]} {base_en.lower()}")
    result = [n for n in names if n is not None]
    if len(result) != len(oklchs) or len({de for de, _ in result}) != len(result):
        raise ValueError(f"Farbnamen nicht eindeutig: {result}.")
    return result


def clamp_for_wall(lab: np.ndarray, wall: str, wall_bg: str, target: float) -> str:
    """Step L by 0.005 (toward 1 on dark walls, toward 0 on the tag wall) until
    ``target`` contrast against ``wall_bg`` is met; chroma is bisected down
    whenever a step leaves the sRGB gamut."""
    L, c, h = oklab_to_oklch(lab)
    hex_color = oklab_to_hex(fit_gamut(L, c, h))
    step = 0.005 if wall in _DARK_WALLS else -0.005
    for _ in range(int(1 / 0.005) + 2):
        if contrast_ratio(hex_color, wall_bg) >= target:
            return hex_color
        L = min(1.0, max(0.0, L + step))
        hex_color = oklab_to_hex(fit_gamut(L, c, h))
    if contrast_ratio(hex_color, wall_bg) >= target:
        return hex_color
    raise ValueError(
        f"Pigment {oklab_to_hex(lab)} erreicht auf Wand {wall} ({wall_bg}) "
        f"keinen Kontrast von {target}:1."
    )


def _round_oklch(lab: np.ndarray) -> tuple[float, float, float]:
    L, c, h = oklab_to_oklch(lab)
    return (round(L, 4), round(c, 4), round(h, 2))


def build_walls(tiefe_lab: np.ndarray) -> dict[str, dict[str, str]]:
    _, c_tiefe, h_tiefe = oklab_to_oklch(tiefe_lab)
    pigment_wall = {
        "bg": oklab_to_hex(fit_gamut(0.22, min(c_tiefe, 0.05), h_tiefe)),
        "ink": "#F1ECE3",
        "muted": oklab_to_hex(fit_gamut(0.72, 0.02, h_tiefe)),
        "grisaille": "#6B6862",
    }
    return {"nacht": dict(WALL_NACHT), "tag": dict(WALL_TAG), "pigment": pigment_wall}


def default_wall(night_share_pct: int, peak_hour: int) -> str:
    return "nacht" if night_share_pct >= 35 or peak_hour in NIGHT_PEAK_HOURS else "tag"


def _finish_palette(
    *,
    source: str,
    labs: list[np.ndarray],
    lexicon_ids: list[int],
    shares: list[float],
    covers_sampled: int,
    night_share_pct: int,
    peak_hour: int,
) -> Palette:
    walls = build_walls(labs[3])
    total = sum(shares)
    share_pcts = largest_remainder_pct(shares)
    pigments: list[PigmentColor] = []
    fitted_labs = [fit_gamut(*oklab_to_oklch(lab)) for lab in labs]
    plain = plain_color_names([oklab_to_oklch(f) for f in fitted_labs])
    for idx, fitted in enumerate(fitted_labs):
        hex_color = oklab_to_hex(fitted)
        on_wall = {w: clamp_for_wall(fitted, w, walls[w]["bg"], ON_WALL_MIN_CONTRAST) for w in WALL_IDS}
        text = {w: clamp_for_wall(fitted, w, walls[w]["bg"], TEXT_MIN_CONTRAST) for w in WALL_IDS}
        entry = PIGMENT_LEXICON[lexicon_ids[idx]]
        pigments.append(
            PigmentColor(
                idx=idx,
                role=ROLES[idx],
                pigment_id=entry[0],
                name_de=entry[1],
                name_en=entry[2],
                plain_de=plain[idx][0],
                plain_en=plain[idx][1],
                lab=fitted,
                hex=hex_color,
                oklch=_round_oklch(fitted),
                on_wall=on_wall,
                text=text,
                clamped=any(on_wall[w] != hex_color for w in WALL_IDS),
                share=round(shares[idx] / total, 4),
                share_pct=share_pcts[idx],
            )
        )
    return Palette(
        source=source,
        default_wall=default_wall(night_share_pct, peak_hour),
        walls=walls,
        pigments=tuple(pigments),
        covers_sampled=covers_sampled,
    )


def build_cover_palette(
    covers: list[tuple[float, np.ndarray]],
    seed: int,
    *,
    night_share_pct: int,
    peak_hour: int,
) -> Palette:
    """Five pigments from ``(cover_sec, pixels(144,3))`` pairs (k=5, weighted)."""
    if not covers:
        raise ValueError("Für eine Cover-Palette wird mindestens ein Cover gebraucht.")
    samples = np.concatenate([pixels for _, pixels in covers])
    weights = np.concatenate([np.full(len(pixels), sec / len(pixels)) for sec, pixels in covers])
    centroids, cluster_weights = weighted_kmeans(samples, weights, 5, np.random.default_rng(seed))
    order = assign_roles(centroids, cluster_weights)
    labs = [centroids[j] for j in order]
    shares = [float(cluster_weights[j]) for j in order]
    return _finish_palette(
        source="covers",
        labs=labs,
        lexicon_ids=name_pigments(labs),
        shares=shares,
        covers_sampled=len(covers),
        night_share_pct=night_share_pct,
        peak_hour=peak_hour,
    )


def build_monochrome_palette(*, night_share_pct: int, peak_hour: int) -> Palette:
    ids = [_LEXICON_INDEX[pid] for pid in MONOCHROME_IDS]
    return _finish_palette(
        source="monochrome",
        labs=[_LEXICON_LAB[i] for i in ids],
        lexicon_ids=ids,
        shares=[0.2] * 5,
        covers_sampled=0,
        night_share_pct=night_share_pct,
        peak_hour=peak_hour,
    )
