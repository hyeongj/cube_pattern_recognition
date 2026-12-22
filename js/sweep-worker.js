/**
 * sweep-worker.js — Background half of the moving-cube scan (sweep-scan.js).
 * Reads recorded frames and decodes finished scans, so the camera never waits for either.
 */

import { detectStickerGrid } from './grid-detector.js';
import { sampleFaceGrid } from './photo-processor.js';
import { decodeSweep } from './sweep-scan.js';

/** Average 2x2 blocks: the detector does not need full resolution. */
function halve({ width, height, data }) {
  const w = width >> 1;
  const h = height >> 1;
  const out = new Uint8ClampedArray(w * h * 4);
  const row = width * 4;
  for (let y = 0, o = 0; y < h; y++) {
    let i = y * 2 * row;
    for (let x = 0; x < w; x++, i += 8, o += 4) {
      for (let c = 0; c < 3; c++) {
        out[o + c] = (data[i + c] + data[i + 4 + c] + data[i + row + c] + data[i + row + 4 + c]) >> 2;
      }
      out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

/** Find and sample the cube face in a recorded frame; null when none is readable. */
export function readFrame(frame) {
  const grid = detectStickerGrid(Math.max(frame.width, frame.height) > 480 ? halve(frame) : frame);
  return grid && { grid, patches: sampleFaceGrid(frame, grid) };
}

if (typeof WorkerGlobalScope !== 'undefined') {
  self.onmessage = ({ data: msg }) => {
    if (msg.type === 'decode') {
      self.postMessage({ type: 'decoded', id: msg.id, result: decodeSweep(msg.candidates) });
      return;
    }
    const { seq, width, height, buffer } = msg;
    const seen = readFrame({ width, height, data: new Uint8ClampedArray(buffer) });
    if (seen) self.postMessage({ type: 'frame', seq, seen, width, height, buffer }, [buffer]);
    else self.postMessage({ type: 'frame', seq, seen: null });
  };
}
