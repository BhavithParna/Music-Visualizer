/**
 * Phrase preparation cache.
 *
 * A phrase is composed, rasterised and uploaded ONCE, ahead of time, in idle
 * slices while the previous phrase holds -- so the frame it appears on costs
 * nothing new. This is a cache keyed by beat index, not state: dropping it
 * (resize, context loss, new lyrics) only costs re-preparation.
 *
 * Only a seek or a cold start can need a phrase that is not ready; then it is
 * prepared synchronously, once.
 */
import type { LyricWord } from '@lyricroom/shared';
import type { Measure, TypeSpec } from './layout/compose.js';
import type { Phrase } from './layout/phrases.js';
import type { Plan } from './motion/plan.js';
import type { TextRenderer } from './gl/text.js';
import { preparePhrase, type PreparedPhrase } from './type/prepare.js';

/** How many phrases ahead of the playhead to keep ready. */
const AHEAD = 3;
/** Keep this many behind (the ghost needs the previous one). */
const BEHIND = 1;

type IdleHandle = number;
const ric: (cb: (d: { timeRemaining(): number }) => void) => IdleHandle =
  typeof requestIdleCallback === 'function'
    ? (cb) => requestIdleCallback(cb, { timeout: 120 })
    : (cb) => window.setTimeout(() => cb({ timeRemaining: () => 8 }), 16);

export class PhraseCache {
  private map = new Map<number, PreparedPhrase>();
  private phrases: Phrase[] = [];
  private plan: Plan | null = null;
  private idlePending = false;
  private wanted = -1;
  private lastAround = -1;
  /** Bumped on every reset, so a stale idle job never stores into the new epoch. */
  private epoch = 0;
  ready = false;
  viewport = { w: 1, h: 1, portrait: false };
  maxTexture = 4096;
  /** The track look's type: set it, then clear(), when the look's type key changes. */
  type: TypeSpec | undefined = undefined;
  /** Stats for the dev overlay. */
  syncPrepares = 0;
  idlePrepares = 0;
  lastPrepMs = 0;

  constructor(private renderer: TextRenderer, private measure: Measure) {}

  setDoc(phrases: Phrase[], plan: Plan | null): void {
    this.clear();
    this.phrases = phrases;
    this.plan = plan;
  }

  setRenderer(r: TextRenderer): void {
    this.renderer = r;
  }

  /** Drop everything (resize, new doc, context loss). */
  clear(): void {
    this.epoch += 1;
    this.lastAround = -1;
    this.idlePending = false;
    for (const p of this.map.values()) this.free(p);
    this.map.clear();
  }

  /** Forget GPU objects without deleting them (the context is gone). */
  dropLost(): void {
    this.epoch += 1;
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }

  get bytes(): number {
    let b = 0;
    for (const p of this.map.values()) b += p.bytes;
    return b;
  }

  /** Prepared phrase for beat `i`; prepares synchronously when `sync`. */
  get(i: number, sync: boolean): PreparedPhrase | null {
    const hit = this.map.get(i);
    if (hit) return hit;
    if (!sync || !this.ready) return null;
    this.syncPrepares += 1;
    return this.make(i);
  }

  private make(i: number): PreparedPhrase | null {
    const plan = this.plan;
    const phrase = this.phrases[i];
    if (!plan || !phrase) return null;
    const t0 = performance.now();
    const next = this.phrases[i + 1];
    const p = preparePhrase({
      beat: plan.beats[i]!,
      words: phrase.words as LyricWord[],
      fallbackText: phrase.text,
      viewport: this.viewport,
      measure: this.measure,
      maxTexture: this.maxTexture,
      endsLine: !next || next.lineIndex !== phrase.lineIndex,
      type: this.type,
    });
    p.tex = this.renderer.upload(p.atlas!);
    p.glowTex = this.renderer.upload(p.glow!);
    // The canvases are not needed once uploaded; release their memory now.
    p.atlas!.width = p.atlas!.height = 0;
    p.glow!.width = p.glow!.height = 0;
    p.atlas = null;
    p.glow = null;
    this.map.set(i, p);
    this.lastPrepMs = performance.now() - t0;
    return p;
  }

  private free(p: PreparedPhrase): void {
    this.renderer.deleteTexture(p.tex);
    this.renderer.deleteTexture(p.glowTex);
    p.tex = p.glowTex = null;
  }

  /**
   * Called once per frame with the beat on screen (or the next one due).
   * Evicts far phrases and schedules the next missing one in an idle slice.
   * Allocation-free unless it actually evicts or schedules.
   */
  maintain(around: number): void {
    if (!this.ready || around < 0) return;
    if (around !== this.lastAround) {
      this.lastAround = around;
      for (const [k, p] of this.map) {
        if (k < around - BEHIND || k > around + AHEAD) {
          this.free(p);
          this.map.delete(k);
        }
      }
    }
    if (this.idlePending) return;
    for (let i = around; i <= around + AHEAD && i < this.phrases.length; i += 1) {
      if (!this.map.has(i)) {
        this.wanted = i;
        this.idlePending = true;
        const epoch = this.epoch;
        ric((deadline) => {
          this.idlePending = false;
          if (epoch !== this.epoch) return;
          // Only spend the slice if there is room; otherwise try again next idle period.
          if (deadline.timeRemaining() < 4 && this.map.size > 0) return;
          if (!this.map.has(this.wanted)) {
            this.idlePrepares += 1;
            this.make(this.wanted);
          }
        });
        return;
      }
    }
  }
}
