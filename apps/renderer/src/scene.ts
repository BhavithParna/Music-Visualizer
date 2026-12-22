/**
 * The frame, as a pure function of the playhead.
 *
 * `SceneBuilder.build(t, ...)` looks up which phrase is on screen (binary
 * search in the plan), evaluates every letter's transform from the entrance /
 * hold / exit / camera functions at `t`, and writes instances into the
 * renderer's preallocated Float32Array. Nothing here allocates: all scratch is
 * module-level and reused, so the loop produces no garbage.
 */
import type { Grade, RGB } from './grade.js';
import { FAMILY_DEFS, type Look, type LookColours } from './look.js';
import type { Batch, TextRenderer } from './gl/text.js';
import { FLOATS, MAX_INSTANCES } from './gl/text.js';
import {
  activeEnvelope, backOut, clamp01, cubicOut, expoOut, heldCurve, sineInOut, smooth, spring,
} from './motion/ease.js';
import { activeBeat, ghostBeat, GHOST_MS, interludeAt, type Beat, type Plan } from './motion/plan.js';
import { evalKeys, Mode, type LetterRec, type PreparedPhrase, type WordRec } from './type/prepare.js';

// ---------------------------------------------------------------- scratch ---

/** Word-level transform at one sample time. */
const W = { dx: 0, dy: 0, s: 1, rz: 0, rx: 0, a: 1, soft: 0, sx: 1, sy: 1, clip: 1e9, flash: 0, lift: 0, bottom: false };
/** Letter-level transform. */
const L = { dx: 0, dy: 0, s: 1, rz: 0, a: 1, soft: 0, glow: 0 };
/** Camera. */
const C = { s: 1, ox: 0, oy: 0, r: 0, cx: 0, cy: 0 };
/** Evaluated instance geometry. */
const G = { x: 0, y: 0, pvx: 0, pvy: 0, rz: 0, rx: 0, s: 1, sx: 1, sy: 1, a: 1, soft: 0, clip: 1e9, glow: 0, lift: 0 };

const TAU = Math.PI * 2;
/** Strength of type not yet sung (with a slightly dimmer colour). */
const UNSUNG_ALPHA = 0.58;

export interface FrameInfo {
  focusX: number;
  focusY: number;
  /** Type block size in uv, quantised (the backdrop darkens this region). */
  extentW: number;
  extentH: number;
  /** Something typographic is visible. */
  type: boolean;
  /** An instrumental interlude is showing. */
  interlude: boolean;
  /** Index of the beat on screen, -1 for none. */
  beat: number;
  instances: number;
}

export class SceneBuilder {
  readonly batches: Batch[] = Array.from({ length: 8 }, () => ({ first: 0, count: 0, tex: null, glow: null, additive: false }));
  nBatches = 0;
  used = 0;
  private d: Float32Array;
  // Colours as flat numbers so the hot path never indexes tuples.
  private text: RGB = [0.95, 0.93, 0.88];
  private dim: RGB = [0.42, 0.41, 0.39];
  private accent: RGB = [0.9, 0.7, 0.4];
  private accentDim: RGB = [0.5, 0.4, 0.3];
  private glowC: RGB = [1, 0.8, 0.6];
  private base: RGB = [0.05, 0.05, 0.06];
  private chipDim: RGB = [0.4, 0.3, 0.2];
  private ghostC: RGB = [0.6, 0.5, 0.4];
  /** Chip box and its lettering (cream box, dark text; or the accent box). */
  private chipBox: RGB = [0.95, 0.93, 0.88];
  private chipInk: RGB = [0.05, 0.05, 0.06];
  /** Scratch colour for the "accent on the sung word" treatment. */
  private sungMix: RGB = [0, 0, 0];
  // The look's motion and finish, as plain numbers for the hot path.
  private shake = 1;
  private flash = 1;
  private camAmt = 1;
  private handheld = 1;
  private smearAmt = 1;
  private glowGain = 1;
  private sheen = 1;
  private accentSung = false;
  readonly info: FrameInfo = { focusX: 0.5, focusY: 0.5, extentW: 0, extentH: 0, type: false, interlude: false, beat: -1, instances: 0 };
  vw = 1;
  vh = 1;

  constructor(renderer: TextRenderer) {
    this.d = renderer.data;
  }

  /** Colours from the grade, as the look sets them (tint, glow source, accent policy). */
  setGrade(g: Grade, c?: LookColours): void {
    const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    const text = c?.text ?? g.text;
    const textDim = c?.textDim ?? g.textDim;
    this.text = text;
    this.dim = mix(textDim, text, 0.8);
    this.accent = c?.accent ?? g.accent;
    this.accentDim = mix(textDim, this.accent, 0.45);
    this.glowC = c?.glow ?? g.glow;
    this.base = g.base;
    this.chipDim = mix(g.base, this.accent, 0.5);
    this.ghostC = mix(text, this.glowC, 0.5);
    this.chipBox = this.chipAccent ? this.accent : text;
    this.chipInk = g.base;
    this.cSung = this.text;
    this.cUnsung = this.dim;
  }

  private chipAccent = false;

  /** The look's motion personality and finish. Call before setGrade (chip colours depend on it). */
  setLook(look: Look | null): void {
    const m = look?.motion;
    this.shake = m?.shake ?? 1;
    this.flash = m?.flash ?? 1;
    this.camAmt = m?.camera ?? 1;
    this.handheld = m?.handheld ?? 1;
    this.smearAmt = m?.smear ?? 1;
    this.glowGain = look?.colour.glowGain ?? 1;
    this.sheen = look ? FAMILY_DEFS[look.family].sheen : 1;
    this.accentSung = look?.colour.accentUse === 'sung';
    this.chipAccent = look?.colour.accentUse === 'chip';
  }

  /**
   * Build the frame for position `t`. `get(i)` returns a prepared phrase or
   * null (not ready: it is skipped rather than drawn wrong).
   */
  build(t: number, plan: Plan | null, get: (i: number, sync: boolean) => PreparedPhrase | null, energy: number): FrameInfo {
    this.used = 0;
    this.nBatches = 0;
    const info = this.info;
    info.type = false;
    info.interlude = false;
    info.beat = -1;
    info.focusX = 0.5;
    info.focusY = 0.5;
    info.extentW = 0;
    info.extentH = 0;
    if (plan) {
      const gi = ghostBeat(plan, t);
      const ai = activeBeat(plan, t);
      const ghost = gi >= 0 && gi !== ai ? get(gi, false) : null;
      const P = ai >= 0 ? get(ai, true) : null;
      if (ghost) this.emitGhost(ghost, plan.beats[gi]!, t);
      if (P) {
        const beat = plan.beats[ai]!;
        info.beat = ai;
        info.type = true;
        info.focusX = P.cx / this.vw;
        info.focusY = P.cy / this.vh;
        // Per-phrase constant (rest bounds), quantised: never per-frame jitter.
        const q = 0.02;
        info.extentW = Math.ceil((P.comp.bounds.r - P.comp.bounds.l) / this.vw / q) * q;
        info.extentH = Math.ceil((P.comp.bounds.b - P.comp.bounds.t) / this.vh / q) * q;
        this.emitPhrase(P, beat, t, energy);
      }
      const inter = interludeAt(plan, t);
      info.interlude = Boolean(inter);
      if (inter) this.emitDots(t, inter.start, inter.end);
    }
    info.instances = this.used;
    return info;
  }

  // ------------------------------------------------------------- batches ---

  private open(tex: WebGLTexture | null, glow: WebGLTexture | null, additive: boolean): void {
    const b = this.batches[this.nBatches]!;
    b.first = this.used;
    b.count = 0;
    b.tex = tex;
    b.glow = glow;
    b.additive = additive;
    this.nBatches += 1;
  }

  private close(): void {
    const b = this.batches[this.nBatches - 1]!;
    b.count = this.used - b.first;
    if (!b.count) this.nBatches -= 1;
  }

  /** Write one instance. Geometry from G unless overridden by args. */
  private put(
    px: number, py: number, w: number, h: number, pvx: number, pvy: number, rz: number, rx: number,
    u0: number, v0: number, u1: number, v1: number,
    sung: RGB, alpha: number, unsung: RGB, soft: number,
    wx0: number, wx1: number, wipe: number, feather: number,
    mode: number, scale: number, sx: number, sy: number,
    clip: number, gain: number, sheen: number, unsungA = 1,
  ): void {
    if (this.used >= MAX_INSTANCES || alpha <= 0.001) return;
    const d = this.d;
    let o = this.used * FLOATS;
    d[o++] = px; d[o++] = py; d[o++] = w; d[o++] = h;
    d[o++] = pvx; d[o++] = pvy; d[o++] = rz; d[o++] = rx;
    d[o++] = u0; d[o++] = v0; d[o++] = u1; d[o++] = v1;
    d[o++] = sung[0]; d[o++] = sung[1]; d[o++] = sung[2]; d[o++] = alpha;
    d[o++] = unsung[0]; d[o++] = unsung[1]; d[o++] = unsung[2]; d[o++] = soft;
    d[o++] = wx0; d[o++] = wx1; d[o++] = wipe; d[o++] = feather;
    d[o++] = mode; d[o++] = scale; d[o++] = sx; d[o++] = sy;
    d[o++] = clip; d[o++] = gain; d[o++] = sheen; d[o] = unsungA;
    this.used += 1;
  }

  // -------------------------------------------------------------- motion ---

  private camera(P: PreparedPhrase, b: Beat, t: number): void {
    const span = Math.max(1, b.exitEnd - b.inStart);
    const q = sineInOut((t - b.inStart) / span);
    const vw = this.vw;
    const k = this.vh / 1080;
    C.cx = P.cx;
    C.cy = P.cy;
    C.s = 1;
    C.ox = 0;
    C.oy = 0;
    // The look scales the move (a ballad's long push-in, a poster's near-locked frame), never past 6 %.
    const a = Math.min(1.75, this.camAmt);
    switch (b.camera) {
      case 'push': C.s = 1 - 0.035 * a + 0.035 * a * q; break;
      case 'pull': C.s = 1 - 0.035 * a * q; break;
      case 'driftL': C.ox = vw * 0.012 * a * (1 - 2 * q); C.s = 0.985; break;
      case 'driftR': C.ox = -vw * 0.012 * a * (1 - 2 * q); C.s = 0.985; break;
    }
    // Barely-there handheld: incommensurate slow sines of the playhead.
    const s = t / 1000;
    const hh = this.handheld;
    C.ox += (Math.sin(s * 0.71) * 0.6 + Math.sin(s * 1.37 + 1.3) * 0.4) * 1.6 * k * hh;
    C.oy += (Math.sin(s * 0.53 + 0.4) * 0.6 + Math.sin(s * 1.11 + 2.1) * 0.4) * 1.2 * k * hh;
    C.r = Math.sin(s * 0.29) * 0.0012 * hh;
    if (b.entrance === 'slam' && this.shake > 0) {
      const u = (t - b.inStart) / b.speed - 90;
      if (u > 0 && u < 700) {
        // About 7 Hz: a thud that settles. At 17 Hz it aliased against the
        // frame rate and read as the picture stuttering.
        const amp = 3.5 * k * this.shake * Math.exp(-u / 130);
        C.ox += amp * Math.sin(u * 0.045);
        C.oy += amp * 0.8 * Math.sin(u * 0.034 + 1);
      }
    }
  }

  private wordAt(P: PreparedPhrase, b: Beat, w: WordRec, t: number): void {
    W.dx = 0; W.dy = 0; W.s = 1; W.rz = 0; W.rx = 0; W.a = 1; W.soft = 0; W.sx = 1; W.sy = 1;
    W.clip = 1e9; W.flash = 0; W.bottom = false;
    const u = (t - b.inStart) / b.speed;
    const p = w.placed;
    const hero = p.role === 'hero';
    const heroSize = P.comp.heroSize;
    switch (b.entrance) {
      case 'slam': {
        const uw = u - (hero ? 0 : w.order * 20);
        if (uw < 0) { W.a = 0; break; }
        W.a = clamp01(uw / 70);
        W.s = 1 + (hero ? 0.5 : 0.22) * spring(uw, 385, 0.016);
        W.soft = 0.6 * (1 - clamp01(uw / 150));
        if (hero && uw > 70) W.flash = 0.6 * this.flash * Math.exp(-(uw - 70) / 150);
        break;
      }
      case 'rise': {
        const uw = u - w.order * 55;
        const q = expoOut(uw / 520);
        W.dy = (1 - q) * (p.ink.b - p.ink.t + p.size * 0.12) * 1.05;
        // The mask is feathered upward over 4% of the frame (gl/text.ts). It
        // sinks by that much as the word arrives, so the word at rest is
        // clear of it, and then it is dropped altogether.
        W.clip = q >= 1 ? 1e9 : p.ink.b + p.size * 0.08 + q * this.vh * 0.04;
        W.a = clamp01(uw / 80);
        W.soft = (1 - q) * 0.35;
        break;
      }
      case 'flip': {
        const uw = u - w.order * 60;
        const q = clamp01(uw / 540);
        W.rx = -1.4 * (1 - backOut(q, 1.1));
        W.a = clamp01(uw / 160);
        W.soft = (1 - q) * 0.3;
        W.bottom = true;
        break;
      }
      case 'whip': {
        // A fast lateral cut. The travel is bounded by the word's own width (a
        // wide phrase must not become a frame-wide band), the stretch is mild,
        // and the word only becomes visible as it decelerates.
        const uw = u - w.order * 35;
        const q = expoOut(uw / 300);
        const travel = Math.min(0.22 * this.vw, 0.6 * (w.placed.ink.r - w.placed.ink.l) + 0.04 * this.vw);
        W.dx = b.side * (1 - q) * travel;
        W.sx = 1 + 0.22 * (1 - q);
        W.a = clamp01((uw - 25) / 70);
        W.soft = (1 - q) * 0.55;
        break;
      }
      case 'trackin': {
        // Words drift apart with their letters, so word gaps never collapse.
        const q = cubicOut(u / 950);
        W.dx = (w.cx - P.cx) * 0.5 * (1 - q);
        break;
      }
      case 'fade': {
        const q = cubicOut(u / 750);
        W.a = q;
        W.s = 1.04 - 0.04 * q;
        W.soft = 1 - q;
        break;
      }
      default:
        break;
    }
    // Exit: fast, directional, blurring out. Short travel and a mild stretch:
    // it should read as a clean cut with a hint of motion, never as a smear.
    if (t >= b.exitStart) {
      const v = clamp01((t - b.exitStart) / Math.max(1, b.exitEnd - b.exitStart));
      const e = v * v;
      W.a *= Math.pow(1 - v, 1.6);
      W.soft = Math.max(W.soft, v * 0.7);
      const side = Math.min(0.08 * this.vw, 0.35 * heroSize);
      switch (b.exit) {
        case 'up': W.dy -= e * 0.18 * heroSize; W.sy *= 1 + 0.12 * v; break;
        case 'down': W.dy += e * 0.18 * heroSize; W.sy *= 1 + 0.12 * v; break;
        case 'left': W.dx -= e * side; W.sx *= 1 + 0.12 * v; break;
        case 'right': W.dx += e * side; W.sx *= 1 + 0.12 * v; break;
        case 'zoom': W.s *= 1 + 0.12 * e; break;
        case 'blur': W.s *= 1 - 0.035 * e; W.soft = Math.max(W.soft, v); break;
      }
    }
    // Hold: the sung word lifts.
    W.lift = activeEnvelope(t, w.start, w.end);
    // Small on purpose: at 5 % every word visibly hopped, and a fast verse
    // turned into a row of words bouncing in turn.
    W.dy -= 0.02 * p.size * W.lift;
  }

  private letterAt(P: PreparedPhrase, b: Beat, w: WordRec, l: LetterRec, t: number): void {
    L.dx = 0; L.dy = 0; L.s = 1; L.rz = 0; L.a = 1; L.soft = 0; L.glow = 0;
    const u = (t - b.inStart) / b.speed;
    const size = w.placed.size;
    if (b.entrance === 'cascade') {
      const stg = Math.min(24, 320 / Math.max(1, P.letters.length));
      const ul = u - l.gi * stg;
      const q = expoOut(ul / 480);
      L.dy = (1 - q) * 0.45 * size;
      L.rz = (1 - q) * 0.1;
      L.a = clamp01(ul / 180);
      L.soft = (1 - q) * 0.7;
    } else if (b.entrance === 'trackin') {
      const q = cubicOut(u / 950);
      L.dx = (1 - q) * (l.cx * 0.55 + Math.sign(l.cx) * 0.04 * size);
      L.a = smooth(u / 650);
      L.soft = Math.pow(1 - q, 1.4);
    }
    if (w.held > 0 && w.nLetters > 1) {
      const n = w.nLetters;
      const delay = (w.heldDur / 2.5 / n) * l.li;
      const e = heldCurve((t - w.start + 150 - delay) / (w.heldDur * 1.05));
      if (e > 0) {
        L.s *= 1 + e * 0.1 * w.held;
        L.dy -= e * 0.06 * w.held * size;
        L.dx -= e * 0.035 * w.held * (n / 2 - 0.5 - l.li) * size;
        L.glow += e * w.heldGlow;
      }
    }
  }

  /** Full pipeline for one letter at time t into G. */
  private evalInstance(P: PreparedPhrase, b: Beat, w: WordRec, l: LetterRec, t: number): void {
    this.camera(P, b, t);
    this.wordAt(P, b, w, t);
    this.letterAt(P, b, w, l, t);
    const pivX = l.x + l.w / 2;
    const pivY = W.bottom ? w.placed.ink.b : w.cy;
    // Letter level.
    const x1 = pivX + L.dx;
    const y1 = pivY + L.dy;
    // Word level, about the word's ink centre.
    const cr = Math.cos(W.rz), sr = Math.sin(W.rz);
    let rx = (x1 - w.cx) * W.sx * W.s;
    let ry = (y1 - w.cy) * W.sy * W.s;
    const x2 = w.cx + W.dx + cr * rx - sr * ry;
    const y2 = w.cy + W.dy + sr * rx + cr * ry;
    // Camera, about the block centre.
    const cc = Math.cos(C.r), sc = Math.sin(C.r);
    rx = (x2 - C.cx) * C.s;
    ry = (y2 - C.cy) * C.s;
    G.x = C.cx + C.ox + cc * rx - sc * ry;
    G.y = C.cy + C.oy + sc * rx + cc * ry;
    G.pvx = pivX - l.x;
    G.pvy = pivY - l.y;
    G.rz = L.rz + W.rz + C.r;
    G.rx = W.rx;
    G.s = L.s * W.s * C.s;
    G.sx = W.sx;
    G.sy = W.sy;
    G.a = L.a * W.a;
    G.soft = Math.max(L.soft, W.soft);
    G.clip = W.clip < 1e8 ? C.cy + C.oy + (W.clip - C.cy) * C.s : 1e9;
    G.glow = L.glow;
    G.lift = W.lift;
  }

  // ------------------------------------------------------------- emitters ---

  private emitPhrase(P: PreparedPhrase, b: Beat, t: number, energy: number): void {
    const bgAlpha = 1;
    const heroSize = P.comp.heroSize;

    // ---- glow (additive), under the type ----
    this.open(P.tex, P.glowTex, true);
    let heroFlash = 0;
    let heroLift = 0;
    let heroCx = 0, heroCy = 0, heroW = 0, heroS = 1;
    for (let wi = 0; wi < P.words.length; wi += 1) {
      const w = P.words[wi]!;
      const hero = w.placed.role === 'hero';
      for (let li = 0; li < w.nLetters; li += 1) {
        const l = P.letters[w.firstLetter + li]!;
        this.evalInstance(P, b, w, l, t);
        if (hero && li === 0) {
          heroFlash = W.flash;
          heroLift = W.lift;
          heroCx = C.cx + C.ox + (w.cx + W.dx - C.cx) * C.s;
          heroCy = C.cy + C.oy + (w.cy + W.dy - C.cy) * C.s;
          heroW = (w.placed.ink.r - w.placed.ink.l) * W.s * C.s;
          heroS = W.a;
        }
        if (w.mode === Mode.Color) continue;
        // Halation follows the sung fraction of THIS letter, so unsung type stays crisp.
        const sungFrac = w.start === w.start
          ? clamp01((evalKeys(w.wipeT, w.wipeX, t) - l.wx0) / Math.max(1, l.wx1 - l.wx0))
          : 1;
        const amt = (0.05 + 0.16 * sungFrac + 0.22 * G.lift + 0.9 * W.flash + 0.9 * G.glow) * (hero ? 1 : 0.5) * (0.8 + 0.4 * energy) * this.glowGain;
        this.put(G.x, G.y, l.w, l.h, G.pvx, G.pvy, G.rz, G.rx, l.u0, l.v0, l.u1, l.v1,
          this.glowC, amt * G.a * bgAlpha, this.glowC, 0, 0, 0, 0, 0,
          Mode.Glow, G.s * (1 + 0.04 * W.flash), G.sx, G.sy, G.clip, 1.4, 0);
      }
    }
    this.close();

    // No streak through the hero any more: a thin bright bar across the word
    // being sung read as a rendering fault, not as light.

    // ---- type (over) ----
    this.open(P.tex, P.glowTex, false);
    // Chip boxes first.
    for (let wi = 0; wi < P.words.length; wi += 1) {
      const w = P.words[wi]!;
      const box = w.placed.box;
      if (!box) continue;
      const l = P.letters[w.firstLetter]!;
      this.evalInstance(P, b, w, l, t);
      // Re-target the instance to the box: same word transform, box geometry.
      const bw = box.r - box.l;
      const bh = box.b - box.t;
      const pivX = l.x + l.w / 2;
      const pivY = W.bottom ? w.placed.ink.b : w.cy;
      const wipe = w.start === w.start ? evalKeys(w.wipeT, w.wipeX, t) : 1e6;
      this.put(G.x, G.y, bw, bh, pivX - box.l, pivY - box.t, G.rz, G.rx, 0, 0, 1, 1,
        this.chipBox, G.a * bgAlpha, this.chipBox, 0,
        box.l - w.placed.x, box.r - w.placed.x, wipe, w.feather,
        Mode.Solid, G.s, G.sx, G.sy, G.clip, 1, 0, 0.42);
    }
    // Motion smear: two earlier samples of the same motion, behind the letters.
    // Capped: a trail is at most a fraction of the letter's size behind it and
    // faint, so a fast move reads as motion blur, never as a band of mush.
    const u = (t - b.inStart) / b.speed;
    const smearIn = b.entrance === 'whip' && u >= 0 && u < 300;
    const smearOut = t >= b.exitStart && t < b.exitEnd && (b.exit === 'left' || b.exit === 'right');
    if ((smearIn || smearOut) && this.smearAmt > 0) {
      const amt = Math.min(1.2, this.smearAmt);
      for (let k = 2; k >= 1; k -= 1) {
        const ts = t - k * 14;
        const wk = (k === 1 ? 0.2 : 0.09) * amt;
        for (let wi = 0; wi < P.words.length; wi += 1) {
          const w = P.words[wi]!;
          this.colorsFor(w);
          const sr = this.cSung, sg = this.cUnsung;
          const maxTrail = w.placed.size * 0.35;
          for (let li = 0; li < w.nLetters; li += 1) {
            const l = P.letters[w.firstLetter + li]!;
            this.evalInstance(P, b, w, l, t);
            const x0 = G.x, y0 = G.y, a0 = G.a;
            this.evalInstance(P, b, w, l, ts);
            let dx = G.x - x0, dy = G.y - y0;
            const d = Math.hypot(dx, dy);
            if (d < 0.5) continue;
            if (d > maxTrail) { dx *= maxTrail / d; dy *= maxTrail / d; }
            const m = clamp01(d / Math.max(1, w.placed.size * 0.04));
            this.put(x0 + dx, y0 + dy, l.w, l.h, G.pvx, G.pvy, G.rz, G.rx, l.u0, l.v0, l.u1, l.v1,
              sr, Math.min(a0, G.a) * wk * m, sg, 0.5, 0, 0, -1e6, 1,
              w.mode, G.s, G.sx, G.sy, G.clip, 1, 0);
          }
        }
      }
    }
    for (let wi = 0; wi < P.words.length; wi += 1) {
      const w = P.words[wi]!;
      this.colorsFor(w);
      let sung = this.cSung;
      const unsung = this.cUnsung;
      // "Accent on the sung word": the word being sung takes the accent, and gives it back after.
      if (this.accentSung && w.placed.variant === 'plain' && w.start === w.start) {
        const k = activeEnvelope(t, w.start, w.end);
        const m = this.sungMix;
        m[0] = sung[0] + (this.accent[0] - sung[0]) * k;
        m[1] = sung[1] + (this.accent[1] - sung[1]) * k;
        m[2] = sung[2] + (this.accent[2] - sung[2]) * k;
        sung = m;
      }
      const wipe = w.start === w.start ? evalKeys(w.wipeT, w.wipeX, t) : 1e6;
      const sheen = w.mode === Mode.Mask ? this.sheen : 0;
      for (let li = 0; li < w.nLetters; li += 1) {
        const l = P.letters[w.firstLetter + li]!;
        this.evalInstance(P, b, w, l, t);
        this.put(G.x, G.y, l.w, l.h, G.pvx, G.pvy, G.rz, G.rx, l.u0, l.v0, l.u1, l.v1,
          sung, G.a * bgAlpha, unsung, G.soft, l.wx0, l.wx1, wipe, w.feather,
          w.mode, G.s, G.sx, G.sy, G.clip, 1, sheen, this.cUnsungA);
      }
    }
    this.close();
  }

  private cSung: RGB = this.text;
  private cUnsung: RGB = this.dim;
  private cUnsungA = 1;
  private colorsFor(w: WordRec): void {
    const v = w.placed.variant;
    if (v === 'chip') { this.cSung = this.chipInk; this.cUnsung = this.chipInk; this.cUnsungA = 1; }
    else if (v === 'accent') { this.cSung = this.accent; this.cUnsung = this.accentDim; this.cUnsungA = UNSUNG_ALPHA; }
    else { this.cSung = this.text; this.cUnsung = this.dim; this.cUnsungA = UNSUNG_ALPHA; }
  }

  /** The outgoing phrase leaves a large, dim, soft ghost that fades fully to 0. */
  private emitGhost(P: PreparedPhrase, b: Beat, t: number): void {
    const g = clamp01((t - b.exitStart) / GHOST_MS);
    // A wide phrase grows less, so its ghost never spans the frame.
    const width = Math.max(1, P.comp.bounds.r - P.comp.bounds.l);
    const grow = Math.min(0.18, Math.max(0, (this.vw * 0.86) / width - 1.04));
    const a0 = 0.16 * (1 - g) * (1 - g) * this.glowGain;
    if (a0 <= 0.003) return;
    this.open(P.tex, P.glowTex, true);
    const s = 1.04 + grow * g;
    const dir = b.exit === 'up' ? -1 : b.exit === 'down' ? 1 : 0;
    const dirX = b.exit === 'left' ? -1 : b.exit === 'right' ? 1 : 0;
    const oy = dir * 0.25 * P.comp.heroSize * g;
    const ox = dirX * 0.06 * this.vw * g;
    for (let wi = 0; wi < P.words.length; wi += 1) {
      const w = P.words[wi]!;
      if (w.mode !== Mode.Mask || w.placed.role !== 'hero') continue;
      const a = a0;
      for (let li = 0; li < w.nLetters; li += 1) {
        const l = P.letters[w.firstLetter + li]!;
        const px = l.x + l.w / 2;
        const py = w.cy;
        this.put(P.cx + ox + (px - P.cx) * s, P.cy + oy + (py - P.cy) * s, l.w, l.h, l.w / 2, py - l.y, 0, 0,
          l.u0, l.v0, l.u1, l.v1, this.ghostC, a, this.ghostC, 0, 0, 0, 0, 0,
          Mode.Glow, s, 1, 1, 1e9, 1.8, 0);
      }
    }
    this.close();
  }

  /** Instrumental gap: three dots that fill as the gap elapses, breathing gently. */
  private emitDots(t: number, start: number, end: number): void {
    const fade = Math.min(1, (t - start) / 500, (end - t) / 400);
    if (fade <= 0) return;
    const q = clamp01((t - start) / Math.max(1, end - start));
    this.open(null, null, false);
    const r = this.vh * 0.011;
    const gap = r * 4.2;
    for (let i = 0; i < 3; i += 1) {
      const fill = smooth(q * 3 - i);
      const breathe = 1 + 0.14 * Math.sin((t / 1700) * TAU + i * 0.7);
      const d = r * 2 * breathe * (0.85 + 0.15 * fill);
      this.put(this.vw / 2 + (i - 1) * gap, this.vh * 0.5, d, d, d / 2, d / 2, 0, 0, 0, 0, 1, 1,
        this.text, fade * (0.22 + 0.7 * fill), this.text, 0, 0, 0, 1e6, 1,
        Mode.Disc, 1, 1, 1, 1e9, 1, 0);
    }
    this.close();
  }
}
