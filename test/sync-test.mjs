// Measures beat-grid and chart timing accuracy against synthetic ground truth.
//   node test/sync-test.mjs            → report
//   node test/sync-test.mjs --bias     → also print the measured raw onset bias
import { analyze, generateChart, setOnsetBias } from '../public/js/analyzer.js';
import { synthTrack } from './synth.mjs';

const CASES = [
  { name: 'pop 128', bpm: 128, firstBeat: 0.43 },
  { name: 'ballad 76', bpm: 76, firstBeat: 1.1, seed: 2 },
  { name: 'swing 96', bpm: 96, firstBeat: 0.2, swing: true, seed: 3 },
  { name: 'dnb 174', bpm: 174, firstBeat: 0.61, style: 'dnb', seed: 4 },
  { name: 'odd 141.7', bpm: 141.7, firstBeat: 0.05, seed: 5 },
  { name: 'drift 118→124', bpm: 118, drift: 6, firstBeat: 0.3, seed: 6 },
  { name: 'noisy 100', bpm: 100, firstBeat: 0.9, seed: 7, noise: 0.08 },
];

const args = process.argv.slice(2);
if (args.includes('--bias')) setOnsetBias(0);
const biasArg = args.find(a => a.startsWith('--set-bias='));
if (biasArg) setOnsetBias(parseFloat(biasArg.split('=')[1]));

const nearest = (arr, t) => {
  let lo = 0, hi = arr.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < t) lo = m + 1; else hi = m; }
  let best = arr[lo];
  if (lo > 0 && Math.abs(arr[lo - 1] - t) < Math.abs(best - t)) best = arr[lo - 1];
  return best;
};

let allOk = true;
const rawErrs = [];
for (const c of CASES) {
  const tr = synthTrack({ duration: 60, ...c });
  const t0 = performance.now();
  const an = analyze(tr.samples);
  const ms = performance.now() - t0;
  const trueBeats = tr.beats;
  const onT = tr.onsets.map(o => o.t);

  // tempo (allow octave equivalents)
  const ratio = an.bpm / (c.bpm + (c.drift || 0) / 2);
  const octave = [0.5, 1, 2].find(r => Math.abs(ratio / r - 1) < 0.015);
  // beat grid error: for every detected beat inside the track, distance to nearest true beat/half-beat
  const halfBeats = [];
  for (let i = 0; i < trueBeats.length; i++) { halfBeats.push(trueBeats[i]); if (i + 1 < trueBeats.length) halfBeats.push((trueBeats[i] + trueBeats[i + 1]) / 2); }
  const refGrid = octave === 0.5 ? trueBeats.filter((_, i) => i % 1 === 0) : halfBeats;
  const gridErr = an.beats.filter(t => t > 1 && t < 58).map(t => (t - nearest(refGrid, t)) * 1000);
  const meanAbs = (a) => a.reduce((s, v) => s + Math.abs(v), 0) / Math.max(1, a.length);
  const mean = (a) => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);

  // candidates vs true onsets
  const candErr = an.cands.map(k => (k.t - nearest(onT, k.t)) * 1000);
  const good = candErr.filter(e => Math.abs(e) < 20).length / Math.max(1, candErr.length);

  // raw onsets bias (loose onsets are unsnapped)
  const looseErr = an.loose.map(k => (k.t - nearest(onT, k.t)) * 1000).filter(e => Math.abs(e) < 40);
  rawErrs.push(...looseErr);

  const charts = [1, 2, 3].map(l => generateChart(an, l));
  const chartErr = charts.map(ch => {
    // every note must sit on a true onset or (INSANE stream fill) on the true 16th/32nd grid
    const fine = [];
    for (let i = 0; i + 1 < trueBeats.length; i++) for (let s = 0; s < 24; s++) if (s % 3 === 0 || s % 4 === 0) fine.push(trueBeats[i] + (trueBeats[i + 1] - trueBeats[i]) * s / 24);
    const e = ch.notes.map(n => { const a = n.t - nearest(onT, n.t), b = n.t - nearest(fine, n.t); return (Math.abs(a) < Math.abs(b) ? a : b) * 1000; });
    const byT = new Map(); ch.notes.forEach(n => byT.set(n.t, (byT.get(n.t) || 0) + 1));
    const lanesUsed = new Array(ch.lanes).fill(0); ch.notes.forEach(n => lanesUsed[n.lane]++);
    let overlap = 0; const busy = new Array(ch.lanes).fill(-9);
    for (const n of ch.notes) { if (n.t < busy[n.lane] + 0.01) overlap++; if (n.d > 0) busy[n.lane] = n.t + n.d; }
    return { chords: [...byT.values()].filter(v => v > 1).length, lanesUsed: lanesUsed.join('/'), overlap, n: ch.notes.length, nps: ch.nps, lvl: ch.rating, max: Math.max(...e.map(Math.abs)), within10: e.filter(v => Math.abs(v) <= 10).length / Math.max(1, e.length), holds: ch.notes.filter(n => n.d > 0).length, slides: ch.notes.filter(n => n.slideTo !== undefined).length };
  });

  const ok = !!octave && meanAbs(gridErr) < 6 && chartErr.every(x => x.within10 > 0.97 && x.overlap === 0);
  if (!ok) allOk = false;
  console.log(`\n${ok ? 'PASS' : 'FAIL'}  ${c.name.padEnd(14)} detected ${an.bpm} BPM (${an.constantTempo ? 'const' : 'var'})  ${ms.toFixed(0)} ms`);
  console.log(`   grid err  mean ${mean(gridErr).toFixed(2)} ms  |abs| ${meanAbs(gridErr).toFixed(2)} ms  max ${Math.max(...gridErr.map(Math.abs)).toFixed(1)} ms`);
  console.log(`   cands ${an.cands.length}  within 20ms ${(good * 100).toFixed(1)}%  mean ${mean(candErr.filter(e => Math.abs(e) < 20)).toFixed(2)} ms   snapRatio ${an.snapRatio.toFixed(2)}`);
  chartErr.forEach((x, i) => console.log(`   L${i + 1}: ${x.n} notes  ${x.nps} nps  rating ${x.lvl}  holds ${x.holds}  slides ${x.slides}  chords ${x.chords}  lanes ${x.lanesUsed}  overlapErr ${x.overlap}  ≤10ms ${(x.within10 * 100).toFixed(1)}%  max ${x.max.toFixed(1)} ms`));
}
const rm = rawErrs.reduce((s, v) => s + v, 0) / rawErrs.length;
console.log(`\nraw onset bias (detected - true): mean ${rm.toFixed(2)} ms  median ${[...rawErrs].sort((a, b) => a - b)[rawErrs.length >> 1].toFixed(2)} ms`);
console.log(allOk ? '\nALL PASS' : '\nSOME FAILED');
process.exit(allOk ? 0 : 1);
