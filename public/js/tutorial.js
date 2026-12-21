// The tutorial ("조율 — 첫 박자"): its practice track and its four tiny charts.
// The story around it (Clara's lines, hints, retry lines) lives in story.json `tutorial`; story.js
// runs the steps and app.js plays each one with the ordinary Game.
import { getCtx, decodeAudio } from './audio.js';

export const TUTORIAL_BPM = 96;
const BEAT = 60 / TUTORIAL_BPM;
const BEATS = 24;

// A music-box accompaniment made from the piano hit sample (C5), so it needs no audio file of its
// own: C - G - Am - F - C - G, a bass note on every beat and a broken chord in eighth notes.
let songPromise = null;
export function tutorialSong() {
  songPromise ||= (async () => {
    const r = await fetch('assets/sfx/piano.wav');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const sample = await decodeAudio(await r.arrayBuffer());
    const sr = getCtx().sampleRate, duration = BEATS * BEAT + 1.5;
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const off = new OAC(2, Math.ceil(duration * sr), sr);
    const note = (midi, when, gain) => {
      const s = off.createBufferSource(), g = off.createGain();
      s.buffer = sample;
      s.playbackRate.value = Math.pow(2, (midi - 72) / 12);
      g.gain.value = gain;
      s.connect(g); g.connect(off.destination);
      s.start(when);
    };
    const chords = [[48, 60, 64, 67], [43, 59, 62, 67], [45, 60, 64, 69], [41, 60, 65, 69], [48, 60, 64, 67], [43, 59, 62, 67]];
    const beats = [];
    for (let b = 0; b < BEATS; b++) {
      const [bass, ...tones] = chords[Math.floor(b / 4) % chords.length];
      const t0 = b * BEAT;
      beats.push(Math.round(t0 * 10000) / 10000);
      note(bass, t0, b % 4 === 0 ? 0.9 : 0.55);
      note(tones[b % 3], t0, 0.5);
      note(tones[(b + 1) % 3] + 12, t0 + BEAT / 2, 0.32);
    }
    const buffer = await off.startRendering();
    const energy = new Array(Math.ceil(duration * 20)).fill(0.5);
    return {
      id: 'tutorial', title: '', source: 'tutorial', buffer,
      analysis: { duration, bpm: TUTORIAL_BPM, constantTempo: true, beats, downbeat: 0, energy, energyRate: 20, cands: [], loose: [], snapRatio: 1 },
    };
  })();
  songPromise.catch(() => { songPromise = null; });
  return songPromise;
}

// Notes of one step for a K-lane highway. Times in beats, first note on beat 4.
export function tutorialChart(step, K) {
  const t = (b) => Math.round(b * BEAT * 10000) / 10000;
  // three lanes around the middle: 3 keys 0-1-2, 4 keys 0-1-3, 5 keys 1-2-3, 7 keys 2-3-4
  const mid = Math.floor((K - 1) / 2), L = Math.max(0, mid - 1), R2 = Math.min(K - 1, mid + (K % 2 ? 1 : 2));
  const notes = [];
  const tap = (b, lane) => notes.push({ t: t(b), lane, d: 0 });
  const hold = (b, lane, len) => notes.push({ t: t(b), lane, d: t(len) });
  if (step === 'tap') {
    const walk = [mid, L, mid, R2, L, mid, R2, mid];
    walk.forEach((lane, i) => tap(4 + i, lane));
  } else if (step === 'hold') {
    hold(4, L, 2); tap(7, R2);
    hold(8, R2, 2); tap(11, L);
    hold(12, mid, 2); tap(15, R2);
    hold(16, L, 2);
  } else if (step === 'chord') {
    tap(4, L); tap(5, R2);
    tap(6, L); tap(6, R2);
    [8, 8.5, 9, 9.5].forEach((b, i) => tap(b, [L, mid, R2, mid][i]));
    tap(10, L); tap(10, R2);
    [12, 12.5, 13].forEach((b, i) => tap(b, [R2, mid, L][i]));
    tap(14, L); tap(14, R2);
    tap(15, mid);
    tap(16, L); tap(16, R2);
  } else if (step === 'slide') {
    const slide = (b, a, c) => { notes.push({ t: t(b), lane: a, d: t(2), slideTo: c }); notes.push({ t: t(b + 2), lane: c, d: t(2), slideFrom: a }); };
    slide(4, L, L + 1);
    slide(10, R2, R2 - 1);
    slide(16, L, L + 1);
  }
  notes.sort((a, b) => a.t - b.t || a.lane - b.lane);
  return { notes, lanes: K, level: 0, nps: 0, rating: 0 };
}
