// Menu and story background music. public/bgm/bgm.json maps a track key (title, act1…act5) to a looped
// excerpt of a built-in song, so every track carries that song's license (checked by test/check-songs.mjs).
// Screens pick the track: the title plays 'title', the story map and dialogue play the current act, and
// gameplay screens stay silent. Backgrounding immediately pauses all BGM and resumes when visible again.

const FADE_MS = 700;

class Bgm {
  constructor() {
    this.tracks = {};
    this.key = null;      // track that should be playing (null = silence)
    this.el = null;       // <audio> currently audible
    this.fading = new Set();
    this.suspended = false;
    this.volume = 0.5;
    this.duck = 1;        // dialogue lowers the music a little under the text
    this.ready = fetch('bgm/bgm.json', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : { tracks: {} }))
      .then(j => { this.tracks = j.tracks || {}; })
      .catch(() => {});
    const retry = () => {
      if (!this.suspended && !document.hidden && this.el?.paused && this.key) {
        this.el.play().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', retry);
    window.addEventListener('keydown', retry);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.suspend();
      else this.resume();
    });
    window.addEventListener('pagehide', () => this.suspend());
  }

  target() { return this.volume * this.duck; }

  setVolume(v) { this.volume = v; if (this.el && !this.suspended) this.el.volume = this.target(); }

  setDuck(on) { this.duck = on ? 0.6 : 1; if (this.el && !this.suspended) this.fade(this.el, this.target()); }

  suspend() {
    this.suspended = true;
    for (const a of this.fading) {
      clearInterval(a._fade);
      try { a.pause(); a.src = ''; } catch { /* noop */ }
    }
    this.fading.clear();
    if (this.el) {
      clearInterval(this.el._fade);
      try { this.el.pause(); } catch { /* noop */ }
    }
  }

  resume() {
    if (!this.suspended) return;
    this.suspended = false;
    if (document.hidden || !this.key || !this.el) return;
    this.el.volume = this.target();
    this.el.play().catch(() => {});
  }

  async play(key) {
    if (key === this.key) return;
    this.key = key;
    await this.ready;
    if (key !== this.key) return; // another call won the race
    const old = this.el;
    this.el = null;
    if (old) {
      if (this.suspended || document.hidden) {
        clearInterval(old._fade);
        old.pause(); old.src = '';
      } else {
        this.fading.add(old);
        this.fade(old, 0, () => { this.fading.delete(old); old.pause(); old.src = ''; });
      }
    }
    const t = key && this.tracks[key];
    if (!t) return;
    const el = new Audio('bgm/' + t.file);
    el.loop = true;
    el.volume = 0;
    this.el = el;
    if (this.suspended || document.hidden) return;
    el.play().catch(() => {}); // blocked until the first gesture; retried by the listeners above
    this.fade(el, this.target());
  }

  stop() { return this.play(null); }

  fade(el, to, done) {
    clearInterval(el._fade);
    const from = el.volume, t0 = performance.now();
    el._fade = setInterval(() => {
      const k = Math.min(1, (performance.now() - t0) / FADE_MS);
      el.volume = Math.max(0, Math.min(1, from + (to - from) * k));
      if (k >= 1) { clearInterval(el._fade); done?.(); }
    }, 30);
  }
}

export const bgm = new Bgm();
