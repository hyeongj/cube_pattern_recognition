/**
 * tests.js — Automated verification suite for CubeLens core modules & pixel-to-explanation pipeline
 */

import {
  CubeState,
  ALL_FACE_MOVES,
  ALL_ROTATIONS,
  generateScramble,
  solveCubeHuman,
  validateCubeState,
  identifyCubePattern,
  solveCubeGuided,
  invertMove,
  invertMoves,
  simplifyMoves,
} from './cube.js';
import { DEFAULT_RGB_PALETTE } from './color.js';
import { Cube3DView } from './cube3d.js';
import { trackSolve } from './move-tracker.js';
import { buildReconstruction } from './reconstructor.js';
import { generateSolutionExplanation } from './explainer.js';
import { solveCubeEducational } from './educational-solver.js';
import {
  identifyNearbyDeviation,
  buildRecoveredSolution,
  recoverFromManualTurns,
} from './recovery.js';
import {
  PHOTO_FACES,
  minCostBalancedAssignment,
  detectCubeGridInPhoto,
  sampleFaceGridFromCanvas,
  analyzeSixFacePhotos,
  transformFacePhoto,
  renderExampleSixFacePhotos,
} from './photo-processor.js';
import { readCube } from './cube-pose.js';
import { findScramble } from './scramble.js';
import { combineViews } from './multi-view.js';

const results = [];

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'Assertion failed');
}

async function runTest(name, fn) {
  const t0 = performance.now();
  try {
    const detail = await fn();
    results.push({ name, pass: true, ms: performance.now() - t0, detail: detail || 'OK' });
  } catch (err) {
    results.push({ name, pass: false, ms: performance.now() - t0, detail: err.message });
    console.error(`FAIL [${name}]:`, err);
  }
}

async function runAllTests() {
  // 1. Move order & inverse invariants
  await runTest('Cube Move Group Invariants (order 4, inverse, double)', () => {
    const bases = ['U', 'D', 'R', 'L', 'F', 'B', 'M', 'E', 'S', 'x', 'y', 'z', 'r', 'l', 'u', 'd', 'f', 'b'];
    const solved = new CubeState();
    for (const b of bases) {
      const c = new CubeState();
      c.applyMoves([b, b, b, b]);
      assert(c.equals(solved), `${b}^4 did not return to solved`);

      const c2 = new CubeState();
      c2.applyMoves([b, `${b}'`]);
      assert(c2.equals(solved), `${b} ${b}' did not cancel`);

      const c3 = new CubeState();
      c3.applyMoves([b, b]);
      const c4 = new CubeState();
      c4.applyMove(`${b}2`);
      assert(c3.equals(c4), `${b} ${b} != ${b}2`);
    }
    return `Verified ${bases.length} move families (${bases.length * 3} exact permutations)`;
  });

  // 2. Classic Rubik's Cube mathematical identities
  await runTest('Classic Cube Identities (Sexy^6=I, Sune^6=I, T-Perm^2=I, Ua^3=I)', () => {
    const solved = new CubeState();
    const checkOrder = (seqStr, order) => {
      const c = new CubeState();
      for (let i = 0; i < order; i++) c.applyMoves(seqStr);
      assert(c.equals(solved), `(${seqStr})^${order} != I`);
      // Verify it's non-trivial after 1 application
      const c1 = new CubeState().applyMoves(seqStr);
      assert(!c1.equals(solved), `${seqStr} was unexpectedly identity`);
    };
    checkOrder("R U R' U'", 6);
    checkOrder("R U R' U R U2 R'", 6);
    checkOrder("R U R' U' R' F R2 U' R' U' R U R' F'", 2);
    checkOrder("R U' R U R U R U' R' U' R2", 3);
    checkOrder("R U", 105);
    return 'All 5 group-theoretic algorithm orders verified exactly';
  });

  // 3. Deterministic Human Solver stress test across 30 random scrambles
  await runTest('Human Layer-by-Layer Solver (30 random 20-move scrambles)', () => {
    let totalMoves = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const scramble = generateScramble(20, seed * 997);
      const cube = new CubeState().applyMoves(scramble);
      const res = solveCubeHuman(cube);
      assert(res.solved, `Solver failed on scramble #${seed}: ${scramble.join(' ')}`);
      // Re-verify from scratch by applying res.moves to scrambled cube
      const verify = cube.clone().applyMoves(res.moves);
      assert(verify.isSolved(), `Applying solution moves did not solve scramble #${seed}`);
      totalMoves += res.moves.length;
    }
    return `Solved 30/30 random scrambles (avg ${(totalMoves / 30).toFixed(1)} moves)`;
  });

  // 4. Move sequence simplification
  await runTest('Move Simplifier (cancellations & opposite-face merges)', () => {
    assert(simplifyMoves(['R', "R'"]).length === 0, 'R R\' should cancel');
    assert(simplifyMoves(['U', 'U', 'U']).join(' ') === "U'", 'U U U should simplify to U\'');
    assert(simplifyMoves(['R', 'L', 'R']).join(' ') === 'R2 L', 'R L R should commute-merge to R2 L');
    return 'Cancellations & commutative merges verified';
  });

  // A short scramble for any cube state
  await runTest('Scramble Notation (12 cubes, from solved to fully mixed)', () => {
    assert(findScramble(new CubeState().s).length === 0, 'A solved cube needs no scramble');
    assert(findScramble(new CubeState().applyMoves("R U F'").s).join(' ') === "R U F'", 'A three-turn scramble should be found as it is');
    const lengths = Array.from({ length: 10 }, (_, i) => {
      const cube = new CubeState().applyMoves(generateScramble(25, i * 97 + 3));
      const scramble = findScramble(cube.s);
      assert(new CubeState().applyMoves(scramble).s.join('') === cube.s.join(''), `Scramble ${i} leads to another cube`);
      return scramble.length;
    });
    assert(Math.max(...lengths) <= 22, `Scrambles too long: ${lengths}`);
    return `Lengths ${lengths.join(', ')}`;
  });

  // 5. Pictures of a whole solve -> readings -> moves -> explanation
  await runTest('Recorded Solve from Pictures: Moves & Explanation (12 moves)', () => {
    const gtMoves = ["F'", "U'", 'F', 'U', 'R', 'U', "R'", 'U', 'R', 'U2', "R'", "U'"];
    const cube = new CubeState().applyMoves(invertMoves(gtMoves));
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 360;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const view = new Cube3DView(canvas, { yaw: -0.62, pitch: 0.46, scale: 0.17, distance: 16, background: '#1e293b', interactive: false, flatShading: true });

    const frames = [];
    let t = 0;
    const snap = () => {
      view.yaw += 0.004; // hand-held: never quite the same angle
      view.render();
      const reading = readCube(ctx.getImageData(0, 0, canvas.width, canvas.height));
      if (reading) frames.push({ t, reading });
      t += 100;
    };
    const hold = () => {
      view.setState(cube);
      snap();
      snap();
    };
    hold();
    for (const m of gtMoves) {
      for (const p of [0.3, 0.7]) {
        view.cube = cube.clone();
        view.setMoveAnimation(m, p);
        snap();
      }
      cube.applyMove(m);
      hold();
    }

    const tracked = trackSolve(frames);
    assert(!tracked.error, `Tracking failed: ${tracked.error}`);
    const got = tracked.steps.map((s) => s.move);
    assert(got.join(' ') === gtMoves.join(' '), `Expected [${gtMoves.join(' ')}], got [${got.join(' ')}]`);

    const rec = buildReconstruction(tracked);
    assert(rec.endsSolved && rec.steps.length === 12, 'Reconstruction should end solved after 12 moves');
    const exp = generateSolutionExplanation(rec);
    assert(exp.phases.length >= 2 && exp.recognizedAlgorithms.some((a) => a.name.includes('Sune')), 'Explanation should find the phases and the Sune');
    return `${frames.length} of ${t / 100} pictures read; 12/12 moves; phases: ${exp.phases.map((p) => p.title).join(' → ')}`;
  });

  // 6. Missed frames, unseen stretches, whole-cube turns: checked on made-up readings
  await runTest('Solve Tracking: hidden turns, whole-cube turns, honest gaps', () => {
    const lighting = [0.8, 0.95, 1.05]; // every frame a little darker and warmer than the standard colours
    // What readCube() would report for the sides U, F and R of a cube
    const readingOf = (cube) => ({
      score: 0.8,
      faces: Object.fromEntries(
        ['U', 'F', 'R'].map((f) => [f, { facing: 0.57, stickers: cube.getFace(f).map((c) => ({ rgb: DEFAULT_RGB_PALETTE[c].map((v, i) => Math.min(255, v * lighting[2 - i])), spread: 5 })) }])
      ),
    });
    const film = (start, script, hidden = () => false) => {
      const cube = start.clone();
      const frames = [];
      let t = 0;
      const show = () => {
        for (let i = 0; i < 4; i++, t += 70) if (!hidden(t)) frames.push({ t, reading: readingOf(cube) });
      };
      show();
      for (const m of script) {
        cube.applyMove(m);
        show();
      }
      show();
      return frames;
    };
    const names = (r) => r.steps.map((s) => s.move ?? '?').join(' ');
    const solve = generateScramble(16, 77);
    const start = new CubeState().applyMoves(invertMoves(solve));
    const known = { stickers: start.s, t: 0, mirrored: false };

    // Turning the whole cube in the hands is not a move
    const plain = film(start, solve);
    const turnedBetween = plain.map((f, i) => {
      const n = Math.floor(i / 4);
      const cube = start.clone().applyMoves(solve.slice(0, n));
      return { t: f.t, reading: readingOf(n >= 8 ? cube.applyMoves(['y', 'x']) : cube) };
    });
    assert(names(trackSolve(turnedBetween)) === solve.join(' '), 'Whole-cube turns must not count as moves');

    // Two turns in a row nobody saw: found again
    const twoHidden = trackSolve(film(start, solve, (t) => t >= 5 * 280 && t < 6 * 280));
    assert(names(twoHidden) === solve.join(' '), `Hidden pair: expected [${solve.join(' ')}], got [${names(twoHidden)}]`);

    // Nine unseen turns cannot be known: both ends are kept and the hole is reported
    const lost = trackSolve(film(start, solve, (t) => t >= 4 * 280 && t < 12 * 280), { start: known });
    const text = names(lost);
    const [before, after] = text.split(' ? ');
    assert(after !== undefined && solve.join(' ').startsWith(before) && solve.join(' ').endsWith(after), `Gap not reported honestly: [${text}]`);
    const rec = buildReconstruction(lost);
    assert(rec.endsSolved && rec.warnings.length > 0, 'A gap must still lead to the solved cube and be mentioned');

    // Seen only now and then while it was solved: no turns are made up
    const glimpses = trackSolve(film(start, solve, (t) => t >= 280 && t % 2800 > 70), { start: known });
    assert(glimpses.error === 'turns-not-seen', `Turns made up from a few glimpses: [${glimpses.steps && names(glimpses)}]`);

    // Nothing to anchor on: no made-up solution
    assert(trackSolve(plain.slice(0, 40)).error === 'not-solved-at-end', 'An unsolved ending without a known start must be refused');
    return `Exact across 2 hidden turns and whole-cube turns; 9 hidden turns reported as [${text}]`;
  });

  // 8. Guided Solver & Cube Validator test
  await runTest('Cube Validator & Guided Beginner Solver (valid, bad count, parity, 15 scrambles)', () => {
    // Valid scrambled cube
    const validCube = new CubeState().applyMoves("R U R' F' U2 L D'");
    const vOk = validateCubeState(validCube);
    assert(vOk.valid, `Valid cube rejected: ${vOk.errors.join('; ')}`);

    // Invalid color count (10 whites, 8 yellows)
    const badCount = new CubeState();
    badCount.s[27] = 'W';
    const vCount = validateCubeState(badCount);
    assert(!vCount.valid && vCount.errors.some((e) => e.includes('Color count')), 'Bad color count not caught');

    // Invalid parity (single flipped edge UF: swap s[7] and s[19])
    const badParity = new CubeState();
    const tmp = badParity.s[7];
    badParity.s[7] = badParity.s[19];
    badParity.s[19] = tmp;
    const vPar = validateCubeState(badParity);
    assert(!vPar.valid, 'Single flipped-edge parity error should be rejected');

    // Guided solver produces valid plain-English steps that solve 15 random scrambles
    for (let i = 1; i <= 15; i++) {
      const c = new CubeState().applyMoves(generateScramble(14, i * 131));
      const g = solveCubeGuided(c);
      assert(g.solved && g.steps.length > 0 && g.stages.length > 0, `Guided solver failed on seed ${i}`);
      assert(g.steps.every((s) => s.headline && s.arrow && s.voice), 'Missing plain-English hand instructions');
      assert(g.steps[g.steps.length - 1].stateAfter.isSolved(), 'Final guided step did not reach solved state');
    }

    return 'Validator caught bad counts & parity; Guided Solver solved 15/15 cubes with plain-English steps';
  });

  // 9. 6-Photo Global Post-Processor (Min-Cost Balanced Assignment + Warm Cast + Glare + Auto-Exposure)
  await runTest('6-Photo Global Color Post-Processor (warm light, glare, exposure shift -> 54/54)', () => {
    // 9a. Exact balanced min-cost assignment sanity check (4 items, 2 classes, cap 2)
    const toy = minCostBalancedAssignment(
      [
        [1, 10],
        [2, 3],   // greedily class 0, but globally cheaper in class 1 (cost 3 vs 10!)
        [1, 9],
        [8, 1],
      ],
      2
    );
    assert(toy.assignment.join(',') === '0,1,0,1', `Expected optimal balanced assignment 0,1,0,1, got ${toy.assignment.join(',')}`);

    // 9b. Full 6-photo end-to-end test under heavy warm indoor tungsten cast + glare + per-face exposure drift
    for (let trial = 1; trial <= 5; trial++) {
      const gtCube = new CubeState().applyMoves(generateScramble(16, trial * 773));
      const photos = renderExampleSixFacePhotos(gtCube, { width: 420, height: 315, warmCast: true });
      const samplesMap = {};
      for (const f of PHOTO_FACES) {
        samplesMap[f] = sampleFaceGridFromCanvas(photos[f], { cx: 0.5, cy: 0.5, size: 0.54 });
      }
      const pp = analyzeSixFacePhotos(samplesMap, {
        lockStandardCenters: true,
        autoWhiteBalance: true,
        exposureNormalize: true,
      });
      assert(
        pp.cube.equals(gtCube),
        `Trial #${trial}: post-processed cube did not match ground truth (got ${pp.cube.toString()} vs ${gtCube.toString()})`
      );
      const val = validateCubeState(pp.cube);
      assert(val.valid, `Trial #${trial}: post-processed cube failed validation`);
    }

    return 'Exact Min-Cost Flow verified; recovered 54/54 stickers on 5/5 warm-lit + glared 6-photo sets';
  });

  // 10. Auto-Snap 3x3 Grid & Tilt Detection on Off-Center / Crooked Photos
  await runTest('Auto-Snap 3x3 Grid & Tilt Detector (off-center, scaled, tilted ±8° -> 54/54)', () => {
    const gtCube = new CubeState().applyMoves(generateScramble(14, 4242));
    // Render 6 off-center, differently scaled, tilted, warm-lit + glared photos!
    const photos = renderExampleSixFacePhotos(gtCube, { width: 420, height: 315, warmCast: true, jitter: true });
    const samplesMap = {};
    for (const f of PHOTO_FACES) {
      const autoBox = detectCubeGridInPhoto(photos[f]);
      samplesMap[f] = sampleFaceGridFromCanvas(photos[f], autoBox);
    }
    const pp = analyzeSixFacePhotos(samplesMap, {
      lockStandardCenters: true,
      autoWhiteBalance: true,
      exposureNormalize: true,
      physicsAutoRepair: true,
    });
    assert(pp.cube.equals(gtCube), `Auto-grid + post-process mismatch: got ${pp.cube.toString()} vs ${gtCube.toString()}`);
    assert(validateCubeState(pp.cube).valid, 'Resulting cube failed validation');
    return 'Auto-snapped all 6 off-center/tilted photos and recovered 54/54 exact stickers';
  });

  // 11. Physics-Constrained Auto-Repair & Pattern Detection
  await runTest('Physics Auto-Repair & Cube Pattern Detector (Checkerboard, 6-Spot, Superflip, Stages)', () => {
    // Pattern checks
    const checker = new CubeState().applyMoves('U2 D2 R2 L2 F2 B2');
    const pCheck = identifyCubePattern(checker);
    assert(pCheck.id === 'checkerboard', `Expected checkerboard, got ${pCheck.id}`);
    const gCheck = solveCubeGuided(checker);
    assert(gCheck.solved && gCheck.steps.length === 6, `Checkerboard should fast-solve in 6 moves, got ${gCheck.steps.length}`);

    const sixSpot = new CubeState().applyMoves("U D' R L' F B' U D'");
    assert(identifyCubePattern(sixSpot).id === 'six-spot', 'Failed to detect 6-Spot pattern');

    const superflip = new CubeState().applyMoves("U R2 F B R B2 R U2 L B2 R U' D' R2 F R' L B2 U2 F2");
    assert(identifyCubePattern(superflip).id === 'superflip', 'Failed to detect Superflip pattern');

    const pllState = new CubeState().applyMoves("R U' R U R U R U' R' U' R2");
    assert(identifyCubePattern(pllState).id === 'stage-pll', 'Failed to detect PLL last-layer stage');

    // Physics Auto-Repair check: create a realistic 6-photo sample set, then corrupt 2 stickers
    // (swap a Red sticker and an Orange sticker into borderline noisy Red-Orange Lab values!)
    const gtCube = new CubeState().applyMoves("R U R' F' D L2");
    const photos = renderExampleSixFacePhotos(gtCube, { warmCast: false });
    const samplesMap = {};
    for (const f of PHOTO_FACES) {
      samplesMap[f] = sampleFaceGridFromCanvas(photos[f]);
    }
    // Find one non-center Red sticker and one non-center Orange sticker and swap their sampled RGB/Lab slightly
    let redLoc = null, orangeLoc = null;
    for (const f of PHOTO_FACES) {
      const faceArr = gtCube.getFace(f);
      for (let i = 0; i < 9; i++) {
        if (i === 4) continue;
        if (!redLoc && faceArr[i] === 'R') redLoc = { f, i };
        if (!orangeLoc && faceArr[i] === 'O') orangeLoc = { f, i };
      }
    }
    // Swap their Lab samples slightly toward the midpoint so Min-Cost Flow swaps them, creating an impossible edge/corner!
    const tmpSample = samplesMap[redLoc.f][redLoc.i];
    samplesMap[redLoc.f][redLoc.i] = { ...samplesMap[orangeLoc.f][orangeLoc.i] };
    samplesMap[orangeLoc.f][orangeLoc.i] = { ...tmpSample };

    const repairedRes = analyzeSixFacePhotos(samplesMap, { physicsAutoRepair: true });
    assert(validateCubeState(repairedRes.cube).valid, 'Physics auto-repair did not produce a valid solvable cube');
    assert(repairedRes.autoRepairs.length >= 1, 'Expected at least 1 physics auto-repair event');

    return 'Detected Checkerboard (6-move fast-solve), 6-Spot, Superflip, PLL stage + auto-healed glare swap';
  });

  // 12. Scanning mistakes that used to require re-colouring the cube by hand
  await runTest('Scan Mistake Recovery (turned, out-of-order & mirrored photos -> 54/54)', () => {
    const scan = (photos) => {
      const samples = {};
      for (const f of PHOTO_FACES) samples[f] = sampleFaceGridFromCanvas(photos[f], detectCubeGridInPhoto(photos[f]));
      return analyzeSixFacePhotos(samples);
    };
    const turn = (photo, k, flip) => transformFacePhoto(photo, detectCubeGridInPhoto(photo), k, flip).canvas;
    for (let trial = 1; trial <= 3; trial++) {
      const gt = new CubeState().applyMoves(generateScramble(18, trial * 517));
      const photos = renderExampleSixFacePhotos(gt, { jitter: true });

      const turned = scan({ ...photos, U: turn(photos.U, 1), D: turn(photos.D, 2) });
      assert(turned.cube.equals(gt), `Trial ${trial}: turned Top/Bottom photos not recovered`);
      assert(turned.rotations.U === 3 && turned.rotations.D === 2, `Trial ${trial}: wrong rotations reported`);

      const swapped = scan({ ...photos, R: photos.L, L: photos.R });
      assert(swapped.cube.equals(gt), `Trial ${trial}: swapped Left/Right photos not recovered`);
      assert(swapped.photoSource.R === 'L' && swapped.photoSource.L === 'R', 'Swap not reported');

      const flipped = {};
      for (const f of PHOTO_FACES) flipped[f] = turn(photos[f], 0, true);
      const mirrored = scan(flipped);
      assert(mirrored.cube.equals(gt) && mirrored.mirrored, `Trial ${trial}: mirrored photos not recovered`);
    }
    return 'Recovered 54/54 stickers in 9/9 mis-scanned photo sets';
  });

  // 13. Pictures from any angle, in any order and at any turn
  await runTest('Any-Angle Pictures (random order & turns; never sure before the cube is pinned down)', () => {
    const order = ['D', 'L', 'F', 'U', 'B', 'R'];
    for (let trial = 1; trial <= 3; trial++) {
      const gt = new CubeState().applyMoves(generateScramble(20, trial * 911));
      const photos = renderExampleSixFacePhotos(gt, { jitter: true });
      const readings = [];
      order.forEach((f, i) => {
        const c = transformFacePhoto(photos[f], {}, (i * trial) % 4).canvas;
        const reading = readCube(c.getContext('2d').getImageData(0, 0, c.width, c.height));
        assert(reading, `Trial ${trial}: no cube found in the ${f} picture`);
        readings.push(reading);
        const res = combineViews(readings);
        assert(!res.sure || res.stickers.join('') === gt.s.join(''), `Trial ${trial}: sure of a wrong cube after ${i + 1} pictures`);
        if (i < 3) assert(!res.sure, `Trial ${trial}: sure after only ${i + 1} sides`);
      });
    }
    return 'No wrong cube was accepted in 18 partial and complete scans';
  });

  // 14. Educational Mini-Goal Solver (Piece Tracking, Per-Move Purposes, Spotlight Indices, 25 Scrambles)
  await runTest('Educational Mini-Goal Solver (25 random scrambles + spotlight tracking + move purposes)', () => {
    let totalGoals = 0;
    let totalMoves = 0;

    // Checkerboard fast-path check
    const cb = solveCubeEducational(new CubeState().applyMoves('U2 D2 R2 L2 F2 B2'));
    assert(cb.solved && cb.miniGoals.length === 1 && cb.totalMoves === 6, 'Checkerboard educational shortcut failed');

    for (let seed = 1; seed <= 25; seed++) {
      const start = new CubeState().applyMoves(generateScramble(18, seed * 613));
      const sol = solveCubeEducational(start);
      assert(sol.solved, `Educational solver did not solve seed #${seed}`);
      assert(sol.stages.length >= 1 && sol.miniGoals.length >= 1, `Missing stages/mini-goals on seed #${seed}`);

      // Verify state continuity across EVERY single mini-goal and EVERY move
      let cur = start.clone();
      for (const mg of sol.miniGoals) {
        assert(mg.title && mg.whyExplanation && mg.targetPiece && mg.matchTarget, 'Missing educational metadata on mini-goal');
        assert(mg.stateBefore.equals(cur), `State discontinuity before mini-goal "${mg.title}"`);
        assert(mg.moves.length > 0, `Empty mini-goal "${mg.title}"`);
        for (const mv of mg.moves) {
          assert(mv.purpose && mv.headline && mv.arrow, `Missing purpose/hand cue on move ${mv.move}`);
          assert(Array.isArray(mv.highlightIndices) && mv.highlightIndices.length > 0, `Missing spotlight indices on move ${mv.move}`);
          assert(Array.isArray(mv.foundationIndices) && mv.foundationIndices.length >= 6, `Missing foundation indices on move ${mv.move}`);
          assert(mv.stateBefore.equals(cur), `State discontinuity before move ${mv.move}`);
          cur.applyMove(mv.move);
          assert(mv.stateAfter.equals(cur), `State discontinuity after move ${mv.move}`);
        }
        assert(mg.stateAfter.equals(cur), `State discontinuity after mini-goal "${mg.title}"`);
      }
      assert(cur.isSolved(), `Replaying educational mini-goal moves did not solve seed #${seed}`);
      totalGoals += sol.miniGoals.length;
      totalMoves += sol.totalMoves;
    }

    return `Solved 25/25 scrambles cleanly (avg ${(totalGoals / 25).toFixed(1)} mini-goals, ${(totalMoves / 25).toFixed(1)} moves) with 100% state continuity & spotlight tracking`;
  });

  // 15. Automatic Deviation Recovery & Dynamic Re-Solving (from raw rendered 3D camera pixels!)
  await runTest('Automatic Deviation Recovery & Dynamic Re-Solving (on-track, completed, 1-move, 2-move, far, manual)', () => {
    const renderIso = (cube) => {
      const c = document.createElement('canvas');
      c.width = 480;
      c.height = 360;
      const v = new Cube3DView(c, {
        yaw: -0.62,
        pitch: 0.46,
        scale: 0.255,
        background: '#1e293b',
        interactive: false,
        flatShading: true,
      });
      v.setState(cube);
      return c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, 480, 360);
    };

    const startCube = new CubeState().applyMoves(generateScramble(12, 8080));
    const sol = solveCubeEducational(startCube);
    const firstMove = sol.miniGoals[0].moves[0];
    const expBefore = firstMove.stateBefore;
    const expAfter = firstMove.stateAfter;
    const instrMove = firstMove.move;

    // 15a. On-track check from raw pixels
    const rOn = readCube(renderIso(expBefore));
    assert(rOn, 'readCube failed on rendered expected cube');
    const dOn = identifyNearbyDeviation(rOn, expBefore, expAfter, instrMove);
    assert(dOn.confident && dOn.kind === 'on-track', `Expected confident on-track, got ${dOn.kind} (conf=${dOn.confident})`);

    // 15b. Completed instructed turn detection
    const rDone = readCube(renderIso(expAfter));
    const dDone = identifyNearbyDeviation(rDone, expBefore, expAfter, instrMove);
    assert(dDone.confident && dDone.kind === 'completed-turn', `Expected completed-turn, got ${dDone.kind} (conf=${dDone.confident})`);

    // 15c. 1-Move Wrong Turn Detection + Dynamic Re-Solve
    const wrong1 = instrMove === "R'" ? 'U' : "R'";
    const dev1Cube = expBefore.clone().applyMove(wrong1);
    const rW1 = readCube(renderIso(dev1Cube));
    const dW1 = identifyNearbyDeviation(rW1, expBefore, expAfter, instrMove);
    assert(
      dW1.confident && dW1.kind === 'wrong-turn-1' && dW1.cube.equals(dev1Cube),
      `1-move deviation failed: expected ${wrong1}, got ${dW1.kind} [${dW1.deviationMoves}]`
    );
    const rec1 = buildRecoveredSolution(dW1.cube, dW1.summary);
    assert(rec1.ok && rec1.solution.solved && rec1.solution.finalCube.isSolved(), 'Dynamic re-solve after 1-move deviation failed');

    // 15d. 2-Move Wrong Turn Detection + Dynamic Re-Solve
    const dev2Cube = expBefore.clone().applyMoves("F U'");
    const rW2 = readCube(renderIso(dev2Cube));
    const dW2 = identifyNearbyDeviation(rW2, expBefore, expAfter, instrMove);
    assert(
      dW2.confident && dW2.cube.equals(dev2Cube),
      `2-move deviation failed: got ${dW2.kind} [${dW2.deviationMoves}] conf=${dW2.confident}`
    );
    const rec2 = buildRecoveredSolution(dW2.cube, dW2.summary);
    assert(rec2.ok && rec2.solution.finalCube.isSolved(), 'Dynamic re-solve after 2-move deviation failed');

    // 15e. Far-away deviation (>2 wrong turns) escalates to Full Rescan instead of guessing
    const farCube = expBefore.clone().applyMoves("L' D2 B R2 F' U");
    const rFar = readCube(renderIso(farCube));
    const dFar = identifyNearbyDeviation(rFar, expBefore, expAfter, instrMove);
    assert(dFar.needsFullScan && !dFar.confident, `Far deviation should escalate to full rescan, got kind=${dFar.kind} conf=${dFar.confident}`);

    // 15f. Manual accidental turn recovery
    const man = recoverFromManualTurns(expBefore, ["R'", 'F']);
    assert(man.ok && man.solution.solved && man.solution.finalCube.isSolved(), 'Manual recovery re-solve failed');

    return 'Verified on-track, turn-complete, 1-move & 2-move pixel recovery, far-deviation full-scan escalation & manual re-solve';
  });

  renderResults();
}

function renderResults() {
  const container = document.getElementById('test-results');
  const passed = results.filter((r) => r.pass).length;
  const total = results.length;

  document.getElementById('summary-heading').textContent = `${passed} / ${total} Tests Passed`;
  const badge = document.getElementById('summary-badge');
  badge.textContent = passed === total ? 'ALL PASS' : `${total - passed} FAILED`;
  badge.className = `pill ${passed === total ? 'pill-success' : 'pill-warning'}`;

  container.innerHTML = results
    .map(
      (r) => `
      <div class="test-row">
        <div>
          <strong>${r.name}</strong>
          <div class="test-detail">${r.detail}</div>
        </div>
        <div class="${r.pass ? 'test-pass' : 'test-fail'}">
          ${r.pass ? 'PASS' : 'FAIL'} (${r.ms.toFixed(1)}ms)
        </div>
      </div>`
    )
    .join('');

  // Expose machine-readable result for headless verification
  window.__CUBELENS_TEST_RESULTS__ = { passed, total, results };
  document.title = `CubeLens Tests: ${passed}/${total}`;
}

runAllTests();
