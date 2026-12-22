/**
 * Lightweight frame meter: JS time per frame, rAF interval histogram, dropped
 * frames, and (when the extension exists) GPU time via
 * EXT_disjoint_timer_query_webgl2. Ring buffers are preallocated; recording a
 * frame allocates nothing. Exposed as `window.__lyricroomPerf()` so a CDP script
 * can read real numbers.
 */

const N = 1200;
/** rAF interval histogram bucket edges, ms. */
export const DT_EDGES = [12, 18, 24, 34, 50, Infinity];

interface TimerExt {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

export class PerfMeter {
  private js = new Float32Array(N);
  private dt = new Float32Array(N);
  private n = 0;
  private i = 0;
  private lastStart = 0;
  hist = new Uint32Array(DT_EDGES.length);
  /** Per-section accumulated ms (scene build, backdrop, type draw, finish). */
  static readonly SECTIONS = ['scene', 'backdrop', 'type', 'finish'] as const;
  private sec = new Float64Array(PerfMeter.SECTIONS.length);
  private secMax = new Float64Array(PerfMeter.SECTIONS.length);
  section(i: number, ms: number): void {
    this.sec[i]! += ms;
    if (ms > this.secMax[i]!) this.secMax[i] = ms;
  }
  dropped = 0;
  frames = 0;
  // GPU timing.
  private ext: TimerExt | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private query: WebGLQuery | null = null;
  private queryOpen = false;
  private gpu = new Float32Array(240);
  private gn = 0;
  private gi = 0;
  renderer = '';

  attach(gl: WebGL2RenderingContext): void {
    this.gl = gl;
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
    this.query = null;
    this.queryOpen = false;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    this.renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
  }

  begin(now: number): number {
    if (this.lastStart) {
      const d = now - this.lastStart;
      this.dt[this.i] = d;
      let b = 0;
      while (d > DT_EDGES[b]!) b += 1;
      this.hist[b]! += 1;
      // Frames that should have happened in the gap (60 Hz reference).
      if (d > 25) this.dropped += Math.round(d / 16.67) - 1;
    }
    this.lastStart = now;
    // GPU: time every 8th frame, read results lazily.
    const gl = this.gl;
    if (gl && this.ext && !this.queryOpen && this.frames % 8 === 0) {
      if (this.query) this.poll();
      if (!this.query) {
        this.query = gl.createQuery();
        gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.query!);
        this.queryOpen = true;
      }
    }
    return performance.now();
  }

  end(t0: number): void {
    const gl = this.gl;
    if (gl && this.ext && this.queryOpen) {
      gl.endQuery(this.ext.TIME_ELAPSED_EXT);
      this.queryOpen = false;
    }
    this.js[this.i] = performance.now() - t0;
    this.i = (this.i + 1) % N;
    this.n = Math.min(N, this.n + 1);
    this.frames += 1;
  }

  private poll(): void {
    const gl = this.gl!;
    const q = this.query!;
    if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) return;
    const disjoint = gl.getParameter(this.ext!.GPU_DISJOINT_EXT) as boolean;
    if (!disjoint) {
      this.gpu[this.gi] = (gl.getQueryParameter(q, gl.QUERY_RESULT) as number) / 1e6;
      this.gi = (this.gi + 1) % this.gpu.length;
      this.gn = Math.min(this.gpu.length, this.gn + 1);
    }
    gl.deleteQuery(q);
    this.query = null;
  }

  reset(): void {
    this.n = this.i = 0;
    this.hist.fill(0);
    this.dropped = 0;
    this.frames = 0;
    this.gn = this.gi = 0;
    this.lastStart = 0;
    this.sec.fill(0);
    this.secMax.fill(0);
  }

  private static stats(a: Float32Array, n: number): { mean: number; p50: number; p95: number; p99: number; max: number } {
    if (!n) return { mean: 0, p50: 0, p95: 0, p99: 0, max: 0 };
    const s = Array.from(a.subarray(0, n)).sort((x, y) => x - y);
    const q = (f: number): number => s[Math.min(n - 1, Math.floor(f * n))]!;
    return { mean: s.reduce((x, y) => x + y, 0) / n, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: s[n - 1]! };
  }

  /** Snapshot (allocates; call at a few Hz, not per frame). */
  snapshot(): Record<string, unknown> {
    return {
      frames: this.frames,
      jsMs: PerfMeter.stats(this.js, this.n),
      rafMs: PerfMeter.stats(this.dt, this.n),
      hist: Object.fromEntries(DT_EDGES.map((e, k) => [`<=${e}`, this.hist[k]])),
      dropped: this.dropped,
      gpuMs: this.ext ? PerfMeter.stats(this.gpu, this.gn) : null,
      gpuTimer: Boolean(this.ext),
      sectionsMeanMs: Object.fromEntries(PerfMeter.SECTIONS.map((n, k) => [n, this.frames ? this.sec[k]! / this.frames : 0])),
      sectionsMaxMs: Object.fromEntries(PerfMeter.SECTIONS.map((n, k) => [n, this.secMax[k]])),
      renderer: this.renderer,
    };
  }
}
