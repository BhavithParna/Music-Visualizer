/**
 * Musical energy without audio.
 *
 * macOS gets no spectrum from the daemon, so the backdrop and the glow would sit
 * still there. The lyric timing already says a lot about the music: how densely
 * words land around the playhead (a rap verse vs. a held ballad note), and a
 * small transient every time a word starts. Both are pure functions of the
 * position, so pinned frames and seeks stay exact.
 *
 * When a real spectrum arrives (Linux), `blendSpectrum` mixes it in.
 */

const SIGMA_MS = 650; // density window
const REACH_MS = SIGMA_MS * 3;
const PULSE_MS = 170; // onset transient decay
const PULSE_REACH_MS = PULSE_MS * 5;

/** Lower bound index i with xs[i] >= v. */
export function lowerBound(xs: ArrayLike<number>, v: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (xs[mid]! < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export class LyricEnergy {
  private onsets: Float64Array;
  private durs: Float64Array;

  constructor(words: { startMs: number; endMs: number }[]) {
    const sorted = [...words].sort((a, b) => a.startMs - b.startMs);
    this.onsets = Float64Array.from(sorted, (w) => w.startMs);
    this.durs = Float64Array.from(sorted, (w) => Math.max(0, w.endMs - w.startMs));
  }

  /** Words per second around `t`, gaussian-weighted. */
  density(t: number): number {
    const o = this.onsets;
    let sum = 0;
    for (let i = lowerBound(o, t - REACH_MS); i < o.length && o[i]! <= t + REACH_MS; i += 1) {
      const d = (o[i]! - t) / SIGMA_MS;
      sum += Math.exp(-0.5 * d * d);
    }
    // Integral of the kernel is sigma * sqrt(2 pi) (in ms) -> per second.
    return (sum * 1000) / (SIGMA_MS * 2.5066);
  }

  /** 0..1 transient that kicks at each word onset and decays; held notes sustain a little. */
  pulse(t: number): number {
    const o = this.onsets;
    let p = 0;
    for (let i = lowerBound(o, t - PULSE_REACH_MS); i < o.length && o[i]! <= t; i += 1) {
      const age = t - o[i]!;
      const sustain = age < this.durs[i]! ? 0.25 : 0;
      p = Math.max(p, Math.exp(-age / PULSE_MS) * 0.75 + sustain);
    }
    return Math.min(1, p);
  }

  /** True while a word is being sung (or about to be). */
  singing(t: number): boolean {
    const o = this.onsets;
    const i = lowerBound(o, t + 1) - 1;
    if (i < 0) return false;
    return t <= o[i]! + Math.max(this.durs[i]!, 250);
  }

  /**
   * 0..1 energy at `t`: mostly density (slow), some onset pulse (fast).
   * ~0.8 words/s reads as calm, ~4.5 words/s as flat out.
   */
  at(t: number): number {
    const dens = Math.min(1, Math.max(0, (this.density(t) - 0.6) / 3.9));
    return Math.min(1, dens * 0.78 + this.pulse(t) * 0.22);
  }
}

/** Mix a live spectrum reading into the lyric energy. Bands are 0..1, low to high. */
export function blendSpectrum(lyric: number, bass: number, bands: ArrayLike<number> | null, ageMs: number): number {
  if (ageMs > 1500 || ageMs < 0) return lyric;
  let mean = 0;
  if (bands && bands.length) {
    for (let i = 0; i < bands.length; i += 1) mean += bands[i]!;
    mean /= bands.length;
  }
  const audio = Math.min(1, bass * 0.65 + mean * 0.6);
  // Fade the audio in/out over the last half second of freshness.
  const fresh = Math.min(1, Math.max(0, (1500 - ageMs) / 500));
  return lyric + (Math.max(lyric * 0.4, audio) - lyric) * 0.75 * fresh;
}
