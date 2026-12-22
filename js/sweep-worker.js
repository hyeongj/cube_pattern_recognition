/**
 * sweep-worker.js — Background half of the scanner (sweep-scan.js) and the solve recorder
 * (solve-reader.js): reads pictures, combines them and reconstructs solves, so the camera and the
 * page never wait.
 */

import { readCube, readCubeCloseUp } from './cube-pose.js';
import { trackSolve } from './move-tracker.js';
import { combineViews } from './multi-view.js';

self.onmessage = ({ data: msg }) => {
  if (msg.type === 'combine') {
    self.postMessage({ type: 'combined', id: msg.id, result: combineViews(msg.readings) });
    return;
  }
  if (msg.type === 'track') {
    self.postMessage({ type: 'tracked', id: msg.id, result: trackSolve(msg.frames, msg.options) });
    return;
  }
  const { id, run, width, height, buffer } = msg;
  const reading = (msg.closeUp ? readCubeCloseUp : readCube)({ width, height, data: new Uint8ClampedArray(buffer) });
  self.postMessage({ type: 'read', id, run, reading, width, height, buffer }, [buffer]);
};
