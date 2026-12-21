// Settings (localStorage) and song library (IndexedDB). Every access is guarded:
// private windows / blocked storage must never break the game.
import { LEVEL_DEFAULTS, LEVEL_ORDER } from './analyzer.js';

export const DEFAULT_KEYS = {
  1: ['KeyF', 'Space', 'KeyJ'],
  2: ['KeyD', 'KeyF', 'Space', 'KeyJ', 'KeyK'],
  3: ['KeyS', 'KeyD', 'KeyF', 'Space', 'KeyJ', 'KeyK', 'KeyL'],
  4: ['KeyD', 'KeyF', 'KeyJ', 'KeyK'],
};

export function defaultLevelSettings(level) {
  const d = LEVEL_DEFAULTS[level];
  return {
    keys: [...DEFAULT_KEYS[level]],
    speed: 1.0,
    // practice-mode chart options (rank mode always uses the LEVEL_DEFAULTS)
    judge: d.judge,
    density: d.density,
    chords: d.chords,
    holds: d.holds,
    slides: d.slides,
    sixteenths: d.sixteenths,
  };
}

export function defaultSettings() {
  return {
    player: '',
    offset: 0,
    musicVolume: 0.85,
    bgmVolume: 0.5, // title / story map / dialogue music
    hitSound: true,
    hitVolume: 0.35,
    hitKind: 'piano', // which instrument the taps play (audio.js HIT_KINDS)
    // 'note': each note's sound is queued at the note's exact time (always in sync with the music);
    // 'tap': it sounds when the finger lands (one output latency late, noticeable on phones)
    hitTiming: globalThis.MaestroNative || globalThis.matchMedia?.('(pointer: coarse)').matches ? 'note' : 'tap',
    haptics: true,
    hapticStrength: 2,
    effects: 'high',
    bgDim: 0.35,
    fastSlow: true,
    showFps: false, // frame-rate readout under the score while playing
    laneCover: 0,
    practice: { rate: 1, autoplay: false },
    levels: Object.fromEntries(LEVEL_ORDER.map(l => [l, defaultLevelSettings(l)])),
    // story mode: chosen difficulty (0 = not chosen yet) and cleared episodes { [episodeId]: { [level]: { grade, acc, score } } }
    story: { difficulty: 0, cleared: {}, seenPrologue: false, seenTutorial: false, seenEpilogue: false, seenActs: [] },
  };
}

const SKEY = 'maestro.settings.v1';

// Builds made before the rename stored progress under 'linkbeat.*'; read it once so testers keep their saves.
function readKey(key, legacy) {
  const v = localStorage.getItem(key);
  return v !== null ? v : localStorage.getItem(legacy);
}

// The local server (desktop app / dev server) keeps a copy of the save in a file, because browser
// storage belongs to the page's origin and is lost if that ever changes. On start the file copy is
// loaded into localStorage before anything reads it (top-level await); every save is mirrored back.
// Without a server (static hosting) the game just runs on localStorage.
let serverSave = false;
const NATIVE = globalThis.MaestroNative || null;
async function hydrateFromServer() {
  try {
    let data = null;
    if (NATIVE) {
      const res = JSON.parse(NATIVE.request('GET', '/api/save', ''));
      if (res.status < 400) data = res.body || {};
    } else {
      const r = await fetch('/api/save', { cache: 'no-store' });
      if (r.ok) data = await r.json();
    }
    if (!data) return;
    serverSave = true;
    if (data.settings) localStorage.setItem(SKEY, JSON.stringify(data.settings));
    if (data.bests) localStorage.setItem(BKEY, JSON.stringify(data.bests));
    // first run with a file-backed save: push whatever this origin already had
    if (!data.settings && localStorage.getItem(SKEY) !== null) mirror('settings', JSON.parse(localStorage.getItem(SKEY)));
    if (!data.bests && localStorage.getItem(BKEY) !== null) mirror('bests', JSON.parse(localStorage.getItem(BKEY)));
  } catch { /* no server or storage blocked */ }
}
const pending = new Map();
function mirror(key, value) {
  if (!serverSave) return;
  clearTimeout(pending.get(key));
  // settings sliders fire many times a second; story clears go out right away
  pending.set(key, setTimeout(() => {
    pending.delete(key);
    if (NATIVE) { try { NATIVE.request('POST', '/api/save', JSON.stringify({ key, value })); } catch { /* ignore */ } return; }
    fetch('/api/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, value }), keepalive: true }).catch(() => {});
  }, 250));
}
// flush on close so the last change is never lost
globalThis.addEventListener?.('pagehide', () => { for (const [key, t] of pending) { clearTimeout(t); pending.delete(key); const raw = localStorage.getItem(key === 'settings' ? SKEY : BKEY); if (!raw) continue; if (NATIVE) { try { NATIVE.request('POST', '/api/save', JSON.stringify({ key, value: JSON.parse(raw) })); } catch { /* ignore */ } } else { navigator.sendBeacon?.('/api/save', new Blob([JSON.stringify({ key, value: JSON.parse(raw) })], { type: 'application/json' })); } } });

export function loadSettings() {
  const def = defaultSettings();
  try {
    const raw = JSON.parse(readKey(SKEY, 'linkbeat.settings.v1') || 'null');
    if (!raw) return def;
    const s = { ...def, ...raw, practice: { ...def.practice, ...(raw.practice || {}) }, levels: { ...def.levels },
      story: { ...def.story, ...(raw.story || {}), cleared: { ...(raw.story?.cleared || {}) } } };
    for (const l of LEVEL_ORDER) {
      s.levels[l] = { ...def.levels[l], ...(raw.levels?.[l] || {}) };
      if (!Array.isArray(s.levels[l].keys) || s.levels[l].keys.length !== DEFAULT_KEYS[l].length) s.levels[l].keys = [...DEFAULT_KEYS[l]];
    }
    return s;
  } catch { return def; }
}

export function saveSettings(s) {
  try { localStorage.setItem(SKEY, JSON.stringify(s)); } catch { /* storage unavailable */ }
  mirror('settings', s);
}

// ---------------------------------------------------------------- personal bests

const BKEY = 'maestro.best.v1';
export function loadBests() {
  try { return JSON.parse(readKey(BKEY, 'linkbeat.best.v1') || '{}'); } catch { return {}; }
}
export function saveBest(songId, level, res) {
  const all = loadBests();
  const cur = all[songId]?.[level];
  if (cur && cur.score >= res.score) return false;
  all[songId] = { ...(all[songId] || {}), [level]: { score: res.score, grade: res.grade, acc: res.acc, fc: res.fc } };
  try { localStorage.setItem(BKEY, JSON.stringify(all)); } catch { /* ignore */ }
  mirror('bests', all);
  return true;
}

// ---------------------------------------------------------------- library (IndexedDB)

let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve) => {
      try {
        const req = indexedDB.open('maestro-library', 1);
        req.onupgradeneeded = () => { req.result.createObjectStore('songs', { keyPath: 'id' }); };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch { resolve(null); }
    });
  }
  return dbp;
}

async function tx(mode, fn) {
  const d = await db();
  if (!d) return null;
  return new Promise((resolve) => {
    try {
      const t = d.transaction('songs', mode);
      const store = t.objectStore('songs');
      const r = fn(store);
      t.oncomplete = () => resolve(r && 'result' in r ? r.result : true);
      t.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

export const putSong = (song) => tx('readwrite', s => s.put(song));
export const getSong = (id) => tx('readonly', s => s.get(id));
export const deleteSong = (id) => tx('readwrite', s => s.delete(id));
export async function listSongs() {
  const d = await db();
  if (!d) return [];
  return new Promise((resolve) => {
    try {
      const out = [];
      const t = d.transaction('songs', 'readonly');
      const req = t.objectStore('songs').openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (c) { const { bytes, ...meta } = c.value; out.push(meta); c.continue(); }
      };
      t.oncomplete = () => resolve(out.sort((a, b) => (b.lastPlayed || b.addedAt) - (a.lastPlayed || a.addedAt)));
      t.onerror = () => resolve([]);
    } catch { resolve([]); }
  });
}

await hydrateFromServer();
