/**
 * Standalone harness for the backdrop + grade module.
 *
 *   http://localhost:5173/src/gl/backdrop.demo.html
 *   ?case=N        pin a case (0 sunset, 1 neon, 2 greyscale, 3 no art / seed, 4 bright pastel)
 *   &t=<seconds>   pin ambient time (deterministic screenshots)
 *   &energy=0..1   pin energy (default: slow simulated swell; 0.35 when t is pinned)
 *   &focus=x,y     focus uv (default 0.5,0.5)
 *   &letterbox=2.39
 *   &clean=1       hide the HUD
 *   &words=1       hero word only (smaller type block)
 *   &swap=M        switch to case M after 1.5 s (crossfade)
 *   &lose=1        lose + restore the GL context (robustness check)
 *   &bench=1       CPU micro-benchmarks into window.__bench
 *   &stress=K      run the backdrop K times per frame (&stressField=1 forces the field pass)
 * Keys: 0-4 switch case (crossfades), space pause time, c re-run contrast check.
 */
import '@fontsource/archivo-black/400.css';
import '@fontsource-variable/inter/index.css';
import { contrast, extractGrade, gradeFromSeed, type Grade, type RGB } from '../grade.js';
import { createBackdrop } from './backdrop.js';

const q = new URLSearchParams(location.search);
const pinnedT = q.has('t') ? Number(q.get('t')) : null;
const pinnedE = q.has('energy') ? Number(q.get('energy')) : pinnedT !== null ? 0.35 : null;
const [fx, fy] = (q.get('focus') ?? '0.5,0.5').split(',').map(Number) as [number, number];
if (q.get('clean') === '1') document.body.classList.add('clean');
const oneWord = q.get('words') === '1';

// ---------------------------------------------------------------- covers ---

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

function cover(n: number): HTMLCanvasElement | null {
  if (n === 3) return null;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const x = c.getContext('2d')!;
  const r = rng(n * 7919 + 1);
  if (n === 0) {
    // Warm sunset with a dark figure, arms spread.
    const g = x.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, '#ffb347'); g.addColorStop(0.45, '#ff6a4d'); g.addColorStop(0.75, '#a3306b'); g.addColorStop(1, '#2a1033');
    x.fillStyle = g; x.fillRect(0, 0, 256, 256);
    const s = x.createRadialGradient(128, 150, 4, 128, 150, 70);
    s.addColorStop(0, 'rgba(255,240,190,1)'); s.addColorStop(0.5, 'rgba(255,200,120,.6)'); s.addColorStop(1, 'rgba(255,160,90,0)');
    x.fillStyle = s; x.fillRect(0, 0, 256, 256);
    x.fillStyle = '#1a0b14';
    x.fillRect(0, 205, 256, 51);
    x.beginPath(); x.arc(128, 118, 13, 0, Math.PI * 2); x.fill();
    x.beginPath(); x.ellipse(128, 170, 20, 45, 0, 0, Math.PI * 2); x.fill();
    x.lineWidth = 11; x.lineCap = 'round'; x.strokeStyle = '#1a0b14';
    x.beginPath(); x.moveTo(112, 145); x.lineTo(60, 112); x.moveTo(144, 145); x.lineTo(196, 112); x.stroke();
  } else if (n === 1) {
    // Neon magenta / cyan on black.
    x.fillStyle = '#07040c'; x.fillRect(0, 0, 256, 256);
    const m = x.createRadialGradient(80, 90, 5, 80, 90, 110);
    m.addColorStop(0, '#ff2fd6'); m.addColorStop(0.5, 'rgba(220,0,200,.55)'); m.addColorStop(1, 'rgba(120,0,140,0)');
    x.fillStyle = m; x.fillRect(0, 0, 256, 256);
    x.strokeStyle = '#00f0ff'; x.lineWidth = 9;
    for (let i = 0; i < 4; i++) { x.beginPath(); x.moveTo(120 + i * 30, 256); x.lineTo(256, 120 + i * 30); x.stroke(); }
    x.fillStyle = '#ff3be0'; x.fillRect(20, 200, 120, 18);
    x.fillStyle = '#20e8ff'; x.beginPath(); x.arc(200, 60, 26, 0, Math.PI * 2); x.fill();
  } else if (n === 2) {
    // Nearly greyscale photo: soft light from upper left, a dark head shape, grain, faint sepia.
    const g = x.createLinearGradient(0, 0, 256, 256);
    g.addColorStop(0, '#d9d5cf'); g.addColorStop(0.6, '#6f6c69'); g.addColorStop(1, '#1d1c1c');
    x.fillStyle = g; x.fillRect(0, 0, 256, 256);
    x.fillStyle = '#121212';
    x.beginPath(); x.ellipse(150, 140, 55, 70, -0.2, 0, Math.PI * 2); x.fill();
    x.fillRect(80, 200, 160, 56);
    const img = x.getImageData(0, 0, 256, 256);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = (r() - 0.5) * 28;
      img.data[i] = img.data[i]! + v + 3; img.data[i + 1] = img.data[i + 1]! + v; img.data[i + 2] = img.data[i + 2]! + v - 3;
    }
    x.putImageData(img, 0, 0);
  } else {
    // Bright pastel.
    x.fillStyle = '#f7f3ee'; x.fillRect(0, 0, 256, 256);
    const blob = (cx: number, cy: number, rad: number, col: string) => {
      const b = x.createRadialGradient(cx, cy, 0, cx, cy, rad);
      b.addColorStop(0, col); b.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = b; x.fillRect(0, 0, 256, 256);
    };
    blob(70, 80, 120, 'rgba(255,170,200,.9)');
    blob(200, 190, 130, 'rgba(150,200,255,.9)');
    blob(190, 60, 60, 'rgba(255,230,150,.8)');
  }
  return c;
}

const NAMES = ['sunset', 'neon', 'greyscale', 'seed (no art)', 'bright pastel'];
const SEED = 'Toosie Slide — Drake';

function gradeFor(art: HTMLCanvasElement | null): Grade {
  if (!art) return gradeFromSeed(SEED);
  const s = document.createElement('canvas');
  s.width = s.height = 48;
  const x = s.getContext('2d', { willReadFrequently: true })!;
  x.drawImage(art, 0, 0, 48, 48);
  return extractGrade(x.getImageData(0, 0, 48, 48));
}

// ------------------------------------------------------------------- GL ---

const canvas = document.getElementById('gl') as HTMLCanvasElement;
const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, premultipliedAlpha: true })!;
const dbg = gl.getExtension('WEBGL_debug_renderer_info');
const rendererName = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;

let backdrop = createBackdrop(gl, { letterbox: Number(q.get('letterbox') ?? 0) });

// Text overlay (stands in for the other agent's type renderer).
const TVS = `#version 300 es
out vec2 vUv;
void main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); vUv = vec2(p.x, 1.0 - p.y); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
const TFS = `#version 300 es
precision mediump float; in vec2 vUv; out vec4 o; uniform sampler2D uT;
void main() { o = texture(uT, vUv); }`;
function prog(): WebGLProgram {
  const p = gl.createProgram()!;
  for (const [t, s] of [[gl.VERTEX_SHADER, TVS], [gl.FRAGMENT_SHADER, TFS]] as const) {
    const sh = gl.createShader(t)!; gl.shaderSource(sh, s); gl.compileShader(sh); gl.attachShader(p, sh);
  }
  gl.linkProgram(p);
  return p;
}
let textProg = prog();
let textVao = gl.createVertexArray();
let textTex = gl.createTexture();
let textBox = { x: 0, y: 0, w: 1, h: 1 }; // GL pixel coords (bottom-left origin)
let heroBox = { x: 0, y: 0, w: 1, h: 1 };

const css = (c: RGB) => `rgb(${c.map((v) => Math.round(v * 255)).join(',')})`;

function buildText(g: Grade, W: number, H: number): void {
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x = c.getContext('2d')!;
  x.textAlign = 'center';
  x.textBaseline = 'alphabetic';
  const cx = fx * W, cy = (1 - fy) * H;
  const hero = Math.round(H * 0.24), small = Math.round(H * 0.075);
  x.font = `${hero}px "Archivo Black"`;
  (x as unknown as { letterSpacing: string }).letterSpacing = `${-0.03 * hero}px`;
  const hm = x.measureText('SMOKE');
  const heroTop = cy - (hm.actualBoundingBoxAscent + hm.actualBoundingBoxDescent) / 2;
  const heroBase = heroTop + hm.actualBoundingBoxAscent;
  const grad = x.createLinearGradient(0, heroTop, 0, heroBase);
  grad.addColorStop(0, css(g.text));
  grad.addColorStop(1, css(g.text.map((v, i) => v * 0.93 + g.glow[i]! * 0.07) as RGB));
  x.fillStyle = grad;
  x.fillText('SMOKE', cx, heroBase);
  heroBox = { x: Math.round(cx - hm.width / 2), y: Math.round(H - heroBase), w: Math.round(hm.width), h: Math.round(heroBase - heroTop) };
  let w = hm.width, top = heroTop - small * 0.3, bottom = heroBase + small * 0.3;
  if (!oneWord) {
    x.font = `800 ${small}px "Inter Variable"`;
    (x as unknown as { letterSpacing: string }).letterSpacing = `${0.12 * small}px`;
    x.fillStyle = css(g.textDim);
    x.fillText('THE SIGNS WHENEVER THE', cx, heroTop - small * 0.6);
    x.fillStyle = css(g.accent);
    x.fillText('CLEARS OUT', cx, heroBase + small * 1.6);
    w = Math.max(hm.width, x.measureText('THE SIGNS WHENEVER THE').width);
    top = heroTop - small * 1.7; bottom = heroBase + small * 1.8;
  }
  textBox = { x: Math.max(0, Math.round(cx - w / 2)), y: Math.max(0, Math.round(H - bottom)), w: Math.round(w), h: Math.round(bottom - top) };
  backdrop.setFocusExtent(w / W, (bottom - top) / H);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, textTex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, c);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

function drawText(): void {
  gl.useProgram(textProg);
  gl.bindVertexArray(textVao);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, textTex);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.disable(gl.BLEND);
}

// ---------------------------------------------------------------- state ---

let caseN = Math.min(4, Math.max(0, Number(q.get('case') ?? 0)));
let grade: Grade = gradeFromSeed(SEED);
let W = 0, H = 0;
let paused = false, pauseAt = 0;
let checkAt = -1;
let contrastMsg = '';

function setCase(n: number): void {
  caseN = n;
  const art = cover(n);
  grade = gradeFor(art);
  backdrop.setTrack(art, grade);
  const cv = (document.getElementById('cover') as HTMLCanvasElement).getContext('2d')!;
  cv.fillStyle = '#000'; cv.fillRect(0, 0, 56, 56);
  if (art) cv.drawImage(art, 0, 0, 56, 56);
  document.getElementById('sw')!.innerHTML = (['base', 'shadow', 'mid', 'accent', 'text', 'textDim', 'glow'] as const)
    .map((k) => `<div title="${k}" style="background:${css(grade[k])}"></div>`).join('');
  if (W) buildText(grade, W, H);
  checkAt = frame + 80; // after the crossfade has settled
}

function resize(): void {
  const dpr = Math.min(2, devicePixelRatio || 1);
  const w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
  if (w === W && h === H) return;
  W = canvas.width = w; H = canvas.height = h;
  buildText(grade, W, H);
}

/** Worst-case contrast of the type colours against the backdrop under them. */
function contrastCheck(t: number): void {
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, W, H);
  backdrop.draw(t, energyAt(t), fx, fy, W, H);
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const relY = (c: RGB) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const measure = (b: { x: number; y: number; w: number; h: number }) => {
    const px = new Uint8Array(b.w * b.h * 4);
    gl.readPixels(b.x, b.y, b.w, b.h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    let maxY = 0, sumY = 0;
    for (let i = 0; i < px.length; i += 4) {
      const Y = relY([px[i]! / 255, px[i + 1]! / 255, px[i + 2]! / 255]);
      if (Y > maxY) maxY = Y;
      sumY += Y;
    }
    return { maxY, meanY: sumY / (b.w * b.h) };
  };
  const hero = measure(heroBox), block = measure(textBox);
  const cr = (fg: RGB, bgY: number) => ((relY(fg) + 0.05) / (bgY + 0.05)).toFixed(1);
  contrastMsg = `hero text vs bg: worst ${cr(grade.text, hero.maxY)}:1 mean ${cr(grade.text, hero.meanY)}:1 | ` +
    `dim vs block: worst ${cr(grade.textDim, block.maxY)}:1 | accent vs block: worst ${cr(grade.accent, block.maxY)}:1`;
  (window as unknown as { __contrast: string }).__contrast = contrastMsg;
}

function energyAt(t: number): number {
  if (pinnedE !== null) return pinnedE;
  // A slow swell standing in for a smoothed audio envelope.
  return 0.35 + 0.3 * Math.sin(t * 0.35) * Math.sin(t * 0.11 + 1);
}

// ----------------------------------------------------------------- loop ---

let frame = 0;
const stress = Math.max(1, Number(q.get('stress') ?? 1));
const stressField = q.get('stressField') === '1';
const cpuSamples = new Float64Array(120);
const gpuSamples = new Float64Array(120);
let gpuN = 0;
let gpuMax = 0;
const queries: Array<{ q: WebGLQuery; f: number }> = [];
let lastFrameWall = performance.now();
let frameMsEMA = 16.7;
const t0 = performance.now();

function tick(): void {
  resize();
  const nowWall = performance.now();
  frameMsEMA += (nowWall - lastFrameWall - frameMsEMA) * 0.05;
  lastFrameWall = nowWall;
  const live = (paused ? pauseAt : nowWall - t0) / 1000;
  const t = pinnedT ?? live;
  const e = energyAt(t);

  if (frame === checkAt) contrastCheck(t);

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, W, H);

  // GPU time of the backdrop only (draw + drawFinish), text pass excluded.
  const qa = timerExt ? gl.createQuery() : null, qb = timerExt ? gl.createQuery() : null;
  if (timerExt && qa) gl.beginQuery(timerExt.TIME_ELAPSED_EXT, qa);
  const c0 = performance.now();
  backdrop.draw(t, e, fx, fy, W, H);
  const c1 = performance.now();
  if (timerExt && qa) gl.endQuery(timerExt.TIME_ELAPSED_EXT);
  drawText();
  if (timerExt && qb) gl.beginQuery(timerExt.TIME_ELAPSED_EXT, qb);
  const c2 = performance.now();
  backdrop.drawFinish(t, W, H);
  const c3 = performance.now();
  // ?stress=K: repeat the backdrop K-1 more times (field re-render forced when
  // stressField=1) so frame time / K approximates its GPU cost when GPU-bound.
  for (let k = 1; k < stress; k++) {
    if (stressField) backdrop.setFocusExtent(0.5 + (k % 2) * 0.001, 0.4);
    backdrop.draw(t, e, fx, fy, W, H);
    backdrop.drawFinish(t, W, H);
  }
  if (timerExt && qb && qa) { gl.endQuery(timerExt.TIME_ELAPSED_EXT); queries.push({ q: qa, f: frame }, { q: qb, f: frame }); }
  cpuSamples[frame % 120] = c1 - c0 + (c3 - c2);

  // Collect GPU timings (pairs: draw, finish).
  while (timerExt && queries.length >= 2) {
    const a = queries[0]!, b = queries[1]!;
    if (!gl.getQueryParameter(b.q, gl.QUERY_RESULT_AVAILABLE)) break;
    const disjoint = gl.getParameter(timerExt.GPU_DISJOINT_EXT);
    if (!disjoint) {
      const da = gl.getQueryParameter(a.q, gl.QUERY_RESULT) / 1e6, db = gl.getQueryParameter(b.q, gl.QUERY_RESULT) / 1e6;
      gpuSamples[gpuN % 120] = da + db;
      gpuMax = Math.max(gpuMax * 0.999, da + db);
      gpuN++;
    }
    gl.deleteQuery(a.q); gl.deleteQuery(b.q);
    queries.splice(0, 2);
  }

  if (frame % 15 === 0) {
    const n = Math.min(frame + 1, 120);
    let cs = 0, cmax = 0;
    for (let i = 0; i < n; i++) { cs += cpuSamples[i]!; cmax = Math.max(cmax, cpuSamples[i]!); }
    const gn = Math.min(gpuN, 120);
    let gs = 0;
    for (let i = 0; i < gn; i++) gs += gpuSamples[i]!;
    const stats = [
      `${caseN}: ${NAMES[caseN]}  t=${t.toFixed(2)}s e=${e.toFixed(2)}  ${W}x${H}`,
      `frame ${frameMsEMA.toFixed(2)} ms (${(1000 / frameMsEMA).toFixed(0)} fps)`,
      `cpu draw+finish avg ${(cs / n).toFixed(3)} ms max ${cmax.toFixed(3)} ms`,
      `gpu backdrop draw+finish avg ${gn ? (gs / gn).toFixed(3) + ' ms, max ' + gpuMax.toFixed(3) + ' ms' : timerExt ? 'pending' : 'n/a (no timer ext)'}`,
      rendererName + (restored ? ` | context restored x${restored}` : ''),
      contrastMsg,
    ].join('\n');
    document.getElementById('stats')!.textContent = stats;
    (window as unknown as { __stats: string }).__stats = stats;
  }
  frame++;
  requestAnimationFrame(tick);
}

addEventListener('keydown', (ev) => {
  if (ev.key >= '0' && ev.key <= '4') setCase(Number(ev.key));
  else if (ev.key === ' ') { paused = !paused; pauseAt = performance.now() - t0; }
  else if (ev.key === 'c') checkAt = frame + 1;
});

let restored = 0;
canvas.addEventListener('webglcontextlost', (ev) => { ev.preventDefault(); });
canvas.addEventListener('webglcontextrestored', () => {
  backdrop.dispose();
  backdrop = createBackdrop(gl, { letterbox: Number(q.get('letterbox') ?? 0) });
  gl.getExtension('EXT_disjoint_timer_query_webgl2');
  queries.length = 0;
  restored++;
  textProg = prog(); textVao = gl.createVertexArray(); textTex = gl.createTexture();
  W = 0;
  setCase(caseN);
});

/** ?bench=1: tight-loop CPU timings (performance.now is coarse; loops of 300 average it out). */
function bench(): void {
  const N = 300, out: string[] = [];
  const time = (label: string, fn: (i: number) => void) => {
    gl.finish();
    const a = performance.now();
    for (let i = 0; i < N; i++) fn(i);
    const b = performance.now();
    gl.finish();
    const c = performance.now();
    out.push(`${label}: cpu ${((b - a) / N * 1000).toFixed(1)} us/call, incl. finish ${((c - a) / N).toFixed(3)} ms/call`);
  };
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, W, H);
  time('draw (cached field, blit only)', () => backdrop.draw(5, 0.3, fx, fy, W, H));
  time('draw (field re-render forced)', (i) => { backdrop.setFocusExtent(0.5 + (i % 2) * 0.01, 0.4); backdrop.draw(5, 0.3, fx, fy, W, H); });
  time('drawFinish', () => backdrop.drawFinish(5, W, H));
  time('getParameter(BLEND_SRC_RGB)', () => gl.getParameter(gl.BLEND_SRC_RGB));
  time('getParameter(CURRENT_PROGRAM)', () => gl.getParameter(gl.CURRENT_PROGRAM));
  time('isEnabled(BLEND)', () => gl.isEnabled(gl.BLEND));
  time('getParameter(ACTIVE_TEXTURE)', () => gl.getParameter(gl.ACTIVE_TEXTURE));
  time('getParameter(TEXTURE_BINDING_2D)', () => gl.getParameter(gl.TEXTURE_BINDING_2D));
  time('getParameter(DRAW_FRAMEBUFFER_BINDING)', () => gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING));
  (window as unknown as { __bench: string }).__bench = out.join('\n');
  console.log(out.join('\n'));
}

await document.fonts.load(`100px "Archivo Black"`);
await document.fonts.load(`800 40px "Inter Variable"`);
resize();
setCase(caseN);
if (q.get('bench') === '1') setTimeout(bench, 1500);
// ?swap=M: switch to case M after 1.5 s (crossfade check).
if (q.has('swap')) setTimeout(() => setCase(Number(q.get('swap'))), 1500);
// ?lose=1: lose the context after 1 s and restore it 0.5 s later.
if (q.get('lose') === '1') {
  const lc = gl.getExtension('WEBGL_lose_context');
  setTimeout(() => { lc?.loseContext(); setTimeout(() => lc?.restoreContext(), 500); }, 1000);
}
requestAnimationFrame(tick);
