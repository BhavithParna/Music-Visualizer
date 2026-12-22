import { describe, expect, it } from 'vitest';
import {
  contrast, extractGrade, gradeFromSeed, luminance, oklabDist, rgbToOklch, SCHEMES, schemeIndex, trackSeed, type Grade, type RGB,
} from './grade.js';

const SIZE = 48;

/** Build a SIZE x SIZE RGBA bitmap from a per-pixel function returning 0..255 RGB. */
function bitmap(fn: (x: number, y: number) => [number, number, number]) {
  const data = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const [r, g, b] = fn(x / (SIZE - 1), y / (SIZE - 1));
      const o = (y * SIZE + x) * 4;
      data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = 255;
    }
  }
  return { data, width: SIZE, height: SIZE };
}

const sunset = bitmap((x, y) => {
  // Orange-to-purple sky with a dark figure and a small teal patch.
  if (Math.hypot(x - 0.5, y - 0.75) < 0.18) return [20, 12, 18];
  if (x > 0.8 && y > 0.85) return [40, 170, 170];
  return [255 - y * 120, 140 - y * 100, 60 + y * 110];
});
const neon = bitmap((x) => (x < 0.55 ? [255, 0, 220] : [0, 255, 255]));
const grey = bitmap((x, y) => { const v = Math.round(30 + 200 * x * y); return [v, v, v]; });
const bright = bitmap((x, y) => [255, 250 - x * 20, 235 - y * 30]);
const single = bitmap(() => [200, 40, 40]);
const black = bitmap(() => [0, 0, 0]);
const white = bitmap(() => [255, 255, 255]);

/** Black field, a white chalk drawing, two small red eyes (For All The Dogs). */
const chalkEyes = bitmap((x, y) => {
  if (Math.hypot(x - 0.42, y - 0.4) < 0.035 || Math.hypot(x - 0.56, y - 0.4) < 0.035) return [200, 40, 30];
  if (Math.hypot(x - 0.49, y - 0.42) < 0.14 || (Math.abs(x - 0.6) < 0.18 && Math.abs(y - 0.62) < 0.06)) return [215, 220, 222];
  return [6, 6, 6];
});
/** Black field, a silver glittering hand (ICEMAN). */
const silverHand = bitmap((x, y) => {
  const v = Math.hypot(x - 0.5, y - 0.45) < 0.2 ? 150 + ((x * 97 + y * 61) % 1) * 100 : 4;
  return [v, v, v + 2];
});
/** Faint warm sepia photograph (CHROMAKOPIA-like). */
const sepia = bitmap((x, y) => { const v = 40 + 160 * x * (1 - y); return [v + 6, v + 3, v]; });
/** Dark, warm, muted (the classic brown trap). */
const darkWarm = bitmap((x, y) => [70 + 40 * x, 48 + 26 * x, 28 + 10 * y]);

const ALL: Record<string, Grade> = {
  chalkEyes: extractGrade(chalkEyes, trackSeed({ album: 'For All The Dogs', artist: 'Drake', title: '8am in Charlotte' })),
  silverHand: extractGrade(silverHand, trackSeed({ album: 'ICEMAN', artist: 'Drake', title: 'Burning Bridges' })),
  sepia: extractGrade(sepia, trackSeed({ album: 'CHROMAKOPIA', artist: 'Tyler, The Creator', title: 'St. Chroma' })),
  darkWarm: extractGrade(darkWarm, trackSeed({ album: 'Take Care', artist: 'Drake', title: 'Marvins Room' })),
  sunset: extractGrade(sunset),
  neon: extractGrade(neon),
  grey: extractGrade(grey),
  bright: extractGrade(bright),
  single: extractGrade(single),
  black: extractGrade(black),
  white: extractGrade(white),
  seedA: gradeFromSeed('Toosie Slide — Drake'),
  seedB: gradeFromSeed('MY EYES — Travis Scott'),
  seedEmpty: gradeFromSeed(''),
};

const inRange = (c: RGB) => c.every((v) => Number.isFinite(v) && v >= 0 && v <= 1);

describe('grade invariants (every case)', () => {
  for (const [name, g] of Object.entries(ALL)) {
    it(`${name}: valid colours and guarantees`, () => {
      for (const k of ['base', 'shadow', 'mid', 'accent', 'text', 'textDim', 'glow', 'light'] as const) expect(inRange(g[k])).toBe(true);
      expect(g.mono).toBeGreaterThanOrEqual(0);
      expect(g.mono).toBeLessThanOrEqual(1);
      // Never pure black base, never pure white text.
      const [bL, bC] = rgbToOklch(g.base);
      expect(bL).toBeGreaterThanOrEqual(0.1);
      expect(bL).toBeLessThanOrEqual(0.16);
      expect(bC).toBeGreaterThan(0.004); // tinted, not neutral
      expect(g.text.some((v) => v < 0.995)).toBe(true);
      expect(luminance(g.text)).toBeLessThan(0.97);
      // Contrast guarantees.
      expect(contrast(g.text, g.base)).toBeGreaterThanOrEqual(12);
      expect(contrast(g.accent, g.base)).toBeGreaterThanOrEqual(5.5);
      expect(contrast(g.textDim, g.base)).toBeGreaterThanOrEqual(5.5);
      expect(luminance(g.textDim)).toBeLessThan(luminance(g.text) * 0.6); // still clearly dimmer
      // Text is warm (hue in the yellow/orange band) and only faintly tinted.
      const [, tC, tH] = rgbToOklch(g.text);
      expect(tC).toBeLessThan(0.04);
      expect(tH).toBeGreaterThan(40);
      expect(tH).toBeLessThan(110);
      // Mid is restrained: no neon.
      expect(rgbToOklch(g.mid)[1]).toBeLessThanOrEqual(0.115);
      // Ordering: base darker than shadow darker than mid.
      expect(luminance(g.base)).toBeLessThan(luminance(g.shadow));
      expect(luminance(g.shadow)).toBeLessThan(luminance(g.mid));
    });
  }
});

describe('extractGrade', () => {
  it('is deterministic', () => {
    expect(extractGrade(sunset)).toEqual(extractGrade(sunset));
    expect(extractGrade(neon)).toEqual(extractGrade(neon));
  });

  it('keeps the cover identity: sunset is warm, accent separated in hue', () => {
    const g = ALL.sunset!;
    const midH = rgbToOklch(g.mid)[2];
    const accH = rgbToOklch(g.accent)[2];
    const d = Math.abs(((midH - accH + 540) % 360) - 180);
    expect(d).toBeGreaterThan(30);
  });

  it('caps a neon cover: mid and accent chroma restrained', () => {
    const g = ALL.neon!;
    expect(rgbToOklch(g.mid)[1]).toBeLessThanOrEqual(0.115);
    expect(rgbToOklch(g.accent)[1]).toBeLessThanOrEqual(0.155);
    // and the two neon hues end up as mid vs accent, not the same colour
    const d = Math.abs(((rgbToOklch(g.mid)[2] - rgbToOklch(g.accent)[2] + 540) % 360) - 180);
    expect(d).toBeGreaterThan(60);
  });

  it('greyscale cover takes a cinematic scheme (visible colour, tinted luminance), not a neutral murk', () => {
    const g = ALL.grey!;
    expect(g.mono).toBe(1);
    expect(SCHEMES.map((x) => x.name)).toContain(g.scheme);
    expect(rgbToOklch(g.mid)[1]).toBeGreaterThan(0.05);
    expect(rgbToOklch(g.light)[1]).toBeGreaterThan(0.04);
    expect(rgbToOklch(g.base)[1]).toBeLessThan(0.04);
  });

  it('a small vivid detail sets the accent on a black cover: red eyes give charcoal and ember', () => {
    const g = ALL.chalkEyes!;
    expect(g.scheme).toBe('ember');
    const [, aC, aH] = rgbToOklch(g.accent);
    expect(aC).toBeGreaterThan(0.1);
    expect(Math.abs(((aH - 30 + 540) % 360) - 180)).toBeLessThan(30); // red
    expect(rgbToOklch(g.base)[1]).toBeLessThan(0.03); // charcoal, not brown
  });

  it('never grades a dark warm cover as brown: the field keeps real chroma', () => {
    for (const g of [ALL.darkWarm!, ALL.sepia!]) {
      const [L, C] = rgbToOklch(g.mid);
      expect(C).toBeGreaterThanOrEqual(0.07);
      expect(L).toBeGreaterThanOrEqual(0.3);
    }
    expect(ALL.darkWarm!.scheme.startsWith('art-')).toBe(true);
  });

  it('distinct dark covers give clearly distinct grades', () => {
    const dark = [ALL.chalkEyes!, ALL.silverHand!, ALL.sepia!, ALL.darkWarm!];
    for (let i = 0; i < dark.length; i++) {
      for (let j = i + 1; j < dark.length; j++) {
        // Palette distance: field, light and shadow together.
        const d = oklabDist(dark[i]!.mid, dark[j]!.mid) + oklabDist(dark[i]!.light, dark[j]!.light) + oklabDist(dark[i]!.shadow, dark[j]!.shadow);
        expect(d, `${dark[i]!.scheme} vs ${dark[j]!.scheme}`).toBeGreaterThan(0.12);
      }
    }
  });

  it('dark art is flagged for lifting (lumHi is its bright end, not its mean)', () => {
    expect(ALL.black!.lumHi).toBeLessThan(0.2);
    expect(ALL.silverHand!.lumHi).toBeGreaterThan(0.5);
  });

  it('very bright cover still yields a dark base', () => {
    expect(rgbToOklch(ALL.bright!.base)[0]).toBeLessThanOrEqual(0.16);
    expect(rgbToOklch(ALL.white!.base)[0]).toBeLessThanOrEqual(0.16);
  });

  it('single-colour cover: base and mid carry its hue', () => {
    const g = ALL.single!;
    const red = rgbToOklch([200 / 255, 40 / 255, 40 / 255])[2];
    const hd = (a: number) => Math.abs(((a - red + 540) % 360) - 180);
    expect(hd(rgbToOklch(g.mid)[2])).toBeLessThan(10);
    expect(hd(rgbToOklch(g.base)[2])).toBeLessThan(15);
  });

  it('handles fully transparent input via the seed fallback', () => {
    const data = new Uint8ClampedArray(16 * 16 * 4);
    const g = extractGrade({ data, width: 16, height: 16 });
    expect(contrast(g.text, g.base)).toBeGreaterThanOrEqual(12);
  });
});

describe('gradeFromSeed', () => {
  it('is deterministic and varies with the seed', () => {
    expect(gradeFromSeed('abc')).toEqual(gradeFromSeed('abc'));
    expect(ALL.seedA).not.toEqual(ALL.seedB);
  });

  it('the schemes are clearly distinct from each other', () => {
    const gs = SCHEMES.map((_, i) => {
      // Find a family seed that lands on scheme i.
      let k = 0;
      while (schemeIndex(`album${k}`) !== i) k++;
      return gradeFromSeed({ family: `album${k}`, member: '' });
    });
    for (let i = 0; i < gs.length; i++) {
      for (let j = i + 1; j < gs.length; j++) {
        const d = oklabDist(gs[i]!.mid, gs[j]!.mid) + oklabDist(gs[i]!.light, gs[j]!.light);
        expect(d, `${gs[i]!.scheme} vs ${gs[j]!.scheme}`).toBeGreaterThan(0.1);
      }
    }
  });

  it('monochrome covers spread across the schemes by seed', () => {
    const albums = ['ICEMAN', 'Donda', 'UTOPIA', 'Her Loss', 'Unknown Pleasures', 'Black Album', 'Yeezus', 'Hurry Up Tomorrow',
      'Dark Lane Demo Tapes', 'Scorpion', 'Nothing Was the Same', 'Views', 'Honestly, Nevermind', 'Care Package'];
    const names = new Set(albums.map((a) => extractGrade(grey, trackSeed({ album: a, artist: 'X', title: 'T' })).scheme));
    expect(names.size).toBeGreaterThanOrEqual(5);
  });

  it('one album: sibling tracks share the scheme but are not identical', () => {
    const a = extractGrade(grey, trackSeed({ album: 'ICEMAN', artist: 'Drake', title: 'Burning Bridges' }));
    const b = extractGrade(grey, trackSeed({ album: 'ICEMAN', artist: 'Drake', title: 'Dust' }));
    expect(a.scheme).toBe(b.scheme);
    const d = oklabDist(a.mid, b.mid) + oklabDist(a.light, b.light);
    expect(d).toBeGreaterThan(0.005);
    expect(d).toBeLessThan(0.1);
  });

  it('different albums of near-black art differ by a clear OKLab distance when their schemes differ', () => {
    const seeds = ['ICEMAN', 'Donda', 'UTOPIA', 'Unknown Pleasures', 'Her Loss', 'Black Album'];
    const gs = seeds.map((a) => extractGrade(black, trackSeed({ album: a, artist: 'X', title: 'T' })));
    for (let i = 0; i < gs.length; i++) {
      for (let j = i + 1; j < gs.length; j++) {
        if (gs[i]!.scheme === gs[j]!.scheme) continue;
        expect(oklabDist(gs[i]!.mid, gs[j]!.mid) + oklabDist(gs[i]!.light, gs[j]!.light)).toBeGreaterThan(0.1);
      }
    }
  });
});
