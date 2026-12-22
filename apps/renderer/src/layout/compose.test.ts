import { describe, expect, it } from 'vitest';
import { compose, MOTION_ENVELOPE, type Ink, type Measure, type TypeStyle } from './compose.js';
import { pickHero } from './hero.js';

/**
 * A fake font with deliberately awkward ink: every glyph overhangs its advance
 * on the right (like the old "hour" r), italics lean further, descenders are
 * deep. If layout used advances instead of ink, these tests would catch it.
 */
const fakeMeasure: Measure = (text: string, style: TypeStyle): Ink => {
  const chars = [...text];
  const adv = (style.font === 'hero' ? 0.62 : 0.55) + style.tracking;
  const stops = chars.map((_, i) => i * adv);
  stops.push(chars.length * adv);
  const hasDesc = /[gjpqy]/.test(text);
  return {
    advance: chars.length * adv,
    left: style.italic ? 0.02 : 0.04,
    right: chars.length * adv + (style.italic ? 0.14 : 0.07),
    ascent: style.font === 'emoji' ? 0.8 : 0.74,
    descent: hasDesc ? 0.24 : 0.02,
    stops,
  };
};

const VIEWS = [
  { w: 1600, h: 900, portrait: false },
  { w: 3840, h: 2160, portrait: false },
  { w: 1080, h: 1920, portrait: true },
  { w: 800, h: 800, portrait: false },
];

const PHRASES: string[][] = [
  ['Counting', 'every', 'hour'],
  ['ceiling'],
  ['Run'],
  ['They', 'put', 'a', 'lock'],
  ['nobody', 'ever', 'gets', 'to'],
  ['Everything', 'beautiful', 'burning'],
  ['supercalifragilisticexpialidocious'],
];

describe('compose', () => {
  for (const viewport of VIEWS) {
    for (const words of PHRASES) {
      it(`keeps all ink (with motion headroom) inside the safe area: ${words.join(' ')} @ ${viewport.w}x${viewport.h}`, () => {
        const timed = words.map((text, i) => ({ text, startMs: i * 300, endMs: i * 300 + 300 }));
        const c = compose({ words, heroIndex: pickHero(timed), glyph: '\u{1F525}', energy: 1, italicSupport: true, viewport }, fakeMeasure);
        const { bounds, safe } = c;
        // The block plus its motion envelope must fit the safe area.
        const cx = (bounds.l + bounds.r) / 2;
        const cy = (bounds.t + bounds.b) / 2;
        const hw = ((bounds.r - bounds.l) / 2) * (1 + MOTION_ENVELOPE);
        const hh = ((bounds.b - bounds.t) / 2) * (1 + MOTION_ENVELOPE);
        expect(cx - hw).toBeGreaterThanOrEqual(safe.l - 2);
        expect(cx + hw).toBeLessThanOrEqual(safe.r + 2);
        expect(cy - hh).toBeGreaterThanOrEqual(safe.t - 2);
        expect(cy + hh).toBeLessThanOrEqual(safe.b + 2);
        // Positioned, not just scaled: centred in the frame.
        expect(Math.abs(cx - viewport.w / 2)).toBeLessThan(viewport.w * 0.02);
      });
    }
  }

  it('measures ink, not advances: the right overhang and descender are inside the bounds', () => {
    const viewport = { w: 1600, h: 900, portrait: false };
    const c = compose({ words: ['hour', 'gyp'], heroIndex: 0, energy: 0.5, viewport }, fakeMeasure);
    const hero = c.placed.find((p) => p.role === 'hero')!;
    // Ink right extends past the advance (the old renderer cut the "r" off here).
    expect(hero.ink.r).toBeGreaterThan(hero.stops[hero.stops.length - 1]!);
    expect(c.bounds.r).toBeGreaterThanOrEqual(hero.ink.r);
    const desc = c.placed.find((p) => p.text === 'gyp')!;
    expect(desc.ink.b).toBeGreaterThan(desc.y + desc.size * 0.2);
    expect(c.bounds.b).toBeGreaterThanOrEqual(desc.ink.b);
  });

  it('snaps rest positions to whole device pixels', () => {
    const c = compose({ words: ['Gold', 'inside', 'the', 'tower'], heroIndex: 3, energy: 0.4, viewport: { w: 1601, h: 899, portrait: false } }, fakeMeasure);
    for (const p of c.placed) {
      expect(Number.isInteger(p.x)).toBe(true);
      expect(Number.isInteger(p.y)).toBe(true);
    }
  });

  it('stacks words sung before the hero above it and after it below, hero biggest', () => {
    const c = compose({ words: ['Tell', 'me', 'what', 'you'], heroIndex: 2, energy: 0.5, viewport: { w: 1600, h: 900, portrait: false } }, fakeMeasure);
    const hero = c.placed.find((p) => p.role === 'hero')!;
    for (const p of c.placed) {
      if (p === hero) continue;
      expect(p.size).toBeLessThan(hero.size);
      if (p.source < 2) expect(p.ink.b).toBeLessThan(hero.ink.t);
      if (p.source > 2) expect(p.ink.t).toBeGreaterThan(hero.ink.b);
    }
  });

  it('never lets a support row outgrow the hero', () => {
    const c = compose({ words: ['Tell', 'me', 'what', 'you'], heroIndex: 0, energy: 0.5, viewport: { w: 1600, h: 900, portrait: false } }, fakeMeasure);
    const hero = c.placed.find((p) => p.role === 'hero')!;
    const row = c.placed.filter((p) => p.row !== hero.row);
    const rowW = Math.max(...row.map((p) => p.ink.r)) - Math.min(...row.map((p) => p.ink.l));
    expect(rowW).toBeLessThanOrEqual((hero.ink.r - hero.ink.l) * 1.05);
  });

  it('sets the emoji glyph inline on the hero row, never on its own line', () => {
    const c = compose({ words: ['Paradise', 'on', 'fire'], heroIndex: 2, glyph: '\u{1F525}', energy: 0.5, viewport: { w: 1600, h: 900, portrait: false } }, fakeMeasure);
    const hero = c.placed.find((p) => p.role === 'hero')!;
    const glyph = c.placed.find((p) => p.role === 'glyph')!;
    expect(glyph.row).toBe(hero.row);
    expect(glyph.ink.l).toBeGreaterThan(hero.ink.r);
    expect(glyph.ink.t).toBeLessThan(hero.ink.b);
    expect(glyph.ink.b).toBeGreaterThan(hero.ink.t);
  });

  it('is deterministic', () => {
    const input = { words: ['on', 'the', 'city', 'so'], heroIndex: 2, chip: 3, capsSmall: true, energy: 0.6, viewport: { w: 1920, h: 1080, portrait: false } };
    expect(compose(input, fakeMeasure)).toEqual(compose(input, fakeMeasure));
  });
});
