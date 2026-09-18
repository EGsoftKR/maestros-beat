import { analyze } from './analyzer.js';

self.onmessage = (e) => {
  const { samples } = e.data;
  try {
    const result = analyze(samples, { onProgress: (p, stage) => self.postMessage({ type: 'progress', p, stage }) });
    self.postMessage({ type: 'done', result });
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.message || err) });
  }
};
