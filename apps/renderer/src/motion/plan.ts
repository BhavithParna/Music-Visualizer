/**
 * The choreography plan: computed once per lyric document, then read by the
 * frame as a pure function of position.
 *
 * For every phrase it fixes WHEN (enter / legible / exit) and HOW (entrance,
 * exit, camera move, accent variants). Decisions are deterministic: they hash
 * the phrase text and index, and "never the same entrance twice in a row" is
 * resolved by a single forward pass over the document -- so the result depends
 * on the song, never on playback history (seeks, pins and loops all agree).
 *
 * Hand-off rules (tested in plan.test.ts):
 *  - a phrase never starts leaving before its last word has been sung
 *    (allowing the wipe to finish a hair early: EXIT_TOLERANCE),
 *  - the outgoing phrase is completely gone before the incoming one appears,
 *  - a gap shorter than INTERLUDE_MS is bridged by holding the phrase, so the
 *    screen is never empty between phrases; longer gaps get an interlude.
 */
import { hash, isWeak, pickHero } from '../layout/hero.js';
import type { Look } from '../look.js';
import { LyricEnergy } from './energy.js';

export type Entrance = 'slam' | 'rise' | 'cascade' | 'trackin' | 'flip' | 'whip' | 'fade';
/** 'blur' leaves in place: a quick defocus and settle, for the soft looks. */
export type ExitKind = 'up' | 'down' | 'left' | 'right' | 'zoom' | 'blur';
export type CameraMove = 'push' | 'pull' | 'driftL' | 'driftR';

export interface EntranceSpec {
  /** Time until everything has landed (excluding stagger). */
  dur: number;
  /** Time after inStart from which the phrase can be read. */
  legible: number;
  /** Per-word (or per-letter for cascade) stagger. */
  stagger: number;
  /** Usable when the hand-off is tight (it reads quickly). */
  fast: boolean;
}

export const ENTRANCES: Record<Entrance, EntranceSpec> = {
  slam: { dur: 420, legible: 80, stagger: 45, fast: true },
  whip: { dur: 340, legible: 110, stagger: 35, fast: true },
  rise: { dur: 560, legible: 120, stagger: 55, fast: true },
  flip: { dur: 540, legible: 170, stagger: 60, fast: false },
  cascade: { dur: 520, legible: 220, stagger: 24, fast: false },
  trackin: { dur: 950, legible: 320, stagger: 0, fast: false },
  fade: { dur: 750, legible: 300, stagger: 0, fast: false },
};

export const OUT_MS = 170;
export const OUT_TIGHT_MS = 110;
export const INTERLUDE_MS = 4000;
export const GHOST_MS = 620;
/** The exit may begin this long before the last word's nominal end (the wipe completes by then). */
export const EXIT_TOLERANCE_MS = 80;
const MAX_LEAD = 220;
const MIN_LEAD = 120;
const TAIL_MIN = 700;
const TAIL_MAX = 1800;

export interface PhraseLike {
  text: string;
  startMs: number;
  endMs: number;
  words: { text: string; startMs: number; endMs: number }[];
  lineIndex: number;
  phraseIndex: number;
  carriesGlyph: boolean;
  background?: boolean;
}

export interface Variants {
  heroIndex: number;
  glyph?: string;
  chip?: number;
  outline?: number;
  heroAccent: boolean;
  italicSupport: boolean;
  capsSmall: boolean;
  align: 'center' | 'left' | 'right';
}

export interface Beat {
  index: number;
  /** First word's start. */
  start: number;
  /** Last word's end (when the wipe must be complete). */
  sungEnd: number;
  inStart: number;
  legible: number;
  exitStart: number;
  exitEnd: number;
  entrance: Entrance;
  exit: ExitKind;
  /** Side a whip enters from: -1 left, +1 right. */
  side: -1 | 1;
  camera: CameraMove;
  energy: number;
  lineLevel: boolean;
  tight: boolean;
  /** Entrance duration multiplier from the look (> 1 slower). */
  speed: number;
  variants: Variants;
}

export interface Interlude {
  start: number;
  end: number;
}

export interface Plan {
  beats: Beat[];
  interludes: Interlude[];
  /** Sorted inStart of each beat, for binary search. */
  starts: Float64Array;
}

export interface PlanOptions {
  /** The whole document only has line timing (or interpolated words). */
  lineLevel: boolean;
  glyphs?: Record<number, string>;
  /** The track's look: entrance weights, speed, camera and exit style, accent policy. */
  look?: Look;
}

const graphemes = (s: string): number => [...s].length;

/** Weighted pick from candidates by a hash value. */
function pick<T>(cands: [T, number][], h: number): T {
  const total = cands.reduce((a, [, w]) => a + w, 0);
  let x = ((h % 10007) / 10007) * total;
  for (const [v, w] of cands) {
    x -= w;
    if (x < 0) return v;
  }
  return cands[cands.length - 1]![0];
}

/**
 * Candidate entrances. A line's FIRST phrase gets a "lead" entrance chosen by
 * energy; the phrases that follow within the line "answer" it with a lighter
 * move, so a line reads as one designed gesture rather than a random series.
 */
export function entrancePool(energy: number, lead: Entrance | null, lineLevel: boolean, singleHeld: boolean): [Entrance, number][] {
  if (lineLevel) return [['trackin', 2], ['fade', 1]];
  if (lead) {
    // Follow-ups answer the lead.
    const answers: Record<Entrance, [Entrance, number][]> = {
      slam: [['cascade', 2], ['rise', 2], ['whip', 1]],
      whip: [['rise', 2], ['slam', 1], ['whip', 1]],
      rise: [['cascade', 2], ['flip', 1], ['slam', 1]],
      flip: [['rise', 2], ['cascade', 1]],
      cascade: [['rise', 2], ['flip', 1]],
      trackin: [['cascade', 2], ['rise', 1]],
      fade: [['rise', 1]],
    };
    return answers[lead];
  }
  if (singleHeld) return [['trackin', 2], ['cascade', 2], ['slam', 1]];
  if (energy > 0.62) return [['slam', 3], ['whip', 3], ['flip', 1], ['rise', 1]];
  if (energy > 0.3) return [['slam', 2], ['flip', 2], ['rise', 2], ['cascade', 1], ['whip', 1]];
  return [['trackin', 3], ['flip', 2], ['rise', 2], ['cascade', 1]];
}

export const leadFor = (e: Entrance, speed = 1): number =>
  Math.min(MAX_LEAD, Math.max(MIN_LEAD, ENTRANCES[e].legible * speed + 30));

/** Phrase is "timed": has words with real per-word timing. */
const timed = (p: PhraseLike): boolean => p.words.length > 0;

export function buildPlan(phrases: PhraseLike[], opts: PlanOptions): Plan {
  const energy = new LyricEnergy(phrases.flatMap((p) => p.words));
  // A line heard three times or more is a hook: it earns the boldest treatment.
  const lineCount = new Map<string, number>();
  for (const p of phrases) if (p.phraseIndex === 0) lineCount.set(p.text, (lineCount.get(p.text) ?? 0) + 1);

  const beats: Beat[] = [];
  const interludes: Interlude[] = [];
  const look = opts.look;
  const speed = look?.motion.speed ?? 1;
  const weightOf = (k: Entrance): number => look?.motion.weights[k] ?? 1;
  const accentUse = look?.colour.accentUse ?? 'hero';
  const accentEvery = look?.colour.accentEvery ?? 2;
  let lastSlamAt = -Infinity;
  let lineLead: Entrance = 'rise';
  let lastChip = -10;
  let lastAccent = -10;
  let lastOutline = -10;

  phrases.forEach((p, i) => {
    const lineLevel = opts.lineLevel || !timed(p);
    const start = timed(p) ? p.words[0]!.startMs : p.startMs;
    const sungEnd = timed(p) ? Math.max(...p.words.map((w) => w.endMs)) : p.endMs;
    const lineHash = hash(`${p.lineIndex}:${phrases.find((q) => q.lineIndex === p.lineIndex)?.text ?? p.text}`);
    const h = hash(`${p.text}#${p.phraseIndex}`);

    // Energy: phrase's own word rate blended with the neighbourhood.
    const span = Math.max(250, sungEnd - start);
    const rate = (p.words.length * 1000) / span;
    const local = (energy.at(start) + energy.at((start + sungEnd) / 2)) / 2;
    const e = Math.min(1, Math.max(0, 0.55 * Math.min(1, Math.max(0, (rate - 0.8) / 4)) + 0.45 * local));

    const prev = beats[i - 1];
    const words = p.words.length ? p.words : p.text.split(/\s+/).filter(Boolean).map((t) => ({ text: t, startMs: p.startMs, endMs: p.endMs }));
    const heroIndex = pickHero(words);
    const heroText = words[heroIndex]?.text.trim() ?? '';

    // ---- entrance -------------------------------------------------------------
    const tolPrev = prev ? exitTolerance(phrases[i - 1]!) : 0;
    const singleHeld = words.length === 1 && sungEnd - start >= 900;
    const leadEntrance = p.phraseIndex > 0 ? lineLead : null;
    const choose = (requireFast: boolean): Entrance => {
      let pool = entrancePool(e, leadEntrance, lineLevel, singleHeld)
        .map(([k, w]): [Entrance, number] => [k, w * weightOf(k)])
        .filter(([k, w]) => k !== prev?.entrance && w > 0.01);
      if (graphemes(heroText) > 8) pool = pool.filter(([k]) => k !== 'cascade');
      if (start - lastSlamAt < (requireFast ? 1600 : 2600)) pool = pool.filter(([k]) => k !== 'slam');
      if (requireFast) pool = pool.filter(([k]) => ENTRANCES[k].fast);
      if (!pool.length) {
        // The look's own favourites first (still respecting speed and no-repeat), then the stock fallback.
        // (A soft look would rather repeat its own entrance than borrow a whip.)
        const own = (repeat: boolean): [Entrance, number][] => (Object.keys(ENTRANCES) as Entrance[])
          .filter((k) => (repeat || k !== prev?.entrance) && weightOf(k) > 0.3 && (!requireFast || ENTRANCES[k].fast) && (!lineLevel || k === 'fade' || k === 'trackin'))
          .map((k): [Entrance, number] => [k, weightOf(k)]);
        pool = own(false);
        if (!pool.length) pool = own(true);
        if (!pool.length) {
          pool = (lineLevel ? [['fade', 1], ['trackin', 1]] : [['rise', 1], ['whip', 1], ['slam', 1]]) as [Entrance, number][];
          pool = pool.filter(([k]) => k !== prev?.entrance);
        }
      }
      return pick(pool, h);
    };
    let entrance = choose(false);
    const wouldBeTight = (en: Entrance): boolean =>
      Boolean(prev) && prev!.sungEnd - tolPrev + OUT_MS > start - leadFor(en, speed);
    if (!lineLevel && wouldBeTight(entrance) && !ENTRANCES[entrance].fast) entrance = choose(true);
    if (p.phraseIndex === 0) lineLead = entrance;
    if (entrance === 'slam') lastSlamAt = start;

    // ---- hand-off with the previous phrase ------------------------------------
    const ideal = start - leadFor(entrance, speed);
    let inStart = ideal;
    let tight = false;
    if (prev) {
      const earliest = prev.sungEnd - tolPrev;
      let exitStart: number;
      let out = OUT_MS;
      if (start - prev.sungEnd > INTERLUDE_MS) {
        const tail = Math.min(TAIL_MAX, Math.max(TAIL_MIN, phrases[i - 1]!.endMs - prev.sungEnd));
        exitStart = Math.max(earliest, Math.min(prev.sungEnd + tail, ideal - out));
      } else {
        exitStart = Math.max(earliest, ideal - out);
        if (exitStart + out > ideal) {
          tight = true;
          out = OUT_TIGHT_MS;
          exitStart = Math.max(earliest, ideal - out);
        }
      }
      // Never leave before having been readable for a moment, if there is room.
      exitStart = Math.max(exitStart, Math.min(prev.legible + 220, ideal - out));
      prev.exitStart = exitStart;
      prev.exitEnd = exitStart + out;
      inStart = Math.max(ideal, prev.exitEnd);
      if (inStart > ideal) tight = true;
      const gapStart = prev.exitEnd + 250;
      const gapEnd = inStart - 250;
      if (gapEnd - gapStart >= 1500 && start - prev.sungEnd > INTERLUDE_MS) interludes.push({ start: gapStart, end: gapEnd });
    } else if (ideal > INTERLUDE_MS) {
      interludes.push({ start: Math.min(800, ideal / 4), end: ideal - 300 });
    }

    // ---- exit of the PREVIOUS phrase depends on what comes in ----------------
    const side: -1 | 1 = (h >>> 7) % 2 === 0 ? 1 : -1;
    if (prev) {
      const style = look?.motion.exit ?? 'cut';
      prev.exit =
        entrance === 'whip' ? (side > 0 ? 'left' : 'right')
        : entrance === 'slam' ? 'zoom'
        : style === 'soft' ? 'blur'
        : style === 'punch' && (h >>> 5) % 3 === 0 ? 'zoom'
        : entrance === 'rise' || entrance === 'cascade' ? 'up'
        : prev.exit;
    }

    // ---- camera: alternate, never repeat ---------------------------------------
    const camPool: CameraMove[] = ['push', 'pull', 'driftL', 'driftR'];
    const camOptions = camPool.filter((c) => c !== prev?.camera);
    const camera = entrance === 'slam'
      ? 'pull'
      : look
        ? pick(camOptions.map((c): [CameraMove, number] => [c, look.motion.cameraWeights[c]]), h >>> 3)
        : camOptions[(h >>> 3) % camOptions.length]!;

    // ---- accents, sparingly ------------------------------------------------------
    const variants: Variants = {
      heroIndex,
      heroAccent: false,
      italicSupport: lineHash % 3 === 0,
      capsSmall: (lineHash >>> 4) % 3 === 0,
      align: (['center', 'center', 'center', 'left', 'right'] as const)[(lineHash >>> 8) % 5]!,
    };
    const glyph = p.carriesGlyph ? opts.glyphs?.[p.lineIndex] : undefined;
    if (glyph) variants.glyph = glyph;
    const hook = (lineCount.get(phrases.find((q) => q.lineIndex === p.lineIndex && q.phraseIndex === 0)?.text ?? '') ?? 0) >= 3;
    const supportIdx = words.map((_, k) => k).filter((k) => k !== heroIndex && graphemes(words[k]!.text.trim()) >= 2);
    const canChip = !look || look.type.chip;
    const canOutline = !look || look.type.outline;
    const chipEvery = accentUse === 'chip' ? accentEvery : 3;
    const chipOdds = accentUse === 'chip' ? 3 : 5;
    if (!lineLevel) {
      // A chip is a SMALL word in a bar (the reel's boxed "from", "girl"): never
      // the hero, never a long word, never two close together.
      const chipable = canChip ? supportIdx.filter((k) => graphemes(words[k]!.text.trim()) <= 6) : [];
      if (chipable.length && i - lastChip > chipEvery && ((h >>> 11) % chipOdds === 0 || (hook && p.phraseIndex === 0))) {
        const after = chipable.filter((k) => k > heroIndex);
        const from = after.length ? after : chipable;
        variants.chip = from[(h >>> 13) % from.length]!;
        lastChip = i;
      }
      const outlineable = supportIdx.filter((k) => k !== variants.chip && !isWeak(words[k]!.text) && graphemes(words[k]!.text.trim()) >= 3);
      if (canOutline && outlineable.length && i - lastOutline > 4 && (h >>> 17) % 4 === 0) {
        variants.outline = outlineable[0]!;
        lastOutline = i;
      }
      if (accentUse === 'hero' && i - lastAccent > accentEvery && ((h >>> 19) % 3 === 0 || hook)) {
        variants.heroAccent = true;
        lastAccent = i;
      }
    }

    const beat: Beat = {
      index: i,
      start,
      sungEnd,
      inStart,
      legible: inStart + ENTRANCES[entrance].legible * speed,
      exitStart: 0,
      exitEnd: 0,
      entrance,
      exit: (h >>> 21) % 4 === 0 ? 'down' : 'up',
      side,
      camera,
      energy: e,
      lineLevel,
      tight,
      speed,
      variants,
    };
    beats.push(beat);
  });

  // Last phrase: hold through its trailing rest, then leave.
  const last = beats[beats.length - 1];
  if (last) {
    const p = phrases[phrases.length - 1]!;
    const tail = Math.min(TAIL_MAX, Math.max(TAIL_MIN, p.endMs - last.sungEnd));
    last.exitStart = Math.max(last.sungEnd + tail, last.legible + 400);
    last.exitEnd = last.exitStart + OUT_MS;
  }

  return { beats, interludes, starts: Float64Array.from(beats, (b) => b.inStart) };
}

export function exitTolerance(p: PhraseLike): number {
  const lastWord = p.words[p.words.length - 1];
  if (!lastWord) return 0;
  return Math.min(EXIT_TOLERANCE_MS, 0.2 * Math.max(0, lastWord.endMs - lastWord.startMs));
}

/** Index of the beat on screen at `t` (entering, holding or exiting), or -1. */
export function activeBeat(plan: Plan, t: number): number {
  // Largest i with inStart <= t.
  let lo = 0;
  let hi = plan.starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (plan.starts[mid]! <= t) lo = mid + 1;
    else hi = mid;
  }
  const i = lo - 1;
  if (i < 0) return -1;
  return t < plan.beats[i]!.exitEnd ? i : -1;
}

/** Index of the beat whose ghost is visible at `t`, or -1. */
export function ghostBeat(plan: Plan, t: number): number {
  let lo = 0;
  let hi = plan.starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (plan.starts[mid]! <= t) lo = mid + 1;
    else hi = mid;
  }
  // The ghost belongs to a beat that has started exiting; check the last two.
  for (let i = lo - 1; i >= Math.max(0, lo - 3); i -= 1) {
    const b = plan.beats[i]!;
    if (t >= b.exitStart && t < b.exitStart + GHOST_MS) return i;
  }
  return -1;
}

/** Interlude covering `t`, or null. */
export function interludeAt(plan: Plan, t: number): Interlude | null {
  for (const it of plan.interludes) if (t >= it.start && t < it.end) return it;
  return null;
}
