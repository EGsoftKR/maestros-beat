// Synthesises test tracks with known beat/onset times.
import { mulberry32 } from '../public/js/analyzer.js';

export function synthTrack({ sr = 22050, duration = 60, bpm = 128, firstBeat = 0.43, swing = false, drift = 0, seed = 1, style = 'pop', noise = 0.02 }) {
  const n = Math.floor(sr * duration);
  const x = new Float32Array(n);
  const rng = mulberry32(seed);
  const onsets = []; // {t, kind}
  const beats = [];

  // beat times (optionally with linear tempo drift: bpm → bpm + drift over the track)
  let t = firstBeat, k = 0;
  while (t < duration - 0.5) {
    beats.push(t);
    const cur = bpm + drift * (t / duration);
    t += 60 / cur;
    k++;
  }

  const add = (t0, fn, len) => {
    const s0 = Math.round(t0 * sr), m = Math.round(len * sr);
    for (let i = 0; i < m && s0 + i < n; i++) if (s0 + i >= 0) x[s0 + i] += fn(i / sr);
  };
  const kick = (t0, g = 0.9) => {
    let ph = 0;
    const last = { v: 0 };
    add(t0, (tt) => { const f = 45 + 110 * Math.exp(-tt * 25); ph += 2 * Math.PI * f / sr; last.v = Math.sin(ph) * Math.exp(-tt * 9) * g; return last.v + (tt < 0.003 ? (rng() - 0.5) * 0.5 * g : 0); }, 0.35);
    onsets.push({ t: t0, kind: 'kick' });
  };
  const snare = (t0, g = 0.55) => {
    add(t0, (tt) => ((rng() * 2 - 1) * Math.exp(-tt * 22) + 0.5 * Math.sin(2 * Math.PI * 190 * tt) * Math.exp(-tt * 30)) * g, 0.25);
    onsets.push({ t: t0, kind: 'snare' });
  };
  const hat = (t0, g = 0.22) => {
    let prev = 0;
    add(t0, (tt) => { const w = rng() * 2 - 1; const h = w - prev; prev = w; return h * Math.exp(-tt * 70) * g; }, 0.08);
    onsets.push({ t: t0, kind: 'hat' });
  };
  const bassNote = (t0, freq, len, g = 0.28) => {
    let ph = 0, lp = 0;
    add(t0, (tt) => { ph += freq / sr; const saw = 2 * (ph % 1) - 1; lp += 0.12 * (saw - lp); const env = Math.min(1, tt / 0.004) * Math.exp(-tt * 3.5); return lp * env * g; }, len);
    onsets.push({ t: t0, kind: 'bass' });
  };

  const bassLine = [55, 55, 65.4, 73.4, 49, 49, 58.3, 65.4];
  for (let b = 0; b < beats.length; b++) {
    const t0 = beats[b];
    const P = (b + 1 < beats.length ? beats[b + 1] : t0 + 60 / bpm) - t0;
    const inBar = b % 4;
    if (style === 'dnb') {
      if (inBar === 0 || (inBar === 2 && b % 8 === 2)) kick(t0);
      if (inBar === 1 || inBar === 3) snare(t0);
      hat(t0); hat(t0 + P / 2);
      if (b % 2 === 0) hat(t0 + P * 0.75, 0.14);
    } else if (swing) {
      kick(t0);
      if (inBar === 1 || inBar === 3) snare(t0);
      hat(t0, 0.2); hat(t0 + P * 2 / 3, 0.16);
      if (inBar === 3) kick(t0 + P * 2 / 3, 0.6);
    } else {
      kick(t0);
      if (inBar === 1 || inBar === 3) snare(t0);
      hat(t0 + P / 2);
      if (inBar === 2) { hat(t0 + P / 4, 0.12); hat(t0 + P * 3 / 4, 0.12); }
      bassNote(t0 + P / 2, bassLine[(b >> 1) % 8] * 2, P * 0.45);
    }
    if (b % 2 === 0 && style !== 'dnb') bassNote(t0, bassLine[(b >> 1) % 8], P * 0.9);
  }

  // sustained pad + noise floor (makes the envelope realistically noisy)
  const chords = [[220, 277, 330], [196, 247, 294], [175, 220, 262], [196, 247, 294]];
  for (let i = 0; i < n; i++) {
    const tt = i / sr;
    const bar = Math.floor(tt / (240 / bpm)) % 4;
    let v = 0;
    for (const f of chords[bar]) v += Math.sin(2 * Math.PI * f * tt + f);
    x[i] += v * 0.035 + (rng() * 2 - 1) * noise;
  }
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(x[i]));
  for (let i = 0; i < n; i++) x[i] /= peak * 1.05;
  onsets.sort((a, b) => a.t - b.t);
  // merge onsets closer than 5 ms (kick+bass on the same beat)
  const merged = [];
  for (const o of onsets) if (!merged.length || o.t - merged[merged.length - 1].t > 0.005) merged.push(o);
  return { samples: x, beats, onsets: merged, sr };
}

export function writeWav(path, samples, sr, fs) {
  const n = samples.length, buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  fs.writeFileSync(path, buf);
}
