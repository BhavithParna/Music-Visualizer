import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import type { NowPlaying, PlaybackStatus, PlayerSource } from '@lyricroom/shared';
import { makeAnchor, monoNow, needsReanchor, projectPosition } from '../clock.js';
import { ART_DIR } from '../config.js';
import { trackKeyFor, type PlayerAdapter, type PlayerState } from './types.js';

const execFileP = promisify(execFile);

/**
 * Wider than the macOS floor: the position is extrapolated from the player's
 * own `LastUpdatedTime` against the wall clock, then stamped on arrival here,
 * so two clocks and a pipe sit between the reading and the anchor.
 */
const DRIFT_FLOOR_MS = 250;

export interface WinRow {
  /** SourceAppUserModelId, e.g. `Spotify.exe` or `SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify`. */
  app: string;
  status: PlaybackStatus;
  positionMs: number;
  durationMs: number;
  /** False when the app publishes no timeline; the position is then meaningless. */
  hasTimeline: boolean;
  artist: string;
  title: string;
  album: string;
  /** File name inside ART_DIR, written by the script from the session thumbnail. */
  art: string;
}

/**
 * Windows now-playing through the System Media Transport Controls -- the same
 * session list the volume flyout shows, so anything that appears there
 * (Spotify, Apple Music, browsers, most players) is picked up.
 *
 * It runs in Windows PowerShell 5.1 (`powershell.exe`, present on every
 * Windows 10/11) because that is the one runtime that can call WinRT with
 * nothing installed. Starting PowerShell costs hundreds of milliseconds, so
 * unlike the osascript poll this is one long-lived process printing a JSON
 * line per second.
 *
 * Output is escaped to pure ASCII: a redirected PowerShell writes in the OEM
 * code page, which would mangle every non-Latin title.
 *
 * With LYRICROOM_SMTC_ACTION set, the same script performs one transport
 * command against LYRICROOM_SMTC_APP and exits.
 */
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]

$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetGenericArguments().Count -eq 1 -and
  $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name.StartsWith('IAsyncOperation')
} | Select-Object -First 1

function Await($op, [Type]$type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $task.Wait(4000)) { throw 'WinRT call timed out' }
  $task.Result
}

$mgrType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]
$propsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]
$mgr = Await ($mgrType::RequestAsync()) $mgrType

if ($env:LYRICROOM_SMTC_ACTION) {
  foreach ($s in $mgr.GetSessions()) {
    if ($s.SourceAppUserModelId -ne $env:LYRICROOM_SMTC_APP) { continue }
    switch ($env:LYRICROOM_SMTC_ACTION) {
      'playpause' { $null = Await ($s.TryTogglePlayPauseAsync()) ([bool]) }
      'next'      { $null = Await ($s.TrySkipNextAsync()) ([bool]) }
      'previous'  { $null = Await ($s.TrySkipPreviousAsync()) ([bool]) }
    }
  }
  exit 0
}

$artDir = $env:LYRICROOM_ART_DIR
$sha = [System.Security.Cryptography.SHA1]::Create()

function Save-Art($thumb, [string]$key) {
  $bytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($key))
  $hex = -join ($bytes | Select-Object -First 8 | ForEach-Object { $_.ToString('x2') })
  $stream = Await ($thumb.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
  try {
    $ext = '.jpg'
    if ($stream.ContentType -like '*png*') { $ext = '.png' }
    $name = 'smtc-' + $hex + $ext
    $path = Join-Path $artDir $name
    if (-not (Test-Path -LiteralPath $path)) {
      $tmp = $path + '.tmp'
      $in = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
      $out = [System.IO.File]::Create($tmp)
      try { $in.CopyTo($out) } finally { $out.Dispose() }
      if ((Get-Item -LiteralPath $tmp).Length -eq 0) {
        Remove-Item -LiteralPath $tmp -Force
        return ''
      }
      Move-Item -LiteralPath $tmp -Destination $path -Force
    }
    return $name
  } finally {
    $stream.Dispose()
  }
}

$seen = @{}
while ($true) {
  $rows = @()
  try {
    foreach ($s in $mgr.GetSessions()) {
      try {
        $id = [string]$s.SourceAppUserModelId
        $info = $s.GetPlaybackInfo()
        $tl = $s.GetTimelineProperties()
        $props = Await ($s.TryGetMediaPropertiesAsync()) $propsType
        $status = [string]$info.PlaybackStatus

        $dur = ($tl.EndTime - $tl.StartTime).TotalMilliseconds
        $pos = ($tl.Position - $tl.StartTime).TotalMilliseconds
        $hasTimeline = $dur -gt 0
        # Position is as of LastUpdatedTime, and players only refresh it on a
        # change or every few seconds, so carry it forward to now.
        $age = ([DateTimeOffset]::UtcNow - $tl.LastUpdatedTime).TotalMilliseconds
        if ($hasTimeline -and $status -eq 'Playing' -and $age -gt 0 -and $age -lt 86400000) {
          $rate = 1.0
          if ($info.PlaybackRate) { $rate = [double]$info.PlaybackRate }
          $pos += $age * $rate
        }
        if ($pos -lt 0) { $pos = 0 }
        if ($hasTimeline -and $pos -gt $dur) { $pos = $dur }

        $key = [string]$props.Artist + '|' + [string]$props.Title + '|' + [string]$props.AlbumTitle
        if ($seen.ContainsKey($id) -and $seen[$id].key -eq $key) {
          $seen[$id].n += 1
        } else {
          $seen[$id] = @{ key = $key; n = 0; art = '' }
        }
        # The thumbnail trails the title by a moment and can still be the
        # previous track's, so it is not read on the first ticks of a track.
        $st = $seen[$id]
        if ($artDir -and -not $st.art -and $st.n -ge 2 -and $st.n -le 8 -and $props.Thumbnail) {
          try { $st.art = [string](Save-Art $props.Thumbnail $key) } catch { }
        }

        $rows += ([pscustomobject]@{
          app = $id
          status = $status
          positionMs = [math]::Round($pos)
          durationMs = [math]::Round($dur)
          timeline = [bool]$hasTimeline
          artist = [string]$props.Artist
          title = [string]$props.Title
          album = [string]$props.AlbumTitle
          art = [string]$st.art
        } | ConvertTo-Json -Compress)
      } catch { }
    }
  } catch { }

  $line = '[' + ($rows -join ',') + ']'
  $line = [regex]::Replace($line, '[^\x00-\x7F]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
  # Deliberately outside the try: once the daemon is gone this write fails and
  # the script ends with it, instead of polling for nobody.
  [Console]::Out.WriteLine($line)
  Start-Sleep -Milliseconds 1000
}
`;

const PS_ARGS = [
  '-NoProfile',
  '-NonInteractive',
  '-ExecutionPolicy',
  'Bypass',
  '-EncodedCommand',
  Buffer.from(SCRIPT, 'utf16le').toString('base64'),
];

function parseStatus(s: unknown): PlaybackStatus {
  const v = String(s ?? '').trim().toLowerCase();
  if (v === 'playing') return 'playing';
  if (v === 'paused') return 'paused';
  // Closed, Opened, Changing and Stopped all mean "nothing to follow right now".
  return 'stopped';
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** One line of script output: a JSON array with a row per media session. */
export function parseLine(line: string): WinRow[] | null {
  const text = line.replace(/^\uFEFF/, '').trim();
  if (!text.startsWith('[')) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(data)) return null;
  const rows: WinRow[] = [];
  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const app = str(o.app);
    if (!app) continue;
    const art = str(o.art);
    rows.push({
      app,
      status: parseStatus(o.status),
      positionMs: num(o.positionMs),
      durationMs: num(o.durationMs),
      hasTimeline: o.timeline === true,
      artist: str(o.artist),
      title: str(o.title),
      album: str(o.album),
      // Becomes a URL path, so nothing but the script's own naming gets through.
      art: /^smtc-[0-9a-f]{16}\.(jpg|png)$/.test(art) ? art : '',
    });
  }
  return rows;
}

export function sourceFor(app: string): PlayerSource {
  const a = app.toLowerCase();
  if (a.includes('spotify')) return 'spotify';
  if (a.includes('applemusic') || a.includes('itunes')) return 'appleMusic';
  if (/chrome|msedge|firefox|brave|opera|vivaldi|arc/.test(a)) return 'browser';
  return 'local';
}

export function rowToTrack(row: WinRow): NowPlaying | null {
  if (!row.title && !row.artist) return null;
  // Windows exposes no Spotify track id, so every key here is metadata-based.
  const track: NowPlaying = {
    trackKey: trackKeyFor(undefined, row.artist, row.title, row.durationMs),
    title: row.title,
    artist: row.artist,
    durationMs: row.durationMs,
    source: sourceFor(row.app),
    playerName: row.app,
  };
  if (row.album) track.album = row.album;
  if (row.art) track.artUrl = `/art/${row.art}`;
  return track;
}

/** Anything actually playing wins; then Spotify, then a dedicated player over a browser tab. */
export function pickActive(rows: WinRow[]): WinRow | null {
  const usable = rows.filter((r) => r.title || r.artist);
  if (!usable.length) return null;
  const rank = (r: WinRow): number => {
    const s = sourceFor(r.app);
    return s === 'spotify' ? 0 : s === 'appleMusic' ? 1 : s === 'local' ? 2 : 3;
  };
  usable.sort((a, b) => {
    const ap = a.status === 'playing' ? 0 : 1;
    const bp = b.status === 'playing' ? 0 : 1;
    if (ap !== bp) return ap - bp;
    return rank(a) - rank(b);
  });
  return usable[0] ?? null;
}

export class WindowsAdapter implements PlayerAdapter {
  readonly name = 'windows';

  private child: ChildProcess | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private restartDelayMs = 2000;
  private stopped = false;
  private listeners: ((s: PlayerState) => void)[] = [];
  private state: PlayerState = { track: null, anchor: makeAnchor(0, 'stopped') };
  private activeApp: string | null = null;
  private reported = new Set<string>();

  onState(listener: (s: PlayerState) => void): void {
    this.listeners.push(listener);
  }

  current(): PlayerState {
    return this.state;
  }

  async start(): Promise<void> {
    this.stopped = false;
    // The script writes thumbnails here before anything else has created it.
    await mkdir(ART_DIR, { recursive: true }).catch(() => undefined);
    this.spawnWatcher();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.child?.kill();
    this.child = null;
  }

  async control(action: 'playpause' | 'next' | 'previous'): Promise<void> {
    const app = this.activeApp;
    if (!app) return;
    try {
      await execFileP('powershell.exe', PS_ARGS, {
        timeout: 10_000,
        windowsHide: true,
        env: { ...process.env, LYRICROOM_SMTC_ACTION: action, LYRICROOM_SMTC_APP: app },
      });
    } catch {
      /* the session went away mid-command; not fatal for a display */
    }
  }

  private reportOnce(msg: string): void {
    if (this.reported.has(msg)) return;
    this.reported.add(msg);
    console.error(`[lyricroom] ${msg}`);
  }

  private spawnWatcher(): void {
    if (this.stopped) return;
    const child = spawn('powershell.exe', PS_ARGS, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, LYRICROOM_ART_DIR: ART_DIR, LYRICROOM_SMTC_ACTION: '' },
    });
    this.child = child;

    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => {
      if (stderr.length < 2000) stderr += d.toString();
    });

    createInterface({ input: child.stdout! }).on('line', (line) => {
      const rows = parseLine(line);
      if (rows === null) {
        if (line.trim()) this.reportOnce(`unreadable media-session output: ${line.slice(0, 120)}`);
        return;
      }
      this.restartDelayMs = 2000;
      this.recompute(rows, monoNow());
    });

    let ended = false;
    const onEnd = (why: string): void => {
      if (ended) return;
      ended = true;
      if (this.child === child) this.child = null;
      if (this.stopped) return;
      this.reportOnce(
        `cannot read Windows media sessions (${why})${stderr.trim() ? `: ${stderr.trim().slice(0, 400)}` : ''}`,
      );
      // Whatever was on screen is no longer being tracked.
      this.recompute([], monoNow());
      this.restartTimer = setTimeout(() => this.spawnWatcher(), this.restartDelayMs);
      this.restartDelayMs = Math.min(60_000, this.restartDelayMs * 2);
    };
    child.on('error', (err) => onEnd(err.message));
    child.on('exit', (code) => onEnd(`powershell exited with ${code ?? 'a signal'}`));
  }

  private recompute(rows: WinRow[], sampledAt: number): void {
    const row = pickActive(rows);
    if (!row) {
      this.activeApp = null;
      if (this.state.track !== null || this.state.anchor.status !== 'stopped') {
        this.state = { track: null, anchor: makeAnchor(0, 'stopped') };
        this.emit();
      }
      return;
    }
    this.activeApp = row.app;
    const track = rowToTrack(row);
    const prev = this.state;
    const trackChanged = prev.track?.trackKey !== track?.trackKey;
    const statusChanged = prev.anchor.status !== row.status;
    // An app with no timeline tells us nothing about where it is. Count from
    // the moment the track appeared and trust our own clock from there on.
    const observedMs = row.hasTimeline
      ? row.positionMs
      : trackChanged
        ? 0
        : projectPosition(prev.anchor, sampledAt);
    const drifted =
      row.hasTimeline && needsReanchor(prev.anchor, observedMs, sampledAt, DRIFT_FLOOR_MS);

    if (trackChanged || statusChanged || drifted) {
      this.state = { track, anchor: makeAnchor(observedMs, row.status, 1, sampledAt) };
      this.emit();
    } else if (track) {
      // The thumbnail is saved a couple of seconds into a track; the daemon
      // only looks at art when it is told about a state, so say so.
      const artArrived = track.artUrl !== prev.track?.artUrl;
      this.state = { track, anchor: prev.anchor };
      if (artArrived) this.emit();
    }
  }

  private emit(): void {
    for (const l of this.listeners) l(this.state);
  }
}
