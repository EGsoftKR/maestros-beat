// Beat-aligned mobile song arrangement: trims the most dragging / quietest ~25% middle section
// on exact 4-beat measure boundaries with an equal-power AudioBuffer crossfade, keeping every
// song around 3/4 of its playable length (~1:20–2:00) with sample-accurate rhythm continuity.
import { getCtx } from './audio.js';

const r4 = (v) => Math.round(v * 10000) / 10000;

/**
 * Plans a single measure-aligned middle cut (~25% of audible duration) for songs >= 85 s.
 * Returns null if the song is already short or lacks a clean bar grid.
 */
export function planArrangement(an) {
  if (!an || an.arranged) return null;
  const E = an.energy || [];
  const rate = an.energyRate || 20;

  // Determine effective audible end (excluding faint reverb/silence tails)
  let effDur = an.duration || 0;
  if (E.length > rate * 2) {
    const active = E.filter(v => v > 0.03).sort((a, b) => a - b);
    const med = active.length ? active[Math.floor(active.length * 0.5)] : 0.2;
    const thr = Math.max(0.08, Math.min(0.16, med * 0.28));
    let lastAud = E.length - 1;
    while (lastAud > 0) {
      let mx = 0;
      for (let j = Math.max(0, lastAud - 6); j <= lastAud; j++) if (E[j] > mx) mx = E[j];
      if (mx >= thr) break;
      lastAud--;
    }
    const cutEnd = (lastAud + 4) / rate;
    if (cutEnd > effDur * 0.5) effDur = Math.min(effDur, cutEnd);
  }
  if (effDur < 85) return null; // already concise (< 1:25)

  const targetCut = effDur * 0.25;
  const beats = an.beats || [];
  const down = an.downbeat || 0;
  const bars = [];
  for (let k = down; k < beats.length; k += 4) {
    if (beats[k] <= effDur) bars.push({ k, t: beats[k] });
  }
  if (bars.length < 12) return null;

  const minStart = effDur * 0.28;
  const maxEnd = effDur * 0.86;
  const cands = an.cands || [];
  const eAvg = (t1, t2) => {
    const i1 = Math.max(0, Math.floor(t1 * rate));
    const i2 = Math.min(E.length - 1, Math.ceil(t2 * rate));
    let s = 0, c = 0;
    for (let i = i1; i <= i2; i++) { s += E[i]; c++; }
    return c ? s / c : 0;
  };
  const densOf = (t1, t2) => {
    let n = 0;
    for (let i = 0; i < cands.length; i++) {
      const t = cands[i].t;
      if (t >= t1 && t <= t2) n++;
    }
    return n / Math.max(1, t2 - t1);
  };

  let best = null;
  for (let i = 0; i < bars.length; i++) {
    if (bars[i].t < minStart) continue;
    for (let j = i + 2; j < bars.length; j++) {
      if (bars[j].t > maxEnd) break;
      const len = bars[j].t - bars[i].t;
      if (len < targetCut * 0.78 || len > targetCut * 1.22) continue;
      const en = eAvg(bars[i].t, bars[j].t);
      const dn = densOf(bars[i].t, bars[j].t);
      // Prefer similar loudness on both sides of the splice for an invisible musical transition
      const seam = Math.abs(eAvg(bars[i].t - 0.5, bars[i].t) - eAvg(bars[j].t, bars[j].t + 0.5));
      const lenPen = Math.abs(len - targetCut) / targetCut;
      const score = en * 2.2 + dn * 0.12 + seam * 0.8 + lenPen * 0.45;
      if (!best || score < best.score) {
        best = { start: bars[i].t, end: bars[j].t, k1: bars[i].k, k2: bars[j].k, score };
      }
    }
  }
  return best;
}

/**
 * Splices out [start, end] from an AudioBuffer with a smooth 110 ms equal-power crossfade
 * centered on the downbeat join so audio stays sample-accurate with the shifted analysis.
 */
export function spliceBuffer(buffer, start, end) {
  const sr = buffer.sampleRate;
  const s1 = Math.max(0, Math.min(buffer.length, Math.round(start * sr)));
  const s2 = Math.max(s1, Math.min(buffer.length, Math.round(end * sr)));
  const skip = s2 - s1;
  if (skip <= 0 || buffer.length - skip < sr) return { buffer, cutSec: 0 };

  const outLen = buffer.length - skip;
  const xf = Math.min(Math.round(0.055 * sr), s1, buffer.length - s2);
  const out = getCtx().createBuffer(buffer.numberOfChannels, outLen, sr);
  const halfPi = Math.PI * 0.5;
  const invSpan = xf > 0 ? 1 / (2 * xf) : 0;

  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const src = buffer.getChannelData(ch);
    const dst = out.getChannelData(ch);
    if (s1 - xf > 0) dst.set(src.subarray(0, s1 - xf), 0);
    for (let i = s1 - xf; i < s1 + xf; i++) {
      const u = (i - (s1 - xf)) * invSpan;
      dst[i] = src[i] * Math.cos(u * halfPi) + src[i + skip] * Math.sin(u * halfPi);
    }
    if (s1 + xf < outLen) dst.set(src.subarray(s2 + xf, buffer.length), s1 + xf);
  }
  return { buffer: out, cutSec: skip / sr };
}

/**
 * Shifts all timestamps in an analysis object to match spliceBuffer(buffer, start, end).
 */
export function spliceAnalysis(an, cut, cutSec) {
  const { start, end, k1, k2 } = cut;
  const dBeats = k2 - k1;
  const beats = [
    ...(an.beats || []).slice(0, k1),
    ...(an.beats || []).slice(k2).map(t => r4(t - cutSec)),
  ];
  const shiftItems = (arr) => {
    if (!arr) return [];
    const out = [];
    for (let i = 0; i < arr.length; i++) {
      const c = arr[i];
      if (c.t < start - 0.02) out.push(c);
      else if (c.t >= end - 0.02) {
        out.push({ ...c, t: r4(c.t - cutSec), b: c.b >= k2 ? c.b - dBeats : c.b });
      }
    }
    return out;
  };
  const rate = an.energyRate || 20;
  const E = an.energy || [];
  const e1 = Math.max(0, Math.min(E.length, Math.round(start * rate)));
  const e2 = Math.max(e1, Math.min(E.length, Math.round(end * rate)));
  const energy = E.slice(0, e1).concat(E.slice(e2));
  const triplet = typeof an.triplet === 'string' && an.triplet.length >= k2
    ? an.triplet.slice(0, k1) + an.triplet.slice(k2)
    : an.triplet;

  return {
    ...an,
    arranged: true,
    cut: { start: r4(start), end: r4(end), k1, k2 },
    duration: Math.max(1, r4((an.duration || 0) - cutSec)),
    beats,
    triplet,
    energy,
    cands: shiftItems(an.cands),
    loose: shiftItems(an.loose),
  };
}

/**
 * Applies the 3/4 mobile arrangement to (buffer, analysis) when applicable.
 */
export function arrangeSong(buffer, analysis) {
  const cut = planArrangement(analysis);
  if (!cut) return { buffer, analysis, cut: null };
  const { buffer: nextBuf, cutSec } = spliceBuffer(buffer, cut.start, cut.end);
  if (cutSec <= 0) return { buffer, analysis, cut: null };
  return {
    buffer: nextBuf,
    analysis: spliceAnalysis(analysis, cut, cutSec),
    cut: { start: cut.start, end: cut.end, k1: cut.k1, k2: cut.k2 },
  };
}
