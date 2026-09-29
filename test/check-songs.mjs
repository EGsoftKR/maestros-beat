// Validates public/songs/catalog.json: every built-in song must exist and carry license evidence.
// A song whose license forbids commercial use or redistribution cannot ship in the app.
//   node test/check-songs.mjs
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'songs');
const { songs } = JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'), 'utf8'));

// rights.type → licenses it may carry
const ALLOWED = {
  original: /^(CC0 1\.0|CC BY 4\.0|All rights reserved \(Maestro's Beats\))$/, // made by / for the project
  'public-domain': /^(Public Domain|PD Mark 1\.0|CC0 1\.0)$/,           // composition AND recording
  cc: /^(CC0 1\.0|CC BY (3\.0|4\.0)|CC BY-SA (3\.0|4\.0))$/,               // NC / ND variants are not allowed
  licensed: /^Licensed: .+/,                                             // signed agreement with the rights holders
};
const MAX_BYTES = 12 * 1024 * 1024;

const errors = [];
const seen = new Set();
for (const [i, s] of songs.entries()) {
  const at = `songs[${i}] ${s.file || '?'}`;
  const need = (k, v) => { if (v === undefined || v === null || v === '') errors.push(`${at}: '${k}' is required`); };
  for (const k of ['file', 'title', 'artist', 'license']) need(k, s[k]);
  need('rights.type', s.rights?.type);
  need('rights.holder', s.rights?.holder);
  need('rights.evidence', s.rights?.evidence);
  if (!s.file) continue;
  if (seen.has(s.file)) errors.push(`${at}: duplicate file`);
  seen.add(s.file);
  if (s.file.includes('/') || s.file.startsWith('.')) errors.push(`${at}: file must be a plain name inside public/songs`);
  const f = path.join(dir, s.file);
  if (!fs.existsSync(f)) errors.push(`${at}: file not found`);
  else if (fs.statSync(f).size > MAX_BYTES) errors.push(`${at}: larger than ${MAX_BYTES / 1048576} MB`);
  // score-based songs: analysis JSON built by tools/render-midi.mjs from the MIDI notes
  if (s.analysis) {
    seen.add(s.analysis);
    if (!fs.existsSync(path.join(dir, s.analysis))) errors.push(`${at}: analysis file '${s.analysis}' not found`);
  }
  const rule = ALLOWED[s.rights?.type];
  if (s.rights?.type && !rule) errors.push(`${at}: unknown rights.type '${s.rights.type}' (${Object.keys(ALLOWED).join(', ')})`);
  else if (rule && !rule.test(s.license || '')) errors.push(`${at}: license '${s.license}' is not allowed for rights.type '${s.rights.type}'`);
  if (/\b(NC|ND)\b/.test(s.license || '')) errors.push(`${at}: NC/ND licenses cannot ship in the app`);
  if (/^CC BY/.test(s.license || '') && !s.attribution) errors.push(`${at}: CC BY needs an 'attribution' line (shown in the credits)`);
  if (s.rights?.type !== 'original' && !s.sourceUrl) errors.push(`${at}: 'sourceUrl' is required for third-party songs`);
}

const unlisted = fs.readdirSync(dir).filter(f => f !== 'catalog.json' && !seen.has(f));
for (const f of unlisted) errors.push(`${f}: file in public/songs is not listed in catalog.json`);

// menu / story BGM: excerpts of catalog songs, so they inherit that song's license
const bgmDir = path.join(dir, '..', 'bgm');
const { tracks = {} } = fs.existsSync(path.join(bgmDir, 'bgm.json')) ? JSON.parse(fs.readFileSync(path.join(bgmDir, 'bgm.json'), 'utf8')) : {};
const bgmFiles = new Set(['bgm.json']);
for (const [key, t] of Object.entries(tracks)) {
  bgmFiles.add(t.file);
  if (!t.file || !fs.existsSync(path.join(bgmDir, t.file))) errors.push(`bgm '${key}': file '${t.file}' not found`);
  if (!songs.some(s => s.file === t.from)) errors.push(`bgm '${key}': source '${t.from}' is not a catalog song`);
}
if (fs.existsSync(bgmDir)) for (const f of fs.readdirSync(bgmDir).filter(f => !bgmFiles.has(f))) errors.push(`bgm/${f}: not listed in bgm.json`);

if (errors.length) { console.error(errors.map(e => '✗ ' + e).join('\n')); process.exit(1); }
console.log(`✓ ${songs.length} built-in songs and ${Object.keys(tracks).length} BGM excerpts, all with license evidence`);
