import { describe, expect, it } from 'vitest';
import { parseLine, pickActive, rowToTrack, sourceFor, type WinRow } from './windows.js';

const session = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  app: 'Spotify.exe',
  status: 'Playing',
  positionMs: 41500,
  durationMs: 192931,
  timeline: true,
  artist: 'Drake',
  title: 'Time Flies',
  album: 'Dark Lane Demo Tapes',
  art: 'smtc-0123456789abcdef.jpg',
  ...over,
});

const line = (...sessions: Record<string, unknown>[]): string => JSON.stringify(sessions);

describe('parseLine', () => {
  it('reads a session row', () => {
    const [r] = parseLine(line(session()))!;
    expect(r).toMatchObject({
      app: 'Spotify.exe',
      status: 'playing',
      positionMs: 41500,
      durationMs: 192931,
      hasTimeline: true,
      title: 'Time Flies',
      art: 'smtc-0123456789abcdef.jpg',
    });
  });

  it('reads an empty session list as no rows, not as garbage', () => {
    expect(parseLine('[]')).toEqual([]);
  });

  it('rejects output that is not a session list', () => {
    expect(parseLine('Add-Type : cannot load')).toBeNull();
    expect(parseLine('[{"app":')).toBeNull();
  });

  it('tolerates a byte-order mark on the first line', () => {
    expect(parseLine(`\uFEFF${line(session())}`)).toHaveLength(1);
  });

  it('decodes the ASCII-escaped titles the script emits', () => {
    const escaped = line(session({ title: 'XX' })).replace('XX', '\\u30ab\\u30d6\\u30c8\\u30e0\\u30b7');
    expect(parseLine(escaped)![0]!.title).toBe('カブトムシ');
  });

  it('treats transient and closed states as stopped', () => {
    for (const status of ['Changing', 'Closed', 'Opened', 'Stopped']) {
      expect(parseLine(line(session({ status })))![0]!.status).toBe('stopped');
    }
  });

  it('drops an art name that is not one the script could have written', () => {
    expect(parseLine(line(session({ art: '../offsets.json' })))![0]!.art).toBe('');
    expect(parseLine(line(session({ art: 'https://example.com/a.jpg' })))![0]!.art).toBe('');
  });
});

describe('sourceFor', () => {
  it('recognises the store and desktop builds of the same player', () => {
    expect(sourceFor('Spotify.exe')).toBe('spotify');
    expect(sourceFor('SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify')).toBe('spotify');
    expect(sourceFor('AppleInc.AppleMusicWin_nzyj5cx40ttqa!App')).toBe('appleMusic');
    expect(sourceFor('MSEdge')).toBe('browser');
    expect(sourceFor('Chrome')).toBe('browser');
    expect(sourceFor('foobar2000.exe')).toBe('local');
  });
});

describe('rowToTrack', () => {
  const row = (over: Record<string, unknown> = {}): WinRow => parseLine(line(session(over)))![0]!;

  it('keys by metadata and points art at the daemon origin', () => {
    const t = rowToTrack(row())!;
    expect(t.trackKey).toBe('meta:drake|time flies|193');
    expect(t.source).toBe('spotify');
    expect(t.artUrl).toBe('/art/smtc-0123456789abcdef.jpg');
    expect(t.spotifyId).toBeUndefined();
  });

  it('leaves art and album off until they exist', () => {
    const t = rowToTrack(row({ art: '', album: '' }))!;
    expect(t.artUrl).toBeUndefined();
    expect(t.album).toBeUndefined();
  });

  it('is null for a session with no metadata', () => {
    expect(rowToTrack(row({ artist: '', title: '' }))).toBeNull();
  });
});

describe('pickActive', () => {
  const rows = (...s: Record<string, unknown>[]): WinRow[] => parseLine(line(...s))!;

  it('prefers whatever is playing over a paused Spotify', () => {
    const picked = pickActive(
      rows(session({ status: 'Paused' }), session({ app: 'Chrome', title: 'A video' })),
    );
    expect(picked!.app).toBe('Chrome');
  });

  it('prefers Spotify over a browser tab when both are playing', () => {
    const picked = pickActive(rows(session({ app: 'Chrome', title: 'A video' }), session()));
    expect(picked!.app).toBe('Spotify.exe');
  });

  it('ignores sessions with no metadata', () => {
    expect(pickActive(rows(session({ artist: '', title: '' })))).toBeNull();
  });
});
