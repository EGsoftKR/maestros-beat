// Cuts a score MIDI down to a highlight: keeps only the given bar ranges (1-based, inclusive, in
// order), splices them back to back and writes a single-track MIDI that tools/render-midi.mjs can
// render. Tempo / time-signature / program / controller state is carried across every splice, so a
// segment that starts with the sustain pedal down or on a different instrument still sounds right.
//   node tools/cut-midi.mjs in.mid out.mid 1-36,261-300,361-380
// Bar numbers are the ones tools/midi-bars.mjs prints.
import fs from 'fs';

const [inPath, outPath, spec] = process.argv.slice(2);
if (!spec) { console.error('usage: node tools/cut-midi.mjs <in.mid> <out.mid> <bars, e.g. 1-36,261-300>'); process.exit(1); }

// ---------------------------------------------------------------- read every event with absolute ticks
const u8 = new Uint8Array(fs.readFileSync(inPath));
let p = 0;
const str = (n) => { const s = String.fromCharCode(...u8.subarray(p, p + n)); p += n; return s; };
const u32 = () => { const v = (u8[p] << 24 | u8[p + 1] << 16 | u8[p + 2] << 8 | u8[p + 3]) >>> 0; p += 4; return v; };
const u16 = () => { const v = u8[p] << 8 | u8[p + 1]; p += 2; return v; };
if (str(4) !== 'MThd') throw new Error('not a MIDI file');
const hlen = u32(); u16(); const ntrks = u16(), division = u16();
if (division & 0x8000) throw new Error('SMPTE time division is not supported');
p += hlen - 6;
const events = []; // { tick, kind: 'meta'|'ch', type, data(Uint8Array) | status, d1, d2, trk }
for (let tr = 0; tr < ntrks; tr++) {
  if (str(4) !== 'MTrk') throw new Error('bad track header');
  const len = u32(), end = p + len;
  let tick = 0, status = 0;
  const varint = () => { let v = 0; for (;;) { const b = u8[p++]; v = (v << 7) | (b & 0x7f); if (!(b & 0x80)) return v; } };
  while (p < end) {
    tick += varint();
    const b = u8[p];
    if (b === 0xFF) { p++; const type = u8[p++], n = varint(); events.push({ tick, kind: 'meta', type, data: u8.slice(p, p + n), trk: tr }); p += n; continue; }
    if (b === 0xF0 || b === 0xF7) { p++; const n = varint(); p += n; continue; } // sysex: dropped
    if (b & 0x80) { status = b; p++; }
    const kind = status & 0xF0;
    const d1 = u8[p++];
    const d2 = (kind === 0xC0 || kind === 0xD0) ? 0 : u8[p++];
    events.push({ tick, kind: 'ch', status, d1, d2, trk: tr });
  }
  p = end;
}
events.sort((a, b) => a.tick - b.tick);

// ---------------------------------------------------------------- bars
const timeSigs = events.filter(e => e.kind === 'meta' && e.type === 0x58).map(e => ({ tick: e.tick, num: e.data[0], den: 1 << e.data[1] }));
if (!timeSigs.length || timeSigs[0].tick > 0) timeSigs.unshift({ tick: 0, num: 4, den: 4 });
const endTick = Math.max(...events.map(e => e.tick));
const bars = [];
for (let i = 0; i < timeSigs.length; i++) {
  const sig = timeSigs[i], stop = i + 1 < timeSigs.length ? timeSigs[i + 1].tick : endTick + 1;
  const len = division * 4 * sig.num / sig.den;
  for (let t = sig.tick; t < stop; t += len) bars.push({ tick: t, end: t + len });
}
const ranges = spec.split(',').map(r => { const [a, b] = r.split('-').map(Number); return { from: a, to: b || a }; });
for (const r of ranges) if (r.from < 1 || r.to > bars.length || r.from > r.to) { console.error(`bad range ${r.from}-${r.to} (score has ${bars.length} bars)`); process.exit(1); }
const segs = ranges.map(r => ({ start: bars[r.from - 1].tick, end: bars[r.to - 1].end }));

// ---------------------------------------------------------------- splice
// Output events in absolute output ticks. Notes that would cross a segment end are cut off there;
// note-offs whose note-on was outside the kept range are dropped.
const out = []; // { tick, bytes }
let cursor = 0;
const chanState = () => ({ prog: new Map(), cc: new Map(), pitch: new Map() }); // per channel
const st = chanState();
let ei = 0, lastTempo = null, lastSig = null, lastKey = null;
const keyOf = (e) => `${e.status & 15}:${e.d1}`;
for (const [si, seg] of segs.entries()) {
  // advance state to the segment start (events before seg.start that are not in any earlier kept segment)
  for (; ei < events.length && events[ei].tick < seg.start; ei++) {
    const e = events[ei];
    if (e.kind === 'meta') { if (e.type === 0x51) lastTempo = e; else if (e.type === 0x58) lastSig = e; else if (e.type === 0x59) lastKey = e; continue; }
    const k = e.status & 0xF0, ch = e.status & 15;
    if (k === 0xC0) st.prog.set(ch, e.d1);
    else if (k === 0xB0) st.cc.set(`${ch}:${e.d1}`, e.d2);
    else if (k === 0xE0) st.pitch.set(ch, [e.d1, e.d2]);
  }
  // re-establish state at the splice point
  if (lastTempo) out.push({ tick: cursor, bytes: [0xFF, 0x51, 3, ...lastTempo.data] });
  if (lastSig) out.push({ tick: cursor, bytes: [0xFF, 0x58, lastSig.data.length, ...lastSig.data] });
  if (lastKey && si === 0) out.push({ tick: cursor, bytes: [0xFF, 0x59, lastKey.data.length, ...lastKey.data] });
  for (const [ch, prog] of st.prog) out.push({ tick: cursor, bytes: [0xC0 | ch, prog] });
  for (const [key, val] of st.cc) { const [ch, cc] = key.split(':').map(Number); out.push({ tick: cursor, bytes: [0xB0 | ch, cc, val] }); }
  for (const [ch, [lo, hi]] of st.pitch) out.push({ tick: cursor, bytes: [0xE0 | ch, lo, hi] });

  const open = new Set(); // notes sounding inside this segment
  for (; ei < events.length && events[ei].tick < seg.end; ei++) {
    const e = events[ei];
    const t = cursor + (e.tick - seg.start);
    if (e.kind === 'meta') {
      if (e.type === 0x51) { lastTempo = e; out.push({ tick: t, bytes: [0xFF, 0x51, 3, ...e.data] }); }
      else if (e.type === 0x58) { lastSig = e; out.push({ tick: t, bytes: [0xFF, 0x58, e.data.length, ...e.data] }); }
      else if (e.type === 0x59) { lastKey = e; out.push({ tick: t, bytes: [0xFF, 0x59, e.data.length, ...e.data] }); }
      continue; // track names, lyrics, markers: dropped
    }
    const k = e.status & 0xF0, ch = e.status & 15;
    if (k === 0x90 && e.d2 > 0) { open.add(keyOf(e)); out.push({ tick: t, bytes: [e.status, e.d1, e.d2] }); }
    else if (k === 0x80 || k === 0x90) { if (open.delete(keyOf(e))) out.push({ tick: t, bytes: [0x80 | ch, e.d1, 0] }); }
    else if (k === 0xC0) { st.prog.set(ch, e.d1); out.push({ tick: t, bytes: [e.status, e.d1] }); }
    else if (k === 0xB0) { st.cc.set(`${ch}:${e.d1}`, e.d2); out.push({ tick: t, bytes: [e.status, e.d1, e.d2] }); }
    else if (k === 0xE0) { st.pitch.set(ch, [e.d1, e.d2]); out.push({ tick: t, bytes: [e.status, e.d1, e.d2] }); }
    else out.push({ tick: t, bytes: k === 0xD0 ? [e.status, e.d1] : [e.status, e.d1, e.d2] });
  }
  // close whatever is still sounding at the segment end
  const segEndOut = cursor + (seg.end - seg.start);
  for (const key of open) { const [ch, note] = key.split(':').map(Number); out.push({ tick: segEndOut, bytes: [0x80 | ch, note, 0] }); }
  // a sustain pedal held across a splice is released, so the last chord does not smear into the next segment
  for (const [key, val] of st.cc) if (key.endsWith(':64') && val >= 64) { const ch = Number(key.split(':')[0]); out.push({ tick: segEndOut, bytes: [0xB0 | ch, 64, 0] }); st.cc.set(key, 0); }
  cursor = segEndOut;
  // skip source events between this segment's end and the next segment's start: handled by the state pass
}
// let the final chord ring: end of track one bar after the last event
out.push({ tick: cursor + division * 4, bytes: [0xFF, 0x2F, 0] });

// ---------------------------------------------------------------- write format 0
out.sort((a, b) => a.tick - b.tick || (a.bytes[0] === 0xFF ? -1 : 0) - (b.bytes[0] === 0xFF ? -1 : 0));
const body = [];
const varlen = (v) => { const b = [v & 0x7f]; while ((v >>= 7) > 0) b.unshift((v & 0x7f) | 0x80); return b; };
let last = 0;
for (const e of out) { body.push(...varlen(e.tick - last), ...e.bytes); last = e.tick; }
const hdr = [0x4D, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, division >> 8, division & 255];
const trk = [0x4D, 0x54, 0x72, 0x6B, body.length >>> 24, (body.length >> 16) & 255, (body.length >> 8) & 255, body.length & 255];
fs.writeFileSync(outPath, Buffer.from([...hdr, ...trk, ...body]));
const keptBars = ranges.reduce((n, r) => n + r.to - r.from + 1, 0);
console.log(`${outPath}: ${keptBars} of ${bars.length} bars, ${out.length} events`);
