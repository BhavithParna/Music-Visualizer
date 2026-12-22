import './styles.css';
import type { LyricDoc, NowPlaying, PlaybackAnchor, SceneMode } from '@lyricroom/shared';
import { WS_PATH } from '@lyricroom/shared';
import { Connection } from './net.js';
import { positionFrom } from './clock.js';
import { extractGrade, gradeFromSeed, trackSeed, type Grade, type GradeSeed } from './grade.js';
import { createBackdrop, type BackdropWithOptions } from './gl/backdrop.js';
import { TextRenderer } from './gl/text.js';
import { SceneBuilder } from './scene.js';
import { PhraseCache } from './prep.js';
import { buildPhrases, type Phrase } from './layout/phrases.js';
import { buildPlan, type Plan } from './motion/plan.js';
import { blendSpectrum, LyricEnergy } from './motion/energy.js';
import { createMeasure, loadFonts } from './type/fonts.js';
import { deriveLook, lookColours, lyricStats, type Look } from './look.js';
import { Card } from './card.js';
import { Overlay } from './dev/overlay.js';
import { PerfMeter } from './dev/perf.js';
import { drawFixtureCover, FIXTURE_DOC, FIXTURE_GLYPHS, FIXTURE_LOOP_MS, FIXTURE_TRACK } from './dev/fixture.js';

const params = new URLSearchParams(location.search);
const FIXTURE = params.get('fixture') === '1';
/** `?t=6200` pins the fixture playhead, so a composition can be inspected frame-exactly. */
const PINNED_T = params.has('t') ? Number(params.get('t')) : null;
/** `?orient=portrait` composes for a portrait panel even when the window reports landscape. */
const FORCE_PORTRAIT = params.get('orient') === 'portrait';
/**
 * Fixture overrides, so a real cover and track can be judged offline:
 * `&art=<image url>` (needs CORS, e.g. i.scdn.co) and `&seed=<album|artist|title>`.
 */
const FIXTURE_ART = params.get('art');
const FIXTURE_SEED = params.get('seed');
/** `&nolyrics=1`: the fixture track with no lyrics, to see the now-playing card. */
const FIXTURE_NO_LYRICS = params.get('nolyrics') === '1';
/** `&wps=4.2&held=0.02`: what the lyrics say about the song, overridden (to preview a dense or a slow track's look). */
const STATS_OVERRIDE = FIXTURE && params.has('wps')
  ? { wps: Number(params.get('wps')), held: Number(params.get('held') ?? 0.05), lineLevel: false }
  : null;
if (FORCE_PORTRAIT) document.body.dataset['orient'] = 'portrait';

/** How long the stage stays up after playback stops before it becomes idle. */
const IDLE_AFTER_MS = 20_000;
/** Backing store cap: DPR <= 2 and <= ~8.3 MP (4K). */
const MAX_DPR = 2;
const MAX_PIXELS = 8.3e6;
/** Frame interval when nothing is playing (the backdrop still breathes). */
const PAUSED_FRAME_MS = 100;

// ------------------------------------------------------------------ state ---

const perf = new PerfMeter();
const overlay = new Overlay(perf);
const card = new Card();
const measure = createMeasure();
const canvas = document.getElementById('gl') as HTMLCanvasElement;

let gl: WebGL2RenderingContext | null = null;
let backdrop: BackdropWithOptions | null = null;
let text: TextRenderer | null = null;
let scene: SceneBuilder | null = null;
let cache: PhraseCache | null = null;
let lost = false;

let track: NowPlaying | null = null;
let doc: LyricDoc | null = null;
let offsetMs = 0;
let glyphs: Record<number, string> = {};
let phrases: Phrase[] = [];
let plan: Plan | null = null;
let lyricEnergy: LyricEnergy | null = null;
let anchor: PlaybackAnchor = { positionMs: 0, atServerMs: 0, rate: 1, status: 'stopped' };
let spectrum = { bass: 0, bands: null as number[] | null, at: -1e9 };
let mode: SceneMode | 'auto' = 'auto';
let pausedSince: number | null = null;
let art: TexImageSource | null = null;
let grade: Grade = gradeFromSeed('lyricroom');
/** The track's look: type, colour treatment, motion and backdrop character. */
let look: Look = deriveLook(null, null);
let fontsReady = false;
let docEpoch = 0;

let W = 1;
let H = 1;
let needResize = true;

// -------------------------------------------------------------------- GL ---

function initGL(): boolean {
  gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  });
  if (!gl) return false;
  text = new TextRenderer(gl);
  scene = new SceneBuilder(text);
  scene.setLook(look);
  scene.setGrade(grade, lookColours(look, grade));
  backdrop = createBackdrop(gl);
  extentW = extentH = -1; // re-send the focus extent to the new backdrop
  backdrop.setLook(look.backdrop);
  backdrop.setTrack(art, grade);
  if (cache) {
    cache.setRenderer(text);
  } else {
    cache = new PhraseCache(text, measure);
    cache.type = look.type;
  }
  cache.maxTexture = Math.min(8192, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
  cache.ready = fontsReady;
  perf.attach(gl);
  needResize = true;
  return true;
}

canvas.addEventListener('webglcontextlost', (ev) => {
  ev.preventDefault();
  lost = true;
  cache?.dropLost();
});
canvas.addEventListener('webglcontextrestored', () => {
  backdrop?.dispose();
  lost = false;
  initGL();
  cache?.setDoc(phrases, plan);
  schedule();
});

function resize(): void {
  needResize = false;
  const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
  let w = Math.max(1, Math.round(window.innerWidth * dpr));
  let h = Math.max(1, Math.round(window.innerHeight * dpr));
  if (w * h > MAX_PIXELS) {
    const k = Math.sqrt(MAX_PIXELS / (w * h));
    w = Math.round(w * k);
    h = Math.round(h * k);
  }
  W = w;
  H = h;
  canvas.width = w;
  canvas.height = h;
  if (scene) {
    scene.vw = w;
    scene.vh = h;
  }
  if (cache) {
    cache.viewport = { w, h, portrait: FORCE_PORTRAIT || h > w * 1.05 };
    // Layout depends on the viewport: re-prepare.
    cache.clear();
  }
}
window.addEventListener('resize', () => {
  needResize = true;
  schedule();
});

// ------------------------------------------------------------- content ---

function setGrade(g: Grade): void {
  grade = g;
  const colours = lookColours(look, g);
  scene?.setGrade(g, colours);
  backdrop?.setTrack(art, g);
  card.setLook(look, colours, g);
}

/**
 * Adopt a (re)derived look. Colours and motion apply at once; a change of
 * typographic family drops every prepared phrase (they are re-laid out after
 * the new faces load -- see rebuild()).
 */
function applyLook(next: Look): boolean {
  const typeChanged = next.type.key !== look.type.key;
  look = next;
  const colours = lookColours(look, grade);
  scene?.setLook(look);
  scene?.setGrade(grade, colours);
  backdrop?.setLook(look.backdrop);
  card.setLook(look, colours, grade);
  if (cache) {
    cache.type = look.type;
    if (typeChanged) cache.clear();
  }
  return typeChanged;
}

/** Sample the art small and grade it. 64 px keeps a small vivid detail (two eyes) above the noise. */
function gradeFrom(img: CanvasImageSource, seed: GradeSeed): Grade | null {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, 64, 64);
    return extractGrade(ctx.getImageData(0, 0, 64, 64), seed);
  } catch {
    return null; // cross-origin art: show it, cannot read it
  }
}

let artToken = 0;
async function setTrack(next: NowPlaying | null): Promise<void> {
  const changed = next?.trackKey !== track?.trackKey;
  track = next;
  if (!changed) return;
  doc = null;
  glyphs = {};
  rebuild();
  const token = ++artToken;
  const seed = trackSeed(next);
  const seedGrade = gradeFromSeed(seed);
  let cover: string | undefined = next?.artUrl;

  if (FIXTURE && !next?.artUrl) {
    const c = drawFixtureCover();
    art = c;
    cover = c.toDataURL('image/png');
    setGrade(gradeFrom(c, seed) ?? seedGrade);
  } else if (next?.artUrl) {
    const img = new Image();
    // Daemon-proxied art is same-origin, which is what lets us read the pixels.
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.src = next.artUrl;
    try {
      await img.decode();
    } catch {
      if (token === artToken) {
        art = null;
        setGrade(seedGrade);
      }
      card.setTrack(next, undefined);
      return;
    }
    if (token !== artToken) return;
    art = img;
    setGrade(gradeFrom(img, seed) ?? seedGrade);
  } else {
    art = null;
    setGrade(seedGrade);
  }
  card.setTrack(next, cover);
}

function setLyrics(next: LyricDoc | null, offset: number): void {
  doc = next;
  offsetMs = offset;
  rebuild();
}

/** Phrases, plan and energy: once per document (and when glyphs arrive). */
function rebuild(): void {
  docEpoch += 1;
  // The look is a pure function of the track and what its lyrics say about it.
  applyLook(deriveLook(track, doc && STATS_OVERRIDE ? STATS_OVERRIDE : lyricStats(doc)));
  phrases = doc ? buildPhrases(doc.lines) : [];
  plan = phrases.length
    ? buildPlan(phrases, { lineLevel: doc?.level === 'line' || Boolean(doc?.wordsInterpolated), glyphs, look })
    : null;
  lyricEnergy = phrases.length ? new LyricEnergy(phrases.flatMap((p) => p.words)) : null;
  cache?.setDoc(phrases, plan);
  if (!doc) {
    // The card is set in the look's faces too: fetch them (no layout waits on it).
    void loadFonts(`${track?.title ?? ''} ${track?.artist ?? ''} ${track?.album ?? ''}`, look.type.loads);
    return;
  }
  // Wait for this look's faces (with this document's characters) before the
  // first measure: nothing is drawn in a fallback face, and nothing is drawn
  // until the faces are in (cache.ready gates every prepare).
  const epoch = docEpoch;
  fontsReady = false;
  if (cache) cache.ready = false;
  void loadFonts(`${doc.lines.map((l) => l.text).join(' ')} ${track?.title ?? ''}`, look.type.loads).then(() => {
    if (epoch !== docEpoch) return;
    fontsReady = true;
    measure.clear();
    if (cache) cache.ready = true;
    schedule();
  });
}

function resolveMode(playing: boolean, now: number): SceneMode {
  if (mode !== 'auto') return mode;
  if (!playing) {
    pausedSince ??= now;
    if (now - pausedSince > IDLE_AFTER_MS) return 'idle';
  } else {
    pausedSince = null;
  }
  if (!track) return 'idle';
  if (!doc || doc.level === 'unsynced' || doc.level === 'none') return 'art';
  return doc.wordsInterpolated ? 'line' : 'word';
}

// ----------------------------------------------------------------- frame ---

let rafId = 0;
let lastRender = 0;
const fixtureT0 = performance.now();
let lastMode: SceneMode = 'idle';
let lastEnergy = 0;
let focusX = 0.5;
let focusY = 0.5;
let extentW = -1;
let extentH = -1;
const getPrepared = (i: number, sync: boolean) => cache!.get(i, sync);

function schedule(): void {
  if (!rafId && !document.hidden) rafId = requestAnimationFrame(frame);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  } else {
    perf.reset();
    schedule();
  }
});

function frame(now: number): void {
  rafId = 0;
  if (document.hidden) return;
  if (lost || !gl || !scene || !text || !backdrop || !cache) {
    schedule();
    return;
  }

  let posMs: number;
  let playing: boolean;
  if (FIXTURE) {
    posMs = PINNED_T ?? (now - fixtureT0) % FIXTURE_LOOP_MS;
    playing = true;
  } else {
    posMs = positionFrom(anchor, conn.clock.serverNow(now));
    playing = anchor.status === 'playing';
  }

  // Throttle while nothing plays: the backdrop still drifts, slowly.
  if (!playing && now - lastRender < PAUSED_FRAME_MS) {
    schedule();
    return;
  }
  lastRender = now;

  const t0 = perf.begin(now);
  if (needResize) resize();

  const m = resolveMode(playing, now);
  if (m !== lastMode) {
    lastMode = m;
    card.show(m === 'art');
  }

  const t = posMs - offsetMs;
  const lyric = lyricEnergy ? lyricEnergy.at(t) : 0;
  const energy = blendSpectrum(lyric, spectrum.bass, spectrum.bands, now - spectrum.at);
  lastEnergy = energy;
  // Ambient time: wall clock, except pinned frames, which must be exactly repeatable.
  const ambient = PINNED_T !== null ? PINNED_T / 1000 : now / 1000;

  const showType = m === 'word' || m === 'line';
  let s0 = performance.now();
  const info = scene.build(t, showType ? plan : null, getPrepared, energy);
  let s1 = performance.now();
  perf.section(0, s1 - s0);

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, W, H);
  // Hold the last focus between phrases so the backdrop light doesn't jump to centre on each cut.
  if (m === 'art' || m === 'idle') {
    // The card (or nothing): a modest stage at the centre, so the frame around it stays lit.
    focusX = 0.5;
    focusY = 0.5;
    const ew = m === 'art' ? 0.5 : 0.12, eh = m === 'art' ? 0.34 : 0.06;
    if (ew !== extentW || eh !== extentH) {
      extentW = ew;
      extentH = eh;
      backdrop.setFocusExtent(extentW, extentH);
    }
  } else if (info.type || info.interlude) {
    // During an interlude the stage opens up: the backdrop comes forward.
    const ew = info.type ? info.extentW : 0.12;
    const eh = info.type ? info.extentH : 0.06;
    if (info.type) {
      focusX = info.focusX;
      focusY = info.focusY;
    }
    if (ew !== extentW || eh !== extentH) {
      extentW = ew;
      extentH = eh;
      backdrop.setFocusExtent(extentW, extentH);
    }
  }
  backdrop.draw(ambient, m === 'idle' ? energy * 0.3 : energy, focusX, focusY, W, H);
  s0 = performance.now();
  perf.section(1, s0 - s1);
  text.draw(scene.batches, scene.nBatches, scene.used, W, H);
  s1 = performance.now();
  perf.section(2, s1 - s0);
  backdrop.drawFinish(ambient, W, H);
  perf.section(3, performance.now() - s1);

  // Keep the next phrases prepared, in idle slices.
  if (showType && plan) {
    let around = info.beat;
    if (around < 0) {
      // Between phrases: the next one due.
      around = 0;
      const s = plan.starts;
      while (around < s.length && s[around]! < t) around += 1;
      around = Math.min(around, s.length - 1);
    }
    cache.maintain(around);
  }

  perf.end(t0);

  if (overlay.due(now)) {
    const b = info.beat >= 0 && plan ? plan.beats[info.beat] : undefined;
    overlay.render({
      mode: m,
      level: doc?.level ?? 'none',
      provider: doc?.provider ?? '',
      lines: doc?.lines.length ?? 0,
      posMs: t,
      offsetMs,
      rtt: FIXTURE ? 0 : conn.clock.rtt,
      online: FIXTURE ? true : conn.online,
      beat: info.beat,
      entrance: b ? `${b.entrance}/${b.exit}/${b.camera}${b.tight ? ' tight' : ''}` : '',
      instances: info.instances,
      cached: cache.size,
      cacheMB: cache.bytes / 1048576,
      energy: lastEnergy,
      prepMs: cache.lastPrepMs,
      syncPrepares: cache.syncPrepares,
      track: track ? `${track.artist} - ${track.title}  [${look.name} | ${grade.scheme}]` : '',
      backing: `${W}x${H}`,
    });
  }
  schedule();
}

// ------------------------------------------------------------------ boot ---

const conn = new Connection(`${location.protocol === 'https:' ? 'wss://' : 'ws://'}${location.host}${WS_PATH}`);

if (!initGL()) {
  document.body.classList.add('nogl');
  card.show(true);
} else {
  resize();
}
if (params.get('dev') === '1') overlay.toggle();

(window as unknown as { __lyricroomPerf: () => unknown }).__lyricroomPerf = () => ({
  ...perf.snapshot(),
  backing: `${W}x${H}`,
  cache: cache?.size,
  syncPrepares: cache?.syncPrepares,
  idlePrepares: cache?.idlePrepares,
});
(window as unknown as { __lyricroomPerfReset: () => void }).__lyricroomPerfReset = () => perf.reset();

if (FIXTURE) {
  const [album, artist, title] = (FIXTURE_SEED ?? '').split('|');
  void setTrack({
    ...FIXTURE_TRACK,
    ...(FIXTURE_SEED ? { trackKey: `fixture:${FIXTURE_SEED}`, album: album ?? '', artist: artist ?? '', title: title ?? '' } : {}),
    ...(FIXTURE_ART ? { artUrl: FIXTURE_ART } : {}),
  });
  glyphs = FIXTURE_GLYPHS;
  setLyrics(FIXTURE_NO_LYRICS ? null : FIXTURE_DOC, 0);
} else {
  conn.on((msg) => {
    switch (msg.type) {
      case 'nowplaying':
        anchor = msg.anchor;
        void setTrack(msg.track);
        break;
      case 'anchor':
        anchor = msg.anchor;
        break;
      case 'lyrics':
        if (msg.trackKey !== track?.trackKey) break;
        setLyrics(msg.doc, msg.offsetMs);
        break;
      case 'glyphs':
        if (msg.trackKey !== track?.trackKey) break;
        glyphs = msg.glyphs;
        rebuild();
        break;
      case 'mode':
        mode = msg.mode;
        break;
      case 'spectrum':
        spectrum = { bass: msg.bass, bands: msg.bands, at: performance.now() };
        break;
    }
    schedule();
  });
  conn.connect();
}
schedule();

// -------------------------------------------------------------- keyboard ---

const MODES: (SceneMode | 'auto')[] = ['auto', 'word', 'line', 'art', 'idle'];
let modeIdx = 0;

window.addEventListener('keydown', (ev) => {
  const nudge = (ms: number): void => {
    if (!track) return;
    conn.send({ type: 'nudge', trackKey: track.trackKey, deltaMs: ms });
  };
  switch (ev.key) {
    case 'd': overlay.toggle(); break;
    case '[': nudge(-100); break;
    case ']': nudge(100); break;
    case ',': nudge(-1000); break;
    case '.': nudge(1000); break;
    case 'm':
      modeIdx = (modeIdx + 1) % MODES.length;
      mode = MODES[modeIdx]!;
      break;
    case 'r': conn.send({ type: 'control', action: 'reloadLyrics' }); break;
    case 'n': conn.send({ type: 'control', action: 'nextProvider' }); break;
    case ' ':
      ev.preventDefault();
      conn.send({ type: 'control', action: 'playpause' });
      break;
    case 'f':
      toggleFullscreen();
      break;
  }
  schedule();
});

// ------------------------------------------------------------ fullscreen ---

const ENTER_ICON =
  '<path d="M9 4H5a1 1 0 0 0-1 1v4M15 4h4a1 1 0 0 1 1 1v4M9 20H5a1 1 0 0 1-1-1v-4M15 20h4a1 1 0 0 0 1-1v-4" />';
const EXIT_ICON =
  '<path d="M4 9V5a1 1 0 0 1 1-1h4M20 9V5a1 1 0 0 0-1-1h-4M4 15v4a1 1 0 0 0 1 1h4M20 15v4a1 1 0 0 1-1 1h-4" />';

function toggleFullscreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen();
}

const fsToggle = document.getElementById('fsToggle') as HTMLButtonElement;
fsToggle.addEventListener('click', toggleFullscreen);
document.addEventListener('fullscreenchange', () => {
  const on = Boolean(document.fullscreenElement);
  fsToggle.dataset['on'] = on ? '1' : '0';
  fsToggle.setAttribute('aria-label', on ? 'Exit fullscreen' : 'Enter fullscreen');
  fsToggle.title = on ? 'Exit fullscreen (f)' : 'Fullscreen (f)';
  const svg = fsToggle.querySelector('svg');
  if (svg) svg.innerHTML = on ? EXIT_ICON : ENTER_ICON;
});

// Keep the pointer out of the way on a room display, but let it come back
// briefly if someone actually moves the mouse.
let cursorTimer = 0;
window.addEventListener('mousemove', () => {
  document.body.style.cursor = 'default';
  window.clearTimeout(cursorTimer);
  cursorTimer = window.setTimeout(() => {
    document.body.style.cursor = 'none';
  }, 2500);
});
