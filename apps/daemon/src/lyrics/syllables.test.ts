import { describe, expect, it } from 'vitest';
import { parseTtml } from './parse/ttml.js';
import { finalizeDoc } from './normalize.js';
import { toLines } from './providers/lyricsplus.js';

const meta = { trackKey: 'test', provider: 'test', tier: 1 };
const texts = (words: { text: string }[]): string[] => words.map((w) => w.text);

describe('syllable merging: Apple-style TTML', () => {
  // Spans with no whitespace between them are one word; a text node between
  // spans is the word break. This is how Apple's TTML is laid out.
  const xml = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><body><div>
    <p begin="00:10.000" end="00:14.000" ttm:agent="v1"><span begin="00:10.000" end="00:10.300">Lit</span> <span begin="00:10.300" end="00:10.500">a</span> <span begin="00:10.500" end="00:10.900">Cren</span><span begin="00:10.900" end="00:11.400">shaw</span> <span begin="00:11.400" end="00:11.800">sky</span><span begin="00:11.800" end="00:12.000">,</span></p>
  </div></body></tt>`;
  const doc = parseTtml(xml, meta)!;
  const words = doc.lines[0]!.words;

  it('emits whole words', () => {
    expect(texts(words).map((t) => t.trim())).toEqual(['Lit', 'a', 'Crenshaw', 'sky,']);
  });

  it('spans the first syllable start to the last syllable end', () => {
    const w = words[2]!;
    expect(w.startMs).toBe(10500);
    expect(w.endMs).toBe(11400);
  });

  it('keeps syllable timings for the in-word sweep', () => {
    expect(words[2]!.syllables).toEqual([
      { text: 'Cren', startMs: 10500, endMs: 10900 },
      { text: 'shaw ', startMs: 10900, endMs: 11400 },
    ]);
    expect(words[0]!.syllables).toBeUndefined();
  });

  it('does not change the line text', () => {
    expect(doc.lines[0]!.text).toBe('Lit a Crenshaw sky,');
  });
});

describe('syllable merging: LyricsPlus JSON', () => {
  const lines = (syllabus: { time: number; duration: number; text: string }[], text: string) =>
    toLines({ lyrics: [{ time: syllabus[0]!.time, duration: 2000, text, syllabus }] }, undefined);
  const build = (l: ReturnType<typeof toLines>) =>
    finalizeDoc({ trackKey: 't', provider: 'lyricsplus', tier: 3, level: 'word', lines: l, confidence: 0.9, syllableTimed: true });

  it('joins syllables where the previous one has no trailing space', () => {
    const doc = build(lines([
      { time: 49260, duration: 248, text: "livin' " },
      { time: 49508, duration: 500, text: 'uncon' },
      { time: 50008, duration: 417, text: 'ven' },
      { time: 50425, duration: 300, text: 'tional' },
    ], "livin' unconventional"));
    const w = doc.lines[0]!.words;
    expect(texts(w).map((t) => t.trim())).toEqual(["livin'", 'unconventional']);
    expect(w[1]!.startMs).toBe(49508);
    expect(w[1]!.syllables!.map((s) => s.text)).toEqual(['uncon', 'ven', 'tional']);
  });

  it('treats a standalone space token as a word break and joins trailing punctuation', () => {
    const doc = build(lines([
      { time: 16964, duration: 220, text: 'Too' },
      { time: 17184, duration: 1, text: ' ' },
      { time: 17184, duration: 420, text: 'soon' },
      { time: 17604, duration: 1, text: '?' },
    ], 'Too soon?'));
    expect(texts(doc.lines[0]!.words).map((t) => t.trim())).toEqual(['Too', 'soon?']);
  });

  it('leaves word-per-token data that carries no spaces alone', () => {
    const doc = build(lines([
      { time: 0, duration: 400, text: 'Hello' },
      { time: 400, duration: 400, text: 'there' },
    ], 'Hello there'));
    expect(doc.lines[0]!.words).toHaveLength(2);
  });

  it('does not fuse unspaced scripts such as Japanese into one word', () => {
    const doc = build(lines([
      { time: 0, duration: 300, text: '夜' },
      { time: 300, duration: 300, text: 'に' },
      { time: 600, duration: 300, text: '駆' },
    ], '夜に駆'));
    expect(doc.lines[0]!.words).toHaveLength(3);
  });
});
