// Mobile E2E: touch emulation, portrait → rotate hint → landscape play with real touch taps.
//   node test/e2e-mobile.mjs [outDir]
// Requires the server running on 127.0.0.1:8765 and cache/test_128bpm.wav (node test/make-wav.mjs).
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const OUT = process.argv[2] || path.join(os.tmpdir(), 'linkbeat-e2e');
fs.mkdirSync(OUT, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9334;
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


async function setView(w, h) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true, screenOrientation: w > h ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 } });
  await sleep(500);
}
async function tap(x, y) {
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await sleep(40);
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

try {
  await connect();
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' });
  await setView(390, 844);
  await send('Page.navigate', { url: BASE });
  await waitFor(`document.readyState === 'complete' && !!window.__linkbeat`);
  await sleep(1200);
  check('coarse pointer detected', await ev(`matchMedia('(pointer: coarse)').matches`));
  await shot('m01-home-portrait');
  const overflow = await ev(`document.documentElement.scrollWidth - innerWidth`);
  check('no horizontal scroll on phone', overflow <= 0, `overflow ${overflow}px`);

  await importFile('cache/test_128bpm.wav');
  await waitFor(`document.querySelector('#song').classList.contains('active')`, 30000, 'song screen');
  await sleep(600);
  await shot('m02-song-portrait');
  check('mobile tip visible', await ev(`!document.querySelector('#mobileTip').hidden`));
  const overflow2 = await ev(`document.documentElement.scrollWidth - innerWidth`);
  check('song screen fits phone width', overflow2 <= 0, `overflow ${overflow2}px`);
  await ev(`window.scrollTo(0, 99999); true`); await sleep(300);
  await shot('m03-song-portrait-bottom');

  // Lv.3 in portrait → rotate hint, game waits
  await ev(`document.querySelector('.lv[data-level="3"]').click(); window.scrollTo(0,0); true`);
  await sleep(300);
  await ev(`document.querySelector('#playBtn').click(); true`);
  await sleep(1200);
  await shot('m04-rotate-hint');
  const waiting = await ev(`({ hint: !document.querySelector('#rotateHint').hidden, state: __linkbeat.game && __linkbeat.game.state })`);
  check('portrait shows rotate hint and holds the game', waiting.hint && waiting.state === 'idle', JSON.stringify(waiting));

  // rotate → starts automatically
  await setView(844, 390);
  await waitFor(`__linkbeat.game && __linkbeat.game.state === 'playing'`, 5000, 'auto start after rotate');
  check('rotating to landscape starts the game', true);
  await sleep(4500);
  await shot('m05-play-landscape');

  // real touch taps at the right moment on the right lane
  const tapped = await ev(`(async () => {
    const g = __linkbeat.game; const before = g.counts.perfect + g.counts.great + g.counts.good;
    return { before, laneW: g.laneW, hwX: g.hwX, hitY: g.hitY, touch: g.touch };
  })()`);
  check('touch layout (big pads)', tapped.touch && tapped.laneW >= 100, `laneW ${tapped.laneW}px`);
  let hits = 0;
  for (let i = 0; i < 12; i++) {
    // wait until the next note is ~0 ms from the line, then tap its lane
    const info = await ev(`(async () => { const g = __linkbeat.game; if (!g || g.state !== 'playing') return null;
      const t = g.gameTime(); const n = g.notes.find(n => !n.head && n.t > t + 0.12); if (!n) return null;
      return { wait: (n.t - t) / g.rate, x: g.hwX + (n.lane + 0.5) * g.laneW, y: g.hitY + 20 }; })()`);
    if (!info) break;
    await sleep(Math.max(0, info.wait * 1000 - 45)); // CDP round trip ≈ tens of ms
    await tap(info.x, info.y);
  }
  await sleep(300);
  const after = await ev(`(() => { const g = __linkbeat.game; return g ? { ...g.counts } : null; })()`);
  hits = after ? after.perfect + after.great + after.good : 0;
  check('touch taps are judged as hits', hits - tapped.before >= 6, JSON.stringify(after));
  await shot('m06-play-touch');

  // back to portrait mid-song → auto pause + hint
  await setView(390, 844);
  await sleep(600);
  const paused = await ev(`({ state: __linkbeat.game && __linkbeat.game.state, hint: !document.querySelector('#rotateHint').hidden })`);
  check('rotating to portrait mid-song pauses', paused.state === 'paused' && paused.hint, JSON.stringify(paused));
  await shot('m07-paused-portrait');
  await setView(844, 390);
  await sleep(600);
  check('rotating back hides hint, pause menu remains', await ev(`document.querySelector('#rotateHint').hidden && !document.querySelector('#pauseOverlay').hidden`));
  await shot('m08-pause-landscape');
  await ev(`document.querySelector('#quitBtn').click(); true`);
  await sleep(500);
  await shot('m09-song-landscape');

  // results on phone: play Lv.1 practice autoplay quickly from 85 %
  await setView(390, 844);
  await ev(`(() => { document.querySelector('.mode-tab[data-mode="practice"]').click(); document.querySelector('.lv[data-level="1"]').click();
    const a = document.querySelector('#pAuto'); a.checked = true; a.dispatchEvent(new Event('change'));
    const s = document.querySelector('#pStart'); s.value = 0.85; s.dispatchEvent(new Event('input')); return true; })()`);
  await ev(`document.querySelector('#playBtn').click(); true`);
  await sleep(800);
  await ev(`document.querySelector('#rotateSkip').click(); true`);
  await waitFor(`document.querySelector('#result').classList.contains('active')`, 40000, 'result');
  await sleep(1200);
  await shot('m10-result-portrait');
  const overflow3 = await ev(`document.documentElement.scrollWidth - innerWidth`);
  check('result fits phone width', overflow3 <= 0, `overflow ${overflow3}px`);
  await ev(`document.querySelector('[data-open=settings]') && true`);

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
