/**
 * sweep-scan.js — Scan a cube while it is moving.
 *
 *  1. SweepRecorder records every camera frame and never waits for detection: frames are queued to
 *     background workers (sweep-worker.js).
 *  2. SweepCollector merges all sightings of a face, in any order and at any turn. Combining several
 *     frames removes glare and motion blur that would spoil a single photo.
 *  3. decodeSweep turns the six merged faces into a legal cube. The scan ends by itself only when
 *     that cube matches the measured colours cleanly.
 */

import { DEFAULT_RGB_PALETTE, rgbToHsv, rgbToLab } from './color.js';
import { PHOTO_FACES, TURN_CW, analyzeSixFacePhotos, minCostBalancedAssignment } from './photo-processor.js';
import { DEFAULT_FACE_COLOR } from './cube.js';

const MIN_STICKERS = 7; // stickers individually found for a frame to count
const MIN_SIGHTINGS = 3; // frames needed before a face counts as seen
const KEEP_BEST = 9; // frames merged per face
const SAME_FACE = 11; // average colour difference (Lab) below which two sightings match
const CENTER_CLASH = 7; // centres closer than this are the same colour
const MAX_CANDIDATES = 3;

const toLinear = (v) => (v / 255) ** 2.2;
const toSrgb = (v) => 255 * Math.min(1, v) ** (1 / 2.2);
const labDiff = (p, q) => Math.hypot((p[0] - q[0]) * 0.4, p[1] - q[1], p[2] - q[2]);
const median = (vals) => vals.sort((a, b) => a - b)[vals.length >> 1];
const turn = (list) => TURN_CW.map((p) => list[p]);

/** Re-light a face to match another one. The limit keeps red and orange faces distinct. */
function matchLight(rgbs, target) {
  const gains = [0, 1, 2].map((ch) => {
    const ratios = rgbs.map((c, i) => toLinear(target[i][ch] + 4) / toLinear(c[ch] + 4));
    return Math.max(0.7, Math.min(1.4, median(ratios)));
  });
  return rgbs.map((c) => c.map((v, ch) => toSrgb(toLinear(v) * gains[ch])));
}

/** Best quarter turn of `rgbs` onto `target`: { diff, rgbs }. */
function alignFace(rgbs, target) {
  const goal = target.map((c) => rgbToLab(...c));
  let best = { diff: Infinity };
  let cur = rgbs;
  for (let k = 0; k < 4; k++) {
    const lit = matchLight(cur, target);
    const d = lit.map((c, i) => labDiff(rgbToLab(...c), goal[i]));
    const diff = d.reduce((a, v) => a + Math.min(v, 40), 0) / 9;
    if (diff < best.diff) best = { diff, rgbs: lit };
    cur = turn(cur);
  }
  return best;
}

export class SweepCollector {
  constructor() {
    this.groups = [];
    this.last = null;
  }

  /** Add one frame, in recording order. seen = { grid, patches } or null; returns true if it was used. */
  add(seen, frame) {
    const prev = this.last;
    this.last = seen;
    if (!seen || seen.grid.matched < MIN_STICKERS) return false;
    const { grid, patches } = seen;

    // Slow, evenly coloured, completely visible sightings are the most trustworthy
    const move = prev ? Math.min(1, Math.hypot(grid.cx - prev.grid.cx, grid.cy - prev.grid.cy) / (grid.size / 3)) : 1;
    const spread = patches.reduce((a, p) => a + Math.min(60, p.spread), 0) / 9;
    const quality = grid.matched - move * 2 - spread / 12;

    const rgbs = patches.map((p) => p.rgb);
    let group = null;
    let hit = { diff: SAME_FACE };
    for (const g of this.groups) {
      const a = alignFace(rgbs, g.merged);
      if (a.diff < hit.diff) {
        hit = a;
        group = g;
      }
    }
    if (!group) {
      group = { count: 0, best: null, kept: [], merged: rgbs };
      this.groups.push(group);
    }
    group.count++;
    if (!group.best || quality > group.best.quality) {
      // The displayed photo sets the orientation and lighting that everything else is matched to
      group.best = { quality, grid, frame, rgbs };
    }
    group.kept.push({ quality, rgbs });
    group.kept.sort((a, b) => b.quality - a.quality);
    group.kept.length = Math.min(group.kept.length, KEEP_BEST);
    const lit = group.kept.map((k) => alignFace(k.rgbs, group.best.rgbs).rgbs);
    group.merged = group.best.rgbs.map((_, i) => [0, 1, 2].map((ch) => median(lit.map((f) => f[i][ch]))));
    return true;
  }

  /** Faces seen often enough, best supported first. */
  faces() {
    return this.groups.filter((g) => g.count >= MIN_SIGHTINGS).sort((a, b) => b.count - a.count);
  }

  /** Seen faces whose centre colours differ, for showing progress. */
  distinctFaces() {
    const out = [];
    for (const g of this.faces()) {
      const c = rgbToLab(...g.merged[4]);
      if (out.every((o) => labDiff(c, rgbToLab(...o.merged[4])) >= CENTER_CLASH)) out.push(g);
    }
    return out;
  }

  /**
   * Likeliest choices of six faces, best first: [{ groups: { F: group, ... }, samples: { F: patches, ... } }].
   * Stray detections and a face that was split in two are left out because the centres must be six
   * different cube colours.
   */
  candidates() {
    const pool = this.faces().slice(0, 9);
    if (pool.length < 6) return [];
    const centers = pool.map((g) => rgbToLab(...g.merged[4]));
    const refs = PHOTO_FACES.map((f) => rgbToLab(...DEFAULT_RGB_PALETTE[DEFAULT_FACE_COLOR[f]]));
    const table = centers.map((c) => refs.map((r) => labDiff(c, r)));
    const out = [];
    for (let mask = 0; mask < 1 << pool.length; mask++) {
      const pick = pool.map((_, i) => i).filter((i) => mask & (1 << i));
      if (pick.length !== 6) continue;
      let clash = false;
      for (const i of pick) for (const j of pick) if (i < j && labDiff(centers[i], centers[j]) < CENTER_CLASH) clash = true;
      if (clash) continue;
      const { assignment, totalCost } = minCostBalancedAssignment(pick.map((i) => table[i]), 1);
      const support = pick.reduce((a, i) => a + Math.min(12, pool[i].count), 0);
      out.push({ cost: totalCost - support, pick, assignment });
    }
    out.sort((a, b) => a.cost - b.cost);
    return out.slice(0, MAX_CANDIDATES).map(({ pick, assignment }) => {
      const groups = {};
      const samples = {};
      pick.forEach((i, k) => {
        const face = PHOTO_FACES[assignment[k]];
        groups[face] = pool[i];
        samples[face] = pool[i].merged.map((rgb) => ({ rgb, lab: rgbToLab(...rgb), hsv: rgbToHsv(...rgb), spread: 0 }));
      });
      return { groups, samples };
    });
  }
}

/** Decode each candidate's samples; returns { index, clean, error } for the best one. */
export function decodeSweep(sampleMaps) {
  let best = null;
  sampleMaps.forEach((samples, index) => {
    if (best?.clean) return;
    const res = analyzeSixFacePhotos(samples);
    const clean = res.quality === 'good' && res.autoRepairs.length <= 2 && res.meanError < 9;
    if (!best || clean || res.meanError < best.error) best = { index, clean, error: res.meanError };
  });
  return best;
}

const MAX_QUEUE = 90; // recorded frames waiting for a worker (about 1.2 MB each)

/**
 * Drives the scan. Callbacks:
 *   onFrame(seen, collector)  a frame was read (seen is null when no face was visible)
 *   onDone(candidate)         six faces decoded; candidate as returned by SweepCollector.candidates()
 */
export class SweepRecorder {
  constructor({ onFrame, onDone }) {
    this.onFrame = onFrame;
    this.onDone = onDone;
    const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2));
    this.workers = Array.from({ length: n }, () => {
      const w = new Worker(new URL('./sweep-worker.js', import.meta.url), { type: 'module' });
      w.onmessage = ({ data }) => this.#receive(w, data);
      w.onerror = (e) => console.error('Scan worker failed:', e.message || e);
      return w;
    });
    this.run = 0;
    this.idle = [...this.workers];
    this.canvas = document.createElement('canvas');
    this.reset();
  }

  /** Forget everything seen so far and start over. */
  reset() {
    this.collector = new SweepCollector();
    this.queue = [];
    this.results = new Map();
    this.base = this.nextSeq ?? 0; // results of frames recorded before this are ignored
    this.nextSeq = this.base;
    this.nextAdd = this.base;
    this.run++;
    this.pending = null;
    this.checked = 0;
    this.finishing = false;
    this.done = false;
  }

  /** Record the current video frame. */
  record(video) {
    if (this.done || this.finishing || this.queue.length >= MAX_QUEUE) return;
    const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.round(video.videoWidth * scale);
    const height = Math.round(video.videoHeight * scale);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, 0, 0, width, height);
    const { buffer } = ctx.getImageData(0, 0, width, height).data;
    this.queue.push({ type: 'frame', seq: this.nextSeq++, width, height, buffer });
    this.#dispatch();
  }

  /** Stop recording and use the best cube found so far, even if it is uncertain. */
  finish() {
    this.finishing = true;
    this.#check();
  }

  #dispatch() {
    while (this.idle.length > 0) {
      const next = this.pending && !this.pending.sent ? this.pending : this.queue.shift();
      if (!next) return;
      const worker = this.idle.pop();
      if (next === this.pending) {
        next.sent = true;
        worker.postMessage({ type: 'decode', id: next.id, candidates: next.candidates.map((c) => c.samples) });
      } else {
        worker.postMessage(next, [next.buffer]);
      }
    }
  }

  #receive(worker, msg) {
    this.idle.push(worker);
    if (msg.type === 'decoded') this.#decoded(msg);
    else if (msg.seq >= this.base) {
      this.results.set(msg.seq, msg);
      // Workers finish out of order; the collector needs frames in sequence
      while (this.results.has(this.nextAdd)) {
        const r = this.results.get(this.nextAdd);
        this.results.delete(this.nextAdd++);
        if (this.done) continue;
        this.collector.add(r.seen, r.seen && { width: r.width, height: r.height, buffer: r.buffer });
        this.onFrame(r.seen, this.collector);
      }
      this.#check();
    }
    this.#dispatch();
  }

  /** Try to decode once six faces are in, and again whenever a few more frames have arrived. */
  #check() {
    if (this.done || this.pending) return;
    const drained = this.nextAdd === this.nextSeq;
    if (this.finishing ? !drained : this.nextAdd < this.checked + 6) return;
    const candidates = this.collector.candidates();
    if (candidates.length === 0) {
      this.finishing = false; // not enough faces yet: carry on recording
      return;
    }
    this.checked = this.nextAdd;
    this.pending = { id: this.run, candidates, final: this.finishing };
    this.#dispatch();
  }

  #decoded({ id, result }) {
    if (id !== this.run || !this.pending) return;
    const { candidates, final } = this.pending;
    this.pending = null;
    if (result.clean || final) {
      this.done = true;
      this.queue = [];
      this.onDone(candidates[result.index]);
    } else {
      this.#check();
    }
  }
}
