// Runs the scenario engine off the main thread.
import { buildModel, analyze, simulate } from './engine.js';

let model = null;

self.onmessage = (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'run') {
      model = buildModel(msg.league);
      const started = performance.now();
      const res = analyze(model, {
        picks: msg.picks,
        onProgress: (p) => self.postMessage({ type: 'progress', id: msg.id, p }),
      });
      const sim = simulate(model, { picks: msg.picks, sims: 20000 });
      self.postMessage({ type: 'result', id: msg.id, res, sim, ms: performance.now() - started });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: msg.id, error: String(err?.message || err) });
  }
};
