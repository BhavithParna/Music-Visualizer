import { describe, expect, it } from 'vitest';
import type { LyricLine } from '@lyricroom/shared';
import { buildPhrases } from '../layout/phrases.js';
import { FIXTURE_DOC, FIXTURE_GLYPHS } from '../dev/fixture.js';
import {
  activeBeat, buildPlan, ENTRANCES, EXIT_TOLERANCE_MS, ghostBeat, INTERLUDE_MS, interludeAt, type Plan,
} from './plan.js';

function line(words: [string, number, number][]): LyricLine {
  return {
    text: words.map(([t]) => t).join(' '),
    startMs: words[0]![1],
    endMs: words[words.length - 1]![2],
    words: words.map(([text, startMs, endMs]) => ({ text, startMs, endMs })),
  };
}

/** A song-like document: dense back-to-back rap, slow lines, a long gap. */
function song(): LyricLine[] {
  const lines: LyricLine[] = [];
  let t = 1000;
  for (let l = 0; l < 6; l += 1) {
    const ws: [string, number, number][] = [];
    for (let i = 0; i < 9; i += 1) {
      ws.push([`w${l}x${i}`, t, t + 160]);
      t += 160; // back to back: the hardest hand-off
    }
    lines.push(line(ws));
  }
  t += 7000; // instrumental
  for (let l = 0; l < 4; l += 1) {
    lines.push(line([['slow', t, t + 700], ['and', t + 700, t + 900], ['steady', t + 900, t + 2400]]));
    t += 2900;
  }
  return lines;
}

const plans: [string, Plan, ReturnType<typeof buildPhrases>][] = [
  ['fixture', buildPlan(buildPhrases(FIXTURE_DOC.lines), { lineLevel: false, glyphs: FIXTURE_GLYPHS }), buildPhrases(FIXTURE_DOC.lines)],
  ['song', buildPlan(buildPhrases(song()), { lineLevel: false }), buildPhrases(song())],
];

describe('buildPlan hand-off', () => {
  for (const [name, plan, phrases] of plans) {
    it(`${name}: the outgoing phrase is gone before the incoming one appears`, () => {
      for (let i = 1; i < plan.beats.length; i += 1) {
        expect(plan.beats[i - 1]!.exitEnd).toBeLessThanOrEqual(plan.beats[i]!.inStart);
      }
    });

    it(`${name}: a phrase never leaves while its last word is being sung`, () => {
      plan.beats.forEach((b, i) => {
        const words = phrases[i]!.words;
        if (!words.length) return;
        const last = words[words.length - 1]!;
        expect(b.exitStart).toBeGreaterThanOrEqual(last.endMs - EXIT_TOLERANCE_MS);
        // ...and the tolerance is never more than a fifth of the word.
        expect(b.exitStart).toBeGreaterThanOrEqual(last.endMs - 0.2 * (last.endMs - last.startMs) - 1e-9);
      });
    });

    it(`${name}: exits are fast (<= 180 ms)`, () => {
      for (const b of plan.beats) expect(b.exitEnd - b.exitStart).toBeLessThanOrEqual(180);
    });

    it(`${name}: short gaps are bridged (no empty frame); long gaps get an interlude`, () => {
      for (let i = 1; i < plan.beats.length; i += 1) {
        const prev = plan.beats[i - 1]!;
        const next = plan.beats[i]!;
        if (next.start - prev.sungEnd <= INTERLUDE_MS) {
          expect(next.inStart - prev.exitEnd).toBe(0);
        } else {
          const mid = (prev.exitEnd + next.inStart) / 2;
          expect(interludeAt(plan, mid)).not.toBeNull();
        }
      }
    });

    it(`${name}: the incoming phrase is readable within ~200 ms of its first word`, () => {
      for (const b of plan.beats) expect(b.legible - b.start).toBeLessThanOrEqual(260);
    });

    it(`${name}: at most one phrase on screen at any time`, () => {
      const end = plan.beats[plan.beats.length - 1]!.exitEnd + 500;
      for (let t = 0; t < end; t += 7) {
        const a = activeBeat(plan, t);
        const on = plan.beats.filter((b) => t >= b.inStart && t < b.exitEnd).length;
        expect(on).toBeLessThanOrEqual(1);
        if (on) expect(t).toBeGreaterThanOrEqual(plan.beats[a]!.inStart);
        const g = ghostBeat(plan, t);
        // A ghost only ever belongs to a phrase that has started leaving.
        if (g >= 0) expect(t).toBeGreaterThanOrEqual(plan.beats[g]!.exitStart);
      }
    });
  }
});

describe('entrance selection', () => {
  it('is deterministic: the same document always gets the same choreography', () => {
    const a = buildPlan(buildPhrases(song()), { lineLevel: false });
    const b = buildPlan(buildPhrases(song()), { lineLevel: false });
    expect(a).toEqual(b);
  });

  it('never repeats an entrance twice in a row', () => {
    for (const [, plan] of plans) {
      for (let i = 1; i < plan.beats.length; i += 1) {
        expect(plan.beats[i]!.entrance).not.toBe(plan.beats[i - 1]!.entrance);
      }
    }
  });

  it('uses quick-reading entrances when the hand-off is tight', () => {
    const [, plan] = plans[1]!;
    for (const b of plan.beats) if (b.tight && !b.lineLevel) expect(ENTRANCES[b.entrance].fast).toBe(true);
  });

  it('keeps line-level timing to the calm set', () => {
    const plan = buildPlan(buildPhrases(song()), { lineLevel: true });
    for (const b of plan.beats) expect(['trackin', 'fade']).toContain(b.entrance);
    const fx = buildPlan(buildPhrases(FIXTURE_DOC.lines), { lineLevel: false });
    const wordless = FIXTURE_DOC.lines.findIndex((l) => l.words.length === 0);
    const beat = fx.beats.find((_, i) => buildPhrases(FIXTURE_DOC.lines)[i]!.lineIndex === wordless)!;
    expect(beat.lineLevel).toBe(true);
    expect(['trackin', 'fade']).toContain(beat.entrance);
  });

  it('uses a variety of entrances over a 30 s passage, slams sparingly', () => {
    const [, plan] = plans[0]!;
    const passage = plan.beats.filter((b) => b.start < 30_000);
    expect(new Set(passage.map((b) => b.entrance)).size).toBeGreaterThanOrEqual(4);
    const slams = passage.filter((b) => b.entrance === 'slam').map((b) => b.start);
    for (let i = 1; i < slams.length; i += 1) expect(slams[i]! - slams[i - 1]!).toBeGreaterThanOrEqual(1600);
  });

  it('is independent of evaluation order (a pure function of position)', () => {
    const [, plan] = plans[0]!;
    const times = Array.from({ length: 400 }, (_, i) => (i * 7919) % 49_000);
    const forward = times.map((t) => activeBeat(plan, t));
    const backward = [...times].reverse().map((t) => activeBeat(plan, t)).reverse();
    expect(forward).toEqual(backward);
  });
});
