// Assembles the Apps in Toss web bundle in toss/dist from ../public, then `ait build` packs it into
// an .ait file.   node build.mjs && npx ait build      (or: npm run build)
// The bundle may be at most 100 MB unpacked, so only the 40 recordings the story plays are shipped,
// re-encoded to 96 kbps AAC (cached in .cache/). The full-length variants stay out of this build.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const pub = path.join(here, '..', 'public');
const dist = path.join(here, 'dist');
const cache = path.join(here, '.cache');
const BITRATE = process.env.AIT_SONG_KBPS || '96';
const LIMIT = 100 * 1000 * 1000;

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(cache, { recursive: true });
fs.cpSync(pub, dist, { recursive: true, filter: (src) => !src.endsWith('.DS_Store') && path.relative(pub, src).split(path.sep)[0] !== 'songs' });
fs.mkdirSync(path.join(dist, 'songs'));

// songs the story refers to
const story = fs.readFileSync(path.join(pub, 'data', 'story.json'), 'utf8');
const used = new Set(story.match(/[\w.-]+\.m4a/g));
const catalog = JSON.parse(fs.readFileSync(path.join(pub, 'songs', 'catalog.json'), 'utf8'));
const byFile = new Map(catalog.songs.map(s => [s.file, s]));
const songs = [];
for (const f of used) {
  const c = byFile.get(f);
  if (!c) throw new Error(`story song missing from catalog: ${f}`);
  const e = { ...c };
  if (e.variantOf) { const full = byFile.get(e.variantOf); if (full) e.title = full.title; delete e.variantOf; } // only this cut ships
  songs.push(e);
  const src = path.join(pub, 'songs', f);
  const key = crypto.createHash('sha1').update(fs.readFileSync(src)).update(BITRATE).digest('hex').slice(0, 16);
  const enc = path.join(cache, `${key}.m4a`);
  if (!fs.existsSync(enc)) {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', src, '-vn', '-c:a', 'aac_at', '-b:a', BITRATE + 'k', '-movflags', '+faststart', enc + '.tmp.m4a']);
    fs.renameSync(enc + '.tmp.m4a', enc);
  }
  fs.copyFileSync(enc, path.join(dist, 'songs', f));
  if (c.analysis) fs.copyFileSync(path.join(pub, 'songs', c.analysis), path.join(dist, 'songs', c.analysis));
}
fs.writeFileSync(path.join(dist, 'songs', 'catalog.json'), JSON.stringify({ ...catalog, songs }));

// the bridge installs window.MaestroNative and then starts the game modules itself
await build({
  entryPoints: [path.join(here, 'bridge.src.js')], outfile: path.join(dist, 'js', 'toss-bridge.js'),
  bundle: true, format: 'esm', target: 'es2020', minify: true, external: ['./app.js', './story.js'], logLevel: 'warning',
});
const htmlPath = path.join(dist, 'index.html');
let html = fs.readFileSync(htmlPath, 'utf8');
const tags = '<script type="module" src="js/app.js"></script>\n<script type="module" src="js/story.js"></script>';
if (!html.includes(tags)) throw new Error('index.html: game script tags not found');
html = html.replace(tags, '<script type="module" src="js/toss-bridge.js"></script>').replace(/<link rel="manifest"[^>]*>\n?/, '');
fs.writeFileSync(htmlPath, html);
fs.rmSync(path.join(dist, 'manifest.webmanifest'), { force: true });

let total = 0;
const walk = (d) => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, n.name); if (n.isDirectory()) walk(p); else total += fs.statSync(p).size; } };
walk(dist);
console.log(`dist: ${songs.length} songs @ ${BITRATE} kbps, ${(total / 1e6).toFixed(1)} MB`);
if (total > LIMIT) { console.error('bundle is over the 100 MB limit'); process.exit(1); }
