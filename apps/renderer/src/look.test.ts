import { describe, expect, it } from 'vitest';
import type { LyricDoc, LyricLine } from '@lyricroom/shared';
import { contrast, extractGrade, gradeFromSeed, trackSeed } from './grade.js';
import { deriveLook, FAMILIES, lookColours, lyricStats, pickFamily, type FamilyId, type LyricStats } from './look.js';
import { buildPhrases } from './layout/phrases.js';
import { buildPlan } from './motion/plan.js';
import { FIXTURE_DOC } from './dev/fixture.js';

/** ~40 real tracks: [title, artist, album]. */
const TRACKS: [string, string, string][] = [
  ['8am in Charlotte', 'Drake', 'For All The Dogs'], ['First Person Shooter', 'Drake', 'For All The Dogs'],
  ['Burning Bridges', 'Drake', 'ICEMAN'], ['Toosie Slide', 'Drake', 'Dark Lane Demo Tapes'],
  ["Marvins Room", 'Drake', 'Take Care'], ['Hotline Bling', 'Drake', 'Views'], ['Rich Flex', 'Drake & 21 Savage', 'Her Loss'],
  ['Way 2 Sexy', 'Drake', 'Certified Lover Boy'], ["God's Plan", 'Drake', 'Scorpion'], ['Hold On, We\'re Going Home', 'Drake', 'Nothing Was the Same'],
  ['Hurricane', 'Kanye West', 'Donda'], ['Runaway', 'Kanye West', 'My Beautiful Dark Twisted Fantasy'], ['Heartless', 'Kanye West', "808s & Heartbreak"],
  ['Black Skinhead', 'Kanye West', 'Yeezus'], ['FE!N', 'Travis Scott', 'UTOPIA'], ['SICKO MODE', 'Travis Scott', 'ASTROWORLD'],
  ['Blinding Lights', 'The Weeknd', 'After Hours'], ['Starboy', 'The Weeknd', 'Starboy'], ['Ivy', 'Frank Ocean', 'Blonde'],
  ['Pink + White', 'Frank Ocean', 'Blonde'], ['Kill Bill', 'SZA', 'SOS'], ['Money Trees', 'Kendrick Lamar', 'good kid, m.A.A.d city'],
  ['HUMBLE.', 'Kendrick Lamar', 'DAMN.'], ['Not Like Us', 'Kendrick Lamar', 'Not Like Us'], ['St. Chroma', 'Tyler, The Creator', 'CHROMAKOPIA'],
  ['EARFQUAKE', 'Tyler, The Creator', 'IGOR'], ['Green Light', 'Lorde', 'Melodrama'], ['The Less I Know the Better', 'Tame Impala', 'Currents'],
  ['Pyramid Song', 'Radiohead', 'Amnesiac'], ['Disorder', 'Joy Division', 'Unknown Pleasures'], ['Kyoto', 'Phoebe Bridgers', 'Punisher'],
  ['Cruel Summer', 'Taylor Swift', 'Lover'], ['Water', 'Tyla', 'TYLA'], ['Titi Me Preguntó', 'Bad Bunny', 'Un Verano Sin Ti'],
  ['Espresso', 'Sabrina Carpenter', "Short n' Sweet"], ['Bad Guy', 'Billie Eilish', 'When We All Fall Asleep, Where Do We Go?'],
  ['Get Lucky', 'Daft Punk', 'Random Access Memories'], ['Redbone', 'Childish Gambino', 'Awaken, My Love!'],
  ['Nights', 'Frank Ocean', 'Blonde'], ['Self Control', 'Frank Ocean', 'Blonde'],
];
const track = ([title, artist, album]: [string, string, string]) => ({ title, artist, album });

const DENSE: LyricStats = { wps: 4.4, held: 0.01, lineLevel: false };
const BALLAD: LyricStats = { wps: 1.2, held: 0.3, lineLevel: false };
const MID: LyricStats = { wps: 2.6, held: 0.07, lineLevel: false };

describe('deriveLook', () => {
  it('is deterministic', () => {
    for (const t of TRACKS.slice(0, 10)) {
      expect(deriveLook(track(t), MID)).toEqual(deriveLook(track(t), MID));
      expect(deriveLook(track(t), null)).toEqual(deriveLook(track(t), null));
    }
  });

  it('spreads real tracks across the families instead of clustering', () => {
    for (const stats of [null, MID]) {
      const count = new Map<FamilyId, number>();
      for (const t of TRACKS) {
        const f = deriveLook(track(t), stats).family;
        count.set(f, (count.get(f) ?? 0) + 1);
      }
      // Every family is used, and none takes more than 40 % of the library.
      expect(count.size).toBe(FAMILIES.length);
      for (const n of count.values()) expect(n / TRACKS.length).toBeLessThanOrEqual(0.4);
    }
  });

  it('a flat-out verse never gets the serifs, a ballad never gets poster caps', () => {
    for (const t of TRACKS) {
      expect(['serif', 'italic']).not.toContain(pickFamily(track(t), DENSE));
      expect(pickFamily(track(t), BALLAD)).not.toBe('poster');
    }
  });

  it('tempo moves the motion: a dense track enters faster and hits harder than a ballad', () => {
    const t = track(TRACKS[0]!);
    const dense = deriveLook(t, DENSE);
    const slow = deriveLook(t, BALLAD);
    expect(dense.motion.speed).toBeLessThan(slow.motion.speed);
    expect(dense.backdrop.flow).toBeGreaterThan(slow.backdrop.flow);
  });

  it('one album: related (shared family pair, composition and light) but not identical', () => {
    const blonde = TRACKS.filter(([, , a]) => a === 'Blonde').map((t) => deriveLook(track(t), MID));
    expect(blonde.length).toBeGreaterThanOrEqual(3);
    const fams = new Set(blonde.map((l) => l.family));
    expect(fams.size).toBeLessThanOrEqual(2);
    // Same album composition (noise region), nudged per title.
    for (const l of blonde) {
      expect(Math.abs(l.backdrop.offsetX - blonde[0]!.backdrop.offsetX)).toBeLessThan(0.5);
      expect(Math.abs(l.backdrop.lightX - blonde[0]!.backdrop.lightX)).toBeLessThan(0.11);
    }
    // ...but no two siblings are the same look.
    const keys = new Set(blonde.map((l) => JSON.stringify([l.type.key, l.colour, l.backdrop.lightX, l.motion.weights])));
    expect(keys.size).toBe(blonde.length);
  });

  it('different albums compose their backdrops differently', () => {
    const offs = new Set(TRACKS.map((t) => Math.round(deriveLook(track(t), MID).backdrop.offsetX)));
    expect(offs.size).toBeGreaterThan(15);
  });

  it('only loads the faces it draws with', () => {
    const l = deriveLook(track(TRACKS[0]!), MID);
    expect(l.type.loads.length).toBeGreaterThan(0);
    expect(l.type.loads.length).toBeLessThanOrEqual(4);
    for (const s of l.type.loads) expect([l.type.hero, l.type.support, l.type.small].some((f) => s.includes(f.family))).toBe(true);
  });

  it('the plan honours the look: never an entrance the look weights to zero, hand-offs still clean', () => {
    const phrases = buildPhrases(FIXTURE_DOC.lines);
    for (const t of TRACKS) {
      const look = deriveLook(track(t), lyricStats(FIXTURE_DOC));
      const plan = buildPlan(phrases, { lineLevel: false, look });
      for (let i = 0; i < plan.beats.length; i += 1) {
        const b = plan.beats[i]!;
        expect(look.motion.weights[b.entrance]).toBeGreaterThan(0);
        if (i > 0) expect(plan.beats[i - 1]!.exitEnd).toBeLessThanOrEqual(b.inStart);
        expect(b.speed).toBe(look.motion.speed);
      }
      if (!look.type.chip) expect(plan.beats.every((b) => b.variants.chip === undefined)).toBe(true);
      if (!look.type.outline) expect(plan.beats.every((b) => b.variants.outline === undefined)).toBe(true);
      if (look.colour.accentUse !== 'hero') expect(plan.beats.every((b) => !b.variants.heroAccent)).toBe(true);
    }
  });
});

describe('lookColours', () => {
  it('type keeps its contrast guarantees for every look on every grade', () => {
    const grades = [
      gradeFromSeed('a'), gradeFromSeed('b'), gradeFromSeed('c'), gradeFromSeed('d'),
      extractGrade({ data: new Uint8ClampedArray(64 * 4).fill(255), width: 8, height: 8 }, trackSeed(null)),
    ];
    for (const t of TRACKS) {
      const look = deriveLook(track(t), MID);
      for (const g of grades) {
        const c = lookColours(look, g);
        expect(contrast(c.text, g.base)).toBeGreaterThanOrEqual(12);
        expect(contrast(c.textDim, g.base)).toBeGreaterThanOrEqual(5.5);
        expect(c.text.some((v) => v < 0.995)).toBe(true); // never pure white
      }
    }
  });
});

describe('lyricStats', () => {
  const line = (n: number, start: number, dur: number): LyricLine => ({
    text: 'x', startMs: start, endMs: start + n * dur,
    words: Array.from({ length: n }, (_, i) => ({ text: `w${i} `, startMs: start + i * dur, endMs: start + (i + 1) * dur })),
  });
  const doc = (lines: LyricLine[], level: LyricDoc['level'] = 'word'): LyricDoc =>
    ({ trackKey: 'k', level, provider: 'p', tier: 0, lines, confidence: 1, fetchedAt: 0 });

  it('reads pace and held notes from the timing', () => {
    const rap = lyricStats(doc([line(10, 0, 200), line(10, 3000, 220)]))!;
    const ballad = lyricStats(doc([line(4, 0, 1100), line(4, 6000, 1300)]))!;
    expect(rap.wps).toBeGreaterThan(4);
    expect(rap.held).toBe(0);
    expect(ballad.wps).toBeLessThan(1.2);
    expect(ballad.held).toBe(1);
  });

  it('has nothing to say without timing', () => {
    expect(lyricStats(null)).toBeNull();
    expect(lyricStats(doc([], 'unsynced'))).toBeNull();
  });
});
