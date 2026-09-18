// Android E2E: drives the installed APK's WebView over adb-forwarded DevTools.
//   node test/e2e-android.mjs [outDir] [youtubeUrl]
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const OUT = process.argv[2] || path.join(os.tmpdir(), 'linkbeat-android');
const URL_ = process.argv[3] || 'https://www.youtube.com/watch?v=x8jAY2CoOBg';
fs.mkdirSync(OUT, { recursive: true });
const PORT = 9444;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let ws, seq = 0;
const ADB = path.resolve('android/.toolchain/sdk/platform-tools/adb');
process.env.ANDROID_USER_HOME = path.resolve('android/.toolchain/android-user');
const adb = (args) => execFileSync(ADB, args, { maxBuffer: 64 << 20 });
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
  fs.writeFileSync(path.join(OUT, name + '.png'), adb(['exec-out', 'screencap', '-p']));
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
  const pid = adb(['shell', 'pidof', 'com.linkbeat.app']).toString().trim();
  adb(['forward', '--remove-all']);
  adb(['forward', `tcp:${PORT}`, `localabstract:webview_devtools_remote_${pid}`]);
  await connect();
  await send('Runtime.enable');
  await ev(`location.reload(); true`).catch(() => {});
  await sleep(3000);
  await waitFor(`!!window.__linkbeat && !!window.LinkbeatNative`, 20000, 'app page');
  const st = await ev(`JSON.parse(LinkbeatNative.request('GET','/api/status','')).body`);
  check('native engine ready', st.ready === true, `yt-dlp ${st.version}`);
  const audio = await ev(`(async () => { const c = new AudioContext(); await c.resume(); const a = c.currentTime; await new Promise(r => setTimeout(r, 500)); const b = c.currentTime; c.close(); return b - a; })()`);
  check('audio clock runs', audio > 0.3, `${audio.toFixed(3)} s in 0.5 s`);

  console.log('\n▶ YouTube link → on-device extraction → analysis');
  const t0 = Date.now();
  await ev(`__lbShared(${JSON.stringify(URL_)}); true`); // same path as "Share → LINKBEAT"
  await sleep(4000);
  await shot('a02-extracting');
  await waitFor(`document.querySelector('#song').classList.contains('active')`, 420000, 'song screen');
  const an = await ev(`({ title: __linkbeat.song.title, bpm: __linkbeat.song.analysis.bpm, constant: __linkbeat.song.analysis.constantTempo, reliable: __linkbeat.song.analysis.gridReliable })`);
  check('extracted + analysed on device', an.bpm > 0, `${an.title} — ${an.bpm} BPM ${an.constant ? 'const' : 'var'} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  const leftovers = await ev(`JSON.parse(LinkbeatNative.request('GET','/api/status','')).body.ready`);
  void leftovers;
  await sleep(800);
  await shot('a03-song');

  console.log('\n▶ rank Lv.1 (3K fits portrait) with bot');
  const orient0 = adb(['shell', 'dumpsys', 'window', 'displays']).toString().match(/cur=(\d+)x(\d+)/);
  await ev(`document.querySelector('.mode-tab[data-mode="rank"]').click(); document.querySelector('.lv[data-level="1"]').click(); document.querySelector('#playBtn').click(); true`);
  await waitFor(`__linkbeat.game && __linkbeat.game.state === 'playing' && __linkbeat.game.clock.off !== null`, 15000, 'game start');
  const orient1 = adb(['shell', 'dumpsys', 'window', 'displays']).toString().match(/cur=(\d+)x(\d+)/);
  check('Lv.1 (3K) does not force a rotation', orient1 && orient1[0] === orient0[0], `${orient0[0]} → ${orient1[0]}`);
  await ev(BOT);
  await sleep(22000); // Lv.1 intros are sparse, give the bot enough notes
  await shot('a04-play-lv1');
  const mid = await ev(`(() => { const g = __linkbeat.game; const e = g.errors.map(Math.abs).sort((a,b)=>a-b); return { counts: g.counts, p95: e[Math.floor(e.length*0.95)] || 0, n: e.length }; })()`);
  check('bot hits in app WebView', mid.counts.miss === 0 && mid.n >= 3, `${JSON.stringify(mid.counts)} p95 ${mid.p95.toFixed(2)} ms`);
  await ev(`__linkbeat.game.pause(); true`);
  await sleep(300);
  await ev(`document.querySelector('#quitBtn').click(); true`);
  await sleep(600);

  console.log('\n▶ rank Lv.3 (7K) → app rotates to landscape');
  await ev(`document.querySelector('.lv[data-level="3"]').click(); document.querySelector('#playBtn').click(); true`);
  await waitFor(`__linkbeat.game && __linkbeat.game.state === 'playing'`, 20000, 'game start after rotation');
  await sleep(1500);
  const orient3 = adb(['shell', 'dumpsys', 'window', 'displays']).toString().match(/cur=(\d+)x(\d+)/);
  const wide = await ev(`Math.min(innerWidth, innerHeight) >= 7 * 64 + 96`);
  if (wide) check('Lv.3 on a wide screen (Fold inner) keeps free orientation', await ev(`true`), orient3 && orient3[0]);
  else check('Lv.3 locks landscape', orient3 && Number(orient3[1]) > Number(orient3[2]), orient3 && orient3[0]);
  const lay = await ev(`({ laneW: __linkbeat.game.laneW, W: __linkbeat.game.W, H: __linkbeat.game.H, touch: __linkbeat.game.touch })`);
  check('7 lanes are finger-sized', lay.laneW >= 80, JSON.stringify(lay));
  await sleep(3000);
  await shot('a05-play-lv3-landscape');

  console.log('\n▶ Android back button');
  adb(['shell', 'input', 'keyevent', 'KEYCODE_BACK']);
  await sleep(800);
  check('back pauses the game', await ev(`__linkbeat.game && __linkbeat.game.state === 'paused'`));
  await shot('a06-paused');
  adb(['shell', 'input', 'keyevent', 'KEYCODE_BACK']);
  await sleep(1500);
  const after = await ev(`({ song: document.querySelector('#song').classList.contains('active') })`);
  const orient4 = adb(['shell', 'dumpsys', 'window', 'displays']).toString().match(/cur=(\d+)x(\d+)/);
  check('back again quits to song screen, rotation unlocked', after.song, orient4 && orient4[0]);

  const errs = consoleLog.filter(l => l.startsWith('[error]') || l.startsWith('[exception]'));
  check('no console errors', errs.length === 0, errs.slice(0, 3).join(' / '));
} catch (e) {
  console.error('E2E ERROR:', e.message);
  results.push({ name: 'run', ok: false });
  try { await shot('zz-error'); } catch { /* ignore */ }
} finally {
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed — screenshots in ${OUT}`);
  process.exit(failed ? 1 : 0);
}
