export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
export const expoOut = (t: number): number => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * clamp01(t)));
export const cubicOut = (t: number): number => 1 - Math.pow(1 - clamp01(t), 3);
export const sineInOut = (t: number): number => 0.5 - 0.5 * Math.cos(Math.PI * clamp01(t));
export const smooth = (t: number): number => {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
};
/** Overshoot then settle. */
export const backOut = (t: number, s = 1.4): number => {
  const x = clamp01(t) - 1;
  return x * x * ((s + 1) * x + s) + 1;
};
/** Damped spring offset: 1 at t=0, crossing 0 at ~quarter period, settling to 0. */
export const spring = (ms: number, periodMs: number, decayPerMs: number): number =>
  ms <= 0 ? 1 : Math.exp(-ms * decayPerMs) * Math.cos((2 * Math.PI * ms) / periodMs);

/**
 * 0..1 "this word is being sung" envelope: eases in just before the word,
 * holds through it, eases out after.
 */
export function activeEnvelope(t: number, start: number, end: number): number {
  if (!(start === start)) return 0; // NaN: untimed
  if (t < start - 120 || t > end + 220) return 0;
  if (t < start) return smooth((t - (start - 120)) / 120);
  if (t <= end) return 1;
  return 1 - smooth((t - end) / 220);
}

/** AMLL's held-note curve: ease up over the first half, back down over the second. */
export function heldCurve(x: number): number {
  if (x <= 0 || x >= 1) return 0;
  return x < 0.5 ? sineInOut(x * 2) : 1 - sineInOut((x - 0.5) * 2);
}
