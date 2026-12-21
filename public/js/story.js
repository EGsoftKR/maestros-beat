// Story mode: title lobby (difficulty), act/episode map, visual-novel dialogue, and the play loop.
// Progress lives in settings.story (store.js). Song loading and the game itself are app.js's job,
// reached through window.MAESTRO_API.
import { LEVELS, LEVEL_ORDER, levelNo } from './analyzer.js';
import { bgm } from './bgm.js';
import './app.js';
import { t, localizeStory } from './i18n.js'; // app.js waits for the save file to load; this makes story mode start after it (and its API)

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

class StoryManager {
  constructor() {
    this.data = null;
    this.actIndex = 0;
    this.dlg = null; // active dialogue { lines, i, typing, timer, resolve }

    // title
    $('#btnStory').addEventListener('click', () => this.startStory());
    $('#btnTutorial').addEventListener('click', async () => {
      if (!this.data) await this.load();
      if (!this.st.difficulty) { this.api.toast(t('먼저 난이도를 골라 주세요.')); return; }
      await this.tutorial();
      this.api.show('title'); this.renderTitle();
    });
    $('#diffCards').addEventListener('click', (e) => { const c = e.target.closest('.lv'); if (c) this.setDifficulty(Number(c.dataset.level)); });
    // map
    $('#mapBack').addEventListener('click', () => this.api.show('title') || this.renderTitle());
    $('#mapDiff').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { this.setDifficulty(Number(b.dataset.v)); this.renderMap(); } });
    $('#actList').addEventListener('click', (e) => { const c = e.target.closest('.act-card'); if (c && !c.disabled) { this.actIndex = Number(c.dataset.i); this.renderMap(); } });
    $('#epList').addEventListener('click', (e) => { const b = e.target.closest('.ep'); if (b && !b.disabled) this.playEpisode(b.dataset.id); });
    // dialogue: tap anywhere on the screen (except Skip) to advance
    $('#storyScreen').addEventListener('click', (e) => {
      if (e.target.closest('#storySkip')) return;
      this.next();
    });
    $('#storySkip').addEventListener('click', (e) => { e.stopPropagation(); this.finishDialogue(); });
    document.addEventListener('keydown', (e) => {
      if (!$('#storyScreen').classList.contains('active')) return;
      if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); this.next(); }
      else if (e.code === 'Escape') this.finishDialogue();
    });

    this.load().then(() => this.renderTitle());
    // developer unlock toggled (app.js): redraw whatever is showing
    window.addEventListener('maestro:dev', () => { if (!this.data) return; this.renderTitle(); if ($('#storyMap').classList.contains('active')) this.renderMap(); });
  }

  get api() { return window.MAESTRO_API; }
  get st() { return this.api.settings().story; }
  // developer unlock: every act and episode is playable; real clear records are untouched
  get dev() { return !!this.api.settings().devUnlock; }
  save() { this.api.persist(); }

  async load() {
    if (this.data) return;
    try { this.data = await localizeStory(await (await fetch('data/story.json', { cache: 'no-store' })).json()); }
    catch (err) { console.error('스토리 데이터 로드 실패:', err); }
  }

  // ---------------------------------------------------------------- progress helpers
  hasSong(ep) { return !!ep.song && this.api.getCatalog().some(c => c.file === ep.song); }
  clearedAt(ep, level = this.st.difficulty) { return this.st.cleared[ep.id]?.[level] || null; }
  clearedAny(ep) { const c = this.st.cleared[ep.id]; return !!c && Object.keys(c).length > 0; }
  bestGrade(ep) {
    const cur = this.clearedAt(ep);
    if (cur) return cur.grade;
    const c = this.st.cleared[ep.id]; if (!c) return null;
    return Object.values(c).sort((a, b) => b.score - a.score)[0]?.grade || null;
  }
  minis(ch) { return ch.episodes.filter(e => !e.isBoss && this.hasSong(e)); }
  boss(ch) { return ch.episodes.find(e => e.isBoss); }
  actUnlocked(i) { if (i === 0 || this.dev) return true; const prev = this.data.chapters[i - 1]; const b = this.boss(prev); return !b || !this.hasSong(b) ? this.minis(prev).every(e => this.clearedAny(e)) : this.clearedAny(b); }
  actDone(ch) { const b = this.boss(ch); return b && this.hasSong(b) ? this.clearedAny(b) : this.minis(ch).every(e => this.clearedAny(e)); }
  // minis unlock in order (skipping episodes whose song is not shipped yet); the boss needs every mini
  epUnlocked(ch, ep) {
    if (this.dev) return true;
    const ms = this.minis(ch);
    if (ep.isBoss) return ms.every(e => this.clearedAny(e));
    const k = ms.indexOf(ep);
    return k === 0 || (k > 0 && this.clearedAny(ms[k - 1]));
  }
  totals() {
    let done = 0, all = 0;
    for (const ch of this.data.chapters) for (const e of ch.episodes) if (this.hasSong(e)) { all++; if (this.clearedAny(e)) done++; }
    return { done, all };
  }
  currentAct() { const i = this.data.chapters.findIndex(ch => !this.actDone(ch)); return i < 0 ? this.data.chapters.length - 1 : i; }

  // ---------------------------------------------------------------- title
  setDifficulty(l) {
    this.st.difficulty = l; this.save();
    $$('#diffCards .lv').forEach(c => c.classList.toggle('on', Number(c.dataset.level) === l));
    $$('#mapDiff button').forEach(b => b.classList.toggle('on', Number(b.dataset.v) === l));
    this.renderTitleProgress();
  }
  renderTitle() {
    if (!this.data) return;
    $('#titleSynopsis').textContent = this.data.synopsis;
    const d = this.st.difficulty;
    $('#diffCards').innerHTML = LEVEL_ORDER.map(l => {
      const def = this.data.difficulties[l];
      const done = this.data.chapters.flatMap(ch => ch.episodes).filter(e => this.st.cleared[e.id]?.[l]).length;
      return `<button class="lv ${d === l ? 'on' : ''}" data-level="${l}">
        <div class="lv-top"><span class="lv-name">${def.name}</span><span class="lv-keys">${LEVELS[l].lanes}K</span></div>
        <div class="lv-num">Lv.${levelNo(l)}</div>
        <div class="lv-desc">${esc(def.desc)}</div>
        ${done ? `<div class="lv-done">${t('클리어 {n}', { n: done })}</div>` : ''}
      </button>`;
    }).join('');
    $$('#mapDiff button').forEach(b => b.classList.toggle('on', Number(b.dataset.v) === d));
    this.renderTitleProgress();
  }
  renderTitleProgress() {
    const d = this.st.difficulty;
    const { done, all } = this.totals();
    const btn = $('#btnStory span');
    if (!d) { $('#titleProgress').textContent = t('난이도를 고르면 시작할 수 있어요.'); btn.textContent = t('스토리 시작'); return; }
    const act = this.data.chapters[this.currentAct()];
    btn.textContent = done ? t('이어서 하기 · {act}', { act: act.title.split(':')[0] }) : t('스토리 시작');
    $('#titleProgress').textContent = t('{diff} · 에피소드 {done} / {all} 클리어', { diff: this.data.difficulties[d].name, done, all });
  }
  async startStory() {
    if (!this.data) await this.load();
    if (!this.st.difficulty) { this.api.toast(t('먼저 난이도를 골라 주세요.')); return; }
    // first time through: Clara's tuning lesson (players who already cleared something are past it)
    const lesson = !this.st.seenTutorial && !this.totals().done;
    if (!this.st.seenPrologue) {
      // the prologue's last line (the warning about who silenced the library) closes the scene, so
      // with the lesson it comes after it: bright practice first, then the turn into Act 1
      const P = this.data.prologue, cut = lesson && P.dialogues.length > 1 ? P.dialogues.length - 1 : P.dialogues.length;
      await this.dialogue(P.dialogues.slice(0, cut), P.bg, { bgm: 'title' });
      if (lesson) await this.tutorial();
      if (cut < P.dialogues.length) await this.dialogue(P.dialogues.slice(cut), P.bg, { bgm: 'title' });
      this.st.seenPrologue = true; this.save();
    } else if (lesson) await this.tutorial();
    this.actIndex = this.currentAct();
    this.openMap();
  }

  // The tutorial: story.json `tutorial` holds the scene (intro, one entry per step with the lines
  // before it, the on-screen hint, the retry and success lines, and the outro). Each step is a few
  // bars on the practice track; under 60 % hit, Clara asks for one more go (twice at most).
  async tutorial() {
    const T = this.data.tutorial;
    if (!T || this.busy) return;
    this.busy = true;
    try {
      const level = this.st.difficulty || 1, scene = { bgm: 'title' };
      await this.dialogue(T.intro, T.bg, scene);
      for (const step of T.steps) {
        if (step.minKeys && LEVELS[level].lanes < step.minKeys) continue;
        await this.dialogue(step.before, T.bg, scene);
        for (let tries = 0; ; tries++) {
          const res = await this.api.playTutorialStep({ step: step.id, level, hint: step.hint, title: T.title });
          if (!res) return; // quit from the pause menu: counts as seen, it can be replayed from the title
          const c = res.counts, total = c.perfect + c.great + c.good + c.miss;
          const ok = total > 0 && (total - c.miss) / total >= 0.6;
          if (ok || tries >= 2) { await this.dialogue(ok ? step.after : T.moveOn, T.bg, scene); break; }
          await this.dialogue(step.retry, T.bg, scene);
        }
      }
      await this.dialogue(T.outro, T.bg, scene);
    } finally {
      this.busy = false;
      this.st.seenTutorial = true; this.save();
    }
  }

  // ---------------------------------------------------------------- map
  openMap() { this.api.show('storyMap'); this.renderMap(); }
  renderMap() {
    const chs = this.data.chapters;
    if (!this.actUnlocked(this.actIndex)) this.actIndex = this.currentAct();
    $('#actList').innerHTML = chs.map((ch, i) => {
      const ms = this.minis(ch), b = this.boss(ch);
      const all = ms.length + (b && this.hasSong(b) ? 1 : 0);
      const done = ms.filter(e => this.clearedAny(e)).length + (b && this.hasSong(b) && this.clearedAny(b) ? 1 : 0);
      const unlocked = this.actUnlocked(i);
      const [no, name] = ch.title.split(':').map(s => s.trim());
      return `<button class="act-card ${i === this.actIndex ? 'on' : ''} ${this.actDone(ch) ? 'done' : ''}" data-i="${i}" ${unlocked ? '' : 'disabled'}>
        <div class="act-no"><span>${esc(no)}</span><span>${unlocked ? `${done}/${all}` : '🔒'}</span></div>
        <h3>${esc(name)}</h3>
        <div class="act-sub">${esc(ch.subtitle)}</div>
        <div class="act-prog"><i style="width:${all ? (done / all) * 100 : 0}%"></i></div>
      </button>`;
    }).join('');
    const ch = chs[this.actIndex];
    $('#mapBg').style.backgroundImage = `url('${ch.bg}')`;
    $('#mapFx').dataset.fx = ch.fx || '';
    bgm.play(ch.bgm);
    $('#actHead').innerHTML = `<h2>${esc(ch.title)}</h2><p>${esc(ch.subtitle)} · ${esc(ch.concept)}</p>`;
    let no = 0;
    $('#epList').innerHTML = ch.episodes.map(ep => {
      const has = this.hasSong(ep);
      const unlocked = has && this.epUnlocked(ch, ep);
      const grade = this.bestGrade(ep);
      const cur = this.clearedAt(ep);
      const cls = ep.isBoss ? 'boss' : '';
      let state, label;
      if (!has) { state = 'soon'; label = t('곡 준비 중'); }
      else if (grade) { state = 'cleared'; label = cur ? `${cur.grade} · ${cur.acc.toFixed(1)}%` : t('{grade} (다른 난이도)', { grade }); }
      else if (unlocked) { state = 'ready'; label = ep.isBoss ? 'BOSS ▶' : t('플레이 ▶'); }
      else { state = 'locked'; label = ep.isBoss ? t('미니 스토리를 모두 클리어') : '🔒'; }
      const num = ep.isBoss ? 'BOSS' : String(++no).padStart(2, '0');
      return `<li><button class="ep ${cls} ${state}" data-id="${ep.id}" ${state === 'ready' || state === 'cleared' ? '' : 'disabled'}>
        <span class="ep-no">${num}</span>
        <span><div class="ep-title">${esc(ep.title)}</div><div class="ep-song">${esc(ep.composer)} · ${esc(ep.songTitle)}</div></span>
        <span class="ep-status">${esc(label)}</span>
      </button></li>`;
    }).join('');
  }

  // ---------------------------------------------------------------- play loop
  async playEpisode(id) {
    if (this.busy) return;
    const ch = this.data.chapters[this.actIndex];
    const ep = ch.episodes.find(e => e.id === id);
    if (!ep || !this.hasSong(ep)) return;
    this.busy = true;
    try {
    const level = this.st.difficulty || 1;
    const scene = { fx: ch.fx, bgm: ch.bgm };
    // the act's opening scene plays once, before its first episode
    const opening = !(this.st.seenActs || []).includes(ch.id) && ch.open?.length;
    await this.dialogue(opening ? [...ch.open, ...ep.intro] : ep.intro, ch.bg, scene);
    if (opening) { this.st.seenActs = [...(this.st.seenActs || []), ch.id]; this.save(); }
    // every successful run is recorded as soon as its result shows (keeps the best of retries)
    const record = (r) => {
      const prev = this.st.cleared[ep.id]?.[level];
      if (prev && prev.score >= r.score) return;
      this.st.cleared[ep.id] = { ...(this.st.cleared[ep.id] || {}), [level]: { grade: r.grade, acc: r.acc, score: r.score } };
      this.save();
    };
    // ep.density (percent) scales the chart so the story gets harder episode by episode (docs/EPISODES.md)
    const res = await this.api.playStoryEpisode({ file: ep.song, title: `${ep.title} — ${ep.songTitle}`, level, onClear: record, density: ep.density });
    if (!res) { this.openMap(); return; }
    if (res.failed) {
      const fails = ch.fail?.length ? ch.fail : [{ speaker: 'clara', text: t('괜찮아요. 한 번 멈췄다고 곡이 사라지진 않아요. 숨 고르고 다시 가요.') }];
      await this.dialogue([fails[Math.floor(Math.random() * fails.length)]], ch.bg, scene);
      this.openMap(); return;
    }
    await this.dialogue(ep.clear, ch.bg, scene);
    const last = this.actIndex === this.data.chapters.length - 1;
    if (ep.isBoss && last && !this.st.seenEpilogue) {
      await this.dialogue(this.data.epilogue.dialogues, this.data.epilogue.bg, { bgm: 'title' });
      this.st.seenEpilogue = true; this.save();
      this.api.show('title'); this.renderTitle(); return;
    }
    if (ep.isBoss && !last && this.actUnlocked(this.actIndex + 1)) this.actIndex++;
    this.openMap();
    } finally {
      this.busy = false;
    }
  }

  // ---------------------------------------------------------------- dialogue engine
  // scene: { fx, bgm } — ambient weather layer and music track for this conversation
  dialogue(lines, bg, scene = {}) {
    if (!lines || !lines.length) return Promise.resolve();
    return new Promise((resolve) => {
      this.dlg = { lines, i: 0, typing: false, timer: 0, resolve, right: null };
      $$('.screen').forEach(el => el.classList.remove('active'));
      const scr = $('#storyScreen');
      scr.hidden = false; scr.classList.add('active');
      if (bg) $('#storyBg').style.backgroundImage = `url('${bg}')`;
      $('#storyFx').dataset.fx = scene.fx || '';
      if (scene.bgm) bgm.play(scene.bgm);
      bgm.setDuck(true);
      this.setSide('left', 'leo');
      const firstRight = lines.find(l => l.speaker !== 'leo' && l.speaker !== 'narrator')?.speaker || 'clara';
      this.setSide('right', firstRight);
      this.showLine();
    });
  }
  setSide(side, id) {
    const ch = this.data.characters[id];
    const img = $(side === 'left' ? '#storySpriteLeft' : '#storySpriteRight');
    const sil = $(side === 'left' ? '#storySilLeft' : '#storySilRight');
    if (side === 'right') this.dlg.right = id;
    // characters without art yet (Aria, Silentio) leave their side empty; the coloured nameplate names them
    sil.hidden = true; sil.textContent = '';
    if (ch?.avatar) { img.src = ch.avatar; img.alt = ch.name; img.style.opacity = 1; }
    else { img.alt = ''; img.style.opacity = 0; }
  }
  dim(side, on) { $(side === 'left' ? '#storySpriteLeft' : '#storySpriteRight').classList.toggle('dim', on); $(side === 'left' ? '#storySilLeft' : '#storySilRight').classList.toggle('dim', on); }
  showLine() {
    const d = this.dlg;
    if (d.i >= d.lines.length) { this.endDialogue(); return; }
    const line = d.lines[d.i];
    const ch = this.data.characters[line.speaker] || { name: line.speaker };
    const narr = line.speaker === 'narrator';
    if (!narr && line.speaker !== 'leo' && line.speaker !== d.right) this.setSide('right', line.speaker);
    $('#storySpeaker').textContent = ch.name || '';
    $('#storySpeaker').classList.toggle('hide', narr);
    $('#storySpeaker').style.color = narr ? '' : (ch.color || '');
    $('#storySpeaker').style.borderColor = narr ? '' : (ch.color || '');
    this.dim('left', narr || line.speaker !== 'leo');
    this.dim('right', narr || line.speaker === 'leo');
    $('#storyText').classList.toggle('narr', narr);
    this.type(line.text);
  }
  type(text) {
    const d = this.dlg, el = $('#storyText');
    clearInterval(d.timer);
    el.textContent = ''; d.typing = true;
    let i = 0;
    d.timer = setInterval(() => {
      el.textContent += text.charAt(i++);
      if (i >= text.length) { clearInterval(d.timer); d.typing = false; }
    }, 28);
  }
  next() {
    const d = this.dlg; if (!d) return;
    if (d.typing) { clearInterval(d.timer); d.typing = false; $('#storyText').textContent = d.lines[d.i].text; return; }
    d.i++; this.showLine();
  }
  finishDialogue() { if (this.dlg) { clearInterval(this.dlg.timer); this.dlg.i = this.dlg.lines.length; this.endDialogue(); } }
  endDialogue() {
    const d = this.dlg; if (!d) return;
    this.dlg = null;
    const scr = $('#storyScreen');
    scr.classList.remove('active'); scr.hidden = true;
    bgm.setDuck(false);
    d.resolve();
  }
}

// module scripts run after parsing, and this one also waits for app.js (save loading), so
// DOMContentLoaded may already have fired by now
const startStory = () => { window.storyManager = new StoryManager(); };
if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', startStory); else startStory();
