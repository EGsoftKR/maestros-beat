// Measures every story episode with the real chart generator and prints the table used in
// docs/EPISODES.md: per level the average notes/s and the busiest 10 s, at the episode's story
// density (story.json `density`, percent) and at the standard 100 %.
//   node tools/story-difficulty.mjs            # human-readable table
//   node tools/story-difficulty.mjs --md       # markdown rows for docs/EPISODES.md
// Recordings are analysed from the audio with the game's analyzer (cached in cache/analysis/);
// score songs use their shipped analysis file. Needs ffmpeg.
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { analyze, generateChart, SR, LEVELS, LEVEL_ORDER } from '../public/js/analyzer.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const songsDir = path.join(root, 'public', 'songs');
const cacheDir = path.join(root, 'cache', 'analysis');
const { songs } = JSON.parse(fs.readFileSync(path.join(songsDir, 'catalog.json'), 'utf8'));
const story = JSON.parse(fs.readFileSync(path.join(root, 'public', 'data', 'story.json'), 'utf8'));
const md = process.argv.includes('--md');

export function analysisFor(file) {
  const s = songs.find(x => x.file === file);
  if (!s) throw new Error(`${file} is not in catalog.json`);
  if (s.analysis) return JSON.parse(fs.readFileSync(path.join(songsDir, s.analysis), 'utf8'));
  fs.mkdirSync(cacheDir, { recursive: true });
  const cache = path.join(cacheDir, file + '.json');
  if (fs.existsSync(cache)) return JSON.parse(fs.readFileSync(cache, 'utf8'));
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', path.join(songsDir, file), '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  const an = analyze(new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4));
  fs.writeFileSync(cache, JSON.stringify(an));
  return an;
}

// Songs under 110 BPM are played back up to 18 % faster (game.js baseTempoRate), so what the player
// actually meets is that much busier than the chart's own notes per second.
export const tempoRate = (bpm) => (bpm >= 110 ? 1 : Math.round(Math.min(1.18, 1 + (110 - Math.max(40, bpm)) / 280) * 100) / 100);

export function chartStats(an, level, density = 100) {
  const ch = generateChart(an, level, density === 100 ? {} : { density });
  const rate = tempoRate(an.bpm);
  const ts = ch.notes.map(n => n.t / rate);
  let peak = 0;
  for (let i = 0, j = 0; i < ts.length; i++) { while (ts[i] - ts[j] > 10) j++; peak = Math.max(peak, i - j + 1); }
  return { n: ch.notes.length, nps: Math.round(ch.nps * rate * 100) / 100, peak10: peak / 10, holds: ch.notes.filter(n => n.d > 0).length, rating: ch.rating };
}

// difficulty score used in the docs: VIRTUOSO notes/s + 0.4 × its busiest 10 s
export const score = (st3) => Math.round((st3.nps + 0.4 * st3.peak10) * 10) / 10;

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const fmt = (s) => `${s.nps.toFixed(2)} / ${s.peak10.toFixed(1)}`;
  const mmss = (d) => { const s = Math.round(d); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  if (!md) console.log('act  #  id       title                    song                                     bpm  len   dens  ' + LEVEL_ORDER.map(l => `| ${LEVELS[l].lanes}K nps/pk10 `).join('') + '| D(story) D(100%)');
  for (const ch of story.chapters) {
    if (md) console.log(`\n## ${ch.title}\n\n| # | 에피소드 | 곡 | 길이 | 밀도 | ${LEVEL_ORDER.map(l => LEVELS[l].name).join(' | ')} | 난이도 |\n|---|---|---|---|---|${LEVEL_ORDER.map(() => '---|').join('')}---|`);
    ch.episodes.forEach((ep, i) => {
      const an = analysisFor(ep.song);
      const dens = ep.density || 100;
      const st = LEVEL_ORDER.map(l => chartStats(an, l, dens));
      const top = st[st.length - 1]; // VIRTUOSO
      const base = chartStats(an, 3, 100);
      const hl = ep.song.includes('_hl.') ? ' ·H' : '';
      if (md) console.log(`| ${ep.isBoss ? '**보스**' : i + 1} | **${ep.title}** \`${ep.id}\` | ${ep.composer}, ${ep.songTitle} | ${mmss(an.duration)}${hl} | ${dens}% | ${st.map(fmt).join(' | ')} | ${score(top)} |`);
      else console.log(`${ch.id} ${String(i + 1).padStart(2)} ${ep.id.padEnd(8)} ${ep.title.padEnd(24)} ${ep.song.padEnd(40)} ${String(Math.round(an.bpm)).padStart(3)} ${mmss(an.duration).padStart(5)}${hl.padEnd(3)} ${String(dens).padStart(3)}% | ${st.map(s => fmt(s).padStart(11)).join(' | ')} | ${String(score(top)).padStart(6)}   ${score(base)}`);
    });
  }
}
