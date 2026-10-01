// Localisation. Korean is the source language and doubles as the lookup key (gettext style):
//   t('불러오기 실패: {msg}', { msg })  →  "Loading failed: …" in English
// locales/<lang>.json maps each Korean source string to its translation; anything missing falls
// back to Korean, so a new or edited line never shows a blank. index.html needs no markup: its
// Korean text and attributes are swapped at start-up by translateDom(). Story text and song titles
// have their own overlay files (data/i18n/story.<lang>.json, data/i18n/catalog.<lang>.json).
//
// Language: the saved setting, else the first supported language in the OS / browser list, else
// English. ?lang=xx in the URL overrides everything (testing).
import { loadSettings } from './store.js';

export const LANGS = { ko: '한국어', en: 'English', ja: '日本語', 'zh-CN': '简体中文' };

export function detectLang(saved) {
  const q = new URLSearchParams(location.search).get('lang');
  if (q && LANGS[q]) return q;
  if (saved && LANGS[saved]) return saved;
  for (const raw of navigator.languages || [navigator.language || '']) {
    const l = String(raw).toLowerCase();
    if (l.startsWith('ko')) return 'ko';
    if (l.startsWith('ja')) return 'ja';
    if (l.startsWith('zh')) return 'zh-CN'; // Traditional-Chinese players get Simplified until zh-TW exists
    if (l.startsWith('en')) return 'en';
  }
  return 'en';
}

let current = 'ko';
let dict = {};

export const lang = () => current;

export function t(src, params) {
  let s = (current !== 'ko' && dict[src]) || src;
  if (params) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
  return s;
}

async function fetchJson(url) {
  try { const r = await fetch(url, { cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; }
}

// Overlay files carry the Korean source next to each translation; a line whose source changed
// since it was translated is left in Korean rather than showing an outdated translation.
export async function loadOverlay(name) {
  if (current === 'ko') return null;
  return fetchJson(`data/i18n/${name}.${current}.json`);
}

// Story overlay: { "<JSON pointer into story.json>": { src, text } }
export async function localizeStory(data) {
  const ov = await loadOverlay('story');
  if (!ov || !data) return data;
  for (const [ptr, { src, text }] of Object.entries(ov)) {
    const keys = ptr.split('/').filter(Boolean);
    let o = data;
    for (let i = 0; i < keys.length - 1 && o; i++) o = o[keys[i]];
    const k = keys[keys.length - 1];
    if (o && o[k] === src && text) o[k] = text;
  }
  return data;
}

// Catalog overlay: { "<file>": { title: { src, text }, artist: { src, text }, … } }
export async function localizeCatalog(songs) {
  const ov = await loadOverlay('catalog');
  if (!ov) return songs;
  for (const s of songs) {
    const o = ov[s.file]; if (!o) continue;
    for (const [field, { src, text }] of Object.entries(o)) if (s[field] === src && text) s[field] = text;
  }
  return songs;
}

// ---------------------------------------------------------------- static page text
const INLINE = new Set(['B', 'U', 'EM', 'STRONG', 'SMALL', 'BR', 'KBD', 'I', 'SPAN']);
const HANGUL = /[가-힣]/;
const ATTRS = ['placeholder', 'aria-label', 'title'];
const norm = (s) => s.replace(/\s+/g, ' ').trim();

// An element is translated as one unit (innerHTML) when it holds Korean and only inline markup
// with no ids or form controls, so "노트가 <b>+</b>, 늦게 <b>−</b>" keeps its word order.
function isUnit(el) {
  if (![...el.childNodes].some(n => n.nodeType === 3 && HANGUL.test(n.nodeValue))) return false;
  return [...el.querySelectorAll('*')].every(c => INLINE.has(c.tagName) && !c.id && !c.className && !c.attributes.length);
}

// Walks the page and yields every translatable piece: { kind: 'html'|'text'|'attr', key, apply }
function* pieces(root) {
  const walk = function* (el) {
    if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.tagName === 'svg') return;
    for (const a of ATTRS) {
      const v = el.getAttribute?.(a);
      if (v && HANGUL.test(v)) yield { kind: 'attr', key: norm(v), apply: (s) => el.setAttribute(a, s) };
    }
    if (isUnit(el)) { yield { kind: 'html', key: norm(el.innerHTML), apply: (s) => { el.innerHTML = s; } }; return; }
    for (const n of el.childNodes) {
      if (n.nodeType === 3 && HANGUL.test(n.nodeValue)) {
        const lead = n.nodeValue.match(/^\s*/)[0], tail = n.nodeValue.match(/\s*$/)[0];
        yield { kind: 'text', key: norm(n.nodeValue), apply: (s) => { n.nodeValue = lead + s + tail; } };
      } else if (n.nodeType === 1) yield* walk(n);
    }
  };
  yield* walk(root);
}

export function translateDom(root = document.body) {
  if (current === 'ko') return;
  for (const p of pieces(root)) { const tr = dict[p.key]; if (tr) p.apply(tr); }
}

// for tools/i18n-extract.mjs: every Korean string on the page, as the translator will see it
export function collectDomKeys(root = document.body) {
  return [...pieces(root)].map(p => p.key);
}

// ---------------------------------------------------------------- start-up
const settings = loadSettings();
current = detectLang(settings.lang);
if (current !== 'ko') dict = (await fetchJson(`locales/${current}.json`)) || {};
document.documentElement.lang = current;
document.documentElement.dataset.lang = current;
const titleKey = document.title;
if (dict[titleKey]) document.title = dict[titleKey];
translateDom();
