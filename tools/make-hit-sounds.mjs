// Renders the hit-sound samples in public/assets/sfx/ from orchestral instruments of
// MuseScore_General.sf3 (MIT, FluidR3 by Frank Wen — the same SoundFont the score renders use).
//   node tools/make-hit-sounds.mjs
// Needs fluidsynth and ffmpeg. Each sample is trimmed to start exactly at its attack (a hit sound
// with leading silence would sound late), peak-normalised, and damped to a short one-shot (a harp
// or celesta note left to ring would smear fast passages and argue with the song's harmony).
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sf = path.join(root, 'songs-src', 'soundfonts', 'MuseScore_General.sf3');
const out = path.join(root, 'public', 'assets', 'sfx');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-sfx-'));
const SR = 48000;
// name → [MIDI channel (9 = percussion), GM program, key, velocity, length ms, damping time-constant ms]
const KINDS = {
  piano: [0, 0, 72, 100, 260, 90],          // concert grand, C5
  harp: [0, 46, 79, 105, 260, 90],          // orchestral harp, G5
  pizzicato: [0, 45, 67, 110, 240, 80],     // pizzicato strings, G4
  harpsichord: [0, 6, 79, 105, 220, 70],    // harpsichord, G5
  celesta: [0, 8, 84, 100, 260, 80],        // celesta, C6
  timpani: [0, 47, 50, 115, 300, 110],      // timpani, D3
};

const vlq = (n) => { const b = [n & 0x7f]; while (n >>= 7) b.unshift((n & 0x7f) | 0x80); return b; };
fs.mkdirSync(out, { recursive: true });
for (const [name, [ch, prog, key, vel, ms, tau]] of Object.entries(KINDS)) {
  const trk = Buffer.from([0, 0xc0 | ch, prog, 0, 0x90 | ch, key, vel, ...vlq(480), 0x80 | ch, key, 0, ...vlq(960), 0xff, 0x2f, 0]);
  const mid = path.join(tmp, name + '.mid'), wav = path.join(tmp, name + '.wav'), raw = path.join(tmp, name + '.f32');
  fs.writeFileSync(mid, Buffer.concat([Buffer.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, trk.length]), trk]));
  execFileSync('fluidsynth', ['-ni', '-g', '1.0', '-r', String(SR), '-R', '0', '-C', '0', '-F', wav, sf, mid], { stdio: 'ignore' });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', wav, '-ac', '1', '-ar', String(SR), '-f', 'f32le', raw]);
  const d = new Float32Array(new Uint8Array(fs.readFileSync(raw)).buffer);
  let peak = 0; for (const v of d) peak = Math.max(peak, Math.abs(v));
  // The attack is where the sound first reaches a fifth of its peak: bowed-string and timpani samples
  // carry tens of milliseconds of quiet finger / mallet noise before the note actually speaks.
  const onset = Math.max(0, d.findIndex(v => Math.abs(v) > peak * 0.2) - 48); // 1 ms of run-in
  const n = Math.round(SR * ms / 1000), fade = Math.round(n * 0.3), lead = 40, k = tau ? 1 / (SR * tau / 1000) : 0;
  const pcm = Buffer.alloc(44 + n * 2);
  pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + n * 2, 4); pcm.write('WAVEfmt ', 8); pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22); pcm.writeUInt32LE(SR, 24); pcm.writeUInt32LE(SR * 2, 28);
  pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / lead) * Math.exp(-i * k) * (i > n - fade ? Math.cos(((i - (n - fade)) / fade) * Math.PI / 2) ** 2 : 1);
    const v = (d[onset + i] || 0) / peak * 0.66 * env; // headroom for the 150 % volume setting
    pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2);
  }
  fs.writeFileSync(path.join(out, name + '.wav'), pcm);
  console.log(`${name}.wav  program ${ch === 9 ? 'percussion' : prog} key ${key}  ${ms} ms  ${(pcm.length / 1024).toFixed(1)} KB`);
}
fs.rmSync(tmp, { recursive: true, force: true });
