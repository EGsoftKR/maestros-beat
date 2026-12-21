// Maestro's Beats game engine: WebGL mobile-first renderer (+ lightweight 2D fallback), input judgement, scoring.
import { getCtx, unlockAudio, musicOut, AudioClock, playHit, scheduleHit, haptic } from './audio.js';
import { t } from './i18n.js';
import { GLRenderer, parseHex } from './renderer-gl.js';

export const JUDGE = {
  strict: { perfect: 0.045, great: 0.085, good: 0.125 },
  normal: { perfect: 0.062, great: 0.115, good: 0.165 },
  lenient: { perfect: 0.08, great: 0.145, good: 0.205 },
};
const WEIGHT = { perfect: 1, great: 0.7, good: 0.35, miss: 0 };
const JUDGE_COLOR = { perfect: '#7df9ff', great: '#8dff9a', good: '#ffd166', miss: '#ff5c7a' };
const LOST_RGB = [0.62, 0.34, 0.40]; // missed / dropped hold notes: washed-out red
const LOST_HEX = '#9e5766';
const FAST_RGB = [0.43, 0.80, 1.0], SLOW_RGB = [1.0, 0.62, 0.43];
const JUDGE_TEXT = { perfect: 'PERFECT', great: 'GREAT', good: 'GOOD', miss: 'MISS' };

export function gradeOf(acc, counts) {
  if (counts && counts.great + counts.good + counts.miss === 0 && counts.perfect > 0) return 'SSS';
  if (acc >= 99) return 'SS';
  if (acc >= 95) return 'S';
  if (acc >= 90) return 'A';
  if (acc >= 80) return 'B';
  if (acc >= 70) return 'C';
  return 'D';
}

const RESUME_MS = 1500; // 3-2-1 before a paused song continues
export const BASE_BPM = 110;
export const LEVEL_SPEED = { 1: 1.0, 4: 1.09, 2: 1.18, 3: 1.36 };

// Songs slower than the original first song (Bach Prelude, ~110 BPM) receive a gentle playback
// tempo boost (up to +18%) so the music itself feels livelier without noticeable pitch distortion.
export function baseTempoRate(bpm) {
  const b = Math.max(40, Number.isFinite(bpm) && bpm > 0 ? bpm : BASE_BPM);
  if (b >= BASE_BPM) return 1;
  return Math.round(Math.min(1.18, 1 + (BASE_BPM - b) / 280) * 100) / 100;
}

// Effective scroll BPM: never slower than the original first song (110 BPM).
// Songs < 110 BPM map monotonically into (110.2..115.0) so every song is >= baseline while staying ordered.
export function scrollSpeedBpm(bpm) {
  const b = Math.max(40, Number.isFinite(bpm) && bpm > 0 ? bpm : BASE_BPM);
  if (b >= BASE_BPM) return b;
  const frac = Math.max(0, Math.min(1, (b - 55) / (BASE_BPM - 55)));
  return Math.round((110.2 + frac * 4.8) * 100) / 100;
}

export function effectiveScrollBpm(bpm) {
  const sb = scrollSpeedBpm(bpm);
  // 110 BPM baseline -> 141 effBpm (~0.77s fall time at 1.0x), 208 BPM -> 205 effBpm (~0.53s)
  return 141 + Math.max(0, sb - BASE_BPM) * 0.65;
}

export function laneColors(K) {
  const cyan = '#8fd4ff', pink = '#ff7fa3', gold = '#ffcf6b'; // moonlight, rose, antique gold
  const c = (K - 1) / 2;
  return Array.from({ length: K }, (_, i) => {
    const d = Math.abs(i - c);
    if (d === 0) return gold;
    return Math.round(d) % 2 === 1 ? pink : cyan;
  });
}

export function keyLabel(code) {
  if (!code) return '?';
  if (code === 'Space') return 'SPACE';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'N' + code.slice(6);
  const map = { Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Minus: '-', Equal: '=', Backquote: '`', ShiftLeft: 'LSHIFT', ShiftRight: 'RSHIFT', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', ControlLeft: 'LCTRL', ControlRight: 'RCTRL', AltLeft: 'LALT', AltRight: 'RALT', Enter: 'ENTER', Tab: 'TAB', CapsLock: 'CAPS' };
  return map[code] || code;
}

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

export class Game {
  constructor(canvas, o) {
    this.canvas = canvas;
    this.gl = null;
    this.g = null;
    this.hudCanvas = null;
    this.hud = null;
    this.lastHudSig = '';
    this.glText = false;
    this.hsPending = []; this.hsIdx = 0; this.hsLastT = -9;
    if (canvas._glRenderer) {
      this.gl = canvas._glRenderer;
    } else if (!canvas._use2d) {
      try {
        this.gl = new GLRenderer(canvas);
        canvas._glRenderer = this.gl;
      } catch {
        canvas._use2d = true;
      }
    }
    if (this.gl) {
      let hc = canvas.parentElement?.querySelector('.game-hud-canvas');
      if (!hc && canvas.parentElement) {
        hc = document.createElement('canvas');
        hc.className = 'game-hud-canvas';
        hc.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:2;';
        canvas.parentElement.appendChild(hc);
      }
      this.hudCanvas = hc;
      this.hud = hc ? hc.getContext('2d') : null;
      // "LIFE" caption as a DOM label: it never changes, so it must not force the text canvas to cover the gauge
      let ll = canvas.parentElement?.querySelector('.game-life-label');
      if (!ll && canvas.parentElement) {
        ll = document.createElement('div');
        ll.className = 'game-life-label';
        ll.textContent = 'LIFE';
        ll.style.cssText = 'position:absolute;pointer-events:none;z-index:2;transform:translate(-50%,-100%);font:600 10px "Chakra Petch",system-ui,sans-serif;color:rgba(255,255,255,.5);';
        canvas.parentElement.appendChild(ll);
      }
      this.lifeLabel = ll || null;
    } else {
      this.g = canvas.getContext('2d');
    }
    this.o = o;
    this.buffer = o.buffer;
    this.level = o.level || o.chart.level || 1;
    this.K = o.chart.lanes;
    this.cfg = o.levelCfg;
    this.global = o.global;
    this.mode = o.mode || 'practice';
    this.rate = o.rate || 1;
    // judgement windows are defined in real time; song time runs `rate` times as fast
    const w = JUDGE[o.judge] || JUDGE.normal;
    this.win = { perfect: w.perfect * this.rate, great: w.great * this.rate, good: w.good * this.rate };
    this.judgeName = o.judge;
    this.offset = (o.global.offset || 0) / 1000 * this.rate;
    this.bpm = Math.max(40, Number.isFinite(o.analysis.bpm) && o.analysis.bpm > 0 ? o.analysis.bpm : 120);
    this.beats = o.analysis.beats || [];
    this.downbeat = o.analysis.downbeat || 0;
    this.energy = o.analysis.energy || [0.5];
    this.energyRate = o.analysis.energyRate || 20;
    this.colors = laneColors(this.K);
    this.colorsRGB = this.colors.map(parseHex);
    this.keys = this.cfg.keys;
    this.clock = new AudioClock();
    this.autoplay = !!o.autoplay;

    // notes: per-lane queues, each note carries its judgement state
    const from = o.startAt || 0;
    this.startAt = from;
    this.notes = o.chart.notes.filter(n => n.t >= from + (from > 0 ? 0.4 : 0))
      .map((n, i) => ({ ...n, id: i, head: null, tail: null, holding: false, done: false, seed: Math.sin(i * 12.9898) * 43758.5453 % 1 }));
    this.lanes = Array.from({ length: this.K }, () => []);
    for (const n of this.notes) this.lanes[n.lane].push(n);
    this.ptr = new Array(this.K).fill(0);
    this.units = this.notes.reduce((s, n) => s + (n.d > 0 ? 2 : 1), 0);
    this.lastT = this.notes.reduce((m, n) => Math.max(m, n.t + n.d), 0);

    // Rank mode life: the gauge holds 35 % of the chart's judgements worth of misses. On 3 and 4 keys only
    // misses cost life; from 5 keys GREAT / GOOD cost a little too, but they can never empty the gauge:
    // the game is only ever over on a miss.
    this.failLimit = Math.max(1, 0.35 * this.units);
    this.dmg = 0;
    this.softDmg = this.K >= 5;
    this.failT0 = 0;
    this.counts = { perfect: 0, great: 0, good: 0, miss: 0 };
    this.fast = 0; this.slow = 0;
    this.combo = 0; this.maxCombo = 0; this.weightSum = 0; this.judged = 0;
    this.errors = [];
    this.pressed = new Array(this.K).fill(false);
    this.pressFx = new Array(this.K).fill(-9);
    this.breakFx = new Array(this.K).fill(-9999); // when a hold in this lane was last dropped
    this.holdLane = new Array(this.K).fill(null);
    this.fx = []; this.particles = [];
    this.judgeFx = null; this.comboFx = -9;
    this.state = 'idle';
    this.source = null;
    this.audioStart = 0;
    this.pausedAt = 0;
    this.drawFrom = 0;

    this.onKeyDown = this.onKeyDown.bind(this);
    this.onKeyUp = this.onKeyUp.bind(this);
    this.onPointerDown = this.onPointerDown.bind(this);
    this.onPointerUp = this.onPointerUp.bind(this);
    this.onPointerMove = this.onPointerMove.bind(this);
    this.onResize = this.onResize.bind(this);
    this.frame = this.frame.bind(this);
    this.pointerLane = new Map();
  }

  // ------------------------------------------------------------ lifecycle

  start() {
    window.addEventListener('keydown', this.onKeyDown, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    // a long touch would otherwise start the browser's long-press gesture (context menu + its own haptic buzz)
    this.noLongPress = (e) => e.preventDefault();
    this.canvas.addEventListener('touchstart', this.noLongPress, { passive: false });
    this.canvas.addEventListener('contextmenu', this.noLongPress);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    window.addEventListener('resize', this.onResize);
    this.onResize();
    if (this.gl) this.gl.warmup();
    const first = this.notes.length ? this.notes[0].t : this.startAt;
    const rawLead = this.visibleTime() + 0.6 * this.rate - (first - this.startAt);
    const lead = Math.max(1.8 * this.rate, Math.min(5.5 * this.rate, Number.isFinite(rawLead) ? rawLead : 2.0 * this.rate));
    this.draw(this.startAt - lead, performance.now());
    this.playFrom(this.startAt - lead);
    this.state = 'playing';
    this.raf = requestAnimationFrame(this.frame);
  }

  playFrom(pos) {
    const c = getCtx();
    if (this.source) { try { this.source.onended = null; this.source.stop(); } catch { /* already stopped */ } }
    if (!this.gain) { this.gain = c.createGain(); this.gain.connect(musicOut()); }
    this.gain.gain.cancelScheduledValues(0);
    this.gain.gain.value = 1;
    const src = c.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = this.rate;
    src.connect(this.gain);
    const when = c.currentTime + 0.08;
    // song position = anchorPos + (ctxTime - anchorCtx) * rate
    this.anchorCtx = when;
    this.anchorPos = pos;
    this.cancelHits();
    this.hsIdx = 0; this.hsLastT = -9; // scheduleHits skips what was already judged or sounded
    if (pos < this.buffer.duration) src.start(when + Math.max(0, -pos) / this.rate, Math.max(0, pos));
    this.source = src;
    this.clock.reset();
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    window.removeEventListener('keydown', this.onKeyDown, true);
    window.removeEventListener('keyup', this.onKeyUp, true);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('touchstart', this.noLongPress);
    this.canvas.removeEventListener('contextmenu', this.noLongPress);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    window.removeEventListener('resize', this.onResize);
    this.cancelHits();
    if (this.source) { try { this.source.stop(); } catch { /* noop */ } this.source = null; }
    if (this.gain) { try { this.gain.disconnect(); } catch { /* noop */ } }
    if (this.hud && this.hudCanvas) { this.hud.setTransform(1, 0, 0, 1, 0, 0); this.hud.clearRect(0, 0, this.hudCanvas.width, this.hudCanvas.height); }
    if (this.lifeLabel) this.lifeLabel.hidden = true;
    if (this.gl) this.gl.begin();
    this.state = 'dead';
  }

  // settings changed from the pause menu: the sync offset is the one value copied at start
  // (speed, dim, lane cover, effects and feedback toggles are read from the live objects every frame)
  applySettings() {
    this.offset = (this.global.offset || 0) / 1000 * this.rate;
  }

  pause() {
    if (this.state === 'resuming') { // paused again during the countdown: nothing has moved yet
      if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
      this.cancelHits();
      if (this.source) { try { this.source.stop(); } catch { /* noop */ } this.source = null; }
      this.state = 'paused';
      this.o.onPause && this.o.onPause();
      return;
    }
    if (this.state !== 'playing') return;
    if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
    this.pausedAt = this.songTime();
    this.cancelHits();
    if (this.source) { try { this.source.stop(); } catch { /* noop */ } this.source = null; }
    this.state = 'paused';
    this.pressed.fill(false);
    this.o.onPause && this.o.onPause();
  }

  async resume() {
    if (this.state !== 'paused') return;
    await unlockAudio();
    if (this.state !== 'paused') return; // destroyed or changed while unlocking audio
    this.onResize();
    this.pointerLane.clear();
    this.pressed.fill(false);
    // The picture stays exactly where it was paused while 3-2-1 counts down, then the song and the
    // notes carry on from that very position (frame() makes the hand-over). A long note that was
    // being held when the game was paused is not broken: it completes on its own.
    this.lastFrameNow = undefined;
    this.lastDrawT = undefined;
    this.resumeT0 = performance.now();
    this.resumeStarted = false;
    this.state = 'resuming';
    if (!this.raf) this.raf = requestAnimationFrame(this.frame);
  }

  // ------------------------------------------------------------ time

  songTime(perfMs) {
    if (this.state === 'paused' || this.state === 'resuming') return this.pausedAt;
    if (this.state === 'failed') return this.failAt;
    const ctxT = perfMs === undefined ? this.clock.now() : this.clock.at(perfMs);
    return this.anchorPos + (ctxT - this.anchorCtx) * this.rate;
  }
  gameTime(perfMs) { return this.songTime(perfMs) - this.offset; }
  frameTime(now) {
    if (this.state === 'paused' || this.state === 'resuming') return this.pausedAt - this.offset;
    if (this.state === 'failed') return this.failAt - this.offset;
    const ctxT = this.clock.now(now);
    return this.anchorPos + (ctxT - this.anchorCtx) * this.rate - this.offset;
  }

  pxPerSec() {
    // scroll speed scales with effective BPM and increases strictly with difficulty level (Lv.1 < Lv.2 < Lv.3)
    const hitY = this.hitY > 0 ? this.hitY : Math.max(360, (window.innerHeight || 700) * 0.76);
    const lvMul = LEVEL_SPEED[this.level] || 1;
    return (effectiveScrollBpm(this.bpm) / 60) * hitY * 0.55 * lvMul * (this.cfg.speed || 1);
  }
  visibleTime() {
    const hitY = this.hitY > 0 ? this.hitY : Math.max(360, (window.innerHeight || 700) * 0.76);
    return hitY / Math.max(60, this.pxPerSec());
  }

  // ------------------------------------------------------------ input

  laneOfKey(code) { return this.keys.indexOf(code); }

  onKeyDown(e) {
    if (e.code === 'Escape') {
      e.preventDefault();
      if (this.state === 'failed' || this.state === 'finished') return;
      if (this.state === 'playing') this.pause();
      else if (this.state === 'paused') this.o.onEscapeWhilePaused ? this.o.onEscapeWhilePaused() : this.resume();
      return;
    }
    const lane = this.laneOfKey(e.code);
    if (lane < 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat || this.state !== 'playing' || this.autoplay) return;
    this.press(lane, e.timeStamp);
  }

  onKeyUp(e) {
    const lane = this.laneOfKey(e.code);
    if (lane < 0) return;
    e.preventDefault();
    if (this.state !== 'playing' || this.autoplay) return;
    this.release(lane, e.timeStamp);
  }

  onPointerDown(e) {
    if (this.state !== 'playing' || this.autoplay) return;
    const x = e.clientX - this.rectLeft;
    const lane = Math.floor((x - this.hwX) / this.laneW);
    if (lane < 0 || lane >= this.K) return;
    e.preventDefault();
    this.pointerLane.set(e.pointerId, lane);
    this.press(lane, e.timeStamp);
  }

  // Sliding a finger into another lane releases the old lane and presses the new one, so slide holds
  // can be followed without lifting. A margin past the lane border avoids flapping on a jittery finger.
  onPointerMove(e) {
    const cur = this.pointerLane.get(e.pointerId);
    if (cur === undefined || this.state !== 'playing' || this.autoplay) return;
    const pos = (e.clientX - this.rectLeft - this.hwX) / this.laneW; // in lanes
    const lane = Math.floor(pos);
    if (lane === cur || lane < 0 || lane >= this.K) return;
    const border = lane > cur ? cur + 1 : cur;
    if (Math.abs(pos - border) < 0.18) return;
    this.pointerLane.set(e.pointerId, lane);
    let shared = false;
    for (const [id, l] of this.pointerLane) if (id !== e.pointerId && l === cur) shared = true;
    if (!shared) this.release(cur, e.timeStamp);
    this.press(lane, e.timeStamp, true);
  }

  onPointerUp(e) {
    const lane = this.pointerLane.get(e.pointerId);
    if (lane === undefined) return;
    this.pointerLane.delete(e.pointerId);
    if (this.state === 'playing') this.release(lane, e.timeStamp);
  }

  // `n`: the note this press hit, if any. In note-timed mode that note's sound is already on its way
  // (scheduleHits), so the tap itself stays silent; taps that hit nothing always sound right away.
  feedback(n) {
    if (this.global.hitSound && !(n && n.hs && this.global.hitTiming === 'note')) playHit();
    if (n) n.hs = true;
    if (this.global.haptics) haptic(this.global.hapticStrength || 2);
  }

  // Note-timed hit sounds. A sound started at the moment of a tap leaves the speaker one output
  // latency later (tens of milliseconds on phones, more over Bluetooth), i.e. audibly behind the note
  // of the music it was played to. Here each note's sound is instead queued on the audio clock for
  // the exact position of that note in the song, a little ahead of time, so music and hit sound are
  // mixed sample-accurately whatever the device's latency is.
  scheduleHits() {
    if (this.global.hitTiming !== 'note' || !this.global.hitSound) return;
    const c = getCtx(), cur = c.currentTime, notes = this.notes;
    const look = 0.12 + (c.baseLatency || 0); // currentTime advances a whole device buffer at a time
    while (this.hsIdx < notes.length) {
      const n = notes[this.hsIdx];
      const when = this.anchorCtx + (n.t - this.anchorPos) / this.rate;
      if (when - cur > look) break;
      this.hsIdx++;
      if (n.hs || n.head || when < cur - 0.03) continue; // already sounded, already judged, or too late to matter
      n.hs = true;
      if (Math.abs(n.t - this.hsLastT) < 0.004) continue; // chord: one sound
      this.hsLastT = n.t;
      const s = scheduleHit(Math.max(when, cur));
      if (s) { this.hsPending.push(s); s.onended = () => { const i = this.hsPending.indexOf(s); if (i >= 0) this.hsPending.splice(i, 1); }; }
    }
  }
  cancelHits() {
    for (const s of this.hsPending) { try { s.onended = null; s.stop(); } catch { /* noop */ } }
    this.hsPending.length = 0;
  }

  press(lane, stamp, sliding = false) {
    this.pressed[lane] = true;
    this.pressFx[lane] = performance.now();
    const t = this.gameTime(stamp);
    const q = this.lanes[lane];
    let i = this.ptr[lane];
    while (i < q.length && q[i].head) i++;
    const n = q[i];
    const d = n ? t - n.t : 9;
    const hit = Math.abs(d) <= this.win.good; // outside: too early (ignored, no penalty) or already a miss
    if (!sliding || hit) this.feedback(hit ? n : null);
    if (!hit) return;
    const ad = Math.abs(d);
    const j = ad <= this.win.perfect ? 'perfect' : ad <= this.win.great ? 'great' : 'good';
    this.judgeHead(n, j, d);
    if (n.d > 0) { n.holding = true; this.holdLane[lane] = n; }
  }

  release(lane, stamp) {
    this.pressed[lane] = false;
    const n = this.holdLane[lane];
    if (!n) return;
    this.holdLane[lane] = null;
    n.holding = false;
    const t = this.gameTime(stamp);
    const end = n.t + n.d;
    this.judgeTail(n, end - t <= this.win.good * 1.4 ? 'perfect' : 'miss');
  }

  // ------------------------------------------------------------ judgement

  judgeHead(n, j, d) {
    n.head = j;
    if (n.d === 0) n.done = true;
    this.applyJudge(j, n.lane);
    if (j !== 'miss') {
      this.errors.push(d * 1000 / this.rate); // real-time milliseconds
      if (j !== 'perfect') { if (d < 0) this.fast++; else this.slow++; }
      this.judgeFx = { j, t0: performance.now(), fs: j === 'perfect' ? '' : d < 0 ? 'FAST' : 'SLOW' };
      this.burst(n.lane, j);
    } else {
      this.judgeFx = { j, t0: performance.now(), fs: '' };
    }
  }

  judgeTail(n, j) {
    if (n.tail) return;
    n.tail = j;
    n.done = true;
    this.applyJudge(j, n.lane);
    if (j === 'miss') {
      // let go (or paused) in the middle of a hold whose head was hit: say so, flash the lane, and keep
      // the unplayed rest of the note on screen, greyed out, so the player sees what was lost
      const dropped = !!n.head && n.head !== 'miss';
      if (dropped) {
        n.brokeAt = this.gameTime();
        this.breakFx[n.lane] = performance.now();
        this.fx.push({ x: this.hwX + (n.lane + 0.5) * this.laneW, y: this.hitY, t0: performance.now(), col: JUDGE_COLOR.miss, rgb: parseHex(JUDGE_COLOR.miss), soft: false });
      }
      this.judgeFx = { j, t0: performance.now(), fs: '', label: dropped ? 'BREAK' : '' };
    } else this.burst(n.lane, 'perfect', true);
  }

  applyJudge(j, lane) {
    this.counts[j]++;
    this.judged++;
    this.weightSum += WEIGHT[j];
    if (j === 'miss') this.combo = 0;
    else { this.combo++; this.comboFx = performance.now(); if (this.combo > this.maxCombo) this.maxCombo = this.combo; }
    void lane;
    if (j === 'miss') {
      this.dmg += 1;
      if (this.mode === 'rank' && this.dmg >= this.failLimit && this.state === 'playing') this.fail();
    } else if (this.softDmg && j !== 'perfect') {
      this.dmg = Math.max(this.dmg, Math.min(this.dmg + (1 - WEIGHT[j]), this.failLimit - 1)); // always leaves room for one miss
    }
  }

  get lost() { return this.judged - this.weightSum; }
  get life() { return Math.max(0, 1 - this.dmg / this.failLimit); }

  fail() {
    this.failAt = this.songTime();
    this.state = 'failed';
    this.failT0 = performance.now();
    this.pressed.fill(false);
    this.onResize(); // the game-over screen needs the whole text canvas
    const c = getCtx();
    // tape-stop: pitch and volume slide down together
    if (this.source) {
      const now = c.currentTime;
      this.source.playbackRate.cancelScheduledValues(now);
      this.source.playbackRate.setValueAtTime(this.rate, now);
      this.source.playbackRate.exponentialRampToValueAtTime(0.06, now + 1.6);
      this.gain.gain.setValueAtTime(1, now);
      this.gain.gain.linearRampToValueAtTime(0, now + 1.7);
      const src = this.source;
      setTimeout(() => { try { src.stop(); } catch { /* noop */ } }, 1800);
    }
    this.o.onFail && this.o.onFail();
    const res = { ...this.results(), failed: true };
    setTimeout(() => { if (this.state === 'failed') { this.destroy(); this.o.onFinish(res); } }, 3600);
  }

  get score() {
    if (!this.units) return 0;
    return Math.round(900000 * this.weightSum / this.units + 100000 * this.maxCombo / this.units);
  }
  get acc() { return this.judged ? (100 * this.weightSum / this.judged) : 100; }

  update(t) {
    // misses + automatic hold completion
    for (let l = 0; l < this.K; l++) {
      const q = this.lanes[l];
      let i = this.ptr[l];
      while (i < q.length) {
        const n = q[i];
        if (!n.head) {
          if (this.autoplay && t >= n.t) { this.pressFx[l] = performance.now(); this.judgeHead(n, 'perfect', 0); if (n.d > 0) { n.holding = true; this.holdLane[l] = n; this.pressed[l] = true; } continue; }
          if (t - n.t > this.win.good) { this.judgeHead(n, 'miss', 0); if (n.d > 0) this.judgeTail(n, 'miss'); i++; continue; }
          break;
        }
        if (n.d > 0 && !n.tail) {
          if (n.holding && t >= n.t + n.d) { n.holding = false; this.holdLane[l] = null; if (this.autoplay) this.pressed[l] = false; this.judgeTail(n, 'perfect'); i++; continue; }
          if (!n.holding && !n.tail) { this.judgeTail(n, 'miss'); i++; continue; }
          break; // still holding
        }
        i++;
      }
      this.ptr[l] = i;
    }
    // Finish promptly once all notes are done and the ending audio fades out
    if (this.state === 'playing' && t > this.lastT + 0.85) {
      const faintTail = this.energyAt(t) < 0.14;
      if (faintTail || t > Math.min(this.buffer.duration, this.lastT + 1.5)) this.finish();
    }
  }

  finish() {
    this.state = 'finished';
    if (this.gain) {
      const c = getCtx(), now = c.currentTime;
      try {
        this.gain.gain.cancelScheduledValues(now);
        this.gain.gain.setValueAtTime(this.gain.gain.value, now);
        this.gain.gain.linearRampToValueAtTime(0, now + 0.45);
      } catch { /* noop */ }
    }
    const res = this.results();
    setTimeout(() => { this.destroy(); this.o.onFinish(res); }, 550);
  }

  results() {
    const acc = Math.round(this.acc * 100) / 100;
    const overall = this.units ? Math.round(10000 * this.weightSum / this.units) / 100 : 0;
    const errs = this.errors;
    const mean = errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : 0;
    const sd = errs.length ? Math.sqrt(errs.reduce((a, b) => a + (b - mean) ** 2, 0) / errs.length) : 0;
    return {
      score: this.score, acc, grade: gradeOf(acc, this.counts), counts: { ...this.counts },
      maxCombo: this.maxCombo, units: this.units, fc: this.counts.miss === 0,
      fast: this.fast, slow: this.slow, errors: errs.slice(), meanErr: mean, sdErr: sd,
      window: this.win, autoplay: this.autoplay, mode: this.mode, rate: this.rate, judge: this.judgeName,
      overallAcc: overall, life: this.life, failed: false, startAt: this.startAt,
    };
  }

  // ------------------------------------------------------------ rendering

  onResize() {
    this.touch = window.matchMedia('(pointer: coarse)').matches;
    const r = this.canvas.getBoundingClientRect();
    const W = r.width > 10 ? r.width : (window.innerWidth || 800);
    const H = r.height > 10 ? r.height : (window.innerHeight || 600);
    // Render scale: sharp enough for flat note shapes, but with a pixel budget on touch devices. Every
    // pixel is shaded 120 times a second, and a tablet-sized screen (a Fold's inner display) at 1.5x
    // is 1.8 megapixels of mostly dark gradient: that is where the heat comes from.
    const budget = this.touch ? 1.15e6 : 4.2e6;
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, this.touch ? 1.5 : 2, Math.sqrt(budget / (W * H))));
    this.W = W; this.H = H;
    if (this.gl) {
      this.gl.resize(W, H, dpr);
    } else if (this.g) {
      this.canvas.width = Math.round(W * dpr);
      this.canvas.height = Math.round(H * dpr);
      this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    // landscape phones: use most of the width so fingers have room; desktop: compact highway
    const css = getComputedStyle(document.documentElement);
    const inset = Math.max(parseFloat(css.getPropertyValue('--n-left')) || 0, parseFloat(css.getPropertyValue('--n-right')) || 0);
    const perLane = this.touch ? Math.min(120, (this.W - 96 - 2 * inset) / this.K) : 96; // side margins for LIFE + pause (+ punch-hole)
    const maxW = Math.min(this.W - 24, this.K * perLane);
    this.laneW = Math.max(34, Math.floor(maxW / this.K));
    this.hwW = this.laneW * this.K;
    this.hwX = Math.round((this.W - this.hwW) / 2);
    this.hitY = Math.round(this.H * (this.touch ? 0.76 : 0.83));
    this.rectLeft = r.left; // the canvas fills the play screen and only moves on resize
    if (this.gl && this.hudCanvas && this.hud) {
      // The text overlay is a second full-screen layer the browser has to re-raster and blend every
      // time a number changes. On touch screens (no key labels) it only needs the band where the
      // combo, judgement and READY text appear; the game-over screen takes the whole canvas back.
      const full = !this.touch || this.state === 'failed';
      const cs = Math.min(64, this.hwW * 0.2);
      const hx = full ? 0 : Math.max(0, this.hwX - 8), hw = full ? W : Math.min(W - hx, this.hwW + 16);
      const hy = full ? 0 : Math.max(0, Math.floor(H * 0.36 - cs * 0.8 - 8)), hh = full ? H : Math.min(H - hy, Math.ceil(this.judgeY() + 52) - hy);
      const st = this.hudCanvas.style;
      st.inset = 'auto'; st.left = hx + 'px'; st.top = hy + 'px'; st.width = hw + 'px'; st.height = hh + 'px';
      this.hudCanvas.width = Math.round(hw * dpr);
      this.hudCanvas.height = Math.round(hh * dpr);
      this.hud.setTransform(dpr, 0, 0, dpr, -hx * dpr, -hy * dpr);
      this.lastHudSig = '';
    }
    if (this.lifeLabel) {
      const gx = this.hwX + this.hwW + 18 < W ? this.hwX + this.hwW + 10 : this.hwX + this.hwW - 12;
      this.lifeLabel.style.left = (gx + 4) + 'px';
      this.lifeLabel.style.top = (this.hitY - this.hitY * 0.62 - 8) + 'px';
      this.lifeLabel.hidden = this.mode !== 'rank';
    }
  }

  burst(lane, j, soft) {
    const now = performance.now();
    const x = this.hwX + (lane + 0.5) * this.laneW;
    const col = j === 'perfect' ? this.colors[lane] : JUDGE_COLOR[j];
    this.fx.push({ x, y: this.hitY, t0: now, col, rgb: parseHex(col), soft });
    if (this.global.effects === 'high' && !soft && this.particles.length < 72) {
      const n = this.touch ? (j === 'perfect' ? 8 : 5) : (j === 'perfect' ? 14 : 8);
      const rgb = parseHex(col);
      for (let i = 0; i < n; i++) {
        const a = -Math.PI * (0.1 + 0.8 * Math.random());
        const v = 220 + Math.random() * 420;
        this.particles.push({ x, y: this.hitY, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t0: now, life: 360 + Math.random() * 220, col, rgb });
      }
    }
  }

  // Centre of the judgement text: mid-screen, but never closer than its own height to the COMBO label
  // (on a landscape phone the screen is so short that 36 % and 50 % of the height nearly touch).
  judgeY() {
    const combo = Math.min(64, this.hwW * 0.2), judge = Math.min(34, this.hwW * 0.11);
    return Math.max(this.H * 0.5, this.H * 0.36 + combo * 0.62 + 10 + judge * 0.9);
  }

  energyAt(t) {
    const i = Math.round(t * this.energyRate);
    return this.energy[Math.max(0, Math.min(this.energy.length - 1, i))] || 0;
  }

  beatPhase(t) {
    const b = this.beats;
    let lo = 0, hi = b.length - 1;
    if (!b.length || t < b[0]) return { k: -1, since: 9 };
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (b[m] <= t) lo = m; else hi = m - 1; }
    return { k: lo, since: t - b[lo] };
  }

  frame(now) {
    if (this.state === 'dead' || this.state === 'paused') { this.raf = 0; return; }
    this.raf = requestAnimationFrame(this.frame);
    // refresh interval (smoothed): what is drawn in this callback reaches the screen about one
    // frame later, so the picture is rendered for that moment while judgement uses the real clock
    let stepDt = 1 / 60;
    if (this.lastFrameNow !== undefined) {
      const dt = (now - this.lastFrameNow) / 1000;
      if (dt > 0.002 && dt < 0.06) {
        stepDt = dt;
        this.frameDt = this.frameDt === undefined ? dt : this.frameDt * 0.9 + dt * 0.1;
      }
    }
    this.lastFrameNow = now;
    this.stepDt = stepDt;
    if (this.state === 'resuming') {
      if (!this.resumeStarted && now - this.resumeT0 >= RESUME_MS) { this.playFrom(this.pausedAt); this.resumeStarted = true; }
      // the audio starts a moment after it is asked to: hold the frozen picture until the clock has
      // actually reached the paused position, so nothing steps back
      if (this.resumeStarted && this.anchorPos + (this.clock.now(now) - this.anchorCtx) * this.rate >= this.pausedAt) { this.state = 'playing'; this.lastDrawT = undefined; }
    }
    // Use the exact display VSync timestamp `now` for smooth, skip-free 60/120 Hz note motion
    const t = this.frameTime(now);
    if (this.state === 'playing') this.scheduleHits();
    let td = t + Math.min(0.024, this.frameDt || 1 / 60) * this.rate;
    // Guarantee strictly monotonic forward motion during play (no micro-backstep jitter)
    if (this.state === 'playing') {
      if (this.lastDrawT !== undefined && td < this.lastDrawT && this.lastDrawT - td < 0.08) td = this.lastDrawT;
      this.lastDrawT = td;
    }
    if (this.state === 'playing') this.update(t);
    this.draw(td, now);
    this.o.onFrame && this.o.onFrame(this, t, now);
  }

  draw(t, now) {
    if (this.gl) {
      if (!this.glText && this.gl.ensureAtlas()) { this.glText = true; this.lastHudSig = ''; }
      this.drawGL(t, now);
      this.drawHudOverlay(t, now);
      return;
    }
    this.draw2D(t, now);
  }

  drawGL(t, now) {
    const gl = this.gl, W = this.W, H = this.H, K = this.K;
    const { hwX, hwW, laneW, hitY } = this;
    const pps = this.pxPerSec();
    const hi = this.global.effects === 'high';
    const dt = this.stepDt || 1 / 60;
    gl.begin();

    // ---- beat pulse radial glow (mode 5)
    const bp = this.beatPhase(t);
    const e = this.energyAt(t);
    const pulse = bp.k >= 0 ? Math.exp(-bp.since * 7) * (0.35 + 0.65 * e) : 0;
    const isDown = bp.k >= 0 && ((bp.k - this.downbeat) % 4 + 4) % 4 === 0;
    const bgA = (1 - this.global.bgDim) * (0.1 + 0.25 * pulse * (isDown ? 1.3 : 1));
    const rad = Math.max(W, H) * 0.78;
    gl.quad(W / 2 - rad, hitY - rad, rad * 2, rad * 2, 1.0, 0.74, 0.44, bgA * 0.85, 5);

    // ---- side spectrum bars (desktop or wide screens)
    if (hi && hwX > 36) {
      const bars = this.touch ? 12 : 18;
      for (let i = 0; i < bars; i++) {
        const v = this.energyAt(t - i * 0.03);
        const h = (0.15 + 0.85 * v) * (H * 0.035 + pulse * H * 0.03);
        const y = hitY - i * (H * 0.045);
        const a = 0.05 + 0.18 * v * (1 - i / bars);
        gl.quad(hwX - 16 - h * 3, y, h * 3, 3, 0.56, 0.83, 1.0, a, 0);
        gl.quad(hwX + hwW + 16, y, h * 3, 3, 1.0, 0.50, 0.64, a, 0);
      }
    }

    // ---- highway background (single continuous quad — no horizontal seam across the highway)
    gl.quad(hwX, 0, hwW, H, 0.049, 0.047, 0.096, 0.86, 0);

    // ---- lane press beams (mode 3)
    const beamH = H * 0.55;
    for (let l = 0; l < K; l++) {
      const age = (now - this.pressFx[l]) / 1000;
      const a = this.pressed[l] ? 0.34 : Math.max(0, 0.34 - age * 1.8);
      if (a > 0.004) {
        const c = this.colorsRGB[l];
        gl.quad(hwX + l * laneW + 1, hitY - beamH, laneW - 2, beamH, c[0], c[1], c[2], a, 3);
      }
      const br = 1 - (now - this.breakFx[l]) / 380; // dropped hold: the lane flashes red
      if (br > 0) gl.quad(hwX + l * laneW + 1, hitY - beamH, laneW - 2, beamH, 1.0, 0.30, 0.42, 0.55 * br, 3);
    }

    // ---- lane separators
    for (let l = 0; l <= K; l++) {
      const edge = l === 0 || l === K;
      gl.quad(hwX + l * laneW - (edge ? 1 : 0.5), 0, edge ? 2 : 1, H, 1, 1, 1, edge ? 0.12 : 0.06, 0);
    }

    // ---- measure / beat lines
    const b = this.beats;
    const tTop = t + hitY / pps;
    let k0 = Math.max(0, bp.k);
    for (let k = k0; k < b.length && b[k] <= tTop; k++) {
      const y = hitY - (b[k] - t) * pps;
      if (y > hitY) continue;
      const down = ((k - this.downbeat) % 4 + 4) % 4 === 0;
      gl.quad(hwX, Math.round(y), hwW, down ? 2 : 1, 1, 1, 1, down ? 0.12 : 0.04, 0);
    }

    // ---- glowing judgement line & key caps drawn BEHIND notes so falling notes are never occluded
    const lineGlow = 0.65 + 0.35 * pulse;
    const lineH = hi ? 18 + 8 * pulse : 8;
    gl.quad(hwX, hitY - lineH * 0.5, hwW, lineH, 1.0, 0.80, 0.48, lineGlow, 4);

    const capY = hitY + (this.touch ? 8 : 14), capH = this.touch ? H - hitY - 16 : Math.min(46, H - hitY - 24);
    for (let l = 0; l < K; l++) {
      const x = hwX + l * laneW + 4, w = laneW - 8;
      const p = this.pressed[l];
      const c = this.colorsRGB[l];
      if (p) gl.quad(x, capY, w, capH, c[0], c[1], c[2], 0.88, 1);
      else gl.quad(x, capY, w, capH, c[0], c[1], c[2], 0.35, 6);
    }

    // ---- notes (always rendered on top of highway, beat lines, judgement line, and key caps)
    const nh = Math.max(9, Math.min(15, laneW * 0.16));
    const pad = Math.max(4, laneW * 0.1);
    const nw = laneW - pad * 2;
    const bw = laneW * 0.52;
    const bOff = (laneW - bw) / 2;
    const notes = this.notes;
    while (this.drawFrom < notes.length && notes[this.drawFrom].t + notes[this.drawFrom].d < t - 1) this.drawFrom++;
    for (let i = this.drawFrom; i < notes.length; i++) {
      const n = notes[i];
      if (n.t > tTop + 0.1) break;
      const lost = n.d > 0 && (n.head === 'miss' || n.tail === 'miss'); // missed / dropped holds stay visible
      if (n.done && !lost && !(n.d > 0 && n.holding)) continue;
      let x = hwX + n.lane * laneW;
      const c = lost ? LOST_RGB : this.colorsRGB[n.lane];
      let yHead = hitY - (n.t - t) * pps;
      if (this.failT0) {
        const age = (now - this.failT0) / 1000;
        yHead += 1100 * age * age * (0.5 + Math.abs(n.seed));
        x += Math.sin(n.seed * 40) * 90 * age;
      }
      if (n.d > 0) {
        const fall = yHead - (hitY - (n.t - t) * pps);
        const yEnd = hitY - (n.t + n.d - t) * pps + fall;
        if (n.holding) yHead = hitY;
        // a dropped hold keeps only the part that had not been played yet; it scrolls on past the line
        const yCut = n.brokeAt !== undefined ? hitY - (n.brokeAt - t) * pps + fall : yHead;
        const top = Math.max(yEnd, -20), bot = Math.min(yCut, H + 20);
        if (bot > top) {
          const a = lost ? 0.26 : n.holding ? 0.52 : 0.34;
          const bx = x + bOff;
          // hold body + crisp side borders
          gl.quad(bx, top, bw, bot - top, c[0], c[1], c[2], a, lost ? 0 : 3);
          const ba = lost ? 0.5 : 0.48;
          gl.quad(bx, top, 1.5, bot - top, c[0], c[1], c[2], ba, 0);
          gl.quad(bx + bw - 1.5, top, 1.5, bot - top, c[0], c[1], c[2], ba, 0);
          if (n.brokeAt !== undefined && yCut <= H + 20) gl.quad(bx - 3, bot - 3, bw + 6, 3, 1.0, 0.36, 0.48, 0.95, 0); // where it was dropped
          if (n.holding && hi) {
            gl.quad(bx, top, bw, 2.5, 1, 1, 1, 0.25 + 0.15 * Math.sin(now / 60), 0);
          }
          if (n.slideTo !== undefined) {
            const x2 = hwX + n.slideTo * laneW + (x - (hwX + n.lane * laneW));
            const cx1 = x + laneW / 2, cx2 = x2 + laneW / 2;
            const left = Math.min(cx1, cx2) - bw / 2, right = Math.max(cx1, cx2) + bw / 2;
            const c2 = lost ? LOST_RGB : this.colorsRGB[n.slideTo];
            gl.quad(left, yEnd - nh * 0.42, right - left, nh * 0.84, (c[0] + c2[0]) * 0.5, (c[1] + c2[1]) * 0.5, (c[2] + c2[2]) * 0.5, lost ? 0.4 : 0.82, 1);
            // bright center bar marker showing slide hand-over
            gl.quad((cx1 + cx2) * 0.5 - 10, yEnd - 1.5, 20, 3, 1, 1, 1, lost ? 0.2 : 0.85, 0);
          } else if (yEnd > -20) {
            gl.quad(x + pad, yEnd - nh * 0.275, nw, nh * 0.55, c[0], c[1], c[2], lost ? 0.5 : 0.85, 1);
          }
        }
        if (n.slideFrom === undefined) {
          if (!n.holding && !n.head) gl.quad(x + pad, yHead - nh * 0.5, nw, nh, c[0], c[1], c[2], 1, 1);
          else if (n.head === 'miss') gl.quad(x + pad, yHead - nh * 0.5, nw, nh, c[0], c[1], c[2], 0.45, 1);
        }
      } else {
        if (yHead < -nh || yHead > H + nh) continue;
        gl.quad(x + pad, yHead - nh * 0.5, nw, nh, c[0], c[1], c[2], 1, 1);
      }
    }

    // ---- sudden lane cover (mode 7, only if user explicitly enabled laneCover in Settings)
    const cover = (this.global.laneCover || 0) * hitY;
    if (cover > 0) gl.quad(hwX, 0, hwW, cover, 0.039, 0.027, 0.063, 1.0, 7);

    // ---- life gauge (rank mode)
    if (this.mode === 'rank') {
      const life = this.life;
      const gx = hwX + hwW + 18 < W ? hwX + hwW + 10 : hwX + hwW - 12, gh = hitY * 0.62, gy = hitY - gh;
      gl.quad(gx, gy, 8, gh, 1, 1, 1, 0.08, 0);
      const fh = gh * life;
      if (fh > 1) {
        const lr = life > 0.5 ? 0.365 : life > 0.25 ? 1.0 : 1.0;
        const lg = life > 0.5 ? 1.0 : life > 0.25 ? 0.82 : 0.31;
        const lb = life > 0.5 ? 0.659 : life > 0.25 ? 0.40 : 0.427;
        gl.quad(gx, gy + gh - fh, 8, fh, lr, lg, lb, 0.95, 0);
      }
    }

    // ---- hit effects (in-place compaction: zero GC!)
    let fxW = 0;
    for (let i = 0; i < this.fx.length; i++) {
      const f = this.fx[i];
      const p = (now - f.t0) / 420;
      if (p >= 1) continue;
      this.fx[fxW++] = f;
      const c = f.rgb;
      const rx = laneW * (0.35 + p * 0.55);
      const ry = laneW * (0.18 + p * 0.30);
      gl.quad(f.x - rx, f.y - ry, rx * 2, ry * 2, c[0], c[1], c[2], (1 - p) * (f.soft ? 0.5 : 0.95), 2);
      if (!f.soft && p < 0.3) {
        const fh = 46 * (1 - p);
        gl.quad(f.x - laneW / 2 + 3, f.y - fh, laneW - 6, fh, 1, 1, 1, 0.28 * (1 - p / 0.3), 3);
      }
    }
    this.fx.length = fxW;

    if (hi && this.particles.length) {
      let pw = 0;
      for (let i = 0; i < this.particles.length; i++) {
        const p = this.particles[i];
        const age = now - p.t0;
        if (age >= p.life) continue;
        this.particles[pw++] = p;
        p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 900 * dt; p.vx *= Math.pow(0.97, dt * 60);
        const a = 1 - age / p.life;
        const c = p.rgb;
        gl.quad(p.x - 2.5, p.y - 2.5, 5, 5, c[0], c[1], c[2], a, 8);
      }
      this.particles.length = pw;
    }

    // ---- combo / judgement / READY text, from the glyph atlas (same draw call as everything else)
    if (this.glText) {
      const cx = hwX + hwW / 2;
      if (this.combo >= 3) {
        const age = (now - this.comboFx) / 1000;
        const cs = Math.min(64, hwW * 0.2) * (1 + Math.max(0, 0.18 - age * 1.2));
        gl.number(this.combo, cx, H * 0.36, cs, 1, 1, 1, 0.92);
        gl.text('COMBO', cx, H * 0.36 + Math.min(64, hwW * 0.2) * 0.62, 12, 1, 1, 1, 0.45);
      }
      const jf = this.judgeFx;
      if (jf) {
        const age = (now - jf.t0) / 1000;
        if (age < 0.55) {
          const s = 1 + Math.max(0, 0.25 - age * 2.2), a = Math.min(1, (0.55 - age) / 0.2);
          const jc = parseHex(JUDGE_COLOR[jf.j]), jy = this.judgeY();
          gl.text(jf.label || JUDGE_TEXT[jf.j], cx, jy, Math.min(34, hwW * 0.11) * s, jc[0], jc[1], jc[2], a);
          if (this.global.fastSlow && jf.fs) {
            const fc = jf.fs === 'FAST' ? FAST_RGB : SLOW_RGB;
            gl.text(jf.fs, cx, jy + 26 * s, 12 * s, fc[0], fc[1], fc[2], a);
          }
        }
      }
      if (this.state === 'resuming') {
        const left = Math.max(1, Math.ceil((RESUME_MS - (now - this.resumeT0)) / (RESUME_MS / 3)));
        gl.number(Math.min(3, left), cx, H * 0.5, 72, 1, 1, 1, 0.9);
      }
      if (this.notes.length && this.state === 'playing') {
        const left = this.notes[0].t - t;
        if (left > 0.3 && left < 4) gl.text(left > 1.2 ? 'READY' : 'GO!', cx, H * 0.5, 22, 1, 1, 1, 0.72);
      }
    }

    gl.flush();
  }

  drawHudOverlay(t, now) {
    const g = this.hud;
    if (!g) return;
    const W = this.W, H = this.H, K = this.K, { hwX, hwW, laneW, hitY } = this;
    const cx = hwX + hwW / 2;

    // with the glyph atlas ready, combo / judgement / READY are drawn by drawGL and this canvas only
    // carries keyboard labels (desktop) and the game-over screen
    const own = !this.glText;
    const showCombo = own && this.combo >= 3;
    const comboAge = showCombo ? (now - this.comboFx) / 1000 : 9;
    const jAge = this.judgeFx ? (now - this.judgeFx.t0) / 1000 : 9;
    const showJudge = own && this.judgeFx && jAge < 0.55;
    const showReady = own && this.notes.length && t < this.notes[0].t - 0.3 && this.state === 'playing' && (this.notes[0].t - t) < 4;
    const showFail = this.state === 'failed';
    const showKeys = !this.touch;

    // Dirty signature: skip redrawing 2D text overlay completely when nothing text-related changed!
    const sig = showFail ? `fail:${Math.round(now / 16)}`
      : `${showCombo ? this.combo : 0}|${comboAge < 0.2 ? Math.round(comboAge * 40) : 9}|${showJudge ? `${this.judgeFx.j}:${this.judgeFx.fs}:${this.judgeFx.label || ''}:${Math.round(jAge * 30)}` : 0}|${showReady ? ((this.notes[0].t - t) > 1.2 ? 'R' : 'G') : ''}|${showKeys ? this.pressed.join('') : ''}`;
    if (sig === this.lastHudSig) return;
    this.lastHudSig = sig;

    g.clearRect(0, 0, W, H);

    if (showKeys) {
      const capY = hitY + 14, capH = Math.min(46, H - hitY - 24);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      for (let l = 0; l < K; l++) {
        const x = hwX + l * laneW + 4, w = laneW - 8;
        const label = keyLabel(this.keys[l]);
        g.fillStyle = this.pressed[l] ? '#0b0a14' : 'rgba(255,255,255,0.75)';
        g.font = `600 ${label.length > 3 ? 10 : 14}px "Chakra Petch", system-ui, sans-serif`;
        g.fillText(label, x + w / 2, capY + capH / 2 + 1);
      }
    }

    if (showCombo) {
      const s = 1 + Math.max(0, 0.18 - comboAge * 1.2);
      g.save();
      g.translate(cx, H * 0.36);
      g.scale(s, s);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `700 ${Math.round(Math.min(64, hwW * 0.2))}px "Chakra Petch", system-ui, sans-serif`;
      g.fillStyle = 'rgba(255,255,255,0.92)';
      g.fillText(String(this.combo), 0, 0);
      g.font = '600 12px "Chakra Petch", system-ui, sans-serif';
      g.fillStyle = 'rgba(255,255,255,0.45)';
      g.fillText('COMBO', 0, Math.min(64, hwW * 0.2) * 0.62);
      g.restore();
    }

    if (showJudge) {
      const j = this.judgeFx.j;
      const s = 1 + Math.max(0, 0.25 - jAge * 2.2);
      g.save();
      g.translate(cx, this.judgeY());
      g.scale(s, s);
      g.globalAlpha = Math.min(1, (0.55 - jAge) / 0.2);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `700 ${Math.round(Math.min(34, hwW * 0.11))}px "Chakra Petch", system-ui, sans-serif`;
      g.fillStyle = JUDGE_COLOR[j];
      g.fillText(this.judgeFx.label || JUDGE_TEXT[j], 0, 0);
      if (this.global.fastSlow && this.judgeFx.fs) {
        g.font = '600 12px "Chakra Petch", system-ui, sans-serif';
        g.fillStyle = this.judgeFx.fs === 'FAST' ? '#6ecbff' : '#ff9d6e';
        g.fillText(this.judgeFx.fs, 0, 26);
      }
      g.restore();
    }

    if (showReady) {
      const left = this.notes[0].t - t;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = '700 22px "Chakra Petch", system-ui, sans-serif';
      g.fillStyle = 'rgba(255,255,255,0.72)';
      g.fillText(left > 1.2 ? 'READY' : 'GO!', cx, H * 0.5);
    }

    if (showFail) {
      const prevG = this.g;
      this.g = g;
      this.drawGameOver(now);
      this.g = prevG;
    }
  }

  draw2D(t, now) {
    const g = this.g, W = this.W, H = this.H, K = this.K;
    const { hwX, hwW, laneW, hitY } = this;
    const pps = this.pxPerSec();
    const hi = this.global.effects === 'high';
    g.clearRect(0, 0, W, H);

    // ---- beat pulse background
    const bp = this.beatPhase(t);
    const e = this.energyAt(t);
    const pulse = bp.k >= 0 ? Math.exp(-bp.since * 7) * (0.35 + 0.65 * e) : 0;
    const isDown = bp.k >= 0 && ((bp.k - this.downbeat) % 4 + 4) % 4 === 0;
    const bgA = (1 - this.global.bgDim) * (0.1 + 0.25 * pulse * (isDown ? 1.3 : 1));
    const rg = g.createRadialGradient(W / 2, hitY, 10, W / 2, hitY, Math.max(W, H) * 0.8);
    rg.addColorStop(0, `rgba(255,190,110,${bgA * 0.8})`);
    rg.addColorStop(0.45, `rgba(255,127,163,${bgA * 0.3})`);
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg;
    g.fillRect(0, 0, W, H);

    // side spectrum bars driven by energy
    if (hi) {
      const bars = 18;
      for (let i = 0; i < bars; i++) {
        const v = this.energyAt(t - i * 0.03);
        const h = (0.15 + 0.85 * v) * (H * 0.035 + pulse * H * 0.03);
        const y = hitY - i * (H * 0.045);
        g.fillStyle = `rgba(143,212,255,${0.05 + 0.18 * v * (1 - i / bars)})`;
        g.fillRect(hwX - 16 - h * 3, y, h * 3, 3);
        g.fillStyle = `rgba(255,127,163,${0.05 + 0.18 * v * (1 - i / bars)})`;
        g.fillRect(hwX + hwW + 16, y, h * 3, 3);
      }
    }

    // ---- highway
    const hwGrad = g.createLinearGradient(0, 0, 0, H);
    hwGrad.addColorStop(0, 'rgba(10,10,20,0.0)');
    hwGrad.addColorStop(0.25, 'rgba(12,12,24,0.78)');
    hwGrad.addColorStop(1, 'rgba(14,14,28,0.94)');
    g.fillStyle = hwGrad;
    g.fillRect(hwX, 0, hwW, H);

    // lane press beams
    for (let l = 0; l < K; l++) {
      const x = hwX + l * laneW;
      const age = (now - this.pressFx[l]) / 1000;
      const a = this.pressed[l] ? 0.34 : Math.max(0, 0.34 - age * 1.8);
      const br = 1 - (now - this.breakFx[l]) / 380;
      if (a > 0 || br > 0) {
        const bg = g.createLinearGradient(0, hitY, 0, hitY - H * 0.55);
        bg.addColorStop(0, br > 0 ? `rgba(255,77,107,${0.55 * br})` : hexA(this.colors[l], a));
        bg.addColorStop(1, br > 0 ? 'rgba(255,77,107,0)' : hexA(this.colors[l], 0));
        g.fillStyle = bg;
        g.fillRect(x + 1, hitY - H * 0.55, laneW - 2, H * 0.55);
      }
    }
    // lane separators
    g.fillStyle = 'rgba(255,255,255,0.06)';
    for (let l = 0; l <= K; l++) g.fillRect(hwX + l * laneW - (l === 0 || l === K ? 1 : 0.5), 0, l === 0 || l === K ? 2 : 1, H);

    // measure / beat lines
    const b = this.beats;
    const tTop = t + hitY / pps;
    let k0 = Math.max(0, bp.k);
    for (let k = k0; k < b.length && b[k] <= tTop; k++) {
      const y = hitY - (b[k] - t) * pps;
      if (y > hitY) continue;
      const down = ((k - this.downbeat) % 4 + 4) % 4 === 0;
      g.fillStyle = down ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.05)';
      g.fillRect(hwX, Math.round(y), hwW, down ? 2 : 1);
    }

    // ---- notes
    const nh = Math.max(9, Math.min(15, laneW * 0.16));
    const notes = this.notes;
    while (this.drawFrom < notes.length && notes[this.drawFrom].t + notes[this.drawFrom].d < t - 1) this.drawFrom++;
    const cover = (this.global.laneCover || 0) * hitY;
    for (let i = this.drawFrom; i < notes.length; i++) {
      const n = notes[i];
      if (n.t > tTop + 0.1) break;
      const lost = n.d > 0 && (n.head === 'miss' || n.tail === 'miss');
      if (n.done && !lost && !(n.d > 0 && n.holding)) continue;
      let x = hwX + n.lane * laneW;
      const col = lost ? LOST_HEX : this.colors[n.lane];
      let yHead = hitY - (n.t - t) * pps;
      if (this.failT0) {
        const age = (now - this.failT0) / 1000;
        const drop = 1100 * age * age * (0.5 + Math.abs(n.seed));
        yHead += drop;
        x += Math.sin(n.seed * 40) * 90 * age;
      }
      if (n.d > 0) {
        const fall = yHead - (hitY - (n.t - t) * pps);
        const yEnd = hitY - (n.t + n.d - t) * pps + fall;
        if (n.holding) yHead = hitY;
        const missed = lost;
        const yCut = n.brokeAt !== undefined ? hitY - (n.brokeAt - t) * pps + fall : yHead;
        const top = Math.max(yEnd, -20), bot = Math.min(yCut, H + 20);
        if (bot > top) {
          const bodyG = g.createLinearGradient(0, top, 0, bot);
          const a = missed ? 0.3 : n.holding ? 0.5 : 0.32;
          bodyG.addColorStop(0, hexA(col, a * 0.55));
          bodyG.addColorStop(1, hexA(col, a));
          g.fillStyle = bodyG;
          const bw = laneW * 0.52, bx = x + (laneW - bw) / 2;
          g.fillRect(bx, top, bw, bot - top);
          g.strokeStyle = hexA(col, missed ? 0.55 : 0.45);
          g.lineWidth = 1;
          g.strokeRect(bx + 0.5, top, bw - 1, bot - top);
          if (n.brokeAt !== undefined) { g.fillStyle = 'rgba(255,92,122,0.95)'; g.fillRect(bx - 3, bot - 3, bw + 6, 3); }
          if (n.holding && hi) {
            g.fillStyle = hexA('#ffffff', 0.22 + 0.15 * Math.sin(now / 60));
            g.fillRect(bx, top, bw, 2);
          }
          if (n.slideTo !== undefined) {
            // hand-over bar to the next lane, with chevrons pointing the way
            const x2 = hwX + n.slideTo * laneW + (x - (hwX + n.lane * laneW));
            const dir = n.slideTo > n.lane ? 1 : -1;
            const cx1 = x + laneW / 2, cx2 = x2 + laneW / 2;
            const left = Math.min(cx1, cx2) - bw / 2, right = Math.max(cx1, cx2) + bw / 2;
            const col2 = this.colors[n.slideTo];
            const lg2 = g.createLinearGradient(cx1, 0, cx2, 0);
            lg2.addColorStop(0, hexA(col, missed ? 0.15 : 0.75));
            lg2.addColorStop(1, hexA(col2, missed ? 0.15 : 0.75));
            g.fillStyle = lg2;
            roundRect(g, left, yEnd - nh * 0.4, right - left, nh * 0.8, nh * 0.4);
            g.fill();
            g.strokeStyle = 'rgba(255,255,255,0.85)';
            g.lineWidth = 1.6;
            const mid = (cx1 + cx2) / 2;
            for (const off of [-7, 0, 7]) {
              const ax = mid + off * dir;
              g.beginPath();
              g.moveTo(ax - 3 * dir, yEnd - nh * 0.24); g.lineTo(ax + 1.5 * dir, yEnd); g.lineTo(ax - 3 * dir, yEnd + nh * 0.24);
              g.stroke();
            }
          } else {
            // tail cap
            this.noteRect(x, yEnd, laneW, nh * 0.55, col, missed ? 0.3 : 0.85, false);
          }
        }
        if (n.slideFrom === undefined) {
          if (!n.holding && !n.head) this.noteRect(x, yHead, laneW, nh, col, 1, hi);
          else if (n.head === 'miss') this.noteRect(x, yHead, laneW, nh, col, 0.25, false);
        }
      } else {
        if (yHead < -nh || yHead > H + nh) continue;
        this.noteRect(x, yHead, laneW, nh, col, 1, hi);
      }
    }

    // lane cover (sudden)
    if (cover > 0) {
      const cg = g.createLinearGradient(0, 0, 0, cover);
      cg.addColorStop(0, 'rgba(10,7,16,1)');
      cg.addColorStop(0.9, 'rgba(10,7,16,1)');
      cg.addColorStop(1, 'rgba(10,7,16,0)');
      g.fillStyle = cg;
      g.fillRect(hwX, 0, hwW, cover);
    }

    // ---- judgement line
    const lineGlow = 0.55 + 0.45 * pulse;
    const lg = g.createLinearGradient(hwX, 0, hwX + hwW, 0);
    lg.addColorStop(0, `rgba(255,207,107,${lineGlow})`);
    lg.addColorStop(0.5, `rgba(255,255,255,${0.7 + 0.3 * pulse})`);
    lg.addColorStop(1, `rgba(255,127,163,${lineGlow})`);
    g.fillStyle = lg;
    g.fillRect(hwX, hitY - 2, hwW, 4);

    // key caps
    const capY = hitY + (this.touch ? 8 : 14), capH = this.touch ? H - hitY - 16 : Math.min(46, H - hitY - 24);
    for (let l = 0; l < K; l++) {
      const x = hwX + l * laneW + 4, w = laneW - 8;
      const p = this.pressed[l];
      g.fillStyle = p ? hexA(this.colors[l], 0.9) : 'rgba(255,255,255,0.06)';
      roundRect(g, x, capY, w, capH, 8); g.fill();
      g.strokeStyle = hexA(this.colors[l], p ? 1 : 0.35);
      g.lineWidth = 1.5; g.stroke();
      g.fillStyle = p ? '#0b0a14' : 'rgba(255,255,255,0.75)';
      const label = this.touch ? '' : keyLabel(this.keys[l]);
      g.font = `600 ${label.length > 3 ? 10 : 14}px "Chakra Petch", system-ui, sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(label, x + w / 2, capY + capH / 2 + 1);
    }

    // ---- life gauge (rank mode)
    if (this.mode === 'rank') {
      const life = this.life;
      const gx = hwX + hwW + 18 < W ? hwX + hwW + 10 : hwX + hwW - 12, gh = hitY * 0.62, gy = hitY - gh;
      g.fillStyle = 'rgba(255,255,255,0.07)';
      roundRect(g, gx, gy, 8, gh, 4); g.fill();
      const col = life > 0.5 ? '#5dffa8' : life > 0.25 ? '#ffd166' : '#ff4f6d';
      const fh = gh * life;
      g.fillStyle = col;
      if (fh > 1) { roundRect(g, gx, gy + gh - fh, 8, fh, 4); g.fill(); }
      g.save();
      g.translate(gx + 4, gy - 10);
      g.font = '600 10px "Chakra Petch", system-ui, sans-serif';
      g.textAlign = 'center';
      g.fillStyle = 'rgba(255,255,255,0.5)';
      g.fillText('LIFE', 0, 0);
      g.restore();
    }

    // ---- hit effects
    this.fx = this.fx.filter(f => now - f.t0 < 420);
    for (const f of this.fx) {
      const p = (now - f.t0) / 420;
      g.strokeStyle = hexA(f.col, (1 - p) * (f.soft ? 0.5 : 0.95));
      g.lineWidth = 3 * (1 - p) + 1;
      g.beginPath();
      g.ellipse(f.x, f.y, laneW * (0.35 + p * 0.55), laneW * (0.18 + p * 0.3), 0, 0, Math.PI * 2);
      g.stroke();
      if (!f.soft && p < 0.3) {
        g.fillStyle = hexA('#ffffff', 0.3 * (1 - p / 0.3));
        g.fillRect(f.x - laneW / 2 + 3, f.y - 46 * (1 - p), laneW - 6, 46 * (1 - p));
      }
    }
    if (hi) {
      const dt = 1 / 60;
      this.particles = this.particles.filter(p => now - p.t0 < p.life);
      for (const p of this.particles) {
        p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 900 * dt; p.vx *= 0.97;
        const a = 1 - (now - p.t0) / p.life;
        g.fillStyle = hexA(p.col, a);
        g.fillRect(p.x - 1.5, p.y - 1.5, 3, 3);
      }
    }

    // ---- combo + judgement text
    const cx = hwX + hwW / 2;
    if (this.combo >= 3) {
      const age = (now - this.comboFx) / 1000;
      const s = 1 + Math.max(0, 0.18 - age * 1.2);
      g.save();
      g.translate(cx, H * 0.36);
      g.scale(s, s);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `700 ${Math.round(Math.min(64, hwW * 0.2))}px "Chakra Petch", system-ui, sans-serif`;
      g.fillStyle = 'rgba(255,255,255,0.92)';
      g.fillText(String(this.combo), 0, 0);
      g.font = '600 12px "Chakra Petch", system-ui, sans-serif';
      g.fillStyle = 'rgba(255,255,255,0.45)';
      g.fillText('COMBO', 0, Math.min(64, hwW * 0.2) * 0.62);
      g.restore();
    }
    if (this.judgeFx) {
      const age = (now - this.judgeFx.t0) / 1000;
      if (age < 0.55) {
        const j = this.judgeFx.j;
        const s = 1 + Math.max(0, 0.25 - age * 2.2);
        g.save();
        g.translate(cx, this.judgeY());
        g.scale(s, s);
        g.globalAlpha = Math.min(1, (0.55 - age) / 0.2);
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.font = `700 ${Math.round(Math.min(34, hwW * 0.11))}px "Chakra Petch", system-ui, sans-serif`;
        g.fillStyle = JUDGE_COLOR[j];
        g.fillText(this.judgeFx.label || JUDGE_TEXT[j], 0, 0);
        if (this.global.fastSlow && this.judgeFx.fs) {
          g.font = '600 12px "Chakra Petch", system-ui, sans-serif';
          g.fillStyle = this.judgeFx.fs === 'FAST' ? '#6ecbff' : '#ff9d6e';
          g.fillText(this.judgeFx.fs, 0, 26);
        }
        g.restore();
      }
    }

    if (this.state === 'failed') this.drawGameOver(now);

    // ---- ready countdown
    if (this.notes.length && t < this.notes[0].t - 0.3 && this.state === 'playing') {
      const left = this.notes[0].t - t;
      if (left < 4) {
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.font = '700 22px "Chakra Petch", system-ui, sans-serif';
        g.fillStyle = `rgba(255,255,255,${0.35 + 0.4 * pulse})`;
        g.fillText(left > 1.2 ? 'READY' : 'GO!', cx, H * 0.5);
      }
    }
  }

  drawGameOver(now) {
    const g = this.g, W = this.W, H = this.H;
    const age = (now - this.failT0) / 1000;
    // red vignette + desaturating veil
    const v = Math.min(1, age / 0.6);
    const rg = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.2, W / 2, H / 2, Math.max(W, H) * 0.75);
    rg.addColorStop(0, `rgba(20,0,8,${0.35 * v})`);
    rg.addColorStop(1, `rgba(120,0,30,${0.75 * v})`);
    g.fillStyle = rg;
    g.fillRect(0, 0, W, H);
    // flash
    if (age < 0.18) { g.fillStyle = `rgba(255,60,90,${0.45 * (1 - age / 0.18)})`; g.fillRect(0, 0, W, H); }
    // scanlines
    g.fillStyle = `rgba(0,0,0,${0.25 * v})`;
    for (let y = (now / 20) % 4; y < H; y += 4) g.fillRect(0, y, W, 1);
    // glitching title
    const appear = Math.min(1, Math.max(0, (age - 0.35) / 0.5));
    if (appear > 0) {
      const size = Math.round(Math.min(W * 0.14, 110));
      const cy = H * 0.42;
      const shake = age < 1.3 ? (1.3 - age) * 10 : 0;
      const jx = (Math.random() - 0.5) * shake, jy = (Math.random() - 0.5) * shake;
      const glitch = Math.random() < (age < 1.6 ? 0.35 : 0.06);
      g.save();
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `700 ${size}px "Chakra Petch", system-ui, sans-serif`;
      const sc = 1 + (1 - appear) * 0.6;
      g.translate(W / 2 + jx, cy + jy);
      g.scale(sc, sc);
      g.globalAlpha = appear;
      g.globalCompositeOperation = 'lighter';
      const split = glitch ? 10 : 3;
      g.fillStyle = 'rgba(255,40,80,0.9)'; g.fillText('GAME OVER', -split, 0);
      g.fillStyle = 'rgba(40,220,255,0.8)'; g.fillText('GAME OVER', split, 0);
      g.globalCompositeOperation = 'source-over';
      g.fillStyle = '#fff'; g.fillText('GAME OVER', 0, 0);
      if (glitch) {
        const sliceY = (Math.random() - 0.5) * size * 0.8, sliceH = 4 + Math.random() * 14;
        g.fillStyle = 'rgba(255,255,255,0.85)';
        g.fillRect(-W * 0.4 + Math.random() * 30, sliceY, W * 0.8, sliceH * 0.25);
      }
      g.restore();
      const sub = Math.min(1, Math.max(0, (age - 0.9) / 0.5));
      if (sub > 0) {
        g.globalAlpha = sub;
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.font = '600 15px "Chakra Petch", Pretendard, system-ui, sans-serif';
        g.fillStyle = 'rgba(255,200,210,0.9)';
        g.fillText(t('라이프 소진 — 탈락'), W / 2, cy + size * 0.75);
        g.globalAlpha = 1;
      }
    }
  }

  noteRect(x, y, laneW, h, col, alpha, glow) {
    const g = this.g;
    const pad = Math.max(4, laneW * 0.1);
    const w = laneW - pad * 2;
    const r = Math.min(4, h / 2);
    g.globalAlpha = alpha;
    g.fillStyle = col;
    roundRect(g, x + pad, y - h / 2, w, h, r);
    g.fill();
    // one crisp highlight edge instead of an inner white bar
    g.strokeStyle = 'rgba(255,255,255,0.75)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x + pad + r, y - h / 2 + 0.5);
    g.lineTo(x + pad + w - r, y - h / 2 + 0.5);
    g.stroke();
    g.globalAlpha = 1;
  }
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
