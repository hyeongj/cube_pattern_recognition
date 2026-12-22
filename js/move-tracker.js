/**
 * move-tracker.js — Works out which turns were made in a recording of a solve.
 *
 * Input is one reading (cube-pose.js) per video frame, from any angle. Rather than deciding on each
 * frame or each pause separately, this searches for the one sequence of legal turns that explains
 * the whole recording. Between two frames nothing may have happened, or one or more turns; turning
 * the whole cube in the hands costs nothing and is never mistaken for a move. Misread frames
 * (mid-turn blur, fingers) have limited influence.
 *
 * The search is anchored on a known cube: the scramble, when all sides were shown first, and/or the
 * solved cube at the end. With both, the searches from either end meet, which also bridges a
 * stretch where the cube could not be seen.
 *
 * Cube states are arrays of 54 colour classes 0-5 (U,R,F,D,L,B centre order), so whole-cube
 * rotations do not change them.
 */

import { DEFAULT_RGB_PALETTE, rgbToLab } from './color.js';
import { SOLVER_FACES, linToLab } from './color-solver.js';
import { ALL_FACE_MOVES, DEFAULT_FACE_COLOR, MOVE_PERMS } from './cube.js';
import { MAPS, dist2, toSightings, weightedMedian } from './multi-view.js';

const COST_CAP = 45 * 45; // most a single sticker can contradict
const UNLIKE = 20 * 20; // squared distance from every class at which a sample loses half its weight
const FIRST_LENIENCY = 2.5; // before the lighting is known, colours may be this much further off
const FRAME_CAP = 8000; // most a single frame can contradict
const MOVE_COST = 3000; // evidence needed to believe in a turn
const BEAM = 120;
const PAIR_BEAM = 24; // states from which two turns between frames are considered
const TRIPLE_BEAM = 2;
const TRIPLE_GAP_MS = 250; // three turns at once need at least this long without a readable frame
const ROUNDS = 3;
const FITS = 2500; // a frame contradicting a state by less than this supports it
const CLASH = 5000; // views contradicting each other by this much show a cube that is being turned
const MAX_CLASHES = 4;
const MAX_START_VIEWS = 60; // still not certain after this many different views: the scramble was not shown
const MOMENT_MS = 400; // one view is kept of every stretch this long
const OPENINGS_MS = [6000, 7000, 8000, 10000, 12000, 15000];
const MIN_AGREEING = 0.8; // share of the views that must fit together; with turns in between, fewer do
const POOR_ERROR = 12; // average colour error that shows views of different cubes
const LOST_WINDOW = 12; // frames; when most of these contradict the path, the cube has been lost
const LOOK_MS = 500; // the cube should be readable at least once in every stretch this long...
const MIN_FOLLOWED = 0.5; // ...in this share of the solve, or its turns are not told
const MERGE_MS = 260; // R R this close together is one R2

const SOLVED = Uint8Array.from({ length: 54 }, (_, i) => (i / 9) | 0);

// ---------------------------------------------------------------------------
// Turn sequences as sticker permutations: next[i] = state[perm[i]]
// ---------------------------------------------------------------------------
const AXIS = { U: 0, D: 0, R: 1, L: 1, F: 2, B: 2 };
const compose = (first, then) => Uint8Array.from(then, (i) => first[i]);
const single = ALL_FACE_MOVES.map((m) => ({ moves: [m], perm: Uint8Array.from(MOVE_PERMS[m]) }));
/** Append one turn; opposite sides commute, so only one order of them is kept. */
const extend = (list) =>
  list.flatMap((a) =>
    single.flatMap((b) => {
      const [p, q] = [a.moves.at(-1)[0], b.moves[0][0]];
      if (p === q || (AXIS[p] === AXIS[q] && p > q)) return [];
      return [{ moves: [...a.moves, b.moves[0]], perm: compose(a.perm, b.perm) }];
    })
  );
const pairs = extend(single);
let triples = null;
const STAY = { moves: [], perm: Uint8Array.from({ length: 54 }, (_, i) => i) };
const BY_LENGTH = [[STAY], single, pairs];
const sequences = (n) => (n < 3 ? BY_LENGTH[n] : (triples ??= extend(pairs)));

const undo = (m) => (m.endsWith('2') ? m : m.endsWith("'") ? m[0] : `${m}'`);
const undoAll = (moves) => moves.map(undo).reverse();
const permute = (state, perm) => Uint8Array.from(perm, (i) => state[i]);
const keyOf = (state) => String.fromCharCode(...state);

// ---------------------------------------------------------------------------
// Evidence: how much each frame contradicts a cube state
// ---------------------------------------------------------------------------

/**
 * Cost tables of one frame: for each plausible way the cube was held, the cube stickers seen and
 * what each colour would cost there. Centres settle the holding, whatever the cube's state.
 */
function frameEvidence(sightings, labs, centroids, leniency) {
  const cap = COST_CAP * leniency;
  const rows = sightings.map((s, k) => {
    const d = centroids.map((q) => dist2(labs[k], q));
    const low = Math.min(...d);
    const w = s.w / (1 + (low / (UNLIKE * leniency)) ** 2) / leniency;
    return d.map((v) => w * (Math.min(cap, v) - Math.min(cap, low)));
  });
  const holds = MAPS.map((map) => {
    let base = 0;
    sightings.forEach((s, k) => {
      if (map[s.i] % 9 === 4) base += rows[k][(map[s.i] / 9) | 0] * 2;
    });
    return { map, base };
  });
  const low = Math.min(...holds.map((h) => h.base));
  const free = sightings.map((_, k) => k).filter((k) => sightings[k].i % 9 !== 4);
  const table = Float32Array.from(free.flatMap((k) => rows[k]));
  return holds
    .filter((h) => h.base < low + 1500)
    .map(({ map, base }) => ({ base, map, at: Uint8Array.from(free, (k) => map[sightings[k].i]), table }));
}

/** Contradiction between a frame and the state reached by applying perm. */
function contradiction(evidence, state, perm) {
  let best = FRAME_CAP;
  for (const { base, at, table } of evidence) {
    let sum = base;
    for (let k = 0, o = 0; k < at.length && sum < best; k++, o += 6) sum += table[o + state[perm[at[k]]]];
    if (sum < best) best = sum;
  }
  return best;
}

function holdOf(evidence, state) {
  let best = null;
  let low = Infinity;
  for (const h of evidence) {
    let sum = h.base;
    for (let k = 0; k < h.at.length; k++) sum += h.table[k * 6 + state[h.at[k]]];
    if (sum < low) [best, low] = [h, sum];
  }
  return { map: best.map, cost: low };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/**
 * Follow the cube through the frames in the given order (indices into evidence).
 * @returns per visited frame the surviving nodes { state, score, moves, parent }, best first.
 *   Going backwards in time, moves lead from the later state to the earlier one.
 */
function follow(evidence, times, order, start) {
  let beam = [{ state: start, score: 0, moves: [], parent: null }];
  const layers = [];
  order.forEach((f, n) => {
    const ev = evidence[f];
    const gap = n > 0 ? Math.abs(times[f] - times[order[n - 1]]) : 0;
    const found = [];
    let worst = Infinity; // score of the last candidate that could still make it into the beam
    const tryAll = (nodes, list, cost) => {
      for (const node of nodes) {
        if (node.score + cost > worst) break;
        for (const seq of list) {
          const score = node.score + cost + contradiction(ev, node.state, seq.perm);
          if (score <= worst) found.push({ score, node, seq });
        }
      }
      if (found.length > BEAM * 6) {
        found.sort((a, b) => a.score - b.score);
        found.length = BEAM * 3;
        worst = found.at(-1).score;
      }
    };
    tryAll(beam, sequences(0), 0);
    tryAll(beam, sequences(1), MOVE_COST);
    tryAll(beam.slice(0, PAIR_BEAM), sequences(2), MOVE_COST * 2);
    if (gap >= TRIPLE_GAP_MS) tryAll(beam.slice(0, TRIPLE_BEAM), sequences(3), MOVE_COST * 3);
    found.sort((a, b) => a.score - b.score);
    const seen = new Set();
    beam = [];
    for (const { score, node, seq } of found) {
      const state = seq.moves.length ? permute(node.state, seq.perm) : node.state;
      const key = keyOf(state);
      if (seen.has(key)) continue;
      seen.add(key);
      beam.push({ state, key, score, moves: seq.moves, parent: node });
      if (beam.length >= BEAM) break;
    }
    layers.push(beam);
  });
  return layers;
}

/** Moves made just before each visited frame, following parents from a node. */
function trace(node) {
  const out = [];
  for (let n = node; n.parent; n = n.parent) out.push(n.moves);
  return out.reverse();
}

/**
 * Join a forward and a backward search. Between frames t and t+1 the forward state must turn into
 * the backward one, directly or by a few turns nobody saw.
 */
function join(fwd, bwd) {
  const T = fwd.length;
  // bwd[k] belongs to frame T-1-k
  const back = (t) => bwd[T - 1 - t];
  let best = null;
  const offer = (t, a, b, moves, extra) => {
    const score = a.score + b.score + extra;
    if (!best || score < best.score) best = { score, t, a, b, moves };
  };
  for (let t = 0; t < T - 1; t++) {
    const known = new Map(back(t + 1).map((n) => [n.key, n]));
    for (const a of fwd[t]) {
      const b = known.get(a.key);
      if (b) offer(t, a, b, [], 0);
    }
  }
  const bound = Array.from({ length: T - 1 }, (_, t) => [fwd[t][0].score + back(t + 1)[0].score, t]).sort((x, y) => x[0] - y[0]);
  const bridge = (spots, width, reach) => {
    for (const [low, t] of bound.slice(0, spots)) {
      if (best && low + MOVE_COST >= best.score) break;
      const halves = Array.from({ length: reach + 1 }, (_, n) => sequences(n)).flat();
      const from = new Map();
      for (const a of fwd[t].slice(0, width)) {
        for (const seq of halves) {
          const key = keyOf(permute(a.state, seq.perm));
          const cost = a.score + seq.moves.length * MOVE_COST;
          if (!(from.get(key)?.cost <= cost)) from.set(key, { a, seq, cost });
        }
      }
      for (const b of back(t + 1).slice(0, width)) {
        for (const seq of halves) {
          const hit = from.get(keyOf(permute(b.state, seq.perm)));
          if (hit) {
            const moves = [...hit.seq.moves, ...undoAll(seq.moves)];
            offer(t, hit.a, b, moves, moves.length * MOVE_COST);
          }
        }
      }
    }
  };
  bridge(40, 4, 2);
  if (!best) bridge(3, 1, 3);
  return best;
}

/** Turn a joined search into the moves before every frame. */
function pathOf({ t, a, b, moves }, T) {
  const path = [...trace(a), moves];
  // The backward trace lists, for frame T-1 down to t+1, how to get from the later state to the earlier
  const back = trace(b); // back[k]: moves from frame T-k to frame T-1-k
  for (let f = t + 2; f < T; f++) path.push(undoAll(back[T - f]));
  return path;
}

// ---------------------------------------------------------------------------
// Lighting
// ---------------------------------------------------------------------------

/** Learn the cube's colours and each frame's lighting from the states found so far. */
function learnColors(sightings, evidence, states, gains, centroids) {
  const holds = evidence.map((ev, f) => states[f] && holdOf(ev, states[f]));
  const good = holds.map((h) => h !== null && h.cost < FRAME_CAP);
  const classOf = (f, s) => states[f][holds[f].map[s.i]];
  const mean = SOLVER_FACES.map((_, c) => {
    const members = [];
    sightings.forEach((list, f) => good[f] && list.forEach((s) => classOf(f, s) === c && members.push([s, gains[f][s.side]])));
    if (members.length < 5) return null;
    return [0, 1, 2].map((ch) => weightedMedian(members.map(([s, g]) => [s.lin[ch] / g[ch], s.w])));
  });
  const newGains = sightings.map((list, f) => {
    if (!good[f]) return gains[f];
    const near = list
      .map((s) => ({ s, m: mean[classOf(f, s)], lab: linToLab(s.lin.map((v, ch) => v / gains[f][s.side][ch])) }))
      .filter(({ s, m, lab }) => m && dist2(lab, centroids[classOf(f, s)]) < COST_CAP * FIRST_LENIENCY);
    const fit = (items, ch, prior, strength) => {
      let num = 0;
      let den = 0;
      for (const { s, m } of items) {
        num += s.w * s.lin[ch] * m[ch];
        den += s.w * m[ch] * m[ch];
      }
      return den > 0 ? Math.max(0.25, Math.min(3, ((num / den) * items.length + prior * strength) / (items.length + strength))) : prior;
    };
    const whole = [0, 1, 2].map((ch) => fit(near, ch, 1, 1));
    return [0, 1, 2].map((side) => whole.map((g, ch) => fit(near.filter(({ s }) => s.side === side), ch, g, 1.5)));
  });
  return { gains: newGains, centroids: centroids.map((q, c) => (mean[c] ? linToLab(mean[c]) : q)) };
}

// ---------------------------------------------------------------------------
// Anchors
// ---------------------------------------------------------------------------

/**
 * Recognises the scramble while it is being shown at the start of a recording. Add readings as they
 * arrive, combine nextViews() with combineViews() (slow, so it can run elsewhere) and pass the
 * outcome to update().
 */
export class StartFinder {
  constructor() {
    this.pool = []; // { t, reading }: the clearest reading of every moment
    this.fresh = 0;
    this.last = null;
    this.clashes = 0;
    this.start = null; // { stickers, t, mirrored } once certain; the cube looked like this from t on
    this.active = true;
  }

  add(t, reading) {
    if (!this.active) return;
    const moment = Math.floor(t / MOMENT_MS);
    const k = this.pool.findIndex((p) => Math.floor(p.t / MOMENT_MS) === moment);
    if (k < 0) {
      this.pool.push({ t, reading });
      this.fresh++;
    } else if (reading.score > this.pool[k].reading.score) this.pool[k] = { t, reading };
  }

  /** The readings to combine next, or null while there is nothing new worth the effort. */
  nextViews() {
    if (!this.active || this.pool.length < 4 || this.fresh === 0) return null;
    this.fresh = 0;
    this.sent = this.pool.slice();
    return this.sent.map((p) => p.reading);
  }

  update(result) {
    const { sent, last } = this;
    if (agree(result, last)) {
      this.start = toStart(result, sent);
      this.active = false;
      return;
    }
    this.last = result;
    // A cube being shown fits together; once turns begin, frames stop agreeing with each other
    if (result.margin < -CLASH || result.error > POOR_ERROR || !fitsTogether(result)) this.clashes++;
    if (this.clashes === MAX_CLASHES || this.pool.length > MAX_START_VIEWS) this.active = false;
  }

  /**
   * For a second look once the recording is over: the opening of the recording cut off at several
   * points, as one of them ends before the first turn. Combine each and pass all outcomes to settle().
   */
  static openings(frames) {
    if (frames.length === 0) return [];
    const from = frames[0].t;
    return OPENINGS_MS.flatMap((ms, n) => {
      const until = from + ms;
      if (n > 0 && frames.at(-1).t < from + OPENINGS_MS[n - 1]) return [];
      const finder = new StartFinder();
      for (const { t, reading } of frames) if (t <= until) finder.add(t, reading);
      return finder.pool.length < 4 ? [] : [finder.pool];
    });
  }

  /** The scramble that at least two openings are certain about, or null when none or several are. */
  static settle(openings, results) {
    const sure = results.map((result, n) => ({ result, pool: openings[n] })).filter(({ result }) => certain(result));
    if (sure.length < 2 || !sure.every(({ result }) => agree(result, sure[0].result))) return null;
    return toStart(sure[0].result, sure[0].pool);
  }
}

const fitsTogether = (r) => r.used.filter(Boolean).length >= MIN_AGREEING * r.used.length;
const certain = (r) => Boolean(r?.sure && fitsTogether(r));
const agree = (a, b) => Boolean(certain(a) && certain(b) && a.mirrored === b.mirrored && a.stickers.every((c, i) => c === b.stickers[i]));
const toStart = ({ stickers, used, mirrored }, pool) => ({ stickers, mirrored, t: Math.min(...pool.filter((_, i) => used[i]).map((p) => p.t)) });

const CLASS_OF = Object.fromEntries(SOLVER_FACES.map((f, c) => [DEFAULT_FACE_COLOR[f], c]));
const toClasses = (stickers) => Uint8Array.from(stickers, (c) => CLASS_OF[c]);
const toStickers = (state) => Array.from(state, (c) => DEFAULT_FACE_COLOR[SOLVER_FACES[c]]);

/** Last frame of the last moment the cube looked solved from two or more sides, or -1. */
function findSolvedEnd(evidence, sightings) {
  let run = 0;
  for (let f = evidence.length - 1; f >= 0; f--) {
    const sides = new Set(sightings[f].map((s) => s.side)).size;
    const fits = sides >= 2 && contradiction(evidence[f], SOLVED, STAY.perm) < FITS;
    run = fits ? run + 1 : 0;
    if (run === 2) return f + 1;
  }
  return -1;
}

// ---------------------------------------------------------------------------

/**
 * @param frames [{ t, reading }] in order; t in ms; frames without a cube left out
 * @param options.start       StartFinder's start, or null when the scramble is unknown
 * @param options.endsSolved  the recording ends with the solved cube
 * @returns { steps: [{ move, startMs, endMs, confidence, seen }], startStickers, endStickers,
 *   anchors: { start, end }, startMs, endMs, lostStart, lostEnd, explained, followed } or { error }.
 *   With error 'turns-not-seen' the cube was too rarely readable while it was solved (see followed).
 *   A step with move null stands for turns nobody saw; it carries the cube afterwards (stickers).
 */
export function trackSolve(frames, { start = null, endsSolved = true } = {}) {
  if (frames.length < 4) return { error: 'no-cube' };
  const result = track(frames, start, endsSolved, start?.mirrored ?? false);
  if (start || !(result.error || result.lostStart)) return result;
  // Phones save front-camera videos mirrored; without a scramble to tell, that shows as nonsense
  const flipped = track(frames, start, endsSolved, true);
  const span = (r) => (r.error ? 0 : (r.endMs - r.startMs) * r.explained);
  return span(flipped) > span(result) * 1.5 ? flipped : result;
}

function track(frames, begin, endsSolved, mirrored) {
  const start = begin && { state: toClasses(begin.stickers), frame: Math.max(0, frames.findIndex((f) => f.t >= begin.t)) };
  const sightings = frames.map(({ reading }) => toSightings(reading, mirrored));
  const times = frames.map((f) => f.t);
  let gains = frames.map(() => [1, 1, 1].map(() => [1, 1, 1]));
  let centroids = SOLVER_FACES.map((f) => rgbToLab(...DEFAULT_RGB_PALETTE[DEFAULT_FACE_COLOR[f]]));
  let answer = null;

  for (let round = 0; round < ROUNDS; round++) {
    const evidence = sightings.map((list, f) => {
      const labs = list.map((s) => linToLab(s.lin.map((v, ch) => v / gains[f][s.side][ch])));
      return frameEvidence(list, labs, centroids, round === 0 ? FIRST_LENIENCY : 1);
    });
    const end = endsSolved ? findSolvedEnd(evidence, sightings) : -1;
    const next = search(evidence, times, start, end);
    if (!next) {
      if (!answer) return { error: endsSolved ? 'not-solved-at-end' : 'no-anchor' };
      break;
    }
    const same = answer && round > 0 && String(next.path) === String(answer.path);
    answer = { ...next, evidence, end };
    if (same) break;
    if (round < ROUNDS - 1) ({ gains, centroids } = learnColors(sightings, evidence, answer.states, gains, centroids));
  }
  return describe(answer, times);
}

/** Follow the best path from an anchor; returns the state at every frame and how far it can be trusted. */
function follower(evidence, times, order, anchor) {
  const layers = follow(evidence, times, order, anchor);
  const path = trace(layers.at(-1)[0]);
  let state = anchor;
  const states = path.map((moves) => (state = moves.reduce((s, m) => permute(s, MOVE_PERMS[m]), state)));
  // Once the cube is lost, most frames contradict the path from there on
  const fits = states.map((s, k) => contradiction(evidence[order[k]], s, STAY.perm) < FITS);
  let good = fits.length;
  for (let k = 0; k + LOST_WINDOW <= fits.length; k++) {
    if (fits.slice(k, k + LOST_WINDOW).filter(Boolean).length * 2 < LOST_WINDOW) {
      good = Math.max(1, fits.lastIndexOf(true, k) + 1);
      break;
    }
  }
  return { layers, path, states, good };
}

/**
 * Find the moves between the anchors.
 * @returns { path, from, first, states, method, gap } where path[k] holds the moves just before
 *   frame from+k, and gap (or null) is the frame before which an unknown number of turns happened
 */
function search(evidence, times, start, end) {
  const known = start && (end < 0 || end > start.frame);
  if (!known && end < 0) return null;
  const last = end < 0 ? evidence.length - 1 : end;
  const zero = known ? start.frame : 0;
  const order = Array.from({ length: last - zero + 1 }, (_, k) => zero + k);
  const T = order.length;
  const states = evidence.map(() => null);
  const fill = (from, first, path) => {
    let state = first;
    path.forEach((moves, k) => {
      for (const m of moves) state = permute(state, MOVE_PERMS[m]);
      states[from + k] = state;
    });
  };

  const fwd = known ? follower(evidence, times, order, start.state) : null;
  const finish = fwd && end >= 0 && fwd.good === T ? fwd.layers.at(-1).find((n) => n.key === keyOf(SOLVED)) : null;
  if (finish) {
    const path = trace(finish);
    fill(zero, start.state, path);
    return { path, from: zero, to: last, first: start.state, states, method: 'both', gap: null };
  }
  const bwd = end >= 0 ? follower(evidence, times, order.slice().reverse(), SOLVED) : null;
  const met = fwd && bwd ? join(fwd.layers, bwd.layers) : null;
  if (met) {
    const path = pathOf(met, T);
    fill(zero, start.state, path);
    return { path, from: zero, to: last, first: start.state, states, method: 'both', gap: null };
  }

  // Forward part up to where the cube was lost, backward part from where it was found again
  const forward = fwd ? fwd.path.slice(0, fwd.good) : [];
  const backFrom = bwd ? T - bwd.good : T; // first position the backward search can vouch for
  if (bwd && (!fwd || bwd.good === T)) {
    const path = [[], ...bwd.path.slice(1, bwd.good).reverse().map(undoAll)];
    const first = bwd.states[bwd.good - 1];
    fill(zero + backFrom, first, path);
    return { path, from: zero + backFrom, to: last, first, states, method: 'backward', gap: null };
  }
  if (!bwd) {
    fill(zero, start.state, forward);
    return { path: forward, from: zero, to: zero + forward.length - 1, first: start.state, states, method: 'forward', gap: null };
  }
  const split = Math.max(backFrom, 1); // the solved end is the surer anchor
  const path = Array.from({ length: T }, () => []);
  forward.slice(0, split).forEach((moves, k) => (path[k] = moves));
  bwd.path.slice(1, T - split).forEach((moves, k) => (path[T - 1 - k] = undoAll(moves)));
  fill(zero, start.state, path.slice(0, split));
  fill(zero + split, bwd.states[T - 1 - split], path.slice(split));
  return { path, from: zero, to: last, first: start.state, states, method: 'both', gap: zero + split };
}

function describe({ path, from, to, first, states, evidence, method, end, gap }, times) {
  const fits = evidence.map((ev, f) => states[f] !== null && contradiction(ev, states[f], STAY.perm) < FITS);
  // Turns that lead back to the scramble were misread while the cube was being shown
  let solving = from;
  if (method !== 'backward') {
    const scramble = keyOf(first);
    for (let f = from; f <= to; f++) if (fits[f] && keyOf(states[f]) === scramble) solving = f;
    path = path.map((moves, k) => (from + k <= solving ? [] : moves));
  }
  const followed = shareFollowed(fits, times, solving);
  if (followed < MIN_FOLLOWED) return { error: 'turns-not-seen', followed, solvingMs: times[solving], startStickers: toStickers(first) };
  const steps = [];
  path.forEach((moves, k) => {
    const f = from + k;
    if (f === gap) {
      const lost = fits.lastIndexOf(true, f - 1);
      steps.push({ move: null, startMs: times[Math.max(from, lost)], endMs: times[f], frame: f, together: 1, stickers: toStickers(states[f]) });
    }
    const t0 = times[Math.max(from, f - 1)];
    moves.forEach((move, j) => {
      const at = (x) => Math.round(t0 + ((times[f] - t0) * x) / moves.length);
      steps.push({ move, startMs: at(j), endMs: at(j + 1), frame: f, together: moves.length });
    });
  });
  // The frames up to the next turn show whether the cube really looked like this afterwards
  steps.forEach((s, n) => {
    if (s.move === null) return Object.assign(s, { seen: 0, confidence: 0 });
    const until = steps.slice(n).find((o) => o.frame > s.frame)?.frame ?? to + 1;
    let good = 0;
    for (let f = s.frame; f < until; f++) good += fits[f];
    s.seen = good;
    s.confidence = (good === 0 ? 0.35 : 1 - 0.3 * 0.4 ** good) * (s.together > 2 ? 0.7 : 1) * (0.7 + 0.3 * (good / (until - s.frame)));
  });
  const used = fits.slice(from, to + 1);
  return {
    steps: mergeHalfTurns(steps),
    startStickers: toStickers(first),
    endStickers: toStickers(states[to]),
    anchors: { start: method !== 'backward', end: end >= 0 },
    startMs: times[from], // the turns are known from here...
    endMs: times[to], // ...to here
    lostStart: method === 'backward' && from > 0,
    lostEnd: method === 'forward' && to < times.length - 1,
    explained: used.filter(Boolean).length / used.length,
    followed,
  };
}

/** Share of the time from a frame to the last one in which the cube was seen and agreed with the turns found. */
function shareFollowed(fits, times, from) {
  const spans = Math.ceil((times.at(-1) - times[from]) / LOOK_MS);
  if (spans < 4) return 1; // too short to judge
  const seen = new Set();
  for (let f = from; f < fits.length; f++) if (fits[f]) seen.add(Math.min(spans - 1, Math.floor((times[f] - times[from]) / LOOK_MS)));
  return seen.size / spans;
}

/** A half turn made as two quick quarter turns is one move; a turn at once taken back is none. */
function mergeHalfTurns(steps) {
  const out = [];
  const quarters = (m) => (m.endsWith('2') ? 2 : m.endsWith("'") ? 3 : 1);
  for (const s of steps) {
    const p = out.at(-1);
    if (p?.move && s.move && p.move[0] === s.move[0] && s.startMs - p.endMs < MERGE_MS) {
      out.pop();
      const q = (quarters(p.move) + quarters(s.move)) % 4;
      if (q) out.push({ ...s, move: s.move[0] + ['', '', '2', "'"][q], startMs: p.startMs, confidence: Math.min(p.confidence, s.confidence) });
      continue;
    }
    out.push(s);
  }
  return out;
}
