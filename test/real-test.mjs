// Sync quality on real recordings (no ground truth): how tightly do strong raw onsets sit on the beat grid?
import fs from 'fs';
import { analyze, generateChart } from '../public/js/analyzer.js';
const dir = process.argv[2];
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.wav')).sort()) {
  const b = fs.readFileSync(`${dir}/${f}`);
  const dataAt = b.indexOf('data') + 8;
  const n = (b.length - dataAt) >> 1;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = b.readInt16LE(dataAt + i * 2) / 32768;
  const t0 = performance.now();
  const an = analyze(x);
  const ms = performance.now() - t0;
  // 16th grid
  const grid = [];
  for (let k = 0; k + 1 < an.beats.length; k++) for (let s = 0; s < 4; s++) grid.push(an.beats[k] + (an.beats[k + 1] - an.beats[k]) * s / 4);
  const near = (t) => { let lo = 0, hi = grid.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (grid[m] < t) lo = m + 1; else hi = m; } let d = grid[lo] - t; if (lo > 0 && Math.abs(grid[lo - 1] - t) < Math.abs(d)) d = grid[lo - 1] - t; return d; };
  const strong = [...an.loose].sort((a, b) => b.s - a.s).slice(0, Math.max(10, Math.floor(an.loose.length * 0.25)));
  const d = strong.map(o => (o.t - (o.t + near(o.t))) * -1000).map(v => -v);
  const errs = strong.map(o => -near(o.t) * 1000);
  const abs = errs.map(Math.abs).sort((a, b) => a - b);
  const mean = errs.reduce((a, b) => a + b, 0) / errs.length;
  const within15 = abs.filter(v => v <= 15).length / abs.length;
  const charts = [1, 2, 3].map(l => generateChart(an, l));
  console.log(`${f.padEnd(11)} ${an.duration.toFixed(0).padStart(4)}s  ${String(an.bpm).padStart(7)} BPM ${an.constantTempo ? "const" : "var  "} ${an.gridReliable ? "grid " : "onset"} snap ${an.snapRatio.toFixed(2)}  strong-onset→grid: median ${abs[abs.length >> 1].toFixed(1)}ms mean ${mean.toFixed(1)}ms ≤15ms ${(within15 * 100).toFixed(0)}%  notes ${charts.map(c => `${c.notes.length}(${c.nps})`).join(' / ')}  ${ms.toFixed(0)}ms`);
  void d;
}
