/**
 * multi-view.js — Combines photos of a cube, taken from any angle, into one cube state.
 *
 * For every photo it works out how the cube was held (24 possibilities) from the centre colours and
 * from agreement with the other photos. All sightings of a sticker are then pooled, weighted by how
 * squarely and cleanly it was seen, and the most likely legal cube is decoded. Stickers that were
 * never seen follow from the cube's rules when only one arrangement is possible; if another cube
 * fits nearly as well, the result says so instead of guessing.
 */

import { DEFAULT_RGB_PALETTE, rgbToLab } from './color.js';
import { ROT, SOLVER_FACES, decodeFreeTurns, decodeWithMargin, linToLab, toLinear } from './color-solver.js';
import { DEFAULT_FACE_COLOR } from './cube.js';
import { FACE_AXES } from './cube-pose.js';

const L_WEIGHT = 0.5;
const COST_CAP = 45 * 45; // a hidden or shiny sticker must not outvote clean ones
const UNLIKE = 20 * 20; // squared distance from every class colour at which a reading loses half its weight
const FIRST_CAP = 70 * 70; // more lenient until the lighting of each photo is known
const ROUNDS = 6;
const CENTER_WEIGHT = 2;
const SKIP_SHARE = 0.45; // a photo is ignored when more than this share of its evidence contradicts the rest
const BEAM = 40; // combinations kept while searching
const SURE_MARGIN = 800;
const RIVALS = 300; // other ways to hold the cube that are checked before a result counts as certain
const MAX_ERROR = 16; // average colour error (Lab) of a trustworthy result

// ---------------------------------------------------------------------------
// The 24 ways to hold a cube, as sticker index maps: MAPS[g][seenIndex] = cube index
// ---------------------------------------------------------------------------
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const POINTS = SOLVER_FACES.flatMap((f) => {
  const [n, r, d] = FACE_AXES[f];
  return Array.from({ length: 9 }, (_, k) => [0, 1, 2].map((i) => n[i] * 2 + r[i] * ((k % 3) - 1) + d[i] * (((k / 3) | 0) - 1)));
});
const INDEX = new Map(POINTS.map((p, i) => [p.join(), i]));
export const MAPS = [];
for (const [a, b, c] of [[0, 1, 2], [1, 2, 0], [2, 0, 1], [0, 2, 1], [2, 1, 0], [1, 0, 2]]) {
  const even = (a + 1) % 3 === b;
  for (let s = 0; s < 8; s++) {
    const sg = [s & 1 ? -1 : 1, s & 2 ? -1 : 1, s & 4 ? -1 : 1];
    if (sg[0] * sg[1] * sg[2] !== (even ? 1 : -1)) continue;
    const M = [a, b, c].map((axis, i) => [0, 1, 2].map((j) => (j === axis ? sg[i] : 0)));
    MAPS.push(POINTS.map((p) => INDEX.get(M.map((row) => dot(row, p) + 0).join())));
  }
}

// COMBINE[h][g]: hold g followed by rotation h; TURNS[f]: the three other turns that keep side f in place
const COMBINE = MAPS.map((h) => MAPS.map((g) => MAPS.findIndex((m) => m[0] === h[g[0]] && m[10] === h[g[10]])));
const TURNS = SOLVER_FACES.map((_, f) => MAPS.flatMap((m, h) => (m[f * 9 + 4] === f * 9 + 4 && m[0] + m[10] + m[20] !== 30 ? [h] : [])));

const MIRROR_FACE = { U: 'U', D: 'D', F: 'F', B: 'B', L: 'R', R: 'L' };
const FLIP = [2, 1, 0, 5, 4, 3, 8, 7, 6];

/** Flatten a photo's reading to [{ i, side, lin, w }]: i is the sticker index as seen from the front. */
export function toSightings(reading, mirrored) {
  const out = [];
  // The squarest side comes first and counts as the photo's main side
  const faces = Object.entries(reading.faces).sort((a, b) => b[1].facing - a[1].facing);
  faces.forEach(([name, face], side) => {
    const f = SOLVER_FACES.indexOf(mirrored ? MIRROR_FACE[name] : name);
    face.stickers.forEach((s, k) => {
      if (!s) return;
      const angle = Math.min(1, Math.max(0.05, (face.facing - 0.12) / 0.45));
      const clean = 1 / (1 + (s.spread / 90) ** 2);
      out.push({ i: f * 9 + (mirrored ? FLIP[k] : k), side, lin: s.rgb.map(toLinear), w: angle * clean });
    });
  });
  return out;
}

export const dist2 = (p, q) => ((p[0] - q[0]) * L_WEIGHT) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;

export function weightedMedian(items) {
  items.sort((a, b) => a[0] - b[0]);
  let half = items.reduce((s, [, w]) => s + w, 0) / 2;
  for (const [v, w] of items) if ((half -= w) <= 0) return v;
  return items.at(-1)[0];
}

/** Cheapest colour of sticker i given its summed costs; centres have only one possible colour. */
function stickerCost(sum, i, row) {
  if (i % 9 === 4) {
    const c = (i / 9) | 0;
    return (sum[i * 6 + c] + (row ? row[c] : 0)) * CENTER_WEIGHT;
  }
  let m = Infinity;
  for (let c = 0; c < 6; c++) {
    const v = sum[i * 6 + c] + (row ? row[c] : 0);
    if (v < m) m = v;
  }
  return m;
}

/**
 * Choose how the cube was held in each photo; returns the best combinations.
 *   state.free lists sides only ever seen on their own: nothing seen links them to their
 *   neighbours, so their turn is left open here and settled by the cube's rules.
 */
function placePhotos(photos, costs, cap) {
  const skipCost = photos.map((ph) => ph.reduce((s, { w }) => s + w, 0) * cap * SKIP_SHARE);
  const sideCount = photos.map((ph) => new Set(ph.map((s) => s.side)).size);
  const order = photos.map((_, i) => i).sort((a, b) => sideCount[b] - sideCount[a] || costs[b].length - costs[a].length);
  let beam = [{ sum: new Float64Array(54 * 6), held: [], skipCost: 0, score: 0, sides: new Set(), free: [] }];
  for (const p of order) {
    const next = [];
    for (const state of beam) {
      const now = Array.from({ length: 54 }, (_, i) => stickerCost(state.sum, i));
      const opened = new Set();
      for (let g = 0; g < 24; g++) {
        const side = (MAPS[g][costs[p][0].i] / 9) | 0;
        const isFree = sideCount[p] === 1 && !state.sides.has(side);
        if (isFree && opened.has(side)) continue; // its four turns score the same: one stands for all
        if (isFree) opened.add(side);
        let score = state.score;
        for (const { i, row } of costs[p]) score += stickerCost(state.sum, MAPS[g][i], row) - now[MAPS[g][i]];
        next.push({ state, g, score, isFree, side });
      }
      next.push({ state, g: -1, score: state.score + skipCost[p] });
    }
    next.sort((a, b) => a.score - b.score);
    beam = next.slice(0, BEAM).map(({ state, g, score, isFree, side }) => {
      const held = state.held.slice();
      held[p] = g;
      if (g < 0) return { ...state, held, skipCost: state.skipCost + skipCost[p], score };
      const sum = state.sum.slice();
      const sides = new Set(state.sides);
      for (const { i, row } of costs[p]) {
        sides.add((MAPS[g][i] / 9) | 0);
        for (let c = 0, o = MAPS[g][i] * 6; c < 6; c++) sum[o + c] += row[c];
      }
      return { sum, held, skipCost: state.skipCost, score, sides, free: isFree ? [...state.free, side] : state.free };
    });
  }
  return beam;
}

/** Turn the photos of the free sides as decided, updating held and the pooled evidence. */
function applyTurns(state, rot, costs) {
  const held = state.held.map((g, p) => {
    if (g < 0) return g;
    const side = (MAPS[g][costs[p][0].i] / 9) | 0;
    if (!state.free.includes(side) || rot[side] === 0) return g;
    const target = costs[p].map(({ i }) => side * 9 + ROT[rot[side]].indexOf(MAPS[g][i] % 9));
    return MAPS.findIndex((map) => costs[p].every(({ i }, k) => map[i] === target[k]));
  });
  const sum = new Float64Array(54 * 6);
  held.forEach((g, p) => {
    if (g >= 0) for (const { i, row } of costs[p]) for (let c = 0, o = MAPS[g][i] * 6; c < 6; c++) sum[o + c] += row[c];
  });
  return { held, sum };
}

/**
 * Ways of holding the cube close to a solution but not the same: every photo held differently, and
 * all photos of one or two sides turned together (which is what a scan leaves open when nothing
 * shows how those sides connect to the others).
 */
function alternatives({ held, skipCost }, costs) {
  const main = held.map((g, p) => (g < 0 ? -1 : (MAPS[g][costs[p][0].i] / 9) | 0));
  const variants = [];
  held.forEach((g, p) => {
    if (g >= 0) for (let o = 0; o < 24; o++) if (o !== g) variants.push(held.map((v, i) => (i === p ? o : v)));
  });
  const turnSide = (list, f, h) => list.map((g, p) => (main[p] === f ? COMBINE[h][g] : g));
  for (let f = 0; f < 6; f++) {
    if (!main.includes(f)) continue;
    for (const h of TURNS[f]) {
      const one = turnSide(held, f, h);
      variants.push(one);
      for (let f2 = f + 1; f2 < 6; f2++) if (main.includes(f2)) for (const h2 of TURNS[f2]) variants.push(turnSide(one, f2, h2));
    }
  }
  return variants.map((list) => {
    const sum = new Float64Array(54 * 6);
    list.forEach((g, p) => {
      if (g >= 0) for (const { i, row } of costs[p]) for (let c = 0, o = MAPS[g][i] * 6; c < 6; c++) sum[o + c] += row[c];
    });
    let score = skipCost;
    for (let i = 0; i < 54; i++) score += stickerCost(sum, i);
    return { sum, held: list, skipCost, score, free: [] };
  });
}

/** Decode the most promising combinations into legal cubes; the winner knows its closest rival. */
function decodeStates(states, costs, limit) {
  const toCost = (sum) => Array.from({ length: 54 }, (_, i) => Array.from(sum.subarray(i * 6, i * 6 + 6)));
  const done = [];
  let floor = Infinity;
  let best = Infinity;
  for (const [n, state] of states.entries()) {
    // A state's score is a lower bound on the cost of any legal cube made from it
    if (n >= limit || state.score > best + SURE_MARGIN) {
      floor = Math.min(floor, state.score);
      break;
    }
    const dec = decodeFreeTurns(toCost(state.sum), state.free, SURE_MARGIN);
    let extra = state.skipCost;
    for (let f = 0; f < 6; f++) extra += state.sum[(f * 9 + 4) * 6 + f] * CENTER_WEIGHT;
    done.push({ state, dec, total: dec.total + extra, runnerUp: dec.runnerUp + extra });
    best = Math.min(best, dec.total + extra);
  }
  done.sort((a, b) => a.total - b.total);
  const [win, ...rest] = done;
  const other = rest.find((o) => o.dec.classes.some((c, i) => c !== win.dec.classes[i]));
  const rivalTotal = Math.min(floor, ...done.map((o) => o.runnerUp), other?.total ?? Infinity);
  return {
    ...applyTurns(win.state, win.dec.rot, costs),
    skipCost: win.state.skipCost,
    classes: win.dec.classes,
    total: win.total,
    margin: rivalTotal - win.total,
    rival: other?.dec.classes ?? null,
  };
}

/** The way of holding the cube that best matches one photo to the pooled evidence. */
function bestFit(sum, rows) {
  let best = 0;
  let low = Infinity;
  for (let g = 0; g < 24; g++) {
    let score = 0;
    for (const { i, row } of rows) score += stickerCost(sum, MAPS[g][i], row) - stickerCost(sum, MAPS[g][i]);
    if (score < low) {
      low = score;
      best = g;
    }
  }
  return best;
}

function solve(photos) {
  // Class colours start from standard cube colours and are then learned from the photos themselves
  let centroids = SOLVER_FACES.map((f) => rgbToLab(...DEFAULT_RGB_PALETTE[DEFAULT_FACE_COLOR[f]]));
  const gains = photos.map(() => Array.from({ length: 3 }, () => [1, 1, 1]));
  let result = null;

  for (let round = 0; round < ROUNDS; round++) {
    const cap = round === 0 ? FIRST_CAP : COST_CAP;
    const unlike = round === 0 ? 50 * 50 : UNLIKE;
    const labs = photos.map((ph, p) => ph.map((s) => linToLab(s.lin.map((v, ch) => v / gains[p][s.side][ch]))));
    const costs = photos.map((ph, p) =>
      ph.map((s, k) => {
        const d = centroids.map((q) => dist2(labs[p][k], q));
        // Fingers and reflections match none of the six colours well, so they get little say
        const w = s.w / (1 + (Math.min(...d) / unlike) ** 2);
        return { i: s.i, w, row: d.map((v) => w * Math.min(cap, v)) };
      })
    );

    // Combinations that agree sticker by sticker may still not form a legal cube: decode the best few
    const placed = placePhotos(photos, costs, cap);
    const best = decodeStates(placed, costs, 6);
    const { held } = best;
    const same = result && best.classes.every((c, i) => c === result.classes[i]) && held.every((g, p) => g === result.held[p]);
    let err = 0;
    let weight = 0;
    const seen = new Array(54).fill(0);
    const classOf = (p, s) => best.classes[MAPS[held[p]][s.i]];
    photos.forEach((ph, p) => {
      if (held[p] < 0) return;
      ph.forEach((s, k) => {
        err += costs[p][k].w * Math.min(45, Math.sqrt(dist2(labs[p][k], centroids[classOf(p, s)])));
        weight += costs[p][k].w;
        seen[MAPS[held[p]][s.i]] += costs[p][k].w;
      });
    });
    result = { classes: best.classes, costs, total: best.total, skipCost: best.skipCost, held, seen, error: weight ? err / weight : Infinity };
    if ((same && round > 1) || round === ROUNDS - 1) break;

    // Re-estimate class colours, then each side's own lighting
    const mean = SOLVER_FACES.map((_, c) => {
      const members = [];
      photos.forEach((ph, p) => held[p] >= 0 && ph.forEach((s) => classOf(p, s) === c && members.push([s, gains[p][s.side]])));
      if (members.length === 0) return null;
      return [0, 1, 2].map((ch) => weightedMedian(members.map(([s, g]) => [s.lin[ch] / g[ch], s.w])));
    });
    photos.forEach((ph, p) => {
      // Fit an ignored photo's lighting too, held the way that suits it best: it may agree after that
      const map = MAPS[held[p] >= 0 ? held[p] : bestFit(best.sum, costs[p])];
      const pairs = ph
        .map((s, k) => ({ s, m: mean[best.classes[map[s.i]]], d: dist2(labs[p][k], centroids[best.classes[map[s.i]]]) }))
        .filter(({ m, d }) => m && d < cap); // a finger or reflection says nothing about the lighting
      const fit = (list, ch, prior, strength) => {
        let num = 0;
        let den = 0;
        let n = 0;
        for (const { s, m } of list) {
          num += s.w * s.lin[ch] * m[ch];
          den += s.w * m[ch] * m[ch];
          n++;
        }
        return den > 0 ? Math.max(0.25, Math.min(3, ((num / den) * n + prior * strength) / (n + strength))) : prior;
      };
      const whole = [0, 1, 2].map((ch) => fit(pairs, ch, 1, 1));
      for (let side = 0; side < 3; side++) {
        const own = pairs.filter(({ s }) => s.side === side);
        gains[p][side] = whole.map((g, ch) => fit(own, ch, g, 1.5));
      }
    });
    centroids = centroids.map((q, c) => (mean[c] ? linToLab(mean[c]) : q));
  }

  // How clearly does it win: over other ways to hold the cube, and over other cubes read this way?
  const final = decodeStates([...placePhotos(photos, result.costs, COST_CAP), ...alternatives(result, result.costs)].sort((a, b) => a.score - b.score), result.costs, RIVALS);
  const near = decodeWithMargin(Array.from({ length: 54 }, (_, i) => Array.from(final.sum.subarray(i * 6, i * 6 + 6))));
  if (final.classes.some((c, i) => c !== result.classes[i])) return { ...result, margin: 0, rival: final.classes };
  Object.assign(result, near.margin < final.margin || !final.rival ? { margin: Math.min(near.margin, final.margin), rival: near.rival } : { margin: final.margin, rival: final.rival });
  return result;
}

/**
 * @param readings results of readCube(), one per photo
 * @returns null without readings, otherwise {
 *   stickers[54]  colour codes in U,R,F,D,L,B order
 *   sure          true when the photos leave only one plausible cube
 *   unclear       sides worth showing again when not sure (face letters)
 *   seen[54]      total evidence per sticker (0 = deduced from the cube's rules)
 *   views         best picture of each side: { F: { photo, facing, points: [{x,y}] x9 }, ... }
 *   held[]        per photo: which of the 24 ways the cube was held, -1 when ignored
 *   used[]        per photo: false when it contradicted the others and was ignored
 *   error, margin quality measures; mirrored: photos turned out to be mirror images
 * }
 */
export function combineViews(readings) {
  if (readings.length === 0) return null;
  let res = solve(readings.map((r) => toSightings(r, false)));
  let mirrored = false;
  if (res.held.some((g) => g < 0) || res.error > MAX_ERROR) {
    const alt = solve(readings.map((r) => toSightings(r, true)));
    if (alt.total < res.total * 0.6) {
      res = alt;
      mirrored = true;
    }
  }
  const evidence = SOLVER_FACES.map((_, f) => res.seen.slice(f * 9, f * 9 + 9).reduce((a, b) => a + Math.min(1, b), 0));
  const differs = SOLVER_FACES.map((_, f) => res.classes.slice(f * 9, f * 9 + 9).filter((c, k) => c !== res.rival[f * 9 + k]).length);
  const sure = res.margin > SURE_MARGIN && res.error < MAX_ERROR && res.held.filter((g) => g >= 0).length * 2 > readings.length;
  const unclear = sure ? [] : [0, 1, 2, 3, 4, 5].filter((f) => evidence[f] < 5 && (differs[f] || evidence[f] < 1)).sort((a, b) => evidence[a] - evidence[b]);
  // The squarest picture of every side, with its sticker centres in the cube's own order
  const views = {};
  readings.forEach((reading, photo) => {
    if (res.held[photo] < 0) return;
    for (const [name, face] of Object.entries(reading.faces)) {
      const f = SOLVER_FACES.indexOf(mirrored ? MIRROR_FACE[name] : name);
      const points = [];
      let side = 0;
      face.centers.forEach((c, k) => {
        const i = MAPS[res.held[photo]][f * 9 + (mirrored ? FLIP[k] : k)];
        side = (i / 9) | 0;
        points[i % 9] = c;
      });
      const key = SOLVER_FACES[side];
      if (!views[key] || face.facing * reading.score > views[key].facing * readings[views[key].photo].score) {
        views[key] = { photo, facing: face.facing, points };
      }
    }
  });
  return {
    views,
    stickers: res.classes.map((c) => DEFAULT_FACE_COLOR[SOLVER_FACES[c]]),
    sure,
    unclear: unclear.map((f) => SOLVER_FACES[f]),
    seen: res.seen,
    used: res.held.map((g) => g >= 0),
    error: res.error,
    margin: res.margin,
    mirrored,
    held: res.held,
  };
}
