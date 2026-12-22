/**
 * Phrase composition: a pure function of (words, measured ink, viewport).
 *
 * The reel's grammar: one hero word, huge, in the middle; the words sung before
 * it sit in a small row above, the words after it in a small row below; lots of
 * negative space. Everything here is computed from REAL ink bounds (canvas
 * `measureText().actualBoundingBox*`), never from character-count guesses, so
 * descenders, italic overhang and negative tracking are accounted for, and the
 * block is both scaled and positioned to sit inside the safe area.
 *
 * Units: measurement is in em (size 1); layout is first done in hero-em, then
 * scaled to device pixels and snapped to whole pixels.
 */
import { isWeak } from './hero.js';
import { OUTLINE_TRACKING } from '../type/fonts.js';

export type FontKind = 'hero' | 'body' | 'emoji';

export interface TypeStyle {
  font: FontKind;
  /** CSS font family (ignored for emoji). */
  family: string;
  weight: number;
  italic: boolean;
  /** Letter spacing in em. */
  tracking: number;
  caps: boolean;
  outline: boolean;
}

/** Ink metrics at size 1 (em). left/right follow canvas: left > 0 means ink extends left of the origin. */
export interface Ink {
  advance: number;
  left: number;
  right: number;
  ascent: number;
  descent: number;
  /** x of each grapheme boundary from the origin (n + 1 entries, first 0, last = advance). */
  stops: number[];
}

export type Measure = (text: string, style: TypeStyle) => Ink;

export type Role = 'hero' | 'support' | 'small' | 'glyph';
export type Variant = 'plain' | 'chip' | 'outline' | 'accent';

export interface Rect {
  l: number;
  t: number;
  r: number;
  b: number;
}

export interface Placed {
  /** Text as drawn (caps applied). */
  text: string;
  /** Index into the input words; -1 for the glyph. */
  source: number;
  role: Role;
  variant: Variant;
  style: TypeStyle;
  /** Font size in device px. */
  size: number;
  /** Text origin (left of advance, on the baseline), whole device px. */
  x: number;
  y: number;
  /** Ink box, absolute device px. */
  ink: Rect;
  /** Absolute x of grapheme boundaries (n + 1). */
  stops: number[];
  row: number;
  /** Chip box, absolute device px. */
  box?: Rect;
}

export interface Composition {
  placed: Placed[];
  /** Union of all ink (and chip boxes), device px. */
  bounds: Rect;
  /** The area the block is fitted into. */
  safe: Rect;
  heroSize: number;
}

export interface ComposeInput {
  words: string[];
  heroIndex: number;
  glyph?: string | undefined;
  /** Index of a word drawn as a chip (accent bar, dark text). */
  chip?: number | undefined;
  /** Index of a word drawn outlined. */
  outline?: number | undefined;
  heroAccent?: boolean;
  italicSupport?: boolean;
  /** Tiny all-stopword rows become wide-tracked caps. */
  capsSmall?: boolean;
  align?: 'center' | 'left' | 'right';
  /** 0..1; louder phrases get a slightly bigger hero. */
  energy: number;
  viewport: { w: number; h: number; portrait: boolean };
  /** The track's typographic family (look.ts); the heavy grotesque when absent. */
  type?: TypeSpec | undefined;
}

export type TextCase = 'asis' | 'lower' | 'upper' | 'title';

export interface FaceSpec {
  family: string;
  weight: number;
  italic: boolean;
  tracking: number;
  case: TextCase;
}

/** The part of a look that layout reads (look.ts's TypeLook satisfies it). */
export interface TypeSpec {
  hero: FaceSpec;
  support: FaceSpec;
  small: FaceSpec;
  supportRatio: number;
  smallRatio: number;
  rowGap: number;
  wordGap: number;
  heroScale: number;
  italicLines: boolean;
}

/** The reel's set: Archivo Black over Inter. */
export const DEFAULT_TYPE: TypeSpec = {
  hero: { family: 'Archivo Black', weight: 400, italic: false, tracking: -0.03, case: 'asis' },
  support: { family: 'Inter Variable', weight: 800, italic: false, tracking: -0.01, case: 'asis' },
  small: { family: 'Inter Variable', weight: 700, italic: false, tracking: 0.16, case: 'upper' },
  supportRatio: 0.4,
  smallRatio: 0.22,
  rowGap: 0.1,
  wordGap: 0.24,
  heroScale: 1,
  italicLines: true,
};

/** Apply a case to display text. Title case only capitalises a word's first letter. */
export function applyCase(text: string, c: TextCase): string {
  switch (c) {
    case 'upper': return text.toUpperCase();
    case 'lower': return text.toLowerCase();
    case 'title': return text.replace(/^(\P{L}*)(\p{L})/u, (_, pre: string, ch: string) => pre + ch.toUpperCase());
    default: return text;
  }
}

const styleOf = (font: FontKind, f: FaceSpec): TypeStyle =>
  ({ font, family: f.family, weight: f.weight, italic: f.italic, tracking: f.tracking, caps: f.case === 'upper', outline: false });

/** Fraction of the frame the block may use, on real ink. */
export const SAFE_W = 0.82;
export const SAFE_H = 0.7;
/**
 * Headroom reserved for motion that grows the block after it has landed:
 * the sung-word lift, the held-note spread/scale, the slam's settle overshoot.
 * Entrances may exceed it while they are still arriving (and fading in).
 */
export const MOTION_ENVELOPE = 0.08;

const GLYPH_RATIO = 0.6;
/** A support row may be at most this wide relative to the hero's ink. */
const MAX_ROW_FRACTION = 0.92;
const MIN_RATIO = 0.22;

export const HERO_STYLE: TypeStyle = styleOf('hero', DEFAULT_TYPE.hero);
const EMOJI_STYLE: TypeStyle = { font: 'emoji', family: '', weight: 400, italic: false, tracking: 0, caps: false, outline: false };

function chunk<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

interface Item {
  text: string;
  source: number;
  role: Role;
  variant: Variant;
  style: TypeStyle;
  k: number; // size relative to hero
  ink: Ink;
  ox: number; // origin, hero-em
  oy: number;
  row: number;
}

const inkRect = (it: Item): Rect => {
  const r: Rect = {
    l: it.ox - it.ink.left * it.k,
    r: it.ox + it.ink.right * it.k,
    t: it.oy - it.ink.ascent * it.k,
    b: it.oy + it.ink.descent * it.k,
  };
  if (it.variant === 'chip') {
    r.l -= 0.2 * it.k;
    r.r += 0.2 * it.k;
    r.t -= 0.12 * it.k;
    r.b += 0.12 * it.k;
  }
  return r;
};

const union = (a: Rect, b: Rect): Rect => ({
  l: Math.min(a.l, b.l), t: Math.min(a.t, b.t), r: Math.max(a.r, b.r), b: Math.max(a.b, b.b),
});
const EMPTY: Rect = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };

/** Max hero size, as a fraction of frame height. */
export function heroCeiling(viewport: { w: number; h: number; portrait: boolean }, energy: number, scale = 1): number {
  const base = viewport.portrait ? Math.min(viewport.h * 0.15, viewport.w * 0.3) : viewport.h * 0.3;
  return base * scale * (0.9 + 0.14 * Math.min(1, Math.max(0, energy)));
}

export function compose(input: ComposeInput, measure: Measure): Composition {
  const { words, viewport } = input;
  const spec = input.type ?? DEFAULT_TYPE;
  const heroBase = styleOf('hero', spec.hero);
  const supportBase = styleOf('body', spec.support);
  const smallBase = styleOf('body', spec.small);
  const WORD_GAP = spec.wordGap;
  const ROW_GAP = spec.rowGap;
  const hero = Math.min(Math.max(0, input.heroIndex), Math.max(0, words.length - 1));

  // ---- rows: before the hero above it, after it below. --------------------
  const idx = words.map((_, i) => i);
  const perRow = viewport.portrait ? 2 : 3;
  const rowsIdx: number[][] = [
    ...chunk(idx.slice(0, hero), perRow),
    [hero],
    ...chunk(idx.slice(hero + 1), perRow),
  ].filter((r) => r.length > 0);
  const heroRow = rowsIdx.findIndex((r) => r.includes(hero));

  // ---- styles and sizes -----------------------------------------------------
  const items: Item[] = [];
  rowsIdx.forEach((row, r) => {
    if (r === heroRow) {
      const variant: Variant =
        input.chip === hero ? 'chip' : input.outline === hero ? 'outline' : input.heroAccent ? 'accent' : 'plain';
      const style = { ...heroBase, outline: variant === 'outline', tracking: variant === 'outline' ? Math.max(heroBase.tracking, OUTLINE_TRACKING) : heroBase.tracking };
      const text = applyCase(words[hero]!, spec.hero.case);
      items.push({ text, source: hero, role: 'hero', variant, style, k: 1, ink: measure(text, style), ox: 0, oy: 0, row: r });
      if (input.glyph) {
        items.push({ text: input.glyph, source: -1, role: 'glyph', variant: 'plain', style: EMOJI_STYLE, k: GLYPH_RATIO, ink: measure(input.glyph, EMOJI_STYLE), ox: 0, oy: 0, row: r });
      }
      return;
    }
    const allWeak = row.every((i) => isWeak(words[i]!));
    const caps = Boolean(input.capsSmall) && allWeak && row.length <= 2;
    const k = caps ? spec.smallRatio : allWeak ? Math.max(spec.smallRatio, spec.supportRatio * 0.75) : spec.supportRatio;
    for (const i of row) {
      const variant: Variant = input.chip === i ? 'chip' : input.outline === i ? 'outline' : 'plain';
      const base = caps ? smallBase : supportBase;
      const isInter = base.family === DEFAULT_TYPE.support.family;
      const style: TypeStyle = {
        ...base,
        italic: base.italic || (!caps && spec.italicLines && Boolean(input.italicSupport) && variant === 'plain'),
        outline: variant === 'outline',
        weight: variant === 'outline' && isInter ? 900 : base.weight,
        tracking: variant === 'outline' ? Math.max(base.tracking, OUTLINE_TRACKING) : base.tracking,
      };
      const text = applyCase(words[i]!, caps ? 'upper' : spec.support.case);
      items.push({ text, source: i, role: allWeak ? 'small' : 'support', variant, style, k, ink: measure(text, style), ox: 0, oy: 0, row: r });
    }
  });

  // ---- the hero must dominate: a support row never outgrows it ----------------
  const heroItem0 = items.find((it) => it.role === 'hero')!;
  const heroWidth = heroItem0.ink.left + heroItem0.ink.right;
  for (let r = 0; r < rowsIdx.length; r += 1) {
    if (r === heroRow) continue;
    const row = items.filter((it) => it.row === r);
    const k = row[0]!.k;
    const w = row.reduce((a, it) => a + it.ink.advance, 0) + WORD_GAP * (row.length - 1);
    const limit = MAX_ROW_FRACTION * heroWidth;
    if (w * k > limit) {
      const k2 = Math.max(Math.min(MIN_RATIO, k), limit / w);
      for (const it of row) it.k = k2;
    }
  }

  // ---- horizontal layout per row (hero-em) ---------------------------------
  const rowRects: Rect[] = [];
  for (let r = 0; r < rowsIdx.length; r += 1) {
    const rowItems = items.filter((it) => it.row === r);
    let cursor = 0;
    rowItems.forEach((it, j) => {
      if (j > 0) {
        const prev = rowItems[j - 1]!;
        // Glyphs and chips need ink-to-ink spacing, not advance spacing.
        const gap = it.role === 'glyph' ? 0.14 : WORD_GAP * it.k;
        const prevRight = prev.ox + Math.max(prev.ink.advance, prev.ink.right) * prev.k + (prev.variant === 'chip' ? 0.2 * prev.k : 0);
        cursor = prevRight + gap + (it.variant === 'chip' ? 0.2 * it.k : 0) + Math.max(0, it.ink.left) * it.k;
      } else {
        cursor = Math.max(0, it.ink.left) * it.k;
      }
      it.ox = cursor;
      if (it.role === 'glyph') {
        // Centre the glyph on the hero's lower-case body.
        const hero0 = rowItems[0]!;
        const heroMid = -(hero0.ink.ascent * 0.42);
        it.oy = heroMid + ((it.ink.ascent - it.ink.descent) / 2) * it.k;
      }
    });
    let rr = EMPTY;
    for (const it of rowItems) rr = union(rr, inkRect(it));
    rowRects.push(rr);
  }

  // ---- align rows -----------------------------------------------------------
  const heroRect = rowRects[heroRow]!;
  const heroItem = items.find((it) => it.role === 'hero')!;
  const heroInk = inkRect(heroItem);
  const shiftRow = (r: number, dx: number, dy: number): void => {
    for (const it of items) if (it.row === r) { it.ox += dx; it.oy += dy; }
    const rr = rowRects[r]!;
    rowRects[r] = { l: rr.l + dx, r: rr.r + dx, t: rr.t + dy, b: rr.b + dy };
  };
  shiftRow(heroRow, -(heroRect.l + heroRect.r) / 2, 0);
  const heroL = heroInk.l - (heroRect.l + heroRect.r) / 2;
  const heroR = heroInk.r - (heroRect.l + heroRect.r) / 2;
  const align = input.align ?? 'center';
  for (let r = 0; r < rowRects.length; r += 1) {
    if (r === heroRow) continue;
    const rr = rowRects[r]!;
    const w = rr.r - rr.l;
    let dx: number;
    // Flush alignment only when the row is narrower than the hero; otherwise centre.
    if (align === 'left' && w < heroR - heroL) dx = heroL - rr.l;
    else if (align === 'right' && w < heroR - heroL) dx = heroR - rr.r;
    else dx = -(rr.l + rr.r) / 2;
    shiftRow(r, dx, 0);
  }

  // ---- vertical stacking on ink ---------------------------------------------
  for (let r = heroRow - 1; r >= 0; r -= 1) {
    const below = rowRects[r + 1]!;
    const cur = rowRects[r]!;
    shiftRow(r, 0, below.t - ROW_GAP - cur.b);
  }
  for (let r = heroRow + 1; r < rowRects.length; r += 1) {
    const above = rowRects[r - 1]!;
    const cur = rowRects[r]!;
    shiftRow(r, 0, above.b + ROW_GAP - cur.t);
  }

  let bounds = EMPTY;
  for (const rr of rowRects) bounds = union(bounds, rr);

  // ---- fit: scale AND position into the safe area ----------------------------
  const { w: W, h: H } = viewport;
  const safe: Rect = {
    l: (W * (1 - SAFE_W)) / 2,
    r: (W * (1 + SAFE_W)) / 2,
    t: (H * (1 - SAFE_H)) / 2,
    b: (H * (1 + SAFE_H)) / 2,
  };
  const bw = Math.max(1e-3, bounds.r - bounds.l);
  const bh = Math.max(1e-3, bounds.b - bounds.t);
  const availW = (safe.r - safe.l) / (1 + MOTION_ENVELOPE);
  const availH = (safe.b - safe.t) / (1 + MOTION_ENVELOPE);
  const S = Math.max(4, Math.min(heroCeiling(viewport, input.energy, spec.heroScale), availW / bw, availH / bh));

  // Centre the block's ink in the frame (optical centre a touch above middle).
  const cx = W / 2 - ((bounds.l + bounds.r) / 2) * S;
  const cy = H * 0.49 - ((bounds.t + bounds.b) / 2) * S;

  const placed: Placed[] = items.map((it) => {
    const size = it.k * S;
    const x = Math.round(cx + it.ox * S);
    const y = Math.round(cy + it.oy * S);
    const ink: Rect = {
      l: x - it.ink.left * size,
      r: x + it.ink.right * size,
      t: y - it.ink.ascent * size,
      b: y + it.ink.descent * size,
    };
    const p: Placed = {
      text: it.text,
      source: it.source,
      role: it.role,
      variant: it.variant,
      style: it.style,
      size,
      x,
      y,
      ink,
      stops: it.ink.stops.map((s) => x + s * size),
      row: it.row,
    };
    if (it.variant === 'chip') {
      p.box = {
        l: Math.round(ink.l - 0.2 * size),
        r: Math.round(ink.r + 0.2 * size),
        t: Math.round(ink.t - 0.12 * size),
        b: Math.round(ink.b + 0.12 * size),
      };
    }
    return p;
  });

  let pb = EMPTY;
  for (const p of placed) pb = union(pb, p.box ?? p.ink);
  return { placed, bounds: pb, safe, heroSize: S };
}
