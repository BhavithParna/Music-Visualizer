import type { LyricDoc, LyricLine, LyricSyllable, LyricWord, NowPlaying } from '@lyricroom/shared';

/**
 * Offline demo content, written for this project, so the whole look can be
 * iterated with no player, no network and no audio. `?fixture=1` runs a virtual
 * playhead over it on a loop; `&t=<ms>` pins it.
 *
 * It deliberately exercises every path: a long held word (held-note
 * emphasis), syllable-timed words (piecewise wipe), emoji glyphs, a fast dense
 * rap bar, a line with only line timing (calm set, no wipe), an instrumental
 * gap (interlude dots), a very long bar (phrase splitting + fit) and a hook
 * heard three times (the inverted chip treatment).
 */

type Syl = [string, number, number];
type Spec = [text: string, stamps: number[], syllables?: Record<number, Syl[]>];

const LINES: (Spec | { lineOnly: string; start: number; end: number })[] = [
  ['Neon on the ceiling', [1200, 1700, 1950, 2200, 3900]],
  ['Counting every hour', [4200, 4800, 5200, 6700], { 0: [['Coun', 4200, 4480], ['ting', 4480, 4800]] }],
  ['Gold inside the tower', [7000, 7500, 8000, 8200, 9600], { 1: [['in', 7500, 7640], ['side', 7640, 8000]] }],
  ['Tell me what you see', [9900, 10250, 10500, 10800, 11050, 12500]],
  ['Paradise on fire', [12800, 13600, 13900, 15300], { 0: [['Pa', 12800, 12980], ['ra', 12980, 13150], ['dise', 13150, 13600]] }],
  // Fast and dense: ~6 words a second.
  ['Run it up run it back never look at the price that we paid', [15600, 15770, 15940, 16110, 16280, 16450, 16620, 16790, 16960, 17130, 17300, 17470, 17640, 17810, 18500]],
  ['Winning in the dark', [18800, 19300, 19500, 19700, 21100]],
  // A long held word (2.4 s): the held-note treatment.
  ['We could be forever', [21400, 21650, 21900, 22150, 24600]],
  // ... then a 6 s instrumental gap.
  { lineOnly: 'Only the city knows', start: 30600, end: 33000 },
  ['They put a lock on the city so nobody ever gets to leave again',
    [33400, 33700, 34000, 34300, 34600, 34900, 35200, 35600, 36000, 36400, 36800, 37200, 37600, 39000]],
  ['Run', [39400, 41600]],
  ['Paradise on fire', [42000, 42700, 42950, 44200]],
  ['Paradise on fire', [44600, 45300, 45550, 47000]],
];

function buildLines(): LyricLine[] {
  return LINES.map((spec) => {
    if (!Array.isArray(spec)) {
      // Line-level only: no per-word timing at all.
      return { text: spec.lineOnly, startMs: spec.start, endMs: spec.end, words: [] };
    }
    const [text, stamps, syl] = spec;
    const tokens = text.split(' ');
    const words: LyricWord[] = tokens.map((t, i) => {
      const w: LyricWord = {
        text: i === tokens.length - 1 ? t : `${t} `,
        startMs: stamps[i]!,
        endMs: stamps[i + 1] ?? stamps[i]! + 400,
      };
      const s = syl?.[i];
      if (s) w.syllables = s.map(([st, a, b]): LyricSyllable => ({ text: st, startMs: a, endMs: b }));
      return w;
    });
    return { text, startMs: stamps[0]!, endMs: stamps[stamps.length - 1]!, words };
  });
}

export const FIXTURE_LOOP_MS = 49_000;

export const FIXTURE_DOC: LyricDoc = {
  trackKey: 'fixture:demo',
  level: 'word',
  provider: 'fixture',
  tier: 0,
  lines: buildLines(),
  confidence: 1,
  fetchedAt: 0,
  wordsInterpolated: false,
};

export const FIXTURE_TRACK: NowPlaying = {
  trackKey: 'fixture:demo',
  title: 'Neon Ceiling',
  artist: 'LyricRoom',
  album: 'Fixture',
  durationMs: FIXTURE_LOOP_MS,
  source: 'local',
  playerName: 'fixture',
};

export const FIXTURE_GLYPHS: Record<number, string> = {
  3: '\u{1F441}\u{FE0F}',
  4: '\u{1F525}',
  6: '\u{1F3C6}',
};

/**
 * A procedurally drawn "album cover" (deterministic: no random numbers), so
 * fixture mode exercises the art texture and the grade without a network.
 * A dusk sky, a striped low sun, a dark skyline -- enough structure and
 * colour for the backdrop's warp to have something to work with.
 */
export function drawFixtureCover(size = 512): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const sky = g.createLinearGradient(0, 0, 0, size);
  sky.addColorStop(0, '#0d1030');
  sky.addColorStop(0.45, '#3a1850');
  sky.addColorStop(0.72, '#b0384a');
  sky.addColorStop(1, '#f08a3c');
  g.fillStyle = sky;
  g.fillRect(0, 0, size, size);

  // Sun with horizontal cut stripes.
  const cx = size * 0.56, cy = size * 0.62, r = size * 0.24;
  const sun = g.createLinearGradient(0, cy - r, 0, cy + r);
  sun.addColorStop(0, '#ffe08a');
  sun.addColorStop(1, '#ff5a3c');
  g.save();
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.clip();
  g.fillStyle = sun;
  g.fillRect(cx - r, cy - r, r * 2, r * 2);
  g.fillStyle = '#3a1850';
  for (let i = 0; i < 6; i += 1) {
    const y = cy + r * (0.1 + i * 0.16);
    g.fillRect(cx - r, y, r * 2, size * (0.006 + i * 0.004));
  }
  g.restore();

  // Skyline.
  g.fillStyle = '#0a0a1c';
  let x = 0;
  let k = 7;
  while (x < size) {
    k = (k * 1103515245 + 12345) & 0x7fffffff;
    const w = size * (0.04 + ((k >>> 8) % 100) / 1400);
    const h = size * (0.08 + ((k >>> 16) % 100) / 380);
    g.fillRect(x, size - h, w + 1, h);
    x += w;
  }
  // A teal haze band for a second hue.
  const haze = g.createRadialGradient(size * 0.2, size * 0.25, 0, size * 0.2, size * 0.25, size * 0.45);
  haze.addColorStop(0, 'rgba(40,170,180,0.55)');
  haze.addColorStop(1, 'rgba(40,170,180,0)');
  g.fillStyle = haze;
  g.fillRect(0, 0, size, size);
  return c;
}
