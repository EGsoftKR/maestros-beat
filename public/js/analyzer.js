// Maestro's Beats audio analyzer — pure JS (no DOM). Runs in a Web Worker and in Node tests.
//
// Pipeline
//   1. STFT → log-compressed band energies (48 log-spaced bands)
//   2. SuperFlux-style onset envelope (+ low / mid / high sub-envelopes, spectral centroid)
//   3. Tempo: autocorrelation of the envelope with harmonic comb + tempo prior
//   4. Beats: dynamic-programming beat tracker → regularised into a constant-tempo grid
//      (fine-searched period/phase) or a locally smoothed grid when the tempo drifts
//   5. Onsets: adaptive peak picking with sub-frame (parabolic) timing
//   6. Onsets are snapped onto the beat subdivision grid (16ths / triplets)
//
// analyze()        → heavy, run once per song, result is cached
// generateChart()  → light, run whenever level/settings change

export const ANALYZER_VERSION = 5; // chart-only changes don't need a bump: charts are generated on the fly
export const SR = 22050;
export const HOP = 128;
export const FRAME = 1024;
export const FPS = SR / HOP;
const FLUX_LAG = 2;
// Systematic delay between the true onset and the flux peak, measured by test/sync-test.mjs.
export let ONSET_BIAS = -0.0095;
export function setOnsetBias(v) { ONSET_BIAS = v; }

const frameTime = (f) => (f - FLUX_LAG / 2) * HOP / SR - ONSET_BIAS;
const timeFrame = (t) => (t + ONSET_BIAS) * SR / HOP + FLUX_LAG / 2;

// ---------------------------------------------------------------- utilities

function makeFFT(n) {
  const levels = Math.round(Math.log2(n));
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0, x = i;
    for (let b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>= 1; }
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
  return (re, im) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half;
          const tre = re[l] * cos[k] + im[l] * sin[k];
          const tim = im[l] * cos[k] - re[l] * sin[k];
          re[l] = re[j] - tre; im[l] = im[j] - tim;
          re[j] += tre; im[j] += tim;
        }
      }
    }
  };
}

function movingAverage(a, radius) {
  const n = a.length, out = new Float32Array(n);
  let sum = 0, lo = 0, hi = -1;
  for (let i = 0; i < n; i++) {
    const L = Math.max(0, i - radius), H = Math.min(n - 1, i + radius);
    while (hi < H) sum += a[++hi];
    while (lo < L) sum -= a[lo++];
    out[i] = sum / (H - L + 1);
  }
  return out;
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = Float64Array.from(arr).sort();
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))];
}

function median(arr) { return percentile(arr, 0.5); }

function interp(a, x) {
  if (x <= 0) return a[0];
  const i = Math.floor(x);
  if (i >= a.length - 1) return a[a.length - 1];
  const f = x - i;
  return a[i] * (1 - f) + a[i + 1] * f;
}

function gaussianSmooth(a, sigma) {
  const r = Math.ceil(sigma * 3), k = [];
  let ks = 0;
  for (let i = -r; i <= r; i++) { const v = Math.exp(-0.5 * (i / sigma) ** 2); k.push(v); ks += v; }
  const n = a.length, out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = -r; j <= r; j++) { const idx = i + j; if (idx >= 0 && idx < n) s += a[idx] * k[j + r]; }
    out[i] = s / ks;
  }
  return out;
}

export function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- features

function buildBands() {
  const binHz = SR / FRAME, fMin = 30, fMax = 11000, nTarget = 48;
  const bands = [];
  let prevBin = Math.max(1, Math.floor(fMin / binHz));
  for (let i = 1; i <= nTarget; i++) {
    const f = fMin * Math.pow(fMax / fMin, i / nTarget);
    let bin = Math.min(FRAME / 2, Math.round(f / binHz));
    if (bin <= prevBin) continue;
    bands.push({ k0: prevBin, k1: bin, hz: Math.sqrt(prevBin * bin) * binHz });
    prevBin = bin;
  }
  return bands;
}

function computeFeatures(x, prog) {
  const n = x.length;
  const nFrames = Math.floor(n / HOP) + 1;
  const fft = makeFFT(FRAME);
  const win = new Float64Array(FRAME);
  for (let i = 0; i < FRAME; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / FRAME);
  const bands = buildBands(), nB = bands.length;
  const L = new Float32Array(nFrames * nB);
  const rms = new Float32Array(nFrames);
  const re = new Float64Array(FRAME), im = new Float64Array(FRAME);
  const half = FRAME / 2, magNorm = FRAME / 4;

  for (let f = 0; f < nFrames; f++) {
    const start = f * HOP - half;
    let sq = 0;
    for (let i = 0; i < FRAME; i++) {
      const idx = start + i;
      const v = idx >= 0 && idx < n ? x[idx] : 0;
      re[i] = v * win[i]; im[i] = 0;
      if (i >= half - HOP && i < half + HOP) sq += v * v;
    }
    rms[f] = Math.sqrt(sq / (2 * HOP));
    fft(re, im);
    const base = f * nB;
    for (let b = 0; b < nB; b++) {
      const { k0, k1 } = bands[b];
      let p = 0;
      for (let k = k0; k < k1; k++) p += re[k] * re[k] + im[k] * im[k];
      L[base + b] = Math.log1p(100 * Math.sqrt(p) / magNorm);
    }
    if ((f & 4095) === 0) prog(0.05 + 0.45 * f / nFrames, 'spectrum');
  }

  const env = new Float32Array(nFrames), low = new Float32Array(nFrames),
    mid = new Float32Array(nFrames), high = new Float32Array(nFrames), cen = new Float32Array(nFrames);
  const lowEnd = bands.findIndex(b => b.hz > 150), highStart = bands.findIndex(b => b.hz > 3000);
  for (let f = FLUX_LAG; f < nFrames; f++) {
    const cur = f * nB, prev = (f - FLUX_LAG) * nB;
    let e = 0, lo = 0, mi = 0, hi = 0, c = 0;
    for (let b = 0; b < nB; b++) {
      let pm = L[prev + b];
      if (b > 0 && L[prev + b - 1] > pm) pm = L[prev + b - 1];
      if (b < nB - 1 && L[prev + b + 1] > pm) pm = L[prev + b + 1];
      const d = L[cur + b] - pm;
      if (d > 0) {
        e += d; c += d * b;
        if (b < lowEnd) lo += d; else if (b < highStart) mi += d; else hi += d;
      }
    }
    env[f] = e; low[f] = lo; mid[f] = mi; high[f] = hi;
    cen[f] = e > 0 ? c / e / (nB - 1) : 0.5;
  }
  return { env, low, mid, high, cen, rms, nFrames };
}

// ---------------------------------------------------------------- tempo

function onsetStrengthHP(env) {
  const mean = movingAverage(env, Math.round(FPS * 0.4));
  const out = new Float32Array(env.length);
  for (let i = 0; i < env.length; i++) out[i] = Math.max(0, env[i] - mean[i]);
  return out;
}

function estimateTempo(e) {
  const n = e.length, maxLag = Math.ceil(60 * FPS / 55) * 4 + 4;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += e[i];
  mean /= n;
  const z = new Float32Array(n);
  for (let i = 0; i < n; i++) z[i] = e[i] - mean;
  const ac = new Float64Array(maxLag + 1);
  for (let lag = 0; lag <= Math.min(maxLag, n - 1); lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += z[i] * z[i + lag];
    ac[lag] = s / (n - lag);
  }
  const ac0 = ac[0] || 1;
  for (let i = 0; i <= maxLag; i++) ac[i] /= ac0;
  const acAt = (lag) => (lag > maxLag ? 0 : interp(ac, lag));
  const raw = (bpm) => {
    const lag = 60 * FPS / bpm;
    return acAt(lag) + 0.5 * acAt(2 * lag) + 0.25 * acAt(4 * lag) + 0.25 * acAt(lag / 2);
  };
  const prior = (bpm) => Math.exp(-0.5 * (Math.log2(bpm / 125) / 0.85) ** 2);
  let best = 120, bestS = -Infinity;
  for (let bpm = 60; bpm <= 200; bpm += 0.25) {
    const s = raw(bpm) * prior(bpm);
    if (s > bestS) { bestS = s; best = bpm; }
  }
  for (let bpm = best - 0.3; bpm <= best + 0.3; bpm += 0.01) {
    const s = raw(bpm) * prior(bpm);
    if (s > bestS) { bestS = s; best = bpm; }
  }
  while (best < 78 && raw(best * 2) >= 0.45 * raw(best)) best *= 2;
  while (best > 190 && raw(best / 2) >= 0.45 * raw(best)) best /= 2;
  return best;
}

function beatTrack(e, period, tightness = 120) {
  const n = e.length;
  let sd = 0, mean = 0;
  for (let i = 0; i < n; i++) mean += e[i];
  mean /= n;
  for (let i = 0; i < n; i++) sd += (e[i] - mean) ** 2;
  sd = Math.sqrt(sd / n) || 1;
  const loc = new Float64Array(n);
  for (let i = 0; i < n; i++) loc[i] = e[i] / sd;
  const lo = Math.max(1, Math.round(period / 2)), hi = Math.round(period * 2);
  const pen = new Float64Array(hi + 1);
  for (let d = lo; d <= hi; d++) pen[d] = -tightness * Math.log(d / period) ** 2;
  const score = new Float64Array(n), back = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    let best = -Infinity, arg = -1;
    for (let d = lo; d <= hi; d++) {
      const j = i - d;
      if (j < 0) break;
      const v = score[j] + pen[d];
      if (v > best) { best = v; arg = j; }
    }
    if (arg >= 0 && best > 0) { score[i] = loc[i] + best; back[i] = arg; }
    else score[i] = loc[i];
  }
  let end = n - 1, bestEnd = -Infinity;
  for (let i = Math.max(0, n - Math.round(period * 2)); i < n; i++) if (score[i] > bestEnd) { bestEnd = score[i]; end = i; }
  const beats = [];
  for (let i = end; i >= 0; i = back[i]) { beats.push(i); if (back[i] < 0) break; }
  return beats.reverse();
}

// Score how well a set of beat times lines up with the (smoothed) onset envelope.
function alignScore(G, times, withOffbeats) {
  let s = 0;
  for (let k = 0; k < times.length; k++) {
    s += interp(G, timeFrame(times[k]));
    if (withOffbeats && k + 1 < times.length) s += 0.4 * interp(G, timeFrame((times[k] + times[k + 1]) / 2));
  }
  return s / Math.max(1, times.length);
}

function robustLinearFit(ks, ts) {
  let idx = ks.map((_, i) => i);
  let a = 0, b = 0;
  for (let pass = 0; pass < 4; pass++) {
    const m = idx.length;
    let sk = 0, st = 0, skk = 0, skt = 0;
    for (const i of idx) { sk += ks[i]; st += ts[i]; skk += ks[i] * ks[i]; skt += ks[i] * ts[i]; }
    const den = m * skk - sk * sk;
    if (den === 0) break;
    b = (m * skt - sk * st) / den;
    a = (st - b * sk) / m;
    const res = ks.map((k, i) => Math.abs(ts[i] - (a + b * k)));
    const thr = Math.max(0.012, 2.5 * median(idx.map(i => res[i])));
    const next = ks.map((_, i) => i).filter(i => res[i] <= thr);
    if (next.length < 8 || next.length === idx.length) { idx = next.length >= 8 ? next : idx; break; }
    idx = next;
  }
  return { a, b, inliers: idx.length };
}

// Brute-force constant-tempo fit over the whole track: coarse-to-fine search of period and phase
// maximising envelope energy on beats (+ half on off-beats). Immune to tracker drift/phase slips.
function globalGridSearch(G, bpm0, duration) {
  const t0 = 0.5, t1 = Math.max(t0 + 1, duration - 0.5);
  const score = (a, P) => {
    let s = 0, c = 0;
    let k0 = Math.ceil((t0 - a) / P);
    for (let t = a + k0 * P; t < t1; t += P) { s += interp(G, timeFrame(t)) + 0.5 * interp(G, timeFrame(t + P / 2)); c++; }
    return c ? s / c : 0;
  };
  let best = { s: -Infinity, P: 60 / bpm0, a: 0 };
  for (let bpm = bpm0 * 0.985; bpm <= bpm0 * 1.015; bpm += Math.max(0.01, bpm0 * 0.00015)) {
    const P = 60 / bpm;
    for (let a = 0; a < P; a += 0.005) { const v = score(a, P); if (v > best.s) best = { s: v, P, a }; }
  }
  for (let pass = 0; pass < 2; pass++) {
    const bpmC = 60 / best.P, span = pass ? 0.004 : 0.03, st = pass ? 0.0004 : 0.002, aSpan = pass ? 0.0015 : 0.006, aSt = pass ? 0.0001 : 0.0005;
    const a0 = best.a;
    for (let bpm = bpmC - span; bpm <= bpmC + span + 1e-9; bpm += st) {
      const P = 60 / bpm;
      // keep the grid anchored in the middle of the song so a period change doesn't drag the phase
      const mid = (t0 + t1) / 2, kMid = Math.round((mid - a0) / best.P), aMid = a0 + kMid * best.P - kMid * P;
      for (let da = -aSpan; da <= aSpan + 1e-9; da += aSt) { const v = score(aMid + da, P); if (v > best.s) best = { s: v, P, a: aMid + da }; }
    }
  }
  const beats = [];
  let k = Math.floor((-best.P - best.a) / best.P);
  for (let t = best.a + k * best.P; t <= duration + best.P; t += best.P) if (t >= -best.P) beats.push(t);
  return { beats, P: best.P };
}

// Chance-corrected agreement (Cohen's κ-style) between onsets and a grid with 6 positions per beat.
function gridKappa(q, P) {
  const base = Math.min(0.95, (6 * 0.03) / P);
  return (q - base) / (1 - base);
}

// How much stronger the envelope is on the beat than on the subdivisions (musical pulse salience).
function beatSalience(G, beats) {
  let on = 0, all = 0, n = 0;
  for (let k = 0; k + 1 < beats.length; k++) {
    const P = beats[k + 1] - beats[k];
    on += interp(G, timeFrame(beats[k]));
    for (const f of [0, 0.25, 1 / 3, 0.5, 2 / 3, 0.75]) all += interp(G, timeFrame(beats[k] + P * f));
    n++;
  }
  return n ? (on / n) / (all / (6 * n) + 1e-9) : 0;
}

// Pick the metrical level whose constant grid explains the strong onsets best. Autocorrelation alone
// confuses tempi related by 2:1 and 3:2 (triplet feels, dotted rhythms), so every related candidate
// is fitted over the whole track, scored by chance-corrected onset agreement, and ties are broken by
// which interpretation puts the strongest hits on the beat.
function chooseTempo(G, bpm0, duration, strong) {
  const ratios = [1, 2, 0.5, 1.5, 2 / 3, 3, 1 / 3, 4 / 3, 0.75];
  const cands = [];
  for (const r of ratios) {
    const bpm = bpm0 * r;
    if (bpm < 55 || bpm > 215) continue;
    if (cands.some(c => Math.abs(c.bpm0 / bpm - 1) < 0.01)) continue;
    const g = globalGridSearch(G, bpm, duration);
    const q = gridQuality(g.beats, strong);
    cands.push({ bpm0: bpm, bpm: 60 / g.P, g, q, kappa: gridKappa(q, g.P), sal: beatSalience(G, g.beats), r });
  }
  const kTop = Math.max(...cands.map(c => c.kappa));
  if (kTop < 0.4) return { ...cands.find(c => c.r === 1), confident: false };
  const pool = cands.filter(c => c.kappa >= kTop - 0.06);
  pool.sort((a, b) => b.sal - a.sal);
  let best = pool[0];
  if (best.bpm < 62) { const dbl = pool.find(c => Math.abs(c.bpm / (best.bpm * 2) - 1) < 0.02); if (dbl) best = dbl; }
  return { ...best, confident: true };
}

// Fraction of strong onsets that land within ±15 ms of the 16th-note or triplet grid.
function gridQuality(beats, strong) {
  if (!strong.length || beats.length < 2) return 0;
  const grid = [];
  for (let k = 0; k + 1 < beats.length; k++) for (const f of [0, 0.25, 1 / 3, 0.5, 2 / 3, 0.75]) grid.push(beats[k] + (beats[k + 1] - beats[k]) * f);
  let hit = 0;
  for (const o of strong) {
    let lo = 0, hi = grid.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (grid[m] < o.t) lo = m + 1; else hi = m; }
    let d = Math.abs(grid[lo] - o.t);
    if (lo > 0) d = Math.min(d, Math.abs(grid[lo - 1] - o.t));
    if (d <= 0.015) hit++;
  }
  return hit / strong.length;
}

function buildBeatGrid(e, G, bpm0, duration, onsets = [], bruteIn = null) {
  const period = 60 * FPS / bpm0;
  const bf = beatTrack(e, period);
  const bt = bf.map(frameTime);
  if (bt.length < 8) {
    const P = 60 / bpm0, beats = [];
    for (let t = 0; t < duration + P; t += P) beats.push(t);
    return { beats, constant: true, bpm: bpm0, q: 0, quality: {} };
  }
  // integer beat indices robust to skipped beats
  const P0 = 60 / bpm0;
  const ks = [0];
  for (let i = 1; i < bt.length; i++) ks.push(ks[i - 1] + Math.max(1, Math.round((bt[i] - bt[i - 1]) / P0)));

  // --- constant-tempo candidate: robust fit + fine search on period & phase
  const fit = robustLinearFit(ks, bt);
  let bestA = fit.a, bestP = fit.b, bestS = -Infinity;
  const kMin = ks[0], kMax = ks[ks.length - 1];
  const gridTimes = (a, p) => { const out = []; for (let k = kMin; k <= kMax; k++) out.push(a + p * k); return out; };
  for (let dp = -0.0025; dp <= 0.0025 + 1e-9; dp += 0.0001) {
    const p = fit.b * (1 + dp);
    const mid = (kMin + kMax) / 2;
    for (let da = -0.03; da <= 0.03 + 1e-9; da += 0.001) {
      // rotate around the middle of the song so period and phase are decoupled
      const a = fit.a + fit.b * mid - p * mid + da;
      const s = alignScore(G, gridTimes(a, p), true);
      if (s > bestS) { bestS = s; bestA = a; bestP = p; }
    }
  }
  // sub-millisecond polish
  for (let da = -0.001; da <= 0.001 + 1e-9; da += 0.0001) {
    const s = alignScore(G, gridTimes(bestA + da, bestP), true);
    if (s > bestS) { bestS = s; bestA = bestA + da; }
  }
  const globalScore = bestS;

  // --- locally smoothed candidate (tempo drift / live recordings)
  const local = bt.map((_, i) => {
    const lo = Math.max(0, i - 6), hi = Math.min(bt.length - 1, i + 6);
    const f = robustLinearFit(ks.slice(lo, hi + 1), bt.slice(lo, hi + 1));
    return f.a + f.b * ks[i];
  });
  // fill skipped beats
  const localFull = [];
  for (let i = 0; i < local.length; i++) {
    localFull.push(local[i]);
    if (i + 1 < local.length) {
      const steps = ks[i + 1] - ks[i];
      for (let s = 1; s < steps; s++) localFull.push(local[i] + (local[i + 1] - local[i]) * s / steps);
    }
  }
  // per-beat phase polish for local grid
  for (let i = 0; i < localFull.length; i++) {
    let best = localFull[i], bs = -Infinity;
    for (let d = -0.012; d <= 0.012 + 1e-9; d += 0.001) {
      const v = interp(G, timeFrame(localFull[i] + d)) - 0.02 * Math.abs(d) * 1000 * 0.05;
      if (v > bs) { bs = v; best = localFull[i] + d; }
    }
    localFull[i] = 0.5 * localFull[i] + 0.5 * best;
  }
  void globalScore;
  // candidates: tracker-derived constant grid, brute-force constant grid, locally adaptive grid
  const fitBeats = [];
  for (let k = Math.floor(-bestA / bestP) - 1; ; k++) {
    const t = bestA + bestP * k;
    if (t > duration + bestP) break;
    if (t >= -bestP) fitBeats.push(t);
  }
  const brute = bruteIn || globalGridSearch(G, bpm0, duration);
  const strong = [...onsets].sort((x, y) => y.s - x.s).slice(0, Math.max(12, Math.floor(onsets.length * 0.25)));
  const qFit = gridQuality(fitBeats, strong), qBrute = gridQuality(brute.beats, strong), qLocal = gridQuality(localFull, strong);
  const constBeats = qBrute >= qFit ? brute.beats : fitBeats;
  const qConst = Math.max(qBrute, qFit);
  const constant = qConst >= qLocal - 0.04;
  let beats;
  if (constant) {
    beats = constBeats;
    bestP = constBeats[1] - constBeats[0];
  } else {
    beats = localFull.slice();
    const p0 = beats[1] - beats[0], p1 = beats[beats.length - 1] - beats[beats.length - 2];
    while (beats[0] > -p0 + 1e-9 && beats[0] - p0 >= -p0) beats.unshift(beats[0] - p0);
    while (beats[beats.length - 1] < duration + p1) beats.push(beats[beats.length - 1] + p1);
  }
  const bpm = constant ? 60 / bestP : 60 / median(beats.slice(1).map((t, i) => t - beats[i]));
  return { beats, constant, bpm, q: constant ? qConst : qLocal, quality: { fit: qFit, brute: qBrute, local: qLocal } };
}

// ---------------------------------------------------------------- onsets

function pickOnsets(env, feat) {
  const n = env.length;
  const sm = new Float32Array(n);
  for (let i = 1; i < n - 1; i++) sm[i] = 0.25 * env[i - 1] + 0.5 * env[i] + 0.25 * env[i + 1];
  const avg = movingAverage(sm, Math.round(FPS * 0.09));
  const p90 = percentile(sm, 0.9) || 1;
  const delta = 0.05 * p90;
  const w = Math.round(FPS * 0.03);
  const onsets = [];
  let last = -1e9;
  for (let i = w; i < n - w; i++) {
    const v = sm[i];
    if (v < avg[i] + delta) continue;
    let isMax = true;
    for (let j = i - w; j <= i + w; j++) if (sm[j] > v || (sm[j] === v && j < i)) { isMax = false; break; }
    if (!isMax) continue;
    if (i - last < w) continue;
    last = i;
    const a = sm[i - 1], b = sm[i], c = sm[i + 1];
    const den = a - 2 * b + c;
    const off = den !== 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den)) : 0;
    const f = i + off;
    // band features: max within ±2 frames
    let lo = 0, mi = 0, hi = 0;
    for (let j = i - 2; j <= i + 2; j++) { lo = Math.max(lo, feat.low[j]); mi = Math.max(mi, feat.mid[j]); hi = Math.max(hi, feat.high[j]); }
    onsets.push({ t: frameTime(f), s: (v - 0.6 * avg[i]) / p90, lo, mi, hi, c: feat.cen[i], f: i });
  }
  return onsets;
}

// ---------------------------------------------------------------- grid snapping

function buildCandidates(beats, onsets, G, useOnsetTime) {
  const cands = [];
  // decide per beat: binary (16ths) or triplet subdivision
  const nb = beats.length;
  const trip = new Uint8Array(nb);
  for (let k = 0; k + 1 < nb; k++) {
    const t0 = beats[k], P = beats[k + 1] - t0;
    const g = (fr) => interp(G, timeFrame(t0 + P * fr));
    const bin = Math.max(g(0.5), (g(0.25) + g(0.75)) / 2);
    const tri = (g(1 / 3) + g(2 / 3)) / 2;
    const base = g(0) + 1e-6;
    trip[k] = tri > 1.6 * bin && tri > 0.1 * base ? 1 : 0;
  }
  // majority smoothing over 4-beat windows (swing is usually consistent)
  const tripS = new Uint8Array(nb);
  for (let k = 0; k < nb; k++) {
    let c = 0, m = 0;
    for (let j = k - 2; j <= k + 2; j++) if (j >= 0 && j < nb) { c += trip[j]; m++; }
    tripS[k] = c * 2 > m ? 1 : 0;
  }
  const map = new Map();
  const beatIdx = (t) => {
    let lo = 0, hi = nb - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (beats[mid] <= t) lo = mid; else hi = mid - 1; }
    return lo;
  };
  let snapped = 0, total = 0;
  for (const o of onsets) {
    total += o.s;
    const k = beatIdx(o.t);
    if (k + 1 >= nb) continue;
    const t0 = beats[k], P = beats[k + 1] - t0;
    const fracs = tripS[k] ? [0, 1 / 3, 2 / 3, 1] : [0, 0.25, 0.5, 0.75, 1];
    const sub = tripS[k] ? P / 3 : P / 4;
    let bestF = -1, bestD = Infinity;
    for (const fr of fracs) { const d = Math.abs(o.t - (t0 + P * fr)); if (d < bestD) { bestD = d; bestF = fr; } }
    const tol = Math.min(0.035, 0.3 * sub);
    if (bestD > tol) continue;
    snapped += o.s;
    let kk = k, fr = bestF;
    if (fr === 1) { kk = k + 1; fr = 0; }
    const key = kk * 100 + Math.round(fr * 12);
    const tg = fr === 0 ? beats[kk] : beats[kk] + (beats[kk + 1] - beats[kk]) * fr;
    // constant tempo: the fitted grid is more precise than any single onset; drifting tempo: trust the onset
    const t = useOnsetTime ? o.t : tg;
    const level = fr === 0 ? 0 : fr === 0.5 ? 1 : (fr === 0.25 || fr === 0.75) ? 2 : 3;
    const prev = map.get(key);
    if (!prev || prev.s < o.s) map.set(key, { t, s: o.s, lo: o.lo, mi: o.mi, hi: o.hi, c: o.c, beat: kk, level, err: o.t - tg });
  }
  for (const v of map.values()) cands.push(v);
  cands.sort((a, b) => a.t - b.t);
  return { cands, snapRatio: total > 0 ? snapped / total : 0, triplet: tripS };
}

// ---------------------------------------------------------------- main analysis

export function analyze(samples, opts = {}) {
  const prog = opts.onProgress || (() => {});
  const duration = samples.length / SR;
  prog(0.02, 'spectrum');
  const feat = computeFeatures(samples, prog);
  prog(0.55, 'tempo');
  const e = onsetStrengthHP(feat.env);
  const G = gaussianSmooth(feat.env, 1.5);
  const onsets = pickOnsets(feat.env, feat);
  const strong = [...onsets].sort((x, y) => y.s - x.s).slice(0, Math.max(12, Math.floor(onsets.length * 0.25)));
  const tempo = chooseTempo(G, estimateTempo(e), duration, strong);
  prog(0.65, 'beats');
  const grid = buildBeatGrid(e, G, tempo.bpm, duration, onsets, tempo.confident ? tempo.g : null);
  prog(0.8, 'onsets');
  // notes sit on the grid only when the grid demonstrably matches the music; otherwise on the real onsets
  const gridP = grid.beats.length > 1 ? (grid.beats[grid.beats.length - 1] - grid.beats[0]) / (grid.beats.length - 1) : 0.5;
  const gridReliable = grid.constant && tempo.confident && gridKappa(grid.q, gridP) >= 0.5;
  const { cands, snapRatio, triplet } = buildCandidates(grid.beats, onsets, G, !gridReliable);

  // downbeat phase: where kicks / strong onsets fall
  let bestPhase = 0, bestPS = -Infinity;
  for (let ph = 0; ph < 4; ph++) {
    let s = 0;
    for (let k = ph; k < grid.beats.length; k += 4) {
      const f = timeFrame(grid.beats[k]);
      s += interp(feat.low, f) * 1.5 + interp(G, f);
    }
    if (s > bestPS) { bestPS = s; bestPhase = ph; }
  }

  // loudness curve for visuals + hold detection (20 fps)
  const step = Math.round(FPS / 20);
  const energy = [];
  let emax = 1e-9;
  for (let f = 0; f < feat.nFrames; f += step) {
    let s = 0, c = 0;
    for (let j = f; j < Math.min(feat.nFrames, f + step); j++) { s += feat.rms[j]; c++; }
    const v = s / c; energy.push(v); if (v > emax) emax = v;
  }
  const energyN = energy.map(v => Math.round((v / emax) * 1000) / 1000);

  // unsnapped onsets are kept as a fallback for rubato / free-tempo tracks
  const loose = onsets.map(o => ({ t: o.t, s: o.s, lo: o.lo, mi: o.mi, hi: o.hi, c: o.c, level: 1, beat: -1 }));

  prog(1, 'done');
  const r3 = (v) => Math.round(v * 10000) / 10000;
  return {
    version: ANALYZER_VERSION,
    duration,
    bpm: Math.round(grid.bpm * 100) / 100,
    constantTempo: grid.constant,
    gridQuality: { ...grid.quality, chosen: grid.q, tempoCandidateQ: tempo.q },
    gridReliable,
    beats: grid.beats.map(r3),
    downbeat: bestPhase,
    snapRatio,
    triplet: Array.from(triplet).join(''),
    energy: energyN,
    energyRate: 20,
    cands: cands.map(c => ({ t: r3(c.t), s: r3(c.s), lo: r3(c.lo), mi: r3(c.mi), hi: r3(c.hi), c: r3(c.c), b: c.beat, l: c.level })),
    loose: loose.map(c => ({ t: r3(c.t), s: r3(c.s), lo: r3(c.lo), mi: r3(c.mi), hi: r3(c.hi), c: r3(c.c), b: -1, l: 1 })),
  };
}

// ---------------------------------------------------------------- chart generation

// Ranked definitions of the three levels. Practice mode may override the `LEVEL_DEFAULTS` keys.
// 2026-10-06 retune from playtest feedback: NORMAL (3 keys) was too easy and HARD (5 keys) too hard.
//   NORMAL  1.6 → 2.3 nps, tighter gaps, short 8th-note runs walk across neighbouring lanes, and a
//           few two-key chords on strong beats.
//   HARD    4.2 → 3.4 nps, wider gaps, fewer chords and slides.
// 2026-12 playtest: "3 keys is too easy, 5 keys too hard" again, this time about the jump between the
//   two, so a 4-key level sits in between and takes the NORMAL name (3 keys becomes EASY). Its id is 4
//   because ids are what saves, leaderboards and story clears are keyed by: 1/2/3 keep meaning 3/5/7
//   keys. Everything that lists levels goes through LEVEL_ORDER; players see LV.1-4 (levelNo).
export const LEVELS = {
  1: { name: 'EASY', lanes: 3, nps: 2.3, minGap: 0.21, chordPct: 0.05, maxChord: 2, jackGap: 0.42, streamGap: 0.2, holdPct: 0.14, holdOverlap: false, fill: false, maxHolds: 1, slidePct: 0 },
  2: { name: 'HARD', lanes: 5, nps: 3.4, minGap: 0.15, chordPct: 0.08, maxChord: 2, jackGap: 0.28, streamGap: 0.17, holdPct: 0.1, holdOverlap: true, fill: false, maxHolds: 1, slidePct: 0.3 },
  3: { name: 'VIRTUOSO', lanes: 7, nps: 8.0, minGap: 0.07, chordPct: 0.22, maxChord: 3, jackGap: 0.14, streamGap: 0.135, holdPct: 0.1, holdOverlap: true, fill: true, maxHolds: 2, slidePct: 0.65 },
  4: { name: 'NORMAL', lanes: 4, nps: 2.9, minGap: 0.18, chordPct: 0.07, maxChord: 2, jackGap: 0.34, streamGap: 0.185, holdPct: 0.06, holdOverlap: true, holdSpread: true, fill: false, maxHolds: 1, slidePct: 0.15 },
};
export const LEVEL_ORDER = [1, 4, 2, 3]; // easiest first
export const levelNo = (level) => LEVEL_ORDER.indexOf(Number(level)) + 1; // the "LV.n" players see
// overall-ranking weight of a best score (server.py and the Android shell use the same table)
export const LEVEL_WEIGHT = { 1: 1, 4: 1.125, 2: 1.25, 3: 1.5 };

export const LEVEL_DEFAULTS = {
  1: { density: 100, chords: true, holds: true, slides: false, sixteenths: false, judge: 'normal' },
  2: { density: 100, chords: true, holds: true, slides: true, sixteenths: true, judge: 'normal' },
  3: { density: 100, chords: true, holds: true, slides: true, sixteenths: true, judge: 'normal' },
  4: { density: 100, chords: true, holds: true, slides: true, sixteenths: true, judge: 'normal' },
};

const METRIC = [1.0, 0.72, 0.5, 0.55]; // beat, 8th, 16th, triplet

export function generateChart(an, level, custom = {}) {
  const P = LEVELS[level];
  const opt = { ...LEVEL_DEFAULTS[level], ...custom };
  const K = P.lanes;
  const density = Math.max(0.25, Math.min(2.5, (opt.density || 100) / 100));
  const maxSub = opt.sixteenths ? 3 : 1;
  const beats = an.beats;
  const beatLen = 60 / an.bpm;
  const E = an.energy, rate = an.energyRate;
  const eAt = (t) => E[Math.max(0, Math.min(E.length - 1, Math.round(t * rate)))] || 0;
  const rng = mulberry32(Math.round(an.duration * 1000) + level * 7919);

  const useLoose = an.snapRatio < 0.45;
  // Trim faint fade-out / reverb tails at the very end so phantom notes never drop in near-silence
  let tailCut = an.duration;
  if (E && E.length > rate * 2) {
    const active = E.filter(v => v > 0.03).sort((a, b) => a - b);
    const med = active.length ? active[Math.floor(active.length * 0.5)] : 0.2;
    const tailThr = Math.max(0.08, Math.min(0.16, med * 0.28));
    let lastAudible = E.length - 1;
    while (lastAudible > 0) {
      let mx = 0;
      for (let j = Math.max(0, lastAudible - 6); j <= lastAudible; j++) if (E[j] > mx) mx = E[j];
      if (mx >= tailThr) break;
      lastAudible--;
    }
    const cut = (lastAudible + 4) / rate;
    if (cut > an.duration * 0.5) tailCut = cut;
  }
  const rawPool = ((useLoose ? an.loose : an.cands) || []).filter(c => c.t <= tailCut);
  let pool = rawPool.filter(c => c.l <= maxSub);
  if (!pool.length) pool = rawPool.length ? rawPool.slice() : ((an.loose || an.cands || []).filter(c => c.t <= tailCut));
  if (!pool.length) pool = (an.loose || an.cands || []).slice();
  if (!pool.length) return { notes: [], lanes: K, level, nps: 0, rating: 0 };
  const p90 = percentile(pool.map(c => c.s), 0.9) || 1;
  pool = pool.filter(c => c.s >= 0.1 * p90);
  if (!pool.length) pool = rawPool.slice();

  // Rescue long passages where all musical notes sit on finer subdivisions (e.g. triplets on NORMAL)
  if (rawPool.length > pool.length) {
    const rescued = [];
    const checkGap = (tA, tB) => {
      if (tB - tA <= 2.5) return;
      for (const c of rawPool) {
        if (c.t > tA + 0.35 && c.t < tB - 0.35 && c.s >= 0.08 * p90) rescued.push(c);
      }
    };
    checkGap(rawPool[0].t - 0.5, pool[0].t);
    for (let i = 1; i < pool.length; i++) checkGap(pool[i - 1].t, pool[i].t);
    checkGap(pool[pool.length - 1].t, rawPool[rawPool.length - 1].t + 0.5);
    if (rescued.length) {
      pool = pool.concat(rescued).sort((a, b) => a.t - b.t);
    }
  }

  // INSANE: fill loud sections with continuous 16th (or 32nd at slow tempi) streams
  if (P.fill && opt.sixteenths && !useLoose) {
    const slow = beatLen / 4 > 0.13;
    const trip = an.triplet || '';
    const have = pool.map(c => c.t);
    const near = (t, tol) => {
      let lo = 0, hi = have.length - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (have[m] < t) lo = m + 1; else hi = m; }
      return Math.abs(have[lo] - t) < tol || (lo > 0 && Math.abs(have[lo - 1] - t) < tol);
    };
    const eMax = Math.max(...E);
    const extra = [];
    for (let k = 0; k + 1 < beats.length; k++) {
      const t0 = beats[k], len = beats[k + 1] - t0;
      if (t0 < pool[0].t || t0 > pool[pool.length - 1].t) continue;
      if (eAt(t0 + len / 2) < 0.58 * eMax) continue;
      const div = trip[k] === '1' ? (slow ? 6 : 3) : (slow ? 8 : 4);
      for (let s = 1; s < div; s++) {
        const t = t0 + len * s / div;
        if (near(t, len / div * 0.4)) continue;
        extra.push({ t, s: 0.16 * p90, lo: 0, mi: 0.5, hi: 0.5, c: (s % 4) / 4, b: k, l: trip[k] === '1' ? 3 : 2, fill: true });
      }
    }
    pool = pool.concat(extra).sort((a, b) => a.t - b.t);
  }

  // score = strength × metrical weight, compressed by local loudness so quiet parts still get notes
  const localLevel = pool.map((c, i) => {
    let s = 0, m = 0;
    for (let j = i; j >= 0 && c.t - pool[j].t < 3; j--) { s += pool[j].s; m++; }
    for (let j = i + 1; j < pool.length && pool[j].t - c.t < 3; j++) { s += pool[j].s; m++; }
    return s / m;
  });
  const downbeat = an.downbeat || 0;
  const scored = pool.map((c, i) => {
    let w = METRIC[c.l] ?? 0.5;
    if (c.l === 0 && c.b >= 0 && (c.b - downbeat) % 4 === 0) w *= 1.08;
    return { ...c, sc: (c.s / Math.pow(localLevel[i] + 1e-6, 0.55)) * w };
  });

  const span = Math.max(1, pool[pool.length - 1].t - pool[0].t);
  const target = Math.round(P.nps * density * span / (1 + P.chordPct * 1.2));
  const minGap = P.minGap / Math.sqrt(density);

  // greedy selection by score, respecting the minimum gap
  const order = scored.map((_, i) => i).sort((a, b) => scored[b].sc - scored[a].sc);
  const chosenT = [], chosen = [];
  const insertAt = (t) => { let lo = 0, hi = chosenT.length; while (lo < hi) { const m = (lo + hi) >> 1; if (chosenT[m] < t) lo = m + 1; else hi = m; } return lo; };
  for (const i of order) {
    if (chosen.length >= target) break;
    const c = scored[i];
    const pos = insertAt(c.t);
    if (pos > 0 && c.t - chosenT[pos - 1] < minGap * 0.92) continue;
    if (pos < chosenT.length && chosenT[pos] - c.t < minGap * 0.92) continue;
    chosenT.splice(pos, 0, c.t);
    chosen.splice(pos, 0, c);
  }

  // Gap-rescue pass: prevent quieter sections from being completely starved by global target cap
  const maxAllowedGap = Math.max(2.6, Math.min(4.0, beatLen * 5));
  for (let pass = 0; pass < 8; pass++) {
    let added = false;
    const gaps = [];
    if (chosenT.length) {
      if (chosenT[0] - scored[0].t > maxAllowedGap) gaps.push([scored[0].t - 0.01, chosenT[0]]);
      for (let i = 1; i < chosenT.length; i++) {
        if (chosenT[i] - chosenT[i - 1] > maxAllowedGap) gaps.push([chosenT[i - 1], chosenT[i]]);
      }
      if (scored[scored.length - 1].t - chosenT[chosenT.length - 1] > maxAllowedGap) {
        gaps.push([chosenT[chosenT.length - 1], scored[scored.length - 1].t + 0.01]);
      }
    }
    if (!gaps.length) break;
    for (const [gA, gB] of gaps) {
      let best = null;
      for (const c of scored) {
        if (c.t <= gA + Math.max(minGap, 0.45) || c.t >= gB - Math.max(minGap, 0.45)) continue;
        if (!best || c.sc > best.sc) best = c;
      }
      if (best) {
        const pos = insertAt(best.t);
        if ((pos === 0 || best.t - chosenT[pos - 1] >= minGap * 0.92) &&
            (pos === chosenT.length || chosenT[pos] - best.t >= minGap * 0.92)) {
          chosenT.splice(pos, 0, best.t);
          chosen.splice(pos, 0, best);
          added = true;
        }
      }
    }
    if (!added) break;
  }

  // chord sizes
  const size = new Array(chosen.length).fill(1);
  if (opt.chords && P.maxChord > 1) {
    const eligible = chosen.map((_, i) => i).filter(i => !chosen[i].fill && chosen[i].l <= (level === 3 ? 2 : 1));
    const key = (c) => c.s * (0.6 + Math.min(c.lo, c.hi) + (c.l === 0 ? 0.4 : 0));
    eligible.sort((a, b) => key(chosen[b]) - key(chosen[a]));
    const nChord = Math.round(chosen.length * P.chordPct * Math.min(1.6, density));
    const picked = eligible.slice(0, nChord);
    picked.forEach((i, r) => { size[i] = P.maxChord >= 3 && r < picked.length * 0.3 ? 3 : 2; });
  }

  // holds (decided before lanes so lanes can be blocked while held)
  const holdLen = new Array(chosen.length).fill(0);
  if (opt.holds) {
    const maxHolds = Math.round(chosen.length * P.holdPct);
    const cand = chosen.map((c, i) => i).filter(i => chosen[i].l <= 1 && size[i] === 1 && !chosen[i].fill);
    cand.sort((a, b) => chosen[a].t - chosen[b].t);
    let n = 0, lastEnd = -9;
    // holdSpread: keep long notes coming through the whole piece instead of spending the budget on the
    // first eligible ones (the older levels keep their order: their charts have leaderboards)
    const holdGap = P.holdSpread && maxHolds > 0 ? Math.max(beatLen, tailCut / maxHolds * 0.6) : beatLen;
    for (const i of cand) {
      if (n >= maxHolds) break;
      const c = chosen[i];
      if (c.t < lastEnd + holdGap) continue;
      const nextT = i + 1 < chosen.length ? chosen[i + 1].t : an.duration;
      const peak = Math.max(eAt(c.t), eAt(c.t + 0.05), eAt(c.t + 0.1));
      if (peak < 0.08) continue;
      let end = c.t + 0.15;
      const hardLimit = Math.min(tailCut + 0.25, P.holdOverlap ? c.t + 4 * beatLen : nextT - Math.max(0.5 * beatLen, 0.18));
      while (end < hardLimit && eAt(end) >= 0.55 * peak) end += 0.05;
      end = Math.min(end, hardLimit);
      const endG = snapToGrid(beats, end, 2);
      const minLen = (P.holdOverlap ? 1 : 1.5) * beatLen * 0.95;
      if (endG - c.t < minLen) continue;
      // a hold that is 'free' (nothing else to do) is only interesting on EASY
      if (P.holdOverlap && rng() < 0.35) continue;
      holdLen[i] = Math.round((endG - c.t) * 10000) / 10000;
      lastEnd = endG; n++;
    }
  }

  // lanes
  const notes = [];
  const busyUntil = new Array(K).fill(-9);   // lane occupied by a hold
  const lastHit = new Array(K).fill(-9);
  let prevLane = -1, prevT = -9, dir = 1, same = 0;
  const cs = chosen.map(c => c.c);
  const free = (l, t) => busyUntil[l] < t - 0.02;
  const nearestFree = (l, t, avoid) => {
    for (let d = 0; d < K; d++) {
      for (const s of d === 0 ? [0] : [d, -d]) {
        const x = l + s;
        if (x >= 0 && x < K && free(x, t) && !(avoid && avoid.has(x)) && t - lastHit[x] >= Math.min(P.jackGap, 0.1)) return x;
      }
    }
    for (let x = 0; x < K; x++) if (free(x, t) && !(avoid && avoid.has(x))) return x;
    return -1;
  };
  for (let i = 0; i < chosen.length; i++) {
    const c = chosen[i];
    const lo = Math.max(0, i - 10), hi = Math.min(chosen.length, i + 11);
    let below = 0, cnt = 0;
    for (let j = lo; j < hi; j++) { if (j === i) continue; cnt++; if (cs[j] < cs[i]) below++; else if (cs[j] === cs[i]) below += 0.5; }
    let lane = Math.min(K - 1, Math.floor((cnt ? below / cnt : 0.5) * K));
    const gap = c.t - prevT;
    if (prevLane >= 0 && gap < P.streamGap) {
      const dc = cs[i] - cs[i - 1];
      if (Math.abs(dc) > 0.015) dir = dc > 0 ? 1 : -1;
      else if (rng() < 0.18) dir = -dir;
      const step = K >= 7 && rng() < 0.35 ? 2 : 1;
      lane = prevLane + dir * step;
      if (lane < 0 || lane >= K) { dir = -dir; lane = prevLane + dir * step; }
      lane = Math.max(0, Math.min(K - 1, lane));
    } else if (c.t - lastHit[lane] < P.jackGap) {
      const alt = cs[i] >= (cs[i - 1] ?? 0.5) ? 1 : -1;
      lane = lane + alt;
      if (lane < 0 || lane >= K) lane -= 2 * alt;
    }
    if (lane === prevLane) same++; else same = 0;
    if (same >= (level === 3 ? 3 : 2)) { lane = (lane + 1 + Math.floor(rng() * (K - 1))) % K; same = 0; }
    lane = nearestFree(lane, c.t);
    if (lane < 0) continue;
    const used = new Set([lane]);
    const d = holdLen[i];
    // Slide hold: a long note that moves to a neighbouring lane half-way. It is stored as two linked
    // holds (slideTo / slideFrom) that meet at the same instant, so judging needs no special case:
    // release (or keep) the first lane, be on the second lane at the hand-over time.
    let slid = false;
    if (d > 0 && opt.slides && P.slidePct > 0 && d >= 1.9 * beatLen && rng() < P.slidePct) {
      const end = c.t + d;
      const tShift = Math.round(snapToGrid(beats, c.t + d / 2 + 1e-4, 2) * 10000) / 10000;
      if (tShift - c.t >= 0.9 * beatLen && end - tShift >= 0.9 * beatLen) {
        const dirs = rng() < 0.5 ? [1, -1] : [-1, 1];
        const steps = K >= 7 && rng() < 0.3 ? [2, 1] : [1];
        let lane2 = -1;
        for (const st of steps) { for (const dr of dirs) { const x = lane + dr * st; if (lane2 < 0 && x >= 0 && x < K && free(x, c.t) && c.t - lastHit[x] >= 0.1) lane2 = x; } }
        if (lane2 >= 0) {
          notes.push({ t: c.t, lane, d: Math.round((tShift - c.t) * 10000) / 10000, slideTo: lane2 });
          notes.push({ t: tShift, lane: lane2, d: Math.round((end - tShift) * 10000) / 10000, slideFrom: lane });
          busyUntil[lane] = tShift;
          busyUntil[lane2] = end; // reserved from now on, so nothing else lands in the target lane
          lastHit[lane] = c.t; lastHit[lane2] = tShift;
          used.add(lane2);
          slid = true;
        }
      }
    }
    if (!slid) {
      notes.push({ t: c.t, lane, d });
      lastHit[lane] = c.t;
      if (d > 0) busyUntil[lane] = c.t + d;
    }
    // extra chord notes: spread to the other hand first
    for (let s = 1; s < size[i]; s++) {
      let want = s === 1 ? K - 1 - lane : Math.floor(rng() * K);
      if (want === lane) want = lane + (lane < K / 2 ? 2 : -2);
      const l2 = nearestFree(Math.max(0, Math.min(K - 1, want)), c.t, used);
      if (l2 < 0) break;
      used.add(l2);
      notes.push({ t: c.t, lane: l2, d: 0 });
      lastHit[l2] = c.t;
    }
    prevLane = lane; prevT = c.t;
  }
  notes.sort((a, b) => a.t - b.t || a.lane - b.lane);

  const nps = notes.length / span;
  const chordRate = size.filter(s => s > 1).length / Math.max(1, chosen.length);
  const rating = Math.max(1, Math.min(30, Math.round(nps * 1.45 + chordRate * 8 + (K - 3) * 0.8)));
  return { notes, lanes: K, level, nps: Math.round(nps * 100) / 100, rating, loose: useLoose };
}

function snapToGrid(beats, t, div) {
  let lo = 0, hi = beats.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (beats[m] <= t) lo = m; else hi = m - 1; }
  if (lo + 1 >= beats.length) return t;
  const t0 = beats[lo], P = beats[lo + 1] - t0;
  return t0 + Math.floor(((t - t0) / P) * div) / div * P;
}
export const _internals = { globalGridSearch, gridQuality, pickOnsets, computeFeatures, gaussianSmooth, onsetStrengthHP, estimateTempo };
