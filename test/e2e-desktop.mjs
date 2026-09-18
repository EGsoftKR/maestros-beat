// Desktop E2E: launches the packaged app and drives it over its remote debugging port.
//   node test/e2e-desktop.mjs [outDir] [url]
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const OUT = process.argv[2] || path.join(os.tmpdir(), 'linkbeat-desktop');
const URL_ = process.argv[3] || 'https://www.youtube.com/watch?v=x8jAY2CoOBg';
fs.mkdirSync(OUT, { recursive: true });
const PORT = 9555;
const APP = path.resolve('desktop/release/mac-arm64/LINKBEAT.app/Contents/MacOS/LINKBEAT');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-user-'));
const chrome = spawn(APP, [`--remote-debugging-port=${PORT}`, '--user-data-dir=' + userData], { stdio: 'ignore' });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let ws, seq = 0;
const pending = new Map();
const consoleLog = [];

async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find(t => t.type === 'page');
      if (page) {
        ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
        ws.onmessage = (m) => {
          const d = JSON.parse(m.data);
          if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); }
          if (d.method === 'Runtime.consoleAPICalled') consoleLog.push(`[${d.params.type}] ` + d.params.args.map(a => a.value ?? a.description).join(' '));
          if (d.method === 'Runtime.exceptionThrown') consoleLog.push('[exception] ' + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text));
        };
        return;
      }
    } catch { /* not up yet */ }
    await sleep(200);
  }
  throw new Error('chrome did not start');
}
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64'));
  console.log('  📸', name);
}
async function key(code, keyName) {
  const k = keyName || (code.startsWith('Key') ? code.slice(3).toLowerCase() : code.startsWith('Digit') ? code.slice(5) : code);
  const vk = { Enter: 13, Escape: 27, Space: 32 }[code] || k.toUpperCase().charCodeAt(0);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', code, key: code === 'Enter' ? 'Enter' : code === 'Escape' ? 'Escape' : k, windowsVirtualKeyCode: vk, text: code === 'Enter' ? '\r' : undefined });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: k, windowsVirtualKeyCode: vk });
}
async function waitFor(expr, ms = 20000, label = expr) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await ev(expr)) return; await sleep(100); }
  throw new Error('timeout waiting for ' + label);
}

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? '  ✅' : '  ❌'} ${name}${detail ? '  — ' + detail : ''}`); };

// In-page bot: presses lanes exactly at note times through real KeyboardEvents.
const BOT = `(() => {
  const S = window.__linkbeat, g = S.game;
  const notes = g.notes.slice();
  let i = 0; const holds = [];
  const perfFor = (t) => {
    // invert: gameTime(perf) = anchorPos + (perf/1000 + clock.off - anchorCtx) * rate - offset
    return ((t + g.offset - g.anchorPos) / g.rate + g.anchorCtx - g.clock.off) * 1000;
  };
  const fire = (type, code) => window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));
  const jitter = window.__botJitter || 0;
  function tick() {
    if (!S.game || S.game !== g || g.state === 'dead' || g.state === 'finished') return;
    if (g.clock.off === null) { requestAnimationFrame(tick); return; }
    const now = performance.now();
    while (i < notes.length && perfFor(notes[i].t) + jitter <= now) {
      const n = notes[i++];
      fire('keydown', g.keys[n.lane]);
      if (n.d > 0) holds.push({ end: n.t + n.d, code: g.keys[n.lane] });
      else setTimeout(() => fire('keyup', g.keys[n.lane]), 30);
    }
    for (let h = holds.length - 1; h >= 0; h--) if (perfFor(holds[h].end) <= now) { fire('keyup', holds[h].code); holds.splice(h, 1); }
    setTimeout(tick, 0);
  }
  tick();
  return notes.length;
})()`;


try {
  await connect();
  await send('Runtime.enable');
  await waitFor(`!!window.__linkbeat`, 30000, 'app boot');
  const st = await ev(`(async () => (await fetch('/api/status')).json())()`);
  check('bundled engine ready, no external server', st.desktop === true && st.ytdlp === true, JSON.stringify(st));
  check('served from 127.0.0.1', (await ev(`location.origin`)).startsWith('http://127.0.0.1:'), await ev(`location.origin`));
  await sleep(600);
  await shot('d01-home');

  console.log('\n▶ YouTube → bundled yt-dlp + QuickJS → analysis');
  const t0 = Date.now();
  await ev(`document.querySelector('#linkInput').value = ${JSON.stringify(URL_)}; document.querySelector('#linkForm').requestSubmit(); true`);
  await sleep(3000);
  await shot('d02-extracting');
  await waitFor(`document.querySelector('#song').classList.contains('active')`, 300000, 'song screen');
  const an = await ev(`({ title: __linkbeat.song.title, bpm: __linkbeat.song.analysis.bpm, dur: __linkbeat.song.analysis.duration })`);
  check('extracted + analysed locally', an.bpm > 0, `${an.title.slice(0, 40)} — ${an.bpm} BPM (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  await sleep(500);
  await shot('d03-song');

  console.log('\n▶ play Lv.2 with bot');
  await ev(`document.querySelector('.lv[data-level="2"]').click(); document.querySelector('#playBtn').click(); true`);
  await waitFor(`__linkbeat.game && __linkbeat.game.state === 'playing' && __linkbeat.game.clock.off !== null`, 20000, 'game start');
  await ev(BOT);
  await sleep(15000);
  await shot('d04-play');
  const r = await ev(`(() => { const g = __linkbeat.game; const e = g.errors.map(Math.abs).sort((a,b)=>a-b); return { counts: g.counts, n: e.length, p95: e[Math.floor(e.length*0.95)] || 0, score: g.score }; })()`);
  check('judging works in the desktop app', r.counts.miss === 0 && r.n > 20, `${JSON.stringify(r.counts)} p95 ${r.p95.toFixed(2)} ms`);
  await ev(`__linkbeat.game.pause(); true`);
  await sleep(400);
  await shot('d05-paused');

  const errs = consoleLog.filter(l => l.startsWith('[error]') || l.startsWith('[exception]'));
  check('no console errors', errs.length === 0, errs.slice(0, 2).join(' / '));
} catch (e) {
  console.error('E2E ERROR:', e.message);
  results.push({ name: 'run', ok: false });
  try { await shot('zz-error'); } catch { /* ignore */ }
} finally {
  chrome.kill();
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed — screenshots in ${OUT}`);
  process.exit(failed ? 1 : 0);
}
