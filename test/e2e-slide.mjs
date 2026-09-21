// Slide-hold test: keyboard bot on Lv.2, then a real touch drag across lanes.
//   node test/e2e-slide.mjs [outDir]
// Requires the server running on 127.0.0.1:8765 and cache/test_128bpm.wav (node test/make-wav.mjs).
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const OUT = process.argv[2] || path.join(os.tmpdir(), 'linkbeat-e2e');
fs.mkdirSync(OUT, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9336;
const BASE = 'http://127.0.0.1:8765/';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-prof-'));
const W = Number(process.env.W || 1440), H = Number(process.env.H || 900);

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--autoplay-policy=no-user-gesture-required', `--window-size=${W},${H}`, '--no-first-run', '--mute-audio',
  'about:blank',
], { stdio: 'ignore' });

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
// same path as a player picking a file: the real <input type=file>, fed through DevTools
async function importFile(file) {
  const { root } = await send('DOM.getDocument');
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#fileInput' });
  await send('DOM.setFileInputFiles', { nodeId, files: [path.resolve(file)] });
}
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


const touch = (type, pts) => send('Input.dispatchTouchEvent', { type, touchPoints: pts });

try {
  await connect();
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 420, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Page.navigate', { url: BASE });
  await waitFor(`document.readyState === 'complete' && !!window.__linkbeat`);
  await sleep(800);
  await importFile('cache/test_128bpm.wav');
  await waitFor(`document.querySelector('#song').classList.contains('active')`, 40000, 'song screen');

  // ---- keyboard bot through every slide of Lv.2 (practice, so nothing can fail the run)
  await ev(`(() => { document.querySelector('.mode-tab[data-mode="practice"]').click(); document.querySelector('.lv[data-level="2"]').click(); return true; })()`);
  await sleep(300);
  const slides = await ev(`(() => { const S = __linkbeat; const ch = [...S.chartCache.values()].find(c => c.level === 2 && c.notes.some(n => n.slideTo !== undefined)); window.__ch = ch; return ch ? ch.notes.filter(n => n.slideTo !== undefined).map(n => ({ t: n.t, lane: n.lane, to: n.slideTo, d: n.d })) : []; })()`);
  check('Lv.2 chart contains slide holds', slides.length > 0, `${slides.length} slides, first at ${slides[0]?.t}s lane ${slides[0]?.lane}→${slides[0]?.to}`);
  const first = slides[0];
  const startFrac = Math.max(0, (first.t - 6) / (await ev(`__linkbeat.song.analysis.duration`)));
  await ev(`(() => { const s = document.querySelector('#pStart'); s.value = ${startFrac}; s.dispatchEvent(new Event('input')); const a = document.querySelector('#pAuto'); a.checked = false; a.dispatchEvent(new Event('change')); document.querySelector('#playBtn').click(); return true; })()`);
  await sleep(600);
  await ev(`document.querySelector('#rotateSkip') && !document.querySelector('#rotateHint').hidden && document.querySelector('#rotateSkip').click(); true`);
  await waitFor(`__linkbeat.game && __linkbeat.game.state === 'playing' && __linkbeat.game.clock.off !== null`, 15000, 'game start');
  await ev(BOT);
  // screenshot while the slide bar is on screen
  await waitFor(`__linkbeat.game.gameTime() > ${first.t - 0.9}`, 30000, 'slide approaching');
  await shot('s01-slide-approaching');
  await waitFor(`__linkbeat.game.gameTime() > ${first.t + first.d - 0.55}`, 30000, 'hand-over visible');
  await shot('s01b-handover-bar');
  await waitFor(`__linkbeat.game.gameTime() > ${first.t + first.d + 0.15}`, 30000, 'slide passed');
  await shot('s02-slide-second-half');
  await waitFor(`__linkbeat.game.gameTime() > ${first.t + first.d * 2 + 1}`, 30000, 'slide done');
  const kb = await ev(`(() => { const g = __linkbeat.game; const a = g.notes.find(n => n.slideTo !== undefined && Math.abs(n.t - ${first.t}) < 1e-3); const b = g.notes.find(n => n.slideFrom !== undefined && Math.abs(n.t - (a.t + a.d)) < 1e-3); return { a: [a.head, a.tail], b: [b.head, b.tail], miss: g.counts.miss }; })()`);
  check('keyboard: both halves of the slide judged PERFECT', kb.a.join() === 'perfect,perfect' && kb.b.join() === 'perfect,perfect' && kb.miss === 0, JSON.stringify(kb));
  await ev(`__linkbeat.game.pause(); document.querySelector('#quitBtn').click(); true`);
  await sleep(500);

  // ---- real touch: press lane A, drag the same finger to lane B at the hand-over, lift at the end
  const second = slides[1] || first;
  const frac2 = Math.max(0, (second.t - 5) / (await ev(`__linkbeat.song.analysis.duration`)));
  await ev(`(() => { const s = document.querySelector('#pStart'); s.value = ${frac2}; s.dispatchEvent(new Event('input')); document.querySelector('#playBtn').click(); return true; })()`);
  await sleep(600);
  await ev(`document.querySelector('#rotateSkip') && !document.querySelector('#rotateHint').hidden && document.querySelector('#rotateSkip').click(); true`);
  await waitFor(`__linkbeat.game && __linkbeat.game.state === 'playing' && __linkbeat.game.clock.off !== null`, 15000, 'game start 2');
  const geo = await ev(`(() => { const g = __linkbeat.game; const r = g.canvas.getBoundingClientRect(); return { x0: r.left + g.hwX, laneW: g.laneW, y: r.top + g.hitY + 30 }; })()`);
  const X = (lane) => geo.x0 + (lane + 0.5) * geo.laneW;
  const until = async (t) => { const left = await ev(`(${t} - __linkbeat.game.gameTime()) / __linkbeat.game.rate`); await sleep(Math.max(0, left * 1000 - 30)); };
  await until(second.t);
  await touch('touchStart', [{ x: X(second.lane), y: geo.y, id: 1 }]);
  await until(second.t + second.d);
  // drag in a few steps like a finger would
  for (let k = 1; k <= 4; k++) await touch('touchMove', [{ x: X(second.lane) + (X(second.to) - X(second.lane)) * k / 4, y: geo.y, id: 1 }]);
  const d2 = await ev(`(() => { const g = __linkbeat.game; const b = g.notes.find(n => n.slideFrom !== undefined && Math.abs(n.t - ${second.t + second.d}) < 1e-3); return b.d; })()`);
  await shot('s03-touch-slide-held');
  await until(second.t + second.d + d2);
  await touch('touchEnd', []);
  await sleep(500);
  const tc = await ev(`(() => { const g = __linkbeat.game; const a = g.notes.find(n => n.slideTo !== undefined && Math.abs(n.t - ${second.t}) < 1e-3); const b = g.notes.find(n => n.slideFrom !== undefined && Math.abs(n.t - (a.t + a.d)) < 1e-3); return { a: [a.head, a.tail], b: [b.head, b.tail] }; })()`);
  const okJ = (j) => j === 'perfect' || j === 'great' || j === 'good';
  check('touch drag: first half held, second half caught by sliding the finger', okJ(tc.a[0]) && tc.a[1] === 'perfect' && okJ(tc.b[0]) && tc.b[1] === 'perfect', JSON.stringify(tc));

  const errs = consoleLog.filter(l => l.startsWith('[error]') || l.startsWith('[exception]'));
  check('no console errors', errs.length === 0, errs.slice(0, 3).join(' / '));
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
