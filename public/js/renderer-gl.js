// Mobile-first WebGL hardware-accelerated batched quad renderer for Maestro's Beats.
// Draws the entire rhythm highway, notes, holds, slide bars, glow judgement line, key caps,
// life bar, hit rings, and particles in ONE GPU draw call with zero per-frame allocations
// and zero Canvas2D shadowBlur passes (major thermal & stutter reduction on mobile GPUs).

const MAX_QUADS = 1536;
const FLOATS_PER_VERT = 9; // x, y, u, v, r, g, b, a, mode
const VERTS_PER_QUAD = 4;

const VS = `
attribute vec2 a_pos;
attribute vec2 a_uv;
attribute vec4 a_col;
attribute float a_mode;
uniform vec2 u_res;
varying vec2 v_uv;
varying vec4 v_col;
varying float v_mode;
void main() {
  vec2 clip = (a_pos / u_res) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  v_uv = a_uv;
  v_col = a_col;
  v_mode = a_mode;
}
`;

const FS = `
precision mediump float;
varying vec2 v_uv;
varying vec4 v_col;
varying float v_mode;

void main() {
  int m = int(v_mode + 0.5);
  vec4 c = v_col;

  if (m == 0) {
    // flat solid rect
    gl_FragColor = c;
    return;
  }

  if (m == 1) {
    // rounded note pill with subtle vertical shading and crisp top specular edge
    vec2 p = abs(v_uv - 0.5) * 2.0;
    vec2 d = max(p - vec2(0.84, 0.56), 0.0);
    float edge = 1.0 - smoothstep(0.10, 0.16, length(d * vec2(1.0, 0.44)));
    float shade = mix(1.06, 0.78, v_uv.y);
    float topLine = smoothstep(0.22, 0.0, v_uv.y) * smoothstep(0.95, 0.80, p.x) * 0.55;
    vec3 rgb = min(vec3(1.0), c.rgb * shade + vec3(topLine));
    gl_FragColor = vec4(rgb, c.a * edge);
    return;
  }

  if (m == 2) {
    // hit burst elliptical ring
    vec2 p = (v_uv - 0.5) * 2.0;
    float r = length(p);
    float ring = smoothstep(0.62, 0.82, r) * (1.0 - smoothstep(0.86, 1.0, r));
    gl_FragColor = vec4(c.rgb, c.a * ring);
    return;
  }

  if (m == 3) {
    // vertical gradient: top transparent -> bottom full alpha (lane beams, highway, holds)
    gl_FragColor = vec4(c.rgb, c.a * v_uv.y);
    return;
  }

  if (m == 4) {
    // soft vertical glow bar (judgement line & soft note halo without shadowBlur)
    float dy = abs(v_uv.y - 0.5) * 2.0;
    float core = 1.0 - smoothstep(0.08, 0.24, dy);
    float halo = exp(-dy * 4.2) * 0.55;
    float a = clamp(core + halo, 0.0, 1.0);
    vec3 rgb = mix(c.rgb, vec3(1.0), core * 0.45);
    gl_FragColor = vec4(rgb, c.a * a);
    return;
  }

  if (m == 5) {
    // radial beat pulse background glow
    vec2 p = (v_uv - 0.5) * 2.0;
    float r = clamp(length(p), 0.0, 1.0);
    float falloff = pow(1.0 - r, 2.2);
    gl_FragColor = vec4(c.rgb, c.a * falloff);
    return;
  }

  if (m == 6) {
    // rounded key cap with subtle border highlight
    vec2 p = abs(v_uv - 0.5) * 2.0;
    float bx = smoothstep(0.86, 0.96, p.x);
    float by = smoothstep(0.86, 0.96, p.y);
    float border = max(bx, by);
    vec2 corner = max(p - vec2(0.86, 0.86), 0.0);
    float mask = 1.0 - smoothstep(0.11, 0.145, length(corner));
    float fillA = c.a * 0.28 + border * min(1.0, c.a * 1.15);
    gl_FragColor = vec4(c.rgb, clamp(fillA, 0.0, 1.0) * mask);
    return;
  }

  if (m == 7) {
    // top solid -> bottom transparent (sudden lane cover)
    float fade = 1.0 - smoothstep(0.88, 1.0, v_uv.y);
    gl_FragColor = vec4(c.rgb, c.a * fade);
    return;
  }

  // mode 8: soft glowing particle dot
  vec2 p = (v_uv - 0.5) * 2.0;
  float r = length(p);
  float dotA = 1.0 - smoothstep(0.4, 1.0, r);
  gl_FragColor = vec4(c.rgb, c.a * dotA);
}
`;

const colorCache = new Map();
export function parseHex(hex) {
  let c = colorCache.get(hex);
  if (c) return c;
  const n = parseInt(hex.slice(1), 16);
  c = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  colorCache.set(hex, c);
  return c;
}

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const err = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error(err || 'shader compile failed');
  }
  return s;
}

export class GLRenderer {
  constructor(canvas) {
    // alpha: false enables Android WebView's opaque GPU scanout fast-path (no full-screen DOM alpha blend)
    const opts = { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' };
    const gl = canvas.getContext('webgl2', opts) || canvas.getContext('webgl', opts);
    if (!gl) throw new Error('WebGL unavailable');
    this.canvas = canvas;
    this.gl = gl;

    const vs = compile(gl, gl.VERTEX_SHADER, VS);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FS);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog) || 'program link failed');
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    this.prog = prog;

    this.uRes = gl.getUniformLocation(prog, 'u_res');
    const aPos = gl.getAttribLocation(prog, 'a_pos');
    const aUv = gl.getAttribLocation(prog, 'a_uv');
    const aCol = gl.getAttribLocation(prog, 'a_col');
    const aMode = gl.getAttribLocation(prog, 'a_mode');

    this.vbuf = new Float32Array(MAX_QUADS * VERTS_PER_QUAD * FLOATS_PER_VERT);
    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.vbuf.byteLength, gl.DYNAMIC_DRAW);

    const idx = new Uint16Array(MAX_QUADS * 6);
    for (let i = 0, o = 0, v = 0; i < MAX_QUADS; i++, o += 6, v += 4) {
      idx[o] = v; idx[o + 1] = v + 1; idx[o + 2] = v + 2;
      idx[o + 3] = v; idx[o + 4] = v + 2; idx[o + 5] = v + 3;
    }
    this.ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);

    const stride = FLOATS_PER_VERT * 4;
    gl.useProgram(prog);
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(aUv);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(aCol);
    gl.vertexAttribPointer(aCol, 4, gl.FLOAT, false, stride, 16);
    gl.enableVertexAttribArray(aMode);
    gl.vertexAttribPointer(aMode, 1, gl.FLOAT, false, stride, 32);

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0.039, 0.027, 0.063, 1.0); // #0a0710 concert-hall background

    this.quads = 0;
    this.W = 1;
    this.H = 1;
  }

  resize(w, h, dpr) {
    this.W = Math.max(1, w);
    this.H = Math.max(1, h);
    const pw = Math.max(1, Math.round(this.W * dpr));
    const ph = Math.max(1, Math.round(this.H * dpr));
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    this.gl.viewport(0, 0, pw, ph);
  }

  begin() {
    this.quads = 0;
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }

  quad(x, y, w, h, r, g, b, a, mode = 0) {
    if (a <= 0.002 || w <= 0 || h <= 0) return;
    if (this.quads >= MAX_QUADS) this.flush();
    const buf = this.vbuf;
    let o = this.quads * 36;
    const x2 = x + w, y2 = y + h;
    // top-left
    buf[o] = x;  buf[o + 1] = y;  buf[o + 2] = 0; buf[o + 3] = 0; buf[o + 4] = r; buf[o + 5] = g; buf[o + 6] = b; buf[o + 7] = a; buf[o + 8] = mode;
    // top-right
    buf[o + 9] = x2; buf[o + 10] = y;  buf[o + 11] = 1; buf[o + 12] = 0; buf[o + 13] = r; buf[o + 14] = g; buf[o + 15] = b; buf[o + 16] = a; buf[o + 17] = mode;
    // bottom-right
    buf[o + 18] = x2; buf[o + 19] = y2; buf[o + 20] = 1; buf[o + 21] = 1; buf[o + 22] = r; buf[o + 23] = g; buf[o + 24] = b; buf[o + 25] = a; buf[o + 26] = mode;
    // bottom-left
    buf[o + 27] = x;  buf[o + 28] = y2; buf[o + 29] = 0; buf[o + 30] = 1; buf[o + 31] = r; buf[o + 32] = g; buf[o + 33] = b; buf[o + 34] = a; buf[o + 35] = mode;
    this.quads++;
  }

  flush() {
    if (!this.quads) return;
    const gl = this.gl;
    gl.useProgram(this.prog);
    gl.uniform2f(this.uRes, this.W, this.H);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.vbuf.subarray(0, this.quads * 36));
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.drawElements(gl.TRIANGLES, this.quads * 6, gl.UNSIGNED_SHORT, 0);
    this.quads = 0;
  }

  warmup() {
    this.begin();
    this.quad(0, 0, 2, 2, 0, 0, 0, 0.01, 1);
    this.quad(0, 0, 2, 2, 0, 0, 0, 0.01, 4);
    this.flush();
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }

  destroy() {
    const gl = this.gl;
    try {
      gl.deleteBuffer(this.vbo);
      gl.deleteBuffer(this.ibo);
      gl.deleteProgram(this.prog);
    } catch { /* noop */ }
  }
}
