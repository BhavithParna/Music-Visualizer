import { describe, expect, it } from 'vitest';
import type { PlaybackAnchor } from '@lyricroom/shared';
import { PlayheadSmoother, positionFrom, rawPosition } from './clock.js';

const playing = (positionMs: number, atServerMs: number, rate = 1): PlaybackAnchor => ({
  positionMs, atServerMs, rate, status: 'playing',
});
const paused = (positionMs: number, atServerMs: number): PlaybackAnchor => ({
  positionMs, atServerMs, rate: 1, status: 'paused',
});

describe('PlayheadSmoother', () => {
  it('passes the first anchor straight through', () => {
    const s = new PlayheadSmoother();
    expect(s.position(playing(5000, 1000), 1500)).toBe(5500);
  });

  it('slews a small correction instead of jumping, then lands exactly', () => {
    const s = new PlayheadSmoother();
    s.position(playing(5000, 1000), 2000); // truth would be 6000 here
    // New anchor says we are 120 ms ahead of where we showed.
    const next = playing(6120, 2000);
    const at0 = s.position(next, 2000);
    expect(at0).toBeCloseTo(6000, 5); // no visible step on the frame it arrives
    expect(s.position(next, 2200)).toBeGreaterThan(6200);
    expect(s.position(next, 2200)).toBeLessThan(6320);
    expect(s.position(next, 4000)).toBeCloseTo(rawPosition(next, 4000), 6); // fully absorbed
  });

  it('keeps playhead speed within 0.85x..1.15x while slewing', () => {
    for (const err of [-240, -120, -20, 20, 120, 240]) {
      const s = new PlayheadSmoother();
      s.position(playing(0, 0), 1000);
      const next = playing(1000 + err, 1000);
      let prev = s.position(next, 1000);
      for (let t = 1010; t <= 4000; t += 10) {
        const p = s.position(next, t);
        const speed = (p - prev) / 10;
        expect(speed).toBeGreaterThanOrEqual(0.85 - 1e-9);
        expect(speed).toBeLessThanOrEqual(1.15 + 1e-9);
        prev = p;
      }
    }
  });

  it('never runs backwards when corrected backwards, even by nearly the threshold', () => {
    const s = new PlayheadSmoother();
    s.position(playing(0, 0), 1000);
    const next = playing(1000 - 249, 1000);
    let prev = s.position(next, 1000);
    for (let t = 1000; t <= 3500; t += 1) {
      const p = s.position(next, t);
      expect(p).toBeGreaterThanOrEqual(prev);
      prev = p;
    }
  });

  it('snaps a large seek immediately', () => {
    const s = new PlayheadSmoother();
    s.position(playing(0, 0), 1000);
    expect(s.position(playing(90_000, 1000), 1000)).toBe(90_000);
    expect(s.position(playing(2_000, 1100), 1100)).toBe(2_000);
  });

  it('snaps on pause and shows the held position exactly', () => {
    const s = new PlayheadSmoother();
    s.position(playing(0, 0), 1000);
    const p = paused(1080, 1000);
    expect(s.position(p, 1000)).toBe(1080);
    expect(s.position(p, 9000)).toBe(1080);
  });

  it('snaps on resume rather than easing from the paused position', () => {
    const s = new PlayheadSmoother();
    s.position(paused(1080, 1000), 1000);
    const r = playing(1100, 5000);
    expect(s.position(r, 5000)).toBe(1100);
    expect(s.position(r, 5300)).toBe(1400);
  });

  it('snaps on a rate change', () => {
    const s = new PlayheadSmoother();
    s.position(playing(0, 0, 1), 1000);
    expect(s.position(playing(1100, 1000, 0.5), 1000)).toBe(1100);
  });

  it('starts a new slew from what was on screen when anchors overlap', () => {
    const s = new PlayheadSmoother();
    s.position(playing(0, 0), 0);
    const a = playing(200, 0); // +200 ahead, slewing
    s.position(a, 0);
    const shownMid = s.position(a, 100);
    const b = playing(shownMid + 100 + 30, 100);
    expect(s.position(b, 100)).toBeCloseTo(shownMid, 6);
  });

  it('is a pure function of the anchor chain: repeat queries agree', () => {
    const s = new PlayheadSmoother();
    s.position(playing(0, 0), 0);
    const a = playing(150, 0);
    const x = s.position(a, 200);
    expect(s.position(a, 200)).toBe(x);
    expect(s.position(a, 100)).toBeLessThan(x);
  });
});

describe('positionFrom', () => {
  it('still dead-reckons a plain anchor', () => {
    expect(positionFrom(playing(1000, 10), 60)).toBe(1050);
    expect(positionFrom(paused(1000, 10), 60)).toBe(1000);
  });
});
