// Maestro's Beats app controller: screens, free play (built-in + imported songs), modes, results, ranking, settings.
import { ANALYZER_VERSION, LEVELS, LEVEL_DEFAULTS, LEVEL_ORDER, levelNo, analyze, generateChart } from './analyzer.js';
import { unlockAudio, suspendAudio, resumeAudio, decodeAudio, toAnalysisSamples, waveformPeaks, setVolumes, AudioClock, scheduleClick, getCtx, setHapticBridge, hasHaptics, haptic, setHitKind, loadHitSounds, playHit, HIT_KINDS } from './audio.js';
import { tutorialSong, tutorialChart } from './tutorial.js';
import { Game, JUDGE, laneColors, keyLabel, LEVEL_SPEED, baseTempoRate, scrollSpeedBpm, effectiveScrollBpm } from './game.js';
import { arrangeSong, spliceBuffer } from './arrange.js';
import { bgm } from './bgm.js';
import { t, LANGS, detectLang, localizeStory, localizeCatalog } from './i18n.js';
import { loadSettings, saveSettings, defaultLevelSettings, loadBests, saveBest, putSong, getSong, deleteSong, listSongs } from './store.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const fmtScore = (n) => n.toLocaleString('en-US');
const LEVEL_TAG = { 1: 'NORMAL', 2: 'HARD', 3: 'VIRTUOSO' };

const S = {
  settings: loadSettings(),
  song: null,        // { id, title, source, analysis, buffer, peaks }
  mode: 'rank',
  level: 1,
  startFrac: 0,
  game: null,
  lastRun: null,
  lastResult: null,
  server: { ok: false },
  chartCache: new Map(),
};

// ================================================================ utilities

let toastTimer = 0;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('err', err);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

function show(id) {
  $$('.screen').forEach(s => s.classList.toggle('active', s.id === id));
  document.body.classList.toggle('playing', id === 'play');
  window.scrollTo(0, 0);
  // the story map picks its act's track itself (story.js); other non-menu screens are silent
  if (id === 'title') bgm.play('title');
  else if (id !== 'storyMap') bgm.stop();
}

const isTouch = () => window.matchMedia('(pointer: coarse)').matches;
const isPortrait = () => window.innerHeight > window.innerWidth;

// Lanes need ~64 px each (+ margins). Phones rotate to landscape for 5K/7K; a Fold's inner screen is
// wide enough in any orientation, so it stays free.
const lanesNeedWidth = (level) => LEVELS[level].lanes * 64 + 96;
const needsLandscape = (level) => isTouch() && Math.min(window.innerWidth, window.innerHeight) < lanesNeedWidth(level);

// Menus and dialogue run at the system's default frame rate; only the note highway asks for the
// panel's full refresh rate (120 Hz costs battery and heat that a menu has no use for).
function setFrameRate(mode) { try { NATIVE?.setFrameRate?.(mode); } catch { /* older shell */ } }

function enterPlayMode(level) {
  setFrameRate('high');
  if (!isTouch()) return;
  if (NATIVE) { try { NATIVE.setOrientation(needsLandscape(level) ? 'landscape' : 'auto'); } catch { /* noop */ } return; }
  try {
    const el = document.documentElement;
    const req = el.requestFullscreen || el.webkitRequestFullscreen;
    const p = req && !document.fullscreenElement ? req.call(el, { navigationUI: 'hide' }) : null;
    Promise.resolve(p).then(() => needsLandscape(level) && screen.orientation?.lock?.('landscape')).catch(() => {});
  } catch { /* not supported */ }
}
function exitPlayMode() {
  setFrameRate('normal');
  if (NATIVE) { try { NATIVE.setOrientation('auto'); } catch { /* noop */ } return; }
  try { screen.orientation?.unlock?.(); } catch { /* noop */ }
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
}

function openModal(id) { $('#' + id).hidden = false; }
function closeModal(id) { $('#' + id).hidden = true; }

function fillRange(r) {
  const p = ((r.value - r.min) / (r.max - r.min)) * 100;
  r.style.setProperty('--p', p + '%');
}

function persist() { saveSettings(S.settings); S.game?.applySettings(); }

function applyVolumes() {
  try { setVolumes(S.settings.musicVolume, S.settings.hitSound ? S.settings.hitVolume : 0); } catch { /* audio not ready */ }
  setHitKind(S.settings.hitKind);
  bgm.setVolume(S.settings.bgmVolume);
}

async function sha(bytes) {
  try {
    const h = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(h)].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('');
  } catch {
    // FNV-1a fallback for non-secure contexts
    const u = new Uint8Array(bytes);
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < u.length; i++) { h1 = Math.imul(h1 ^ u[i], 16777619); h2 = Math.imul(h2 ^ u[i], 2246822519); }
    return ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')).repeat(2);
  }
}

const NATIVE = window.MaestroNative || null;
// Apps in Toss does not allow a mini-app to open outside sites.
const NO_LINKS = window.MAESTRO_SHELL === 'toss';

async function api(path, body) {
  if (NATIVE) {
    const res = JSON.parse(NATIVE.request(body ? 'POST' : 'GET', path, body ? JSON.stringify(body) : ''));
    if (res.status >= 400) throw new Error(res.body?.error || `HTTP ${res.status}`);
    return res.body;
  }
  const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

if (NATIVE && NATIVE.haptic) setHapticBridge((s) => NATIVE.haptic(s), NATIVE.hasHaptics ? NATIVE.hasHaptics() : true);

// ================================================================ server status

async function checkServer() {
  try {
    await api('/api/status');
    S.server = { ok: true };
  } catch {
    S.server = { ok: false };
  }
}

// ================================================================ import pipeline

let job = null; // { cancelled, worker }

function loadingStart(title, withDownload = false) {
  $('#loadTitle').textContent = title;
  $$('#loadSteps li').forEach(li => { li.className = ''; if (li.dataset.step === 'download' && !withDownload) li.classList.add('skip'); });
  setLoad('', 0, '');
  openModal('loadingModal');
}
function setLoad(step, p, detail) {
  const order = ['download', 'decode', 'spectrum', 'beats', 'chart'];
  const idx = order.indexOf(step);
  $$('#loadSteps li').forEach(li => {
    const i = order.indexOf(li.dataset.step);
    if (li.classList.contains('skip')) return;
    li.classList.toggle('done', idx > i);
    li.classList.toggle('cur', idx === i);
  });
  $('#loadBar').style.width = `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`;
  if (detail !== undefined) $('#loadDetail').textContent = detail;
}
function loadingEnd() { closeModal('loadingModal'); job = null; }

$('#loadCancel').addEventListener('click', () => {
  if (job) { job.cancelled = true; job.worker?.terminate(); }
  loadingEnd();
});

async function importFromFile(file) {
  const my = job = { cancelled: false };
  const title = file.name.replace(/\.[^.]+$/, '');
  loadingStart(title);
  try {
    const bytes = await file.arrayBuffer();
    await processBytes(bytes, { title, source: 'file' }, my);
  } catch (e) {
    if (!my.cancelled) { loadingEnd(); toast(t('불러오기 실패: {msg}', { msg: t(e.message) }), true); }
  }
}

function runAnalysis(samples, my) {
  return new Promise((resolve, reject) => {
    const fallback = () => {
      if (my.cancelled) return;
      try {
        resolve(analyze(samples, { onProgress: (p, stage) => setLoad(stage === 'spectrum' ? 'spectrum' : 'beats', 0.15 + p * 0.8) }));
      } catch (err) { reject(err); }
    };
    let w;
    try { w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }); }
    catch { fallback(); return; }
    my.worker = w;
    let settled = false;
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') {
        const step = m.stage === 'spectrum' ? 'spectrum' : 'beats';
        setLoad(step, 0.15 + m.p * 0.8, m.stage === 'spectrum' ? t('주파수 대역별 에너지 변화 계산 중…') : m.stage === 'tempo' ? t('BPM 추정 중…') : m.stage === 'beats' ? t('박자 격자 정밀 보정 중…') : t('온셋 검출 · 격자 스냅 중…'));
      } else if (m.type === 'done') { settled = true; w.terminate(); resolve(m.result); }
      else { settled = true; w.terminate(); reject(new Error(m.message)); }
    };
    w.onerror = () => { if (!settled) { settled = true; w.terminate(); fallback(); } };
    try { w.postMessage({ samples }, [samples.buffer]); }
    catch { settled = true; w.terminate(); fallback(); }
  });
}

async function processBytes(bytes, meta, my) {
  await unlockAudio();
  applyVolumes();
  setLoad('decode', 0.08, t('오디오 디코딩 중…'));
  const id = await sha(bytes);
  const existing = await getSong(id);
  let buffer = await decodeAudio(bytes);
  if (my.cancelled) return;
  // score-based & precomputed songs ship their analysis and skip onset detection
  let analysis = meta.analysis?.version === ANALYZER_VERSION ? meta.analysis
    : existing?.analysis?.version === ANALYZER_VERSION ? existing.analysis : null;
  if (!analysis) {
    setLoad('spectrum', 0.12, t('분석용 신호 준비 중…'));
    const samples = await toAnalysisSamples(buffer);
    if (my.cancelled) return;
    // copy: the resampled buffer may be backed by memory we must not detach
    analysis = await runAnalysis(new Float32Array(samples), my);
    if (my.cancelled) return;
  }
  const src = existing?.source || meta.source;
  const builtin = String(src || '').startsWith('builtin:');
  // Mobile 3/4 arrangement: trim the quietest/most dragging ~25% middle bars cleanly on downbeats
  if (builtin) {
    if (analysis.arranged && analysis.cut) {
      buffer = spliceBuffer(buffer, analysis.cut.start, analysis.cut.end).buffer;
    } else {
      const arranged = arrangeSong(buffer, analysis);
      buffer = arranged.buffer;
      analysis = arranged.analysis;
    }
  }
  setLoad('chart', 0.97, t('레벨별 채보 생성 중…'));
  const peaks = (existing?.peaks && existing?.analysis?.arranged === analysis.arranged)
    ? existing.peaks
    : Array.from(waveformPeaks(buffer, 480), v => Math.round(v * 1000) / 1000);
  const song = {
    // built-in songs always carry their catalog title (story runs show the episode title on their own)
    id, title: builtin ? meta.title : (existing?.title || meta.title), source: src,
    // Built-in songs already live in app assets: avoid duplicating 5-10 MB audio blobs into IndexedDB
    bytes: builtin ? null : bytes,
    analysis, peaks, addedAt: existing?.addedAt || Date.now(), lastPlayed: Date.now(),
  };
  await putSong(song);
  loadingEnd();
  if (meta.quiet) return { ...song, buffer }; // story mode: the caller starts the game itself
  openSong({ ...song, buffer });
  renderLibrary();
}

// ================================================================ built-in songs
// public/songs/catalog.json lists the songs shipped with the game. Every entry must carry its
// license (checked by test/check-songs.mjs); played copies are kept in the library under
// source "builtin:<file>" so bests and rankings follow the same song id as any other track.

let catalog = [];

async function loadCatalog() {
  try {
    const r = await fetch('songs/catalog.json', { cache: 'no-store' });
    catalog = await localizeCatalog(r.ok ? (await r.json()).songs || [] : []);
  } catch { catalog = []; }
  renderCredits();
  renderLibrary();
  window.storyManager?.renderTitle?.(); // story lobby shows progress against the shipped songs
}

function renderCredits() {
  $('#creditsField').hidden = !catalog.length;
  $('#creditsCount').textContent = t('{n}곡', { n: catalog.filter(c => !c.variantOf).length });
  $('#credits').innerHTML = catalog.filter(c => !c.variantOf).map(c => `<li><b>${esc(c.title)}</b> — ${esc(c.artist)}<br>
    ${c.licenseUrl && !NO_LINKS ? `<a href="${esc(c.licenseUrl)}" target="_blank" rel="noopener">${esc(c.license)}</a>` : esc(c.license)}
    ${c.sourceUrl ? (NO_LINKS ? `<br><small>${esc(c.sourceUrl)}</small>` : ` · <a href="${esc(c.sourceUrl)}" target="_blank" rel="noopener">${t('출처')}</a>`) : ''}${c.attribution ? `<br>${esc(c.attribution)}` : ''}</li>`).join('');
}

async function playBuiltin(file) {
  const c = catalog.find(x => x.file === file);
  if (!c || job) return;
  const my = job = { cancelled: false };
  loadingStart(c.title, true);
  try {
    setLoad('download', 0.02, t('수록곡 불러오는 중…'));
    const r = await fetch('songs/' + c.file);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const bytes = await r.arrayBuffer();
    if (my.cancelled) return;
    let analysis = null;
    if (c.analysis) {
      const ra = await fetch('songs/' + c.analysis, { cache: 'no-store' });
      if (ra.ok) analysis = await ra.json();
      if (my.cancelled) return;
    }
    await processBytes(bytes, { title: c.title, source: 'builtin:' + c.file, analysis }, my);
  } catch (e) {
    if (!my.cancelled) { loadingEnd(); toast(t('불러오기 실패: {msg}', { msg: t(e.message) }), true); }
  }
}

$('#builtinGrid').addEventListener('click', (e) => {
  const card = e.target.closest('.song-card');
  if (!card) return;
  if (card.dataset.locked) { toast(card.dataset.locked); return; }
  const v = e.target.closest('[data-play]');
  playBuiltin(v ? v.dataset.play : card.dataset.file);
});

// ================================================================ story mode
// Loads a built-in song without opening the song screen and starts a rank-mode game at the chosen
// level. Resolves with the result once the player continues from the result screen, or with null when
// they quit (pause menu, rotate hint, back button). Retrying keeps the promise pending.
async function playStoryEpisode({ file, title, level, onClear, density }) {
  const c = catalog.find(x => x.file === file);
  if (!c || job) return null;
  const my = job = { cancelled: false };
  loadingStart(title || c.title, true);
  let song = null;
  try {
    setLoad('download', 0.02, t('수록곡 불러오는 중…'));
    const r = await fetch('songs/' + c.file);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const bytes = await r.arrayBuffer();
    if (my.cancelled) return null;
    let analysis = null;
    if (c.analysis) {
      const ra = await fetch('songs/' + c.analysis, { cache: 'no-store' });
      if (ra.ok) analysis = await ra.json();
      if (my.cancelled) return null;
    }
    song = await processBytes(bytes, { title: c.title, source: 'builtin:' + c.file, analysis, quiet: true }, my);
    if (song && title) song.title = title; // HUD / result heading for this run only
  } catch (e) {
    if (!my.cancelled) { loadingEnd(); toast(t('불러오기 실패: {msg}', { msg: t(e.message) }), true); }
    return null;
  }
  if (!song) return null;
  S.song = song;
  S.mode = 'rank';
  S.level = level;
  return new Promise((resolve) => {
    S.storyRun = { onClear, density: density || 0, resolve: (res) => { S.storyRun = null; resolve(res); } };
    startGame({ mode: 'rank', level });
  });
}

// One step of the tutorial: the practice track with that step's notes, no result screen. Resolves
// with the results, or null when the player quits from the pause menu.
async function playTutorialStep({ step, level, hint, title }) {
  let song;
  try { song = await tutorialSong(); } catch (e) { toast(t('불러오기 실패: {msg}', { msg: e.message }), true); return null; }
  S.song = { ...song, title };
  S.mode = 'practice';
  S.level = level;
  return new Promise((resolve) => {
    const done = (res) => { S.storyRun = null; resolve(res); };
    S.storyRun = { density: 0, resolve: done };
    startGame({ mode: 'practice', level, startAt: 0, fixed: true, hint, customChart: tutorialChart(step, LEVELS[level].lanes), onDone: done });
  });
}

// leaving a game or result screen: back to the song screen, or hand control back to the story
function leaveToSong() {
  $('#tutorHint').hidden = true;
  if (S.storyRun) { S.storyRun.resolve(null); return; }
  show('song'); renderSong();
}
// leaving a result screen: a story run always hands its result back (the clear is already recorded, and
// the clear scene / next act must not be skipped just because the player used Back or Esc)
function leaveResult() {
  if (S.storyRun) { S.storyRun.resolve(S.lastResult); return; }
  leaveToSong();
}
$('#storyNextBtn').addEventListener('click', leaveResult);
$('#btnFree').addEventListener('click', () => { show('home'); renderLibrary(); });
$('#homeBack').addEventListener('click', () => show('title'));
// language: saved, then the page reloads so every screen (and the story text) comes back in it
$('#sLang').addEventListener('change', (e) => {
  S.settings.lang = e.target.value === 'auto' ? '' : e.target.value; // '' = follow the device language
  persist();
  setTimeout(() => location.reload(), 300); // let the save reach the save file first
});

// ---------------------------------------------------------------- developer unlock (testing)
// Unlocks every act, episode and free-play song without touching real clear records, so turning it
// off restores the player's own progress. Toggle: type "maestro" on the title screen, click the title
// logo 7 times within 3 s, or call MAESTRO_DEV.unlockAll(true|false) from the devtools console.
function setDevUnlock(on) {
  S.settings.devUnlock = !!on;
  persist();
  $('#devBadge').hidden = !S.settings.devUnlock;
  window.dispatchEvent(new Event('maestro:dev'));
  if ($('#home').classList.contains('active')) renderLibrary();
  toast(S.settings.devUnlock ? t('개발자 모드: 전체 해금 ON') : t('개발자 모드: 전체 해금 OFF (원래 진행으로 복귀)'));
  return S.settings.devUnlock;
}
{
  const CODE = 'maestro';
  let typed = '';
  window.addEventListener('keydown', (e) => {
    if (!$('#title').classList.contains('active') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target instanceof Element && e.target.matches('input, select, textarea')) return;
    typed = (typed + (e.key.length === 1 ? e.key.toLowerCase() : '|')).slice(-CODE.length);
    if (typed === CODE) { typed = ''; setDevUnlock(!S.settings.devUnlock); }
  });
  let clicks = [];
  $('#title .logo').addEventListener('click', () => {
    const now = Date.now();
    clicks = [...clicks.filter(t => now - t < 3000), now];
    if (clicks.length >= 7) { clicks = []; setDevUnlock(!S.settings.devUnlock); }
  });
  $('#devBadge').hidden = !S.settings.devUnlock;
}
window.MAESTRO_DEV = { unlockAll: (on = true) => setDevUnlock(on), status: () => !!S.settings.devUnlock };

// desktop build (Electron preload): the title screen gets a quit button
if (window.maestroDesktop) {
  $('#btnQuit').hidden = false;
  $('#btnQuit').addEventListener('click', () => window.maestroDesktop.quit());
}

// ================================================================ library

const isBuiltin = (s) => String(s.source || '').startsWith('builtin:');
const bestMinis = (b = {}) => LEVEL_ORDER.map(l => `<span class="mini-grade ${b[l] ? 'has' : ''}">${LEVELS[l].lanes}K ${b[l] ? b[l].grade : '—'}</span>`).join('');

// Free play lists the story's songs in story order; each one unlocks once its episode is cleared
// at any difficulty. Songs outside the story (BGM sources) are not offered here.
let storyData = null;
async function storySongs() {
  if (!storyData) {
    try { storyData = await localizeStory(await (await fetch('data/story.json', { cache: 'no-store' })).json()); } catch { return []; }
  }
  const out = [];
  for (const ch of storyData.chapters || []) {
    for (const ep of ch.episodes || []) if (ep.song) out.push({ file: ep.song, ep, act: ch });
  }
  return out;
}

async function renderLibrary() {
  const all = await listSongs();
  const bests = loadBests();
  const played = new Map(all.filter(isBuiltin).map(s => [s.source.slice('builtin:'.length), s]));
  const cleared = S.settings.story?.cleared || {};
  const entries = (await storySongs())
    .map(x => ({ ...x, c: catalog.find(c => c.file === x.file) }))
    .filter(x => x.c)
    .sort((a, b) => scrollSpeedBpm(a.c.bpm || 120) - scrollSpeedBpm(b.c.bpm || 120));
  const open = entries.filter(x => S.settings.devUnlock || (cleared[x.ep.id] && Object.keys(cleared[x.ep.id]).length));
  $('#builtinSection').hidden = !entries.length;
  $('#builtinCount').textContent = entries.length ? t('{open} / {all}곡 해금 · 스토리에서 클리어한 곡이 열립니다', { open: open.length, all: entries.length }) : '';
  const bgrid = $('#builtinGrid');
  bgrid.innerHTML = entries.map(({ c, ep, act }) => {
    const s = played.get(c.file);
    const unlocked = open.some(x => x.ep.id === ep.id);
    const full = c.variantOf ? catalog.find(x => x.file === c.variantOf) : null;
    const title = full ? full.title : c.title;
    // the card itself is a <button>, so the variant switches are spans (the parser drops nested buttons)
    const variants = full ? `<div class="variants seg" role="group" aria-label="${t('버전')}">
        <span role="button" tabindex="0" data-play="${esc(c.file)}" class="on">${t('하이라이트')} <small>${fmtTime(c.duration)}</small></span>
        <span role="button" tabindex="0" data-play="${esc(full.file)}">${t('전곡')} <small>${fmtTime(full.duration)}</small></span>
      </div>` : '';
    const where = `${act.act ? `ACT ${act.act}` : act.title} · ${ep.title}`;
    if (!unlocked) {
      return `<button class="song-card locked" data-file="${esc(c.file)}" data-locked="${esc(t('스토리 ACT {act} 「{title}」 클리어 시 열립니다', { act: act.act, title: ep.title }))}">
      <div class="lock-art" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg></div>
      <h4>${esc(ep.songTitle || title)}</h4>
      <div class="by">${esc(ep.composer || '')}</div>
      <div class="meta"><span>${esc(where)}</span></div>
    </button>`;
    }
    // the waveform exists once the song has been played; until then a note mark holds its place
    const art = s?.peaks ? `<canvas width="520" height="88" data-bpeaks="${esc(c.file)}"></canvas>`
      : '<div class="lock-art note-art" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>';
    return `<button class="song-card" data-file="${esc(c.file)}">
      ${art}
      <h4 title="${esc(title)}">${esc(title)}</h4>
      <div class="by">${esc(c.artist)}</div>
      <div class="meta"><span>${Math.round(s?.analysis?.bpm ?? c.bpm) || '?'} BPM</span>${full ? '' : `<span>${fmtTime(s?.analysis?.duration || c.duration || 0)}</span>`}<span>${esc(where)}</span></div>
      ${variants}
      <div class="bests">${bestMinis(s && bests[s.id])}</div>
    </button>`;
  }).join('');
  for (const [file, s] of played) {
    const c = bgrid.querySelector(`canvas[data-bpeaks="${CSS.escape(file)}"]`);
    if (c && s.peaks) drawPeaks(c, s.peaks, 0.6);
  }

  const songs = all.filter(s => !isBuiltin(s));
  const grid = $('#libGrid');
  $('#libCount').textContent = songs.length ? t('{n}곡', { n: songs.length }) : '';
  grid.innerHTML = songs.map(s => {
    const minis = bestMinis(bests[s.id]);
    return `<button class="song-card" data-id="${s.id}">
      <canvas width="520" height="88" data-peaks="${s.id}"></canvas>
      <h4 title="${esc(s.title)}">${esc(s.title)}</h4>
      <div class="meta"><span>${Math.round(s.analysis?.bpm) || '?'} BPM</span><span>${fmtTime(s.analysis?.duration || 0)}</span></div>
      <div class="bests">${minis}</div>
      <span class="del" role="button" tabindex="0" data-del="${s.id}" aria-label="${t('삭제')}"><svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg></span>
    </button>`;
  }).join('');
  for (const s of songs) {
    const c = grid.querySelector(`canvas[data-peaks="${s.id}"]`);
    if (c && s.peaks) drawPeaks(c, s.peaks, 0.6);
  }
}

$('#libGrid').addEventListener('click', async (e) => {
  const del = e.target.closest('[data-del]');
  if (del) {
    e.stopPropagation();
    const id = del.dataset.del;
    const card = del.closest('.song-card');
    if (card.dataset.confirm !== '1') { card.dataset.confirm = '1'; toast(t('한 번 더 누르면 라이브러리에서 삭제됩니다')); setTimeout(() => { card.dataset.confirm = ''; }, 2500); return; }
    await deleteSong(id);
    renderLibrary();
    return;
  }
  const card = e.target.closest('.song-card');
  if (!card) return;
  const my = job = { cancelled: false };
  const song = await getSong(card.dataset.id);
  if (!song) { job = null; return; }
  if (isBuiltin(song)) { job = null; playBuiltin(song.source.slice('builtin:'.length)); return; }
  loadingStart(song.title);
  try { await processBytes(song.bytes, { title: song.title, source: song.source }, my); }
  catch (err) { loadingEnd(); toast(t('불러오기 실패: {msg}', { msg: t(err.message) }), true); }
});

function drawPeaks(canvas, peaks, alpha = 1, startFrac = -1) {
  const g = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  g.clearRect(0, 0, W, H);
  const grad = g.createLinearGradient(0, 0, W, 0);
  grad.addColorStop(0, '#ffe7ad'); grad.addColorStop(0.45, '#ffcf6b'); grad.addColorStop(1, '#ff7fa3');
  // aggregate to bars of ~5 device px with 2 px gaps for a clean, crisp look
  const bars = Math.max(20, Math.min(peaks.length, Math.floor(W / 7)));
  const bw = W / bars;
  g.globalAlpha = alpha;
  for (let i = 0; i < bars; i++) {
    const a = Math.floor(i * peaks.length / bars), b = Math.max(a + 1, Math.floor((i + 1) * peaks.length / bars));
    let v = 0;
    for (let j = a; j < b; j++) v = Math.max(v, peaks[j]);
    const h = Math.max(3, Math.pow(v, 0.8) * H * 0.86);
    g.fillStyle = startFrac >= 0 && i / bars < startFrac ? 'rgba(255,255,255,0.14)' : grad;
    const x = i * bw + 1, w = Math.max(1, bw - 2), y = (H - h) / 2, r = Math.min(w / 2, 3);
    g.beginPath();
    g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r);
    g.fill();
  }
  g.globalAlpha = 1;
}

// ================================================================ song screen

function levelCfg(l) { return S.settings.levels[l]; }

function chartFor(level, mode = S.mode) {
  const a = S.song.analysis;
  const cfg = levelCfg(level);
  // rank charts are the standard ones; story episodes carry their own density so the campaign ramps
  // from easy to hard independently of how dense each piece happens to be
  const storyDensity = S.storyRun?.density;
  const opts = mode === 'rank' ? (storyDensity ? { density: storyDensity } : {}) : { density: cfg.density, chords: cfg.chords, holds: cfg.holds, slides: cfg.slides, sixteenths: cfg.sixteenths };
  const key = `${S.song.id}|${level}|${JSON.stringify(opts)}`;
  if (!S.chartCache.has(key)) S.chartCache.set(key, generateChart(a, level, opts));
  return S.chartCache.get(key);
}

function sourceChip(source) {
  const src = String(source || '');
  if (src.startsWith('builtin:')) {
    const c = catalog.find(x => x.file === src.slice('builtin:'.length));
    return `<span class="chip">${t('수록곡')}${c?.variantOf ? ' · ' + t('하이라이트') : ''}${c ? ' · ' + esc(c.license) : ''}</span>`;
  }
  return `<span class="chip">${t('내 파일')}</span>`;
}

function openSong(song) {
  S.song = song;
  S.startFrac = 0;
  $('#songTitle').textContent = song.title;
  const a = song.analysis;
  $('#songMeta').innerHTML = `
    <span class="chip">${a.bpm} BPM</span>
    <span class="chip">${fmtTime(a.duration)}</span>
    <span class="chip">${a.constantTempo ? t('고정 템포 · 정밀 격자') : t('가변 템포 · 적응형 박자')}</span>
    ${sourceChip(song.source)}`;
  show('song');
  renderSong();
}

function renderSong() {
  if (!S.song) return;
  const bests = loadBests()[S.song.id] || {};
  $$('.mode-tab').forEach(b => b.setAttribute('aria-selected', String(b.dataset.mode === S.mode)));
  const ratings = LEVEL_ORDER.map(l => chartFor(l).rating);
  const maxR = 30;
  $('#levelCards').innerHTML = LEVEL_ORDER.map((l, i) => {
    const ch = chartFor(l);
    const b = bests[l];
    return `<button class="lv ${S.level === l ? 'on' : ''}" data-level="${l}">
      <div class="lv-top"><span class="lv-name">LV.${levelNo(l)} ${LEVELS[l].name}</span><span class="lv-keys">${LEVELS[l].lanes}K</span></div>
      <div class="lv-num">${ratings[i]}<small>/ ${maxR}</small></div>
      <div class="lv-bar"><i style="width:${Math.min(100, ratings[i] / maxR * 100)}%"></i></div>
      <div class="lv-stats"><span>${ch.notes.length} notes</span><span>${ch.nps} NPS</span><span>${ch.notes.filter(n => n.d > 0 && n.slideFrom === undefined).length} LN</span></div>
      <div class="lv-best">${b ? t('최고 <b>{grade}</b> · <b>{score}</b>', { grade: b.grade, score: fmtScore(b.score) }) + (b.fc ? ' · FC' : '') : t('랭크 기록 없음')}</div>
    </button>`;
  }).join('');

  const isRank = S.mode === 'rank';
  $('#mobileTip').hidden = !isTouch();
  $('#mobileTipText').innerHTML = needsLandscape(S.level)
    ? t('{keys}키는 플레이할 때 <b>가로 화면</b>으로 전환됩니다. 레인 아무 곳이나 손가락으로 탭하세요.', { keys: LEVELS[S.level].lanes })
    : t('레인 아무 곳이나 손가락으로 탭하세요. 여러 손가락 동시 입력을 지원합니다.');
  $('#practicePanel').hidden = isRank;
  $('#rankPanel').hidden = !isRank;
  $('#waveStart').hidden = isRank;
  const cfg = levelCfg(S.level);
  const tag = `Lv.${levelNo(S.level)} ${LEVELS[S.level].name}`;
  $('#practiceLevelLabel').textContent = tag;
  $('#rankLevelLabel').textContent = tag;

  // practice controls
  const pr = S.settings.practice;
  setRange('#pRate', pr.rate, v => `${Number(v).toFixed(2)}×`);
  setRange('#pStart', S.startFrac, v => fmtTime(v * S.song.analysis.duration));
  setRange('#pDensity', cfg.density, v => `${v}%`);
  segSet('#pJudge', cfg.judge);
  $('#pChords').checked = cfg.chords;
  $('#pHolds').checked = cfg.holds;
  $('#pSlides').checked = cfg.slides;
  $('#pSixteenths').checked = cfg.sixteenths;
  $('#pAuto').checked = pr.autoplay;

  // speed
  setRange('#speedRange', cfg.speed, v => `${Number(v).toFixed(1)}×`);
  updateSpeedHint();

  const colors = laneColors(LEVELS[S.level].lanes);
  $('#keysPreview').innerHTML = cfg.keys.map((k, i) => `<span style="--kc:${colors[i]}">${esc(keyLabel(k))}</span>`).join('');
  drawWave();
  if (isRank) loadSongBoard();
}

function updateSpeedHint() {
  const cfg = levelCfg(S.level);
  const bpm = S.song.analysis.bpm;
  const eff = effectiveScrollBpm(bpm);
  const lvMul = LEVEL_SPEED[S.level] || 1;
  const sec = 60 / (eff * 0.55 * lvMul * cfg.speed); // must match Game.pxPerSec()
  const beatsVisible = sec * bpm / 60;
  $('#speedHint').textContent = t('{bpm} BPM × {speed} — 노트가 약 {sec}초 ({beats}박) 동안 내려옵니다', { bpm, speed: cfg.speed.toFixed(1), sec: sec.toFixed(2), beats: beatsVisible.toFixed(1) });
}

function drawWave() {
  const c = $('#waveCanvas');
  const r = c.getBoundingClientRect();
  if (r.width < 10) { requestAnimationFrame(() => { if (r.width < 10 && $('#song').classList.contains('active')) drawWave(); }); return; }
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  c.width = Math.max(100, Math.round(r.width * dpr));
  c.height = Math.max(40, Math.round(r.height * dpr));
  drawPeaks(c, S.song.peaks, 0.95, S.mode === 'practice' ? S.startFrac : -1);
  const m = $('#waveStart');
  m.style.left = `${S.startFrac * 100}%`;
}

function setRange(sel, value, fmt) {
  const r = $(sel);
  r.value = value;
  fillRange(r);
  const out = $(sel + 'Out');
  if (out && fmt) out.textContent = fmt(r.value);
}

function segSet(sel, v) { $$(sel + ' button').forEach(b => b.classList.toggle('on', b.dataset.v === String(v))); }

async function loadSongBoard() {
  const ol = $('#songBoard');
  if (!S.server.ok) { ol.innerHTML = `<span class="none">${t('랭킹 서버에 연결되지 않았습니다.')}</span>`; return; }
  const want = `${S.song.id}|${S.level}`;
  ol.dataset.want = want;
  ol.innerHTML = `<span class="none">${t('불러오는 중…')}</span>`;
  try {
    const { rows } = await api(`/api/scores?song=${S.song.id}&level=${S.level}`);
    if (ol.dataset.want !== want) return;
    renderBoard(ol, rows.slice(0, 10), S.settings.player);
  } catch { ol.innerHTML = `<span class="none">${t('순위를 불러오지 못했습니다.')}</span>`; }
}

function renderBoard(ol, rows, me, meId) {
  if (!rows.length) { ol.innerHTML = `<span class="none">${t('아직 기록이 없습니다. 첫 번째 주인공이 되어 보세요!')}</span>`; return; }
  ol.innerHTML = rows.map((r, i) => `<li class="${(meId ? r.id === meId : r.name === me) ? 'me' : ''}">
    <span class="rk">${i + 1}</span><span class="nm">${esc(r.name)}</span>
    <span class="sc">${fmtScore(r.score)}</span><span class="gr" style="color:${gradeColor(r.grade)}">${esc(r.grade)}</span></li>`).join('');
}

function gradeColor(g) {
  return { SSS: '#ffe27a', SS: '#c9ecff', S: '#8fd4ff', A: '#8dff9a', B: '#b8a6ff', C: '#ffb86b', D: '#ff6b83' }[g] || '#fff';
}

// song screen events
$('#songBack').addEventListener('click', () => { show('home'); renderLibrary(); });
$$('.mode-tab').forEach(b => b.addEventListener('click', () => { S.mode = b.dataset.mode; renderSong(); }));
$('#levelCards').addEventListener('click', (e) => {
  const c = e.target.closest('.lv');
  if (!c) return;
  S.level = Number(c.dataset.level);
  renderSong();
});
$('#pRate').addEventListener('input', (e) => { S.settings.practice.rate = Number(e.target.value); persist(); setRange('#pRate', e.target.value, v => `${Number(v).toFixed(2)}×`); });
$('#pStart').addEventListener('input', (e) => { S.startFrac = Number(e.target.value); setRange('#pStart', e.target.value, v => fmtTime(v * S.song.analysis.duration)); drawWave(); });
$('#pDensity').addEventListener('input', (e) => { levelCfg(S.level).density = Number(e.target.value); setRange('#pDensity', e.target.value, v => `${v}%`); });
$('#pDensity').addEventListener('change', () => { persist(); renderSong(); });
$('#pJudge').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; levelCfg(S.level).judge = b.dataset.v; persist(); segSet('#pJudge', b.dataset.v); });
for (const [id, key] of [['#pChords', 'chords'], ['#pHolds', 'holds'], ['#pSlides', 'slides'], ['#pSixteenths', 'sixteenths']]) {
  $(id).addEventListener('change', (e) => { levelCfg(S.level)[key] = e.target.checked; persist(); renderSong(); });
}
$('#pAuto').addEventListener('change', (e) => { S.settings.practice.autoplay = e.target.checked; persist(); });
$('#speedRange').addEventListener('input', (e) => {
  levelCfg(S.level).speed = Math.round(Number(e.target.value) * 10) / 10;
  persist();
  setRange('#speedRange', e.target.value, v => `${Number(v).toFixed(1)}×`);
  updateSpeedHint();
});
$('#playBtn').addEventListener('click', () => startGame());
window.addEventListener('resize', () => { if ($('#song').classList.contains('active')) drawWave(); });

// ================================================================ play

let startingGame = false;
async function startGame(run) {
  if (!S.song || startingGame) return;
  startingGame = true;
  document.activeElement?.blur?.();
  try {
  enterPlayMode(run?.level ?? S.level);
  await unlockAudio();
  applyVolumes();
  if (!S.song.buffer) {
    if (isBuiltin(S.song)) {
      const r = await fetch('songs/' + S.song.source.slice('builtin:'.length));
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      let buf = await decodeAudio(await r.arrayBuffer());
      if (S.song.analysis?.cut) buf = spliceBuffer(buf, S.song.analysis.cut.start, S.song.analysis.cut.end).buffer;
      S.song.buffer = buf;
    } else {
      const full = await getSong(S.song.id);
      S.song.buffer = await decodeAudio(full.bytes);
    }
  }
  const mode = run?.mode ?? S.mode;
  const level = run?.level ?? S.level;
  const cfg = levelCfg(level);
  const rank = mode === 'rank';
  const chart = run?.customChart ?? chartFor(level, mode); // the tutorial brings its own notes
  if (!chart.notes.length) { toast(t('이 곡에서 노트를 만들 수 있는 박자를 찾지 못했습니다.'), true); return; }
  const baseRate = baseTempoRate(S.song.analysis.bpm);
  const r = {
    mode, level,
    rate: run?.fixed ? 1 : (rank ? 1 : S.settings.practice.rate) * baseRate,
    startAt: rank ? 0 : (run?.startAt ?? S.startFrac * S.song.analysis.duration),
    judge: run?.fixed ? 'lenient' : rank ? LEVEL_DEFAULTS[level].judge : cfg.judge,
    autoplay: rank || run?.fixed ? false : S.settings.practice.autoplay,
    customChart: run?.customChart, fixed: run?.fixed, onDone: run?.onDone, hint: run?.hint,
  };
  S.lastRun = r;

  $('#hudTitle').textContent = S.song.title;
  $('#hudBadges').innerHTML = `<span class="badge ${mode}">${rank ? 'RANK' : 'PRACTICE'}</span><span class="badge">LV.${levelNo(level)} ${LEVELS[level].name}</span>`
    + (r.rate !== 1 ? `<span class="badge">${r.rate.toFixed(2)}×</span>` : '')
    + (r.autoplay ? '<span class="badge">AUTO</span>' : '')
    + (!rank ? `<span class="badge">${t({ lenient: '관대', normal: '보통', strict: '엄격' }[r.judge])}</span>` : '');
  $('#hudScore').textContent = '0';
  $('#hudAcc').textContent = '100.00%';
  $('#hudProgress').style.transform = 'scaleX(0)';
  $('#pauseOverlay').hidden = true;
  $('#tutorHint').hidden = !r.hint;
  $('#tutorHint').textContent = r.hint || '';
  $('#restartBtn').hidden = !!r.fixed;
  $('#quitBtn').textContent = $('#rotateQuit').textContent = S.storyRun ? t('스토리 맵으로') : t('곡 선택으로');
  show('play');

  S.game?.destroy();
  let lastScore = -1, lastAcc = -1, lastProg = -1;
  // optional frame-rate readout: frames per second over the last half second, and how many frames since
  // the song began arrived more than half a frame late (a visible hitch)
  const fpsEl = $('#hudFps');
  fpsEl.hidden = !S.settings.showFps;
  fpsEl.textContent = '';
  let fpsT0 = 0, fpsPrev = 0, fpsN = 0, fpsBest = 1000, fpsLate = 0;
  const g = new Game($('#gameCanvas'), {
    buffer: S.song.buffer, chart, analysis: S.song.analysis,
    levelCfg: cfg, global: S.settings, ...r,
    onFrame: (game, t, now) => {
      if (S.settings.showFps) {
        // `now` is the frame's vsync time, not the moment this callback happened to run, so the gaps
        // are whole refresh periods: a gap of two or more periods is a frame that was really skipped
        if (fpsPrev) {
          const dt = now - fpsPrev;
          if (dt < fpsBest) fpsBest = Math.max(4, dt * 0.25 + fpsBest * 0.75);
          else if (dt > fpsBest * 1.5 && dt < 500 && game.state === 'playing') fpsLate++;
          fpsBest += 0.002; // creep up so one short frame cannot pin the reference forever
        }
        fpsPrev = now; fpsN++;
        if (!fpsT0) fpsT0 = now;
        else if (now - fpsT0 >= 500) { fpsEl.textContent = `${Math.round(fpsN * 1000 / (now - fpsT0))} FPS · ${fpsLate}`; fpsT0 = now; fpsN = 0; }
      }
      if (game.score !== lastScore) { lastScore = game.score; $('#hudScore').textContent = fmtScore(lastScore); }
      const acc = Math.round(game.acc * 100);
      if (acc !== lastAcc) { lastAcc = acc; $('#hudAcc').textContent = (acc / 100).toFixed(2) + '%'; }
      const p = Math.max(0, Math.min(1, (t - game.startAt) / Math.max(1, game.lastT - game.startAt)));
      const pr = Math.round(p * 400);
      if (pr !== lastProg) { lastProg = pr; $('#hudProgress').style.transform = `scaleX(${p.toFixed(4)})`; }
    },
    onPause: () => { pauseOpenedAt = performance.now(); $('#pauseOverlay').hidden = false; },
    onEscapeWhilePaused: () => { if ($$('.modal').every(m => m.hidden)) resumeGame(); }, // Esc closes an open settings dialog first
    onFail: () => { $('#pauseBtn').hidden = true; },
    onFinish: (res) => {
      S.game = null; $('#pauseBtn').hidden = false;
      if (r.onDone) { exitPlayMode(); $('#tutorHint').hidden = true; r.onDone(res); return; } // tutorial step: no result screen
      showResult(res);
    },
  });
  S.game = g;
  $('#pauseBtn').hidden = false;
  S.portraitOK = false;
  await waitForLandscape(level);
  if (S.game !== g) return; // quit while waiting
  g.start();
  } finally {
    startingGame = false;
  }
}

// On touch devices in portrait, hold the game until the phone is rotated (or the player insists).
function waitForLandscape(level) {
  if (!needsLandscape(level) || !isPortrait()) return Promise.resolve();
  const hint = $('#rotateHint');
  $('#rotateMsg').textContent = level === 3
    ? t('7키(VIRTUOSO)는 세로 화면에서 레인이 너무 좁습니다. 가로 모드를 강력히 권장합니다.')
    : t('{keys}키 채보는 가로 화면에서 훨씬 치기 쉽습니다.', { keys: LEVELS[level].lanes });
  $('#rotateSkip').textContent = level === 3 ? t('그래도 세로로 하기') : t('세로로 계속하기');
  hint.hidden = false;
  return new Promise((resolve) => {
    const done = () => { window.removeEventListener('resize', check); $('#rotateSkip').onclick = null; hint.hidden = true; resolve(); };
    const check = () => { if (!isPortrait()) setTimeout(done, 350); };
    window.addEventListener('resize', check);
    $('#rotateSkip').onclick = () => { S.portraitOK = true; done(); };
  });
}
$('#rotateQuit').addEventListener('click', () => {
  $('#rotateHint').hidden = true;
  S.game?.destroy(); S.game = null;
  exitPlayMode();
  leaveToSong();
});
// rotating to portrait mid-song pauses the game and shows the hint
window.addEventListener('resize', () => {
  const g = S.game;
  if (!g || !needsLandscape(S.lastRun?.level ?? S.level) || S.portraitOK) return;
  if (isPortrait() && g.state === 'playing') { g.pause(); $('#rotateHint').hidden = false; $('#rotateSkip').onclick = () => { S.portraitOK = true; $('#rotateHint').hidden = true; }; }
  else if (!isPortrait() && g.state === 'paused') $('#rotateHint').hidden = true;
});

let pauseOpenedAt = 0;
const pauseReady = () => performance.now() - pauseOpenedAt > 450;
async function resumeGame() {
  if (!pauseReady()) return;
  $('#pauseOverlay').hidden = true;
  await unlockAudio();
  applyVolumes();
  await S.game?.resume();
}
$('#pauseBtn').addEventListener('click', () => S.game?.pause());
$('#resumeBtn').addEventListener('click', resumeGame);
$('#restartBtn').addEventListener('click', () => { if (!pauseReady()) return; S.game?.destroy(); S.game = null; startGame(S.lastRun); });
$('#quitBtn').addEventListener('click', () => { if (!pauseReady()) return; S.game?.destroy(); S.game = null; exitPlayMode(); leaveToSong(); });
function pauseAllAudio() {
  if (S.game?.state === 'playing') S.game.pause();
  if (!$('#calibModal').hidden) calibReset();
  bgm.suspend();
  suspendAudio();
  // A big renderer is the first thing a phone kills in the background. Outside of a game the decoded
  // buffer is not needed: drop it (built-in songs re-read from assets, custom songs from IndexedDB).
  if (!S.game && S.song) S.song.buffer = null;
}
function resumeAllAudio() {
  resumeAudio();
  bgm.resume();
}
window.__mbPauseAudio = pauseAllAudio;
window.__mbResumeAudio = resumeAllAudio;

document.addEventListener('visibilitychange', () => {
  if (document.hidden) pauseAllAudio();
  else resumeAllAudio();
});
window.addEventListener('pagehide', pauseAllAudio);

// ================================================================ results

function showResult(res) {
  exitPlayMode();
  S.lastResult = res;
  // story clears are recorded the moment the result appears, not when the player presses
  // "이야기 계속": leaving, retrying or closing the game from here must not lose the clear
  if (S.storyRun?.onClear && !res.failed) { try { S.storyRun.onClear(res); } catch (e) { console.error(e); } }
  const run = S.lastRun;
  const rank = run.mode === 'rank';
  const failed = !!res.failed;
  const gradeEl = $('#resGrade');
  gradeEl.textContent = failed ? 'FAILED' : res.grade;
  gradeEl.className = 'grade' + (failed ? ' fail' : '');
  gradeEl.style.animation = 'none'; void gradeEl.offsetWidth; gradeEl.style.animation = '';
  $('#resTitle').textContent = S.song.title;
  $('#resTags').innerHTML = `<span class="badge ${run.mode}">${rank ? 'RANK' : 'PRACTICE'}</span><span class="badge">LV.${levelNo(run.level)} ${LEVELS[run.level].name}</span>`
    + (!failed && res.counts.miss === 0 ? `<span class="badge" style="color:var(--gold);border-color:rgba(255,201,77,.5)">${res.grade === 'SSS' ? 'ALL PERFECT' : 'FULL COMBO'}</span>` : '')
    + (run.autoplay ? '<span class="badge">AUTO</span>' : '');
  countUp($('#resScore'), res.score);
  $('#resSub').innerHTML = failed
    ? `<span>${t('전체 정확도 <b>{v}%</b>', { v: res.overallAcc.toFixed(2) })}</span><span>${t('판정된 노트 정확도 <b>{v}%</b>', { v: res.acc.toFixed(2) })}</span><span>${t('최대 콤보 <b>{v}</b>', { v: res.maxCombo })}</span>`
    : `<span>${t('정확도 <b>{v}%</b>', { v: res.acc.toFixed(2) })}</span><span>${t('최대 콤보 <b>{v}</b>', { v: res.maxCombo })} / ${res.units}</span>`;
  const c = res.counts;
  $('#resCounts').innerHTML = [['PERFECT', c.perfect, '#7df9ff'], ['GREAT', c.great, '#8dff9a'], ['GOOD', c.good, '#ffd166'], ['MISS', c.miss, '#ff5c7a']]
    .map(([n, v, col]) => `<div><span style="color:${col}">${n}</span><span>${v}</span></div>`).join('');
  $('#resFastSlow').innerHTML = `<span style="color:#6ecbff">FAST ${res.fast}</span><span>${t('평균 {mean}ms · 편차 {sd}ms', { mean: (res.meanErr >= 0 ? '+' : '') + res.meanErr.toFixed(1), sd: res.sdErr.toFixed(1) })}</span><span style="color:#ff9d6e">SLOW ${res.slow}</span>`;
  $('#backSongBtn').hidden = !!S.storyRun;
  $('#storyNextBtn').hidden = !S.storyRun;
  show('result');
  requestAnimationFrame(() => drawHistogram(res));
  offsetSuggestion(res);

  // ranking
  const panel = $('#resRankPanel');
  const form = $('#submitForm');
  const msg = $('#submitMsg');
  $('#resBoard').innerHTML = '';
  if (!rank) {
    panel.hidden = false; form.hidden = true;
    msg.textContent = t('연습 모드 기록은 순위에 반영되지 않습니다. 랭크 모드로 도전해 보세요.');
  } else if (failed) {
    panel.hidden = false; form.hidden = true;
    msg.textContent = t('탈락한 기록은 순위에 등록되지 않습니다.');
    loadResultBoard();
  } else {
    const newBest = saveBest(S.song.id, run.level, res);
    panel.hidden = false; form.hidden = false;
    msg.textContent = newBest ? t('개인 최고 기록입니다! 이름을 입력해 순위에 등록하세요.') : t('이름을 입력해 순위에 등록하세요.');
    $('#playerName').value = S.settings.player || '';
    form.dataset.submitted = '';
    loadResultBoard();
    if (!S.server.ok) { form.hidden = true; msg.textContent = t('랭킹 서버에 연결되지 않아 등록할 수 없습니다.'); }
  }
}

async function loadResultBoard() {
  if (!S.server.ok) return;
  try {
    const { rows } = await api(`/api/scores?song=${S.song.id}&level=${S.lastRun.level}`);
    renderBoard($('#resBoard'), rows.slice(0, 10), S.settings.player);
  } catch { /* ignore */ }
}

$('#submitForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  if (form.dataset.submitted === '1') return;
  const name = $('#playerName').value.trim();
  if (!name) return;
  const res = S.lastResult, run = S.lastRun;
  form.dataset.submitted = '1';
  try {
    const out = await api('/api/scores', {
      song: S.song.id, songTitle: S.song.title, level: run.level, name,
      score: res.score, acc: res.acc, maxCombo: res.maxCombo, grade: res.grade, fc: res.fc, counts: res.counts,
    });
    S.settings.player = name; persist();
    form.hidden = true;
    $('#submitMsg').innerHTML = out.personalBest
      ? t('<b style="color:var(--gold)">{rank}위</b> / {total}명 — 등록 완료!', { rank: out.rank, total: out.total })
      : t('등록 완료. 이 곡의 내 최고 순위는 <b>{rank}위</b>입니다.', { rank: out.rank });
    const mine = out.rows.find(r => r.name === name);
    renderBoard($('#resBoard'), out.rows.slice(0, 10), name, mine?.id);
    toast(t('랭킹 {rank}위!', { rank: out.rank }));
  } catch (err) {
    form.dataset.submitted = '';
    toast(t('등록 실패: {msg}', { msg: t(err.message) }), true);
  }
});

function countUp(el, target) {
  const t0 = performance.now(), dur = 900;
  const step = (now) => {
    const p = Math.min(1, (now - t0) / dur);
    el.textContent = fmtScore(Math.round(target * (1 - Math.pow(1 - p, 3))));
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function drawHistogram(res) {
  const c = $('#histCanvas');
  const r = c.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
  const g = c.getContext('2d');
  g.scale(dpr, dpr);
  const W = r.width, H = r.height;
  const win = JUDGE[S.lastRun.judge] || JUDGE.normal;
  const range = win.good * 1000;
  const bins = 41, counts = new Array(bins).fill(0);
  for (const e of res.errors) {
    const i = Math.round(((e + range) / (2 * range)) * (bins - 1));
    if (i >= 0 && i < bins) counts[i]++;
  }
  const max = Math.max(1, ...counts);
  // judgement zones
  const zx = (ms) => W / 2 + (ms / range) * (W / 2);
  g.fillStyle = 'rgba(255,209,102,0.06)'; g.fillRect(0, 0, W, H - 16);
  g.fillStyle = 'rgba(141,255,154,0.07)'; g.fillRect(zx(-win.great * 1000), 0, zx(win.great * 1000) - zx(-win.great * 1000), H - 16);
  g.fillStyle = 'rgba(125,249,255,0.09)'; g.fillRect(zx(-win.perfect * 1000), 0, zx(win.perfect * 1000) - zx(-win.perfect * 1000), H - 16);
  const bw = W / bins;
  for (let i = 0; i < bins; i++) {
    const h = (counts[i] / max) * (H - 24);
    const ms = (i / (bins - 1)) * 2 * range - range;
    g.fillStyle = Math.abs(ms) <= win.perfect * 1000 ? '#7df9ff' : Math.abs(ms) <= win.great * 1000 ? '#8dff9a' : '#ffd166';
    g.fillRect(i * bw + 1, H - 16 - h, bw - 2, h);
  }
  g.fillStyle = 'rgba(255,255,255,0.5)'; g.fillRect(W / 2 - 0.5, 0, 1, H - 16);
  g.fillStyle = '#ff7fa3'; g.fillRect(zx(res.meanErr) - 1, 0, 2, H - 16);
  g.fillStyle = 'rgba(255,255,255,0.45)';
  g.font = '11px "Chakra Petch", sans-serif';
  g.textAlign = 'left'; g.fillText(`-${Math.round(range)}ms`, 2, H - 3);
  g.textAlign = 'center'; g.fillText('0', W / 2, H - 3);
  g.textAlign = 'right'; g.fillText(`+${Math.round(range)}ms`, W - 2, H - 3);
}

function offsetSuggestion(res) {
  const el = $('#offsetSuggest');
  if (res.autoplay || res.errors.length < 20 || Math.abs(res.meanErr) < 4) {
    el.innerHTML = res.errors.length >= 20 ? t('타이밍이 잘 맞고 있습니다. 싱크 보정이 필요 없습니다.') : '';
    return;
  }
  // trimmed mean is robust against a few wild hits
  const s = [...res.errors].sort((a, b) => a - b);
  const cut = Math.floor(s.length * 0.1);
  const core = s.slice(cut, s.length - cut);
  const m = core.reduce((a, b) => a + b, 0) / core.length;
  const delta = Math.round(m);
  if (Math.abs(delta) < 4) { el.innerHTML = t('타이밍이 잘 맞고 있습니다.'); return; }
  const next = Math.max(-250, Math.min(250, (S.settings.offset || 0) + delta));
  el.innerHTML = `<span>${delta > 0 ? t('평균적으로 <b>{ms}ms 늦게</b> 쳤습니다.', { ms: Math.abs(delta) }) : t('평균적으로 <b>{ms}ms 빠르게</b> 쳤습니다.', { ms: Math.abs(delta) })}</span>` +
    `\n    <button class="btn small" id="applyOffset">${t('오프셋 {from}ms → {to}ms 적용', { from: S.settings.offset, to: next })}</button>`;
  $('#applyOffset').addEventListener('click', () => {
    S.settings.offset = next; persist();
    el.innerHTML = `<span>${t('오프셋을 <b>{ms}ms</b>로 적용했습니다. 다음 플레이부터 반영됩니다.', { ms: next })}</span>`;
  });
}

$('#retryBtn').addEventListener('click', () => startGame(S.lastRun));
$('#backSongBtn').addEventListener('click', leaveResult);

// ================================================================ ranking modal

let rkLevel = 1;
async function openRanking() {
  openModal('rankingModal');
  rkTab('overall');
  const songs = await listSongs();
  const sel = $('#rkSongSel');
  sel.innerHTML = songs.map(s => `<option value="${s.id}">${esc(s.title)}</option>`).join('') || `<option value="">${t('라이브러리가 비어 있습니다')}</option>`;
  if (S.song) sel.value = S.song.id;
  rkLevel = S.level;
  segSet('#rkLevelSeg', rkLevel);
  loadOverall();
}

function rkTab(t) {
  $$('[data-rtab]').forEach(b => b.classList.toggle('active', b.dataset.rtab === t));
  $('#rkOverall').hidden = t !== 'overall';
  $('#rkSong').hidden = t !== 'song';
  if (t === 'song') loadRkSong();
}

async function loadOverall() {
  const tb = $('#rkOverallBody');
  if (!S.server.ok) { tb.innerHTML = `<tr class="empty-row"><td colspan="6">${t('랭킹 서버에 연결되지 않았습니다.')}</td></tr>`; return; }
  try {
    const { rows } = await api('/api/ranking');
    tb.innerHTML = rows.length ? rows.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.name)}</td><td>${fmtScore(r.total)}</td><td>${r.charts}</td><td>${r.avgAcc.toFixed(2)}%</td><td>${r.fc}</td></tr>`).join('')
      : `<tr class="empty-row"><td colspan="6">${t('아직 등록된 기록이 없습니다.')}</td></tr>`;
  } catch { tb.innerHTML = `<tr class="empty-row"><td colspan="6">${t('불러오지 못했습니다.')}</td></tr>`; }
}

async function loadRkSong() {
  const tb = $('#rkSongBody');
  const id = $('#rkSongSel').value;
  if (!id || !S.server.ok) { tb.innerHTML = `<tr class="empty-row"><td colspan="6">${t('표시할 곡이 없습니다.')}</td></tr>`; return; }
  try {
    const { rows } = await api(`/api/scores?song=${id}&level=${rkLevel}`);
    tb.innerHTML = rows.length ? rows.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.name)}</td><td>${fmtScore(r.score)}</td><td>${r.acc.toFixed(2)}%</td><td>${r.maxCombo}${r.fc ? ' FC' : ''}</td><td style="color:${gradeColor(r.grade)}">${esc(r.grade)}</td></tr>`).join('')
      : `<tr class="empty-row"><td colspan="6">${t('이 레벨에는 아직 기록이 없습니다.')}</td></tr>`;
  } catch { tb.innerHTML = `<tr class="empty-row"><td colspan="6">${t('불러오지 못했습니다.')}</td></tr>`; }
}

$$('[data-rtab]').forEach(b => b.addEventListener('click', () => rkTab(b.dataset.rtab)));
$('#rkSongSel').addEventListener('change', loadRkSong);
$('#rkLevelSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; rkLevel = Number(b.dataset.v); segSet('#rkLevelSeg', rkLevel); loadRkSong(); });

// ================================================================ settings modal

let setTab = 'general';
let listening = -1;

// The same dialog serves the menus and the pause screen. From a paused game it shows just the "game"
// tab (plus the scroll speed of the level being played); whatever is changed there applies when the
// song continues, see Game.applySettings().
function openSettings(ingame = false) {
  $('#settingsModal').classList.toggle('ingame', ingame);
  if (ingame) setTab = 'game';
  openModal('settingsModal');
  renderSettings();
}
const settingsInGame = () => $('#settingsModal').classList.contains('ingame');

function renderSettings() {
  const sl = $('#sLang');
  // "auto" follows the device language (and is what a fresh install uses); the name in brackets is what that resolves to
  if (!sl.options.length) sl.innerHTML = `<option value="auto">${t('기기 언어 따르기')} (${LANGS[detectLang('')]})</option>` + Object.entries(LANGS).map(([k, name]) => `<option value="${k}">${name}</option>`).join('');
  sl.value = LANGS[S.settings.lang] ? S.settings.lang : 'auto';
  $$('#settingsModal .tab').forEach(b => b.classList.toggle('active', b.dataset.tab === String(setTab)));
  $('#tabGeneral').hidden = setTab !== 'general';
  $('#tabGame').hidden = setTab !== 'game';
  $('#tabLevel').hidden = setTab === 'general' || setTab === 'game';
  const s = S.settings;
  if (setTab === 'general') {
    $('#sName').value = s.player;
    setRange('#sBgm', s.bgmVolume, v => `${Math.round(v * 100)}%`);
  } else if (setTab === 'game') {
    const ingame = settingsInGame();
    $('#gSpeedField').hidden = !ingame;
    if (ingame) setRange('#gSpeed', levelCfg(S.lastRun?.level ?? S.level).speed, v => `${Number(v).toFixed(1)}×`);
    setRange('#sOffset', s.offset, v => `${v > 0 ? '+' : ''}${v}ms`);
    setRange('#sMusic', s.musicVolume, v => `${Math.round(v * 100)}%`);
    setRange('#sHit', s.hitVolume, v => `${Math.round(v * 100)}%`);
    setRange('#sDim', s.bgDim, v => `${Math.round(v * 100)}%`);
    setRange('#sCover', s.laneCover, v => `${Math.round(v * 100)}%`);
    $('#sHitOn').checked = s.hitSound;
    segSet('#sHitKind', HIT_KINDS.includes(s.hitKind) ? s.hitKind : HIT_KINDS[0]);
    segSet('#sHitTiming', s.hitTiming === 'tap' ? 'tap' : 'note');
    const canBuzz = hasHaptics();
    $('#hapticField').hidden = !(isTouch() || NATIVE);
    $('#hapticNote').textContent = canBuzz ? '' : t('이 기기는 진동을 지원하지 않습니다');
    $('#sHaptic').checked = s.haptics && canBuzz;
    $('#sHaptic').disabled = !canBuzz;
    segSet('#sHapticStrength', s.hapticStrength);
    $('#sFx').checked = s.effects === 'high';
    $('#sFS').checked = s.fastSlow;
    $('#sFps').checked = !!s.showFps;
  } else {
    const l = Number(setTab), cfg = levelCfg(l);
    const colors = laneColors(LEVELS[l].lanes);
    $('#keybind').innerHTML = cfg.keys.map((k, i) => `<button data-lane="${i}" style="--kc:${colors[i]}" class="${listening === i ? 'listen' : ''}">${listening === i ? '…' : esc(keyLabel(k))}<small>${t('{n}번 칸', { n: i + 1 })}</small></button>`).join('');
    setRange('#lSpeed', cfg.speed, v => `${Number(v).toFixed(1)}×`);
    setRange('#lDensity', cfg.density, v => `${v}%`);
    segSet('#lJudge', cfg.judge);
    $('#lChords').checked = cfg.chords;
    $('#lHolds').checked = cfg.holds;
    $('#lSlides').checked = cfg.slides;
    $('#lSixteenths').checked = cfg.sixteenths;
  }
}

$$('#settingsModal .tab').forEach(b => b.addEventListener('click', () => { setTab = Number(b.dataset.tab) || b.dataset.tab; listening = -1; renderSettings(); }));
const bindRange = (sel, key, fmt, cast = Number) => $(sel).addEventListener('input', (e) => {
  S.settings[key] = cast(e.target.value); persist(); setRange(sel, e.target.value, fmt); applyVolumes();
});
$('#sName').addEventListener('input', (e) => { S.settings.player = e.target.value.trim().slice(0, 16); persist(); });
bindRange('#sOffset', 'offset', v => `${v > 0 ? '+' : ''}${v}ms`);
bindRange('#sMusic', 'musicVolume', v => `${Math.round(v * 100)}%`);
bindRange('#sBgm', 'bgmVolume', v => `${Math.round(v * 100)}%`);
bindRange('#sHit', 'hitVolume', v => `${Math.round(v * 100)}%`);
$('#sHit').addEventListener('change', async () => { await unlockAudio(); applyVolumes(); playHit(); }); // let go of the slider → hear it
// in-game only: scroll speed of the level being played
$('#gSpeed').addEventListener('input', (e) => {
  levelCfg(S.lastRun?.level ?? S.level).speed = Math.round(Number(e.target.value) * 10) / 10;
  setRange('#gSpeed', e.target.value, v => `${Number(v).toFixed(1)}×`);
  persist();
});
bindRange('#sDim', 'bgDim', v => `${Math.round(v * 100)}%`);
bindRange('#sCover', 'laneCover', v => `${Math.round(v * 100)}%`);
$('#sHitOn').addEventListener('change', (e) => { S.settings.hitSound = e.target.checked; persist(); applyVolumes(); });
$('#sHitKind').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  S.settings.hitKind = b.dataset.v;
  persist();
  segSet('#sHitKind', S.settings.hitKind);
  await unlockAudio();
  applyVolumes();
  playHit(); // preview
});
$('#sHitTiming').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; S.settings.hitTiming = b.dataset.v; persist(); segSet('#sHitTiming', b.dataset.v); });
$('#sHaptic').addEventListener('change', (e) => { S.settings.haptics = e.target.checked; persist(); if (e.target.checked) haptic(S.settings.hapticStrength); });
$('#sHapticStrength').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  S.settings.hapticStrength = Number(b.dataset.v);
  persist();
  segSet('#sHapticStrength', S.settings.hapticStrength);
  haptic(S.settings.hapticStrength); // preview
});
$('#sFx').addEventListener('change', (e) => { S.settings.effects = e.target.checked ? 'high' : 'low'; persist(); });
$('#sFS').addEventListener('change', (e) => { S.settings.fastSlow = e.target.checked; persist(); });
$('#sFps').addEventListener('change', (e) => { S.settings.showFps = e.target.checked; persist(); $('#hudFps').hidden = !e.target.checked; });

const levelChanged = () => { persist(); if (S.song) renderSong(); };
$('#keybind').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; listening = Number(b.dataset.lane); renderSettings(); });
window.addEventListener('keydown', (e) => {
  if (listening < 0 || $('#settingsModal').hidden) return;
  e.preventDefault(); e.stopPropagation();
  if (e.code === 'Escape') { listening = -1; renderSettings(); return; }
  const cfg = levelCfg(Number(setTab));
  const other = cfg.keys.indexOf(e.code);
  if (other >= 0 && other !== listening) cfg.keys[other] = cfg.keys[listening]; // swap
  cfg.keys[listening] = e.code;
  listening = listening + 1 < cfg.keys.length ? listening + 1 : -1; // advance to the next lane
  levelChanged();
  renderSettings();
}, true);
$('#lSpeed').addEventListener('input', (e) => { levelCfg(Number(setTab)).speed = Math.round(Number(e.target.value) * 10) / 10; setRange('#lSpeed', e.target.value, v => `${Number(v).toFixed(1)}×`); levelChanged(); });
$('#lDensity').addEventListener('input', (e) => { levelCfg(Number(setTab)).density = Number(e.target.value); setRange('#lDensity', e.target.value, v => `${v}%`); });
$('#lDensity').addEventListener('change', levelChanged);
$('#lJudge').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; levelCfg(Number(setTab)).judge = b.dataset.v; segSet('#lJudge', b.dataset.v); levelChanged(); });
for (const [id, key] of [['#lChords', 'chords'], ['#lHolds', 'holds'], ['#lSlides', 'slides'], ['#lSixteenths', 'sixteenths']]) {
  $(id).addEventListener('change', (e) => { levelCfg(Number(setTab))[key] = e.target.checked; levelChanged(); });
}
$('#lReset').addEventListener('click', () => { S.settings.levels[setTab] = defaultLevelSettings(Number(setTab)); levelChanged(); renderSettings(); toast(t('Lv.{level} 설정을 기본값으로 되돌렸습니다', { level: levelNo(setTab) })); });

// ================================================================ calibration

const calib = { running: false, clicks: [], taps: [], timer: 0, sources: [], clock: new AudioClock() };

function openCalib() {
  openModal('calibModal');
  calibReset();
}
function calibReset() {
  calib.running = false;
  calib.taps = [];
  calib.sources.forEach(s => { try { s.stop(); } catch { /* noop */ } });
  calib.sources = [];
  cancelAnimationFrame(calib.timer);
  $('#calibCount').textContent = '0 / 16';
  $('#calibDots').innerHTML = '';
  $('#calibResult').textContent = '';
  $('#calibApply').disabled = true;
  $('#calibStart').textContent = t('시작');
}
async function calibStart() {
  calibReset();
  await unlockAudio();
  applyVolumes();
  const c = getCtx();
  const P = 0.5; // 120 BPM
  const t0 = c.currentTime + 0.6;
  calib.clicks = [];
  for (let i = 0; i < 28; i++) { calib.clicks.push(t0 + i * P); calib.sources.push(scheduleClick(t0 + i * P, i % 4 === 0)); }
  calib.running = true;
  calib.clock.reset();
  $('#calibStart').textContent = t('다시 시작');
  const ring = $('#calibRing');
  const loop = () => {
    if (!calib.running) return;
    const now = calib.clock.now();
    const near = calib.clicks.some(t => now >= t && now - t < 0.09);
    ring.classList.toggle('beat', near);
    if (now > calib.clicks[calib.clicks.length - 1] + 0.6) { calibFinish(); return; }
    calib.timer = requestAnimationFrame(loop);
  };
  loop();
}
function calibTap(stamp) {
  if (!calib.running) return;
  const t = calib.clock.at(stamp);
  let best = calib.clicks[0];
  for (const c of calib.clicks) if (Math.abs(c - t) < Math.abs(best - t)) best = c;
  const d = (t - best) * 1000;
  if (Math.abs(d) > 220) return;
  calib.taps.push(d);
  $('#calibCount').textContent = `${calib.taps.length} / 16`;
  const dot = document.createElement('i');
  dot.style.left = `${50 + Math.max(-48, Math.min(48, d / 4))}%`;
  $('#calibDots').appendChild(dot);
  if (calib.taps.length >= 16) calibFinish();
}
function calibFinish() {
  calib.running = false;
  calib.sources.forEach(s => { try { s.stop(); } catch { /* noop */ } });
  $('#calibRing').classList.remove('beat');
  if (calib.taps.length < 8) { $('#calibResult').textContent = t('탭이 부족합니다. 다시 시도해 주세요.'); return; }
  const s = calib.taps.slice(2).sort((a, b) => a - b);
  const cut = Math.floor(s.length * 0.15);
  const core = s.slice(cut, s.length - cut);
  const m = Math.round(core.reduce((a, b) => a + b, 0) / core.length);
  const sd = Math.sqrt(core.reduce((a, b) => a + (b - m) ** 2, 0) / core.length);
  calib.result = m;
  $('#calibResult').innerHTML = t('측정 오프셋 <b style="color:var(--cyan)">{ms}ms</b> <span class="muted">(편차 ±{sd}ms)</span>', { ms: (m > 0 ? '+' : '') + m, sd: sd.toFixed(0) });
  $('#calibApply').disabled = false;
}
$('#calibStart').addEventListener('click', calibStart);
$('#calibApply').addEventListener('click', () => {
  S.settings.offset = Math.max(-250, Math.min(250, calib.result));
  persist();
  renderSettings();
  closeModal('calibModal');
  toast(t('싱크 오프셋 {ms}ms 적용', { ms: S.settings.offset }));
});
$('#calibBtn').addEventListener('click', openCalib);
window.addEventListener('keydown', (e) => {
  if ($('#calibModal').hidden || !calib.running || e.repeat) return;
  if (e.code === 'Escape') return;
  e.preventDefault();
  calibTap(e.timeStamp);
}, true);
$('#calibRing').addEventListener('pointerdown', (e) => calibTap(e.timeStamp));

// ================================================================ global wiring

$$('[data-open]').forEach(b => b.addEventListener('click', () => ({ ranking: openRanking, credits: () => openModal('creditsModal') }[b.dataset.open] || (() => openSettings()))()));
$('#creditsBtn').addEventListener('click', () => { closeModal('settingsModal'); openModal('creditsModal'); });
$('#pauseSettingsBtn').addEventListener('click', () => { if (pauseReady()) openSettings(true); });
$$('.modal [data-close]').forEach(b => b.addEventListener('click', () => {
  const m = b.closest('.modal');
  if (m.id === 'calibModal') calibReset();
  m.hidden = true;
  listening = -1;
}));
$$('.modal').forEach(m => m.addEventListener('pointerdown', (e) => {
  if (e.target === m && m.id !== 'loadingModal') { if (m.id === 'calibModal') calibReset(); m.hidden = true; listening = -1; }
}));

$('#fileInput').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) importFromFile(f); e.target.value = ''; });
const dz = $('#dropZone');
['dragenter', 'dragover'].forEach(t => window.addEventListener(t, (e) => { e.preventDefault(); dz.classList.add('over'); }));
['dragleave', 'drop'].forEach(t => window.addEventListener(t, (e) => { e.preventDefault(); if (t === 'drop' || e.target === document.documentElement) dz.classList.remove('over'); }));
window.addEventListener('drop', (e) => {
  const f = e.dataTransfer?.files?.[0];
  if (f && $('#home').classList.contains('active')) importFromFile(f);
});

// keyboard shortcuts outside of gameplay
window.addEventListener('keydown', (e) => {
  if (listening >= 0 || !$('#calibModal').hidden) return;
  const openM = $$('.modal').find(m => !m.hidden);
  if (openM) {
    if (e.code === 'Escape' && openM.id !== 'loadingModal') { openM.hidden = true; listening = -1; }
    return;
  }
  if (e.target instanceof Element && e.target.matches('input, select, textarea')) return;
  if ($('#song').classList.contains('active')) {
    if (e.code === 'Enter') { e.preventDefault(); startGame(); }
    else if (e.code === 'Escape') { show('home'); renderLibrary(); }
    else if (['Digit1', 'Digit2', 'Digit3', 'Digit4'].includes(e.code)) { S.level = LEVEL_ORDER[Number(e.code.slice(5)) - 1]; renderSong(); }
    else if (e.code === 'KeyR' || e.code === 'KeyP') { S.mode = e.code === 'KeyR' ? 'rank' : 'practice'; renderSong(); }
  } else if ($('#result').classList.contains('active')) {
    if (e.code === 'Enter') { e.preventDefault(); startGame(S.lastRun); }
    else if (e.code === 'Escape') { leaveResult(); }
  }
});

// initial
$$('input[type=range]').forEach(r => r.addEventListener('input', () => fillRange(r)));
applyVolumes();
loadHitSounds();
if ($('#title').classList.contains('active')) bgm.play('title');
checkServer();
renderLibrary();
loadCatalog();

if (NATIVE && NATIVE.checkUpdate) {
  $('#appUpdateField').hidden = false;
  if (NATIVE.buildInfo) $('#appVersionInfo').textContent = NATIVE.buildInfo();
  $('#checkUpdateBtn').addEventListener('click', () => NATIVE.checkUpdate());
}

// Android back button: returns true when handled, false lets the app move to background.
window.__mbBack = () => {
  const openM = $$('.modal').find(m => !m.hidden);
  if (openM) { if (openM.id !== 'loadingModal') { if (openM.id === 'calibModal') calibReset(); openM.hidden = true; listening = -1; } return true; }
  if ($('#play').classList.contains('active')) {
    const g = S.game;
    if (g && g.state === 'playing') { g.pause(); return true; }
    if (g && g.state === 'paused') { $('#quitBtn').click(); return true; }
    return true;
  }
  if ($('#result').classList.contains('active')) { leaveResult(); return true; }
  if ($('#storyScreen').classList.contains('active')) { window.storyManager?.finishDialogue(); return true; }
  if ($('#storyMap').classList.contains('active')) { $('#mapBack').click(); return true; }
  if ($('#song').classList.contains('active')) { show('home'); renderLibrary(); return true; }
  if ($('#home').classList.contains('active')) { show('title'); return true; }
  return false;
};

// Shells that must ask before leaving (Apps in Toss) call this when back is pressed at the title.
window.__mbConfirmExit = (onYes) => {
  $('#exitModal').hidden = false;
  $('#exitNo').onclick = () => { $('#exitModal').hidden = true; };
  $('#exitYes').onclick = () => { $('#exitModal').hidden = true; onYes(); };
};

// debug handle (read-only use from devtools)
window.__maestro = S;

window.MAESTRO_API = {
  openSong,
  startGame,
  show,
  getCatalog: () => catalog
};

window.MAESTRO_API.playBuiltin = playBuiltin;
window.MAESTRO_API.playStoryEpisode = playStoryEpisode;
window.MAESTRO_API.playTutorialStep = playTutorialStep;
window.MAESTRO_API.settings = () => S.settings;
window.MAESTRO_API.persist = persist;
window.MAESTRO_API.toast = toast;
