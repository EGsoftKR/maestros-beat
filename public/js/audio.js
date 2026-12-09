// Audio context, decoding, precise clock and synthesized sounds.
import { SR } from './analyzer.js';

let ctx = null;
let musicGain = null, fxGain = null;

export function getCtx() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC({ latencyHint: 'interactive' });
    musicGain = ctx.createGain();
    fxGain = ctx.createGain();
    musicGain.connect(ctx.destination);
    fxGain.connect(ctx.destination);
  }
  return ctx;
}

export async function unlockAudio() {
  const c = getCtx();
  if (c.state !== 'running') { try { await c.resume(); } catch { /* resumes on next gesture */ } }
  return c;
}

export function suspendAudio() {
  if (ctx && ctx.state === 'running') {
    try { ctx.suspend().catch(() => {}); } catch { /* noop */ }
  }
}

export function resumeAudio() {
  if (ctx && ctx.state === 'suspended' && !document.hidden) {
    try { ctx.resume().catch(() => {}); } catch { /* resumes on next gesture */ }
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) suspendAudio();
  });
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', suspendAudio);
}

export function setVolumes(music, fx) {
  getCtx();
  musicGain.gain.value = music;
  fxGain.gain.value = fx;
}

export const musicOut = () => (getCtx(), musicGain);

export async function decodeAudio(bytes) {
  const c = getCtx();
  const copy = bytes.slice(0);
  return await new Promise((resolve, reject) => {
    const p = c.decodeAudioData(copy, resolve, reject);
    if (p && p.then) p.then(resolve, reject);
  });
}

// Mono, 22.05 kHz copy for the analyzer (the game plays the original buffer).
export async function toAnalysisSamples(buffer) {
  const len = Math.max(1, Math.ceil(buffer.duration * SR));
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const off = new OAC(1, len, SR);
  const src = off.createBufferSource();
  src.buffer = buffer;
  src.connect(off.destination);
  src.start(0);
  const out = await off.startRendering();
  return out.getChannelData(0);
}

export function waveformPeaks(buffer, n = 480) {
  const ch = buffer.getChannelData(0);
  const ch2 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch;
  const step = Math.max(1, Math.floor(ch.length / n));
  const peaks = new Float32Array(n);
  let max = 1e-6;
  for (let i = 0; i < n; i++) {
    let s = 0;
    const start = i * step;
    for (let j = start; j < Math.min(ch.length, start + step); j += 16) s += Math.abs(ch[j]) + Math.abs(ch2[j]);
    peaks[i] = s;
    if (s > max) max = s;
  }
  for (let i = 0; i < n; i++) peaks[i] /= max;
  return peaks;
}

// ---------------------------------------------------------------- clock
// Maps performance.now() (the time base of input events and rAF) onto the audio
// output timeline: "which sample is leaving the speaker right now". Uses
// getOutputTimestamp (accounts for output latency) with a low-pass filtered offset
// so the mapping is both precise and jitter-free.
export class AudioClock {
  constructor() { this.off = null; this.samples = 0; }
  reset() { this.off = null; this.samples = 0; }
  sample() {
    const c = getCtx();
    if (c.state !== 'running') return; // never corrupt clock offset while AudioContext is suspended
    const lat = (c.outputLatency || 0) + (c.baseLatency || 0);
    const fallbackRaw = c.currentTime - lat - performance.now() / 1000;
    let raw = fallbackRaw;
    const ts = c.getOutputTimestamp ? c.getOutputTimestamp() : null;
    if (ts && ts.performanceTime > 0 && ts.contextTime > 0) {
      const tsRaw = ts.contextTime - ts.performanceTime / 1000;
      // Sanity-check Android getOutputTimestamp() against currentTime so a bogus/drifted HAL epoch
      // can NEVER snap the song timeline backwards to 0 mid-song!
      if (Math.abs(tsRaw - fallbackRaw) < 0.25) raw = tsRaw;
    }
    if (this.off === null) {
      this.off = raw;
      this.samples = 1;
      return;
    }
    const err = raw - this.off;
    // Settle quickly in the first ~10 frames, then use a smooth PLL with a strict per-frame slew cap
    // so Android audio HAL buffer jitter never causes visible note teleports or resets.
    if (this.samples < 10) {
      this.samples++;
      this.off += 0.25 * err;
    } else {
      const step = Math.max(-0.0012, Math.min(0.0012, err * 0.02));
      this.off += step;
    }
  }
  // audio-context time corresponding to a performance.now() / rAF timestamp
  at(perfMs) {
    if (this.off === null) this.sample();
    if (this.off === null) return getCtx().currentTime;
    return perfMs / 1000 + this.off;
  }
  now(perfMs) { this.sample(); return this.at(perfMs === undefined ? performance.now() : perfMs); }
}

// ---------------------------------------------------------------- sounds

let hitBuf = null, clickHi = null, clickLo = null;

function synth(len, fn) {
  const c = getCtx();
  const b = c.createBuffer(1, Math.floor(c.sampleRate * len), c.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = fn(i / c.sampleRate);
  return b;
}

function ensureSounds() {
  if (hitBuf) return;
  // Soft, warm concert-hall wooden/marimba tap: gentle pitch glide, mellow overtone, zero harsh hiss
  let seed = 7, lp = 0;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  hitBuf = synth(0.08, t => {
    const atk = Math.min(1, t / 0.0018); // 1.8 ms soft attack prevents clicks/pops
    const phase = 2 * Math.PI * (390 * t + 230 * (1 - Math.exp(-t * 58)) / 58);
    const body = Math.sin(phase) * 0.44 * Math.exp(-t * 46);
    const over = Math.sin(phase * 2.01) * 0.13 * Math.exp(-t * 88);
    lp = lp * 0.78 + rnd() * 0.22; // warm low-passed wooden knock
    const knock = lp * 0.08 * Math.exp(-t * 210);
    return (body + over + knock) * atk;
  });
  clickHi = synth(0.055, t => Math.min(1, t / 0.0015) * Math.sin(2 * Math.PI * 1046 * t) * 0.55 * Math.exp(-t * 95));
  clickLo = synth(0.055, t => Math.min(1, t / 0.0015) * Math.sin(2 * Math.PI * 784 * t) * 0.5 * Math.exp(-t * 95));
}

// ---------------------------------------------------------------- haptics
// Android app uses native vibrator; browsers fall back to the coarse Vibration API.
let nativeHaptic = null;
let hapticSupported = 'vibrate' in navigator;
export function setHapticBridge(fn, supported) { nativeHaptic = fn; if (supported !== undefined) hapticSupported = supported; }
export const hasHaptics = () => !!nativeHaptic || ('vibrate' in navigator && hapticSupported);
export function haptic(strength = 2) {
  if (nativeHaptic) { try { nativeHaptic(strength); } catch { /* ignore */ } return; }
  try { navigator.vibrate?.([strength >= 3 ? 16 : strength === 2 ? 10 : 6]); } catch { /* blocked */ }
}

export function playHit() {
  const c = getCtx();
  ensureSounds();
  const s = c.createBufferSource();
  s.buffer = hitBuf;
  s.connect(fxGain);
  s.start();
}

export function scheduleClick(when, accent) {
  const c = getCtx();
  ensureSounds();
  const s = c.createBufferSource();
  s.buffer = accent ? clickHi : clickLo;
  s.connect(fxGain);
  s.start(when);
  return s;
}
