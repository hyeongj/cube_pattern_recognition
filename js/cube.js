/**
 * cube.js — Complete 3x3x3 Rubik's Cube State Engine, Move Simulator & Solver
 *
 * Face indices (54 stickers total, 0..53):
 *   U (Up):    0..8   (Default White 'W')
 *   R (Right): 9..17  (Default Red 'R')
 *   F (Front): 18..26 (Default Green 'G')
 *   D (Down):  27..35 (Default Yellow 'Y')
 *   L (Left):  36..44 (Default Orange 'O')
 *   B (Back):  45..53 (Default Blue 'B')
 *
 * Within each face, stickers are indexed row-major as viewed directly facing that face:
 *   0 1 2
 *   3 4 5
 *   6 7 8
 */

export const FACES = ['U', 'R', 'F', 'D', 'L', 'B'];
export const FACE_OFFSET = { U: 0, R: 9, F: 18, D: 27, L: 36, B: 45 };
export const DEFAULT_FACE_COLOR = { U: 'W', R: 'R', F: 'G', D: 'Y', L: 'O', B: 'B' };

export const COLOR_NAMES = {
  W: 'White',
  Y: 'Yellow',
  G: 'Green',
  B: 'Blue',
  R: 'Red',
  O: 'Orange',
  X: 'Unknown',
};

export const COLOR_HEX = {
  W: '#f8fafc',
  Y: '#facc15',
  G: '#22c55e',
  B: '#2563eb',
  R: '#ef4444',
  O: '#f97316',
  X: '#475569',
};

export const OPPOSITE_COLOR = {
  W: 'Y', Y: 'W',
  G: 'B', B: 'G',
  R: 'O', O: 'R',
};

export const ALL_FACE_MOVES = [
  'U', "U'", 'U2',
  'D', "D'", 'D2',
  'R', "R'", 'R2',
  'L', "L'", 'L2',
  'F', "F'", 'F2',
  'B', "B'", 'B2',
];

export const ALL_ROTATIONS = ['x', "x'", 'x2', 'y', "y'", 'y2', 'z', "z'", 'z2'];

/**
 * Helper to create a 54-element permutation array from cycles.
 * In cycle [a, b, c, d]: value at a moves to b, b->c, c->d, d->a.
 * So newState[b] = oldState[a].
 */
function buildPermutation(cycles) {
  const perm = Array.from({ length: 54 }, (_, i) => i);
  for (const cycle of cycles) {
    for (let i = 0; i < cycle.length; i++) {
      const src = cycle[i];
      const dst = cycle[(i + 1) % cycle.length];
      perm[dst] = src;
    }
  }
  return perm;
}

function composePerm(p1, p2) {
  // Apply p1 then p2: out[i] = in[p1[p2[i]]]
  const out = new Array(54);
  for (let i = 0; i < 54; i++) {
    out[i] = p1[p2[i]];
  }
  return out;
}

function faceCW(face) {
  const o = FACE_OFFSET[face];
  return [
    [o + 0, o + 2, o + 8, o + 6],
    [o + 1, o + 5, o + 7, o + 3],
  ];
}

function faceCCW(face) {
  const o = FACE_OFFSET[face];
  return [
    [o + 0, o + 6, o + 8, o + 2],
    [o + 1, o + 3, o + 7, o + 5],
  ];
}

// Quarter-turn clockwise permutations verified in standard WCA orientation:
// U=top, F=front, R=right, L=left, D=bottom, B=back.
const BASE_PERMS = {
  U: buildPermutation([
    ...faceCW('U'),
    // F top -> L top -> B top -> R top -> F top
    [18, 36, 45, 9],
    [19, 37, 46, 10],
    [20, 38, 47, 11],
  ]),
  D: buildPermutation([
    ...faceCW('D'),
    // F bottom -> R bottom -> B bottom -> L bottom -> F bottom
    [24, 15, 51, 42],
    [25, 16, 52, 43],
    [26, 17, 53, 44],
  ]),
  R: buildPermutation([
    ...faceCW('R'),
    // F right col -> U right col -> B left col (reversed) -> D right col -> F right col
    [20, 2, 51, 29],
    [23, 5, 48, 32],
    [26, 8, 45, 35],
  ]),
  L: buildPermutation([
    ...faceCW('L'),
    // U left col -> F left col -> D left col -> B right col (reversed) -> U left col
    [0, 18, 27, 53],
    [3, 21, 30, 50],
    [6, 24, 33, 47],
  ]),
  F: buildPermutation([
    ...faceCW('F'),
    // U bottom row -> R left col -> D top row (reversed) -> L right col (reversed) -> U bottom row
    [6, 9, 29, 44],
    [7, 12, 28, 41],
    [8, 15, 27, 38],
  ]),
  B: buildPermutation([
    ...faceCW('B'),
    // U top row -> L left col (reversed) -> D bottom row (reversed) -> R right col -> U top row
    [0, 42, 35, 11],
    [1, 39, 34, 14],
    [2, 36, 33, 17],
  ]),
  // Slice moves: M follows L, E follows D, S follows F
  M: buildPermutation([
    [1, 19, 28, 52],
    [4, 22, 31, 49],
    [7, 25, 34, 46],
  ]),
  E: buildPermutation([
    [21, 12, 48, 39],
    [22, 13, 49, 40],
    [23, 14, 50, 41],
  ]),
  S: buildPermutation([
    [3, 10, 32, 43],
    [4, 13, 31, 40],
    [5, 16, 30, 37],
  ]),
};

// Whole-cube rotations derived from exact compositions so they are 100% consistent:
// x follows R (R, M', L')
// y follows U (U, E', D')
// z follows F (F, S, B')
const invPerm = (p) => {
  const inv = new Array(54);
  for (let i = 0; i < 54; i++) inv[p[i]] = i;
  return inv;
};

BASE_PERMS.x = composePerm(composePerm(BASE_PERMS.R, invPerm(BASE_PERMS.M)), invPerm(BASE_PERMS.L));
BASE_PERMS.y = composePerm(composePerm(BASE_PERMS.U, invPerm(BASE_PERMS.E)), invPerm(BASE_PERMS.D));
BASE_PERMS.z = composePerm(composePerm(BASE_PERMS.F, BASE_PERMS.S), invPerm(BASE_PERMS.B));

// Wide moves
BASE_PERMS.r = composePerm(BASE_PERMS.R, invPerm(BASE_PERMS.M));
BASE_PERMS.l = composePerm(BASE_PERMS.L, BASE_PERMS.M);
BASE_PERMS.u = composePerm(BASE_PERMS.U, invPerm(BASE_PERMS.E));
BASE_PERMS.d = composePerm(BASE_PERMS.D, BASE_PERMS.E);
BASE_PERMS.f = composePerm(BASE_PERMS.F, BASE_PERMS.S);
BASE_PERMS.b = composePerm(BASE_PERMS.B, invPerm(BASE_PERMS.S));

export const MOVE_PERMS = {};
for (const [base, perm] of Object.entries(BASE_PERMS)) {
  const perm2 = composePerm(perm, perm);
  const perm3 = composePerm(perm2, perm);
  MOVE_PERMS[base] = perm;
  MOVE_PERMS[`${base}2`] = perm2;
  MOVE_PERMS[`${base}'`] = perm3;
}

export class CubeState {
  constructor(stickers = null) {
    if (stickers) {
      if (stickers.length !== 54) {
        throw new Error(`CubeState requires 54 stickers, got ${stickers.length}`);
      }
      this.s = Array.from(stickers);
    } else {
      this.s = [];
      for (const f of FACES) {
        for (let i = 0; i < 9; i++) {
          this.s.push(DEFAULT_FACE_COLOR[f]);
        }
      }
    }
  }

  clone() {
    return new CubeState(this.s);
  }

  toString() {
    return this.s.join('');
  }

  equals(other) {
    for (let i = 0; i < 54; i++) {
      if (this.s[i] !== other.s[i]) return false;
    }
    return true;
  }

  getFace(face) {
    const o = FACE_OFFSET[face];
    return this.s.slice(o, o + 9);
  }

  setFace(face, arr9) {
    const o = FACE_OFFSET[face];
    for (let i = 0; i < 9; i++) {
      this.s[o + i] = arr9[i];
    }
    return this;
  }

  getCenter(face) {
    return this.s[FACE_OFFSET[face] + 4];
  }

  applyMove(move) {
    const perm = MOVE_PERMS[move];
    if (!perm) {
      throw new Error(`Unknown cube move: "${move}"`);
    }
    const next = new Array(54);
    for (let i = 0; i < 54; i++) {
      next[i] = this.s[perm[i]];
    }
    this.s = next;
    return this;
  }

  applyMoves(moves) {
    const list = Array.isArray(moves) ? moves : parseMoveString(moves);
    for (const m of list) {
      this.applyMove(m);
    }
    return this;
  }

  isSolved() {
    for (const f of FACES) {
      const o = FACE_OFFSET[f];
      const c = this.s[o + 4];
      for (let i = 0; i < 9; i++) {
        if (this.s[o + i] !== c) return false;
      }
    }
    return true;
  }

  /**
   * Count solved stickers relative to each face's center color (0..54).
   */
  solvedStickerCount() {
    let count = 0;
    for (const f of FACES) {
      const o = FACE_OFFSET[f];
      const c = this.s[o + 4];
      for (let i = 0; i < 9; i++) {
        if (this.s[o + i] === c) count++;
      }
    }
    return count;
  }

  /**
   * Analyze which CFOP / Beginner milestones are solved on the current orientation.
   * Supports any cross face (automatically picks the most-complete bottom/reference face, defaulting to D).
   */
  evaluateProgress(crossFace = 'D') {
    const cD = this.getCenter('D');
    const cU = this.getCenter('U');
    const cF = this.getCenter('F');
    const cR = this.getCenter('R');
    const cB = this.getCenter('B');
    const cL = this.getCenter('L');

    // Bottom (D) Cross: 4 edges (D1/F7, D5/R7, D7/B7, D3/L7)
    const crossEdges = [
      this.s[28] === cD && this.s[25] === cF,
      this.s[32] === cD && this.s[16] === cR,
      this.s[34] === cD && this.s[52] === cB,
      this.s[30] === cD && this.s[43] === cL,
    ];
    const crossCount = crossEdges.filter(Boolean).length;
    const crossSolved = crossCount === 4;

    // Bottom corners (4)
    const dCorners = [
      this.s[27] === cD && this.s[24] === cF && this.s[44] === cL, // DFL
      this.s[29] === cD && this.s[26] === cF && this.s[15] === cR, // DFR
      this.s[35] === cD && this.s[17] === cR && this.s[51] === cB, // DBR
      this.s[33] === cD && this.s[53] === cB && this.s[42] === cL, // DBL
    ];
    const firstLayerCornersCount = dCorners.filter(Boolean).length;
    const firstLayerSolved = crossSolved && firstLayerCornersCount === 4;

    // Middle-layer edges (4)
    const midEdges = [
      this.s[21] === cF && this.s[41] === cL, // FL
      this.s[23] === cF && this.s[12] === cR, // FR
      this.s[14] === cR && this.s[48] === cB, // BR
      this.s[50] === cB && this.s[39] === cL, // BL
    ];
    const midEdgesCount = midEdges.filter(Boolean).length;

    // F2L pairs (corner + matching middle edge)
    const f2lPairs = [
      dCorners[0] && midEdges[0],
      dCorners[1] && midEdges[1],
      dCorners[2] && midEdges[2],
      dCorners[3] && midEdges[3],
    ];
    const f2lPairCount = f2lPairs.filter(Boolean).length;
    const f2lSolved = crossSolved && f2lPairCount === 4;

    // OLL: All 9 stickers on U face match U center
    const uFace = this.getFace('U');
    const uMatchCount = uFace.filter((c) => c === cU).length;
    const uEdgesOriented = [1, 3, 5, 7].filter((i) => uFace[i] === cU).length;
    const ollCrossSolved = f2lSolved && uEdgesOriented === 4;
    const ollSolved = f2lSolved && uMatchCount === 9;

    // PLL / Solved
    const solved = this.isSolved();

    return {
      crossFace,
      crossCount,
      crossSolved,
      firstLayerCornersCount,
      firstLayerSolved,
      midEdgesCount,
      f2lPairCount,
      f2lSolved,
      uEdgesOriented,
      ollCrossSolved,
      uMatchCount,
      ollSolved,
      solved,
      solvedStickers: this.solvedStickerCount(),
    };
  }
}

export function parseMoveString(str) {
  if (!str) return [];
  return str
    .trim()
    .split(/\s+/)
    .filter((tok) => tok && MOVE_PERMS[tok]);
}

export function invertMove(move) {
  if (move.endsWith('2')) return move;
  if (move.endsWith("'")) return move.slice(0, -1);
  return `${move}'`;
}

export function invertMoves(moves) {
  return [...moves].reverse().map(invertMove);
}

export function moveQuarterTurns(move) {
  if (move.endsWith('2')) return 2;
  if (move.endsWith("'")) return 3;
  return 1;
}

export function makeMove(base, turns) {
  const t = ((turns % 4) + 4) % 4;
  if (t === 0) return null;
  if (t === 1) return base;
  if (t === 2) return `${base}2`;
  return `${base}'`;
}

/**
 * Simplify consecutive same-face moves (e.g., R R -> R2, U U' -> nothing)
 * and commutative opposite-face merges (e.g., R L R -> R2 L).
 */
export function simplifyMoves(moves) {
  const OPP = { U: 'D', D: 'U', R: 'L', L: 'R', F: 'B', B: 'F' };
  const stack = [];
  for (const m of moves) {
    if (!MOVE_PERMS[m]) continue;
    const base = m.replace(/['2]$/, '');
    const turns = moveQuarterTurns(m);

    // Check if merges with top
    if (stack.length > 0 && stack[stack.length - 1].base === base) {
      stack[stack.length - 1].turns = (stack[stack.length - 1].turns + turns) % 4;
      if (stack[stack.length - 1].turns === 0) stack.pop();
      continue;
    }
    // Check if commutes over opposite face to merge with stack[-2]
    if (
      stack.length >= 2 &&
      OPP[base] &&
      stack[stack.length - 1].base === OPP[base] &&
      stack[stack.length - 2].base === base
    ) {
      stack[stack.length - 2].turns = (stack[stack.length - 2].turns + turns) % 4;
      if (stack[stack.length - 2].turns === 0) {
        stack.splice(stack.length - 2, 1);
      }
      continue;
    }
    stack.push({ base, turns });
  }
  return stack.map((item) => makeMove(item.base, item.turns)).filter(Boolean);
}

/**
 * Generate a valid random scramble of length n (no redundant same/opposite axis repeats).
 */
export function generateScramble(length = 12, seed = null) {
  let rng = Math.random;
  if (seed !== null) {
    let s = seed >>> 0;
    rng = () => {
      s = (1664525 * s + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }
  const faces = ['U', 'D', 'R', 'L', 'F', 'B'];
  const axis = { U: 0, D: 0, R: 1, L: 1, F: 2, B: 2 };
  const mods = ['', "'", '2'];
  const moves = [];
  let prevFace = null;
  let prevAxis = -1;
  let prevPrevAxis = -1;

  for (let i = 0; i < length; i++) {
    const candidates = faces.filter((f) => {
      if (f === prevFace) return false;
      if (axis[f] === prevAxis && axis[f] === prevPrevAxis) return false;
      return true;
    });
    const f = candidates[Math.floor(rng() * candidates.length)];
    const mod = mods[Math.floor(rng() * mods.length)];
    moves.push(f + mod);
    prevPrevAxis = prevAxis;
    prevAxis = axis[f];
    prevFace = f;
  }
  return moves;
}

// ============================================================================
// Deterministic Human-Style Layer-by-Layer (LBL / Beginner-CFOP) Solver
// Solves ANY valid 3x3x3 cube state into structured, human-understandable stages!
// ============================================================================

/**
 * Helper: map a relative move (with frontFace in ['F','R','B','L']) to absolute cube move.
 */
const Y_RING = ['F', 'R', 'B', 'L'];
function relMove(move, frontIdx) {
  const base = move[0];
  const suffix = move.slice(1);
  if (base === 'U' || base === 'D') return move;
  const idx = Y_RING.indexOf(base);
  if (idx === -1) return move;
  return Y_RING[(idx + frontIdx) % 4] + suffix;
}

function applyRel(cube, seqStr, frontIdx, outMoves) {
  const raw = parseMoveString(seqStr);
  for (const m of raw) {
    const abs = relMove(m, frontIdx);
    cube.applyMove(abs);
    outMoves.push(abs);
  }
}

/**
 * Find the 2-sticker edge containing colors (c1, c2).
 * Returns { pos: [idxA, idxB], colors: [s[idxA], s[idxB]], faces: [faceA, faceB] }
 */
export const EDGE_DEFS = [
  { name: 'UF', idx: [7, 19], faces: ['U', 'F'] },
  { name: 'UR', idx: [5, 10], faces: ['U', 'R'] },
  { name: 'UB', idx: [1, 46], faces: ['U', 'B'] },
  { name: 'UL', idx: [3, 37], faces: ['U', 'L'] },
  { name: 'DF', idx: [28, 25], faces: ['D', 'F'] },
  { name: 'DR', idx: [32, 16], faces: ['D', 'R'] },
  { name: 'DB', idx: [34, 52], faces: ['D', 'B'] },
  { name: 'DL', idx: [30, 43], faces: ['D', 'L'] },
  { name: 'FR', idx: [23, 12], faces: ['F', 'R'] },
  { name: 'RB', idx: [14, 48], faces: ['R', 'B'] },
  { name: 'BL', idx: [50, 39], faces: ['B', 'L'] },
  { name: 'LF', idx: [41, 21], faces: ['L', 'F'] },
];

export const CORNER_DEFS = [
  { name: 'UFR', idx: [8, 20, 9], faces: ['U', 'F', 'R'] },
  { name: 'URB', idx: [2, 11, 45], faces: ['U', 'R', 'B'] },
  { name: 'UBL', idx: [0, 47, 36], faces: ['U', 'B', 'L'] },
  { name: 'ULF', idx: [6, 38, 18], faces: ['U', 'L', 'F'] },
  { name: 'DFR', idx: [29, 26, 15], faces: ['D', 'F', 'R'] },
  { name: 'DRB', idx: [35, 17, 51], faces: ['D', 'R', 'B'] },
  { name: 'DBL', idx: [33, 53, 42], faces: ['D', 'B', 'L'] },
  { name: 'DLF', idx: [27, 44, 24], faces: ['D', 'L', 'F'] },
];

function findEdge(cube, c1, c2) {
  for (const e of EDGE_DEFS) {
    const a = cube.s[e.idx[0]];
    const b = cube.s[e.idx[1]];
    if ((a === c1 && b === c2) || (a === c2 && b === c1)) {
      return {
        ...e,
        c1Face: a === c1 ? e.faces[0] : e.faces[1],
        c2Face: a === c1 ? e.faces[1] : e.faces[0],
      };
    }
  }
  return null;
}

function findCorner(cube, c1, c2, c3) {
  const target = [c1, c2, c3].sort().join('');
  for (const co of CORNER_DEFS) {
    const cols = co.idx.map((i) => cube.s[i]);
    if ([...cols].sort().join('') === target) {
      return {
        ...co,
        colors: cols,
        c1Face: co.faces[cols.indexOf(c1)],
      };
    }
  }
  return null;
}

/**
 * Solve any valid 3x3x3 CubeState using a clean, deterministic Layer-by-Layer method.
 * Returns { solved: boolean, moves: string[], stages: { cross, firstCorners, middleEdges, ollCross, ollCorners, pll } }
 */
export function solveCubeHuman(initialCube) {
  const cube = initialCube.clone();
  const stages = {
    cross: [],
    firstCorners: [],
    middleEdges: [],
    ollCross: [],
    ollCorners: [],
    pll: [],
  };

  if (cube.isSolved()) {
    return { solved: true, moves: [], stages };
  }

  const cD = cube.getCenter('D');
  const cU = cube.getCenter('U');
  const sideColors = Y_RING.map((f) => cube.getCenter(f)); // [cF, cR, cB, cL]

  // --- STAGE 1: D-FACE CROSS ---
  const crossTargets = [
    { frontIdx: 0, edgeName: 'DF', dIdx: 28, sIdx: 25, color: sideColors[0] },
    { frontIdx: 1, edgeName: 'DR', dIdx: 32, sIdx: 16, color: sideColors[1] },
    { frontIdx: 2, edgeName: 'DB', dIdx: 34, sIdx: 52, color: sideColors[2] },
    { frontIdx: 3, edgeName: 'DL', dIdx: 30, sIdx: 43, color: sideColors[3] },
  ];

  for (let t = 0; t < 4; t++) {
    const target = crossTargets[t];
    let guard = 0;
    while (!(cube.s[target.dIdx] === cD && cube.s[target.sIdx] === target.color) && guard++ < 12) {
      const e = findEdge(cube, cD, target.color);
      if (!e) break;

      if (e.faces.includes('D')) {
        // Edge is in D layer (either wrong slot or flipped). Pop it to U layer!
        const sideFace = e.faces.find((f) => f !== 'D');
        const fi = Y_RING.indexOf(sideFace);
        applyRel(cube, 'F2', fi, stages.cross);
      } else if (!e.faces.includes('U')) {
        // Edge is in middle layer (FR, RB, BL, LF). Pop it to U without breaking already solved cross edges.
        // Choose the face of e that puts it up safely; restore it after moving U.
        const f0 = e.faces[0];
        const f1 = e.faces[1];
        const fi0 = Y_RING.indexOf(f0);
        // Check if it's in the FR slot relative to fi0 or fi1
        const relRight = Y_RING[(fi0 + 1) % 4] === f1 ? fi0 : Y_RING.indexOf(f1);
        applyRel(cube, "R U R'", relRight, stages.cross);
      } else {
        // Edge is in U layer! Rotate U until it's above target.frontIdx
        const sideFace = e.faces.find((f) => f !== 'U');
        const curIdx = Y_RING.indexOf(sideFace);
        const diff = (curIdx - target.frontIdx + 4) % 4;
        if (diff === 1) applyRel(cube, 'U', 0, stages.cross);
        else if (diff === 2) applyRel(cube, 'U2', 0, stages.cross);
        else if (diff === 3) applyRel(cube, "U'", 0, stages.cross);

        // Now edge is at UF relative to target.frontIdx
        const eNow = findEdge(cube, cD, target.color);
        if (eNow.c1Face === 'U') {
          // D-color is on U -> simple F2 inserts it properly!
          applyRel(cube, 'F2', target.frontIdx, stages.cross);
        } else {
          // D-color is on Front -> insert via U' R' F R (preserves other D cross edges!)
          applyRel(cube, "U' R' F R", target.frontIdx, stages.cross);
        }
      }
    }
  }

  // --- STAGE 2: FIRST LAYER (D) CORNERS ---
  const cornerSlots = [
    { frontIdx: 0, name: 'DFR', cA: sideColors[0], cB: sideColors[1], idx: [29, 26, 15] },
    { frontIdx: 1, name: 'DRB', cA: sideColors[1], cB: sideColors[2], idx: [35, 17, 51] },
    { frontIdx: 2, name: 'DBL', cA: sideColors[2], cB: sideColors[3], idx: [33, 53, 42] },
    { frontIdx: 3, name: 'DLF', cA: sideColors[3], cB: sideColors[0], idx: [27, 44, 24] },
  ];

  for (const slot of cornerSlots) {
    let guard = 0;
    const isSlotSolved = () =>
      cube.s[slot.idx[0]] === cD &&
      cube.s[slot.idx[1]] === slot.cA &&
      cube.s[slot.idx[2]] === slot.cB;

    while (!isSlotSolved() && guard++ < 15) {
      const co = findCorner(cube, cD, slot.cA, slot.cB);
      if (!co) break;

      if (co.faces.includes('D')) {
        // In D layer (wrong slot or misoriented): extract from its DFR-relative slot using R U R'
        const slotIdx = cornerSlots.findIndex((s) => s.name === co.name);
        applyRel(cube, "R U R'", slotIdx, stages.firstCorners);
      } else {
        // In U layer: position at UFR relative to slot.frontIdx
        const uCornerOrder = ['UFR', 'URB', 'UBL', 'ULF'];
        const curIdx = uCornerOrder.indexOf(co.name);
        const diff = (curIdx - slot.frontIdx + 4) % 4;
        if (diff === 1) applyRel(cube, 'U', 0, stages.firstCorners);
        else if (diff === 2) applyRel(cube, 'U2', 0, stages.firstCorners);
        else if (diff === 3) applyRel(cube, "U'", 0, stages.firstCorners);

        // Now corner is directly above slot.frontIdx's DFR slot!
        const coNow = findCorner(cube, cD, slot.cA, slot.cB);
        const rightFace = Y_RING[(slot.frontIdx + 1) % 4];
        const frontFace = Y_RING[slot.frontIdx];
        if (coNow.c1Face === rightFace) {
          applyRel(cube, "R U R'", slot.frontIdx, stages.firstCorners);
        } else if (coNow.c1Face === frontFace) {
          applyRel(cube, "U R U' R'", slot.frontIdx, stages.firstCorners);
        } else {
          // D color facing U: R U2 R' U' R U R'
          applyRel(cube, "R U2 R' U' R U R'", slot.frontIdx, stages.firstCorners);
        }
      }
    }
  }

  // --- STAGE 3: MIDDLE LAYER EDGES ---
  const midSlots = [
    { frontIdx: 0, name: 'FR', cF: sideColors[0], cR: sideColors[1], idx: [23, 12] },
    { frontIdx: 1, name: 'RB', cF: sideColors[1], cR: sideColors[2], idx: [14, 48] },
    { frontIdx: 2, name: 'BL', cF: sideColors[2], cR: sideColors[3], idx: [50, 39] },
    { frontIdx: 3, name: 'LF', cF: sideColors[3], cR: sideColors[0], idx: [41, 21] },
  ];

  for (const slot of midSlots) {
    let guard = 0;
    const isMidSolved = () => cube.s[slot.idx[0]] === slot.cF && cube.s[slot.idx[1]] === slot.cR;

    while (!isMidSolved() && guard++ < 10) {
      const e = findEdge(cube, slot.cF, slot.cR);
      if (!e) break;

      if (!e.faces.includes('U')) {
        // Trapped in middle layer (wrong slot or flipped): kick out using right-insert algorithm
        const slotIdx = midSlots.findIndex((s) => s.name === e.name);
        applyRel(cube, "U R U' R' U' F' U F", slotIdx, stages.middleEdges);
      } else {
        // In U layer! Find which color is on the side face (non-U)
        const sideFace = e.faces.find((f) => f !== 'U');
        const sideIdx = Y_RING.indexOf(sideFace);
        const sideStickerColor = e.c1Face === sideFace ? slot.cF : slot.cR;
        const targetCenterIdx = sideColors.indexOf(sideStickerColor);

        // Align side sticker with its matching center
        const diff = (sideIdx - targetCenterIdx + 4) % 4;
        if (diff === 1) applyRel(cube, 'U', 0, stages.middleEdges);
        else if (diff === 2) applyRel(cube, 'U2', 0, stages.middleEdges);
        else if (diff === 3) applyRel(cube, "U'", 0, stages.middleEdges);

        // Decide whether to insert to the right or left of targetCenterIdx
        if (targetCenterIdx === slot.frontIdx) {
          // Insert to the RIGHT
          applyRel(cube, "U R U' R' U' F' U F", targetCenterIdx, stages.middleEdges);
        } else {
          // Insert to the LEFT
          applyRel(cube, "U' L' U L U F U' F'", targetCenterIdx, stages.middleEdges);
        }
      }
    }
  }

  // --- STAGE 4: OLL CROSS (Orient Last Layer Edges) ---
  {
    let guard = 0;
    while (guard++ < 8) {
      const u = cube.getFace('U');
      const eU = u[1] === cU; // UB
      const eR = u[5] === cU; // UR
      const eD = u[7] === cU; // UF
      const eL = u[3] === cU; // UL
      const count = [eU, eR, eD, eL].filter(Boolean).length;
      if (count === 4) break;
      if (count === 0) {
        // Dot -> F R U R' U' F'
        applyRel(cube, "F R U R' U' F'", 0, stages.ollCross);
      } else if (eL && eR) {
        // Horizontal line -> F R U R' U' F'
        applyRel(cube, "F R U R' U' F'", 0, stages.ollCross);
      } else if (eU && eD) {
        // Vertical line -> U then F R U R' U' F'
        applyRel(cube, "U F R U R' U' F'", 0, stages.ollCross);
      } else {
        // L-shape -> orient to 9 o'clock & 12 o'clock (UL and UB) then F R U R' U' F'
        if (eU && eL) applyRel(cube, "F R U R' U' F'", 0, stages.ollCross);
        else if (eU && eR) applyRel(cube, "U' F R U R' U' F'", 0, stages.ollCross);
        else if (eR && eD) applyRel(cube, "U2 F R U R' U' F'", 0, stages.ollCross);
        else if (eD && eL) applyRel(cube, "U F R U R' U' F'", 0, stages.ollCross);
        else applyRel(cube, "F R U R' U' F'", 0, stages.ollCross);
      }
    }
  }

  // --- STAGE 5: OLL CORNERS (Sune-based orientation of U corners) ---
  {
    let guard = 0;
    while (guard++ < 12) {
      const u = cube.getFace('U');
      const cStatus = [u[6] === cU, u[8] === cU, u[2] === cU, u[0] === cU]; // ULF, UFR, URB, UBL
      const count = cStatus.filter(Boolean).length;
      if (count === 4) break;

      if (count === 1) {
        // Put the 1 oriented corner at ULF (front-left) and choose Sune vs Antisune for 1-look finish!
        const orientedIdx = cStatus.indexOf(true);
        const uTurns = [0, 1, 2, 3][orientedIdx];
        if (uTurns === 1) applyRel(cube, 'U', 0, stages.ollCorners);
        else if (uTurns === 2) applyRel(cube, 'U2', 0, stages.ollCorners);
        else if (uTurns === 3) applyRel(cube, "U'", 0, stages.ollCorners);

        const trySune = cube.clone().applyMoves("R U R' U R U2 R'");
        if (trySune.getFace('U').every((c) => c === cU)) {
          applyRel(cube, "R U R' U R U2 R'", 0, stages.ollCorners);
        } else {
          // Antisune from URB: align oriented corner to URB (U2 from ULF) and run R U2 R' U' R U' R'
          const tryAnti = cube.clone().applyMoves("U2 R U2 R' U' R U' R'");
          if (tryAnti.getFace('U').every((c) => c === cU)) {
            applyRel(cube, "U2 R U2 R' U' R U' R'", 0, stages.ollCorners);
          } else {
            applyRel(cube, "R U R' U R U2 R'", 0, stages.ollCorners);
          }
        }
      } else if (count === 0) {
        // Cross case: put a U-sticker facing Left on ULF (s[38] === cU)
        let rot = 0;
        for (let r = 0; r < 4; r++) {
          if (cube.s[38] === cU) break;
          applyRel(cube, 'U', 0, stages.ollCorners);
          rot++;
        }
        applyRel(cube, "R U R' U R U2 R'", 0, stages.ollCorners);
      } else {
        // 2 oriented corners: put an unoriented corner with U-sticker on Front at ULF (s[18] === cU)
        for (let r = 0; r < 4; r++) {
          if (cube.s[18] === cU) break;
          applyRel(cube, 'U', 0, stages.ollCorners);
        }
        applyRel(cube, "R U R' U R U2 R'", 0, stages.ollCorners);
      }
    }
  }

  // --- STAGE 6: PLL (2-Look PLL: Corners then Edges) ---
  {
    // 6a. Permute U Corners using Aa/Jb-style headlights swap: R' F R' B2 R F' R' B2 R2
    // Wait: let's verify standard headlights swap: puts headlights in Back!
    // Standard corner swap with headlights at B (UBL & URB match): R' F R' B2 R F' R' B2 R2 swaps UFR and ULF?
    // Let's use T-Perm (R U R' U' R' F R2 U' R' U' R U R' F') which swaps UFR <-> URB (right side) & UL <-> UR!
    // With headlights on LEFT (ULF & UBL match), T-Perm solves ALL corners immediately!
    let guard = 0;
    const cornersSolvedRel = () =>
      cube.s[18] === cube.s[20] &&
      cube.s[9] === cube.s[11] &&
      cube.s[45] === cube.s[47] &&
      cube.s[36] === cube.s[38];

    while (!cornersSolvedRel() && guard++ < 6) {
      // Find headlights (two matching corner stickers on the same side)
      const pairs = [
        { side: 'L', match: cube.s[36] === cube.s[38] },
        { side: 'F', match: cube.s[18] === cube.s[20] },
        { side: 'R', match: cube.s[9] === cube.s[11] },
        { side: 'B', match: cube.s[45] === cube.s[47] },
      ];
      const hl = pairs.findIndex((p) => p.match);
      if (hl === 1) applyRel(cube, 'U', 0, stages.pll); // F -> L
      else if (hl === 2) applyRel(cube, 'U2', 0, stages.pll); // R -> L
      else if (hl === 3) applyRel(cube, "U'", 0, stages.pll); // B -> L
      // Apply T-Perm (swaps UFR & URB on the right)
      applyRel(cube, "R U R' U' R' F R2 U' R' U' R U R' F'", 0, stages.pll);
    }

    // Align corners with centers (AUF)
    for (let r = 0; r < 4; r++) {
      if (cube.s[18] === sideColors[0]) break;
      applyRel(cube, 'U', 0, stages.pll);
    }

    // 6b. Permute U Edges using Ua-Perm (R U' R U R U R U' R' U' R2) - cycles UF->UL->UR->UF with solved bar at B!
    let eGuard = 0;
    while (!cube.isSolved() && eGuard++ < 6) {
      // Check if any side has a full solved bar (s[19]===s[18], etc.)
      const barF = cube.s[19] === cube.s[18];
      const barR = cube.s[10] === cube.s[9];
      const barB = cube.s[46] === cube.s[45];
      const barL = cube.s[37] === cube.s[36];

      let frontIdx = 0;
      if (barB) frontIdx = 0; // solved bar at Back
      else if (barL) frontIdx = 1; // solved bar at Left -> R is Front
      else if (barF) frontIdx = 2; // solved bar at Front -> B is Front
      else if (barR) frontIdx = 3; // solved bar at Right -> L is Front

      // Pick Ua-Perm or Ub-Perm dynamically so 3-cycles always finish in 1 algorithm!
      const uaMoves = parseMoveString("R U' R U R U R U' R' U' R2").map((m) => relMove(m, frontIdx));
      const ubMoves = parseMoveString("R2 U R U R' U' R' U' R' U R'").map((m) => relMove(m, frontIdx));
      if (cube.clone().applyMoves(ubMoves).isSolved()) {
        applyRel(cube, "R2 U R U R' U' R' U' R' U R'", frontIdx, stages.pll);
      } else {
        applyRel(cube, "R U' R U R U R U' R' U' R2", frontIdx, stages.pll);
      }
    }

    // Final AUF just in case
    for (let r = 0; r < 4; r++) {
      if (cube.isSolved()) break;
      applyRel(cube, 'U', 0, stages.pll);
    }
  }

  // Simplify each stage independently so explanations stay crisp
  for (const k of Object.keys(stages)) {
    stages[k] = simplifyMoves(stages[k]);
  }
  const allMoves = simplifyMoves([
    ...stages.cross,
    ...stages.firstCorners,
    ...stages.middleEdges,
    ...stages.ollCross,
    ...stages.ollCorners,
    ...stages.pll,
  ]);

  return {
    solved: cube.isSolved(),
    moves: allMoves,
    stages,
  };
}

// ============================================================================
// Beginner-Friendly Validation & Simple Hand-Instruction Guided Solver
// ============================================================================

/**
 * Validate whether a scanned 54-sticker CubeState represents a real, solvable Rubik's Cube.
 * Returns { valid: boolean, errors: string[], badIndices: number[], colorCounts: Record<string, number> }
 */
export function validateCubeState(cube) {
  const errors = [];
  const badIndices = new Set();
  const colorCounts = { W: 0, Y: 0, G: 0, B: 0, R: 0, O: 0, X: 0 };

  for (let i = 0; i < 54; i++) {
    const c = cube.s[i] || 'X';
    colorCounts[c] = (colorCounts[c] || 0) + 1;
    if (c === 'X') badIndices.add(i);
  }

  if (colorCounts.X > 0) {
    errors.push(`${colorCounts.X} sticker${colorCounts.X > 1 ? 's are' : ' is'} still unscanned. Scan all 6 faces first.`);
    return { valid: false, errors, badIndices: [...badIndices], colorCounts };
  }

  // Check centers are 6 distinct valid colors
  const centers = FACES.map((f) => ({ face: f, idx: FACE_OFFSET[f] + 4, color: cube.getCenter(f) }));
  const seenCenters = new Map();
  for (const ce of centers) {
    if (seenCenters.has(ce.color)) {
      errors.push(`Two center stickers have the same color (${COLOR_NAMES[ce.color]}). Each center must be unique.`);
      badIndices.add(ce.idx);
      badIndices.add(seenCenters.get(ce.color));
    } else {
      seenCenters.set(ce.color, ce.idx);
    }
  }

  // Check exact 9 stickers per color
  const tooMany = [];
  const tooFew = [];
  for (const code of ['W', 'Y', 'G', 'B', 'R', 'O']) {
    if (colorCounts[code] > 9) tooMany.push(`${COLOR_NAMES[code]} (${colorCounts[code]}/9)`);
    if (colorCounts[code] < 9) tooFew.push(`${COLOR_NAMES[code]} (${colorCounts[code]}/9)`);
  }
  if (tooMany.length > 0 || tooFew.length > 0) {
    errors.push(
      `Color count mismatch — too many: ${tooMany.join(', ') || 'none'}; missing: ${tooFew.join(', ') || 'none'}. Tap any misread sticker on the cube map to fix it.`
    );
    return { valid: false, errors, badIndices: [...badIndices], colorCounts };
  }

  if (errors.length > 0) {
    return { valid: false, errors, badIndices: [...badIndices], colorCounts };
  }

  // Build expected 12 edge color-pairs and 8 corner color-triples from the 6 center colors
  const centerOf = (f) => cube.getCenter(f);
  const expectedEdges = new Set(EDGE_DEFS.map((e) => [centerOf(e.faces[0]), centerOf(e.faces[1])].sort().join('')));
  const seenEdges = new Set();
  for (const e of EDGE_DEFS) {
    const a = cube.s[e.idx[0]];
    const b = cube.s[e.idx[1]];
    const key = [a, b].sort().join('');
    if (!expectedEdges.has(key) || seenEdges.has(key)) {
      badIndices.add(e.idx[0]);
      badIndices.add(e.idx[1]);
      errors.push(`Edge piece ${e.name} has invalid/duplicate colors (${COLOR_NAMES[a]}-${COLOR_NAMES[b]}). Check those two stickers.`);
    }
    seenEdges.add(key);
  }

  const expectedCorners = new Set(
    CORNER_DEFS.map((co) => co.faces.map(centerOf).sort().join(''))
  );
  const seenCorners = new Set();
  for (const co of CORNER_DEFS) {
    const cols = co.idx.map((i) => cube.s[i]);
    const key = [...cols].sort().join('');
    if (!expectedCorners.has(key) || seenCorners.has(key)) {
      co.idx.forEach((i) => badIndices.add(i));
      errors.push(
        `Corner piece ${co.name} has invalid/duplicate colors (${cols.map((c) => COLOR_NAMES[c]).join('-')}). Check those three stickers.`
      );
    }
    seenCorners.add(key);
  }

  if (errors.length > 0) {
    return { valid: false, errors: errors.slice(0, 3), badIndices: [...badIndices], colorCounts };
  }

  // Final mathematical parity check via deterministic solver
  const res = solveCubeHuman(cube);
  if (!res.solved) {
    errors.push(
      'This sticker combination cannot be solved without taking the cube apart (a corner may be twisted or two stickers swapped during scanning). Double-check the Top/Bottom orientation or similar colors like Red vs Orange.'
    );
    return { valid: false, errors, badIndices: [...badIndices], colorCounts };
  }

  return { valid: true, errors: [], badIndices: [], colorCounts };
}

/**
 * Identify famous Rubik's Cube patterns or exact solving-stage patterns from a CubeState!
 * Works regardless of which color is on top/front.
 *
 * Returns { id, name, badge, category, description, solvedStickers, quickMoves (optional) }
 */
export function identifyCubePattern(cube) {
  const solvedStickers = cube.solvedStickerCount();
  const prog = cube.evaluateProgress();

  // 1. Solved Cube
  if (cube.isSolved()) {
    return {
      id: 'solved',
      name: 'Solved Cube',
      badge: 'SOLVED',
      category: 'complete',
      description: 'All 6 faces are completely uniform and solved (54/54 stickers).',
      solvedStickers: 54,
    };
  }

  // 2. Checkerboard Pattern (every face has center color on 0,2,4,6,8 and one contrasting color on 1,3,5,7)
  const isCheckerboard = FACES.every((f) => {
    const face = cube.getFace(f);
    const c = face[4];
    const e = face[1];
    return (
      e !== c &&
      face[0] === c && face[2] === c && face[6] === c && face[8] === c &&
      face[3] === e && face[5] === e && face[7] === e
    );
  });
  if (isCheckerboard) {
    return {
      id: 'checkerboard',
      name: 'Checkerboard Pattern',
      badge: 'CLASSIC PATTERN',
      category: 'pattern',
      description: 'Classic alternating checkerboard on all 6 faces — can be solved in just 6 double-turns (U2 D2 R2 L2 F2 B2)!',
      solvedStickers,
      quickMoves: ['U2', 'D2', 'R2', 'L2', 'F2', 'B2'],
    };
  }

  // 3. 6-Spot / Flower / Donut Pattern (each face has 8 identical outer stickers around a contrasting center)
  const isSixSpot = FACES.every((f) => {
    const face = cube.getFace(f);
    const ring = face[0];
    return (
      ring !== face[4] &&
      [0, 1, 2, 3, 5, 6, 7, 8].every((i) => face[i] === ring)
    );
  });
  if (isSixSpot) {
    return {
      id: 'six-spot',
      name: '6-Spot (Flower / Donut) Pattern',
      badge: 'CLASSIC PATTERN',
      category: 'pattern',
      description: 'Every face has a contrasting center dot surrounded by a solid ring of 8 matching stickers.',
      solvedStickers,
    };
  }

  // 4. Superflip (all 8 corners solved in place, all 12 edges in home slots but flipped)
  const cornersHome = CORNER_DEFS.every((co) =>
    co.idx.every((idx, k) => cube.s[idx] === cube.getCenter(co.faces[k]))
  );
  const edgesFlipped = EDGE_DEFS.every((e) =>
    cube.s[e.idx[0]] === cube.getCenter(e.faces[1]) &&
    cube.s[e.idx[1]] === cube.getCenter(e.faces[0])
  );
  if (cornersHome && edgesFlipped) {
    return {
      id: 'superflip',
      name: 'Superflip Pattern',
      badge: 'FAMOUS PATTERN',
      category: 'pattern',
      description: 'Every corner is solved and all 12 edges are in place but flipped — one of the most famous 20-move positions in Rubik\'s Cube math!',
      solvedStickers,
    };
  }

  // 5. Crosses / Plus Pattern (at least 4 faces have a crisp center cross of matching stickers)
  const crossFaces = FACES.filter((f) => {
    const face = cube.getFace(f);
    const c = face[4];
    const corner = face[0];
    return (
      corner !== c &&
      face[1] === c && face[3] === c && face[5] === c && face[7] === c &&
      face[2] === corner && face[6] === corner && face[8] === corner
    );
  });
  if (crossFaces.length >= 4) {
    return {
      id: 'crosses',
      name: 'Crosses Pattern',
      badge: 'CLASSIC PATTERN',
      category: 'pattern',
      description: `Symmetrical plus-sign crosses detected across ${crossFaces.length} faces.`,
      solvedStickers,
    };
  }

  // 6. Stripes Pattern (at least 4 faces show clean 3-column or 3-row stripes)
  const stripeFaces = FACES.filter((f) => {
    const face = cube.getFace(f);
    const vStripe =
      face[0] === face[3] && face[3] === face[6] &&
      face[1] === face[4] && face[4] === face[7] &&
      face[2] === face[5] && face[5] === face[8] &&
      face[0] !== face[1];
    const hStripe =
      face[0] === face[1] && face[1] === face[2] &&
      face[3] === face[4] && face[4] === face[5] &&
      face[6] === face[7] && face[7] === face[8] &&
      face[0] !== face[3];
    return vStripe || hStripe;
  });
  if (stripeFaces.length >= 4) {
    return {
      id: 'stripes',
      name: 'Stripes Pattern',
      badge: 'CLASSIC PATTERN',
      category: 'pattern',
      description: `Clean parallel stripe bands detected across ${stripeFaces.length} faces.`,
      solvedStickers,
    };
  }

  // 7. Solving Stage Patterns (great for users mid-solve!)
  if (prog.ollSolved) {
    return {
      id: 'stage-pll',
      name: 'Final Step: Permute Last Layer (PLL)',
      badge: 'LAST LAYER',
      category: 'stage',
      description: 'First two layers and the entire top face are already solved — only final top-layer edge/corner positioning remains!',
      solvedStickers,
    };
  }
  if (prog.ollCrossSolved) {
    return {
      id: 'stage-oll-corners',
      name: 'Last Layer: Top Cross Complete',
      badge: 'ALMOST THERE',
      category: 'stage',
      description: 'First two layers and the top cross are solved — only top corners and final permutation remain.',
      solvedStickers,
    };
  }
  if (prog.f2lSolved) {
    return {
      id: 'stage-oll',
      name: 'First Two Layers (F2L) Complete',
      badge: 'LAST LAYER',
      category: 'stage',
      description: 'Bottom two-thirds of the cube are solved — ready for Last Layer (OLL & PLL)!',
      solvedStickers,
    };
  }
  if (prog.firstLayerSolved) {
    return {
      id: 'stage-layer1',
      name: 'First Layer Complete',
      badge: '1/3 SOLVED',
      category: 'stage',
      description: 'The entire bottom layer is solved — next up are the middle layer edges and top layer.',
      solvedStickers,
    };
  }
  if (prog.crossSolved) {
    return {
      id: 'stage-cross',
      name: 'Bottom Cross Complete',
      badge: 'CROSS READY',
      category: 'stage',
      description: 'All 4 bottom cross edges are already aligned — ready to finish bottom corners and upper layers.',
      solvedStickers,
    };
  }

  // 8. General Scramble with richness metric
  const solvedFacesCount = FACES.filter((f) => {
    const face = cube.getFace(f);
    return face.every((c) => c === face[4]);
  }).length;

  const intensity = solvedStickers >= 32 ? 'Light Scramble' : solvedStickers >= 20 ? 'Moderate Scramble' : 'Deep Scramble';
  const extra = solvedFacesCount > 0 ? ` (${solvedFacesCount} face${solvedFacesCount > 1 ? 's' : ''} already solid)` : '';

  return {
    id: 'scrambled',
    name: intensity,
    badge: `${solvedStickers}/54 ALIGNED`,
    category: 'scramble',
    description: `Standard mixed Rubik's Cube state with ${solvedStickers} of 54 stickers matching their face centers${extra}.`,
    solvedStickers,
  };
}

/**
 * Plain, everyday-English hand instruction for any face move (no Singmaster jargon required!).
 */
export function getSimpleHandInstruction(move) {
  const MAP = {
    R: {
      headline: 'Turn RIGHT side UP',
      sub: 'Push the right layer away from you (1 quarter turn)',
      arrow: '⬆',
      layer: 'Right side',
      voice: 'Turn the right side up',
    },
    "R'": {
      headline: 'Turn RIGHT side DOWN',
      sub: 'Pull the right layer toward you (1 quarter turn)',
      arrow: '⬇',
      layer: 'Right side',
      voice: 'Turn the right side down',
    },
    R2: {
      headline: 'Turn RIGHT side TWICE',
      sub: 'Flip the right layer halfway around (180°)',
      arrow: '⇅',
      layer: 'Right side',
      voice: 'Turn the right side twice',
    },
    L: {
      headline: 'Turn LEFT side DOWN',
      sub: 'Pull the left layer toward you (1 quarter turn)',
      arrow: '⬇',
      layer: 'Left side',
      voice: 'Turn the left side down',
    },
    "L'": {
      headline: 'Turn LEFT side UP',
      sub: 'Push the left layer away from you (1 quarter turn)',
      arrow: '⬆',
      layer: 'Left side',
      voice: 'Turn the left side up',
    },
    L2: {
      headline: 'Turn LEFT side TWICE',
      sub: 'Flip the left layer halfway around (180°)',
      arrow: '⇅',
      layer: 'Left side',
      voice: 'Turn the left side twice',
    },
    U: {
      headline: 'Turn TOP layer LEFT',
      sub: 'Push the top-front row to the left (1 quarter turn)',
      arrow: '⬅',
      layer: 'Top layer',
      voice: 'Turn the top layer left',
    },
    "U'": {
      headline: 'Turn TOP layer RIGHT',
      sub: 'Push the top-front row to the right (1 quarter turn)',
      arrow: '➡',
      layer: 'Top layer',
      voice: 'Turn the top layer right',
    },
    U2: {
      headline: 'Turn TOP layer TWICE',
      sub: 'Spin the top layer halfway around (180°)',
      arrow: '⇄',
      layer: 'Top layer',
      voice: 'Turn the top layer twice',
    },
    D: {
      headline: 'Turn BOTTOM layer RIGHT',
      sub: 'Push the bottom-front row to the right (1 quarter turn)',
      arrow: '➡',
      layer: 'Bottom layer',
      voice: 'Turn the bottom layer right',
    },
    "D'": {
      headline: 'Turn BOTTOM layer LEFT',
      sub: 'Push the bottom-front row to the left (1 quarter turn)',
      arrow: '⬅',
      layer: 'Bottom layer',
      voice: 'Turn the bottom layer left',
    },
    D2: {
      headline: 'Turn BOTTOM layer TWICE',
      sub: 'Spin the bottom layer halfway around (180°)',
      arrow: '⇄',
      layer: 'Bottom layer',
      voice: 'Turn the bottom layer twice',
    },
    F: {
      headline: 'Spin FRONT face CLOCKWISE',
      sub: 'Turn the face looking at you to the right (1 quarter turn)',
      arrow: '↻',
      layer: 'Front face',
      voice: 'Spin the front face clockwise',
    },
    "F'": {
      headline: 'Spin FRONT face COUNTER-CLOCKWISE',
      sub: 'Turn the face looking at you to the left (1 quarter turn)',
      arrow: '↺',
      layer: 'Front face',
      voice: 'Spin the front face counter-clockwise',
    },
    F2: {
      headline: 'Spin FRONT face TWICE',
      sub: 'Flip the front face upside-down (180°)',
      arrow: '⟳',
      layer: 'Front face',
      voice: 'Spin the front face twice',
    },
    B: {
      headline: 'Spin BACK face LEFT',
      sub: 'Turn the back layer so its top row moves left (1 quarter turn)',
      arrow: '↺',
      layer: 'Back face',
      voice: 'Spin the back face to the left',
    },
    "B'": {
      headline: 'Spin BACK face RIGHT',
      sub: 'Turn the back layer so its top row moves right (1 quarter turn)',
      arrow: '↻',
      layer: 'Back face',
      voice: 'Spin the back face to the right',
    },
    B2: {
      headline: 'Spin BACK face TWICE',
      sub: 'Flip the back layer halfway around (180°)',
      arrow: '⟳',
      layer: 'Back face',
      voice: 'Spin the back face twice',
    },
  };

  return (
    MAP[move] || {
      headline: `Apply move ${move}`,
      sub: 'Follow the animated arrow on the 3D cube',
      arrow: '↻',
      layer: move,
      voice: `Make move ${move}`,
    }
  );
}

/**
 * Solve a CubeState into ultra-clear, stage-grouped guided instructions for beginners.
 */
export function solveCubeGuided(initialCube) {
  const pattern = identifyCubePattern(initialCube);

  // Fast-path for classic exact patterns (e.g. Checkerboard solved in 6 double turns!)
  if (pattern.quickMoves && initialCube.clone().applyMoves(pattern.quickMoves).isSolved()) {
    const running = initialCube.clone();
    const steps = pattern.quickMoves.map((m, i) => {
      const before = running.clone();
      running.applyMove(m);
      return {
        index: i,
        stepNumber: i + 1,
        move: m,
        stageIdx: 0,
        stageTitle: `Undo ${pattern.name}`,
        stageGoal: pattern.description,
        stageMovePos: i + 1,
        stageMoveTotal: pattern.quickMoves.length,
        isStageComplete: i === pattern.quickMoves.length - 1,
        ...getSimpleHandInstruction(m),
        stateBefore: before,
        stateAfter: running.clone(),
      };
    });
    return {
      solved: true,
      pattern,
      initialCube: initialCube.clone(),
      finalCube: running,
      holdFrontColor: COLOR_NAMES[initialCube.getCenter('F')],
      holdFrontCode: initialCube.getCenter('F'),
      holdTopColor: COLOR_NAMES[initialCube.getCenter('U')],
      holdTopCode: initialCube.getCenter('U'),
      stages: [
        {
          index: 0,
          key: 'quick',
          title: `Undo ${pattern.name}`,
          shortTitle: 'Direct Solve',
          goal: pattern.description,
          startStepIdx: 0,
          endStepIdx: steps.length - 1,
          moveCount: steps.length,
        },
      ],
      steps,
    };
  }

  const res = solveCubeHuman(initialCube);
  if (!res.solved) {
    return { solved: false, pattern, initialCube: initialCube.clone(), stages: [], steps: [] };
  }

  const bottomColor = COLOR_NAMES[initialCube.getCenter('D')] || 'Bottom';
  const topColor = COLOR_NAMES[initialCube.getCenter('U')] || 'Top';

  const stageSpecs = [
    {
      key: 'cross',
      title: `${bottomColor} Cross`,
      shortTitle: 'Bottom Cross',
      goal: `Make a ${bottomColor} plus-sign (+) on the bottom face with matching side edges.`,
    },
    {
      key: 'firstCorners',
      title: `${bottomColor} First Layer`,
      shortTitle: 'Bottom Layer',
      goal: `Finish all 4 corners on the bottom so the entire ${bottomColor} layer is solved.`,
    },
    {
      key: 'middleEdges',
      title: 'Middle Layer Edges',
      shortTitle: 'Middle Layer',
      goal: 'Slide the 4 middle-row edge pieces into place to complete the lower two layers.',
    },
    {
      key: 'ollCross',
      title: `${topColor} Top Cross`,
      shortTitle: 'Top Cross',
      goal: `Flip the top edges to form a ${topColor} cross on top.`,
    },
    {
      key: 'ollCorners',
      title: `Solid ${topColor} Top`,
      shortTitle: 'Top Face',
      goal: `Twist the top corners so the entire ${topColor} top face is one solid color.`,
    },
    {
      key: 'pll',
      title: 'Finish All Sides',
      shortTitle: 'Finish!',
      goal: 'Arrange the final top-layer corners and edges to complete the Rubik\'s Cube!',
    },
  ];

  const running = initialCube.clone();
  const guidedStages = [];
  const flatSteps = [];

  for (const spec of stageSpecs) {
    const stageMoves = res.stages[spec.key] || [];
    if (stageMoves.length === 0) continue;

    const stageIdx = guidedStages.length;
    const stageStartStep = flatSteps.length;

    for (let i = 0; i < stageMoves.length; i++) {
      const m = stageMoves[i];
      const before = running.clone();
      running.applyMove(m);
      const after = running.clone();
      const hand = getSimpleHandInstruction(m);

      flatSteps.push({
        index: flatSteps.length,
        stepNumber: flatSteps.length + 1,
        move: m,
        stageIdx,
        stageTitle: spec.title,
        stageGoal: spec.goal,
        stageMovePos: i + 1,
        stageMoveTotal: stageMoves.length,
        isStageComplete: i === stageMoves.length - 1,
        ...hand,
        stateBefore: before,
        stateAfter: after,
      });
    }

    guidedStages.push({
      index: stageIdx,
      key: spec.key,
      title: spec.title,
      shortTitle: spec.shortTitle,
      goal: spec.goal,
      startStepIdx: stageStartStep,
      endStepIdx: flatSteps.length - 1,
      moveCount: stageMoves.length,
    });
  }

  return {
    solved: running.isSolved(),
    pattern,
    initialCube: initialCube.clone(),
    finalCube: running,
    holdFrontColor: COLOR_NAMES[initialCube.getCenter('F')],
    holdFrontCode: initialCube.getCenter('F'),
    holdTopColor: COLOR_NAMES[initialCube.getCenter('U')],
    holdTopCode: initialCube.getCenter('U'),
    stages: guidedStages,
    steps: flatSteps,
  };
}
