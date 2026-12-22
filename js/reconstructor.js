/**
 * reconstructor.js — Video Keyframe-to-Move Solution Reconstructor
 *
 * Uses exact 3x3x3 state transition search (1-move & 2-move BFS + Beam Search)
 * with Backward-from-Solved State Inference so even without pre-scanning the hidden
 * back/bottom/left faces, every move AND the full 54-sticker starting scramble can
 * be reconstructed and cross-checked against all observed video frames!
 */

import {
  CubeState,
  ALL_FACE_MOVES,
  ALL_ROTATIONS,
  FACE_OFFSET,
  OPPOSITE_COLOR,
  invertMove,
  invertMoves,
  solveCubeHuman,
} from './cube.js';

const SEARCH_MOVES_1 = [...ALL_FACE_MOVES];
const SEARCH_MOVES_WITH_ROT = [...ALL_FACE_MOVES, ...ALL_ROTATIONS];

// Precompute non-redundant 2-move pairs (18 * 15 = 270 pairs) for bridging occluded/fast double-turns
const SAME_FACE = (a, b) => a[0] === b[0];
const SEARCH_PAIRS_2 = [];
for (const m1 of ALL_FACE_MOVES) {
  for (const m2 of ALL_FACE_MOVES) {
    if (!SAME_FACE(m1, m2)) {
      SEARCH_PAIRS_2.push([m1, m2]);
    }
  }
}

/**
 * Score how well a full 54-sticker CubeState matches an observed set of visible faces.
 * Returns { score (0..1), matched, total, weightedMatch }
 */
export function matchCubeToObservation(cube, obs, visibleFaces) {
  let matched = 0;
  let total = 0;
  let weightSum = 0;
  let matchWeight = 0;

  for (const face of visibleFaces) {
    const obsArr = obs.faces[face];
    const confArr = obs.confidences?.[face];
    if (!obsArr) continue;
    const off = FACE_OFFSET[face];
    for (let i = 0; i < 9; i++) {
      const col = obsArr[i];
      if (!col || col === 'X') continue;
      const w = confArr ? Math.max(0.2, confArr[i]) : 1.0;
      total++;
      weightSum += w;
      if (cube.s[off + i] === col) {
        matched++;
        matchWeight += w;
      }
    }
  }

  return {
    score: weightSum > 0 ? matchWeight / weightSum : 0,
    matched,
    total,
  };
}

/**
 * Check if an observation looks like a solved visible set (each visible face has uniform color).
 */
export function isObservationSolved(obs, visibleFaces) {
  let uniformFaces = 0;
  for (const f of visibleFaces) {
    const arr = obs.faces[f];
    if (!arr) continue;
    const center = arr[4];
    if (!center || center === 'X') return false;
    let same = 0;
    for (let i = 0; i < 9; i++) {
      if (arr[i] === center) same++;
    }
    if (same >= 8) uniformFaces++; // allow 1 noisy glare sticker
  }
  return uniformFaces === visibleFaces.length;
}

/**
 * Build an oriented solved CubeState matching the observed U, F, R center colors.
 * Handles any user cube orientation (e.g., Yellow on top, Blue in front, etc.)!
 */
export function buildOrientedSolvedCube(obs, visibleFaces) {
  const cube = new CubeState();
  const cU = obs.faces.U?.[4];
  const cF = obs.faces.F?.[4];
  const cR = obs.faces.R?.[4];

  // Try all 24 standard cube orientations to find the one matching observed centers
  const rotSeqs = [
    [], ['y'], ['y2'], ["y'"],
    ['x'], ['x', 'y'], ['x', 'y2'], ['x', "y'"],
    ["x'"], ["x'", 'y'], ["x'", 'y2'], ["x'", "y'"],
    ['x2'], ['x2', 'y'], ['x2', 'y2'], ['x2', "y'"],
    ['z'], ['z', 'y'], ['z', 'y2'], ['z', "y'"],
    ["z'"], ["z'", 'y'], ["z'", 'y2'], ["z'", "y'"],
  ];

  let bestCube = cube.clone();
  let bestMatches = -1;

  for (const seq of rotSeqs) {
    const cand = new CubeState().applyMoves(seq);
    let m = 0;
    if (cU && cU !== 'X' && cand.getCenter('U') === cU) m++;
    if (cF && cF !== 'X' && cand.getCenter('F') === cF) m++;
    if (cR && cR !== 'X' && cand.getCenter('R') === cR) m++;
    if (m > bestMatches) {
      bestMatches = m;
      bestCube = cand;
    }
  }

  // Fallback if custom color scheme (non-standard chirality): set faces directly from observed centers
  if (bestMatches < Math.min(2, visibleFaces.length) && cF && cF !== 'X') {
    const fallback = new CubeState();
    if (cU && cU !== 'X') {
      fallback.setFace('U', Array(9).fill(cU));
      fallback.setFace('D', Array(9).fill(OPPOSITE_COLOR[cU] || 'Y'));
    }
    fallback.setFace('F', Array(9).fill(cF));
    fallback.setFace('B', Array(9).fill(OPPOSITE_COLOR[cF] || 'B'));
    if (cR && cR !== 'X') {
      fallback.setFace('R', Array(9).fill(cR));
      fallback.setFace('L', Array(9).fill(OPPOSITE_COLOR[cR] || 'O'));
    }
    return fallback;
  }

  return bestCube;
}

/**
 * Score how well a candidate move's spatial layer aligns with observed ROI motion zones.
 * Used as a small tie-breaker when two moves look visually similar (especially in Front-only mode).
 */
function motionZoneBonus(move, zoneEnergy) {
  if (!zoneEnergy) return 0;
  const total = zoneEnergy.top + zoneEnergy.bottom + zoneEnergy.left + zoneEnergy.right;
  if (total < 1e-5) return 0;
  const base = move[0];
  const norm = {
    top: zoneEnergy.top / total,
    bottom: zoneEnergy.bottom / total,
    left: zoneEnergy.left / total,
    right: zoneEnergy.right / total,
  };
  if (base === 'U') return norm.top * 0.08;
  if (base === 'D') return norm.bottom * 0.08;
  if (base === 'L') return norm.left * 0.08;
  if (base === 'R') return norm.right * 0.08;
  if (base === 'F') return 0.03;
  return 0.01;
}

/**
 * Reconstruct the step-by-step move sequence from video analysis output.
 *
 * Strategy:
 *  1. If `initialCube` is provided (pre-scanned 6 faces), run Forward Beam Search from `initialCube`.
 *  2. Otherwise, if the final keyframe looks solved (or `assumeEndsSolved` is true),
 *     run Backward Beam Search from the oriented Solved Cube! This recovers BOTH the exact moves
 *     AND the exact 54-sticker starting cube state (including hidden faces!).
 *  3. If the video ends unsolved and no pre-scan was given, infer best-fit orientation & run Forward Beam Search.
 */
export function reconstructSolution(visionResult, options = {}) {
  const {
    initialCube = null,
    assumeEndsSolved = true,
    beamWidth = 8,
  } = options;

  const { keyframes, transitions, faces } = visionResult;

  if (!keyframes || keyframes.length === 0) {
    return {
      success: false,
      method: 'none',
      initialCube: initialCube ? initialCube.clone() : new CubeState(),
      finalCube: initialCube ? initialCube.clone() : new CubeState(),
      steps: [],
      overallConfidence: 0,
      endsSolved: false,
      warnings: ['No clear cube frames could be detected in the video. Try keeping the cube centered inside the alignment guide with good lighting.'],
    };
  }

  const lastKf = keyframes[keyframes.length - 1];
  const detectedSolvedEnd = isObservationSolved(lastKf.obs, faces);
  const useBackward = !initialCube && (detectedSolvedEnd || assumeEndsSolved);

  const warnings = [];

  if (keyframes.length === 1) {
    const startCube = initialCube
      ? initialCube.clone()
      : buildOrientedSolvedCube(lastKf.obs, faces);
    warnings.push('Only 1 stable cube state was detected. Make sure the recording captures distinct turns with brief pauses or steady framing.');
    return {
      success: true,
      method: useBackward ? 'backward-beam' : 'forward-beam',
      initialCube: startCube.clone(),
      finalCube: startCube.clone(),
      steps: [],
      overallConfidence: lastKf.obs.avgConfidence,
      endsSolved: startCube.isSolved(),
      warnings,
    };
  }

  if (useBackward) {
    return runBackwardBeamSearch(keyframes, transitions, faces, beamWidth, detectedSolvedEnd, warnings);
  }
  return runForwardBeamSearch(initialCube, keyframes, transitions, faces, beamWidth, warnings);
}

function runBackwardBeamSearch(keyframes, transitions, faces, beamWidth, detectedSolvedEnd, warnings) {
  const K = keyframes.length;
  const endCube = buildOrientedSolvedCube(keyframes[K - 1].obs, faces);
  const endMatch = matchCubeToObservation(endCube, keyframes[K - 1].obs, faces);

  if (!detectedSolvedEnd) {
    warnings.push(
      'The final video frame did not clearly show uniform solved faces; reconstruction anchored to the solved state matching your center colors. You can adjust any uncertain move below.'
    );
  }

  // Beam node: { cube: CubeState (at current backward step), totalScore, history: [ { moves, transIdx, matchScore, ambiguous, source } ] }
  let beam = [{
    cube: endCube,
    totalScore: endMatch.score,
    history: [],
  }];

  for (let k = K - 1; k >= 1; k--) {
    const prevKf = keyframes[k - 1];
    const currKf = keyframes[k];
    const trans = transitions[k - 1];

    // Did any visible center sticker change? If so, include whole-cube rotations!
    let centerChanged = false;
    for (const f of faces) {
      const cA = prevKf.obs.faces[f]?.[4];
      const cB = currKf.obs.faces[f]?.[4];
      if (cA && cB && cA !== 'X' && cB !== 'X' && cA !== cB) {
        centerChanged = true;
      }
    }
    const singleMoves = centerChanged ? SEARCH_MOVES_WITH_ROT : SEARCH_MOVES_1;

    const candidates = [];
    let bestSingleScore = 0;

    for (const node of beam) {
      // 1-move backward candidates (applying inverse of forward move m)
      for (const m of singleMoves) {
        const inv = invertMove(m);
        const prevCube = node.cube.clone().applyMove(inv);
        const mRes = matchCubeToObservation(prevCube, prevKf.obs, faces);
        const bonus = motionZoneBonus(m, trans?.zoneEnergy);
        const stepScore = mRes.score + bonus;
        if (mRes.score > bestSingleScore) bestSingleScore = mRes.score;

        candidates.push({
          cube: prevCube,
          totalScore: node.totalScore + stepScore,
          stepMatch: mRes.score,
          moves: [m],
          source: 'observed-1',
          history: node.history,
        });
      }
    }

    // If no single move achieved >= 0.88 match, also search 2-move pairs (handles fast double-turns or brief hand occlusion!)
    if (bestSingleScore < 0.88) {
      for (const node of beam.slice(0, 4)) {
        for (const [m1, m2] of SEARCH_PAIRS_2) {
          // Forward sequence [m1, m2] => backward inverse is [inv(m2), inv(m1)]
          const prevCube = node.cube.clone().applyMove(invertMove(m2)).applyMove(invertMove(m1));
          const mRes = matchCubeToObservation(prevCube, prevKf.obs, faces);
          // Slight parsimony penalty (-0.045) so 2-move only beats 1-move when visually clearly better
          const stepScore = mRes.score - 0.045;
          if (mRes.score > bestSingleScore + 0.05) {
            candidates.push({
              cube: prevCube,
              totalScore: node.totalScore + stepScore,
              stepMatch: mRes.score,
              moves: [m1, m2],
              source: 'observed-2',
              history: node.history,
            });
          }
        }
      }
    }

    // Sort candidates by cumulative score descending and deduplicate by cube state string
    candidates.sort((a, b) => b.totalScore - a.totalScore);
    const nextBeam = [];
    const seen = new Set();
    for (const cand of candidates) {
      const key = cand.cube.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      nextBeam.push({
        cube: cand.cube,
        totalScore: cand.totalScore,
        history: [
          ...cand.history,
          {
            moves: cand.moves,
            transIdx: k - 1,
            matchScore: cand.stepMatch,
            ambiguous: cand.stepMatch < 0.72,
            source: cand.source,
          },
        ],
      });
      if (nextBeam.length >= beamWidth) break;
    }

    beam = nextBeam;
  }

  const best = beam[0];
  const initialCube = best.cube.clone();

  // Reverse history to put steps in chronological forward order
  const chronEntries = [...best.history].reverse();

  // Build flat per-move timeline steps with exact before/after states and video timestamps
  const steps = [];
  let runningCube = initialCube.clone();
  let sumConf = 0;

  for (const entry of chronEntries) {
    const trans = transitions[entry.transIdx];
    const nMoves = entry.moves.length;
    const dur = trans ? Math.max(120, trans.endMs - trans.startMs) : 400;
    const perMoveDur = dur / nMoves;

    for (let j = 0; j < nMoves; j++) {
      const m = entry.moves[j];
      const before = runningCube.clone();
      runningCube.applyMove(m);
      const after = runningCube.clone();

      const startMs = trans ? Math.round(trans.startMs + j * perMoveDur) : 0;
      const endMs = trans ? Math.round(trans.startMs + (j + 1) * perMoveDur) : 400;
      const conf = Math.max(0.1, Math.min(1, entry.matchScore));
      sumConf += conf;

      steps.push({
        index: steps.length,
        move: m,
        startMs,
        endMs,
        peakMs: Math.round((startMs + endMs) / 2),
        confidence: conf,
        ambiguous: entry.ambiguous,
        source: entry.source,
        keyframeFrom: entry.transIdx,
        keyframeTo: entry.transIdx + 1,
        stateBefore: before,
        stateAfter: after,
      });
    }
  }

  const overallConfidence = steps.length > 0 ? sumConf / steps.length : endMatch.score;
  const lowConfCount = steps.filter((s) => s.ambiguous).length;
  if (lowConfCount > 0) {
    warnings.push(
      `${lowConfCount} turn${lowConfCount > 1 ? 's' : ''} had partial hand occlusion or glare. Click any highlighted move in the Move Inspector to verify or tweak it.`
    );
  }

  return {
    success: true,
    method: 'backward-beam',
    initialCube,
    finalCube: runningCube,
    steps,
    overallConfidence,
    endsSolved: runningCube.isSolved(),
    warnings,
  };
}

function runForwardBeamSearch(initialCubeInput, keyframes, transitions, faces, beamWidth, warnings) {
  const startCube = initialCubeInput
    ? initialCubeInput.clone()
    : buildOrientedSolvedCube(keyframes[0].obs, faces);

  const K = keyframes.length;
  let beam = [{
    cube: startCube,
    totalScore: matchCubeToObservation(startCube, keyframes[0].obs, faces).score,
    history: [],
  }];

  for (let k = 0; k < K - 1; k++) {
    const currKf = keyframes[k];
    const nextKf = keyframes[k + 1];
    const trans = transitions[k];

    let centerChanged = false;
    for (const f of faces) {
      const cA = currKf.obs.faces[f]?.[4];
      const cB = nextKf.obs.faces[f]?.[4];
      if (cA && cB && cA !== 'X' && cB !== 'X' && cA !== cB) {
        centerChanged = true;
      }
    }
    const singleMoves = centerChanged ? SEARCH_MOVES_WITH_ROT : SEARCH_MOVES_1;

    const candidates = [];
    let bestSingleScore = 0;

    for (const node of beam) {
      for (const m of singleMoves) {
        const nextCube = node.cube.clone().applyMove(m);
        const mRes = matchCubeToObservation(nextCube, nextKf.obs, faces);
        const bonus = motionZoneBonus(m, trans?.zoneEnergy);
        if (mRes.score > bestSingleScore) bestSingleScore = mRes.score;
        candidates.push({
          cube: nextCube,
          totalScore: node.totalScore + mRes.score + bonus,
          stepMatch: mRes.score,
          moves: [m],
          source: 'observed-1',
          history: node.history,
        });
      }
    }

    if (bestSingleScore < 0.88) {
      for (const node of beam.slice(0, 4)) {
        for (const [m1, m2] of SEARCH_PAIRS_2) {
          const nextCube = node.cube.clone().applyMove(m1).applyMove(m2);
          const mRes = matchCubeToObservation(nextCube, nextKf.obs, faces);
          if (mRes.score > bestSingleScore + 0.05) {
            candidates.push({
              cube: nextCube,
              totalScore: node.totalScore + mRes.score - 0.045,
              stepMatch: mRes.score,
              moves: [m1, m2],
              source: 'observed-2',
              history: node.history,
            });
          }
        }
      }
    }

    candidates.sort((a, b) => b.totalScore - a.totalScore);
    const nextBeam = [];
    const seen = new Set();
    for (const cand of candidates) {
      const key = cand.cube.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      nextBeam.push({
        cube: cand.cube,
        totalScore: cand.totalScore,
        history: [
          ...cand.history,
          {
            moves: cand.moves,
            transIdx: k,
            matchScore: cand.stepMatch,
            ambiguous: cand.stepMatch < 0.72,
            source: cand.source,
          },
        ],
      });
      if (nextBeam.length >= beamWidth) break;
    }
    beam = nextBeam;
  }

  const best = beam[0];
  const steps = [];
  let runningCube = startCube.clone();
  let sumConf = 0;

  for (const entry of best.history) {
    const trans = transitions[entry.transIdx];
    const nMoves = entry.moves.length;
    const dur = trans ? Math.max(120, trans.endMs - trans.startMs) : 400;
    const perMoveDur = dur / nMoves;

    for (let j = 0; j < nMoves; j++) {
      const m = entry.moves[j];
      const before = runningCube.clone();
      runningCube.applyMove(m);
      const after = runningCube.clone();
      const startMs = trans ? Math.round(trans.startMs + j * perMoveDur) : 0;
      const endMs = trans ? Math.round(trans.startMs + (j + 1) * perMoveDur) : 400;
      const conf = Math.max(0.1, Math.min(1, entry.matchScore));
      sumConf += conf;
      steps.push({
        index: steps.length,
        move: m,
        startMs,
        endMs,
        peakMs: Math.round((startMs + endMs) / 2),
        confidence: conf,
        ambiguous: entry.ambiguous,
        source: entry.source,
        keyframeFrom: entry.transIdx,
        keyframeTo: entry.transIdx + 1,
        stateBefore: before,
        stateAfter: after,
      });
    }
  }

  // If the user started from a pre-scanned cube and the video ended solved, but occlusion caused
  // finalCube to drift slightly from solved, offer/append solver bridge note
  if (!runningCube.isSolved() && isObservationSolved(keyframes[K - 1].obs, faces)) {
    const bridge = solveCubeHuman(runningCube);
    if (bridge.solved && bridge.moves.length > 0 && bridge.moves.length <= 12) {
      const lastMs = keyframes[K - 1].startMs;
      warnings.push(
        `Appended ${bridge.moves.length} solver-inferred finishing moves to reconcile an occluded section with the solved final frame.`
      );
      for (const m of bridge.moves) {
        const before = runningCube.clone();
        runningCube.applyMove(m);
        steps.push({
          index: steps.length,
          move: m,
          startMs: lastMs,
          endMs: lastMs + 250,
          peakMs: lastMs + 125,
          confidence: 0.45,
          ambiguous: true,
          source: 'solver-bridge',
          keyframeFrom: K - 1,
          keyframeTo: K - 1,
          stateBefore: before,
          stateAfter: runningCube.clone(),
        });
      }
    }
  }

  return {
    success: true,
    method: 'forward-beam',
    initialCube: startCube,
    finalCube: runningCube,
    steps,
    overallConfidence: steps.length > 0 ? sumConf / steps.length : 0,
    endsSolved: runningCube.isSolved(),
    warnings,
  };
}

/**
 * Rebuild step states cleanly after a user manually edits the reconstructed move list
 * (re-anchors from the solved end-state if `anchorEnd` is true, or from `initialCube` otherwise).
 */
export function rebuildFromEditedMoves(moves, originalSteps, { initialCube = null, finalCube = null, anchorEnd = true } = {}) {
  let startCube;
  if (anchorEnd && finalCube) {
    startCube = finalCube.clone().applyMoves(invertMoves(moves));
  } else if (initialCube) {
    startCube = initialCube.clone();
  } else {
    startCube = new CubeState().applyMoves(invertMoves(moves));
  }

  const running = startCube.clone();
  const totalMs = originalSteps.length > 0 ? originalSteps[originalSteps.length - 1].endMs : moves.length * 600;
  const steps = moves.map((m, idx) => {
    const ref = originalSteps[Math.min(idx, originalSteps.length - 1)];
    const startMs = originalSteps[idx]?.startMs ?? Math.round((idx / Math.max(1, moves.length)) * totalMs);
    const endMs = originalSteps[idx]?.endMs ?? Math.round(((idx + 1) / Math.max(1, moves.length)) * totalMs);
    const before = running.clone();
    running.applyMove(m);
    return {
      index: idx,
      move: m,
      startMs,
      endMs,
      peakMs: Math.round((startMs + endMs) / 2),
      confidence: originalSteps[idx]?.move === m ? (ref?.confidence ?? 0.95) : 1.0,
      ambiguous: false,
      source: originalSteps[idx]?.move === m ? (ref?.source ?? 'observed-1') : 'user-edited',
      keyframeFrom: ref?.keyframeFrom ?? idx,
      keyframeTo: ref?.keyframeTo ?? idx + 1,
      stateBefore: before,
      stateAfter: running.clone(),
    };
  });

  return {
    success: true,
    method: 'edited',
    initialCube: startCube,
    finalCube: running,
    steps,
    overallConfidence: steps.length > 0 ? steps.reduce((a, s) => a + s.confidence, 0) / steps.length : 1,
    endsSolved: running.isSolved(),
    warnings: [],
  };
}
