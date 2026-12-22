/**
 * reconstructor.js — Turns tracked moves (move-tracker.js) into a solution to step through:
 * cube states before and after every move, held the way the solve is easiest to follow.
 */

import { CubeState, invertMoves } from './cube.js';
import { detectAlgorithmsInMoves } from './explainer.js';

export const UNSEEN = '?'; // stands for turns the camera did not see

const HOLDS = ['', 'x', 'x2', "x'", 'z', "z'"].flatMap((tilt) => ['', 'y', 'y2', "y'"].map((spin) => [tilt, spin].filter(Boolean)));

const cubeOf = (stickers) => {
  const cube = new CubeState();
  cube.s = [...stickers];
  return cube;
};

/** The same solve with the cube held differently. */
function heldAs(hold, start, steps) {
  const plain = new CubeState();
  const turned = new CubeState().applyMoves(hold);
  const rename = Object.fromEntries(['U', 'R', 'F', 'D', 'L', 'B'].map((f) => [f, ['U', 'R', 'F', 'D', 'L', 'B'].find((g) => turned.getCenter(g) === plain.getCenter(f))]));
  return {
    start: cubeOf(start).applyMoves(hold),
    moves: steps.map((s) => (s.move ? rename[s.move[0]] + s.move.slice(1) : UNSEEN)),
    after: steps.map((s) => (s.stickers ? cubeOf(s.stickers).applyMoves(hold) : null)),
  };
}

/** Hold the cube with the first side solved at the bottom, facing so that known algorithms show. */
function bestHold(start, steps) {
  let best = null;
  for (const hold of HOLDS) {
    const view = heldAs(hold, start, steps);
    const cube = view.start.clone();
    let layers = Infinity;
    let cross = Infinity;
    const check = (n) => {
      const p = cube.evaluateProgress();
      if (p.crossSolved) cross = Math.min(cross, n);
      if (p.f2lSolved) layers = Math.min(layers, n);
    };
    check(0);
    view.moves.forEach((m, i) => {
      if (view.after[i]) cube.s = [...view.after[i].s];
      else cube.applyMove(m);
      check(i + 1);
    });
    const known = detectAlgorithmsInMoves(view.moves).reduce((n, p) => n + p.moves.length, 0);
    const easy = view.moves.filter((m) => 'URF'.includes(m[0])).length;
    const rank = [Math.min(layers, 1e6), Math.min(cross, 1e6), -known, -easy];
    const d = best ? rank.map((v, i) => v - best.rank[i]).find((v) => v !== 0) ?? 0 : -1;
    if (d < 0) best = { ...view, hold, rank };
  }
  return best;
}

const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;

/** @param tracked result of trackSolve() without error */
export function buildReconstruction(tracked) {
  const { start, moves, after, hold } = bestHold(tracked.startStickers, tracked.steps);
  const running = start.clone();
  const steps = tracked.steps.map((s, i) => {
    const stateBefore = running.clone();
    if (after[i]) running.s = [...after[i].s];
    else running.applyMove(moves[i]);
    return {
      index: i,
      move: moves[i],
      startMs: s.startMs,
      endMs: s.endMs,
      peakMs: Math.round((s.startMs + s.endMs) / 2),
      confidence: s.confidence,
      ambiguous: s.confidence < 0.6,
      stateBefore,
      stateAfter: running.clone(),
    };
  });

  const warnings = [];
  for (const s of steps) {
    if (s.move === UNSEEN) warnings.push(`Between ${secs(s.startMs)} and ${secs(s.endMs)} the cube could not be seen well enough to tell the turns. Everything before and after is known.`);
  }
  if (tracked.lostStart) warnings.push(`The turns before ${secs(tracked.startMs)} could not be followed, so the solution starts there. Next time, show all six sides before you start solving.`);
  if (tracked.lostEnd) warnings.push(`The turns after ${secs(tracked.endMs)} could not be followed. Next time, finish by holding the solved cube still for a second.`);
  const unsure = steps.filter((s) => s.ambiguous && s.move !== UNSEEN).length;
  if (unsure > 0) warnings.push(`${unsure} turn${unsure > 1 ? 's were' : ' was'} made while the cube was hard to see. ${unsure > 1 ? 'They are' : 'It is'} marked in the list; check ${unsure > 1 ? 'them' : 'it'} against the video.`);

  const real = steps.filter((s) => s.move !== UNSEEN);
  return {
    method: tracked.anchors.start && tracked.anchors.end ? 'both' : tracked.anchors.start ? 'forward' : 'backward',
    anchors: tracked.anchors,
    hold,
    initialCube: start,
    finalCube: running,
    steps,
    overallConfidence: real.length > 0 ? real.reduce((sum, s) => sum + s.confidence, 0) / real.length : tracked.explained,
    endsSolved: running.isSolved(),
    warnings,
  };
}

/**
 * Rebuild step states after the user edited the move list: from the starting cube when the camera
 * saw it, otherwise backwards from the end.
 */
export function rebuildFromEditedMoves(moves, original) {
  const { steps: old, initialCube, finalCube, anchors } = original;
  const start = anchors.start ? initialCube.clone() : finalCube.clone().applyMoves(invertMoves(moves));
  const running = start.clone();
  const totalMs = old.at(-1)?.endMs ?? moves.length * 600;
  const steps = moves.map((move, i) => {
    const same = old[i]?.move === move;
    const startMs = old[i]?.startMs ?? Math.round((i / moves.length) * totalMs);
    const endMs = old[i]?.endMs ?? Math.round(((i + 1) / moves.length) * totalMs);
    const stateBefore = running.clone();
    running.applyMove(move);
    return {
      index: i,
      move,
      startMs,
      endMs,
      peakMs: Math.round((startMs + endMs) / 2),
      confidence: same ? old[i].confidence : 1,
      ambiguous: false,
      stateBefore,
      stateAfter: running.clone(),
    };
  });
  return {
    ...original,
    method: 'edited',
    initialCube: start,
    finalCube: running,
    steps,
    overallConfidence: steps.reduce((a, s) => a + s.confidence, 0) / Math.max(1, steps.length),
    endsSolved: running.isSolved(),
    warnings: running.isSolved() || !anchors.end ? [] : ['With these moves the cube does not end up solved, so at least one turn is still wrong or missing.'],
  };
}
