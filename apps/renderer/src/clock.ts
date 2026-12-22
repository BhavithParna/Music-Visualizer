import type { PlaybackAnchor } from '@lyricroom/shared';

/**
 * Estimates the daemon's monotonic clock in terms of our own.
 *
 * Both sides use performance.now(), which share no epoch, so we run a tiny
 * NTP-style exchange: the sample with the smallest round trip is the least
 * distorted by scheduling, so it wins outright rather than being averaged in.
 */
export class ServerClock {
  private offset = 0;
  private bestRtt = Number.POSITIVE_INFINITY;
  private samples = 0;

  /** Feed a pong: the time we sent, and the server clock reading it returned. */
  accept(clientSent: number, serverMs: number, now = performance.now()): void {
    const rtt = now - clientSent;
    if (rtt < 0) return;
    // Assume a symmetric path: the reading was taken rtt/2 ago.
    const offset = serverMs - (clientSent + rtt / 2);
    this.samples += 1;
    if (rtt <= this.bestRtt) {
      this.bestRtt = rtt;
      this.offset = offset;
      return;
    }
    // Let the estimate drift slowly towards later samples so a one-off fast
    // round trip cannot pin us to a stale offset forever.
    this.bestRtt += 6;
    this.offset += (offset - this.offset) * 0.02;
  }

  /** Our best guess at the daemon's clock right now. */
  serverNow(now = performance.now()): number {
    return now + this.offset;
  }

  get ready(): boolean {
    return this.samples > 0;
  }

  get rtt(): number {
    return Number.isFinite(this.bestRtt) ? this.bestRtt : 0;
  }
}

/** Raw dead-reckoned position of one anchor, with no smoothing. */
export function rawPosition(anchor: PlaybackAnchor, serverNow: number): number {
  if (anchor.status !== 'playing') return anchor.positionMs;
  return anchor.positionMs + (serverNow - anchor.atServerMs) * anchor.rate;
}

/** Corrections at or above this are a seek or track change: show them at once. */
export const SNAP_MS = 250;
/** Shortest slew window; longer corrections stretch it to respect MAX_RATE_SKEW. */
export const SLEW_MIN_MS = 400;
/** The playhead may run at most this far from real time while absorbing a correction. */
export const MAX_RATE_SKEW = 0.15;

interface Slew {
  anchor: PlaybackAnchor;
  /** Time the anchor was first observed, which is when the correction begins. */
  from: number;
  /** Position error (new minus old) at `from`; decays linearly to zero. */
  delta: number;
  windowMs: number;
}

/**
 * Applies anchors without visible jumps.
 *
 * A re-anchor corrects drift, and drift is usually tens of ms. Showing that as
 * an instant step replays entry animations (backwards) or skips them (forwards).
 * So a small correction is amortised: the shown position is the new anchor's raw
 * projection minus an error term that shrinks linearly to zero. The window is at
 * least SLEW_MIN_MS and long enough that the playhead's speed stays within
 * 1 +/- MAX_RATE_SKEW, which also guarantees it never runs backwards.
 *
 * The result depends only on (the last two anchors, now): the error term is
 * exactly zero once the window ends, so nothing accumulates, and a new anchor
 * arriving mid-slew starts from what was actually on screen.
 *
 * Seeks, track changes (large deltas), play/pause and rate changes snap.
 */
export class PlayheadSmoother {
  private slew: Slew | null = null;

  position(anchor: PlaybackAnchor, serverNow: number): number {
    if (this.slew?.anchor !== anchor) this.accept(anchor, serverNow);
    const sl = this.slew!;
    if (anchor.status !== 'playing') return anchor.positionMs;
    const remaining = Math.max(0, 1 - (serverNow - sl.from) / sl.windowMs);
    return rawPosition(anchor, serverNow) - sl.delta * remaining;
  }

  reset(): void {
    this.slew = null;
  }

  private accept(anchor: PlaybackAnchor, now: number): void {
    const prev = this.slew;
    let delta = 0;
    if (
      prev &&
      prev.anchor.status === 'playing' &&
      anchor.status === 'playing' &&
      prev.anchor.rate === anchor.rate
    ) {
      const shown = rawPosition(prev.anchor, now) -
        prev.delta * Math.max(0, 1 - (now - prev.from) / prev.windowMs);
      const err = rawPosition(anchor, now) - shown;
      if (Math.abs(err) < SNAP_MS) delta = err;
    }
    const windowMs = Math.max(SLEW_MIN_MS, Math.abs(delta) / MAX_RATE_SKEW);
    this.slew = { anchor, from: now, delta, windowMs };
  }
}

const shared = new PlayheadSmoother();

/**
 * Where the playhead is, given an anchor and the estimated server clock.
 * Smooths small corrections between successive anchors; see PlayheadSmoother.
 */
export function positionFrom(anchor: PlaybackAnchor, serverNow: number): number {
  return shared.position(anchor, serverNow);
}
