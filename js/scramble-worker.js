/** scramble-worker.js — Runs findScramble() (scramble.js) in the background. */

import { findScramble } from './scramble.js';

self.onmessage = ({ data: { id, stickers } }) => {
  try {
    self.postMessage({ id, scramble: findScramble(stickers) });
  } catch (err) {
    self.postMessage({ id, error: err.message });
  }
};
