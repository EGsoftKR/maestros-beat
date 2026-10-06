// Renders a score (MIDI) into a shipped song: FluidSynth → loudness-normalised AAC in public/songs/
// plus a MIDI-derived analysis JSON next to it, so the chart comes from the real notes.
//   node tools/render-midi.mjs songs-src/midi/fur_elise.mid act1_boss_fur_elise_score [--sf songs-src/soundfonts/MuseScore_General.sf3] [--gain 0.7]
// Needs `brew install fluid-synth` and ffmpeg. The SoundFont is a build-time tool only; it is not
// shipped. MuseScore_General.sf3 (MIT):
//   https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf3
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { parseMidi, midiToAnalysis } from './midi-analysis.mjs';
import { measureLag, alignAnalysis } from './align-analysis.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const pos = args.filter(a => !a.startsWith('--'));
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
if (pos.length < 2) { console.error('usage: node tools/render-midi.mjs <in.mid> <outName> [--sf file.sf2|sf3] [--gain 0.7] [--lufs -16] [--bitrate 160k] [--tempo bpm] [--piano]'); process.exit(1); }
const [midiPath, outName] = pos;
const sf = opt('--sf', path.join(root, 'songs-src', 'soundfonts', 'MuseScore_General.sf3'));
const gain = opt('--gain', '0.7');
const lufs = opt('--lufs', '-16');
const bitrate = opt('--bitrate', '160k'); // long pieces: 128k keeps them under the 12 MB shipping limit
if (!fs.existsSync(sf)) { console.error(`SoundFont not found: ${sf}`); process.exit(1); }

const outDir = path.join(root, 'public', 'songs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-render-'));
const raw = path.join(tmp, 'raw.wav');
const run = (cmd, a) => execFileSync(cmd, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// --piano: play every part on piano (voice parts in Lieder sound wrong on a GM "choir" patch).
// Rewrites program-change events (0xCn) to program 0 in a temp copy of the MIDI.
// --tempo N: replace every tempo event with N BPM (LilyPond exports quarter = 60 when the score
// has no \tempo mark, which makes fast pieces crawl).
let srcMidi = midiPath;
const tempoBpm = Number(opt('--tempo', 0));
if (args.includes('--piano') || tempoBpm > 0) {
  const u8 = new Uint8Array(fs.readFileSync(midiPath));
  let p = 14; // after MThd (assumes standard 6-byte header)
  while (p < u8.length) {
    if (String.fromCharCode(...u8.subarray(p, p + 4)) !== 'MTrk') break;
    const len = (u8[p + 4] << 24 | u8[p + 5] << 16 | u8[p + 6] << 8 | u8[p + 7]) >>> 0;
    let q = p + 8; const end = q + len; let status = 0;
    const varint = () => { let v = 0; for (;;) { const b = u8[q++]; v = (v << 7) | (b & 0x7f); if (!(b & 0x80)) return v; } };
    while (q < end) {
      varint();
      let b = u8[q];
      if (b === 0xFF) {
        const type = u8[q + 1]; q += 2; const n = varint();
        if (type === 0x51 && tempoBpm > 0 && n === 3) { const us = Math.round(60e6 / tempoBpm); u8[q] = us >> 16 & 255; u8[q + 1] = us >> 8 & 255; u8[q + 2] = us & 255; }
        q += n; continue;
      }
      if (b === 0xF0 || b === 0xF7) { q++; const n = varint(); q += n; continue; }
      if (b & 0x80) { status = b; q++; }
      const kind = status & 0xF0;
      if (kind === 0xC0) { if (args.includes('--piano')) u8[q] = 0; q += 1; }
      else if (kind === 0xD0) q += 1;
      else q += 2;
    }
    p = end;
  }
  srcMidi = path.join(tmp, 'piano.mid');
  fs.writeFileSync(srcMidi, u8);
}

// 1. score → audio. FluidSynth keeps rendering until the MIDI end-of-track, which LilyPond often
// places well after the last note, so the tail is trimmed to 2 s after the sound dies away.
const synth = path.join(tmp, 'synth.wav');
run('fluidsynth', ['-ni', '-q', '-g', gain, '-r', '48000', '-F', synth, sf, srcMidi]);
run('ffmpeg', ['-v', 'error', '-y', '-i', synth, '-af', 'areverse,silenceremove=start_periods=1:start_threshold=-60dB:start_silence=2,areverse', raw]);
const duration = Number(run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', raw]));

// 2. two-pass loudness normalisation → AAC
const T = `I=${lufs}:TP=-1.5:LRA=11`;
const measured = spawnSync('ffmpeg', ['-v', 'info', '-i', raw, '-af', `loudnorm=${T}:print_format=json`, '-f', 'null', '-'], { encoding: 'utf8' }).stderr; // ffmpeg prints the stats on stderr
const m = JSON.parse(measured.match(/\{\s*"input_i"[\s\S]*?\}/)[0]);
const af = `loudnorm=${T}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
const m4a = path.join(outDir, outName + '.m4a');
run('ffmpeg', ['-v', 'error', '-y', '-i', raw, '-af', af, '-ar', '48000', '-c:a', 'aac', '-b:a', bitrate, '-movflags', '+faststart', m4a]);

// 3. analysis from the notes themselves, shifted onto the audible onsets of the rendered audio
const an = midiToAnalysis(parseMidi(fs.readFileSync(srcMidi)), { duration }); // same tempo map as the audio
const lag = measureLag(m4a, an);
if (lag.matched >= 20 && Math.abs(lag.lagMs) >= 2) alignAnalysis(an, lag.lagMs);
const json = path.join(outDir, outName + '.analysis.json');
fs.writeFileSync(json, JSON.stringify(an));
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`${outName}: ${duration.toFixed(1)}s, ${an.bpm} BPM ${an.gridQuality.meter}, ${an.cands.length} onsets, audio lag ${lag.lagMs} ms${an.audioLag ? ' (analysis shifted)' : ''}`);
console.log(`  ${path.relative(root, m4a)} (${(fs.statSync(m4a).size / 1048576).toFixed(1)} MB)`);
console.log(`  ${path.relative(root, json)} (${(fs.statSync(json).size / 1024).toFixed(0)} KB)`);
