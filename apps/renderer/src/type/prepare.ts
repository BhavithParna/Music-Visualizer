/**
 * Per-phrase preparation (once, ahead of time): compose, rasterise every word
 * into an atlas at device pixels, bake a quarter-res blurred glow atlas with the
 * same layout, and record per-letter slices so a word can be animated letter by
 * letter without losing kerning.
 *
 * Text is drawn WHITE; colour is applied in the shader, so the atlas is pure
 * coverage and premultiplied alpha stays exact (no dark or light fringes).
 * Cells are padded from real ink bounds plus the glow radius, so descenders,
 * italic overhang and negative tracking are never clipped.
 */
import type { LyricWord } from '@lyricroom/shared';
import { compose, type Composition, type Measure, type Placed, type Rect, type TypeSpec } from '../layout/compose.js';
import type { Beat } from '../motion/plan.js';
import { fontString, graphemes, OUTLINE_WIDTH } from './fonts.js';

export const GLOW_DOWN = 4;

export const enum Mode {
  Mask = 0,
  Color = 1,
  Solid = 2,
  Glow = 3,
  Streak = 4,
  Disc = 5,
}

export interface LetterRec {
  word: number;
  /** Rest quad, device px. */
  x: number;
  y: number;
  w: number;
  h: number;
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  /** Quad left/right in word-local px (relative to the word origin), for the wipe. */
  wx0: number;
  wx1: number;
  /** Letter centre minus word ink centre, px. */
  cx: number;
  /** Index within its word, and within the phrase. */
  li: number;
  gi: number;
}

export interface WordRec {
  placed: Placed;
  mode: Mode;
  firstLetter: number;
  nLetters: number;
  /** Order for staggers (reading order). */
  order: number;
  /** Ink centre, device px. */
  cx: number;
  cy: number;
  /** Sung timing; NaN for glyphs and line-level phrases. */
  start: number;
  end: number;
  /** Wipe keyframes: time (ms) -> word-local x (px). */
  wipeT: Float64Array;
  wipeX: Float64Array;
  feather: number;
  /** Held-note emphasis amount (AMLL rule), 0 for none. */
  held: number;
  heldGlow: number;
  heldDur: number;
}

export interface PreparedPhrase {
  beat: number;
  comp: Composition;
  words: WordRec[];
  letters: LetterRec[];
  /** Block ink centre, device px. */
  cx: number;
  cy: number;
  atlas: HTMLCanvasElement | null;
  glow: HTMLCanvasElement | null;
  atlasW: number;
  atlasH: number;
  bytes: number;
  /** GPU side, filled in on upload. */
  tex: WebGLTexture | null;
  glowTex: WebGLTexture | null;
}

export interface PrepareInput {
  beat: Beat;
  words: LyricWord[];
  /** Words as displayed when the phrase has no word timing. */
  fallbackText: string;
  viewport: { w: number; h: number; portrait: boolean };
  measure: Measure;
  maxTexture: number;
  /** Last word of its lyric line (held-note emphasis is stronger there). */
  endsLine: boolean;
  /** The track's typographic family. */
  type?: TypeSpec | undefined;
}

/** AMLL's held-note rule: >= 1 s, 2..7 letters. Returns [amount, glow]. */
export function heldAmount(durMs: number, letters: number, endsLine: boolean): [number, number] {
  if (durMs < 1000 || letters < 2 || letters > 7) return [0, 0];
  const du = Math.max(1000, durMs);
  const curve = (v: number): number => (v > 1 ? Math.sqrt(v) : v * v * v);
  let amount = curve(du / 2000) * 0.6;
  let glow = curve(du / 3000) * 0.5;
  if (endsLine) {
    amount *= 1.6;
    glow *= 1.5;
  }
  return [Math.min(1.2, amount), Math.min(0.8, glow)];
}

/**
 * Wipe keyframes for one word: piecewise by syllable when the provider timed
 * syllables (so the sweep tracks the vocal inside "Crenshaw"), else linear.
 * x runs from (ink left - feather) to (ink right + feather), word-local.
 */
export function wipeKeys(
  word: LyricWord,
  stopsLocal: number[],
  inkL: number,
  inkR: number,
  feather: number,
  endEarlyMs: number,
): { t: Float64Array; x: Float64Array } {
  const n = stopsLocal.length - 1;
  const X = (c: number): number => (c <= 0 ? inkL - feather : c >= n ? inkR + feather : stopsLocal[c]!);
  const end = Math.max(word.startMs + 1, word.endMs - endEarlyMs);
  const syl = word.syllables;
  if (!syl || syl.length < 2) {
    return { t: Float64Array.of(word.startMs, end), x: Float64Array.of(X(0), X(n)) };
  }
  const t: number[] = [];
  const x: number[] = [];
  let c = 0;
  let cum = 0;
  const total = syl.reduce((a, s) => a + Math.max(1, graphemes(s.text.trim()).length), 0);
  syl.forEach((s, k) => {
    cum += Math.max(1, graphemes(s.text.trim()).length);
    // Syllable text and display text can differ (caps, punctuation): map by share of characters.
    const c1 = k === syl.length - 1 ? n : Math.min(n, Math.max(c, Math.round((cum / total) * n)));
    const s0 = Math.max(word.startMs, s.startMs);
    const s1 = Math.min(end, Math.max(s0 + 1, s.endMs));
    t.push(s0, s1);
    x.push(X(c), X(c1));
    c = c1;
  });
  // Monotonic in time; a degenerate syllable collapses harmlessly.
  for (let i = 1; i < t.length; i += 1) if (t[i]! < t[i - 1]!) t[i] = t[i - 1]!;
  return { t: Float64Array.from(t), x: Float64Array.from(x) };
}

/** Evaluate piecewise-linear keys (hold before first / after last). */
export function evalKeys(t: Float64Array, x: Float64Array, at: number): number {
  const n = t.length;
  if (at <= t[0]!) return x[0]!;
  if (at >= t[n - 1]!) return x[n - 1]!;
  for (let i = 1; i < n; i += 1) {
    if (at < t[i]!) {
      const span = t[i]! - t[i - 1]!;
      const f = span > 0 ? (at - t[i - 1]!) / span : 1;
      return x[i - 1]! + (x[i]! - x[i - 1]!) * f;
    }
  }
  return x[n - 1]!;
}

interface Cell {
  p: Placed;
  /** Grapheme text drawn in this cell. */
  text: string;
  /** Grapheme index within the word (0 for a glyph). */
  k: number;
  /** Absolute text origin x (fractional: kerned advance), baseline y is p.y. */
  ox: number;
  /** Screen rect at rest (whole px). */
  abs: Rect;
  ax: number;
  ay: number;
}

/** Shelf-pack cells; returns atlas size (multiples of GLOW_DOWN). */
function pack(cells: Cell[], maxW: number): { w: number; h: number } {
  const GUT = GLOW_DOWN * 2;
  const order = [...cells].sort((a, b) => (b.abs.b - b.abs.t) - (a.abs.b - a.abs.t));
  const widest = Math.max(...cells.map((c) => c.abs.r - c.abs.l));
  const limit = Math.max(widest, Math.min(maxW, 4096));
  let x = 0;
  let y = 0;
  let shelf = 0;
  let w = 0;
  for (const c of order) {
    const cw = c.abs.r - c.abs.l;
    const ch = c.abs.b - c.abs.t;
    if (x > 0 && x + cw > limit) {
      x = 0;
      y += shelf + GUT;
      shelf = 0;
    }
    // Cells start on the glow grid so the glow atlas shares their UVs exactly.
    c.ax = x;
    c.ay = y;
    x += Math.ceil((cw + GUT) / GLOW_DOWN) * GLOW_DOWN;
    shelf = Math.max(shelf, Math.ceil(ch / GLOW_DOWN) * GLOW_DOWN);
    w = Math.max(w, c.ax + cw);
  }
  const up = (v: number): number => Math.max(GLOW_DOWN, Math.ceil(v / GLOW_DOWN) * GLOW_DOWN);
  return { w: up(w), h: up(y + shelf) };
}

/** Padding around ink: room for the glow blur (3 sigma) and anti-aliasing. */
const padFor = (size: number): number => Math.ceil(size * 0.2) + 4;
const GLOW_SIGMA = 0.062;

export function preparePhrase(input: PrepareInput): PreparedPhrase {
  const { beat, viewport, measure } = input;
  const v = beat.variants;
  const timedWords = input.words.filter((w) => w.text.trim().length > 0 && !w.glue);
  const texts = timedWords.length
    ? timedWords.map((w) => w.text.trim())
    : input.fallbackText.split(/\s+/).filter(Boolean);

  const comp = compose(
    {
      words: texts,
      heroIndex: Math.min(v.heroIndex, Math.max(0, texts.length - 1)),
      glyph: v.glyph,
      chip: v.chip,
      outline: v.outline,
      heroAccent: v.heroAccent,
      italicSupport: v.italicSupport,
      capsSmall: v.capsSmall,
      align: v.align,
      energy: beat.energy,
      viewport,
      type: input.type,
    },
    measure,
  );

  // ---- one cell per letter, padded from the letter's REAL ink -----------------
  // Each grapheme is drawn on its own at its kerned origin, so letters can
  // separate (cascade, held-note spread) without ever showing a cut edge, and
  // overlapping glyphs (negative tracking, italics) are each complete.
  const scratch = document.createElement('canvas');
  scratch.width = scratch.height = 4;
  const m = scratch.getContext('2d')!;
  const reading = [...comp.placed].sort((a, b) => a.row - b.row || a.x - b.x);
  const cells: Cell[] = [];
  const byWord: Cell[][] = [];
  for (const p of reading) {
    const isGlyph = p.role === 'glyph';
    const g = isGlyph ? [p.text] : graphemes(p.text);
    const pad = padFor(p.size);
    m.font = fontString(p.style, p.size);
    const list: Cell[] = [];
    g.forEach((text, k) => {
      const ox = isGlyph ? p.x : p.stops[k]!;
      const mm = m.measureText(text);
      const stroke = p.style.outline ? (OUTLINE_WIDTH * p.size) / 2 : 0;
      const inkL = ox - mm.actualBoundingBoxLeft - stroke;
      const inkR = ox + mm.actualBoundingBoxRight + stroke;
      const inkT = p.y - mm.actualBoundingBoxAscent - stroke;
      const inkB = p.y + mm.actualBoundingBoxDescent + stroke;
      const blank = !(inkR > inkL) || !(inkB > inkT);
      const abs: Rect = blank
        ? { l: Math.floor(ox), r: Math.floor(ox) + 1, t: p.y - 1, b: p.y }
        : { l: Math.floor(inkL) - pad, r: Math.ceil(inkR) + pad, t: Math.floor(inkT) - pad, b: Math.ceil(inkB) + pad };
      const c: Cell = { p, text, k, ox, abs, ax: 0, ay: 0 };
      list.push(c);
      cells.push(c);
    });
    byWord.push(list);
  }

  const { w: AW, h: AH } = pack(cells, input.maxTexture);
  const atlas = document.createElement('canvas');
  atlas.width = AW;
  atlas.height = AH;
  const ctx = atlas.getContext('2d')!;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#fff';
  ctx.lineJoin = 'round';
  for (const c of cells) {
    const p = c.p;
    ctx.font = fontString(p.style, p.size);
    const x = c.ax + (c.ox - c.abs.l);
    const y = c.ay + (p.y - c.abs.t);
    if (p.style.outline) {
      // Not a bare strokeText: variable fonts build letters from overlapping
      // contours (the bar of an "e" is its own shape), and stroking draws every
      // one of them, so the inside of the letter fills with stray lines. Paint
      // the letter fattened by the stroke, then cut the letter itself back out,
      // which leaves a clean ring around the true silhouette.
      ctx.lineWidth = OUTLINE_WIDTH * p.size;
      ctx.strokeText(c.text, x, y);
      ctx.fillText(c.text, x, y);
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillText(c.text, x, y);
      ctx.globalCompositeOperation = 'source-over';
    } else {
      ctx.fillText(c.text, x, y);
    }
  }

  // Quarter-res glow atlas: each cell blurred in place, clipped to its own cell.
  const glow = document.createElement('canvas');
  glow.width = AW / GLOW_DOWN;
  glow.height = AH / GLOW_DOWN;
  const gctx = glow.getContext('2d')!;
  for (const c of cells) {
    const cw = c.abs.r - c.abs.l;
    const ch = c.abs.b - c.abs.t;
    const dx = c.ax / GLOW_DOWN;
    const dy = c.ay / GLOW_DOWN;
    gctx.save();
    gctx.beginPath();
    gctx.rect(dx, dy, Math.ceil(cw / GLOW_DOWN), Math.ceil(ch / GLOW_DOWN));
    gctx.clip();
    gctx.filter = `blur(${Math.max(1, (c.p.size * GLOW_SIGMA) / GLOW_DOWN).toFixed(2)}px)`;
    gctx.drawImage(atlas, c.ax, c.ay, cw, ch, dx, dy, cw / GLOW_DOWN, ch / GLOW_DOWN);
    gctx.restore();
  }

  // ---- records -----------------------------------------------------------------
  const words: WordRec[] = [];
  const letters: LetterRec[] = [];
  byWord.forEach((list, order) => {
    const p = list[0]!.p;
    const isGlyph = p.role === 'glyph';
    const src = p.source >= 0 ? timedWords[p.source] : undefined;
    const first = letters.length;
    const cx = (p.ink.l + p.ink.r) / 2;
    const cy = (p.ink.t + p.ink.b) / 2;
    for (const c of list) {
      const mid = isGlyph ? cx : ((p.stops[c.k] ?? c.ox) + (p.stops[c.k + 1] ?? c.ox)) / 2;
      letters.push({
        word: words.length,
        x: c.abs.l,
        y: c.abs.t,
        w: c.abs.r - c.abs.l,
        h: c.abs.b - c.abs.t,
        u0: c.ax / AW,
        u1: (c.ax + (c.abs.r - c.abs.l)) / AW,
        v0: c.ay / AH,
        v1: (c.ay + (c.abs.b - c.abs.t)) / AH,
        wx0: c.abs.l - p.x,
        wx1: c.abs.r - p.x,
        cx: mid - cx,
        li: c.k,
        gi: letters.length,
      });
    }
    const feather = p.size * 0.3;
    const timed = Boolean(src) && !beat.lineLevel;
    const keys = timed
      ? wipeKeys(src!, p.stops.map((s) => s - p.x), p.ink.l - p.x, p.ink.r - p.x, feather, Math.min(60, 0.15 * (src!.endMs - src!.startMs)))
      : { t: Float64Array.of(0, 1), x: Float64Array.of(1e6, 1e6) };
    const dur = src ? src.endMs - src.startMs : 0;
    const isLast = p.source === timedWords.length - 1;
    const [held, heldGlow] = timed && (p.role === 'hero' || p.role === 'support')
      ? heldAmount(dur, list.length, input.endsLine && isLast)
      : [0, 0];
    words.push({
      placed: p,
      mode: isGlyph ? Mode.Color : Mode.Mask,
      firstLetter: first,
      nLetters: letters.length - first,
      order,
      cx,
      cy,
      start: timed ? src!.startMs : NaN,
      end: timed ? src!.endMs : NaN,
      wipeT: keys.t,
      wipeX: keys.x,
      feather,
      held,
      heldGlow,
      heldDur: Math.max(1000, dur),
    });
  });

  return {
    beat: beat.index,
    comp,
    words,
    letters,
    cx: (comp.bounds.l + comp.bounds.r) / 2,
    cy: (comp.bounds.t + comp.bounds.b) / 2,
    atlas,
    glow,
    atlasW: AW,
    atlasH: AH,
    bytes: AW * AH * 4 * (1 + 1 / (GLOW_DOWN * GLOW_DOWN)),
    tex: null,
    glowTex: null,
  };
}
