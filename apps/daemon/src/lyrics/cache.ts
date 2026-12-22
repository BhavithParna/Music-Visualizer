import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { LyricDoc } from '@lyricroom/shared';
import { CACHE_DIR, TTL_LINE_MS, TTL_MISS_MS, TTL_WORD_MS } from '../config.js';
import { safeKey } from './providers/sidecar.js';

/**
 * Bump when the shape or normalisation of a stored LyricDoc changes. Word-level
 * entries never expire, so without this a stale document (v1: syllables served
 * as separate words) would be replayed forever. Entries with no `v` are v1.
 */
export const CACHE_VERSION = 2;

interface Entry {
  v?: number;
  doc: LyricDoc | null;
  storedAt: number;
}

const current = (e: Entry): boolean => e.v === CACHE_VERSION;

function ttlFor(doc: LyricDoc | null): number {
  if (!doc) return TTL_MISS_MS;
  if (doc.level === 'word') return TTL_WORD_MS;
  return TTL_LINE_MS;
}

const mem = new Map<string, Entry>();

export async function readCache(trackKey: string): Promise<Entry | null> {
  const hit = mem.get(trackKey);
  if (hit && current(hit) && Date.now() - hit.storedAt < ttlFor(hit.doc)) return hit;

  try {
    const raw = await readFile(join(CACHE_DIR, `${safeKey(trackKey)}.json`), 'utf8');
    const entry = JSON.parse(raw) as Entry;
    if (!current(entry) || Date.now() - entry.storedAt >= ttlFor(entry.doc)) return null;
    mem.set(trackKey, entry);
    return entry;
  } catch {
    return null;
  }
}

export async function writeCache(trackKey: string, doc: LyricDoc | null): Promise<void> {
  const entry: Entry = { v: CACHE_VERSION, doc, storedAt: Date.now() };
  mem.set(trackKey, entry);
  try {
    await mkdir(CACHE_DIR, { recursive: true });
    const target = join(CACHE_DIR, `${safeKey(trackKey)}.json`);
    const tmp = `${target}.tmp`;
    await writeFile(tmp, JSON.stringify(entry), 'utf8');
    await rename(tmp, target);
  } catch {
    /* an unwritable cache must never break playback */
  }
}

export function forget(trackKey: string): void {
  mem.delete(trackKey);
}
