/**
 * Instanced quad renderer for everything typographic: letters, glows, ghosts,
 * chips, the anamorphic streak and the interlude dots.
 *
 * One instance = one quad with its own pivot, rotation (Z and a perspective X
 * tilt), scale, stretch, UV rect, colours and wipe. The karaoke wipe is done in
 * the fragment shader, so a word being sung costs no repaint at all.
 *
 * Blending is premultiplied throughout: the atlas is uploaded with
 * UNPACK_PREMULTIPLY_ALPHA, the shader outputs premultiplied colour, and "over"
 * is ONE, ONE_MINUS_SRC_ALPHA. Additive passes use ONE, ONE.
 *
 * GL state this module changes and leaves: blend enabled with its own func,
 * its program, its VAO (unbound on exit), texture units 0 and 1.
 */

export const FLOATS = 36; // 9 vec4 per instance
export const MAX_INSTANCES = 2048;

const VS = `#version 300 es
layout(location=0) in vec2 a_corner;
layout(location=1) in vec4 i_posSize;   // pivot screen x,y ; quad w,h (px)
layout(location=2) in vec4 i_pivotRot;  // pivot in quad px ; rotZ ; rotX
layout(location=3) in vec4 i_uv;
layout(location=4) in vec4 i_sung;      // rgb ; alpha
layout(location=5) in vec4 i_unsung;    // rgb ; soft
layout(location=6) in vec4 i_wipe;      // word-local x0, x1 ; wipe x ; feather
layout(location=7) in vec4 i_misc;      // mode ; scale ; stretch x ; stretch y
layout(location=8) in vec4 i_extra;     // clip y (screen px) ; gain ; sheen ; unsung alpha
uniform vec2 u_view;
out vec2 v_uv;
out vec2 v_local;
out float v_wx;
flat out vec4 v_sung;
flat out vec4 v_unsung;
flat out vec4 v_wipe;
flat out vec4 v_misc;
flat out vec4 v_extra;
void main() {
  vec2 local = a_corner * i_posSize.zw - i_pivotRot.xy;
  local *= i_misc.zw;
  float cx = cos(i_pivotRot.w), sx = sin(i_pivotRot.w);
  float z = local.y * sx;
  local.y *= cx;
  float w = 1.0 + z / (u_view.y * 1.6);
  vec2 p = local * i_misc.y;
  float c = cos(i_pivotRot.z), s = sin(i_pivotRot.z);
  p = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  vec2 screen = i_posSize.xy + p / w;
  vec2 ndc = screen / u_view * 2.0 - 1.0;
  gl_Position = vec4(ndc.x * w, -ndc.y * w, 0.0, w);
  v_uv = mix(i_uv.xy, i_uv.zw, a_corner);
  v_local = a_corner;
  v_wx = mix(i_wipe.x, i_wipe.y, a_corner.x);
  v_sung = i_sung; v_unsung = i_unsung; v_wipe = i_wipe; v_misc = i_misc; v_extra = i_extra;
}`;

const FS = `#version 300 es
precision highp float;
uniform sampler2D u_atlas;
uniform sampler2D u_glow;
uniform vec2 u_view;
in vec2 v_uv;
in vec2 v_local;
in float v_wx;
flat in vec4 v_sung;
flat in vec4 v_unsung;
flat in vec4 v_wipe;
flat in vec4 v_misc;
flat in vec4 v_extra;
out vec4 o;
void main() {
  int mode = int(v_misc.x + 0.5);
  float alpha = v_sung.a;
  float soft = v_unsung.a;
  // Shader-side clip (the RISE mask). The edge is a feather 4% of the frame
  // tall, not a line: a hard cut reads as a rule drawn under the word,
  // and it slices the glow, which is wider than the letters. scene.ts moves
  // the mask clear of the word by this same height as the rise completes.
  float fy = u_view.y - gl_FragCoord.y;
  alpha *= smoothstep(0.0, 1.0, (v_extra.x - fy) / (u_view.y * 0.04));
  float sung = 1.0 - smoothstep(v_wipe.z - v_wipe.w, v_wipe.z + v_wipe.w, v_wx);
  vec3 col = mix(v_unsung.rgb, v_sung.rgb, sung);
  // Unsung type is held back in strength and lets the backdrop through a little.
  alpha *= mix(v_extra.w, 1.0, sung);
  if (mode == 0) {
    float a = texture(u_atlas, v_uv).a;
    float g = min(1.0, texture(u_glow, v_uv).a * 1.7);
    a = mix(a, g, soft);
    // Glossy, not flat: brighter crown, slight falloff toward the feet, a faint highlight band.
    float y = v_local.y;
    float sheen = 1.0 + v_extra.z * (0.07 - 0.16 * smoothstep(0.3, 0.85, y) + 0.05 * exp(-pow((y - 0.36) / 0.05, 2.0)));
    o = vec4(min(col * sheen, vec3(1.0)) * a, a) * alpha;
  } else if (mode == 1) {
    vec4 t = mix(texture(u_atlas, v_uv), texture(u_glow, v_uv), soft);
    o = t * alpha;
  } else if (mode == 2) {
    // Solid box with a 1px anti-aliased edge.
    vec2 d = min(v_local, 1.0 - v_local) / max(fwidth(v_local), vec2(1e-5));
    float a = clamp(min(d.x, d.y), 0.0, 1.0);
    o = vec4(col * a, a) * alpha;
  } else if (mode == 3) {
    float a = texture(u_glow, v_uv).a * v_extra.y;
    o = vec4(col * a * alpha, 0.0);
  } else if (mode == 4) {
    // Anamorphic streak: gaussian across, long soft falloff along.
    float across = exp(-pow((v_local.y - 0.5) / 0.2, 2.0));
    float along = pow(max(0.0, 1.0 - abs(v_local.x - 0.5) * 2.0), 2.6);
    float core = exp(-pow((v_local.y - 0.5) / 0.07, 2.0)) * 0.35;
    o = vec4(col * (across * 0.45 + core) * along * alpha, 0.0);
  } else {
    vec2 q = v_local - 0.5;
    float r = length(q) * 2.0;
    float a = clamp((1.0 - r) / max(fwidth(r), 1e-5), 0.0, 1.0);
    o = vec4(col * a, a) * alpha;
  }
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    throw new Error(`shader: ${gl.getShaderInfoLog(sh)}`);
  }
  return sh;
}

export interface Batch {
  first: number;
  count: number;
  tex: WebGLTexture | null;
  glow: WebGLTexture | null;
  additive: boolean;
}

export class TextRenderer {
  readonly data = new Float32Array(MAX_INSTANCES * FLOATS);
  private prog: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private inst: WebGLBuffer;
  private uView: WebGLUniformLocation | null;
  private blank: WebGLTexture;

  constructor(private gl: WebGL2RenderingContext) {
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`link: ${gl.getProgramInfoLog(prog)}`);
    }
    this.prog = prog;
    this.uView = gl.getUniformLocation(prog, 'u_view');
    gl.useProgram(prog);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_atlas'), 0);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_glow'), 1);

    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const corner = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, corner);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.inst = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.inst);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    for (let i = 0; i < 8; i += 1) {
      gl.enableVertexAttribArray(1 + i);
      gl.vertexAttribDivisor(1 + i, 1);
    }
    this.bindInstances(0);
    gl.bindVertexArray(null);

    this.blank = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.blank);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  }

  private bindInstances(first: number): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.inst);
    const stride = FLOATS * 4;
    for (let i = 0; i < 8; i += 1) {
      gl.vertexAttribPointer(1 + i, 4, gl.FLOAT, false, stride, first * stride + i * 16);
    }
  }

  /** Upload a canvas as a premultiplied, linearly filtered texture. */
  upload(canvas: TexImageSource): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /** Draw `batches[0..n)` from the first `used` instances in `data`. */
  draw(batches: Batch[], n: number, used: number, vw: number, vh: number): void {
    if (!n || !used) return;
    const gl = this.gl;
    gl.useProgram(this.prog);
    gl.uniform2f(this.uView, vw, vh);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.inst);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, used * FLOATS);
    gl.enable(gl.BLEND);
    for (let b = 0; b < n; b += 1) {
      const batch = batches[b]!;
      if (!batch.count) continue;
      if (batch.additive) gl.blendFunc(gl.ONE, gl.ONE);
      else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, batch.tex ?? this.blank);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, batch.glow ?? this.blank);
      this.bindInstances(batch.first);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, batch.count);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(null);
  }

  deleteTexture(t: WebGLTexture | null): void {
    if (t) this.gl.deleteTexture(t);
  }
}
