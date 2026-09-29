// Builds the highlight edits listed in songs-src/highlights.json and registers them:
//   - score songs: tools/cut-midi.mjs (bar ranges) → tools/render-midi.mjs with the same flags as the full render
//   - recordings:  tools/cut-audio.mjs (second ranges)
//   - public/songs/catalog.json gets a "<name>_hl" entry next to the full song (variantOf = full file)
//   - public/data/story.json episodes switch to the highlight (free play still offers the full version)
//   node tools/make-highlights.mjs            # every song in highlights.json
//   node tools/make-highlights.mjs a3e6_mussorgsky_bald_mountain act3_boss_beethoven_5th
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'songs-src', 'highlights.json'), 'utf8'));
const only = process.argv.slice(2);
const names = Object.keys(cfg.songs).filter(n => !only.length || only.includes(n));
const songsDir = path.join(root, 'public', 'songs');
const catPath = path.join(songsDir, 'catalog.json'), storyPath = path.join(root, 'public', 'data', 'story.json');
const catalog = JSON.parse(fs.readFileSync(catPath, 'utf8'));
const story = JSON.parse(fs.readFileSync(storyPath, 'utf8'));
const run = (a) => execFileSync('node', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-hl-'));

for (const name of names) {
  const spec = cfg.songs[name];
  const full = catalog.songs.find(s => s.file === `${name}.m4a`);
  if (!full) { console.error(`${name}: not in catalog`); process.exit(1); }
  const hlName = `${name}_hl`;
  let log;
  if (spec.bars) {
    const mid = path.join(tmp, `${hlName}.mid`);
    run(['tools/cut-midi.mjs', path.join(root, 'songs-src', 'midi', `${name}.mid`), mid, spec.bars]);
    log = run(['tools/render-midi.mjs', mid, hlName, ...(spec.render || [])]);
  } else {
    log = run(['tools/cut-audio.mjs', path.join(songsDir, full.file), hlName, spec.seconds]);
  }
  process.stdout.write(log);
  const m4a = path.join(songsDir, `${hlName}.m4a`);
  const duration = Math.round(Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', m4a], { encoding: 'utf8' })));

  // catalog: clone the full entry (same rights, attribution, source); the edit is ours
  const entry = JSON.parse(JSON.stringify(full));
  entry.file = `${hlName}.m4a`;
  if (spec.bars) entry.analysis = `${hlName}.analysis.json`; else delete entry.analysis;
  entry.title = `${full.title} (하이라이트)`;
  entry.duration = duration;
  entry.variantOf = full.file;
  entry.edit = spec.bars ? `악보 마디 ${spec.bars} (tools/cut-midi.mjs)` : `구간 ${spec.seconds} (tools/cut-audio.mjs)`;
  const i = catalog.songs.findIndex(s => s.file === entry.file);
  if (i >= 0) catalog.songs[i] = entry; else catalog.songs.splice(catalog.songs.indexOf(full) + 1, 0, entry);

  // story: the episode plays the highlight
  for (const ch of story.chapters) for (const ep of ch.episodes) if (ep.song === full.file || ep.song === entry.file) ep.song = entry.file;
}

fs.writeFileSync(catPath, JSON.stringify(catalog, null, 2) + '\n');
fs.writeFileSync(storyPath, JSON.stringify(story, null, 2) + '\n');
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`registered ${names.length} highlight(s) in catalog.json and story.json`);
