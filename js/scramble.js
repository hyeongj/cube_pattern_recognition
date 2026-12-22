/**
 * scramble.js — Finds a short scramble (about 20 turns) that takes a solved cube to a given state.
 *
 * Kociemba's two-phase search: first bring the cube into the group reachable with U, D and half
 * turns only, then solve it within that group. The inverse of that solution is a scramble. It leads
 * to the same cube, though the turns somebody actually used cannot be known from looking at it.
 */

import { ALL_FACE_MOVES, CubeState, MOVE_PERMS, invertMoves } from './cube.js';

const GOOD_LENGTH = 20; // no cube needs more
const POLISH_MS = 150; // how long to look for something even shorter than that
const BUDGET_MS = 1200;

// Sticker positions of every corner (U or D sticker first, then clockwise) and edge
const CORNERS = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGES = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]]; // the last four are the middle layer
const PHASE2 = ALL_FACE_MOVES.map((m, i) => i).filter((i) => 'UD'.includes(ALL_FACE_MOVES[i][0]) || ALL_FACE_MOVES[i].endsWith('2'));
const FACE = ALL_FACE_MOVES.map((m) => 'UDRLFB'.indexOf(m[0]));

/** Which piece sits where and how it is turned: { cp, co, ep, eo }. s holds the home side (0-5) of each sticker. */
function toPieces(s) {
  const side = (i) => (i / 9) | 0;
  const read = (slots) => {
    const homes = new Map(slots.flatMap((slot, piece) => slot.map((_, turn) => [slot.map((__, k) => side(slot[(k + turn) % slot.length])).join(), [piece, turn]])));
    const found = slots.map((slot) => homes.get(slot.map((i) => s[i]).join()));
    if (found.some((f) => !f)) throw new Error('Not a possible cube');
    // homes' turn counts from the slot's view; the piece itself is turned the other way
    return [found.map((f) => f[0]), found.map((f) => (slots[0].length - f[1]) % slots[0].length)];
  };
  const [cp, co] = read(CORNERS);
  const [ep, eo] = read(EDGES);
  return { cp, co, ep, eo };
}

const HOME = Array.from({ length: 54 }, (_, i) => (i / 9) | 0);
const MOVES = ALL_FACE_MOVES.map((m) => toPieces(MOVE_PERMS[m].map((i) => HOME[i])));

const turned = (c, m) => ({
  cp: m.cp.map((p) => c.cp[p]),
  co: m.cp.map((p, i) => (c.co[p] + m.co[i]) % 3),
  ep: m.ep.map((p) => c.ep[p]),
  eo: m.ep.map((p, i) => (c.eo[p] + m.eo[i]) % 2),
});

// ---------------------------------------------------------------------------
// Coordinates: numbers describing one aspect of the cube, and back again
// ---------------------------------------------------------------------------
const digits = (list, base) => list.slice(0, -1).reduce((n, v) => n * base + v, 0);
function fromDigits(n, base, length) {
  const out = new Array(length).fill(0);
  let sum = 0;
  for (let i = length - 2; i >= 0; i--) {
    out[i] = n % base;
    sum += out[i];
    n = (n / base) | 0;
  }
  out[length - 1] = (base - (sum % base)) % base;
  return out;
}
function rank(perm) {
  let n = 0;
  for (let i = 0; i < perm.length; i++) {
    let smaller = 0;
    for (let j = i + 1; j < perm.length; j++) if (perm[j] < perm[i]) smaller++;
    n = n * (perm.length - i) + smaller;
  }
  return n;
}
function unrank(n, length) {
  const code = [];
  for (let base = 1; base <= length; base++) {
    code.unshift(n % base);
    n = (n / base) | 0;
  }
  const left = Array.from({ length }, (_, i) => i);
  return code.map((c) => left.splice(c, 1)[0]);
}
const MIDDLE = []; // the 495 sets of places the four middle-layer edges can be in, as bit masks
for (let mask = 0; mask < 4096; mask++) if (mask.toString(2).replaceAll('0', '').length === 4) MIDDLE.push(mask);
const MIDDLE_INDEX = new Map(MIDDLE.map((mask, i) => [mask, i]));
const middleOf = (ep) => MIDDLE_INDEX.get(ep.reduce((mask, e, i) => mask | (e > 7 ? 1 << i : 0), 0));
const MIDDLE_HOME = MIDDLE_INDEX.get(0xf00);

const solved = () => toPieces(HOME);
const COORDS = {
  twist: { size: 2187, moves: null, get: (c) => digits(c.co, 3), set: (n) => ({ ...solved(), co: fromDigits(n, 3, 8) }) },
  flip: { size: 2048, moves: null, get: (c) => digits(c.eo, 2), set: (n) => ({ ...solved(), eo: fromDigits(n, 2, 12) }) },
  middle: {
    size: 495,
    moves: null,
    get: (c) => middleOf(c.ep),
    set: (n) => {
      let [other, mid] = [0, 8];
      return { ...solved(), ep: Array.from({ length: 12 }, (_, i) => (MIDDLE[n] & (1 << i) ? mid++ : other++)) };
    },
  },
  corners: { size: 40320, moves: PHASE2, get: (c) => rank(c.cp), set: (n) => ({ ...solved(), cp: unrank(n, 8) }) },
  edges: { size: 40320, moves: PHASE2, get: (c) => rank(c.ep.slice(0, 8)), set: (n) => ({ ...solved(), ep: [...unrank(n, 8), 8, 9, 10, 11] }) },
  slice: { size: 24, moves: PHASE2, get: (c) => rank(c.ep.slice(8)), set: (n) => ({ ...solved(), ep: [0, 1, 2, 3, 4, 5, 6, 7, ...unrank(n, 4).map((v) => v + 8)] }) },
};

function moveTable({ size, moves, get, set }) {
  const table = new Uint16Array(size * 18);
  for (let n = 0; n < size; n++) {
    const c = set(n);
    for (const m of moves ?? MOVES.keys()) table[n * 18 + m] = get(turned(c, MOVES[m]));
  }
  return table;
}

/** Fewest turns needed to bring two coordinates home, for every combination of their values. */
function distances(a, sizeA, homeA, b, sizeB, homeB, moves) {
  const dist = new Uint8Array(sizeA * sizeB).fill(255);
  let layer = [homeA * sizeB + homeB];
  dist[layer[0]] = 0;
  for (let d = 1; layer.length > 0; d++) {
    const next = [];
    for (const i of layer) {
      const x = ((i / sizeB) | 0) * 18;
      const y = (i % sizeB) * 18;
      for (const m of moves) {
        const j = a[x + m] * sizeB + b[y + m];
        if (dist[j] === 255) {
          dist[j] = d;
          next.push(j);
        }
      }
    }
    layer = next;
  }
  return dist;
}

let tables = null;
function getTables() {
  if (tables) return tables;
  const t = Object.fromEntries(Object.entries(COORDS).map(([name, c]) => [name, moveTable(c)]));
  const all = [...MOVES.keys()];
  tables = {
    ...t,
    twistDist: distances(t.twist, 2187, 0, t.middle, 495, MIDDLE_HOME, all),
    flipDist: distances(t.flip, 2048, 0, t.middle, 495, MIDDLE_HOME, all),
    cornerDist: distances(t.corners, 40320, 0, t.slice, 24, 0, PHASE2),
    edgeDist: distances(t.edges, 40320, 0, t.slice, 24, 0, PHASE2),
  };
  return tables;
}

/** Opposite sides commute, so only one order of them is tried. */
const pointless = (m, last) => last >= 0 && (FACE[m] === FACE[last] || (FACE[m] >> 1 === FACE[last] >> 1 && FACE[m] < FACE[last]));

function solve(start) {
  const T = getTables();
  const began = performance.now();
  const path = [];
  let best = null;
  let nodes = 0;
  const late = () => best !== null && (nodes++ & 1023) === 0 && performance.now() - began > BUDGET_MS;
  let stop = false;

  const second = (corners, edges, slice, left, last) => {
    if (corners === 0 && edges === 0 && slice === 0) {
      best = path.slice();
      return true;
    }
    if (Math.max(T.cornerDist[corners * 24 + slice], T.edgeDist[edges * 24 + slice]) > left) return false;
    if (stop || (stop = late())) return false;
    for (const m of PHASE2) {
      if (pointless(m, last)) continue;
      path.push(m);
      const done = second(T.corners[corners * 18 + m], T.edges[edges * 18 + m], T.slice[slice * 18 + m], left - 1, m);
      path.pop();
      if (done) return true;
    }
    return false;
  };

  const first = (twist, flip, middle, left, last) => {
    if (stop || (stop = late())) return;
    if (left === 0) {
      const c = path.reduce((p, m) => turned(p, MOVES[m]), start);
      const [corners, edges, slice] = [COORDS.corners.get(c), COORDS.edges.get(c), COORDS.slice.get(c)];
      const most = Math.min(best ? best.length - 1 - path.length : 18, 12);
      const least = Math.max(T.cornerDist[corners * 24 + slice], T.edgeDist[edges * 24 + slice]);
      for (let n = least; n <= most; n++) if (second(corners, edges, slice, n, last)) break;
      if (best && best.length <= GOOD_LENGTH && performance.now() - began > POLISH_MS) stop = true;
      return;
    }
    for (let m = 0; m < 18; m++) {
      if (pointless(m, last)) continue;
      const [tw, fl, mi] = [T.twist[twist * 18 + m], T.flip[flip * 18 + m], T.middle[middle * 18 + m]];
      if (Math.max(T.twistDist[tw * 495 + mi], T.flipDist[fl * 495 + mi]) > left - 1) continue;
      path.push(m);
      first(tw, fl, mi, left - 1, m);
      path.pop();
      if (stop) return;
    }
  };

  const [twist, flip, middle] = [COORDS.twist.get(start), COORDS.flip.get(start), COORDS.middle.get(start)];
  for (let n = Math.max(T.twistDist[twist * 495 + middle], T.flipDist[flip * 495 + middle]); !stop && n < (best?.length ?? 20); n++) {
    first(twist, flip, middle, n, -1);
  }
  return best.map((m) => ALL_FACE_MOVES[m]);
}

/**
 * @param stickers 54 colour codes (U,R,F,D,L,B order) of a possible cube, white on top and green in front
 * @returns moves from the solved cube to this state; empty when it is solved
 */
export function findScramble(stickers) {
  const goal = [...stickers].join('');
  const home = new Map([0, 1, 2, 3, 4, 5].map((f) => [stickers[f * 9 + 4], f]));
  const scramble = invertMoves(solve(toPieces(Array.from(stickers, (c) => home.get(c)))));
  if (new CubeState().applyMoves(scramble).s.join('') !== goal) throw new Error('No scramble found for this cube');
  return scramble;
}

/** Show the scramble of a cube in an element, or hide the element when there is no cube to describe. */
export async function showScramble(element, stickers, label = 'Scramble') {
  const key = stickers ? [...stickers].join('') : '';
  if (element.dataset.cube === key) return;
  element.dataset.cube = key;
  element.classList.toggle('hidden', !stickers);
  if (!stickers) return;
  const title = document.createElement('span');
  title.textContent = `${label} (white on top, green in front)`;
  const code = document.createElement('code');
  code.textContent = 'working it out…';
  element.replaceChildren(title, code);
  element.title = 'These turns make this cube from a solved one. The turns actually used to scramble it cannot be seen.';
  try {
    const moves = await requestScramble(stickers);
    if (element.dataset.cube === key) code.textContent = moves.join(' ') || 'solved, no turns';
  } catch (err) {
    console.error(err);
    if (element.dataset.cube === key) element.classList.add('hidden');
  }
}

let worker = null;
const waiting = new Map();
let lastId = 0;

/** findScramble() in the background; the first call takes a moment longer to prepare its tables. */
export function requestScramble(stickers) {
  if (!worker) {
    worker = new Worker(new URL('./scramble-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: { id, scramble, error } }) => {
      const { resolve, reject } = waiting.get(id);
      waiting.delete(id);
      if (error) reject(new Error(error));
      else resolve(scramble);
    };
  }
  return new Promise((resolve, reject) => {
    waiting.set(++lastId, { resolve, reject });
    worker.postMessage({ id: lastId, stickers: [...stickers] });
  });
}
