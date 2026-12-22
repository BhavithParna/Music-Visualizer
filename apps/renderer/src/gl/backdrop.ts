/**
 * The backdrop: the track's album cover, blurred, filling the frame and
 * slowly moving, with a film finish on top.
 *
 * Pipeline
 *  - setTrack (once per track): art -> GPU, mip-downscaled to 128x128 (centre
 *    crop), blurred with a separable Gaussian (1 pass, sigma ~3% of the
 *    cover) into one of two "art slot" textures. No art -> a 32x32 bitmap of
 *    soft blobs painted on the CPU from the grade, run through the same blur.
 *    The previous slot stays alive for a 1.2 s wall-clock crossfade.
 *  - draw (per frame): the field shader renders into an internal low-res FBO
 *    (1/6 per axis, <= 320x180 worth of pixels, RGBA16F when renderable), at
 *    most 30 times a second and only when its inputs changed. Every call then
 *    upscales it to the bound framebuffer with a 4-tap B-spline bicubic (no
 *    bilinear diamonds at 6-12x) plus full-res dither.
 *    The field is the cover in its own colours: one copy fills the frame as
 *    the cover is composed and sways (small rotation, drift, a liquid warp),
 *    a larger copy turns slowly beneath it and shows through a drifting mask.
 *    The grade only steps in at the edges of what a cover can do: a
 *    near-monochrome cover takes some colour from its scheme, a dark one is
 *    lifted by its own highlight level, blacks are tinted with the base.
 *    Around the type block (focus + setFocusExtent) bright areas are
 *    soft-capped so text keeps about 6:1; darker covers pass untouched.
 *    Energy breathes the brightness, the warp and the zoom; never strobes. setLook() sets the track's character (flow
 *    speed, mask scale, brightness, grain, where the motion starts): the first
 *    call per track snaps, later ones ease; the flow phase is integrated so a
 *    speed change never jumps. (lightX/Y, streak and bloom are accepted and
 *    unused -- there are no synthetic lights in the frame any more.)
 *  - drawFinish (per frame): ONE full-screen quad, blendFunc(ONE, SRC_ALPHA):
 *    out = src.rgb + dst * src.a. Vignette pulls dst toward the grade's base
 *    tint (never black); grain is triangular hash noise re-seeded 24x/s,
 *    additive on the positive side and multiplicative on the negative side so
 *    it shows in the darks without greying them and doesn't speckle white type
 *    harder than ~5%. Optional letterbox bars (off by default).
 *
 * GL state contract (the context is shared with the type renderer):
 *  Restored exactly on return from draw / drawFinish / setTrack:
 *    CURRENT_PROGRAM, VERTEX_ARRAY_BINDING, FRAMEBUFFER (draw+read binding: the
 *    DRAW_FRAMEBUFFER binding found on entry is rebound to FRAMEBUFFER),
 *    ACTIVE_TEXTURE, TEXTURE_BINDING_2D of units 0 and 1, BLEND enable,
 *    SCISSOR_TEST / DEPTH_TEST / CULL_FACE / STENCIL_TEST enables (disabled
 *    while we draw), and in setTrack UNPACK_FLIP_Y_WEBGL /
 *    UNPACK_PREMULTIPLY_ALPHA_WEBGL / UNPACK_ALIGNMENT.
 *    (All of these are client-side cached queries in Chromium: ~0 us each.)
 *  Left changed (NOT restored, deliberately):
 *    drawFinish sets blendEquation(FUNC_ADD) and
 *    blendFuncSeparate(ONE, SRC_ALPHA, ZERO, ONE). Querying BLEND_SRC_RGB etc.
 *    is a synchronous GPU-process round trip in Chromium (~33 us each, measured;
 *    ~200 us per call for the six), so callers that blend after drawFinish
 *    must set their own blend func. draw / setTrack never touch blend func.
 *  Viewport: draw/drawFinish leave it at (0, 0, viewportW, viewportH) — i.e.
 *    the caller's viewport is assumed to be exactly that (it is: the brief says
 *    "the current viewport" and passes its size). setTrack restores the
 *    viewport it found (it may query it; setTrack is once per track).
 *  Not touched: colorMask, depthMask, clear colour, array/element buffers,
 *    UNIFORM_BUFFER bindings, texture units >= 2.
 *  Assumed: colorMask all true (we never change it).
 *
 * Context loss: on loss, every call is a no-op (isContextLost check). After
 * `webglcontextrestored` the owner should dispose() the old instance (safe on a
 * lost context) and call createBackdrop again, then setTrack again.
 *
 * Allocation: draw / drawFinish allocate nothing (preallocated Float32Arrays,
 * cached uniform locations).
 */
import type { Grade, RGB } from '../grade.js';

export interface Backdrop {
  /** art: any TexImageSource already decoded, or null for no art. */
  setTrack(art: TexImageSource | null, grade: Grade): void; // crossfades from the previous track over ~1.2 s
  /** Draws the backdrop into the currently bound framebuffer at the current viewport.
   *  timeSec: ambient time. energy: 0..1 smoothed. focus: where the type block sits (0..1 uv) for the light. */
  draw(timeSec: number, energy: number, focusX: number, focusY: number, viewportW: number, viewportH: number): void;
  /** Grain + vignette (+ optional letterbox), drawn last over everything with blending. */
  drawFinish(timeSec: number, viewportW: number, viewportH: number): void;
  dispose(): void;
}

export interface BackdropOptions {
  /** Letterbox target aspect (e.g. 2.39). 0 / undefined = off (default). */
  letterbox?: number;
}

/** createBackdrop's return value: the brief's Backdrop plus a letterbox toggle. */
export interface BackdropWithOptions extends Backdrop {
  /** Aspect ratio for letterbox bars (e.g. 2.39), or 0 to turn them off. */
  setLetterbox(aspect: number): void;
  /** Size of the type block (uv, full width/height; default 0.7 x 0.5). The
   *  backdrop keeps a darker, warm-lit stage of this size around the focus so
   *  type stays legible: text >= 12:1 and textDim ~4.5:1 against it. Cheap to
   *  call every frame; only a change re-renders. */
  setFocusExtent(w: number, h: number): void;
  /** Per-track character (flow, shape scale, key-light placement, streak, grain,
   *  bloom). Eases toward the new values over ~1.2 s; the first call snaps. */
  setLook(look: BackdropLook): void;
}

/** The backdrop's share of a track's look. All values are multipliers around 1 unless noted. */
export interface BackdropLook {
  /** Speed of the flow (0.6 slow .. 1.4 fast). */
  flow: number;
  /** Shape scale: > 1 = smaller, busier bodies of light. */
  scale: number;
  /** Key light position, uv (0..1, y down). */
  lightX: number;
  lightY: number;
  /** Anamorphic streak strength. */
  streak: number;
  /** Grain strength (absolute, ~0.03..0.07). */
  grain: number;
  /** Warm stage light behind the type. */
  bloom: number;
  /** Overall brightness of the luminous bodies. */
  bodies: number;
  /** Where in the noise this track's composition comes from (any value; seeded per track). */
  offsetX: number;
  offsetY: number;
}

export const DEFAULT_BACKDROP_LOOK: BackdropLook = { flow: 1, scale: 1, lightX: 0.22, lightY: 0.3, streak: 1, grain: 0.05, bloom: 1, bodies: 1, offsetX: 0, offsetY: 0 };

const FADE_MS = 1200;
/** The field is tiny (<= 320x180), so it can afford every frame; at 30 the
 *  moving cover visibly stepped under 60 fps type. */
const MAX_FIELD_FPS = 60;
/** Energy reaches the picture through this time constant. Raw energy kicks on
 *  every word onset, and a frame-sized image that zooms on each kick jitters. */
const ENERGY_TAU_MS = 900;
/** The type-safe zone glides to each new phrase instead of jumping at the cut. */
const FOCUS_TAU_MS = 320;
const FIELD_DIV = 6;
const FIELD_MAX_PX = 320 * 180;
const ART_SIZE = 128;
/** Gaussian passes over the art: one gives a sigma of about 3% of the cover --
 *  soft, but the cover's own shapes survive. More turns it into a colour wash. */
const BLUR_PASSES = 1;
const SEED_ART = 32;
const GRAIN_FPS = 24;
/** Look parameters ease toward a new track's values with this time constant. */
const LOOK_TAU_MS = 450;

// ---------------------------------------------------------------------------
// Shaders
// ---------------------------------------------------------------------------

const VS = `#version 300 es
out vec2 vUv;
void main() {
  // One oversized triangle; no attributes.
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const COMMON = `
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
`;

/** Downscale (centre-crop, mip-filtered) from the uploaded art to ART_SIZE. */
const FS_DOWN = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uSrc;
uniform vec4 uCrop; // xy offset, zw scale (uv space of the source)
uniform float uLod;
void main() {
  vec2 uv = uCrop.xy + vUv * uCrop.zw;
  o = vec4(textureLod(uSrc, uv, uLod).rgb, 1.0);
}`;

/** Separable Gaussian (sigma ~ 3.5 texels), 9 bilinear taps. */
const FS_BLUR = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uSrc;
uniform vec2 uDir; // one texel along the blur axis
void main() {
  // weights/offsets: linear-sampling trick over a 13-tap Gaussian
  vec3 c = texture(uSrc, vUv).rgb * 0.1585;
  c += (texture(uSrc, vUv + uDir * 1.4594).rgb + texture(uSrc, vUv - uDir * 1.4594).rgb) * 0.2618;
  c += (texture(uSrc, vUv + uDir * 3.4078).rgb + texture(uSrc, vUv - uDir * 3.4078).rgb) * 0.1343;
  c += (texture(uSrc, vUv + uDir * 5.3601).rgb + texture(uSrc, vUv - uDir * 5.3601).rgb) * 0.0424;
  c += (texture(uSrc, vUv + uDir * 7.3).rgb + texture(uSrc, vUv - uDir * 7.3).rgb) * 0.0085;
  o = vec4(c / (0.1585 + 2.0 * (0.2618 + 0.1343 + 0.0424 + 0.0085)), 1.0);
}`;

/**
 * The field pass, low resolution: the blurred cover itself, filling the frame
 * and slowly moving. Colour is the cover's own; all maths in linear light.
 */
const FS_FIELD = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uArtA;
uniform sampler2D uArtB;
uniform vec3 uGA[7];   // linear: base, shadow, mid, accent, glow, light; [6] = (mono, lum gain, lit floor) (outgoing / only track)
uniform vec3 uGB[7];   // incoming track
uniform vec4 uP;       // flow phase, energy, aspect, mix (0 = A only, 1 = B only)
uniform vec4 uLk;      // look: shape scale, (key light x, y, streak: unused)
uniform vec4 uLk2;     // look: brightness, (bloom: unused), composition offset (x, y)
uniform vec2 uFocus;
uniform vec2 uExt;     // type block size, uv (full width/height)
${COMMON}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash12(i), b = hash12(i + vec2(1, 0)), c = hash12(i + vec2(0, 1)), d = hash12(i + vec2(1, 1));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s / 0.875;
}
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
vec3 artAt(sampler2D art, vec2 uv) { return pow(texture(art, uv).rgb, vec3(2.2)); }

// One track's cover. Two copies of the blurred art: the first fills the frame
// the way the cover is composed (the square spans the frame's longer side) and
// only sways, so the picture stays recognisable; the second is a much larger
// copy turning slowly underneath, let through by a drifting mask, so colour
// keeps travelling across the frame. The art texture mirrors at its edges, so
// neither copy ever shows a seam.
vec3 cover(sampler2D art, vec3 prm, vec3 mid, vec2 pw, float t, float e, float span, float m, vec2 off) {
  // A slow push in and out, plus a kick with the music.
  float zoom = 1.0 - 0.06 * e - 0.05 * sin(t * 0.11 + off.y);
  vec2 u1 = rot(0.16 * sin(t * 0.19 + off.x)) * pw * (zoom / (span * 1.24)) + 0.5
          + 0.07 * vec2(sin(t * 0.17 + off.y), cos(t * 0.13 + off.x));
  vec2 u2 = rot(t * 0.05 + off.x) * pw * (zoom / (span * 2.1)) + 0.5
          + 0.14 * vec2(cos(t * 0.09), sin(t * 0.075 + off.y));
  vec3 c = mix(artAt(art, u1), artAt(art, u2), 0.34 * m);
  float Y = max(dot(c, LUMA), 1e-5);
  // A cover with no colour of its own (prm.x) borrows some from its scheme,
  // carried on the cover's own light and dark.
  c = mix(c, mid * (Y / max(dot(mid, LUMA), 1e-4)), prm.x * 0.12);
  // Blurring averages chroma away; put a little back.
  c = max(mix(vec3(Y), c, 1.25), 0.0);
  // A dark cover is lifted so there is still a picture to see.
  return c * min(prm.y * prm.y, 3.5);
}

void main() {
  float t = uP.x, e = uP.y, aspect = uP.z, mixB = uP.w;
  vec2 p = (vUv - 0.5) * vec2(aspect, 1.0);
  vec2 off = uLk2.zw;

  // A slow liquid warp, shared by both tracks so a crossfade does not double
  // the motion.
  vec2 q = p * 1.1 + off;
  vec2 w = vec2(fbm(q + vec2(0.0, t * 0.11)), fbm(q + vec2(5.2, 1.3) - vec2(t * 0.09, 0.0)));
  vec2 pw = p + (0.11 + 0.06 * e) * (w - 0.5);
  float m = smoothstep(0.30, 0.70, fbm(pw * 0.8 * uLk.x + off + vec2(t * 0.07, 11.0)));
  float span = max(aspect, 1.0);

  vec3 col, base;
  if (mixB >= 1.0) {
    col = cover(uArtB, uGB[6], uGB[2], pw, t, e, span, m, off);
    base = uGB[0];
  } else {
    vec3 ca = cover(uArtA, uGA[6], uGA[2], pw, t, e, span, m, off);
    vec3 cb = cover(uArtB, uGB[6], uGB[2], pw, t, e, span, m, off);
    col = mix(ca, cb, mixB);
    base = mix(uGA[0], uGB[0], mixB);
  }

  // Exposure: held down so type reads over it, breathing a little with energy.
  col *= 0.6 * uLk2.x * (0.94 + 0.16 * e * (0.6 + 0.4 * sin(t * 1.1)));

  // Slightly darker edges (the finish pass adds the real vignette), and
  // lifted, tinted blacks.
  float r = length((vUv - vec2(0.5, 0.47)) * vec2(1.0, 1.15));
  col *= 0.72 + 0.28 * smoothstep(0.95, 0.30, r);
  col += base * 0.3;

  // Type-safe zone. Signed distance to the type block (rounded box), in
  // screen-height units: < 0 inside. Luminance is soft-compressed toward the
  // block, and only where the picture is actually bright: a mid or dark
  // cover passes through untouched, so the picture carries on behind the
  // type, while a white one is held to about 6:1 under warm off-white type.
  vec2 d = p - (uFocus - 0.5) * vec2(aspect, 1.0);
  vec2 he = vec2(0.5 * uExt.x * aspect, 0.5 * uExt.y);
  vec2 qd = abs(d) - he + 0.10;
  float sd = length(max(qd, 0.0)) + min(max(qd.x, qd.y), 0.0) - 0.10;
  float zone = 1.0 - smoothstep(-0.05, 0.28, sd);
  float cap = 0.10 * pow(0.32 / 0.10, 1.0 - zone);   // geometric: perceptually even ramp
  float Y = max(dot(col, LUMA), 1e-6);
  col *= cap * tanh(Y / cap) / Y;

  vec3 s = pow(max(col, 0.0), vec3(1.0 / 2.2));
  s += (hash12(gl_FragCoord.xy + fract(t) * 91.0) - 0.5) / 255.0;
  o = vec4(s, 1.0);
}`;

/** Upscale with a 4-tap B-spline bicubic, plus full-resolution dither. */
const FS_BLIT = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uSrc;
uniform vec2 uSrcSize;
uniform float uSeed;
${COMMON}
vec4 cubicW(float v) {
  vec4 n = vec4(1.0, 2.0, 3.0, 4.0) - v;
  vec4 s = n * n * n;
  float x = s.x, y = s.y - 4.0 * s.x, z = s.z - 4.0 * s.y + 6.0 * s.x;
  return vec4(x, y, z, 6.0 - x - y - z) * (1.0 / 6.0);
}
vec4 bicubic(vec2 uv) {
  vec2 inv = 1.0 / uSrcSize;
  uv = uv * uSrcSize - 0.5;
  vec2 f = fract(uv);
  uv -= f;
  vec4 xc = cubicW(f.x), yc = cubicW(f.y);
  vec4 c = uv.xxyy + vec2(-0.5, 1.5).xyxy;
  vec4 s = vec4(xc.xz + xc.yw, yc.xz + yc.yw);
  vec4 off = (c + vec4(xc.yw, yc.yw) / s) * inv.xxyy;
  vec4 s0 = texture(uSrc, off.xz), s1 = texture(uSrc, off.yz);
  vec4 s2 = texture(uSrc, off.xw), s3 = texture(uSrc, off.yw);
  float sx = s.x / (s.x + s.y), sy = s.z / (s.z + s.w);
  return mix(mix(s3, s2, sx), mix(s1, s0, sx), sy);
}
void main() {
  vec3 c = bicubic(vUv).rgb;
  // Triangular dither, +-1 LSB: kills 8-bit banding in the dark gradients.
  vec2 fc = gl_FragCoord.xy + uSeed;
  c += (hash12(fc) + hash12(fc + 47.3) - 1.0) / 255.0;
  o = vec4(c, 1.0);
}`;

/** Grain + tinted vignette + optional letterbox. Blend: ONE, SRC_ALPHA. */
const FS_FINISH = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform vec3 uBase;     // sRGB tint the vignette darkens toward
uniform vec4 uF;        // seed, grain strength, grain cell px, letterbox half-height in uv (0 = off)
uniform vec2 uRes;
${COMMON}
void main() {
  // Letterbox: opaque base-tinted bars.
  if (uF.w > 0.0 && abs(vUv.y - 0.5) > uF.w) { o = vec4(uBase * 0.55, 0.0); return; }
  vec2 cell = floor(gl_FragCoord.xy / uF.z);
  float g = hash12(cell + uF.x * 1.731) + hash12(cell * 1.37 + uF.x * 0.917 + 19.1) - 1.0; // triangular -1..1
  // Vignette, slightly above centre (optical centre), toward the tint.
  float aspect = uRes.x / uRes.y;
  vec2 c = (vUv - vec2(0.5, 0.48)) * vec2(1.0, 1.0 / max(aspect / 1.78, 0.6));
  float vig = 1.0 - 0.42 * smoothstep(0.30, 0.80, length(c));
  float gp = max(g, 0.0), gn = max(-g, 0.0);
  // out = rgb + dst * a
  vec3 rgb = uBase * (1.0 - vig) + vec3(gp * uF.y * 0.55);
  float a = vig * (1.0 - gn * uF.y);
  o = vec4(rgb, a);
}`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function compile(gl: WebGL2RenderingContext, fs: string, name: string): WebGLProgram {
  const mk = (type: number, src: string): WebGLShader => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      throw new Error(`backdrop ${name} shader: ${gl.getShaderInfoLog(s) ?? ''}`);
    }
    return s;
  };
  const v = mk(gl.VERTEX_SHADER, VS), f = mk(gl.FRAGMENT_SHADER, fs);
  const p = gl.createProgram()!;
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  gl.linkProgram(p);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`backdrop ${name} link: ${gl.getProgramInfoLog(p) ?? ''}`);
  }
  return p;
}

function makeTex(gl: WebGL2RenderingContext, w: number, h: number, internal: number, format: number, type: number, wrap: number): WebGLTexture {
  const t = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  return t;
}

function sourceSize(art: TexImageSource): [number, number] {
  const a = art as unknown as Record<string, number | undefined>;
  const w = a.naturalWidth || a.videoWidth || a.displayWidth || a.codedWidth || a.width || 0;
  const h = a.naturalHeight || a.videoHeight || a.displayHeight || a.codedHeight || a.height || 0;
  return [w, h];
}

const lin = (c: number): number => Math.pow(c, 2.2);

const GRADE_FLOATS = 21;

function writeLinear(dst: Float32Array, g: Grade): void {
  const cols: RGB[] = [g.base, g.shadow, g.mid, g.accent, g.glow, g.light ?? g.accent];
  for (let i = 0; i < 6; i++) {
    const c = cols[i]!;
    dst[i * 3] = lin(c[0]);
    dst[i * 3 + 1] = lin(c[1]);
    dst[i * 3 + 2] = lin(c[2]);
  }
  // Field parameters: how far to tint the art's luminance with the scheme, how
  // much to lift a dark cover (its bright end reads as ~L 0.8), and a floor so
  // even a black cover shows its bodies of light.
  const mono = g.mono ?? 0;
  dst[18] = mono;
  dst[19] = Math.min(2.4, Math.max(1, 0.8 / Math.max(g.lumHi ?? 0.8, 0.3)));
  dst[20] = 0.16 + 0.26 * mono;
}

/** Deterministic stand-in "art" for tracks without a cover: soft blobs of the grade. */
function seedArt(g: Grade): Uint8Array {
  const out = new Uint8Array(SEED_ART * SEED_ART * 4);
  let h = 2166136261;
  for (const c of [g.mid, g.accent, g.shadow]) for (const v of c) { h ^= Math.round(v * 255); h = Math.imul(h, 16777619); }
  const rnd = (): number => { h = Math.imul(h ^ (h >>> 15), 2246822519); h ^= h >>> 13; return (h >>> 0) / 4294967296; };
  const blobs: Array<{ x: number; y: number; r: number; c: RGB; a: number }> = [
    { x: rnd(), y: rnd(), r: 0.55, c: g.mid, a: 1 },
    { x: rnd(), y: rnd(), r: 0.45, c: g.mid, a: 0.8 },
    { x: rnd(), y: rnd(), r: 0.22, c: g.accent, a: 0.65 },
    { x: rnd(), y: rnd(), r: 0.35, c: g.glow, a: 0.35 },
  ];
  for (let y = 0; y < SEED_ART; y++) {
    for (let x = 0; x < SEED_ART; x++) {
      let r = g.shadow[0], gg = g.shadow[1], b = g.shadow[2];
      for (const bl of blobs) {
        // toroidal distance so the mirrored-repeat texture has no seams
        let dx = Math.abs(x / SEED_ART - bl.x); dx = Math.min(dx, 1 - dx);
        let dy = Math.abs(y / SEED_ART - bl.y); dy = Math.min(dy, 1 - dy);
        const k = bl.a * Math.exp(-(dx * dx + dy * dy) / (bl.r * bl.r * 0.5));
        r += (bl.c[0] - r) * k; gg += (bl.c[1] - gg) * k; b += (bl.c[2] - b) * k;
      }
      const o = (y * SEED_ART + x) * 4;
      out[o] = Math.round(r * 255); out[o + 1] = Math.round(gg * 255); out[o + 2] = Math.round(b * 255); out[o + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Backdrop
// ---------------------------------------------------------------------------

const LOOK_KEYS = Object.keys(DEFAULT_BACKDROP_LOOK) as (keyof BackdropLook)[];

const NOOP: BackdropWithOptions = {
  setTrack() {}, draw() {}, drawFinish() {}, dispose() {}, setLetterbox() {}, setFocusExtent() {}, setLook() {},
};

export function createBackdrop(gl: WebGL2RenderingContext, options: BackdropOptions = {}): BackdropWithOptions {
  if (gl.isContextLost()) return NOOP;

  const progDown = compile(gl, FS_DOWN, 'down');
  const progBlur = compile(gl, FS_BLUR, 'blur');
  const progField = compile(gl, FS_FIELD, 'field');
  const progBlit = compile(gl, FS_BLIT, 'blit');
  const progFinish = compile(gl, FS_FINISH, 'finish');
  const vao = gl.createVertexArray()!;

  const U = (p: WebGLProgram, n: string) => gl.getUniformLocation(p, n);
  const uDown = { src: U(progDown, 'uSrc'), crop: U(progDown, 'uCrop'), lod: U(progDown, 'uLod') };
  const uBlur = { src: U(progBlur, 'uSrc'), dir: U(progBlur, 'uDir') };
  const uField = {
    artA: U(progField, 'uArtA'), artB: U(progField, 'uArtB'), gA: U(progField, 'uGA'), gB: U(progField, 'uGB'),
    p: U(progField, 'uP'), focus: U(progField, 'uFocus'), ext: U(progField, 'uExt'),
    lk: U(progField, 'uLk'), lk2: U(progField, 'uLk2'),
  };
  const uBlit = { src: U(progBlit, 'uSrc'), size: U(progBlit, 'uSrcSize'), seed: U(progBlit, 'uSeed') };
  const uFin = { base: U(progFinish, 'uBase'), f: U(progFinish, 'uF'), res: U(progFinish, 'uRes') };

  // Prefer a half-float field buffer: an 8-bit one bands when magnified 6-12x.
  const halfFloat = !!gl.getExtension('EXT_color_buffer_float');

  // Save what we're about to clobber while building resources.
  const prevTex0 = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
  const prevFb = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;

  // Art slots (A = outgoing, B = current) + one scratch for blur ping-pong.
  const MIRROR = gl.MIRRORED_REPEAT;
  let slotA = makeTex(gl, ART_SIZE, ART_SIZE, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, MIRROR);
  let slotB = makeTex(gl, ART_SIZE, ART_SIZE, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, MIRROR);
  const scratch = makeTex(gl, ART_SIZE, ART_SIZE, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer()!;
  let fieldTex: WebGLTexture | null = null;
  let fieldW = 0, fieldH = 0;

  gl.bindTexture(gl.TEXTURE_2D, prevTex0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, prevFb);

  const gradeA = new Float32Array(GRADE_FLOATS);
  const gradeB = new Float32Array(GRADE_FLOATS);
  // Look: target and the eased value actually drawn. Same field order as BackdropLook.
  const lookT = { ...DEFAULT_BACKDROP_LOOK };
  const lookC = { ...DEFAULT_BACKDROP_LOOK };
  let lookSet = false;
  let lookWall = -1;
  // Flow phase: integrated, so a change of flow speed changes the speed, never the position.
  let phase = 0;
  let phaseT = NaN;
  const baseNow = new Float32Array(3); // sRGB, for the finish pass
  const baseA = new Float32Array(3);
  const baseB = new Float32Array(3);
  let hasTrack = false;
  let fadeStart = -1; // performance.now() of the last setTrack; -1 = no fade running
  let letterbox = options.letterbox ?? 0;
  let extW = 0.7, extH = 0.5;
  // Eased copies of what the caller passes; NaN until the first draw, which snaps.
  let eS = NaN, fxS = 0.5, fyS = 0.5, ewS = 0.7, ehS = 0.5;
  let smoothWall = 0;

  // Field re-render gating.
  let lastRenderWall = -Infinity;
  let lastT = NaN, lastE = NaN, lastFx = NaN, lastFy = NaN;
  let dirty = true;

  // Shared state save / restore (no allocations: only scalar/object queries).
  let sProg: WebGLProgram | null = null, sVao: WebGLVertexArrayObject | null = null, sFb: WebGLFramebuffer | null = null;
  let sActive = 0, sTex0: WebGLTexture | null = null, sTex1: WebGLTexture | null = null;
  let sBlend = false, sScissor = false, sDepth = false, sCull = false, sStencil = false;

  function save(): void {
    sProg = gl.getParameter(gl.CURRENT_PROGRAM);
    sVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
    sFb = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
    sActive = gl.getParameter(gl.ACTIVE_TEXTURE);
    gl.activeTexture(gl.TEXTURE1);
    sTex1 = gl.getParameter(gl.TEXTURE_BINDING_2D);
    gl.activeTexture(gl.TEXTURE0);
    sTex0 = gl.getParameter(gl.TEXTURE_BINDING_2D);
    sBlend = gl.isEnabled(gl.BLEND);
    sScissor = gl.isEnabled(gl.SCISSOR_TEST);
    sDepth = gl.isEnabled(gl.DEPTH_TEST);
    sCull = gl.isEnabled(gl.CULL_FACE);
    sStencil = gl.isEnabled(gl.STENCIL_TEST);
    if (sScissor) gl.disable(gl.SCISSOR_TEST);
    if (sDepth) gl.disable(gl.DEPTH_TEST);
    if (sCull) gl.disable(gl.CULL_FACE);
    if (sStencil) gl.disable(gl.STENCIL_TEST);
    gl.bindVertexArray(vao);
  }

  function restore(): void {
    gl.useProgram(sProg);
    gl.bindVertexArray(sVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, sFb);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, sTex1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sTex0);
    gl.activeTexture(sActive);
    if (sBlend) gl.enable(gl.BLEND); else gl.disable(gl.BLEND);
    if (sScissor) gl.enable(gl.SCISSOR_TEST);
    if (sDepth) gl.enable(gl.DEPTH_TEST);
    if (sCull) gl.enable(gl.CULL_FACE);
    if (sStencil) gl.enable(gl.STENCIL_TEST);
  }

  function renderTo(target: WebGLTexture, w: number, h: number): void {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
    gl.viewport(0, 0, w, h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function ensureField(vw: number, vh: number): void {
    let w = vw / FIELD_DIV, h = vh / FIELD_DIV;
    const k = Math.min(1, Math.sqrt(FIELD_MAX_PX / (w * h)));
    w = Math.max(16, Math.round(w * k));
    h = Math.max(16, Math.round(h * k));
    if (fieldTex && w === fieldW && h === fieldH) return;
    if (fieldTex) gl.deleteTexture(fieldTex);
    fieldTex = halfFloat
      ? makeTex(gl, w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.CLAMP_TO_EDGE)
      : makeTex(gl, w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.CLAMP_TO_EDGE);
    fieldW = w; fieldH = h;
    dirty = true;
  }

  function setTrack(art: TexImageSource | null, grade: Grade): void {
    if (gl.isContextLost()) return;
    const vp = gl.getParameter(gl.VIEWPORT) as Int32Array; // once per track: fine
    const flipY = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) as boolean;
    const premul = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL) as boolean;
    const align = gl.getParameter(gl.UNPACK_ALIGNMENT) as number;
    save();
    gl.disable(gl.BLEND);
    // Flip so texture v=0 is the bottom of the image, matching gl_FragCoord.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);

    // The new track goes into the older slot; the current one becomes "A".
    const prev = slotB;
    slotB = slotA;
    slotA = prev;
    gradeA.set(gradeB);
    baseA.set(baseB);

    const src = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src);
    let crop0 = 0, crop1 = 0, cropW = 1, cropH = 1, lod = 0;
    let ok = false;
    if (art) {
      try {
        const [w, h] = sourceSize(art);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, art);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        if (w > 0 && h > 0) {
          // Centre-crop to square.
          if (w > h) { cropW = h / w; crop0 = (1 - cropW) / 2; } else { cropH = w / h; crop1 = (1 - cropH) / 2; }
          lod = Math.max(0, Math.log2(Math.min(w, h) / ART_SIZE));
        }
        ok = true;
      } catch {
        ok = false; // tainted / undecodable: fall through to seed art
      }
    }
    if (!ok) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, SEED_ART, SEED_ART, 0, gl.RGBA, gl.UNSIGNED_BYTE, seedArt(grade));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Downscale into the slot, then blur slot -> scratch -> slot.
    gl.useProgram(progDown);
    gl.uniform1i(uDown.src, 0);
    gl.uniform4f(uDown.crop, crop0, crop1, cropW, cropH);
    gl.uniform1f(uDown.lod, lod);
    renderTo(slotB, ART_SIZE, ART_SIZE);
    gl.useProgram(progBlur);
    gl.uniform1i(uBlur.src, 0);
    for (let pass = 0; pass < BLUR_PASSES; pass++) {
      gl.bindTexture(gl.TEXTURE_2D, slotB);
      gl.uniform2f(uBlur.dir, 1 / ART_SIZE, 0);
      renderTo(scratch, ART_SIZE, ART_SIZE);
      gl.bindTexture(gl.TEXTURE_2D, scratch);
      gl.uniform2f(uBlur.dir, 0, 1 / ART_SIZE);
      renderTo(slotB, ART_SIZE, ART_SIZE);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.deleteTexture(src);

    writeLinear(gradeB, grade);
    baseB[0] = grade.base[0]; baseB[1] = grade.base[1]; baseB[2] = grade.base[2];
    if (hasTrack) {
      fadeStart = performance.now();
    } else {
      // First track: no crossfade from nothing.
      gradeA.set(gradeB);
      baseA.set(baseB);
      fadeStart = -1;
      hasTrack = true;
    }
    dirty = true;

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premul);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, align);
    restore();
    gl.viewport(vp[0]!, vp[1]!, vp[2]!, vp[3]!);
  }

  function fadeMix(now: number): number {
    if (fadeStart < 0) return 1;
    const k = (now - fadeStart) / FADE_MS;
    if (k >= 1) { fadeStart = -1; return 1; }
    return k * k * (3 - 2 * k); // smoothstep
  }

  function draw(timeSec: number, energy: number, focusX: number, focusY: number, viewportW: number, viewportH: number): void {
    if (!hasTrack || gl.isContextLost() || viewportW <= 0 || viewportH <= 0) return;
    const now = performance.now();
    save();
    gl.disable(gl.BLEND);
    ensureField(viewportW, viewportH);
    const field = fieldTex!;

    // Ease the look toward its target (wall clock; the first look snapped).
    let easing = false;
    if (lookWall >= 0) {
      const k = 1 - Math.exp(-Math.max(0, now - lookWall) / LOOK_TAU_MS);
      let d = 0;
      for (const key of LOOK_KEYS) { lookC[key] += (lookT[key] - lookC[key]) * k; d = Math.max(d, Math.abs(lookT[key] - lookC[key])); }
      easing = d > 1e-4;
      if (!easing) for (const key of LOOK_KEYS) lookC[key] = lookT[key];
    }
    lookWall = easing ? now : -1;
    // Flow phase. A pinned time (screenshots) gives phase = t * flow exactly; a jump
    // (seek, hidden tab) advances by at most 0.1 s, so the field never lurches.
    if (phaseT !== phaseT) phase = timeSec * lookC.flow;
    else phase += Math.min(0.1, Math.max(0, timeSec - phaseT)) * lookC.flow;
    phaseT = timeSec;

    // Ease energy, focus and extent (wall clock). A pinned frame converges on
    // the same picture every time, since its inputs do not change.
    const e01 = Math.min(1, Math.max(0, energy));
    if (eS !== eS) {
      eS = e01; fxS = focusX; fyS = focusY; ewS = extW; ehS = extH;
    } else {
      const dt = Math.min(250, Math.max(0, now - smoothWall));
      const ke = 1 - Math.exp(-dt / ENERGY_TAU_MS), kf = 1 - Math.exp(-dt / FOCUS_TAU_MS);
      eS += (e01 - eS) * ke;
      fxS += (focusX - fxS) * kf; fyS += (focusY - fyS) * kf;
      ewS += (extW - ewS) * kf; ehS += (extH - ehS) * kf;
    }
    smoothWall = now;
    energy = eS; focusX = fxS; focusY = fyS;

    const fading = fadeStart >= 0;
    const changed = dirty || fading || easing || timeSec !== lastT || Math.abs(energy - lastE) > 1e-3 ||
      Math.abs(focusX - lastFx) > 1e-4 || Math.abs(focusY - lastFy) > 1e-4 ||
      Math.abs(ewS - extW) > 1e-4 || Math.abs(ehS - extH) > 1e-4;
    if (changed && (dirty || now - lastRenderWall >= 1000 / MAX_FIELD_FPS - 2)) {
      const mixB = fadeMix(now);
      for (let i = 0; i < 3; i++) baseNow[i] = baseA[i]! + (baseB[i]! - baseA[i]!) * mixB;
      gl.useProgram(progField);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, slotB);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, slotA);
      gl.uniform1i(uField.artA, 0);
      gl.uniform1i(uField.artB, 1);
      gl.uniform3fv(uField.gA, gradeA);
      gl.uniform3fv(uField.gB, gradeB);
      gl.uniform4f(uField.p, phase, Math.min(1, Math.max(0, energy)), viewportW / viewportH, mixB);
      gl.uniform4f(uField.lk, lookC.scale, lookC.lightX, 1 - lookC.lightY, lookC.streak);
      gl.uniform4f(uField.lk2, lookC.bodies, lookC.bloom, lookC.offsetX, lookC.offsetY);
      gl.uniform2f(uField.focus, focusX, focusY);
      gl.uniform2f(uField.ext, ewS, ehS);
      renderTo(field, fieldW, fieldH);
      lastRenderWall = now;
      lastT = timeSec; lastE = energy; lastFx = focusX; lastFy = focusY;
      dirty = false;
    }

    // Upscale to the caller's framebuffer.
    gl.bindFramebuffer(gl.FRAMEBUFFER, sFb);
    gl.viewport(0, 0, viewportW, viewportH);
    gl.useProgram(progBlit);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, field);
    gl.uniform1i(uBlit.src, 0);
    gl.uniform2f(uBlit.size, fieldW, fieldH);
    gl.uniform1f(uBlit.seed, Math.floor(timeSec * GRAIN_FPS) % 97 * 13.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    restore();
  }

  function drawFinish(timeSec: number, viewportW: number, viewportH: number): void {
    if (!hasTrack || gl.isContextLost() || viewportW <= 0 || viewportH <= 0) return;
    save();
    gl.bindFramebuffer(gl.FRAMEBUFFER, sFb);
    gl.viewport(0, 0, viewportW, viewportH);
    gl.enable(gl.BLEND);
    gl.blendEquationSeparate(gl.FUNC_ADD, gl.FUNC_ADD);
    // out = src.rgb + dst * src.a ; alpha channel left as it was.
    gl.blendFuncSeparate(gl.ONE, gl.SRC_ALPHA, gl.ZERO, gl.ONE);
    gl.useProgram(progFinish);
    if (fadeStart < 0) baseNow.set(baseB);
    gl.uniform3fv(uFin.base, baseNow);
    const seed = Math.floor(timeSec * GRAIN_FPS) % 1024;
    const cell = Math.max(1, Math.round(viewportH / 1200));
    let lb = 0;
    if (letterbox > 0) {
      const aspect = viewportW / viewportH;
      if (aspect < letterbox) lb = (aspect / letterbox) * 0.5;
    }
    gl.uniform4f(uFin.f, seed, lookC.grain, cell, lb);
    gl.uniform2f(uFin.res, viewportW, viewportH);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    restore();
  }

  function dispose(): void {
    // All delete* calls are no-ops on a lost context, so this is always safe.
    gl.deleteProgram(progDown);
    gl.deleteProgram(progBlur);
    gl.deleteProgram(progField);
    gl.deleteProgram(progBlit);
    gl.deleteProgram(progFinish);
    gl.deleteVertexArray(vao);
    gl.deleteTexture(slotA);
    gl.deleteTexture(slotB);
    gl.deleteTexture(scratch);
    if (fieldTex) gl.deleteTexture(fieldTex);
    gl.deleteFramebuffer(fbo);
    fieldTex = null;
    hasTrack = false;
  }

  return {
    setTrack,
    draw,
    drawFinish,
    dispose,
    setLetterbox(aspect: number) { letterbox = aspect > 0 ? aspect : 0; },
    setLook(look: BackdropLook) {
      for (const key of LOOK_KEYS) lookT[key] = look[key];
      if (!lookSet) {
        for (const key of LOOK_KEYS) lookC[key] = lookT[key];
        lookSet = true;
        phaseT = NaN; // re-derive the phase from the (pinned) time with the real flow
      } else {
        lookWall = performance.now();
      }
      dirty = true;
    },
    setFocusExtent(w: number, h: number) {
      const nw = Math.min(1, Math.max(0.05, w)), nh = Math.min(1, Math.max(0.05, h));
      if (nw !== extW || nh !== extH) { extW = nw; extH = nh; dirty = true; }
    },
  };
}
