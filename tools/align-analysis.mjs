// Aligns a score song's analysis (note times from the MIDI) with the audio that was actually
// rendered from it. The SoundFont attack, the synth and the AAC round trip put the audible onset a
// few milliseconds after the MIDI note-on; recordings are charted at their detected onsets, so score
// songs get the same treatment: measure the median (audio onset − MIDI note) lag with the game's own
// onset detector and shift beats and candidates by it. tools/render-midi.mjs runs this after every
// render; run it directly to re-align songs that are already shipped:
//   node tools/align-analysis.mjs                 # every catalog song that has an analysis file
//   node tools/align-analysis.mjs a5e2_bach_bwv650 [--dry]
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { _internals, SR } from '../public/js/analyzer.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIN_MATCHES = 20;

// median lag in ms of strong analysis onsets against the onsets the analyzer hears in the file
export function measureLag(m4a, an) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', m4a, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  const x = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  const feat = _internals.computeFeatures(x, () => {});
  const heard = _internals.pickOnsets(feat.env, feat).map(o => o.t).sort((a, b) => a - b);
  const strong = an.cands.filter(c => c.s >= 0.7).map(c => c.t);
  const d = [];
  for (const t of strong) {
    let lo = 0, hi = heard.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (heard[m] < t) lo = m + 1; else hi = m; }
    let best = heard[lo];
    if (lo > 0 && Math.abs(heard[lo - 1] - t) < Math.abs(best - t)) best = heard[lo - 1];
    if (best !== undefined && Math.abs(best - t) < 0.06) d.push((best - t) * 1000);
  }
  d.sort((a, b) => a - b);
  return { lagMs: d.length ? Math.round(d[d.length >> 1] * 10) / 10 : 0, matched: d.length, strong: strong.length };
}

// shifts every timed field by `lagMs`; the total shift is kept in an.audioLag so re-runs stay idempotent
export function alignAnalysis(an, lagMs) {
  const s = lagMs / 1000, r3 = (v) => Math.round(v * 10000) / 10000;
  an.beats = an.beats.map(t => r3(t + s));
  for (const c of an.cands) c.t = r3(c.t + s);
  for (const c of an.loose) c.t = r3(c.t + s);
  an.audioLag = Math.round(((an.audioLag || 0) + lagMs) * 10) / 10;
  return an;
}

// measure + shift + write, unless the residual is below 2 ms or too few onsets matched
export function alignFile(m4a, jsonPath, { dry = false } = {}) {
  const an = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const m = measureLag(m4a, an);
  // audioLagManual: set by hand where this detector is fooled (organ: the slow pipe attack reads as an
  // onset before the note), checked against an independent detector; leave those alone
  const apply = !an.audioLagManual && m.matched >= MIN_MATCHES && Math.abs(m.lagMs) >= 2;
  if (apply && !dry) fs.writeFileSync(jsonPath, JSON.stringify(alignAnalysis(an, m.lagMs)));
  return { ...m, applied: apply && !dry, totalLag: apply ? Math.round(((an.audioLag || 0) + (dry ? m.lagMs : 0)) * 10) / 10 : an.audioLag || 0 };
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const dry = args.includes('--dry');
  const only = args.filter(a => !a.startsWith('--'));
  const dir = path.join(root, 'public', 'songs');
  const { songs } = JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'), 'utf8'));
  for (const s of songs) {
    if (!s.analysis) continue;
    if (only.length && !only.some(o => s.file.startsWith(o))) continue;
    const r = alignFile(path.join(dir, s.file), path.join(dir, s.analysis), { dry });
    console.log(`${s.file.padEnd(44)} lag ${String(r.lagMs).padStart(6)} ms  (${r.matched}/${r.strong} onsets)  ${r.applied ? 'shifted' : dry ? 'dry run' : 'kept'}  total ${r.totalLag} ms`);
  }
}
