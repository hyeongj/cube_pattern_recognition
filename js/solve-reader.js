/**
 * solve-reader.js — Reads the cube in every frame of a solve, live while it is being recorded or
 * from a video file, and hands the readings to the move tracker (move-tracker.js).
 */

import { StartFinder } from './move-tracker.js';

const READ_SIZE = 1280; // longest side of the picture that is analysed
const LIVE_BACKLOG = 2; // live frames allowed to wait; further ones are skipped so nothing lags
const FILE_BACKLOG = 16;
const MIN_SPACING_MS = 38; // about 25 readings a second is plenty

export class SolveReader {
  /**
   * onReading({ t, reading })  a frame was read; reading is null when no cube was found
   * onStart(finder)            the search for the scramble made progress (see StartFinder)
   */
  constructor({ onReading = () => {}, onStart = () => {} } = {}) {
    Object.assign(this, { onReading, onStart });
    const n = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 2));
    this.size = n;
    this.idle = Array.from({ length: n }, () => {
      const w = new Worker(new URL('./sweep-worker.js', import.meta.url), { type: 'module' });
      w.onmessage = ({ data }) => this.#receive(w, data);
      w.onerror = (e) => {
        console.error('Analysis worker failed:', e.message || e);
        this.idle.push(w);
        this.answers.get(w)?.(null);
        this.answers.delete(w);
        this.#settle(null);
        this.#dispatch();
      };
      return w;
    });
    this.answers = new Map(); // worker → who waits for its outcome (see #combine)
    this.canvas = document.createElement('canvas');
    this.run = 0;
    this.collecting = false;
    this.reset();
  }

  /** Forget all frames. With collecting on, readings are kept for finish(). */
  reset(collecting = false) {
    this.run++;
    this.collecting = collecting;
    this.queue?.forEach((job) => job.resolve?.(null));
    this.queue = [];
    this.frames = []; // { t, reading } of frames with a cube
    this.count = 0; // frames read
    this.skipped = 0; // frames that arrived while the workers were busy
    this.finder = new StartFinder();
    this.combining = false;
    this.lastT = -Infinity;
    this.waiters = [];
    this.#settle(null);
  }

  get busy() {
    return this.idle.length < this.size || this.queue.length > 0;
  }

  /** Read the picture a video is showing now; false when it was skipped. */
  addFrame(video, t, backlog = LIVE_BACKLOG) {
    if (t - this.lastT < MIN_SPACING_MS || !video.videoWidth) return false;
    if (this.queue.length >= backlog) {
      this.skipped++;
      return false;
    }
    this.lastT = t;
    const scale = Math.min(1, READ_SIZE / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.round(video.videoWidth * scale);
    const height = Math.round(video.videoHeight * scale);
    if (this.canvas.width !== width || this.canvas.height !== height) Object.assign(this.canvas, { width, height });
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, 0, 0, width, height);
    const { buffer } = ctx.getImageData(0, 0, width, height).data;
    this.queue.push({ type: 'read', closeUp: true, id: t, run: this.run, width, height, buffer });
    this.#dispatch();
    return true;
  }

  #dispatch() {
    if (this.collecting && !this.combining && this.idle.length > 0) {
      const readings = this.finder.nextViews();
      if (readings) {
        this.combining = true;
        this.idle.pop().postMessage({ type: 'combine', id: this.run, readings });
      }
    }
    while (this.idle.length > 0 && this.queue.length > 0) {
      const { resolve, ...job } = this.queue.shift();
      const worker = this.idle.pop();
      if (resolve) this.answers.set(worker, resolve);
      worker.postMessage(job, job.buffer ? [job.buffer] : []);
    }
    if (!this.busy) this.waiters.splice(0).forEach((resolve) => resolve());
  }

  #receive(worker, msg) {
    this.idle.push(worker);
    if (msg.type === 'tracked') {
      if (msg.id === this.run) this.#settle(msg.result);
    } else if (this.answers.has(worker)) {
      this.answers.get(worker)(msg.id === this.run ? msg.result : null);
      this.answers.delete(worker);
    } else if (msg.type === 'combined') {
      if (msg.id === this.run) {
        this.combining = false;
        this.finder.update(msg.result);
        this.onStart(this.finder);
      }
    } else if (msg.run === this.run) {
      const { id: t, reading } = msg;
      this.count++;
      if (reading && this.collecting) {
        this.frames.push({ t, reading });
        this.finder.add(t, reading);
      }
      this.onReading({ t, reading });
    }
    this.#dispatch();
  }

  /** Combine views on the next free worker; null when the recording was discarded meanwhile. */
  #combine(readings) {
    return new Promise((resolve) => {
      this.queue.push({ type: 'combine', id: this.run, readings, resolve });
      this.#dispatch();
    });
  }

  #settle(result) {
    this.tracked?.(result);
    this.tracked = null;
  }

  /** Wait for the remaining frames, then work out the moves (see trackSolve; null if cancelled). */
  async finish({ endsSolved }) {
    const { run } = this;
    if (this.busy) await new Promise((resolve) => this.waiters.push(resolve));
    if (run !== this.run) return null;
    this.finder.active = false;
    this.frames.sort((a, b) => a.t - b.t);
    if (!this.finder.start) {
      const openings = StartFinder.openings(this.frames);
      const results = await Promise.all(openings.map((pool) => this.#combine(pool.map((p) => p.reading))));
      if (run !== this.run) return null;
      this.finder.start = StartFinder.settle(openings, results);
    }
    return new Promise((resolve) => {
      this.tracked = resolve;
      this.idle.pop().postMessage({ type: 'track', id: run, frames: this.frames, options: { start: this.finder.start, endsSolved } });
    });
  }

  /** Read a whole video file by playing it out of sight, pausing whenever the workers fall behind. */
  async readFile(url, onProgress) {
    this.reset(true);
    const { run } = this;
    const video = document.createElement('video');
    Object.assign(video, { muted: true, playsInline: true, preload: 'auto', src: url });
    await new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error('This video could not be opened. Try an MP4 or WebM file.'));
    });
    video.playbackRate = 2;
    await new Promise((resolve, reject) => {
      const onFrame = (_, { mediaTime }) => {
        if (run !== this.run) {
          video.pause();
          resolve();
          return;
        }
        this.addFrame(video, Math.round(mediaTime * 1000), Infinity);
        if (Number.isFinite(video.duration)) onProgress(mediaTime / video.duration, mediaTime);
        else onProgress(null, mediaTime);
        if (this.queue.length > FILE_BACKLOG) {
          video.pause();
          const resume = () => (this.queue.length > FILE_BACKLOG / 4 ? setTimeout(resume, 15) : video.ended || video.play().catch(reject));
          resume();
        }
        video.requestVideoFrameCallback(onFrame);
      };
      video.requestVideoFrameCallback(onFrame);
      video.onended = resolve;
      video.onerror = () => reject(new Error('The video stopped being readable part-way through.'));
      video.play().catch(reject);
    });
    video.removeAttribute('src');
    video.load();
  }
}
