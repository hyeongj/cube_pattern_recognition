/**
 * color-solver.js — Decodes 6 x 9 measured sticker colours into the most likely LEGAL cube.
 *
 * Colour model: every sticker belongs to one of 6 classes (named by the face whose centre has that
 * colour). Class colours and each photo's exposure / white-balance gain are estimated together,
 * because webcams re-adjust both for every photo.
 *
 * Decoding: rather than classifying stickers one by one and patching mistakes, all legal
 * arrangements of the 8 corner and 12 edge pieces are searched exactly with dynamic programming
 * (corner twist, edge flip and permutation parity included). It can also undo a photo taken with
 * the face rotated by 90/180/270 degrees.
 */

import { rgbToLab } from './color.js';

export const SOLVER_FACES = ['U', 'R', 'F', 'D', 'L', 'B'];
const [U, R, F, D, L, B] = [0, 1, 2, 3, 4, 5];

// [face, position] per facelet; corners all listed in the same rotational direction, U/D first
const CORNERS = [
  [[U, 8], [F, 2], [R, 0]], [[U, 2], [R, 2], [B, 0]], [[U, 0], [B, 2], [L, 0]], [[U, 6], [L, 2], [F, 0]],
  [[D, 2], [R, 6], [F, 8]], [[D, 8], [B, 6], [R, 8]], [[D, 6], [L, 6], [B, 8]], [[D, 0], [F, 6], [L, 8]],
];
const EDGES = [
  [[U, 7], [F, 1]], [[U, 5], [R, 1]], [[U, 1], [B, 1]], [[U, 3], [L, 1]],
  [[D, 1], [F, 7]], [[D, 5], [R, 7]], [[D, 7], [B, 7]], [[D, 3], [L, 7]],
  [[F, 5], [R, 3]], [[B, 3], [R, 5]], [[B, 5], [L, 3]], [[F, 3], [L, 5]],
];

// ROT[k][p]: position in the photo that lands on cube position p once the photo is turned k x 90° clockwise
export const ROT = [[0, 1, 2, 3, 4, 5, 6, 7, 8]];
for (let k = 1; k < 4; k++) ROT.push([6, 3, 0, 7, 4, 1, 8, 5, 2].map((p) => ROT[k - 1][p]));

const COST_CAP = 45 * 45; // one glare-ruined sticker must not outvote the others
const L_WEIGHT = 0.6;
const MAX_CORNER_SEARCHES = 300;
const MAX_EDGE_SEARCHES = 12;

export const toLinear = (v) => {
  const s = v / 255;
  return s > 0.04045 ? Math.pow((s + 0.055) / 1.055, 2.4) : s / 12.92;
};
const toSrgb = (v) => 255 * (v > 0.0031308 ? 1.055 * Math.pow(Math.min(1.2, v), 1 / 2.4) - 0.055 : 12.92 * v);
export const linToLab = (c) => rgbToLab(toSrgb(c[0]), toSrgb(c[1]), toSrgb(c[2]));
const dist2 = (p, q) => ((p[0] - q[0]) * L_WEIGHT) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
const median = (vals) => {
  const s = [...vals].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Exact assignment of slots to pieces. table[slot][piece * O + orientation] = cost.
 * Returns the cheapest arrangement for each permutation parity with orientation sum divisible by O.
 */
function solvePieces(table, O) {
  const n = table.length;
  const full = 1 << n;
  const S = O * 2; // state = orientation sum * 2 + permutation parity
  const cost = new Float64Array(full * S).fill(Infinity);
  const from = new Int32Array(full * S);
  cost[0] = 0;
  const bits = new Uint8Array(full);
  for (let m = 1; m < full; m++) bits[m] = bits[m >> 1] + (m & 1);

  for (let m = 0; m < full - 1; m++) {
    const row = table[bits[m]];
    for (let piece = 0; piece < n; piece++) {
      if (m & (1 << piece)) continue;
      const flips = bits[m >> (piece + 1)] & 1; // inversions with pieces already placed
      const next = (m | (1 << piece)) * S;
      for (let o = 0; o < O; o++) {
        const c = row[piece * O + o];
        for (let s = 0; s < S; s++) {
          const base = cost[m * S + s];
          if (base === Infinity) continue;
          const t = next + (((s >> 1) + o) % O) * 2 + ((s & 1) ^ flips);
          if (base + c < cost[t]) {
            cost[t] = base + c;
            from[t] = (s * n + piece) * O + o;
          }
        }
      }
    }
  }

  const trace = (parity) => {
    const picks = new Array(n);
    let m = full - 1;
    let s = parity;
    for (let slot = n - 1; slot >= 0; slot--) {
      const f = from[m * S + s];
      const o = f % O;
      const piece = ((f / O) | 0) % n;
      picks[slot] = [piece, o];
      s = (f / O / n) | 0;
      m ^= 1 << piece;
    }
    return picks;
  };
  return { cost: [cost[(full - 1) * S], cost[(full - 1) * S + 1]], trace };
}

function pieceTable(slots, slot, rots, cost) {
  const O = slots[0].length;
  const faces = slots[slot];
  const out = new Float64Array(slots.length * O);
  for (let piece = 0; piece < slots.length; piece++) {
    for (let o = 0; o < O; o++) {
      let c = 0;
      for (let s = 0; s < O; s++) {
        const [f, p] = faces[s];
        c += cost[f * 9 + ROT[rots[s]][p]][slots[piece][(s + o) % O][0]];
      }
      out[piece * O + o] = c;
    }
  }
  return out;
}

/** Cheapest legal cube for a 54x6 cost matrix; searches photo rotations when allowed. */
export function decodeLegalCube(cost, { rotations = false, fixed = [0, 0, 0, 0, 0, 0], rotationPenalty = 600 } = {}) {
  // Piece costs depend only on the rotations of the 2-3 photos a piece touches, so tabulate them once
  const K = rotations ? 4 : 1;
  const build = (slots) =>
    slots.map((faces, slot) => {
      const variants = [];
      for (let code = 0; code < K ** faces.length; code++) {
        const rots = faces.map(([f], s) => (rotations ? ((code / K ** s) | 0) % K : fixed[f]));
        const table = pieceTable(slots, slot, rots, cost);
        variants.push({ table, min: Math.min(...table) });
      }
      return { faces: faces.map(([f]) => f), variants };
    });
  const pick = (entry, rot) => entry.variants[rotations ? entry.faces.reduce((a, f, s) => a + rot[f] * K ** s, 0) : 0];
  const corners = build(CORNERS);
  const edges = build(EDGES);

  let combos = [];
  for (let code = 0; code < K ** 6; code++) {
    const rot = rotations ? fixed.map((_, i) => ((code / K ** i) | 0) % K) : fixed;
    const penalty = rot.filter(Boolean).length * rotationPenalty;
    let cornerMin = 0;
    let edgeMin = 0;
    for (const c of corners) cornerMin += pick(c, rot).min;
    for (const e of edges) edgeMin += pick(e, rot).min;
    combos.push({ rot, penalty, edgeMin, bound: penalty + cornerMin + edgeMin });
  }
  combos.sort((x, y) => x.bound - y.bound);

  // Corners are cheap to solve exactly; use them to rank the candidates before solving edges.
  // The caps bound the work on unreadable scans, where no candidate stands out.
  combos = combos.slice(0, MAX_CORNER_SEARCHES);
  for (const c of combos) {
    c.corner = solvePieces(corners.map((e) => pick(e, c.rot).table), 3);
    c.bound = c.penalty + c.edgeMin + Math.min(...c.corner.cost);
  }
  combos.sort((x, y) => x.bound - y.bound);
  combos = combos.slice(0, MAX_EDGE_SEARCHES);

  let best = null;
  for (const { rot, penalty, corner: c, bound } of combos) {
    if (best && bound >= best.total) break;
    const e = solvePieces(edges.map((x) => pick(x, rot).table), 2);
    for (const parity of [0, 1]) {
      const total = penalty + c.cost[parity] + e.cost[parity];
      if (!best || total < best.total) best = { total, rot, c, e, parity };
    }
  }

  // classes[] is indexed by cube position
  const classes = new Array(54);
  for (let f = 0; f < 6; f++) classes[f * 9 + 4] = f;
  for (const [slots, picks] of [[CORNERS, best.c.trace(best.parity)], [EDGES, best.e.trace(best.parity)]]) {
    slots.forEach((faces, slot) => {
      const [piece, o] = picks[slot];
      faces.forEach(([f, p], s) => {
        classes[f * 9 + p] = slots[piece][(s + o) % faces.length][0];
      });
    });
  }
  return { classes, rotations: best.rot, total: best.total };
}

/**
 * Cheapest legal cube when the listed sides may each have been read at any quarter turn.
 * @returns { rot, total, classes, runnerUp }: runnerUp is a lower bound on the cost of every other
 *   combination of turns that leads to a different cube, including those not worked out in full.
 */
export function decodeFreeTurns(cost, freeSides, slack) {
  const tables = [CORNERS, EDGES].map((slots) =>
    slots.map((faces, slot) => {
      const variants = new Map();
      return (rot) => {
        const key = faces.map(([f]) => rot[f]).join();
        if (!variants.has(key)) {
          const table = pieceTable(slots, slot, faces.map(([f]) => rot[f]), cost);
          variants.set(key, { table, min: Math.min(...table) });
        }
        return variants.get(key);
      };
    })
  );
  let combos = [];
  for (let code = 0; code < 4 ** freeSides.length; code++) {
    const rot = [0, 0, 0, 0, 0, 0];
    freeSides.forEach((f, i) => { rot[f] = ((code / 4 ** i) | 0) % 4; });
    const [corner, edge] = tables.map((list) => list.reduce((s, pick) => s + pick(rot).min, 0));
    combos.push({ rot, edge, bound: corner + edge });
  }
  const byBound = (a, b) => a.bound - b.bound;
  combos.sort(byBound);
  let floor = combos[MAX_CORNER_SEARCHES]?.bound ?? Infinity;
  combos = combos.slice(0, MAX_CORNER_SEARCHES);
  for (const c of combos) {
    c.corner = solvePieces(tables[0].map((pick) => pick(c.rot).table), 3).cost;
    c.bound = c.edge + Math.min(...c.corner);
  }
  combos.sort(byBound);

  const solved = [];
  let best = Infinity;
  for (const [n, c] of combos.entries()) {
    if (c.bound > best + slack || n >= MAX_EDGE_SEARCHES * 2) {
      floor = Math.min(floor, c.bound);
      break;
    }
    const e = solvePieces(tables[1].map((pick) => pick(c.rot).table), 2).cost;
    const total = Math.min(c.corner[0] + e[0], c.corner[1] + e[1]);
    solved.push({ rot: c.rot, total });
    best = Math.min(best, total);
  }
  solved.sort((a, b) => a.total - b.total);
  for (const s of solved.filter((x) => x.total <= best + slack)) s.classes = decodeLegalCube(cost, { fixed: s.rot }).classes;
  const [win, ...rest] = solved;
  const other = rest.find((s) => !s.classes || s.classes.some((c, i) => c !== win.classes[i]));
  return { ...win, runnerUp: Math.min(floor, other?.total ?? Infinity) };
}

/**
 * Cheapest legal cube for a 54x6 cost matrix, and how clearly it wins:
 * { classes, total, margin, rival }, rival being the best legal cube that differs from it.
 */
export function decodeWithMargin(cost) {
  const fixed = [0, 0, 0, 0, 0, 0];
  const kinds = [CORNERS, EDGES].map((slots) => {
    const O = slots[0].length;
    const table = slots.map((_, slot) => pieceTable(slots, slot, fixed, cost));
    return { slots, O, table, best: solvePieces(table, O) };
  });
  const [c, e] = kinds.map((k) => k.best);
  const parity = c.cost[0] + e.cost[0] <= c.cost[1] + e.cost[1] ? 0 : 1;
  const total = c.cost[parity] + e.cost[parity];
  const toClasses = (picks) => {
    const classes = new Array(54);
    for (let f = 0; f < 6; f++) classes[f * 9 + 4] = f;
    kinds.forEach(({ slots, O }, i) =>
      slots.forEach((faces, slot) => {
        const [piece, o] = picks[i][slot];
        faces.forEach(([f, p], s) => {
          classes[f * 9 + p] = slots[piece][(s + o) % O][0];
        });
      })
    );
    return classes;
  };
  const picks = kinds.map((k) => k.best.trace(parity));

  // Any different cube has another piece, or the same piece turned, in at least one place
  let rival = null;
  let rivalTotal = Infinity;
  kinds.forEach(({ slots, O, table }, i) => {
    const other = kinds[1 - i].best;
    slots.forEach((_, slot) => {
      const [piece, o] = picks[i][slot];
      const banned = table.map((row, s) => (s === slot ? Float64Array.from(row) : row));
      banned[slot][piece * O + o] = 1e9;
      const alt = solvePieces(banned, O);
      for (const p of [0, 1]) {
        const sum = alt.cost[p] + other.cost[p];
        if (sum < rivalTotal) {
          rivalTotal = sum;
          rival = i === 0 ? [alt.trace(p), other.trace(p)] : [other.trace(p), alt.trace(p)];
        }
      }
    });
  });
  return { classes: toClasses(picks), total, margin: rivalTotal - total, rival: toClasses(rival) };
}

/** Re-index per-cube-position classes to per-photo-position classes. */
function toPhotoOrder(classes, rotations) {
  const out = new Array(54);
  for (let f = 0; f < 6; f++) for (let p = 0; p < 9; p++) out[f * 9 + ROT[rotations[f]][p]] = classes[f * 9 + p];
  return out;
}

/**
 * @param rgbs 54 [r,g,b] in U,R,F,D,L,B order, row-major per photo
 * @param balancedAssign (48x6 cost, 8) => { assignment }
 */
export function solveStickerColors(rgbs, balancedAssign, options = {}) {
  const { fitGains = true, legal = true, iterations = 5 } = options;
  const lin = rgbs.map((c) => c.map(toLinear));
  const gains = Array.from({ length: 6 }, () => [1, 1, 1]);
  let labs = lin.map(linToLab);
  let centroids = [0, 1, 2, 3, 4, 5].map((f) => labs[f * 9 + 4]);
  const items = [];
  for (let i = 0; i < 54; i++) if (i % 9 !== 4) items.push(i);

  const costs = () => labs.map((p) => centroids.map((q) => Math.min(COST_CAP, dist2(p, q))));
  const refit = (assign) => {
    if (fitGains) {
      const mean = Array.from({ length: 6 }, () => [0, 0, 0]);
      for (let c = 0; c < 6; c++) {
        for (let ch = 0; ch < 3; ch++) {
          const vals = [];
          for (let i = 0; i < 54; i++) if (assign[i] === c) vals.push(lin[i][ch] / gains[(i / 9) | 0][ch]);
          mean[c][ch] = median(vals);
        }
      }
      for (let f = 0; f < 6; f++) {
        for (let ch = 0; ch < 3; ch++) {
          let num = 0.25;
          let den = 0.25;
          for (let i = f * 9; i < f * 9 + 9; i++) {
            const m = mean[assign[i]][ch];
            num += lin[i][ch] * m;
            den += m * m;
          }
          gains[f][ch] = Math.max(0.5, Math.min(2, num / den));
        }
      }
      labs = lin.map((c, i) => linToLab(c.map((v, ch) => v / gains[(i / 9) | 0][ch])));
    }
    centroids = centroids.map((_, c) => {
      const members = labs.filter((__, i) => assign[i] === c);
      return [0, 1, 2].map((ch) => median(members.map((m) => m[ch])));
    });
  };

  const assignBalanced = (cost) => {
    const { assignment } = balancedAssign(items.map((i) => cost[i]), 8);
    const out = new Array(54);
    for (let f = 0; f < 6; f++) out[f * 9 + 4] = f;
    items.forEach((i, k) => { out[i] = assignment[k]; });
    return out;
  };

  let assign = null;
  for (let it = 0; it < iterations; it++) {
    const next = assignBalanced(costs());
    const same = assign && next.every((c, i) => c === assign[i]);
    assign = next;
    if (same) break;
    refit(assign);
  }

  let rotations = [0, 0, 0, 0, 0, 0];
  let classes = assign;
  let total = 0;
  if (legal) {
    for (let round = 0; round < 3; round++) {
      const cost = costs();
      let dec = decodeLegalCube(cost, { fixed: rotations });
      const free = cost.reduce((s, row, i) => s + row[assign[i]], 0);
      // A correctly oriented scan decodes at almost no extra cost; otherwise look for turned photos
      if (round === 0 && dec.total > free + 600) dec = decodeLegalCube(cost, { rotations: true });
      const photo = toPhotoOrder(dec.classes, dec.rotations);
      const same = photo.every((c, i) => c === assign[i]);
      ({ classes, rotations, total } = dec);
      assign = photo;
      if (same) break;
      refit(assign);
    }
  }

  const finalCost = costs();
  const byPhoto = finalCost.map((row, i) => {
    const own = row[assign[i]];
    const other = Math.min(...row.filter((_, c) => c !== assign[i]));
    return { own: Math.sqrt(own), margin: Math.sqrt(other) - Math.sqrt(own) };
  });
  // Back to cube positions
  const stats = byPhoto.map((_, i) => byPhoto[((i / 9) | 0) * 9 + ROT[rotations[(i / 9) | 0]][i % 9]]);
  return { classes, rotations, stats, centroids, gains, total };
}
