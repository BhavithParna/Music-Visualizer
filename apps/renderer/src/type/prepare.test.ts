import { describe, expect, it } from 'vitest';
import { evalKeys, heldAmount, wipeKeys } from './prepare.js';

describe('wipeKeys', () => {
  const stops = [0, 10, 20, 30, 40, 50, 60, 70, 80]; // "Crenshaw": 8 letters
  it('sweeps linearly from before the ink to past it when there are no syllables', () => {
    const k = wipeKeys({ text: 'Crenshaw', startMs: 1000, endMs: 2000 }, stops, 0, 80, 10, 0);
    expect(evalKeys(k.t, k.x, 900)).toBe(-10);
    expect(evalKeys(k.t, k.x, 1500)).toBeCloseTo(40);
    expect(evalKeys(k.t, k.x, 2100)).toBe(90);
  });

  it('follows syllable timing piecewise ("Cren" fast, "shaw" held)', () => {
    const word = {
      text: 'Crenshaw', startMs: 1000, endMs: 3000,
      syllables: [{ text: 'Cren', startMs: 1000, endMs: 1200 }, { text: 'shaw', startMs: 1200, endMs: 3000 }],
    };
    const k = wipeKeys(word, stops, 0, 80, 10, 0);
    // After 200 ms the first syllable is fully swept: x at the "s" boundary.
    expect(evalKeys(k.t, k.x, 1200)).toBeCloseTo(40);
    // Linear would have been only 10% of the way.
    const linear = wipeKeys({ text: 'Crenshaw', startMs: 1000, endMs: 3000 }, stops, 0, 80, 10, 0);
    expect(evalKeys(linear.t, linear.x, 1200)).toBeLessThan(10);
    // Monotonic.
    let last = -Infinity;
    for (let t = 900; t < 3100; t += 25) {
      const x = evalKeys(k.t, k.x, t);
      expect(x).toBeGreaterThanOrEqual(last);
      last = x;
    }
  });

  it('completes slightly early when asked, never after the word ends', () => {
    const k = wipeKeys({ text: 'hour', startMs: 0, endMs: 1000 }, [0, 1, 2, 3, 4], 0, 4, 1, 60);
    expect(evalKeys(k.t, k.x, 940)).toBe(5);
  });
});

describe('heldAmount (AMLL held-note rule)', () => {
  it('only applies to words held >= 1 s with 2..7 letters', () => {
    expect(heldAmount(900, 5, false)[0]).toBe(0);
    expect(heldAmount(2000, 1, false)[0]).toBe(0);
    expect(heldAmount(2000, 8, false)[0]).toBe(0);
    expect(heldAmount(2000, 7, false)[0]).toBeGreaterThan(0);
  });
  it('grows with duration, stronger at the end of a line, capped', () => {
    expect(heldAmount(3000, 4, false)[0]).toBeGreaterThan(heldAmount(1500, 4, false)[0]);
    expect(heldAmount(2000, 4, true)[0]).toBeGreaterThan(heldAmount(2000, 4, false)[0]);
    expect(heldAmount(60_000, 4, true)[0]).toBeLessThanOrEqual(1.2);
    expect(heldAmount(60_000, 4, true)[1]).toBeLessThanOrEqual(0.8);
  });
});
