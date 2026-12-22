/**
 * Film-style graded palette from album art.
 *
 * Pure functions, no DOM: the caller hands in a small RGBA bitmap (48-64 px
 * square is plenty) and gets back the colours every layer of the renderer
 * draws with. Everything is computed in OKLab / OKLCH so "lightness" and
 * "chroma" mean what the eye thinks they mean, then mapped back into the sRGB
 * gamut by reducing chroma (never by clipping channels, which shifts hue).
 *
 * The grade, in words:
 *  - blacks are lifted and tinted (never #000),
 *  - mids keep the cover's dominant hue, with a chroma FLOOR as well as a cap:
 *    a dark or muted cover is lit, not left as murk, and nothing goes neon,
 *  - warm, muted covers (the usual source of "brown") are graded as amber or
 *    copper light over cool ink shadows instead,
 *  - one accent, chosen by chroma rather than by population, so a small vivid
 *    detail (two red eyes on a black cover) can set it,
 *  - type is a warm off-white (never #fff) with >= 12:1 contrast on base.
 *
 * Covers with no usable colour (black, white, greyscale, faint sepia) do not
 * fall back to one neutral grade: they take one of a set of cinematic schemes,
 * picked from the track seed (album + artist, so an album's tracks are
 * siblings; varied a little by the title), unless a small vivid detail exists,
 * in which case the scheme is built around that detail's hue. The backdrop
 * then tints the cover's own luminance with the scheme (`mono`).
 *
 * Determinism: clustering is k-means with farthest-point seeding (no random
 * numbers), so the same pixels and seed always give the same grade.
 */
import { hash } from './layout/hero.js';

export type RGB = [number, number, number]; // sRGB 0..1

export interface Grade {
  base: RGB; // lifted, tinted black — the darkest tone on screen
  shadow: RGB; // shadow tint
  mid: RGB; // dominant mid tone (from the art, or the scheme)
  accent: RGB; // single accent, readable on base
  text: RGB; // warm off-white for type
  textDim: RGB; // unsung type
  glow: RGB; // halation colour
  /** Second light colour of the frame (the backdrop's key light and bright bodies). */
  light: RGB;
  /** 0 = the backdrop uses the art's own hues; 1 = it tints the art's luminance with the scheme. */
  mono: number;
  /** OKLab lightness of the art's bright end (90th percentile); the backdrop lifts dark art by it. */
  lumHi: number;
  /** Which treatment produced this grade: 'art', 'art-amber', 'ember', or a scheme name. */
  scheme: string;
}

/** Track seed: `family` is shared by an album's tracks, `member` varies within it. */
export interface GradeSeed {
  family: string;
  member: string;
}

/** Seed for a track: album + artist as the family, title as the member. */
export function trackSeed(t: { title?: string | undefined; artist?: string | undefined; album?: string | undefined } | null): GradeSeed {
  const norm = (s: string | undefined): string => (s ?? '').trim().toLowerCase();
  const album = norm(t?.album);
  const artist = norm(t?.artist);
  const title = norm(t?.title);
  // No album: the title has to carry the family, or every single by an artist collapses to one scheme.
  return { family: album ? `${album}|${artist}` : `${title}|${artist}`, member: title };
}

const asSeed = (s: string | GradeSeed | undefined): GradeSeed =>
  typeof s === 'string' ? { family: s, member: '' } : s ?? { family: '', member: '' };

export interface PixelsLike {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

// ---------------------------------------------------------------------------
// Colour math
// ---------------------------------------------------------------------------

type Lab = [number, number, number];
type LCH = [number, number, number]; // L 0..1, C, h in degrees

const clamp = (v: number, lo = 0, hi = 1): number => (v < lo ? lo : v > hi ? hi : v);

export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

function linearToOklab(r: number, g: number, b: number): Lab {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToLinear(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function rgbToOklch(c: RGB): LCH {
  const [L, a, b] = linearToOklab(srgbToLinear(c[0]), srgbToLinear(c[1]), srgbToLinear(c[2]));
  return labToLch(L, a, b);
}

function labToLch(L: number, a: number, b: number): LCH {
  const C = Math.hypot(a, b);
  let h = (Math.atan2(b, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return [L, C, h];
}

const EPS = 1e-4;
function inGamut(lin: [number, number, number]): boolean {
  return lin[0] >= -EPS && lin[0] <= 1 + EPS && lin[1] >= -EPS && lin[1] <= 1 + EPS && lin[2] >= -EPS && lin[2] <= 1 + EPS;
}

/** OKLCH -> sRGB, reducing chroma (binary search) until it fits the gamut. */
export function oklchToRgb(L: number, C: number, h: number): RGB {
  const hr = (h * Math.PI) / 180;
  const ca = Math.cos(hr), sa = Math.sin(hr);
  L = clamp(L);
  let lin = oklabToLinear(L, C * ca, C * sa);
  if (!inGamut(lin)) {
    let lo = 0, hi = C;
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklabToLinear(L, mid * ca, mid * sa))) lo = mid;
      else hi = mid;
    }
    lin = oklabToLinear(L, lo * ca, lo * sa);
  }
  return [linearToSrgb(clamp(lin[0])), linearToSrgb(clamp(lin[1])), linearToSrgb(clamp(lin[2]))];
}

/** WCAG relative luminance of an sRGB colour. */
export function luminance(c: RGB): number {
  return 0.2126 * srgbToLinear(c[0]) + 0.7152 * srgbToLinear(c[1]) + 0.0722 * srgbToLinear(c[2]);
}

/** WCAG contrast ratio (>= 1). */
export function contrast(a: RGB, b: RGB): number {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function hueDist(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** Move hue `from` toward `to` by fraction t along the short arc. */
function hueLerp(from: number, to: number, t: number): number {
  let d = ((to - from + 540) % 360) - 180;
  return (from + d * t + 360) % 360;
}

/** Raise lightness (keeping hue, letting gamut mapping trim chroma) until contrast vs `bg` >= target. */
function liftToContrast(L: number, C: number, h: number, bg: RGB, target: number, maxL: number): RGB {
  let c = oklchToRgb(L, C, h);
  if (contrast(c, bg) >= target) return c;
  let lo = L, hi = maxL;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (contrast(oklchToRgb(mid, C, h), bg) >= target) hi = mid;
    else lo = mid;
  }
  return oklchToRgb(hi, C, h);
}


/** Euclidean distance in OKLab between two sRGB colours (a just-noticeable difference is ~0.02). */
export function oklabDist(x: RGB, y: RGB): number {
  const a = linearToOklab(srgbToLinear(x[0]), srgbToLinear(x[1]), srgbToLinear(x[2]));
  const b = linearToOklab(srgbToLinear(y[0]), srgbToLinear(y[1]), srgbToLinear(y[2]));
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * An off-white type colour leaning toward hue `h` by chroma `c` (<= 0.035),
 * lifted until it holds `target` contrast on `bg`. Used by looks that tint
 * their type (cool steel, rose) without leaving the off-white family.
 */
export function tintedText(h: number, c: number, bg: RGB, target = 12, startL = 0.95, maxL = 0.975): RGB {
  return liftToContrast(startL, Math.min(0.035, c), h, bg, target, maxL);
}

// ---------------------------------------------------------------------------
// Grade derivation (shared by every path)
// ---------------------------------------------------------------------------

interface GradeInputs {
  baseH: number; baseC: number;             // shadow / base tint (raw chroma of the source)
  midL: number; midC: number; midH: number; // the field's dominant colour, already graded
  accL: number; accC: number; accH: number; // accent candidate
  lightC: number; lightH: number;           // second light
  glowH: number;
  meanL: number;                            // overall art lightness (OKLab L)
  shadowH?: number;                         // explicit shadow hue (else between base and mid)
  mono: number;
  lumHi: number;
  scheme: string;
}

function deriveGrade(p: GradeInputs): Grade {
  // Base: lifted tinted near-black. Brighter covers get a slightly higher floor
  // so the backdrop doesn't feel like a hole cut in them.
  const baseL = 0.115 + 0.03 * clamp((p.meanL - 0.3) / 0.5);
  const baseC = clamp(0.012 + p.baseC * 0.35, 0.012, 0.034);
  const base = oklchToRgb(baseL, baseC, p.baseH);

  const shadow = oklchToRgb(baseL + 0.075, clamp(0.02 + p.baseC * 0.5, 0.02, 0.055), p.shadowH ?? hueLerp(p.baseH, p.midH, 0.25));

  // Mid: lightness in a backdrop-friendly band, chroma between a floor (lit, not murk) and a cap (graded, not neon).
  const mid = oklchToRgb(clamp(p.midL, 0.3, 0.5), clamp(p.midC, 0, 0.11), p.midH);

  // Second light: brighter than mid, restrained chroma.
  const light = oklchToRgb(0.66, clamp(p.lightC, 0.03, 0.14), p.lightH);

  // Accent: keep its hue, restrain chroma, then lift until it reads on base
  // (5.5:1 on base so it still clears 3:1 on the lit stage behind the type).
  const accent = liftToContrast(clamp(p.accL, 0.62, 0.82), Math.min(p.accC, 0.15), p.accH, base, 5.5, 0.96);

  // Text: warm off-white. A whisper of the accent hue only if it's warm-ish.
  const warmH = hueDist(p.accH, 70) < 60 ? hueLerp(78, p.accH, 0.3) : 78;
  const text = liftToContrast(0.95, 0.02, warmH, base, 12, 0.975);

  // Unsung type: same hue, held back; still comfortably readable.
  const textDim = liftToContrast(0.62, 0.018, warmH, base, 5.5, 0.9);

  const glow = oklchToRgb(0.74, clamp(0.05 + p.accC * 0.4, 0.05, 0.12), p.glowH);

  return { base, shadow, mid, accent, text, textDim, glow, light, mono: clamp(p.mono), lumHi: clamp(p.lumHi, 0.05, 1), scheme: p.scheme };
}

/** Halation hue: warm, pulled toward the accent/dominant so it blooms like film (never through green). */
function warmGlowH(accH: number, domH: number): number {
  return hueDist(accH, 50) < 80 ? hueLerp(50, accH, 0.35) : hueDist(domH, 50) < 80 ? hueLerp(50, domH, 0.25) : 45;
}

// ---------------------------------------------------------------------------
// Schemes: for covers with no usable colour
// ---------------------------------------------------------------------------

interface Scheme {
  name: string;
  baseH: number; baseC: number;
  midH: number; midC: number; midL: number;
  lightH: number; lightC: number;
  accH: number; accC: number;
  glowH: number;
}

/**
 * Hand-built cinematic schemes. Each pairs a field colour with a light of a
 * clearly different hue, so the frame always has two colours and a sense of
 * light. Their field colours are >= 0.1 apart in OKLab (tested).
 */
export const SCHEMES: readonly Scheme[] = [
  { name: 'midnight-amber', baseH: 262, baseC: 0.05, midH: 258, midC: 0.11, midL: 0.4, lightH: 68, lightC: 0.13, accH: 72, accC: 0.14, glowH: 62 },
  { name: 'oxblood-rose', baseH: 18, baseC: 0.05, midH: 22, midC: 0.11, midL: 0.36, lightH: 352, lightC: 0.12, accH: 358, accC: 0.13, glowH: 28 },
  { name: 'emerald-gold', baseH: 172, baseC: 0.045, midH: 162, midC: 0.1, midL: 0.42, lightH: 92, lightC: 0.12, accH: 90, accC: 0.13, glowH: 78 },
  { name: 'violet-cyan', baseH: 296, baseC: 0.05, midH: 302, midC: 0.11, midL: 0.38, lightH: 205, lightC: 0.11, accH: 200, accC: 0.12, glowH: 320 },
  { name: 'steel-copper', baseH: 222, baseC: 0.045, midH: 214, midC: 0.09, midL: 0.44, lightH: 40, lightC: 0.11, accH: 42, accC: 0.13, glowH: 48 },
  { name: 'ink-orange', baseH: 266, baseC: 0.04, midH: 48, midC: 0.11, midL: 0.4, lightH: 62, lightC: 0.14, accH: 52, accC: 0.15, glowH: 50 },
  { name: 'plum-peach', baseH: 330, baseC: 0.045, midH: 336, midC: 0.11, midL: 0.37, lightH: 58, lightC: 0.1, accH: 50, accC: 0.12, glowH: 45 },
];

/** Scheme index for a seed family (exported for tests). */
export const schemeIndex = (family: string): number => hash(family, 0x5eed) % SCHEMES.length;

/** Small, deterministic within-family variation from the member (title). */
function jitter(member: string): { h: number; l: number; light: number } {
  if (!member) return { h: 0, l: 0, light: 0 };
  const h = hash(member, 0x7e11);
  return {
    h: ((h & 0xff) / 255 - 0.5) * 16, // +-8 deg
    l: (((h >>> 8) & 0xff) / 255 - 0.5) * 0.05, // +-0.025 L
    light: (((h >>> 16) & 0xff) / 255 - 0.5) * 20, // +-10 deg on the light
  };
}

function fromScheme(s: Scheme, seed: GradeSeed, meanL: number, lumHi: number, mono: number): Grade {
  const j = jitter(seed.member);
  const midH = (s.midH + j.h + 360) % 360;
  return deriveGrade({
    baseH: (s.baseH + j.h * 0.5 + 360) % 360, baseC: s.baseC,
    midL: s.midL + j.l, midC: s.midC, midH,
    accL: 0.74, accC: s.accC, accH: (s.accH + j.light * 0.5 + 360) % 360,
    lightC: s.lightC, lightH: (s.lightH + j.light + 360) % 360,
    glowH: s.glowH,
    meanL, mono, lumHi,
    scheme: s.name,
  });
}

/** Scheme built around one small vivid detail (red eyes on black: charcoal and ember). */
function fromDetail(acc: Vivid, seed: GradeSeed, meanL: number, lumHi: number): Grade {
  const j = jitter(seed.member);
  const h = acc.h;
  // The family seed picks the shadow: warm charcoal or cool ink under the same ember.
  const red = hueDist(h, 28) < 45;
  // A red detail always sits on cool charcoal (warm charcoal under red reads as brown); other hues vary by album.
  const cool = red || (hash(seed.family, 0xc001) & 1) === 1;
  // Red detail: crimson field (never toward orange-brown at low light) under an ember-orange light.
  const midH = red ? 14 : h - 4;
  return deriveGrade({
    baseH: cool ? 255 : (h + 360) % 360, baseC: cool ? 0.03 : 0.012,
    midL: 0.36 + j.l, midC: 0.11, midH: (midH + j.h * 0.5 + 360) % 360,
    accL: Math.max(acc.L, 0.66), accC: Math.max(acc.C, 0.12), accH: h,
    lightC: 0.14, lightH: ((red ? 38 : h + 20) + j.light * 0.5 + 360) % 360,
    glowH: red ? hueLerp(h, 50, 0.4) : warmGlowH(h, h),
    ...(red ? { shadowH: 250 } : {}),
    meanL, mono: 1, lumHi,
    scheme: red ? 'ember' : 'spark',
  });
}

// ---------------------------------------------------------------------------
// Clustering
// ---------------------------------------------------------------------------

interface Cluster { L: number; a: number; b: number; n: number; C: number; h: number }

const K = 6;
const ITER = 10;
const MAX_SAMPLES = 4096;

function kmeans(px: Float64Array, count: number): Cluster[] {
  // Farthest-point seeding from the sample nearest the mean: deterministic and
  // gives well-spread centres.
  let mL = 0, ma = 0, mb = 0;
  for (let i = 0; i < count; i++) { mL += px[i * 3]!; ma += px[i * 3 + 1]!; mb += px[i * 3 + 2]!; }
  mL /= count; ma /= count; mb /= count;
  const dist2 = (i: number, L: number, a: number, b: number): number => {
    const dL = px[i * 3]! - L, da = px[i * 3 + 1]! - a, db = px[i * 3 + 2]! - b;
    return dL * dL + da * da + db * db;
  };
  let first = 0, best = Infinity;
  for (let i = 0; i < count; i++) { const d = dist2(i, mL, ma, mb); if (d < best) { best = d; first = i; } }
  const cen: number[] = [px[first * 3]!, px[first * 3 + 1]!, px[first * 3 + 2]!];
  const minD = new Float64Array(count).fill(Infinity);
  let k = 1;
  while (k < K) {
    const cL = cen[(k - 1) * 3]!, ca = cen[(k - 1) * 3 + 1]!, cb = cen[(k - 1) * 3 + 2]!;
    let far = -1, farD = 0;
    for (let i = 0; i < count; i++) {
      const d = dist2(i, cL, ca, cb);
      if (d < minD[i]!) minD[i] = d;
      if (minD[i]! > farD) { farD = minD[i]!; far = i; }
    }
    if (far < 0 || farD < 1e-6) break; // fewer distinct colours than K
    cen.push(px[far * 3]!, px[far * 3 + 1]!, px[far * 3 + 2]!);
    k++;
  }

  const sums = new Float64Array(k * 4);
  for (let it = 0; it < ITER; it++) {
    sums.fill(0);
    for (let i = 0; i < count; i++) {
      let bi = 0, bd = Infinity;
      for (let c = 0; c < k; c++) {
        const d = dist2(i, cen[c * 3]!, cen[c * 3 + 1]!, cen[c * 3 + 2]!);
        if (d < bd) { bd = d; bi = c; }
      }
      sums[bi * 4]! += px[i * 3]!;
      sums[bi * 4 + 1]! += px[i * 3 + 1]!;
      sums[bi * 4 + 2]! += px[i * 3 + 2]!;
      sums[bi * 4 + 3]! += 1;
    }
    for (let c = 0; c < k; c++) {
      const n = sums[c * 4 + 3]!;
      if (n > 0) { cen[c * 3] = sums[c * 4]! / n; cen[c * 3 + 1] = sums[c * 4 + 1]! / n; cen[c * 3 + 2] = sums[c * 4 + 2]! / n; }
    }
  }

  const out: Cluster[] = [];
  for (let c = 0; c < k; c++) {
    const n = sums[c * 4 + 3]!;
    if (n <= 0) continue;
    const L = cen[c * 3]!, a = cen[c * 3 + 1]!, b = cen[c * 3 + 2]!;
    const [, C, h] = labToLch(L, a, b);
    out.push({ L, a, b, n: n / count, C, h });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Vivid detail: weighs chroma, not population
// ---------------------------------------------------------------------------

interface Vivid { L: number; C: number; h: number; frac: number }

/** Minimum share of the image a vivid detail needs (0.12%: two small eyes on a 64 px cover). */
const VIVID_MIN_FRAC = 0.0012;
const VIVID_C = 0.1;

/**
 * The most chromatic hue present in the image, however small: a C^2-weighted
 * hue histogram over vivid pixels, peak bin smoothed with its neighbours, then
 * the mean colour of the vivid pixels near that hue.
 */
function vividDetail(px: Float64Array, count: number): Vivid | null {
  const BINS = 24;
  const hist = new Float64Array(BINS);
  let nViv = 0;
  for (let i = 0; i < count; i++) {
    const L = px[i * 3]!, a = px[i * 3 + 1]!, b = px[i * 3 + 2]!;
    const C = Math.hypot(a, b);
    if (C < VIVID_C || L < 0.3) continue;
    nViv++;
    let h = (Math.atan2(b, a) * 180) / Math.PI;
    if (h < 0) h += 360;
    hist[Math.floor(h / (360 / BINS)) % BINS]! += C * C;
  }
  if (nViv / count < VIVID_MIN_FRAC) return null;
  let pk = 0, pkV = -1;
  for (let i = 0; i < BINS; i++) {
    const v = hist[i]! + 0.5 * (hist[(i + 1) % BINS]! + hist[(i + BINS - 1) % BINS]!);
    if (v > pkV) { pkV = v; pk = i; }
  }
  const pkH = (pk + 0.5) * (360 / BINS);
  let sL = 0, sa = 0, sb = 0, sw = 0, n = 0;
  for (let i = 0; i < count; i++) {
    const L = px[i * 3]!, a = px[i * 3 + 1]!, b = px[i * 3 + 2]!;
    const C = Math.hypot(a, b);
    if (C < VIVID_C || L < 0.3) continue;
    let h = (Math.atan2(b, a) * 180) / Math.PI;
    if (h < 0) h += 360;
    if (hueDist(h, pkH) > 25) continue;
    const w = C * C;
    sL += L * w; sa += a * w; sb += b * w; sw += w; n++;
  }
  if (sw <= 0 || n / count < VIVID_MIN_FRAC * 0.75) return null;
  const [L, C, h] = labToLch(sL / sw, sa / sw, sb / sw);
  return { L, C, h, frac: n / count };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Warm-cool splits for warm, muted covers: the field's hue is pulled toward midH. */
/**
 * Orange at low light IS brown, so the cover's warmth goes into the light,
 * and the field takes a deep hue that makes that light glow.
 */
const WARM_SPLITS = [
  { name: 'amber', midH: 285, shadowH: 272, lightH: 75 }, // amber light over indigo
] as const;

/** Below this colourfulness a cover has no usable hue of its own. */
const MONO_HI = 0.034;
const MONO_LO = 0.016;

export function extractGrade(pixels: PixelsLike, seedIn?: string | GradeSeed): Grade {
  const seed = asSeed(seedIn);
  const { data, width, height } = pixels;
  const total = Math.min(width * height, Math.floor(data.length / 4));
  const step = Math.max(1, Math.ceil(total / MAX_SAMPLES));
  const px = new Float64Array(Math.ceil(total / step) * 3);
  const Ls: number[] = [];
  let count = 0, sumL = 0, sumC = 0;
  for (let i = 0; i < total; i += step) {
    const o = i * 4;
    if (data[o + 3]! < 128) continue;
    const lab = linearToOklab(srgbToLinear(data[o]! / 255), srgbToLinear(data[o + 1]! / 255), srgbToLinear(data[o + 2]! / 255));
    px[count * 3] = lab[0]; px[count * 3 + 1] = lab[1]; px[count * 3 + 2] = lab[2];
    sumL += lab[0];
    sumC += Math.hypot(lab[1], lab[2]);
    Ls.push(lab[0]);
    count++;
  }
  if (count === 0) return gradeFromSeed(seed);
  Ls.sort((a, b) => a - b);
  const meanL = sumL / count;
  const lumHi = Ls[Math.floor(count * 0.9)]!;
  const vivid = vividDetail(px, count);

  // Colourfulness: mean chroma, or the vivid share when a bright detail sits on a neutral field (808s).
  const colourful = Math.max(sumC / count, (vivid?.frac ?? 0) * 0.4);
  const mono = clamp((MONO_HI - colourful) / (MONO_HI - MONO_LO));

  if (mono >= 0.5) {
    // No usable colour of its own. A small vivid detail sets the scheme; otherwise the seed does.
    if (vivid) return fromDetail(vivid, seed, meanL, lumHi);
    return fromScheme(SCHEMES[schemeIndex(seed.family)]!, seed, meanL, lumHi, 1);
  }

  const clusters = kmeans(px, count);

  // Dominant mid tone: population, favouring mid lightness and a little colour
  // (a big black border shouldn't win over the picture inside it).
  let dom = clusters[0]!, domScore = -Infinity;
  for (const c of clusters) {
    const midness = 1 - clamp(Math.abs(c.L - 0.55) / 0.5);
    const s = c.n * (0.35 + midness) * (0.25 + 10 * Math.min(c.C, 0.12));
    if (s > domScore) { domScore = s; dom = c; }
  }
  // A dark cover's hue is real even though its chroma is small: judge it relative to lightness.
  const hueReliable = dom.C >= 0.015 || dom.C / Math.max(dom.L, 0.1) >= 0.08;

  // Accent: chroma first. A cluster with a real presence, or the vivid detail.
  let acc: { L: number; C: number; h: number } | null = null, accScore = -Infinity;
  for (const c of clusters) {
    if (c === dom || c.n < 0.015 || c.C < 0.04) continue;
    const sep = !hueReliable ? 180 : hueDist(c.h, dom.h);
    if (sep < 35) continue;
    const s = c.C * c.C * Math.pow(c.n, 0.25) * (1 - 0.6 * clamp(Math.abs(c.L - 0.65) / 0.5));
    if (s > accScore) { accScore = s; acc = c; }
  }
  if (vivid && (!hueReliable || hueDist(vivid.h, dom.h) >= 35)) {
    const s = vivid.C * vivid.C * Math.pow(vivid.frac, 0.25) * (1 - 0.6 * clamp(Math.abs(vivid.L - 0.65) / 0.5));
    if (s > accScore) { accScore = s; acc = vivid; }
  }

  // Shadow hue: from the darkest cluster with some colour, else the dominant.
  let darkest: Cluster | null = null;
  for (const c of clusters) if (c.C >= 0.015 && c.n >= 0.02 && (!darkest || c.L < darkest.L)) darkest = c;
  let shadowH = darkest ? darkest.h : hueReliable ? dom.h : 250;
  let shadowC = darkest ? darkest.C : 0.012;

  let midH = dom.h;
  // Lit, not murk: a chroma floor, scaled by how sure we are of the hue.
  let midC = Math.max(dom.C * 1.2, 0.075 * (1 - mono * 0.6));
  let midL = 0.3 + (dom.L - 0.3) * 0.45;
  let scheme = 'art';

  // The brown guard. A warm, muted dominant on a dark cover grades as murky
  // brown; grade it instead as amber/copper light over cool ink shadows (the
  // classic warm-cool split), unless the cover has its own cool shadows.
  const warmMuted = hueDist(dom.h, 62) < 42 && dom.C < 0.075;
  let warmLight = -1;
  let shadowOverride = -1;
  if (warmMuted) {
    midC = Math.max(midC, 0.095);
    midL = Math.max(midL, 0.4);
    if (acc && acc.C >= 0.08 && hueDist(acc.h, 25) < 35) {
      // A red detail on a warm, dark cover (After Hours): ember -- crimson field, cool charcoal shadows.
      scheme = 'art-ember';
      midH = 12;
      warmLight = (acc.h + 12) % 360;
      shadowH = 250; shadowC = 0.03; shadowOverride = 250;
    } else {
      const split = WARM_SPLITS[hash(seed.family, 0xa3b) % WARM_SPLITS.length]!;
      scheme = `art-${split.name}`;
      midH = split.midH;
      warmLight = split.lightH;
      const coolShadow = darkest && hueDist(darkest.h, split.shadowH) < 60 && darkest.C >= 0.02;
      if (!coolShadow) { shadowH = split.shadowH; shadowC = Math.max(shadowC, 0.04); }
    }
  }
  // The olive guard: a dark yellow-green reads as murk; grade it as forest green.
  if (!warmMuted && hueReliable && hueDist(dom.h, 112) < 20 && dom.C < 0.09) {
    midH = hueLerp(dom.h, 148, 0.75);
    midC = Math.max(midC, 0.09);
    midL = Math.max(midL, 0.36);
  }

  let accL: number, accC: number, accH: number;
  if (acc) {
    accL = acc.L; accC = acc.C; accH = acc.h;
  } else {
    // Monochromatic cover: same family, the most vivid version of it, nudged so the accent separates from the field.
    let vividC = dom;
    for (const c of clusters) if (c.C > vividC.C) vividC = c;
    accL = Math.max(vividC.L, 0.7); accC = Math.max(vividC.C, 0.1); accH = hueLerp(vividC.h, 70, 0.25);
  }

  // Second light: the accent's hue if it is clearly separate, else the strongest
  // other hue in the cover, else a hue turned from the dominant.
  let lightH = accH, lightC = Math.max(0.07, Math.min(accC, 0.13));
  if (hueDist(accH, midH) < 30) {
    let other: Cluster | null = null;
    for (const c of clusters) if (c !== dom && c.n >= 0.04 && c.C >= 0.03 && hueDist(c.h, midH) >= 40 && (!other || c.C * c.n > other.C * other.n)) other = c;
    if (other) { lightH = other.h; lightC = Math.max(0.07, other.C); }
    else { lightH = warmMuted ? warmLight : (midH + (hueDist(midH, 60) < 90 ? 35 : -35) + 360) % 360; }
  }
  if (warmMuted && !acc) lightH = warmLight;

  return deriveGrade({
    baseH: shadowH, baseC: shadowC,
    midL, midC, midH,
    accL, accC, accH,
    lightC, lightH,
    glowH: warmGlowH(accH, midH),
    ...(shadowOverride >= 0 ? { shadowH: shadowOverride } : {}),
    meanL, lumHi,
    // A warm muted cover's own browns would drive the field: lay the split over its luminance instead.
    mono: warmMuted ? Math.max(mono, 0.7) : mono,
    scheme,
  });
}

/** Deterministic, handsome grade when there is no art (seed = album + artist, title). */
export function gradeFromSeed(seedIn: string | GradeSeed): Grade {
  const seed = asSeed(seedIn);
  return fromScheme(SCHEMES[schemeIndex(seed.family)]!, seed, 0.3, 0.6, 1);
}
