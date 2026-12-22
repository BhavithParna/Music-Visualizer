/**
 * A track's Look: its own title sequence.
 *
 * One small, typed object, derived deterministically from the track (seed:
 * album + artist as the family, title as the member) and from what the lyrics
 * say about the song (pace, held notes, sync level). Layout, type, motion and
 * the backdrop all read it, so two songs differ in every layer at once -- a
 * dense rap track set in condensed caps that slams and whips, a ballad in a
 * display serif that tracks in and breathes -- while each stays restrained.
 *
 * Pure: no DOM, no randomness that isn't seeded. The same track always gets
 * the same look. Colours are NOT part of the derivation (the grade arrives
 * later, asynchronously, from the cover): `lookColours(look, grade)` resolves
 * them, so a grade can arrive without re-laying-out anything.
 *
 * Tracks on one album are siblings: the album seed picks a primary and a
 * secondary family and the backdrop's composition, the title varies the
 * details (case, tracking, accent use, light placement), and the song's pace
 * can move a track to its album's secondary family -- or, at the extremes, to
 * the family that suits it (a flat-out verse never gets the italic serif).
 */
import type { LyricDoc } from '@lyricroom/shared';
import { contrast, rgbToOklch, tintedText, type Grade, type RGB } from './grade.js';
import { hash } from './layout/hero.js';
import type { BackdropLook } from './gl/backdrop.js';
import type { CameraMove, Entrance } from './motion/plan.js';

export type FamilyId = 'block' | 'poster' | 'serif' | 'wide' | 'italic';
export const FAMILIES: readonly FamilyId[] = ['block', 'poster', 'serif', 'wide', 'italic'];

export type TextCase = 'asis' | 'lower' | 'upper' | 'title';

/** One face as set: CSS family, weight, style, tracking (em) and case. */
export interface Face {
  family: string;
  weight: number;
  italic: boolean;
  tracking: number;
  case: TextCase;
}

export interface TypeLook {
  family: FamilyId;
  hero: Face;
  /** Words sung before/after the hero. */
  support: Face;
  /** Tiny rows of nothing but stopwords ("in the"). */
  small: Face;
  /** Sizes relative to the hero. */
  supportRatio: number;
  smallRatio: number;
  /** Gap between rows, hero-em, ink to ink. */
  rowGap: number;
  /** Gap between words in a row, in the row's em. */
  wordGap: number;
  /** Multiplier on the hero ceiling (a condensed face can stand taller). */
  heroScale: number;
  /** Variants this family can carry without looking wrong. */
  outline: boolean;
  chip: boolean;
  /** Support rows may switch to the support face's italic on some lines. */
  italicLines: boolean;
  /** Gloss on the letter fill (0..1). */
  sheen: number;
  /** CSS font specs to load before the first measure. */
  loads: string[];
  /** Identity of everything that affects layout: a change re-prepares phrases. */
  key: string;
}

export type AccentUse = 'hero' | 'chip' | 'sung' | 'none';
export type TextTint = 'warm' | 'neutral' | 'tinted';
export type GlowSource = 'grade' | 'accent' | 'light';

export interface ColourLook {
  /** How the accent is spent: on an occasional hero, on chips, on the word being sung, or not at all. */
  accentUse: AccentUse;
  /** Minimum phrases between accents (hero / chip use). */
  accentEvery: number;
  /** Type fill: the grade's warm off-white, a neutral one, or one leaning to the grade's light. */
  tint: TextTint;
  glowSource: GlowSource;
  /** Halation strength multiplier. */
  glowGain: number;
}

export type ExitStyle = 'cut' | 'soft' | 'punch';

export interface MotionLook {
  /** Multipliers on the entrance pool weights (0 removes an entrance). */
  weights: Record<Entrance, number>;
  /** Entrance duration multiplier: > 1 slower, more breath. */
  speed: number;
  /** Camera move amount multiplier, and which moves it prefers. */
  camera: number;
  cameraWeights: Record<CameraMove, number>;
  /** Handheld drift amount multiplier. */
  handheld: number;
  /** Slam shake and impact flash multipliers. */
  shake: number;
  flash: number;
  exit: ExitStyle;
  /** Motion smear amount multiplier (capped in the scene). */
  smear: number;
}

export interface Look {
  /** e.g. "serif/sung/tinted" -- for the overlay and the contact sheets. */
  name: string;
  family: FamilyId;
  type: TypeLook;
  colour: ColourLook;
  motion: MotionLook;
  backdrop: BackdropLook;
}

export interface TrackLike {
  title?: string | undefined;
  artist?: string | undefined;
  album?: string | undefined;
}

// ---------------------------------------------------------------------------
// What the lyrics say about the song
// ---------------------------------------------------------------------------

export interface LyricStats {
  /** Words per second while singing (median over lines). */
  wps: number;
  /** Share of words held >= 900 ms. */
  held: number;
  /** Only line timing (or interpolated words). */
  lineLevel: boolean;
}

export function lyricStats(doc: LyricDoc | null): LyricStats | null {
  if (!doc || doc.level === 'none' || doc.level === 'unsynced' || !doc.lines.length) return null;
  const rates: number[] = [];
  let words = 0;
  let held = 0;
  for (const line of doc.lines) {
    const ws = line.words.filter((w) => w.text.trim().length > 0);
    if (ws.length >= 2) {
      const span = Math.max(250, ws[ws.length - 1]!.endMs - ws[0]!.startMs);
      rates.push((ws.length * 1000) / span);
    }
    for (const w of ws) {
      words += 1;
      if (w.endMs - w.startMs >= 900) held += 1;
    }
  }
  rates.sort((a, b) => a - b);
  return {
    wps: rates.length ? rates[rates.length >> 1]! : 2,
    held: words ? held / words : 0,
    lineLevel: doc.level === 'line' || Boolean(doc.wordsInterpolated),
  };
}

// ---------------------------------------------------------------------------
// Families
// ---------------------------------------------------------------------------

const INTER = 'Inter Variable';

interface FamilyDef {
  hero: Face;
  support: Face;
  small: Face;
  supportRatio: number;
  smallRatio: number;
  rowGap: number;
  wordGap: number;
  heroScale: number;
  outline: boolean;
  chip: boolean;
  italicLines: boolean;
  sheen: number;
  /** Hero case alternatives the title picks between. */
  heroCases: TextCase[];
  accents: AccentUse[];
  tints: TextTint[];
  glows: GlowSource[];
  glowGain: number;
  motion: MotionLook;
  backdrop: Omit<BackdropLook, 'lightX' | 'lightY' | 'offsetX' | 'offsetY'>;
}

const W = (slam: number, whip: number, rise: number, flip: number, cascade: number, trackin: number, fade: number): Record<Entrance, number> =>
  ({ slam, whip, rise, flip, cascade, trackin, fade });
const CAM = (push: number, pull: number, drift: number): Record<CameraMove, number> =>
  ({ push, pull, driftL: drift, driftR: drift });

/**
 * Five typographic personalities. Each is tuned as a set -- tracking, case,
 * hero/support ratio and row spacing chosen for that face -- so a family reads
 * as deliberately designed rather than a font swapped into the same layout.
 */
export const FAMILY_DEFS: Record<FamilyId, FamilyDef> = {
  // Heavy grotesque: the reel's look. Punchy, everything available.
  block: {
    hero: { family: 'Archivo Black', weight: 400, italic: false, tracking: -0.03, case: 'asis' },
    support: { family: INTER, weight: 800, italic: false, tracking: -0.01, case: 'asis' },
    small: { family: INTER, weight: 700, italic: false, tracking: 0.16, case: 'upper' },
    supportRatio: 0.4, smallRatio: 0.24, rowGap: 0.1, wordGap: 0.24, heroScale: 1,
    outline: true, chip: true, italicLines: true, sheen: 1,
    heroCases: ['asis', 'lower'],
    accents: ['hero', 'chip', 'sung', 'hero'],
    tints: ['warm', 'warm', 'neutral'],
    glows: ['grade', 'accent'],
    glowGain: 1,
    motion: {
      weights: W(1, 1, 1, 1, 1, 1, 1), speed: 1, camera: 1, cameraWeights: CAM(1, 1, 1),
      handheld: 1, shake: 1, flash: 1, exit: 'cut', smear: 1,
    },
    backdrop: { flow: 1, scale: 1, streak: 1, grain: 0.05, bloom: 1, bodies: 1 },
  },
  // Tall condensed caps: posters, hard cuts. Rap that hits.
  poster: {
    hero: { family: 'Anton', weight: 400, italic: false, tracking: 0.01, case: 'upper' },
    support: { family: INTER, weight: 800, italic: false, tracking: 0.08, case: 'upper' },
    small: { family: INTER, weight: 700, italic: false, tracking: 0.24, case: 'upper' },
    supportRatio: 0.3, smallRatio: 0.2, rowGap: 0.07, wordGap: 0.3, heroScale: 1.16,
    outline: true, chip: true, italicLines: false, sheen: 0.6,
    heroCases: ['upper'],
    accents: ['chip', 'hero', 'sung', 'chip'],
    tints: ['neutral', 'warm'],
    glows: ['accent', 'grade'],
    glowGain: 0.85,
    motion: {
      weights: W(2.4, 2.2, 1.1, 0.5, 0.4, 0.1, 0), speed: 0.85, camera: 0.6, cameraWeights: CAM(1, 2, 0.5),
      handheld: 0.7, shake: 1.6, flash: 1.4, exit: 'punch', smear: 1.2,
    },
    backdrop: { flow: 1.25, scale: 1.2, streak: 1.5, grain: 0.062, bloom: 0.9, bodies: 1.05 },
  },
  // High-contrast display serif with its italic: ballads, R&B. Breathes.
  serif: {
    hero: { family: 'DM Serif Display', weight: 400, italic: false, tracking: -0.015, case: 'asis' },
    support: { family: 'DM Serif Display', weight: 400, italic: true, tracking: 0, case: 'asis' },
    small: { family: INTER, weight: 600, italic: false, tracking: 0.3, case: 'upper' },
    supportRatio: 0.42, smallRatio: 0.17, rowGap: 0.12, wordGap: 0.24, heroScale: 1.06,
    outline: false, chip: false, italicLines: false, sheen: 0.5,
    heroCases: ['asis', 'title'],
    accents: ['sung', 'hero', 'none'],
    tints: ['warm', 'tinted'],
    glows: ['grade', 'light'],
    glowGain: 1.1,
    motion: {
      weights: W(0.12, 0, 1.3, 0.3, 1, 2.4, 1.6), speed: 1.25, camera: 1.6, cameraWeights: CAM(3, 1, 0.6),
      handheld: 0.8, shake: 0.3, flash: 0.45, exit: 'soft', smear: 0.4,
    },
    backdrop: { flow: 0.72, scale: 0.85, streak: 0.55, grain: 0.045, bloom: 1.15, bodies: 1 },
  },
  // Wide geometric: electronic, pop. Clean, graphic, airy.
  wide: {
    hero: { family: 'Unbounded', weight: 800, italic: false, tracking: -0.035, case: 'lower' },
    support: { family: INTER, weight: 600, italic: false, tracking: 0.22, case: 'upper' },
    small: { family: INTER, weight: 600, italic: false, tracking: 0.3, case: 'upper' },
    supportRatio: 0.25, smallRatio: 0.19, rowGap: 0.16, wordGap: 0.34, heroScale: 0.92,
    outline: true, chip: true, italicLines: false, sheen: 0.8,
    heroCases: ['lower', 'upper'],
    accents: ['sung', 'chip', 'hero'],
    tints: ['neutral', 'tinted', 'warm'],
    glows: ['light', 'accent'],
    glowGain: 1,
    motion: {
      weights: W(0.9, 0.7, 2, 1.5, 1.6, 0.5, 0.2), speed: 1, camera: 1.1, cameraWeights: CAM(1, 1, 2),
      handheld: 0.9, shake: 0.7, flash: 1.1, exit: 'cut', smear: 1,
    },
    backdrop: { flow: 1.1, scale: 1.35, streak: 1.2, grain: 0.055, bloom: 1, bodies: 1.08 },
  },
  // Editorial italic serif: intimate, slow, soft light.
  italic: {
    hero: { family: 'Instrument Serif', weight: 400, italic: true, tracking: -0.01, case: 'lower' },
    support: { family: 'Instrument Serif', weight: 400, italic: true, tracking: 0, case: 'lower' },
    small: { family: INTER, weight: 500, italic: false, tracking: 0.34, case: 'upper' },
    supportRatio: 0.46, smallRatio: 0.15, rowGap: 0.05, wordGap: 0.22, heroScale: 1.22,
    outline: false, chip: false, italicLines: false, sheen: 0.3,
    heroCases: ['lower', 'asis'],
    accents: ['none', 'sung', 'none'],
    tints: ['warm', 'tinted'],
    glows: ['light', 'grade'],
    glowGain: 0.9,
    motion: {
      weights: W(0, 0, 1.1, 0.15, 1.2, 2.2, 2.2), speed: 1.35, camera: 1.7, cameraWeights: CAM(3, 1.2, 1),
      handheld: 1.3, shake: 0, flash: 0.25, exit: 'soft', smear: 0.3,
    },
    backdrop: { flow: 0.62, scale: 0.8, streak: 0.35, grain: 0.04, bloom: 1.2, bodies: 0.96 },
  },
};

/** Key light placements (uv, y down): the corner or edge the frame is lit from. */
const LIGHTS: readonly [number, number][] = [
  [0.18, 0.22], [0.82, 0.2], [0.5, 0.1], [0.14, 0.78], [0.86, 0.76], [0.5, 0.9], [0.1, 0.5], [0.9, 0.48],
];

const spec = (f: Face): string => `${f.italic ? 'italic ' : ''}${f.weight} 100px "${f.family}"`;

// ---------------------------------------------------------------------------
// Derivation
// ---------------------------------------------------------------------------

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const norm = (s: string | undefined): string => (s ?? '').trim().toLowerCase();

/** How well each family suits the song's pace and held notes (0..~1). */
function affinity(f: FamilyId, pace: number, held: number): number {
  switch (f) {
    case 'block': return 0.42 + 0.15 * pace;
    case 'poster': return 0.15 + 0.85 * pace - 0.4 * held;
    case 'serif': return 0.2 + 0.6 * (1 - pace) + 0.25 * held;
    case 'wide': return 0.5 - 0.5 * Math.abs(pace - 0.55);
    case 'italic': return 0.05 + 0.55 * (1 - pace) + 0.6 * held - 0.25 * pace;
  }
}

/** The family a track is set in (exported for tests). */
export function pickFamily(track: TrackLike | null, stats: LyricStats | null): FamilyId {
  const album = norm(track?.album);
  const artist = norm(track?.artist);
  const title = norm(track?.title);
  const fam = album ? `${album}|${artist}` : `${title}|${artist}`;
  const hf = hash(fam, 0xfa111);
  const primary = FAMILIES[hf % FAMILIES.length]!;
  const rest = FAMILIES.filter((f) => f !== primary);
  const secondary = rest[(hf >>> 8) % rest.length]!;
  // Pace: ~1.3 words/s is a ballad, ~4 a dense verse. Held: share of notes >= 0.9 s.
  const pace = stats ? clamp01((stats.wps - 1.3) / 2.7) : 0.5;
  const held = stats ? clamp01(stats.held / 0.22) : 0.25;
  const ht = hash(title, 0x7171e);
  let best: FamilyId = primary;
  let bestScore = -Infinity;
  FAMILIES.forEach((f, i) => {
    // Hard limits: a flat-out verse is never set in the serifs, a true ballad never in poster caps.
    if (stats && pace > 0.75 && (f === 'italic' || f === 'serif')) return;
    if (stats && pace < 0.2 && held > 0.3 && f === 'poster') return;
    const jitter = ((((ht >>> (i * 5)) & 31) / 31) - 0.5) * 0.24;
    // Affinity is damped so the album's own choice carries a moderate song; only a clear
    // ballad or a flat-out verse overrides it.
    const s = 0.7 * affinity(f, pace, held) + (f === primary ? 0.45 : f === secondary ? 0.22 : 0) + jitter;
    if (s > bestScore) { bestScore = s; best = f; }
  });
  return best;
}

export function deriveLook(track: TrackLike | null, stats: LyricStats | null): Look {
  const family = pickFamily(track, stats);
  const def = FAMILY_DEFS[family];
  const album = norm(track?.album);
  const artist = norm(track?.artist);
  const title = norm(track?.title);
  const fam = album ? `${album}|${artist}` : `${title}|${artist}`;
  const hf = hash(fam, 0xa1b);
  const ht = hash(`${title}|${fam}`, 0x717e);
  const bits = (h: number, shift: number, n: number): number => ((h >>> shift) & 0xffff) % n;

  // ---- type ----
  const heroCase = def.heroCases[bits(ht, 0, def.heroCases.length)]!;
  const tj = ((((ht >>> 4) & 0xff) / 255) - 0.5) * 0.012; // +-0.006 em
  const hero: Face = {
    ...def.hero,
    case: heroCase,
    // Caps want a touch more air than lower case.
    tracking: def.hero.tracking + tj + (heroCase === 'upper' && def.hero.case !== 'upper' ? 0.03 : 0),
  };
  const type: TypeLook = {
    family,
    hero,
    support: def.support,
    small: def.small,
    supportRatio: def.supportRatio,
    smallRatio: def.smallRatio,
    rowGap: def.rowGap,
    wordGap: def.wordGap,
    heroScale: def.heroScale,
    outline: def.outline,
    chip: def.chip,
    italicLines: def.italicLines,
    sheen: def.sheen,
    loads: [],
    key: '',
  };
  type.loads = [...new Set([spec(type.hero), spec(type.support), spec(type.small),
    ...(type.italicLines ? [spec({ ...type.support, italic: true })] : [])])];
  type.key = `${family}|${hero.case}|${hero.tracking.toFixed(4)}`;

  // ---- colour ----
  const accentUse = def.accents[bits(ht, 12, def.accents.length)]!;
  const colour: ColourLook = {
    accentUse: accentUse === 'chip' && !def.chip ? 'hero' : accentUse,
    accentEvery: 2 + bits(ht, 16, 3),
    tint: def.tints[bits(ht, 20, def.tints.length)]!,
    glowSource: def.glows[bits(hf, 4, def.glows.length)]!,
    glowGain: def.glowGain * (0.85 + 0.3 * (((ht >>> 24) & 0xff) / 255)),
  };

  // ---- motion: the family's character, a little varied by title ----
  const m = def.motion;
  const vary = (k: number, i: number): number => k * (0.8 + 0.4 * (((ht >>> (i * 3)) & 7) / 7));
  const weights = { ...m.weights };
  (Object.keys(weights) as Entrance[]).forEach((k, i) => { weights[k] = vary(weights[k], i); });
  const motion: MotionLook = { ...m, weights, speed: m.speed * (0.94 + 0.12 * (((hf >>> 12) & 0xff) / 255)) };
  // A slow song slows any family a little; a dense one quickens it.
  if (stats) motion.speed *= 1.08 - 0.16 * clamp01((stats.wps - 1.3) / 2.7);

  // ---- backdrop: album sets the composition and light, title nudges it ----
  const [lx, ly] = LIGHTS[bits(hf, 0, LIGHTS.length)]!;
  const nudge = (s: number): number => ((((ht >>> s) & 0xff) / 255) - 0.5) * 0.1;
  const backdrop: BackdropLook = {
    ...def.backdrop,
    flow: def.backdrop.flow * (stats ? 0.9 + 0.25 * clamp01((stats.wps - 1.3) / 2.7) : 1),
    lightX: lx + nudge(2),
    lightY: ly + nudge(10),
    offsetX: ((hf >>> 16) & 0xff) / 255 * 40 - 20 + nudge(18) * 4,
    offsetY: ((hf >>> 24) & 0xff) / 255 * 40 - 20 + nudge(26) * 4,
  };

  return { name: `${family}/${colour.accentUse}/${colour.tint}`, family, type, colour, motion, backdrop };
}

// ---------------------------------------------------------------------------
// Colours: the look applied to a grade
// ---------------------------------------------------------------------------

export interface LookColours {
  text: RGB;
  textDim: RGB;
  accent: RGB;
  glow: RGB;
}

const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/**
 * The type's colours for a look on a grade. Text stays in the off-white family
 * and keeps the grade's guarantees (>= 12:1 on base; dim >= 5.5:1).
 */
export function lookColours(look: Look, g: Grade): LookColours {
  let text = g.text;
  let textDim = g.textDim;
  if (look.colour.tint !== 'warm') {
    const [, lc, lh] = rgbToOklch(g.light ?? g.accent);
    const h = lc > 0.02 ? lh : 250;
    const c = look.colour.tint === 'tinted' ? 0.03 : 0.008;
    text = tintedText(h, c, g.base, 12);
    textDim = tintedText(h, c * 0.8, g.base, 5.5, 0.62, 0.9);
  }
  if (contrast(text, g.base) < 12) text = g.text;
  let glow = g.glow;
  if (look.colour.glowSource === 'accent') glow = mix(g.glow, g.accent, 0.6);
  else if (look.colour.glowSource === 'light' && g.light) glow = mix(g.glow, mix(g.light, [1, 1, 1], 0.25), 0.7);
  return { text, textDim, accent: g.accent, glow };
}
