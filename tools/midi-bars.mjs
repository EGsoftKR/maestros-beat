// Prints the bar structure of a score MIDI so a highlight cut can be planned by bar number:
// bar count, time signatures, tempo, instruments, the bar-level note density, and runs of bars
// that repeat earlier material (written-out repeats are the first thing to drop).
//   node tools/midi-bars.mjs songs-src/midi/a3e6_mussorgsky_bald_mountain.mid [--tempo bpm]
import fs from 'fs';
import { parseMidi, tickClock } from './midi-analysis.mjs';

const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith('--'));
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const tempoBpm = Number(opt('--tempo', 0));

const midi = parseMidi(fs.readFileSync(file));
const { division, timeSigs, notes } = midi;
const tempos = tempoBpm > 0 ? [{ tick: 0, usPerBeat: Math.round(60e6 / tempoBpm) }] : midi.tempos;
const toSec = tickClock(division, tempos);
const endTick = Math.max(...notes.map(n => n.tick + n.durTicks));

// bars from the time-signature map
const bars = []; // { n, tick, end, sig }
let tick = 0, n = 1;
for (let i = 0; i < timeSigs.length; i++) {
  const sig = timeSigs[i], stop = i + 1 < timeSigs.length ? timeSigs[i + 1].tick : endTick;
  const len = division * 4 * sig.num / sig.den;
  tick = sig.tick;
  while (tick < stop) { bars.push({ n: n++, tick, end: tick + len, sig: `${sig.num}/${sig.den}` }); tick += len; }
}

// per-bar fingerprint: relative onset + pitch-class set + duration, so transposed repeats do not match but exact ones do
const byBar = bars.map(() => []);
for (const nt of notes) {
  let lo = 0, hi = bars.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (bars[m].tick <= nt.tick) lo = m; else hi = m - 1; }
  byBar[lo].push(nt);
}
const fp = byBar.map((ns, i) => ns.map(x => `${x.tick - bars[i].tick}:${x.pitch}:${Math.min(x.durTicks, 8 * division)}`).sort().join(','));
const first = new Map();
const repeatOf = fp.map((f, i) => { if (!f) return -1; if (first.has(f)) return first.get(f); first.set(f, i); return -1; });

const secs = (t) => toSec(t);
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
console.log(`${file}: ${bars.length} bars, ${mmss(secs(endTick))}, division ${division}`);
console.log('time signatures:', timeSigs.map(t => `${t.num}/${t.den}@${bars.find(b => b.tick >= t.tick)?.n ?? '?'}`).join(' '));
console.log('tempo events:', tempos.length, tempos.slice(0, 8).map(t => `${Math.round(60e6 / t.usPerBeat)}bpm@${mmss(secs(t.tick))}`).join(' '), tempos.length > 8 ? '…' : '');
const chans = new Set(notes.map(x => x.ch));
console.log('channels:', [...chans].join(','), ' notes:', notes.length);

// repeated runs: bar i repeats bar repeatOf[i], and consecutive bars continue the same offset
const runs = [];
for (let i = 0; i < bars.length; i++) {
  const r = repeatOf[i];
  if (r < 0) continue;
  const last = runs[runs.length - 1];
  if (last && last.to === i - 1 && repeatOf[i - 1] === r - 1) last.to = i;
  else runs.push({ from: i, to: i, of: r });
}
const longRuns = runs.filter(r => r.to - r.from + 1 >= 4);
if (longRuns.length) {
  console.log('repeated runs (≥4 bars):');
  for (const r of longRuns) console.log(`  bars ${bars[r.from].n}-${bars[r.to].n} repeat bars ${bars[r.of].n}-${bars[r.of + (r.to - r.from)].n}  (${mmss(secs(bars[r.from].tick))}–${mmss(secs(bars[r.to].end))})`);
}

// density map: notes per bar in rows of 10, so phrase boundaries and climaxes stand out
console.log('notes per bar (row = 10 bars, starting at bar shown):');
for (let i = 0; i < bars.length; i += 10) {
  const row = byBar.slice(i, i + 10).map((ns, j) => String(ns.length).padStart(3) + (repeatOf[i + j] >= 0 ? 'r' : ' '));
  console.log(`  ${String(bars[i].n).padStart(4)} ${mmss(secs(bars[i].tick))}  ${row.join('')}`);
}
