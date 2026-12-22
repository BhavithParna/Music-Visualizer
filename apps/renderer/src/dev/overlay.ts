import type { PerfMeter } from './perf.js';

export interface OverlayInfo {
  mode: string;
  level: string;
  provider: string;
  lines: number;
  posMs: number;
  offsetMs: number;
  rtt: number;
  online: boolean;
  beat: number;
  entrance: string;
  instances: number;
  cached: number;
  cacheMB: number;
  energy: number;
  prepMs: number;
  syncPrepares: number;
  track: string;
  backing: string;
}

const mmss = (ms: number): string => {
  const neg = ms < 0;
  const v = Math.abs(ms);
  const m = Math.floor(v / 60_000);
  const s = ((v % 60_000) / 1000).toFixed(1);
  return `${neg ? '-' : ''}${m}:${s.padStart(4, '0')}`;
};

/**
 * Diagnostic HUD. Toggled with `d`; hidden by default.
 * Text is rewritten at most 4 times a second, as a single textContent write
 * on a fixed-size, contained box -- never per frame, never innerHTML.
 */
export class Overlay {
  private el = document.getElementById('overlay') as HTMLElement;
  private last = 0;

  constructor(private perf: PerfMeter) {}

  toggle(): void {
    this.el.hidden = !this.el.hidden;
    this.last = 0;
  }

  get visible(): boolean {
    return !this.el.hidden;
  }

  /** Cheap to call every frame: returns immediately unless visible and due. */
  due(now: number): boolean {
    if (this.el.hidden || now - this.last < 250) return false;
    this.last = now;
    return true;
  }

  render(info: OverlayInfo): void {
    const s = this.perf.snapshot() as {
      jsMs: { mean: number; p95: number; max: number };
      rafMs: { p50: number; p95: number; max: number };
      dropped: number;
      gpuMs: { mean: number; p95: number } | null;
      renderer: string;
    };
    const gpu = s.gpuMs ? `${s.gpuMs.mean.toFixed(2)} p95 ${s.gpuMs.p95.toFixed(2)}` : 'n/a';
    this.el.textContent =
      `${info.track || '--'}\n` +
      `mode ${info.mode.padEnd(5)} lyr ${info.level} ${info.lines} lines  src ${info.provider || '--'}\n` +
      `pos ${mmss(info.posMs)}  offset ${info.offsetMs}ms  ws ${info.online ? 'up' : 'DOWN'} rtt ${info.rtt.toFixed(1)}\n` +
      `beat ${info.beat} ${info.entrance}  inst ${info.instances}  energy ${info.energy.toFixed(2)}\n` +
      `cache ${info.cached} (${info.cacheMB.toFixed(1)} MB)  prep ${info.prepMs.toFixed(1)}ms  sync ${info.syncPrepares}\n` +
      `js/frame ${s.jsMs.mean.toFixed(3)} p95 ${s.jsMs.p95.toFixed(3)} max ${s.jsMs.max.toFixed(2)} ms\n` +
      `raf p50 ${s.rafMs.p50.toFixed(1)} p95 ${s.rafMs.p95.toFixed(1)} max ${s.rafMs.max.toFixed(1)}  dropped ${s.dropped}\n` +
      `gpu ${gpu} ms\n` +
      `${info.backing}  ${s.renderer}`;
  }
}
