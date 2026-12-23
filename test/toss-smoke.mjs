// Smoke test of the Apps in Toss bundle (toss/dist) in headless Chrome, outside the Toss app:
// the bridge must install MaestroNative, the game must boot, and a story song must start playing.
//   node toss/build.mjs && node test/toss-smoke.mjs
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'toss', 'dist');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9471, WEB = 8799;
const MIME = { html: 'text/html', js: 'text/javascript', json: 'application/json', css: 'text/css', m4a: 'audio/mp4', woff2: 'font/woff2', png: 'image/png', jpg: 'image/jpeg', wav: 'audio/wav' };
const server = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
  if (!f.startsWith(root) || !fs.existsSync(f)) { r.writeHead(404); r.end(); return; }
  r.writeHead(200, { 'Content-Type': MIME[f.split('.').pop()] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
}).listen(WEB, '127.0.0.1');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-toss-'));
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--autoplay-policy=no-user-gesture-required', '--window-size=412,915', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let ws, id = 0; const wait = new Map(); const errors = [];
async function connect() {
  for (let i = 0; i < 50; i++) {
    try { const l = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); const p = l.find(t => t.type === 'page'); if (p) { ws = new WebSocket(p.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r); return; } } catch { /* not up yet */ }
    await sleep(200);
  }
  throw new Error('chrome did not start');
}
const send = (method, params = {}) => new Promise(r => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval failed'); return r.result.value; };
let pass = 0, fail = 0;
const check = (name, ok, info = '') => { ok ? pass++ : fail++; console.log(`${ok ? '✅' : '❌'} ${name}${info ? '  — ' + info : ''}`); };
try {
  await connect();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { wait.get(d.id)?.(d.result || d); wait.delete(d.id); }
    else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
    else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push(d.params.args.map(a => a.value ?? a.description).join(' '));
    else if (d.method === 'Network.loadingFailed' ) errors.push('load failed: ' + d.params.errorText); };
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await send('Page.navigate', { url: `http://127.0.0.1:${WEB}/` });
  for (let i = 0; i < 60 && !(await ev('!!(window.__maestro && window.MAESTRO_API && window.storyManager)').catch(() => false)); i++) await sleep(250);
  check('bridge installed the native interface', await ev('!!window.MaestroNative && window.MAESTRO_SHELL === "toss"'));
  check('game and story modules started', await ev('!!(window.__maestro && window.storyManager)'));
  const cat = await ev('fetch("songs/catalog.json").then(r => r.json()).then(c => ({ n: c.songs.length, variants: c.songs.filter(s => s.variantOf).length }))');
  check('catalog holds the 40 story songs, no missing variants', cat.n === 40 && cat.variants === 0, JSON.stringify(cat));
  const save = await ev(`(() => { const N = window.MaestroNative; N.request('POST', '/api/save', JSON.stringify({ key: 'bests', value: { t: 1 } })); return JSON.parse(N.request('GET', '/api/save', '')).body; })()`);
  check('save round-trips through the bridge', save?.bests?.t === 1);
  const sc = await ev(`JSON.parse(window.MaestroNative.request('POST', '/api/scores', JSON.stringify({ name: 'BOT', score: 900000, level: 4, song: 'abc123', acc: 98.5, counts: { perfect: 10 } }))).body`);
  const rk = await ev(`JSON.parse(window.MaestroNative.request('GET', '/api/ranking', '')).body.rows`);
  check('score submit and overall ranking', sc.ok && sc.rank === 1 && rk[0]?.name === 'BOT' && rk[0].total === 1012500, JSON.stringify(rk[0]));
  check('exit confirmation opens and back closes it', await ev(`(() => { window.__mbConfirmExit(() => {}); const open = !document.querySelector('#exitModal').hidden; const handled = window.__mbBack(); return open && handled && document.querySelector('#exitModal').hidden; })()`));
  const file = await ev('fetch("songs/catalog.json").then(r => r.json()).then(c => c.songs[0].file)');
  await ev(`(async () => { await window.MAESTRO_API.playBuiltin(${JSON.stringify(file)}); return true; })()`).catch(e => errors.push(String(e)));
  for (let i = 0; i < 80 && !(await ev('document.querySelector("#song").classList.contains("active")')); i++) await sleep(250);
  await ev('document.querySelector("#playBtn").click(); true');
  let st = null;
  for (let i = 0; i < 80; i++) { st = await ev('(() => { const g = window.__maestro.game; return g ? { state: g.state, notes: g.notes.length, t: g.songTime() } : null; })()').catch(() => null); if (st && st.state === 'playing' && st.t > 0.5) break; await sleep(250); }
  check('a story song decodes and plays', !!st && st.state === 'playing' && st.notes > 50 && st.t > 0.5, JSON.stringify(st));
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(os.tmpdir(), 'mb-toss-play.png'), Buffer.from(shot.data, 'base64'));
  check('no console errors', errors.length === 0, errors.slice(0, 4).join(' | '));
} finally {
  chrome.kill(); server.close(); try { ws?.close(); } catch { /* closed */ }
  console.log(`\n${pass}/${pass + fail} checks passed — screenshot ${path.join(os.tmpdir(), 'mb-toss-play.png')}`);
  process.exit(fail ? 1 : 0);
}
