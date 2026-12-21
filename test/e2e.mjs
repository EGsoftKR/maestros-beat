// End-to-end browser test via the Chrome DevTools Protocol (headless, isolated profile).
//   node test/e2e.mjs [outDir]
// Requires the server running on 127.0.0.1:8765 and cache/test_128bpm.wav (node test/make-wav.mjs).
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const OUT = process.argv[2] || path.join(os.tmpdir(), 'maestros-beats-e2e');
fs.mkdirSync(OUT, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9333;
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
  const S = window.__maestro, g = S.game;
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
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: BASE });
  await waitFor(`document.readyState === 'complete' && !!window.__maestro`);
  await sleep(1200);
  await shot('01-home');

  // ---------------------------------------------------------- built-in songs
  console.log('\n▶ built-in songs');
  await waitFor(`document.querySelectorAll('#builtinGrid .song-card').length > 0`, 5000, 'built-in cards');
  // free play lists every story song (locked until cleared); credits cover the whole catalog, BGM sources included
  const bi = await ev(`(async () => { const st = await (await fetch('data/story.json')).json(); return { cards: document.querySelectorAll('#builtinGrid .song-card').length, locked: document.querySelectorAll('#builtinGrid .song-card.locked').length, storySongs: st.chapters.flatMap(c => c.episodes).filter(e => e.song).length, credits: document.querySelectorAll('#credits li').length }; })()`);
  check('free play lists story songs with credits', bi.cards === bi.storySongs && bi.credits >= bi.cards, JSON.stringify(bi));

  // ---------------------------------------------------------- file import
  console.log('\n▶ file → analyse');
  await importFile('cache/test_128bpm.wav');
  await sleep(600);
  await shot('02-loading');
  await waitFor(`document.querySelector('#song').classList.contains('active')`, 30000, 'song screen');
  await sleep(500);
  const an = await ev(`({ bpm: __maestro.song.analysis.bpm, constant: __maestro.song.analysis.constantTempo, dur: __maestro.song.analysis.duration })`);
  check('BPM detected in browser', Math.abs(an.bpm - 128) < 0.1, `${an.bpm} BPM, ${an.constant ? 'constant' : 'variable'}`);
  await shot('03-song-rank');

  // ---------------------------------------------------------- perfect bot, rank Lv.1
  console.log('\n▶ rank Lv.1 with in-page bot');
  await key('Digit1'); await sleep(200);
  await key('Enter');
  await waitFor(`__maestro.game && __maestro.game.state === 'playing' && __maestro.game.clock.off !== null`, 10000, 'game start');
  const nNotes = await ev(BOT);
  await sleep(9000);
  await shot('04-play-lv1');
  await waitFor(`document.querySelector('#result').classList.contains('active')`, 90000, 'result screen');
  await sleep(1300);
  const r1 = await ev(`({ ...__maestro.lastResult, errors: undefined, errStats: (() => { const e = __maestro.lastResult.errors; const a = e.map(Math.abs).sort((x,y)=>x-y); return { n: e.length, p50: a[a.length>>1], p95: a[Math.floor(a.length*0.95)], max: a[a.length-1] }; })() })`);
  check('all notes hit by bot', r1.counts.miss === 0, JSON.stringify(r1.counts));
  check('timing pipeline accurate (p95 < 12ms)', r1.errStats.p95 < 12, `p50 ${r1.errStats.p50.toFixed(2)}ms p95 ${r1.errStats.p95.toFixed(2)}ms max ${r1.errStats.max.toFixed(2)}ms`);
  check('score ≥ 990,000', r1.score >= 990000, `${r1.score} ${r1.grade} acc ${r1.acc}%`);
  await shot('05-result-lv1');

  // ranking submit
  await ev(`document.querySelector('#playerName').value = 'TESTBOT'; document.querySelector('#submitForm').requestSubmit(); true`);
  await sleep(1200);
  const board = await ev(`[...document.querySelectorAll('#resBoard li')].map(li => li.textContent.replace(/\\s+/g, ' ').trim())`);
  check('ranking submitted', board.some(b => b.includes('TESTBOT')), board.join(' | '));
  await shot('06-result-ranked');

  // ---------------------------------------------------------- game over, rank Lv.3 without input
  console.log('\n▶ rank Lv.3 with no input → game over');
  await key('Escape'); await sleep(400);
  await key('Digit4'); await sleep(300); // LV.4 = VIRTUOSO (7 keys)
  await shot('07-song-lv3');
  await key('Enter');
  await waitFor(`__maestro.game && __maestro.game.state === 'playing'`, 10000);
  await sleep(4000);
  await shot('08-play-lv3');
  await waitFor(`__maestro.game && __maestro.game.state === 'failed'`, 60000, 'fail');
  const fg = await ev(`({ lost: __maestro.game.dmg, units: __maestro.game.units, overall: __maestro.game.weightSum / __maestro.game.units })`);
  // a missed hold loses 2 units at once, so the crossing step can be 1 or 2
  check('fails exactly when misses empty the life gauge', fg.lost >= 0.35 * fg.units && fg.lost - 2 <= 0.35 * fg.units + 1e-9, `lost ${fg.lost} of ${fg.units}`);
  await sleep(450); await shot('09-gameover-a');
  await sleep(900); await shot('10-gameover-b');
  await waitFor(`document.querySelector('#result').classList.contains('active')`, 10000);
  await sleep(900);
  await shot('11-result-failed');
  check('failed result not rankable', await ev(`document.querySelector('#submitForm').hidden`));

  // ---------------------------------------------------------- practice mode
  console.log('\n▶ practice mode');
  await key('Escape'); await sleep(400);
  await key('KeyP'); await sleep(400);
  await shot('12-song-practice');
  await ev(`(() => { const r = document.querySelector('#pRate'); r.value = 0.75; r.dispatchEvent(new Event('input')); const a = document.querySelector('#pAuto'); a.checked = true; a.dispatchEvent(new Event('change')); return true; })()`);
  await key('Enter');
  await waitFor(`__maestro.game && __maestro.game.state === 'playing'`, 10000);
  await sleep(6000);
  const pg = await ev(`({ rate: __maestro.game.rate, auto: __maestro.game.autoplay, miss: __maestro.game.counts.miss, perfect: __maestro.game.counts.perfect })`);
  check('practice: 0.75× autoplay running', pg.rate === 0.75 && pg.auto && pg.perfect > 0 && pg.miss === 0, JSON.stringify(pg));
  await shot('13-play-practice');
  await key('Escape'); await sleep(500);
  await shot('14-paused');
  await ev(`document.querySelector('#quitBtn').click(); true`);
  await sleep(500);
  await ev(`(() => { const a = document.querySelector('#pAuto'); a.checked = false; a.dispatchEvent(new Event('change')); return true; })()`);

  // ---------------------------------------------------------- settings + key rebinding
  console.log('\n▶ settings');
  await ev(`document.querySelector('[data-open=settings]').click(); true`);
  await sleep(400);
  await shot('15-settings-general');
  await ev(`document.querySelector('#settingsModal .tab[data-tab="2"]').click(); true`);
  await sleep(200);
  await ev(`document.querySelector('#keybind button[data-lane="0"]').click(); true`);
  await key('KeyA'); await sleep(200);
  const k2 = await ev(`__maestro.settings.levels[2].keys.join(',')`);
  check('key rebinding (lane 1 → A)', k2.startsWith('KeyA'), k2);
  await key('Escape');
  await shot('16-settings-level2');
  await ev(`document.querySelector('#settingsModal [data-close]').click(); true`);

  // ---------------------------------------------------------- ranking modal
  await ev(`document.querySelector('[data-open=ranking]').click(); true`);
  await sleep(800);
  await shot('17-ranking');
  const ov = await ev(`document.querySelector('#rkOverallBody').textContent`);
  check('overall ranking shows player', ov.includes('TESTBOT'), ov.trim().slice(0, 80));

  const errs = consoleLog.filter(l => l.startsWith('[error]') || l.startsWith('[exception]'));
  check('no console errors', errs.length === 0, errs.slice(0, 3).join(' / '));
} catch (e) {
  console.error('E2E ERROR:', e.message);
  results.push({ name: 'run', ok: false });
  try { await shot('zz-error'); } catch { /* ignore */ }
} finally {
  console.log('\nconsole tail:\n' + consoleLog.slice(-8).join('\n'));
  chrome.kill();
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed — screenshots in ${OUT}`);
  process.exit(failed ? 1 : 0);
}
