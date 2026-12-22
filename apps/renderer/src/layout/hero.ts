/**
 * Which word in a phrase is the hero.
 *
 * Ported from the old layout engine, which got this part right: the hero is the
 * word *held* longest relative to its neighbours (so a dense rap phrase and a
 * held ballad phrase both compose), with a nudge for longer words and for the
 * phrase-final rhyme, and a stopword can never win however long a provider
 * stretches it.
 */

export interface TimedText {
  text: string;
  startMs: number;
  endMs: number;
}

/** Words that must never be the hero, however long they are held. */
const WEAK = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'if', 'so', 'as', 'at', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'to',
  'with', 'up', 'down', 'out', 'off', 'over', 'is', 'am', 'are', 'was', 'were', 'be', 'been', 'do', 'does', 'did',
  'i', 'me', 'my', 'we', 'us', 'our', 'you', 'your', 'he', 'him', 'his', 'she', 'her', 'it', 'its', 'they', 'them',
  'that', 'this', 'these', 'those', 'oh', 'yeah', 'uh', 'ah', 'na', 'la', 'ooh', 'hey', "i'm", "it's", "you're",
]);

export const isWeak = (t: string): boolean =>
  WEAK.has(t.trim().toLowerCase().replace(/[^a-z']/g, ''));

/** Deterministic 32-bit FNV-1a, so the same phrase always looks the same. */
export function hash(s: string, seed = 2166136261): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // Final avalanche so close inputs ("a1", "a2") land far apart.
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return h >>> 0;
}

/** Index of the hero word. Empty input returns 0. */
export function pickHero(words: TimedText[]): number {
  if (words.length <= 1) return 0;
  const durations = words.map((w) => Math.max(1, w.endMs - w.startMs));
  const mean = durations.reduce((a, b) => a + b, 0) / durations.length;
  let best = -1;
  let bestScore = -Infinity;
  words.forEach((w, i) => {
    const text = w.text.trim();
    if (isWeak(text)) return;
    const hold = durations[i]! / mean;
    const len = Math.min(text.replace(/[^\p{L}\p{N}']/gu, '').length, 10) / 10;
    const rhyme = i === words.length - 1 ? 0.45 : 0;
    const score = hold * 1.15 + len * 0.7 + rhyme;
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  });
  if (best >= 0) return best;
  // Every word is weak: fall back to the longest-held one.
  let at = 0;
  for (let i = 1; i < words.length; i += 1) if (durations[i]! > durations[at]!) at = i;
  return at;
}
