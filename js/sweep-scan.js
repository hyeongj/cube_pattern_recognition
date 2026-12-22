/**
 * sweep-scan.js — Collects pictures of the cube from any angle until they pin down one cube.
 *
 * Pictures come from the live camera (every frame, while the cube is being turned), from the Take
 * Photo button, or from files. Background workers read them; the readings are then combined
 * (multi-view.js) again and again until only one cube fits.
 */

const PER_POSE = 2; // near-identical frames repeat the same mistakes, so keep only the best few
const MAX_QUEUE = 40; // live frames waiting for a worker (about 2 MB each)
const MIN_VIEWS = 2;

export class CubeScanner {
  /**
   * onRead({ reading, photoId })  a picture was read; reading is null when no cube was found
   * onProgress(result)            the pictures so far were combined (see combineViews)
   * onDone(result, frames)        only one cube fits; frames[i] is the picture result.views refer to
   */
  constructor({ onRead, onProgress, onDone }) {
    Object.assign(this, { onRead, onProgress, onDone });
    const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2));
    this.idle = Array.from({ length: n }, () => {
      const w = new Worker(new URL('./sweep-worker.js', import.meta.url), { type: 'module' });
      w.onmessage = ({ data }) => this.#receive(w, data);
      w.onerror = (e) => console.error('Scan worker failed:', e.message || e);
      return w;
    });
    this.run = 0;
    this.canvas = document.createElement('canvas');
    this.reset();
  }

  /** Forget everything and start over. */
  reset() {
    this.run++;
    this.queue = [];
    this.pool = []; // { reading, frame, pinned }
    this.fresh = 0; // readings added since the last combination
    this.reading = 0; // photos still being read
    this.combining = null;
    this.result = null;
    this.frames = [];
    this.agreed = 0;
    this.done = false;
  }

  /** Add the current video frame; dropped when the workers cannot keep up. */
  addLiveFrame(video) {
    if (this.done || this.queue.length >= MAX_QUEUE) return;
    this.#add(video, video.videoWidth, video.videoHeight, 960, null);
  }

  /** Add a photo the user took or chose. */
  addPhoto(source, width, height, photoId) {
    this.done = false;
    this.reading++;
    this.#add(source, width, height, 1280, photoId);
  }

  #add(source, w, h, maxSide, photoId) {
    const scale = Math.min(1, maxSide / Math.max(w, h));
    const width = Math.round(w * scale);
    const height = Math.round(h * scale);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, width, height);
    const { buffer } = ctx.getImageData(0, 0, width, height).data;
    this.queue.push({ type: 'read', id: photoId, run: this.run, width, height, buffer });
    this.#dispatch();
  }

  #dispatch() {
    if (!this.combining && !this.done && this.fresh > 0 && this.idle.length > 0 && this.pool.length >= MIN_VIEWS) {
      const pool = this.pool.slice();
      this.fresh = 0;
      this.combining = { run: this.run, pool };
      this.idle.pop().postMessage({ type: 'combine', id: this.run, readings: pool.map((p) => p.reading) });
    }
    while (this.idle.length > 0 && this.queue.length > 0) {
      const job = this.queue.shift();
      this.idle.pop().postMessage(job, [job.buffer]);
    }
  }

  #receive(worker, msg) {
    this.idle.push(worker);
    if (msg.type === 'combined') this.#combined(msg);
    else if (msg.run === this.run) {
      const { reading, id: photoId, width, height, buffer } = msg;
      if (photoId !== null) this.reading--;
      if (reading && !this.done) {
        this.pool.push({ reading, frame: { width, height, buffer }, pinned: photoId !== null });
        this.fresh++;
      }
      this.onRead({ reading, photoId });
    }
    this.#dispatch();
  }

  #combined({ id, result }) {
    const job = this.combining;
    if (!job || id !== this.run || job.run !== id) {
      if (job?.run === id) this.combining = null;
      return;
    }
    this.combining = null;
    const { pool } = job;
    const same = this.result && result.stickers.every((c, i) => c === this.result.stickers[i]);
    this.agreed = result.sure && same && this.result.sure ? this.agreed + 1 : 0;
    this.result = result;
    this.frames = pool.map((p) => p.frame);
    this.onProgress(result);

    // Live frames arrive in long similar runs, so a certain result must also survive further frames
    const live = pool.some((p) => !p.pinned);
    if (result.sure && (!live || this.agreed >= 1)) {
      this.finish();
      return;
    }

    // Of the live frames showing the cube held the same way, keep the clearest. Frames showing one,
    // two or three sides are kept separately: the slanted ones reveal how the sides connect.
    const kept = {};
    const drop = new Set();
    pool
      .map((p, i) => ({ p, held: `${result.held[i]}/${Object.keys(p.reading.faces).length}` }))
      .filter(({ p }) => !p.pinned)
      .sort((a, b) => b.p.reading.score - a.p.reading.score)
      .forEach(({ p, held }) => {
        kept[held] = (kept[held] || 0) + 1;
        if (kept[held] > PER_POSE) drop.add(p);
      });
    this.pool = this.pool.filter((p) => !drop.has(p));
  }

  /** Report the best cube found so far, certain or not. */
  finish() {
    if (!this.result) return;
    this.done = true;
    this.queue = this.queue.filter((j) => j.id !== null);
    this.onDone(this.result, this.frames);
  }
}

/** Solve the perspective map that takes the unit square's points `from` to `to` (4 pairs). */
function homography(from, to) {
  const M = [];
  from.forEach(([x, y], i) => {
    const [u, v] = to[i];
    M.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  });
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const k = M[r][c] / M[c][c];
      for (let j = c; j < 9; j++) M[r][j] -= k * M[c][j];
    }
  }
  const a = M.map((r, i) => r[8] / r[i]);
  return (x, y) => {
    const z = a[6] * x + a[7] * y + 1;
    return [(a[0] * x + a[1] * y + a[2]) / z, (a[3] * x + a[4] * y + a[5]) / z];
  };
}

/** Straightened picture of one side, as if photographed squarely; points are its 9 sticker centres. */
export function straightenSide(frame, points, size = 300) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const src = new Uint8ClampedArray(frame.buffer);
  const out = ctx.createImageData(size, size);
  const corners = [0, 2, 8, 6];
  const map = homography(
    corners.map((k) => [((k % 3) + 0.5) / 3, (((k / 3) | 0) + 0.5) / 3]),
    corners.map((k) => [points[k].x * frame.width, points[k].y * frame.height])
  );
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [u, v] = map((x + 0.5) / size, (y + 0.5) / size);
      const xi = Math.max(0, Math.min(frame.width - 1, Math.round(u)));
      const yi = Math.max(0, Math.min(frame.height - 1, Math.round(v)));
      const s = (yi * frame.width + xi) * 4;
      const o = (y * size + x) * 4;
      for (let c = 0; c < 3; c++) out.data[o + c] = src[s + c];
      out.data[o + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
  return canvas;
}
