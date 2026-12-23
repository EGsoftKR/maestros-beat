// Apps in Toss shell for Maestro's Beats. Bundled by build.mjs into dist/js/toss-bridge.js and loaded
// before the game: it installs window.MaestroNative (the same interface the Android shell exposes),
// restores the save from Toss native storage, then starts the game modules.
import {
  Storage, closeView, generateHapticFeedback, graniteEvent, setDeviceOrientation, setScreenAwakeMode,
  SafeAreaInsets, setIosSwipeGestureEnabled,
} from '@apps-in-toss/web-framework';

const SAVE_KEY = 'mb.save', SCORE_KEY = 'mb.scores';
const LEVEL_WEIGHT = { 1: 1, 4: 1.125, 2: 1.25, 3: 1.5 };
const quiet = (fn) => { try { const p = fn(); if (p && p.catch) p.catch(() => {}); } catch { /* outside Toss */ } };
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => {
  const s = JSON.stringify(v);
  try { localStorage.setItem(k, s); } catch { /* storage full or blocked */ }
  quiet(() => Storage.setItem(k, s)); // survives a WebView storage reset
};

function songBoard(all, song, level, limit = 50) {
  const best = new Map();
  for (const e of all) {
    if (e.song !== song || e.level !== level) continue;
    const cur = best.get(e.name);
    if (!cur || e.score > cur.score || (e.score === cur.score && e.acc > cur.acc)) best.set(e.name, e);
  }
  return [...best.values()].sort((a, b) => b.score - a.score || b.acc - a.acc || a.time - b.time).slice(0, limit);
}

function overallRanking(all, limit = 100) {
  const best = new Map(), plays = new Map();
  for (const e of all) {
    plays.set(e.name, (plays.get(e.name) || 0) + 1);
    const k = `${e.name}\u0000${e.song}\u0000${e.level}`;
    const cur = best.get(k);
    if (!cur || cur.score < e.score) best.set(k, e);
  }
  const players = new Map();
  for (const e of best.values()) {
    const p = players.get(e.name) || { total: 0, charts: 0, fc: 0, acc: 0 };
    p.total += Math.floor(e.score * (LEVEL_WEIGHT[e.level] || 1)); p.charts++; p.acc += e.acc; if (e.fc) p.fc++;
    players.set(e.name, p);
  }
  return [...players].map(([name, p]) => ({ name, total: p.total, charts: p.charts, fc: p.fc, avgAcc: Math.round(p.acc / p.charts * 100) / 100, plays: plays.get(name) || 0 }))
    .sort((a, b) => b.total - a.total || b.avgAcc - a.avgAcc).slice(0, limit);
}

function submitScore(p) {
  const name = String(p.name || '').trim().slice(0, 16);
  if (!name) throw new Error('이름을 입력하세요');
  const score = Number.isInteger(p.score) ? p.score : -1;
  if (score < 0 || score > 1000000) throw new Error('잘못된 점수');
  const level = Number(p.level);
  if (!(level in LEVEL_WEIGHT)) throw new Error('잘못된 레벨');
  const song = String(p.song || '').replace(/[^0-9a-f]/g, '').slice(0, 64);
  if (!song) throw new Error('잘못된 곡 ID');
  const c = p.counts || {};
  const entry = {
    id: Math.random().toString(16).slice(2, 14), song, songTitle: String(p.songTitle || '').slice(0, 120), level, name, score,
    acc: Math.round((Number(p.acc) || 0) * 100) / 100, maxCombo: p.maxCombo | 0, grade: String(p.grade || '').slice(0, 3), fc: !!p.fc,
    counts: { perfect: c.perfect | 0, great: c.great | 0, good: c.good | 0, miss: c.miss | 0 }, custom: !!p.custom, time: Math.floor(Date.now() / 1000),
  };
  let all = read(SCORE_KEY, []);
  all.push(entry);
  if (all.length > 4000) { // keep storage bounded: every best survives, the oldest other plays go
    const keep = new Set(); const best = new Map();
    for (const e of all) { const k = `${e.name}\u0000${e.song}\u0000${e.level}`; const cur = best.get(k); if (!cur || cur.score < e.score) best.set(k, e); }
    for (const e of best.values()) keep.add(e.id);
    all = all.filter((e, i) => keep.has(e.id) || i >= all.length - 1000);
  }
  write(SCORE_KEY, all);
  const rows = songBoard(all, song, level);
  const i = rows.findIndex(r => r.name === name);
  return { ok: true, rank: i < 0 ? null : i + 1, total: rows.length, personalBest: i >= 0 && rows[i].id === entry.id, rows };
}

function route(method, path, body) {
  const u = new URL(path, 'https://local');
  const p = u.pathname;
  if (method === 'GET' && p === '/api/status') return { ok: true, native: true, haptics: true };
  if (method === 'GET' && p === '/api/save') return read(SAVE_KEY, {});
  if (method === 'POST' && p === '/api/save') {
    if (body.key !== 'settings' && body.key !== 'bests') throw new Error('잘못된 저장 항목');
    const db = read(SAVE_KEY, {}); db[body.key] = body.value; write(SAVE_KEY, db);
    return { ok: true };
  }
  if (method === 'GET' && p === '/api/scores') return { rows: songBoard(read(SCORE_KEY, []), u.searchParams.get('song') || '', Number(u.searchParams.get('level')) || 0) };
  if (method === 'POST' && p === '/api/scores') return submitScore(body);
  if (method === 'GET' && p === '/api/ranking') return { rows: overallRanking(read(SCORE_KEY, [])) };
  const e = new Error('not found'); e.status = 404; throw e;
}

let orient = 'portrait';
window.MaestroNative = {
  request(method, path, body) {
    try { return JSON.stringify({ status: 200, body: route(method, path, body ? JSON.parse(body) : {}) }); }
    catch (e) { return JSON.stringify({ status: e.status || 400, body: { error: e.message } }); }
  },
  setOrientation(mode) {
    const type = mode === 'landscape' ? 'landscape' : 'portrait';
    if (type === orient) return;
    orient = type;
    quiet(() => setDeviceOrientation({ type }));
  },
  // called with 'high' when a song starts and 'normal' when it ends: keep the screen on while playing
  setFrameRate(mode) { quiet(() => setScreenAwakeMode({ enabled: mode === 'high' })); },
  hasHaptics: () => true,
  haptic(strength) { quiet(() => generateHapticFeedback({ type: strength >= 2 ? 'tap' : 'tickWeak' })); },
};
window.MAESTRO_SHELL = 'toss';

// safe area (status bar, Toss navigation bar, notch) → the CSS variables the game already reads
function applyInsets(i) {
  if (!i) return;
  const s = document.documentElement.style;
  for (const k of ['top', 'right', 'bottom', 'left']) s.setProperty('--n-' + k, (Number(i[k]) || 0) + 'px');
  window.dispatchEvent(new Event('resize'));
}
quiet(() => { applyInsets(SafeAreaInsets.get()); SafeAreaInsets.subscribe({ onEvent: applyInsets }); });
quiet(() => setIosSwipeGestureEnabled({ isEnabled: false })); // an edge swipe must not close the game mid-song

// system back: the game handles it screen by screen; at the title it asks before leaving
function confirmExit() {
  const leave = () => { window.dispatchEvent(new Event('pagehide')); quiet(() => closeView()); };
  if (window.__mbConfirmExit) window.__mbConfirmExit(leave); else leave();
}
quiet(() => graniteEvent.addEventListener('backEvent', {
  onEvent: () => { let handled = false; try { handled = !!window.__mbBack?.(); } catch { /* not ready */ } if (!handled) confirmExit(); },
}));
window.addEventListener('pagehide', () => { quiet(() => setDeviceOrientation({ type: 'portrait' })); quiet(() => setScreenAwakeMode({ enabled: false })); });

// A cleared WebView loses localStorage: bring the save back from Toss storage before the game reads it.
async function restore() {
  for (const k of [SAVE_KEY, SCORE_KEY]) {
    if (localStorage.getItem(k) !== null) continue;
    try {
      const v = await Promise.race([Storage.getItem(k), new Promise(r => setTimeout(() => r(null), 1500))]);
      if (v) localStorage.setItem(k, v);
    } catch { /* outside Toss or storage unavailable */ }
  }
}
restore().finally(() => { import('./app.js').then(() => import('./story.js')); });
