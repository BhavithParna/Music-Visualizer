import { describe, expect, it } from 'vitest';
import { blendSpectrum, LyricEnergy } from './energy.js';

const dense = Array.from({ length: 30 }, (_, i) => ({ startMs: 10_000 + i * 160, endMs: 10_000 + i * 160 + 160 }));
const slow = Array.from({ length: 4 }, (_, i) => ({ startMs: 30_000 + i * 1500, endMs: 30_000 + i * 1500 + 1400 }));
const e = new LyricEnergy([...slow, ...dense]);

describe('LyricEnergy (no-audio fallback)', () => {
  it('reads a dense rap passage as high energy and a held ballad as low', () => {
    expect(e.at(12_000)).toBeGreaterThan(0.7);
    expect(e.at(31_000)).toBeLessThan(0.35);
    expect(e.at(12_000)).toBeGreaterThan(e.at(31_000));
  });

  it('falls to zero in silence', () => {
    expect(e.at(0)).toBe(0);
    expect(e.at(22_000)).toBeLessThan(0.02);
  });

  it('kicks on word onsets', () => {
    expect(e.pulse(30_000 + 5)).toBeGreaterThan(e.pulse(30_000 + 900));
  });

  it('is a pure function of position (order of calls does not matter)', () => {
    const ts = [12_000, 31_000, 5_000, 30_050, 12_000];
    const a = ts.map((t) => e.at(t));
    const fresh = new LyricEnergy([...dense, ...slow]); // input order does not matter either
    const b = [...ts].reverse().map((t) => fresh.at(t)).reverse();
    expect(a).toEqual(b);
  });

  it('stays within 0..1', () => {
    for (let t = 0; t < 40_000; t += 37) {
      const v = e.at(t);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});

describe('blendSpectrum', () => {
  it('ignores a stale or missing spectrum (macOS)', () => {
    expect(blendSpectrum(0.3, 1, [1, 1], 5000)).toBe(0.3);
    expect(blendSpectrum(0.3, 0, null, 1e9)).toBe(0.3);
  });

  it('uses a fresh spectrum when it arrives (Linux)', () => {
    expect(blendSpectrum(0.1, 0.9, [0.8, 0.8, 0.8], 50)).toBeGreaterThan(0.5);
  });
});
