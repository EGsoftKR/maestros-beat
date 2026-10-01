// Translation pipeline. Korean is the source; translations live in i18n/<lang>/ (not shipped) and
// are built into the files the game loads.
//
//   node tools/i18n.mjs extract   # i18n/source/{ui,story,catalog}.json from the game's Korean text
//   node tools/i18n.mjs build     # i18n/<lang>/*.json → public/locales/<lang>.json,
//                                 #   public/data/i18n/{story,catalog}.<lang>.json
//   node tools/i18n.mjs check     # missing / stale translations, broken {placeholders} or tags
//
// Translator files are flat maps:
//   ui.json       { "<Korean source string>": "<translation>" }
//   story.json    { "<JSON pointer into story.json>": "<translation>" }
//   catalog.json  { "<song file>|<field>": "<translation>" }
// The source files carry the Korean next to every key (plus the speaker for dialogue lines), so a
// translator never has to open the game data.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = (...a) => path.join(root, ...a);
const HANGUL = /[가-힣]/;
const LANGS = ['en', 'ja', 'zh-CN'];
const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o, null, 2) + '\n'); };

// ---------------------------------------------------------------- extract
function uiFromJs() {
  const keys = new Map(); // key → files
  for (const dir of ['public/js']) {
    for (const f of fs.readdirSync(P(dir)).filter(f => f.endsWith('.js'))) {
      const src = fs.readFileSync(P(dir, f), 'utf8');
      for (const m of src.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)) {
        const k = m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\');
        if (HANGUL.test(k)) keys.set(k, [...(keys.get(k) || []), f]);
      }
      // object-literal label maps passed through t(), e.g. t({ lenient: '관대', … }[x])
      for (const m of src.matchAll(/\bt\(\{([^}]*)\}\[/g)) for (const v of m[1].matchAll(/'([^']*[가-힣][^']*)'/g)) keys.set(v[1], [...(keys.get(v[1]) || []), f]);
    }
  }
  return keys;
}

// The same walk as public/js/i18n.js pieces(), on index.html parsed without a browser: elements whose
// Korean text sits beside only plain inline tags are one unit (innerHTML), the rest are text nodes.
function uiFromHtml() {
  const html = fs.readFileSync(P('public/index.html'), 'utf8');
  const keys = new Map();
  const add = (k) => { k = k.replace(/\s+/g, ' ').trim(); if (HANGUL.test(k)) keys.set(k, ['index.html']); };
  for (const m of html.matchAll(/\s(?:placeholder|aria-label|title)="([^"]*)"/g)) add(m[1]);
  const t = html.match(/<title>([^<]*)<\/title>/); if (t) add(t[1]);
  // tokenise
  const body = html.slice(html.indexOf('<body'));
  const tokens = [...body.matchAll(/<!--[\s\S]*?-->|<\/?([a-zA-Z0-9]+)([^>]*)>|[^<]+/g)].map(m => m[0].startsWith('<!--') ? null : m[1] ? { tag: m[1].toUpperCase(), close: m[0].startsWith('</'), attrs: m[2], raw: m[0], self: /\/>$/.test(m[0]) || ['BR', 'INPUT', 'IMG', 'META', 'LINK'].includes(m[1].toUpperCase()) } : { text: m[0] }).filter(Boolean);
  const INLINE = new Set(['B', 'U', 'EM', 'STRONG', 'SMALL', 'BR', 'KBD', 'I', 'SPAN']);
  // build a tree
  const rootN = { tag: 'ROOT', kids: [] }, stack = [rootN];
  for (const tk of tokens) {
    const top = stack[stack.length - 1];
    if (tk.text !== undefined) { top.kids.push({ text: tk.text }); continue; }
    if (tk.close) { while (stack.length > 1 && stack.pop().tag !== tk.tag); continue; }
    const n = { tag: tk.tag, attrs: tk.attrs.trim().replace(/\/$/, '').trim(), raw: tk.raw, kids: [] };
    top.kids.push(n);
    if (!tk.self) stack.push(n);
  }
  const inner = (n) => n.kids.map(k => k.text !== undefined ? k.text : k.tag === 'BR' ? '<br>' : `<${k.tag.toLowerCase()}${k.attrs ? ' ' + k.attrs : ''}>${inner(k)}</${k.tag.toLowerCase()}>`).join('');
  const allDesc = (n) => n.kids.flatMap(k => k.tag ? [k, ...allDesc(k)] : []);
  const walk = (n) => {
    if (['SCRIPT', 'STYLE', 'SVG'].includes(n.tag)) return;
    const hasText = n.kids.some(k => k.text !== undefined && HANGUL.test(k.text));
    if (hasText && allDesc(n).every(d => INLINE.has(d.tag) && !d.attrs)) { add(inner(n)); return; }
    for (const k of n.kids) { if (k.text !== undefined) { if (HANGUL.test(k.text)) add(k.text); } else walk(k); }
  };
  walk(rootN);
  return keys;
}

// strings that reach the screen from the servers (error toasts) and are passed through t()
const SERVER_MESSAGES = ['이름을 입력하세요', '잘못된 점수', '잘못된 레벨', '잘못된 곡 ID', '잘못된 요청', '잘못된 저장 항목'];

function extract() {
  const ui = new Map([...uiFromHtml(), ...uiFromJs()]);
  for (const m of SERVER_MESSAGES) ui.set(m, ['server']);
  const uiOut = {};
  for (const k of [...ui.keys()].sort()) uiOut[k] = { where: [...new Set(ui.get(k))].join(', ') };
  writeJson(P('i18n/source/ui.json'), uiOut);

  // story: every Korean string with its JSON pointer; dialogue lines carry the speaker
  const story = readJson(P('public/data/story.json'));
  const storyOut = {};
  const walk = (o, ptr) => {
    if (typeof o === 'string') { if (HANGUL.test(o)) storyOut[ptr] = { ko: o }; return; }
    if (Array.isArray(o)) { o.forEach((v, i) => walk(v, `${ptr}/${i}`)); return; }
    if (o && typeof o === 'object') {
      for (const [k, v] of Object.entries(o)) {
        walk(v, `${ptr}/${k}`);
        if (k === 'text' && typeof v === 'string' && storyOut[`${ptr}/${k}`] && o.speaker) storyOut[`${ptr}/${k}`].speaker = o.speaker;
      }
    }
  };
  walk(story, '');
  writeJson(P('i18n/source/story.json'), storyOut);

  // catalog: the fields shown in game (free-play cards, song screen, credits)
  const { songs } = readJson(P('public/songs/catalog.json'));
  const catOut = {};
  for (const s of songs) for (const f of ['title', 'artist', 'attribution']) if (s[f] && HANGUL.test(s[f])) catOut[`${s.file}|${f}`] = { ko: s[f] };
  writeJson(P('i18n/source/catalog.json'), catOut);
  console.log(`extracted: ui ${Object.keys(uiOut).length}, story ${Object.keys(storyOut).length}, catalog ${Object.keys(catOut).length}`);
}

// ---------------------------------------------------------------- check / build
const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(',');
const tags = (s) => [...String(s).matchAll(/<\/?([a-z0-9]+)/gi)].map(m => m[0].toLowerCase()).sort().join(',');

function load(lang) {
  return { ui: readJson(P(`i18n/${lang}/ui.json`), {}), story: readJson(P(`i18n/${lang}/story.json`), {}), catalog: readJson(P(`i18n/${lang}/catalog.json`), {}) };
}

function check(quiet = false) {
  const src = { ui: readJson(P('i18n/source/ui.json')), story: readJson(P('i18n/source/story.json')), catalog: readJson(P('i18n/source/catalog.json')) };
  let bad = 0;
  for (const lang of LANGS) {
    const tr = load(lang);
    const report = [];
    for (const part of ['ui', 'story', 'catalog']) {
      const keys = Object.keys(src[part]);
      const missing = keys.filter(k => !tr[part][k]);
      const extra = Object.keys(tr[part]).filter(k => !src[part][k]);
      const broken = keys.filter(k => {
        const v = tr[part][k]; if (!v) return false;
        const ko = part === 'ui' ? k : src[part][k].ko;
        return placeholders(ko) !== placeholders(v) || tags(ko) !== tags(v) || HANGUL.test(v);
      });
      bad += missing.length + broken.length;
      report.push(`${part} ${keys.length - missing.length}/${keys.length}` + (broken.length ? ` broken ${broken.length}` : '') + (extra.length ? ` stale ${extra.length}` : ''));
      if (!quiet) for (const k of [...missing.slice(0, 5)]) report.push(`    missing ${part}: ${k.slice(0, 80)}`);
      if (!quiet) for (const k of broken.slice(0, 10)) report.push(`    broken ${part}: ${k.slice(0, 60)} → ${String(tr[part][k]).slice(0, 80)}`);
    }
    console.log(`${lang}: ${report.join(' · ').replace(/ · {4}/g, '\n    ')}`);
  }
  return bad;
}

function build() {
  const src = { story: readJson(P('i18n/source/story.json')), catalog: readJson(P('i18n/source/catalog.json')) };
  for (const lang of LANGS) {
    const tr = load(lang);
    writeJson(P(`public/locales/${lang}.json`), tr.ui);
    const story = {};
    for (const [ptr, v] of Object.entries(tr.story)) if (src.story[ptr]) story[ptr] = { src: src.story[ptr].ko, text: v };
    writeJson(P(`public/data/i18n/story.${lang}.json`), story);
    const cat = {};
    for (const [key, v] of Object.entries(tr.catalog)) {
      if (!src.catalog[key]) continue;
      const [file, field] = key.split('|');
      (cat[file] ||= {})[field] = { src: src.catalog[key].ko, text: v };
    }
    writeJson(P(`public/data/i18n/catalog.${lang}.json`), cat);
  }
  console.log('built public/locales and public/data/i18n');
}

const cmd = process.argv[2];
if (cmd === 'extract') extract();
else if (cmd === 'build') build();
else if (cmd === 'check') process.exit(check() ? 1 : 0);
else { console.error('usage: node tools/i18n.mjs extract|build|check'); process.exit(1); }
