/**
 * educational-solver.js — Piece-by-Piece Educational Mini-Goal Rubik's Cube Solver
 *
 * Instead of dumping 100+ unexplained individual rotations, this solver breaks ANY valid
 * 3x3x3 Rubik's Cube into 6 intuitive stages and ~12-18 bite-sized Mini-Goals ("Lessons").
 *
 * Every Mini-Goal tells the user:
 *  - WHAT piece & colors they are looking for (e.g., "Yellow–Green Edge")
 *  - WHERE it belongs & which center colors to match it against
 *  - WHY the short 2–11 move pattern works (with named patterns like "Right Elevator", "Sune", "Headlights")
 *  - Exact per-move contextual purpose AND dynamic 3D sticker spotlight indices (tracking the target
 *    piece across every turn while keeping already-solved foundation layers clearly visible!)
 */

import {
  CubeState,
  FACES,
  FACE_OFFSET,
  COLOR_NAMES,
  EDGE_DEFS,
  CORNER_DEFS,
  parseMoveString,
  simplifyMoves,
  identifyCubePattern,
  getSimpleHandInstruction,
} from './cube.js';

const Y_RING = ['F', 'R', 'B', 'L'];
const SIDE_NAMES = ['Front', 'Right', 'Back', 'Left'];
const CENTER_INDICES = FACES.map((f) => FACE_OFFSET[f] + 4);

function relMove(move, frontIdx) {
  const base = move[0];
  const suffix = move.slice(1);
  if (base === 'U' || base === 'D') return move;
  const idx = Y_RING.indexOf(base);
  if (idx === -1) return move;
  return Y_RING[(idx + frontIdx) % 4] + suffix;
}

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
 * Compute all sticker indices currently belonging to the "Protected Foundation"
 * (all 6 centers + already solved pieces up to the current stage).
 */
function getFoundationIndices(cube, stageKey) {
  const set = new Set(CENTER_INDICES);
  const cD = cube.getCenter('D');
  const sideColors = Y_RING.map((f) => cube.getCenter(f));

  // Cross edges
  const crossChecks = [
    [28, 25, sideColors[0]],
    [32, 16, sideColors[1]],
    [34, 52, sideColors[2]],
    [30, 43, sideColors[3]],
  ];
  for (const [dIdx, sIdx, sc] of crossChecks) {
    if (cube.s[dIdx] === cD && cube.s[sIdx] === sc) {
      set.add(dIdx);
      set.add(sIdx);
    }
  }

  if (stageKey === 'cross') return [...set];

  // Bottom corners
  const cornerChecks = [
    [[29, 26, 15], [cD, sideColors[0], sideColors[1]]],
    [[35, 17, 51], [cD, sideColors[1], sideColors[2]]],
    [[33, 53, 42], [cD, sideColors[2], sideColors[3]]],
    [[27, 44, 24], [cD, sideColors[3], sideColors[0]]],
  ];
  for (const [idxs, cols] of cornerChecks) {
    if (idxs.every((i, k) => cube.s[i] === cols[k])) {
      idxs.forEach((i) => set.add(i));
    }
  }

  if (stageKey === 'firstCorners') return [...set];

  // Middle edges
  const midChecks = [
    [[23, 12], [sideColors[0], sideColors[1]]],
    [[14, 48], [sideColors[1], sideColors[2]]],
    [[50, 39], [sideColors[2], sideColors[3]]],
    [[41, 21], [sideColors[3], sideColors[0]]],
  ];
  for (const [idxs, cols] of midChecks) {
    if (idxs.every((i, k) => cube.s[i] === cols[k])) {
      idxs.forEach((i) => set.add(i));
    }
  }

  if (stageKey === 'middleEdges') return [...set];

  // For top-layer stages, include the entire bottom two layers cleanly
  const f2lFaces = [
    27, 28, 29, 30, 31, 32, 33, 34, 35, // D
    21, 22, 23, 24, 25, 26,             // F mid+bot
    12, 13, 14, 15, 16, 17,             // R mid+bot
    48, 49, 50, 51, 52, 53,             // B mid+bot
    39, 40, 41, 42, 43, 44,             // L mid+bot
  ];
  f2lFaces.forEach((i) => set.add(i));

  if (stageKey === 'ollCorners' || stageKey === 'pll') {
    // Include oriented U cross/face stickers
    const cU = cube.getCenter('U');
    for (let i = 0; i < 9; i++) {
      if (cube.s[i] === cU) set.add(i);
    }
  }

  return [...set];
}

/**
 * Helper to record a mini-goal from a list of { move, purpose } steps (simplifying consecutive
 * redundant moves while preserving clear contextual purposes!).
 */
function buildMiniGoalSteps(startCube, annotatedMoves, stageKey, highlightFn) {
  // Collapse trivial consecutive identical-face merges while keeping the latest purpose
  const collapsed = [];
  for (const item of annotatedMoves) {
    if (collapsed.length > 0) {
      const prev = collapsed[collapsed.length - 1];
      const merged = simplifyMoves([prev.move, item.move]);
      if (merged.length === 0) {
        collapsed.pop();
        continue;
      }
      if (merged.length === 1) {
        prev.move = merged[0];
        prev.purpose = item.purpose;
        continue;
      }
    }
    collapsed.push({ ...item });
  }

  const running = startCube.clone();
  const built = [];
  for (const item of collapsed) {
    const before = running.clone();
    const highlightIndices = highlightFn(before);
    const foundationIndices = getFoundationIndices(before, stageKey);
    running.applyMove(item.move);
    const after = running.clone();
    const hand = getSimpleHandInstruction(item.move);
    built.push({
      move: item.move,
      ...hand,
      purpose: item.purpose,
      stateBefore: before,
      stateAfter: after,
      highlightIndices,
      foundationIndices,
    });
  }
  return { moves: built, endCube: running };
}

function pushRelAnnotated(cube, entries, frontIdx, outList) {
  for (const [mTok, purpose] of entries) {
    const abs = relMove(mTok, frontIdx);
    cube.applyMove(abs);
    outList.push({ move: abs, purpose });
  }
}

/**
 * Solve ANY valid Rubik's Cube into an educational, stage-grouped sequence of Mini-Goals!
 */
export function solveCubeEducational(initialCube) {
  const pattern = identifyCubePattern(initialCube);
  const cD = initialCube.getCenter('D');
  const cU = initialCube.getCenter('U');
  const cF = initialCube.getCenter('F');
  const bottomName = COLOR_NAMES[cD];
  const topName = COLOR_NAMES[cU];
  const sideColors = Y_RING.map((f) => initialCube.getCenter(f));

  // Fast-path for classic Checkerboard pattern (1 single crystal-clear 6-move mini-goal!)
  if (pattern.quickMoves && initialCube.clone().applyMoves(pattern.quickMoves).isSolved()) {
    const annotated = pattern.quickMoves.map((m) => ({
      move: m,
      purpose: `Flips the ${getSimpleHandInstruction(m).layer.toLowerCase()} 180° to pair opposite checker stickers back together.`,
    }));
    const allIdx = Array.from({ length: 54 }, (_, i) => i);
    const { moves, endCube } = buildMiniGoalSteps(initialCube, annotated, 'pll', () => allIdx);
    const mg = {
      index: 0,
      stageIdx: 0,
      stageKey: 'quick',
      stageTitle: `Undo ${pattern.name}`,
      title: `Solve the ${pattern.name} in 6 Half-Turns`,
      whyExplanation: 'A Checkerboard is made by flipping every opposite pair of faces 180°. Repeating those 6 half-turns immediately restores all 6 solid faces!',
      patternTip: 'Pattern Shortcut: Top & Bottom (U2 D2) → Right & Left (R2 L2) → Front & Back (F2 B2)',
      targetPiece: { type: 'pattern', label: 'All 6 Checkerboard Faces', colors: [cU, cF, cD] },
      matchTarget: { label: 'All 6 matching centers', colors: [cU, cF, cD] },
      stateBefore: initialCube.clone(),
      stateAfter: endCube,
      moves,
    };
    return {
      solved: true,
      pattern,
      initialCube: initialCube.clone(),
      finalCube: endCube,
      holdFrontColor: COLOR_NAMES[cF],
      holdFrontCode: cF,
      holdTopColor: topName,
      holdTopCode: cU,
      totalMoves: moves.length,
      stages: [
        {
          index: 0,
          key: 'quick',
          title: `Undo ${pattern.name}`,
          shortTitle: 'Direct Solve',
          summary: pattern.description,
          whatToLookFor: 'Each face shows a 2-color checkerboard X-pattern.',
          miniGoalIndices: [0],
          moveCount: moves.length,
        },
      ],
      miniGoals: [mg],
    };
  }

  const cube = initialCube.clone();
  const stages = [];
  const miniGoals = [];

  const registerStage = (spec, stageMiniGoals) => {
    if (stageMiniGoals.length === 0) return;
    const stageIdx = stages.length;
    const indices = [];
    let moveCount = 0;
    for (const mg of stageMiniGoals) {
      mg.index = miniGoals.length;
      mg.stageIdx = stageIdx;
      mg.stageKey = spec.key;
      mg.stageTitle = spec.title;
      miniGoals.push(mg);
      indices.push(mg.index);
      moveCount += mg.moves.length;
    }
    stages.push({
      index: stageIdx,
      key: spec.key,
      title: spec.title,
      shortTitle: spec.shortTitle,
      summary: spec.summary,
      whatToLookFor: spec.whatToLookFor,
      miniGoalIndices: indices,
      moveCount,
    });
  };

  // ==========================================================================
  // STAGE 1: BOTTOM CROSS (4 piece-by-piece mini-goals, easiest edges first!)
  // ==========================================================================
  {
    const crossTargets = [
      { frontIdx: 0, dIdx: 28, sIdx: 25, color: sideColors[0] },
      { frontIdx: 1, dIdx: 32, sIdx: 16, color: sideColors[1] },
      { frontIdx: 2, dIdx: 34, sIdx: 52, color: sideColors[2] },
      { frontIdx: 3, dIdx: 30, sIdx: 43, color: sideColors[3] },
    ];
    const remaining = crossTargets.filter((t) => !(cube.s[t.dIdx] === cD && cube.s[t.sIdx] === t.color));
    const stageMGs = [];

    while (remaining.length > 0) {
      // Pick easiest unsolved cross edge first (in U layer with cD on U > in U layer > middle > D layer)
      remaining.sort((a, b) => {
        const score = (t) => {
          const e = findEdge(cube, cD, t.color);
          if (!e) return 99;
          if (e.faces.includes('U') && e.c1Face === 'U') return 1;
          if (e.faces.includes('U')) return 2;
          if (!e.faces.includes('D')) return 3;
          return 4;
        };
        return score(a) - score(b);
      });

      const target = remaining.shift();
      const sName = COLOR_NAMES[target.color];
      const sidePosName = SIDE_NAMES[target.frontIdx];
      const startSnap = cube.clone();
      const rawMoves = [];
      let guard = 0;

      while (!(cube.s[target.dIdx] === cD && cube.s[target.sIdx] === target.color) && guard++ < 10) {
        const e = findEdge(cube, cD, target.color);
        if (!e) break;

        if (e.faces.includes('D')) {
          const sideFace = e.faces.find((f) => f !== 'D');
          const fi = Y_RING.indexOf(sideFace);
          pushRelAnnotated(
            cube,
            [['F2', `Brings the ${bottomName}–${sName} edge up to the top layer so we can reposition it freely.`]],
            fi,
            rawMoves
          );
        } else if (!e.faces.includes('U')) {
          const f0 = e.faces[0];
          const f1 = e.faces[1];
          const fi0 = Y_RING.indexOf(f0);
          const relRight = Y_RING[(fi0 + 1) % 4] === f1 ? fi0 : Y_RING.indexOf(f1);
          pushRelAnnotated(
            cube,
            [
              ['R', `Lifts the ${bottomName}–${sName} edge out of the middle row into the top layer.`],
              ['U', 'Moves the edge safely out of the way along the top layer.'],
              ["R'", 'Restores the right side so previously solved bottom cross edges stay intact.'],
            ],
            relRight,
            rawMoves
          );
        } else {
          const sideFace = e.faces.find((f) => f !== 'U');
          const curIdx = Y_RING.indexOf(sideFace);
          const diff = (curIdx - target.frontIdx + 4) % 4;
          if (diff === 1) {
            pushRelAnnotated(cube, [['U', `Lines up the ${bottomName}–${sName} edge directly above the ${sName} (${sidePosName}) center.`]], 0, rawMoves);
          } else if (diff === 2) {
            pushRelAnnotated(cube, [['U2', `Spins the top halfway to line up the ${bottomName}–${sName} edge above the ${sName} (${sidePosName}) center.`]], 0, rawMoves);
          } else if (diff === 3) {
            pushRelAnnotated(cube, [["U'", `Lines up the ${bottomName}–${sName} edge directly above the ${sName} (${sidePosName}) center.`]], 0, rawMoves);
          }

          const eNow = findEdge(cube, cD, target.color);
          if (eNow.c1Face === 'U') {
            pushRelAnnotated(
              cube,
              [['F2', `Flips the ${sName} (${sidePosName}) face 180° to drop the ${bottomName}–${sName} edge straight into the bottom cross!`]],
              target.frontIdx,
              rawMoves
            );
          } else {
            pushRelAnnotated(
              cube,
              [
                ["U'", `Steps the flipped ${bottomName}–${sName} edge slightly aside to flip it cleanly.`],
                ["R'", `Turns the adjacent side to open a path for the ${sName} sticker.`],
                ['F', `Rotates the ${sName} (${sidePosName}) face so ${bottomName} faces bottom and ${sName} matches its center!`],
                ['R', 'Restores the adjacent side so other cross edges stay untouched.'],
              ],
              target.frontIdx,
              rawMoves
            );
          }
        }
      }

      if (rawMoves.length > 0) {
        const built = buildMiniGoalSteps(startSnap, rawMoves, 'cross', (c) => {
          const e = findEdge(c, cD, target.color);
          return e ? e.idx : [target.dIdx, target.sIdx];
        });
        stageMGs.push({
          title: `Place the ${bottomName}–${sName} Cross Edge`,
          whyExplanation: `Move the highlighted ${bottomName}–${sName} edge piece into the bottom cross so ${bottomName} faces Down and ${sName} lines up cleanly with the ${sName} (${sidePosName}) center.`,
          patternTip: built.moves.length <= 2
            ? 'Direct Drop: Line up above the matching center, then flip 180°!'
            : 'Bring to Top → Match Side Center → Drop into Bottom Cross',
          targetPiece: { type: 'edge', label: `${bottomName}–${sName} Edge`, colors: [cD, target.color] },
          matchTarget: { label: `${bottomName} Bottom + ${sName} ${sidePosName}`, colors: [cD, target.color] },
          stateBefore: startSnap,
          stateAfter: built.endCube,
          moves: built.moves,
        });
      }
    }

    registerStage(
      {
        key: 'cross',
        title: `${bottomName} Bottom Cross`,
        shortTitle: '1. Cross',
        summary: `Build a ${bottomName} plus-sign (+) on the bottom where each edge also matches its side center color.`,
        whatToLookFor: `Look for the 4 edge pieces that have a ${bottomName} sticker.`,
      },
      stageMGs
    );
  }

  // ==========================================================================
  // STAGE 2: FIRST LAYER CORNERS (4 piece-by-piece mini-goals, top-layer first!)
  // ==========================================================================
  {
    const cornerSlots = [
      { frontIdx: 0, name: 'DFR', slotDesc: 'Front-Right', cA: sideColors[0], cB: sideColors[1], idx: [29, 26, 15] },
      { frontIdx: 1, name: 'DRB', slotDesc: 'Back-Right', cA: sideColors[1], cB: sideColors[2], idx: [35, 17, 51] },
      { frontIdx: 2, name: 'DBL', slotDesc: 'Back-Left', cA: sideColors[2], cB: sideColors[3], idx: [33, 53, 42] },
      { frontIdx: 3, name: 'DLF', slotDesc: 'Front-Left', cA: sideColors[3], cB: sideColors[0], idx: [27, 44, 24] },
    ];
    const isSlotSolved = (sl) =>
      cube.s[sl.idx[0]] === cD && cube.s[sl.idx[1]] === sl.cA && cube.s[sl.idx[2]] === sl.cB;

    const remaining = cornerSlots.filter((sl) => !isSlotSolved(sl));
    const stageMGs = [];

    while (remaining.length > 0) {
      // Solve corners already sitting in the Top layer first (often pops out buried corners for free!)
      remaining.sort((a, b) => {
        const ca = findCorner(cube, cD, a.cA, a.cB);
        const cb = findCorner(cube, cD, b.cA, b.cB);
        const sa = ca && ca.faces.includes('U') ? (ca.c1Face === 'U' ? 2 : 1) : 3;
        const sb = cb && cb.faces.includes('U') ? (cb.c1Face === 'U' ? 2 : 1) : 3;
        return sa - sb;
      });

      const slot = remaining.shift();
      const nameA = COLOR_NAMES[slot.cA];
      const nameB = COLOR_NAMES[slot.cB];
      const startSnap = cube.clone();
      const rawMoves = [];
      let guard = 0;

      while (!isSlotSolved(slot) && guard++ < 12) {
        const co = findCorner(cube, cD, slot.cA, slot.cB);
        if (!co) break;

        if (co.faces.includes('D')) {
          const slotIdx = cornerSlots.findIndex((s) => s.name === co.name);
          pushRelAnnotated(
            cube,
            [
              ['R', `Lifts the trapped ${bottomName}–${nameA}–${nameB} corner up out of the bottom layer.`],
              ['U', 'Slides the corner away along the top layer so it stays on top.'],
              ["R'", 'Brings the side column back down to protect the bottom cross.'],
            ],
            slotIdx,
            rawMoves
          );
        } else {
          const uCornerOrder = ['UFR', 'URB', 'UBL', 'ULF'];
          const curIdx = uCornerOrder.indexOf(co.name);
          const diff = (curIdx - slot.frontIdx + 4) % 4;
          if (diff === 1) {
            pushRelAnnotated(cube, [['U', `Moves the ${bottomName}–${nameA}–${nameB} corner directly above its ${slot.slotDesc} home slot.`]], 0, rawMoves);
          } else if (diff === 2) {
            pushRelAnnotated(cube, [['U2', `Spins the top halfway to position the corner directly above its ${slot.slotDesc} home slot.`]], 0, rawMoves);
          } else if (diff === 3) {
            pushRelAnnotated(cube, [["U'", `Moves the ${bottomName}–${nameA}–${nameB} corner directly above its ${slot.slotDesc} home slot.`]], 0, rawMoves);
          }

          const coNow = findCorner(cube, cD, slot.cA, slot.cB);
          const rightFace = Y_RING[(slot.frontIdx + 1) % 4];
          const frontFace = Y_RING[slot.frontIdx];

          if (coNow.c1Face === rightFace) {
            pushRelAnnotated(
              cube,
              [
                ['R', `Lifts the ${slot.slotDesc} bottom slot up to meet the corner.`],
                ['U', `Drops the ${bottomName}–${nameA}–${nameB} corner into the open slot.`],
                ["R'", 'Lowers the slot back down — corner locked in place!'],
              ],
              slot.frontIdx,
              rawMoves
            );
          } else if (coNow.c1Face === frontFace) {
            pushRelAnnotated(
              cube,
              [
                ["F'", `Lifts the ${slot.slotDesc} slot from the front to receive the corner.`],
                ["U'", `Slides the ${bottomName}–${nameA}–${nameB} corner neatly into place.`],
                ['F', 'Rotates the face back down — corner locked in place!'],
              ],
              slot.frontIdx,
              rawMoves
            );
          } else {
            // Bottom color facing straight up: twist it onto the side then insert!
            pushRelAnnotated(
              cube,
              [
                ['R', 'Lifts the corner up to tip its bottom sticker off the top face.'],
                ['U2', 'Spins the top 180° so the corner lands facing sideways.'],
                ["R'", 'Restores the bottom cross while keeping the corner in the top layer.'],
                ["U'", `Re-centers the corner above the ${slot.slotDesc} slot (now facing sideways!).`],
                ['R', `Lifts the ${slot.slotDesc} slot up to meet the corner.`],
                ['U', `Slides the ${bottomName}–${nameA}–${nameB} corner into the slot.`],
                ["R'", 'Lowers the slot down — corner solved!'],
              ],
              slot.frontIdx,
              rawMoves
            );
          }
        }
      }

      if (rawMoves.length > 0) {
        const built = buildMiniGoalSteps(startSnap, rawMoves, 'firstCorners', (c) => {
          const co = findCorner(c, cD, slot.cA, slot.cB);
          return co ? co.idx : slot.idx;
        });
        stageMGs.push({
          title: `Seat the ${bottomName}–${nameA}–${nameB} Corner`,
          whyExplanation: `Position the highlighted 3-color corner right above the ${slot.slotDesc} corner between the ${nameA} and ${nameB} centers, then lift-and-drop it into the bottom layer without breaking the cross.`,
          patternTip: 'Elevator Trick: Lift Slot → Slide Corner In → Bring Slot Back Down',
          targetPiece: { type: 'corner', label: `${bottomName}–${nameA}–${nameB} Corner`, colors: [cD, slot.cA, slot.cB] },
          matchTarget: { label: `${slot.slotDesc} (${bottomName} / ${nameA} / ${nameB})`, colors: [cD, slot.cA, slot.cB] },
          stateBefore: startSnap,
          stateAfter: built.endCube,
          moves: built.moves,
        });
      }
    }

    registerStage(
      {
        key: 'firstCorners',
        title: `${bottomName} First Layer Corners`,
        shortTitle: '2. Bottom Layer',
        summary: `Fill in all 4 bottom corners so the entire ${bottomName} face and matching bottom ring are solid.`,
        whatToLookFor: `Look for corner pieces with a ${bottomName} sticker in the top layer.`,
      },
      stageMGs
    );
  }

  // ==========================================================================
  // STAGE 3: MIDDLE LAYER EDGES (4 piece-by-piece mini-goals, top-layer first!)
  // ==========================================================================
  {
    const midSlots = [
      { frontIdx: 0, name: 'FR', slotDesc: 'Front-Right', cF: sideColors[0], cR: sideColors[1], idx: [23, 12] },
      { frontIdx: 1, name: 'RB', slotDesc: 'Back-Right', cF: sideColors[1], cR: sideColors[2], idx: [14, 48] },
      { frontIdx: 2, name: 'BL', slotDesc: 'Back-Left', cF: sideColors[2], cR: sideColors[3], idx: [50, 39] },
      { frontIdx: 3, name: 'LF', slotDesc: 'Front-Left', cF: sideColors[3], cR: sideColors[0], idx: [41, 21] },
    ];
    const isMidSolved = (sl) => cube.s[sl.idx[0]] === sl.cF && cube.s[sl.idx[1]] === sl.cR;
    const remaining = midSlots.filter((sl) => !isMidSolved(sl));
    const stageMGs = [];

    while (remaining.length > 0) {
      // Prioritize middle edges currently in the Top layer (frees trapped middle edges automatically!)
      remaining.sort((a, b) => {
        const ea = findEdge(cube, a.cF, a.cR);
        const eb = findEdge(cube, b.cF, b.cR);
        return (ea && ea.faces.includes('U') ? 0 : 1) - (eb && eb.faces.includes('U') ? 0 : 1);
      });

      const slot = remaining.shift();
      const nameF = COLOR_NAMES[slot.cF];
      const nameR = COLOR_NAMES[slot.cR];
      const startSnap = cube.clone();
      const rawMoves = [];
      let insertDir = 'Right';
      let guard = 0;

      while (!isMidSolved(slot) && guard++ < 8) {
        const e = findEdge(cube, slot.cF, slot.cR);
        if (!e) break;

        if (!e.faces.includes('U')) {
          const slotIdx = midSlots.findIndex((s) => s.name === e.name);
          pushRelAnnotated(
            cube,
            [
              ['R', `Pops the trapped ${nameF}–${nameR} edge out of the middle row.`],
              ["U'", 'Moves the paired corner aside to free the edge into the top layer.'],
              ["R'", 'Begins restoring the first layer.'],
              ["U'", 'Lines up the displaced bottom corner to drop back in.'],
              ["F'", 'Opens the front slot to re-seat the bottom corner.'],
              ['U', 'Slides the bottom corner back home.'],
              ['F', 'Closes the front slot — first layer intact and target edge is now on top!'],
            ],
            slotIdx,
            rawMoves
          );
        } else {
          const sideFace = e.faces.find((f) => f !== 'U');
          const sideIdx = Y_RING.indexOf(sideFace);
          const sideStickerColor = e.c1Face === sideFace ? slot.cF : slot.cR;
          const targetCenterIdx = sideColors.indexOf(sideStickerColor);
          const matchColorName = COLOR_NAMES[sideStickerColor];

          const diff = (sideIdx - targetCenterIdx + 4) % 4;
          if (diff === 1) {
            pushRelAnnotated(cube, [['U', `Matches the ${matchColorName} side sticker with the ${matchColorName} center (forming a vertical bar!).`]], 0, rawMoves);
          } else if (diff === 2) {
            pushRelAnnotated(cube, [['U2', `Matches the ${matchColorName} side sticker with the ${matchColorName} center (forming a vertical bar!).`]], 0, rawMoves);
          } else if (diff === 3) {
            pushRelAnnotated(cube, [["U'", `Matches the ${matchColorName} side sticker with the ${matchColorName} center (forming a vertical bar!).`]], 0, rawMoves);
          }

          if (targetCenterIdx === slot.frontIdx) {
            insertDir = 'Right';
            pushRelAnnotated(
              cube,
              [
                ['U', `Moves the ${nameF}–${nameR} edge AWAY from its right-hand target slot.`],
                ['R', 'Lifts up the matching bottom corner from the target slot.'],
                ["U'", 'Brings the edge back to pair up beside that bottom corner.'],
                ["R'", 'Lowers the side while keeping the newly paired corner-edge block in view.'],
                ["U'", 'Swings the paired block in front of its home slot.'],
                ["F'", 'Opens the front face to welcome the paired block.'],
                ['U', `Drops the paired ${nameF}–${nameR} edge + corner smoothly into place!`],
                ['F', 'Closes the front face — middle edge solved!'],
              ],
              targetCenterIdx,
              rawMoves
            );
          } else {
            insertDir = 'Left';
            pushRelAnnotated(
              cube,
              [
                ["U'", `Moves the ${nameF}–${nameR} edge AWAY from its left-hand target slot.`],
                ["L'", 'Lifts up the matching bottom corner from the target slot.'],
                ['U', 'Brings the edge back to pair up beside that bottom corner.'],
                ['L', 'Lowers the side while keeping the paired corner-edge block ready.'],
                ['U', 'Swings the paired block in front of its home slot.'],
                ['F', 'Opens the front face to welcome the paired block.'],
                ["U'", `Drops the paired ${nameF}–${nameR} edge + corner smoothly into place!`],
                ["F'", 'Closes the front face — middle edge solved!'],
              ],
              targetCenterIdx,
              rawMoves
            );
          }
        }
      }

      if (rawMoves.length > 0) {
        const built = buildMiniGoalSteps(startSnap, rawMoves, 'middleEdges', (c) => {
          const e = findEdge(c, slot.cF, slot.cR);
          return e ? e.idx : slot.idx;
        });
        stageMGs.push({
          title: `Insert the ${nameF}–${nameR} Middle Edge`,
          whyExplanation: `First line up the highlighted ${nameF}–${nameR} edge with its matching center to make a vertical color bar, then use the "${insertDir}-Slide" pattern to pair it with its bottom corner and drop both into the ${slot.slotDesc} slot.`,
          patternTip: `Middle-Edge ${insertDir}-Slide: Turn Away → Lift Corner → Pair → Drop Together`,
          targetPiece: { type: 'edge', label: `${nameF}–${nameR} Edge`, colors: [slot.cF, slot.cR] },
          matchTarget: { label: `${slot.slotDesc} (${nameF} & ${nameR} centers)`, colors: [slot.cF, slot.cR] },
          stateBefore: startSnap,
          stateAfter: built.endCube,
          moves: built.moves,
        });
      }
    }

    registerStage(
      {
        key: 'middleEdges',
        title: 'Middle Layer Edges',
        shortTitle: '3. Middle Layer',
        summary: 'Complete the entire lower two-thirds of the cube (F2L) by sliding the 4 middle-belt edges into place.',
        whatToLookFor: `Look on the top layer for edge pieces that do NOT have ${topName} on them.`,
      },
      stageMGs
    );
  }

  // ==========================================================================
  // STAGE 4: TOP CROSS (Orient Last Layer Edges — 1 to 2 shape-based mini-goals)
  // ==========================================================================
  {
    const stageMGs = [];
    let guard = 0;
    const topEdgeIndices = [1, 3, 5, 7, 19, 10, 46, 37];

    while (guard++ < 4) {
      const u = cube.getFace('U');
      const eU = u[1] === cU;
      const eR = u[5] === cU;
      const eD = u[7] === cU;
      const eL = u[3] === cU;
      const count = [eU, eR, eD, eL].filter(Boolean).length;
      if (count === 4) break;

      const startSnap = cube.clone();
      const rawMoves = [];
      let shapeName = '';
      let nextShape = '';

      if (count === 0) {
        shapeName = 'Center Dot (0 top edges flipped up)';
        nextShape = 'an L-Shape';
      } else if ((eL && eR) || (eU && eD)) {
        shapeName = 'Straight Line (2 opposite edges)';
        nextShape = `the complete ${topName} Top Cross!`;
        if (eU && eD) {
          pushRelAnnotated(cube, [['U', 'Turns the top line horizontal (left-to-right) before flipping.']], 0, rawMoves);
        }
      } else {
        shapeName = 'L-Shape (2 adjacent edges)';
        nextShape = 'a Straight Horizontal Line';
        if (eU && eR) pushRelAnnotated(cube, [["U'", 'Positions the L-Shape at back-left (9 & 12 o\'clock).']], 0, rawMoves);
        else if (eR && eD) pushRelAnnotated(cube, [['U2', 'Positions the L-Shape at back-left (9 & 12 o\'clock).']], 0, rawMoves);
        else if (eD && eL) pushRelAnnotated(cube, [['U', 'Positions the L-Shape at back-left (9 & 12 o\'clock).']], 0, rawMoves);
      }

      pushRelAnnotated(
        cube,
        [
          ['F', 'Tips the front face sideways to open the top edge flip.'],
          ['R', 'Right Trigger (1/4): lifts the right column up.'],
          ['U', 'Right Trigger (2/4): pushes the top row left.'],
          ["R'", 'Right Trigger (3/4): lowers the right column back down.'],
          ["U'", 'Right Trigger (4/4): returns the top row right.'],
          ["F'", `Closes the front face — transforms the ${shapeName.split(' ')[0]} into ${nextShape}`],
        ],
        0,
        rawMoves
      );

      const built = buildMiniGoalSteps(startSnap, rawMoves, 'ollCross', () => topEdgeIndices);
      stageMGs.push({
        title: count === 2 && ((eL && eR) || (eU && eD))
          ? `Complete the ${topName} Top Cross (from Line)`
          : `Advance Top Cross (from ${shapeName.split(' ')[0]})`,
        whyExplanation: `Right now the top shows a ${shapeName}. We tip the Front face, perform one Right Trigger (R U R' U'), and close Front — advancing cleanly to ${nextShape} while keeping the bottom two layers completely safe.`,
        patternTip: "Classic Top-Cross Formula: F + (R U R' U') + F'",
        targetPiece: { type: 'top-edges', label: `${topName} Top Cross Edges`, colors: [cU] },
        matchTarget: { label: `${topName} Top Center (+)`, colors: [cU] },
        stateBefore: startSnap,
        stateAfter: built.endCube,
        moves: built.moves,
      });
    }

    registerStage(
      {
        key: 'ollCross',
        title: `${topName} Top Cross`,
        shortTitle: '4. Top Cross',
        summary: `Flip the top edges to build a ${topName} cross on top (Dot → L-Shape → Line → Cross).`,
        whatToLookFor: `Look only at the 4 ${topName} edge stickers on the top face (ignore corners for now).`,
      },
      stageMGs
    );
  }

  // ==========================================================================
  // STAGE 5: SOLID TOP FACE (Orient Last Layer Corners — 1 to 2 Sune/Antisune mini-goals)
  // ==========================================================================
  {
    const stageMGs = [];
    const topCornerIndices = [0, 2, 6, 8, 18, 20, 9, 11, 45, 47, 36, 38];
    let guard = 0;

    while (guard++ < 4) {
      const u = cube.getFace('U');
      const cStatus = [u[6] === cU, u[8] === cU, u[2] === cU, u[0] === cU]; // ULF, UFR, URB, UBL
      const count = cStatus.filter(Boolean).length;
      if (count === 4) break;

      const startSnap = cube.clone();
      const rawMoves = [];
      let title = '';
      let why = '';
      let tip = "Sune Algorithm: R U R' U R U2 R'";

      if (count === 1) {
        const orientedIdx = cStatus.indexOf(true);
        const uTurns = [0, 1, 2, 3][orientedIdx];
        if (uTurns === 1) pushRelAnnotated(cube, [['U', `Points the "Fish" nose (the 1 solved ${topName} corner) to Front-Left.`]], 0, rawMoves);
        else if (uTurns === 2) pushRelAnnotated(cube, [['U2', `Points the "Fish" nose (the 1 solved ${topName} corner) to Front-Left.`]], 0, rawMoves);
        else if (uTurns === 3) pushRelAnnotated(cube, [["U'", `Points the "Fish" nose (the 1 solved ${topName} corner) to Front-Left.`]], 0, rawMoves);

        const trySune = cube.clone().applyMoves("R U R' U R U2 R'");
        if (trySune.getFace('U').every((c) => c === cU)) {
          title = `Solve Solid ${topName} Top ("Fish" → Sune)`;
          why = `You have the classic "Fish" pattern (1 ${topName} corner pointing up at Front-Left). One 7-move Sune twists all 3 remaining corners simultaneously to make the entire ${topName} top face solid!`;
          pushRelAnnotated(
            cube,
            [
              ['R', 'Lifts the front-right F2L pair out of its slot.'],
              ['U', 'Pushes the pair one step left across the top.'],
              ["R'", 'Lowers the right side back down.'],
              ['U', 'Moves the pair one step farther around the top.'],
              ['R', 'Lifts the right side to catch the pair on the far side.'],
              ['U2', 'Swings the pair 180° back into its right-hand track.'],
              ["R'", `Drops the pair home — entire ${topName} top face is now solid!`],
            ],
            0,
            rawMoves
          );
        } else {
          title = `Solve Solid ${topName} Top ("Reverse Fish" → Antisune)`;
          tip = "Antisune Algorithm: R U2 R' U' R U' R'";
          why = `You have the "Reverse Fish" pattern. Putting the solved ${topName} corner at Back-Right and running one 7-move Antisune twists all 3 remaining corners straight into a solid ${topName} top face!`;
          pushRelAnnotated(
            cube,
            [
              ['U2', `Moves the 1 solved ${topName} corner to Back-Right for the Reverse Fish setup.`],
              ['R', 'Lifts the front-right pair up into the top layer.'],
              ['U2', 'Swings the pair 180° across the top.'],
              ["R'", 'Lowers the right side.'],
              ["U'", 'Brings the pair one step back toward the right.'],
              ['R', 'Lifts the right slot to receive the pair.'],
              ["U'", 'Slides the pair cleanly into alignment.'],
              ["R'", `Drops the pair home — entire ${topName} top face is now solid!`],
            ],
            0,
            rawMoves
          );
        }
      } else if (count === 0) {
        title = `Twist Top Corners toward "Fish" (from 0 Corners)`;
        why = `None of the 4 top corners face ${topName} yet. Put a ${topName} corner sticker facing Left at Front-Left, then run one Sune to transform this into the easy 1-corner "Fish" shape.`;
        for (let r = 0; r < 4; r++) {
          if (cube.s[38] === cU) break;
          pushRelAnnotated(cube, [['U', `Turns top until a ${topName} sticker points Left on the front-left corner.`]], 0, rawMoves);
        }
        pushRelAnnotated(
          cube,
          [
            ['R', 'Sune (1/7): lifts right column up.'],
            ['U', 'Sune (2/7): turns top left.'],
            ["R'", 'Sune (3/7): lowers right column.'],
            ['U', 'Sune (4/7): turns top left again.'],
            ['R', 'Sune (5/7): lifts right column to catch the pair.'],
            ['U2', 'Sune (6/7): spins top halfway around.'],
            ["R'", 'Sune (7/7): lowers right column — creates a solvable Fish shape!'],
          ],
          0,
          rawMoves
        );
      } else {
        title = `Twist Top Corners toward "Fish" (from 2 Corners)`;
        why = `Two top corners already show ${topName}. Put an unsolved corner with ${topName} facing Front at Front-Left, then run one Sune to reach the 1-corner "Fish" shape.`;
        for (let r = 0; r < 4; r++) {
          if (cube.s[18] === cU) break;
          pushRelAnnotated(cube, [['U', `Turns top until a ${topName} sticker faces Front on the front-left corner.`]], 0, rawMoves);
        }
        pushRelAnnotated(
          cube,
          [
            ['R', 'Sune (1/7): lifts right column up.'],
            ['U', 'Sune (2/7): turns top left.'],
            ["R'", 'Sune (3/7): lowers right column.'],
            ['U', 'Sune (4/7): turns top left again.'],
            ['R', 'Sune (5/7): lifts right column to catch the pair.'],
            ['U2', 'Sune (6/7): spins top halfway around.'],
            ["R'", 'Sune (7/7): lowers right column — advances toward the Fish shape!'],
          ],
          0,
          rawMoves
        );
      }

      const built = buildMiniGoalSteps(startSnap, rawMoves, 'ollCorners', () => topCornerIndices);
      stageMGs.push({
        title,
        whyExplanation: why,
        patternTip: tip,
        targetPiece: { type: 'top-corners', label: `${topName} Top Corners`, colors: [cU] },
        matchTarget: { label: `Solid ${topName} Top Face`, colors: [cU] },
        stateBefore: startSnap,
        stateAfter: built.endCube,
        moves: built.moves,
      });
    }

    registerStage(
      {
        key: 'ollCorners',
        title: `Solid ${topName} Top Face`,
        shortTitle: '5. Top Face',
        summary: `Twist the remaining top corners so the entire ${topName} top face becomes one solid color.`,
        whatToLookFor: `Count how many ${topName} corner stickers already point up (look for the 1-corner "Fish").`,
      },
      stageMGs
    );
  }

  // ==========================================================================
  // STAGE 6: FINISH ALL SIDES (Permute Corners -> Permute Edges -> Final AUF)
  // ==========================================================================
  {
    const stageMGs = [];
    const topRingCorners = [18, 20, 9, 11, 45, 47, 36, 38];
    const topRingEdges = [19, 10, 46, 37];

    // 6a. Permute Top Corners
    const cornersSolvedRel = () =>
      cube.s[18] === cube.s[20] &&
      cube.s[9] === cube.s[11] &&
      cube.s[45] === cube.s[47] &&
      cube.s[36] === cube.s[38];

    let cGuard = 0;
    while (!cornersSolvedRel() && cGuard++ < 3) {
      const startSnap = cube.clone();
      const rawMoves = [];
      const pairs = [
        { side: 'Left', match: cube.s[36] === cube.s[38], color: cube.s[36] },
        { side: 'Front', match: cube.s[18] === cube.s[20], color: cube.s[18] },
        { side: 'Right', match: cube.s[9] === cube.s[11], color: cube.s[9] },
        { side: 'Back', match: cube.s[45] === cube.s[47], color: cube.s[45] },
      ];
      const hl = pairs.findIndex((p) => p.match);
      const hasHeadlights = hl !== -1;

      if (hl === 1) pushRelAnnotated(cube, [['U', `Moves the matching ${COLOR_NAMES[pairs[hl].color]} "headlights" corners to the LEFT side.`]], 0, rawMoves);
      else if (hl === 2) pushRelAnnotated(cube, [['U2', `Moves the matching ${COLOR_NAMES[pairs[hl].color]} "headlights" corners to the LEFT side.`]], 0, rawMoves);
      else if (hl === 3) pushRelAnnotated(cube, [["U'", `Moves the matching ${COLOR_NAMES[pairs[hl].color]} "headlights" corners to the LEFT side.`]], 0, rawMoves);

      pushRelAnnotated(
        cube,
        [
          ['R', 'T-Perm (1/14): start with Sexy Move — R'],
          ['U', 'T-Perm (2/14): U'],
          ["R'", "T-Perm (3/14): R'"],
          ["U'", "T-Perm (4/14): U'"],
          ["R'", 'T-Perm (5/14): begin Sledgehammer transition — R\''],
          ['F', 'T-Perm (6/14): F'],
          ['R2', 'T-Perm (7/14): double right turn — R2'],
          ["U'", 'T-Perm (8/14): U\''],
          ["R'", 'T-Perm (9/14): R\''],
          ["U'", 'T-Perm (10/14): U\''],
          ['R', 'T-Perm (11/14): finish bracket — R'],
          ['U', 'T-Perm (12/14): U'],
          ["R'", "T-Perm (13/14): R'"],
          ["F'", "T-Perm (14/14): close Front — swaps the two right-hand top corners!"],
        ],
        0,
        rawMoves
      );

      const built = buildMiniGoalSteps(startSnap, rawMoves, 'pll', () => topRingCorners);
      stageMGs.push({
        title: hasHeadlights
          ? 'Match All 4 Top Corners (Headlights Swap)'
          : 'Create Matching "Headlights" Corners',
        whyExplanation: hasHeadlights
          ? `Notice the two matching ${COLOR_NAMES[pairs[hl].color]} corner stickers ("headlights"). Holding them on the LEFT side and running the T-Perm swaps the two mismatched right corners so every side gets matching corners!`
          : 'No side has matching corner "headlights" yet. Running the T-Perm corner swap once creates a pair of matching headlights so the next step finishes all 4 corners.',
        patternTip: "T-Perm Corner Swap: (R U R' U') R' F R2 U' R' U' (R U R') F'",
        targetPiece: { type: 'top-corners', label: 'Top-Layer Side Corners', colors: sideColors },
        matchTarget: { label: 'Matching corner pairs on all 4 sides', colors: sideColors },
        stateBefore: startSnap,
        stateAfter: built.endCube,
        moves: built.moves,
      });
    }

    // Align corners with side centers before edge cycle
    if (cube.s[18] !== sideColors[0]) {
      const startSnap = cube.clone();
      const rawMoves = [];
      let turns = 0;
      while (cube.s[18] !== sideColors[0] && turns < 4) {
        cube.applyMove('U');
        turns++;
      }
      const m = turns === 1 ? 'U' : turns === 2 ? 'U2' : "U'";
      rawMoves.push({ move: m, purpose: `Aligns all 4 matched top corners directly over their matching side centers!` });
      const built = buildMiniGoalSteps(startSnap, rawMoves, 'pll', () => topRingCorners);
      stageMGs.push({
        title: 'Line Up Top Corners with Side Centers',
        whyExplanation: 'All 4 top corners now match each other — turn the top layer to line them up with their matching side faces!',
        patternTip: 'Quick Alignment Turn (AUF)',
        targetPiece: { type: 'top-corners', label: 'Matched Top Corners', colors: sideColors },
        matchTarget: { label: 'All 4 Side Centers', colors: sideColors },
        stateBefore: startSnap,
        stateAfter: built.endCube,
        moves: built.moves,
      });
    }

    // 6b. Permute Final Top Edges (Ua-Perm / Ub-Perm)
    let eGuard = 0;
    while (!cube.isSolved() && eGuard++ < 3) {
      const startSnap = cube.clone();
      const rawMoves = [];
      const barF = cube.s[19] === cube.s[18];
      const barR = cube.s[10] === cube.s[9];
      const barB = cube.s[46] === cube.s[45];
      const barL = cube.s[37] === cube.s[36];

      let frontIdx = 0;
      let solvedSideName = null;
      if (barB) { frontIdx = 0; solvedSideName = COLOR_NAMES[sideColors[2]]; }
      else if (barL) { frontIdx = 1; solvedSideName = COLOR_NAMES[sideColors[3]]; }
      else if (barF) { frontIdx = 2; solvedSideName = COLOR_NAMES[sideColors[0]]; }
      else if (barR) { frontIdx = 3; solvedSideName = COLOR_NAMES[sideColors[1]]; }

      const ubMoves = parseMoveString("R2 U R U R' U' R' U' R' U R'").map((m) => relMove(m, frontIdx));
      const useUb = cube.clone().applyMoves(ubMoves).isSolved();

      if (useUb) {
        pushRelAnnotated(
          cube,
          [
            ['R2', 'Ub-Perm (1/11): flip right layer 180°'],
            ['U', 'Ub-Perm (2/11): U'],
            ['R', 'Ub-Perm (3/11): R'],
            ['U', 'Ub-Perm (4/11): U'],
            ["R'", "Ub-Perm (5/11): R'"],
            ["U'", "Ub-Perm (6/11): U'"],
            ["R'", "Ub-Perm (7/11): R'"],
            ["U'", "Ub-Perm (8/11): U'"],
            ["R'", "Ub-Perm (9/11): R'"],
            ['U', 'Ub-Perm (10/11): U'],
            ["R'", "Ub-Perm (11/11): R' — cycles the last 3 top edges clockwise to solve the cube!"],
          ],
          frontIdx,
          rawMoves
        );
      } else {
        pushRelAnnotated(
          cube,
          [
            ['R', 'Ua-Perm (1/11): R'],
            ["U'", "Ua-Perm (2/11): U'"],
            ['R', 'Ua-Perm (3/11): R'],
            ['U', 'Ua-Perm (4/11): U'],
            ['R', 'Ua-Perm (5/11): R'],
            ['U', 'Ua-Perm (6/11): U'],
            ['R', 'Ua-Perm (7/11): R'],
            ["U'", "Ua-Perm (8/11): U'"],
            ["R'", "Ua-Perm (9/11): R'"],
            ["U'", "Ua-Perm (10/11): U'"],
            ['R2', 'Ua-Perm (11/11): R2 — cycles the last 3 top edges counter-clockwise!'],
          ],
          frontIdx,
          rawMoves
        );
      }

      const built = buildMiniGoalSteps(startSnap, rawMoves, 'pll', () => topRingEdges);
      const finishesCube = built.endCube.isSolved();
      stageMGs.push({
        title: finishesCube ? 'Cycle the Final 3 Edges to Finish! 🎉' : 'Cycle Top Edges to Create a Solid Side',
        whyExplanation: solvedSideName
          ? `The ${solvedSideName} side is already completely solid! Keeping it fixed while cycling the other 3 top edges ${useUb ? 'clockwise' : 'counter-clockwise'} drops every final edge straight into place.`
          : 'All 4 top edges still need to swap around. Running one 3-edge cycle solves one complete side so the final cycle finishes the cube!',
        patternTip: useUb
          ? "Ub-Perm (Clockwise 3-Edge Cycle): R2 U R U R' U' R' U' R' U R'"
          : "Ua-Perm (Counter-Clockwise 3-Edge Cycle): R U' R U R U R U' R' U' R2",
        targetPiece: { type: 'top-layer', label: 'Final Top-Layer Edges', colors: sideColors },
        matchTarget: { label: 'All 6 Solid Faces!', colors: [cU, cF, cD] },
        stateBefore: startSnap,
        stateAfter: built.endCube,
        moves: built.moves,
      });
    }

    registerStage(
      {
        key: 'pll',
        title: 'Finish the Final Layer',
        shortTitle: '6. Finish!',
        summary: 'Match the final top-layer corners and cycle the last 3 edges into their home slots to solve the cube!',
        whatToLookFor: 'Look around the top ring for matching corner pairs ("headlights") and any completed solid side.',
      },
      stageMGs
    );
  }

  const totalMoves = miniGoals.reduce((acc, mg) => acc + mg.moves.length, 0);

  return {
    solved: cube.isSolved(),
    pattern,
    initialCube: initialCube.clone(),
    finalCube: cube,
    holdFrontColor: COLOR_NAMES[cF],
    holdFrontCode: cF,
    holdTopColor: topName,
    holdTopCode: cU,
    totalMoves,
    stages,
    miniGoals,
  };
}
