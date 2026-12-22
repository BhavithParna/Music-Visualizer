import type { Ink, Measure, TypeStyle } from '../layout/compose.js';

/** CSS font shorthand for a style at a pixel size. */
export function fontString(style: TypeStyle, px: number): string {
  if (style.font === 'emoji') {
    return `${px}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  }
  return `${style.italic ? 'italic ' : ''}${style.weight} ${px}px "${style.family}"`;
}

/** The reel's faces: what to wait for when no look says otherwise. */
export const DEFAULT_LOADS = ['400 100px "Archivo Black"', '800 100px "Inter Variable"', 'italic 800 100px "Inter Variable"', '700 100px "Inter Variable"'];

/**
 * Resolves once every face the track's look draws with is loaded for the
 * given text. `document.fonts.load` pulls only the unicode-range subsets the
 * text needs, and only these faces: a track set in the serif never downloads
 * the condensed face. Measuring before this resolves would lay out with
 * fallback metrics -- the old renderer did, and every first composition after
 * a load was mis-sized.
 */
export async function loadFonts(sample: string, specs: readonly string[] = DEFAULT_LOADS): Promise<void> {
  // Upper and lower case both: a look may set the text in either.
  const text = sample ? `${sample} ${sample.toUpperCase()}` : 'Aa';
  try {
    await Promise.all(specs.map((f) => document.fonts.load(f, text)));
    await document.fonts.ready;
  } catch {
    /* a missing face falls back; still better than never drawing */
  }
}

const REF = 100;
const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;

export function graphemes(text: string): string[] {
  if (segmenter) return Array.from(segmenter.segment(text), (s) => s.segment);
  return Array.from(text);
}

/**
 * Canvas-backed `Measure`. Results are cached per (style, text); fonts scale
 * linearly, so one measurement at 100px serves every size.
 */
export function createMeasure(): Measure & { clear(): void } {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 4;
  const ctx = canvas.getContext('2d')!;
  const cache = new Map<string, Ink>();

  const measure = ((text: string, style: TypeStyle): Ink => {
    const key = `${style.font}|${style.family}|${style.weight}|${style.italic ? 1 : 0}|${style.tracking}|${style.outline ? 1 : 0}|${text}`;
    const hit = cache.get(key);
    if (hit) return hit;
    ctx.font = fontString(style, REF);
    ctx.letterSpacing = `${style.tracking * REF}px`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const m = ctx.measureText(text);
    const g = graphemes(text);
    const stops = [0];
    let prefix = '';
    for (let i = 0; i < g.length - 1; i += 1) {
      prefix += g[i]!;
      stops.push(ctx.measureText(prefix).width / REF);
    }
    stops.push(m.width / REF);
    const ink: Ink = {
      advance: m.width / REF,
      left: m.actualBoundingBoxLeft / REF,
      right: m.actualBoundingBoxRight / REF,
      ascent: m.actualBoundingBoxAscent / REF,
      descent: m.actualBoundingBoxDescent / REF,
      stops,
    };
    // An outline stroke paints half its width outside the glyph.
    if (style.outline) {
      const s = OUTLINE_WIDTH / 2;
      ink.left += s;
      ink.right += s;
      ink.ascent += s;
      ink.descent += s;
    }
    cache.set(key, ink);
    return ink;
  }) as Measure & { clear(): void };
  measure.clear = () => cache.clear();
  return measure;
}

/** Outline stroke width in em. Only the outer half survives (see prepare.ts), so the visible ring is half this. */
export const OUTLINE_WIDTH = 0.09;
/** Extra tracking for outlined words, so neighbouring rings sit apart instead of crossing. */
export const OUTLINE_TRACKING = 0.07;
