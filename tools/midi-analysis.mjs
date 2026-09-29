// Builds a Maestro's Beats analysis object straight from a MIDI file, so charts for score-based songs
// come from the actual notes instead of audio onset detection.
//   node tools/midi-analysis.mjs <song.mid> [--duration <sec>] [--out <analysis.json>]
// The output has the same shape as analyze() in public/js/analyzer.js and is consumed unchanged by
// generateChart(). Candidate strength comes from velocity + chord size, the pitch centroid drives lane
// placement, and the metrical level (beat / 8th / 16th / triplet) comes from the note's grid position.
import fs from 'fs';
import { ANALYZER_VERSION } from '../public/js/analyzer.js';

// ---------------------------------------------------------------- MIDI parsing (SMF 0/1, no deps)
export function parseMidi(buf) {
  const u8 = new Uint8Array(buf.buffer || buf, buf.byteOffset || 0, buf.byteLength);
  let p = 0;
  const str = (n) => { const s = String.fromCharCode(...u8.subarray(p, p + n)); p += n; return s; };
  const u32 = () => { const v = (u8[p] << 24 | u8[p + 1] << 16 | u8[p + 2] << 8 | u8[p + 3]) >>> 0; p += 4; return v; };
  const u16 = () => { const v = u8[p] << 8 | u8[p + 1]; p += 2; return v; };
  if (str(4) !== 'MThd') throw new Error('not a MIDI file');
  const hlen = u32();
  const format = u16(), ntrks = u16(), division = u16();
  if (division & 0x8000) throw new Error('SMPTE time division is not supported');
  p += hlen - 6;
  const tempos = [];   // { tick, usPerBeat }
  const timeSigs = []; // { tick, num, den }
  const notes = [];    // { tick, durTicks, pitch, vel, ch }
  for (let tr = 0; tr < ntrks; tr++) {
    if (str(4) !== 'MTrk') throw new Error('bad track header');
    const len = u32(), end = p + len;
    let tick = 0, status = 0;
    const open = new Map(); // key ch:pitch → note
    const varint = () => { let v = 0; for (;;) { const b = u8[p++]; v = (v << 7) | (b & 0x7f); if (!(b & 0x80)) return v; } };
    while (p < end) {
      tick += varint();
      let b = u8[p];
      if (b === 0xFF) {
        p++;
        const type = u8[p++], n = varint(), d = u8.subarray(p, p + n); p += n;
        if (type === 0x51) tempos.push({ tick, usPerBeat: d[0] << 16 | d[1] << 8 | d[2] });
        else if (type === 0x58) timeSigs.push({ tick, num: d[0], den: 1 << d[1] });
        continue;
      }
      if (b === 0xF0 || b === 0xF7) { p++; const n = varint(); p += n; continue; }
      if (b & 0x80) { status = b; p++; } // else running status
      const kind = status & 0xF0, ch = status & 0x0F;
      const d1 = u8[p++];
      const d2 = (kind === 0xC0 || kind === 0xD0) ? 0 : u8[p++];
      const key = ch * 128 + d1;
      if (kind === 0x90 && d2 > 0) {
        if (open.has(key)) { const o = open.get(key); o.durTicks = tick - o.tick; }
        const nt = { tick, durTicks: 0, pitch: d1, vel: d2, ch };
        open.set(key, nt); notes.push(nt);
      } else if (kind === 0x80 || (kind === 0x90 && d2 === 0)) {
        const o = open.get(key);
        if (o) { o.durTicks = Math.max(1, tick - o.tick); open.delete(key); }
      }
    }
    for (const o of open.values()) if (!o.durTicks) o.durTicks = division;
    p = end;
  }
  tempos.sort((a, b) => a.tick - b.tick);
  timeSigs.sort((a, b) => a.tick - b.tick);
  if (!tempos.length || tempos[0].tick > 0) tempos.unshift({ tick: 0, usPerBeat: 500000 });
  if (!timeSigs.length || timeSigs[0].tick > 0) timeSigs.unshift({ tick: 0, num: 4, den: 4 });
  notes.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
  return { format, division, tempos, timeSigs, notes };
}

// tick → seconds through the tempo map
export function tickClock(division, tempos) {
  const seg = []; // { tick, sec, spt }
  let sec = 0;
  for (let i = 0; i < tempos.length; i++) {
    const t = tempos[i];
    if (i > 0) sec += (t.tick - tempos[i - 1].tick) * seg[i - 1].spt;
    seg.push({ tick: t.tick, sec, spt: t.usPerBeat / 1e6 / division });
  }
  return (tick) => {
    let i = seg.length - 1;
    while (i > 0 && seg[i].tick > tick) i--;
    return seg[i].sec + (tick - seg[i].tick) * seg[i].spt;
  };
}

// ---------------------------------------------------------------- analysis object
export function midiToAnalysis(midi, opts = {}) {
  const { division, tempos, timeSigs, notes } = midi;
  const toSec = tickClock(division, tempos);
  const r3 = (v) => Math.round(v * 10000) / 10000;
  const lastEnd = Math.max(...notes.map(n => toSec(n.tick + n.durTicks)));
  const duration = opts.duration || lastEnd + 1.5;

  // Beat grid: one beat per time-signature beat, walking through signature changes. Beats shorter
  // than 0.28 s (e.g. 3/8 at a fast pulse) are merged in pairs so charts keep a playable pulse.
  const endTick = notes[notes.length - 1].tick + notes[notes.length - 1].durTicks;
  const beatTicksAt = (i) => division * 4 / timeSigs[i].den;
  const beatTicksList = [];
  const beatsTick = [];
  for (let i = 0; i < timeSigs.length; i++) {
    const start = timeSigs[i].tick, stop = i + 1 < timeSigs.length ? timeSigs[i + 1].tick : endTick;
    const bt = beatTicksAt(i);
    for (let t = start; t < stop; t += bt) { beatsTick.push(t); beatTicksList.push(bt); }
  }
  let beats = beatsTick.map(toSec);
  let beatTicks = beatTicksList;
  const meanLen = (beats[beats.length - 1] - beats[0]) / Math.max(1, beats.length - 1);
  let merged = 1;
  if (meanLen < 0.28) {
    merged = 2;
    beats = beats.filter((_, i) => i % 2 === 0);
    beatTicks = beatTicksList.filter((_, i) => i % 2 === 0).map(v => v * 2);
    beatsTick.splice(0, beatsTick.length, ...beatsTick.filter((_, i) => i % 2 === 0));
  } else if (meanLen > 1.1) {
    // very slow pulse (2/2 Largo, quarter = 40): subdivide so the chart's beat level is playable
    merged = 0.5;
    const t2 = [], bt2 = [];
    for (let i = 0; i < beatsTick.length; i++) { const h = beatTicksList[i] / 2; t2.push(beatsTick[i], beatsTick[i] + h); bt2.push(h, h); }
    beatsTick.splice(0, beatsTick.length, ...t2);
    beatTicks = bt2;
    beats = beatsTick.map(toSec);
  }
  const span = beats[beats.length - 1] - beats[0];
  const bpm = 60 * (beats.length - 1) / Math.max(1e-6, span);
  const constantTempo = tempos.every(t => Math.abs(t.usPerBeat - tempos[0].usPerBeat) / tempos[0].usPerBeat < 0.02);

  // Group note-ons into onset candidates (same tick, or within 15 ms).
  const groups = [];
  for (const n of notes) {
    const t = toSec(n.tick);
    const g = groups[groups.length - 1];
    if (g && t - g.t < 0.015) g.notes.push(n); else groups.push({ t, tick: n.tick, notes: [n] });
  }
  const beatIndexAt = (tick) => {
    let lo = 0, hi = beatsTick.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (beatsTick[m] <= tick) lo = m; else hi = m - 1; }
    return lo;
  };
  const triplet = new Array(beats.length).fill('0');
  const cands = groups.map(g => {
    const b = beatIndexAt(g.tick);
    const bt = beatTicks[b];
    const pos = ((g.tick - beatsTick[b]) % bt + bt) % bt / bt; // 0..1 within the beat
    const near = (x, tol = 0.02) => Math.abs(pos - x) < tol || Math.abs(pos - x - 1) < tol;
    let l;
    if (near(0)) l = 0;
    else if (near(0.5)) l = 1;
    else if (near(0.25) || near(0.75)) l = 2;
    else if (near(1 / 3) || near(2 / 3)) { l = 3; triplet[b] = '1'; }
    else if (near(1 / 6) || near(5 / 6)) { l = 3; triplet[b] = '1'; }
    else l = 2; // 32nds and ornaments count as 16th-level material
    const pitches = g.notes.map(n => n.pitch);
    const vel = g.notes.reduce((s, n) => s + n.vel, 0) / g.notes.length / 127;
    const size = Math.min(4, g.notes.length);
    const s = Math.min(1, vel * (0.7 + 0.15 * size)) * (Math.min(...pitches) < 48 ? 1.1 : 1);
    const lo = pitches.filter(x => x < 48).length / pitches.length;
    const hi = pitches.filter(x => x >= 72).length / pitches.length;
    const mi = 1 - lo - hi;
    const c = Math.max(0, Math.min(1, (pitches.reduce((a, x) => a + x, 0) / pitches.length - 36) / 60));
    return { t: r3(g.t), s: r3(s), lo: r3(lo), mi: r3(mi), hi: r3(hi), c: r3(c), b, l };
  });

  // Loudness curve (20 fps): velocity with a piano-like decay while the note is held.
  const rate = 20;
  const energy = new Array(Math.ceil(duration * rate)).fill(0);
  for (const n of notes) {
    const t0 = toSec(n.tick), t1 = toSec(n.tick + n.durTicks) + 0.25;
    for (let f = Math.floor(t0 * rate); f < Math.min(energy.length, Math.ceil(t1 * rate)); f++) {
      energy[f] += (n.vel / 127) * Math.exp(-(f / rate - t0) * 1.6);
    }
  }
  const emax = Math.max(1e-9, ...energy);
  const energyN = energy.map(v => Math.round((v / emax) * 1000) / 1000);

  const num = timeSigs[0].num;
  return {
    version: ANALYZER_VERSION,
    source: 'midi',
    duration: r3(duration),
    bpm: Math.round(bpm * 100) / 100,
    constantTempo,
    gridQuality: { chosen: 1, midi: true, mergedBeats: merged, meter: `${num}/${timeSigs[0].den}` },
    gridReliable: true,
    beats: beats.map(r3),
    downbeat: 0,
    snapRatio: 1,
    triplet: triplet.join(''),
    energy: energyN,
    energyRate: rate,
    cands,
    loose: cands.map(c => ({ ...c, b: -1, l: 1 })),
  };
}

// ---------------------------------------------------------------- CLI
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const args = process.argv.slice(2);
  const file = args.find(a => !a.startsWith('--'));
  if (!file) { console.error('usage: node tools/midi-analysis.mjs <song.mid> [--duration sec] [--out file]'); process.exit(1); }
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const midi = parseMidi(fs.readFileSync(file));
  const an = midiToAnalysis(midi, { duration: opt('--duration') ? Number(opt('--duration')) : undefined });
  const out = opt('--out');
  if (out) fs.writeFileSync(out, JSON.stringify(an));
  const lv = [0, 1, 2, 3].map(l => an.cands.filter(c => c.l === l).length);
  console.log(`${file}: ${midi.notes.length} notes, ${an.cands.length} onsets, ${an.beats.length} beats, ${an.bpm} BPM (${an.gridQuality.meter}${an.gridQuality.mergedBeats > 1 ? ', beats merged x' + an.gridQuality.mergedBeats : ''}), ${an.constantTempo ? 'constant' : 'variable'} tempo, ${midi.tempos.length} tempo events, duration ${an.duration}s`);
  console.log(`  metrical levels: beat ${lv[0]} / 8th ${lv[1]} / 16th ${lv[2]} / triplet ${lv[3]}${out ? `\n  wrote ${out} (${(fs.statSync(out).size / 1024).toFixed(0)} KB)` : ''}`);
}
