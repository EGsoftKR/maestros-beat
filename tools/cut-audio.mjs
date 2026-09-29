// Cuts a recording down to a highlight: keeps the given time ranges (seconds, in order) and joins
// them with short equal-power crossfades. Every inner cut point is nudged to the quietest moment
// within ±0.35 s so no note attack is sliced in half. Same loudness as the source (no re-normalising).
//   node tools/cut-audio.mjs public/songs/act3_sub1_grieg_morning.m4a act3_sub1_grieg_morning_hl 0-112.0,191.7-end
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const [src, outName, spec] = process.argv.slice(2);
if (!spec) { console.error('usage: node tools/cut-audio.mjs <in.m4a> <outName> <ranges, e.g. 0-112,191.7-end>'); process.exit(1); }
const run = (cmd, a, opts = {}) => execFileSync(cmd, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });

const total = Number(run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', src]));

// RMS envelope, 5 ms hop, for snapping cut points to the quietest nearby moment
const SR = 22050, HOP = Math.round(SR * 0.005);
const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', src, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
const x = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
const env = new Float32Array(Math.floor(x.length / HOP));
for (let i = 0; i < env.length; i++) { let s = 0; for (let j = i * HOP; j < (i + 1) * HOP; j++) s += x[j] * x[j]; env[i] = Math.sqrt(s / HOP); }
const snap = (t, radius = 0.35) => {
  const c = Math.round(t * SR / HOP), r = Math.round(radius * SR / HOP);
  let best = c, bv = Infinity;
  for (let i = Math.max(0, c - r); i <= Math.min(env.length - 1, c + r); i++) if (env[i] < bv) { bv = env[i]; best = i; }
  return best * HOP / SR;
};

const segs = spec.split(',').map(r => { const [a, b] = r.split('-'); return { a: Number(a), b: b === 'end' ? total : Number(b) }; });
for (const [i, s] of segs.entries()) {
  if (i > 0) s.a = snap(s.a);              // first segment starts at the real beginning
  if (i < segs.length - 1) s.b = snap(s.b); // last segment keeps the real ending
  if (!(s.a < s.b)) { console.error(`bad range ${s.a}-${s.b}`); process.exit(1); }
}

// ffmpeg: one atrim per segment, then a chain of acrossfade joins
const XF = 0.08;
const parts = segs.map((s, i) => `[0:a]atrim=start=${s.a.toFixed(3)}:end=${s.b.toFixed(3)},asetpts=PTS-STARTPTS[s${i}]`);
let prev = 's0';
for (let i = 1; i < segs.length; i++) { const out = i === segs.length - 1 ? 'out' : `j${i}`; parts.push(`[${prev}][s${i}]acrossfade=d=${XF}:c1=tri:c2=tri[${out}]`); prev = out; }
const graph = parts.join(';');
const outDir = path.join(root, 'public', 'songs');
const m4a = path.join(outDir, outName + '.m4a');
run('ffmpeg', ['-v', 'error', '-y', '-i', src, '-filter_complex', graph, '-map', segs.length > 1 ? '[out]' : '[s0]', '-ar', '48000', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', m4a]);
const dur = Number(run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', m4a]));
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
console.log(`${outName}: ${mmss(dur)} from ${mmss(total)} — ${segs.map(s => `${mmss(s.a)}–${mmss(s.b)}`).join(' + ')}`);
console.log(`  ${path.relative(root, m4a)} (${(fs.statSync(m4a).size / 1048576).toFixed(1)} MB)`);
