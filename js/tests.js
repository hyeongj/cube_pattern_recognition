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
import { ColorClassifier, DEFAULT_RGB_PALETTE } from './color.js';
import { Cube3DView } from './cube3d.js';
import { getGuideSampleLayout, observeFrameStickers, segmentFramesIntoKeyframes } from './vision.js';
import { reconstructSolution } from './reconstructor.js';
import { generateSolutionExplanation } from './explainer.js';
import {
  PHOTO_FACES,
  minCostBalancedAssignment,
  detectCubeGridInPhoto,
  sampleFaceGridFromCanvas,
  analyzeSixFacePhotos,
  transformFacePhoto,
  renderExampleSixFacePhotos,
} from './photo-processor.js';
import { SweepCollector, decodeSweep } from './sweep-scan.js';
import { readFrame } from './sweep-worker.js';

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

  // 5. Perceptual CIELAB color classification
  await runTest('CIELAB Color Classifier (6 colors + shading noise + occlusion)', () => {
    const clf = new ColorClassifier();
    for (const [code, rgb] of Object.entries(DEFAULT_RGB_PALETTE)) {
      const res = clf.classify(rgb[0], rgb[1], rgb[2]);
      assert(res.color === code && res.confidence > 0.7, `Failed clean ${code}: got ${res.color}`);
      // Test darkened/shaded lighting (0.82x)
      const dark = clf.classify(Math.round(rgb[0] * 0.82), Math.round(rgb[1] * 0.82), Math.round(rgb[2] * 0.82));
      assert(dark.color === code, `Failed shaded ${code}: got ${dark.color}`);
    }
    const black = clf.classify(14, 16, 20);
    assert(black.color === 'X' && black.isDark, 'Dark border should classify as X/dark');
    return 'All 6 colors + shaded lighting + dark-border rejection passed';
  });

  // 6. Full End-to-End Pixel CV -> Keyframe Segmentation -> Backward Beam Reconstruction -> Explainer
  await runTest('End-to-End Pixel CV + Move Reconstruction + CFOP Explanation (12 moves)', () => {
    const gtMoves = ["F'", "U'", 'F', 'U', 'R', 'U', "R'", 'U', 'R', 'U2', "R'", "U'"];
    const initialCube = new CubeState().applyMoves(invertMoves(gtMoves));

    const w = 480, h = 360;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const view = new Cube3DView(canvas, {
      yaw: -0.62,
      pitch: 0.46,
      scale: 0.255,
      background: '#1e293b',
      interactive: false,
      flatShading: true,
    });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const layout = getGuideSampleLayout('isometric', w, h);
    const classifier = new ColorClassifier();

    // Synthesize realistic frames: 3 stable frames per state + 3 animated mid-turn frames between states
    const frameRecords = [];
    const simCube = initialCube.clone();
    let prevData = null;
    let timeMs = 0;

    const pushFrame = () => {
      const img = ctx.getImageData(0, 0, w, h);
      const obs = observeFrameStickers(img, layout, classifier);
      let motion = 0;
      if (prevData) {
        let sum = 0, n = 0;
        for (let i = 0; i < img.data.length; i += 32) {
          sum += (Math.abs(img.data[i] - prevData[i]) + Math.abs(img.data[i + 1] - prevData[i + 1]) + Math.abs(img.data[i + 2] - prevData[i + 2])) / (3 * 255);
          n++;
        }
        motion = sum / n;
      }
      prevData = new Uint8ClampedArray(img.data);
      frameRecords.push({ index: frameRecords.length, timeMs, obs, motion });
      timeMs += 100;
    };

    // Initial hold
    view.setState(simCube);
    for (let i = 0; i < 4; i++) pushFrame();

    for (const m of gtMoves) {
      // Mid-turn animation frames
      for (const p of [0.25, 0.55, 0.85]) {
        view.cube = simCube.clone();
        view.setMoveAnimation(m, p);
        pushFrame();
      }
      // Commit move & hold stable
      simCube.applyMove(m);
      view.setState(simCube);
      for (let i = 0; i < 4; i++) pushFrame();
    }

    const seg = segmentFramesIntoKeyframes(frameRecords, layout.faces);
    const visionResult = {
      mode: 'isometric',
      faces: layout.faces,
      durationMs: timeMs,
      keyframes: seg.keyframes,
      transitions: seg.transitions,
    };

    // Reconstruct purely from pixels (NO initialCube provided!)
    const rec = reconstructSolution(visionResult, { assumeEndsSolved: true, beamWidth: 10 });
    const gotMoves = rec.steps.map((s) => s.move);

    assert(rec.endsSolved, 'Reconstructed solve should end solved');
    assert(
      gotMoves.join(' ') === gtMoves.join(' '),
      `Expected [${gtMoves.join(' ')}] but reconstructed [${gotMoves.join(' ')}]`
    );
    assert(rec.initialCube.equals(initialCube), 'Reconstructed 54-sticker initial cube did not match ground truth!');

    const exp = generateSolutionExplanation(rec, visionResult);
    assert(exp.phases.length >= 2, `Expected multiple solving phases, got ${exp.phases.length}`);
    const hasSune = exp.recognizedAlgorithms.some((a) => a.name.includes('Sune'));
    assert(hasSune, 'Explainer should recognize Sune algorithm in the solve');

    return `12/12 moves matched 100% from raw pixels; reconstructed all 54 hidden start stickers; identified ${exp.phases.length} phases + Sune`;
  });

  // 7. Occlusion recovery test (2-move bridge when an intermediate keyframe is missed)
  await runTest('2-Move Occlusion Bridge Recovery (missed keyframe)', () => {
    const gtMoves = ['R', 'U', 'F', "U'"];
    const initialCube = new CubeState().applyMoves(invertMoves(gtMoves));

    // Build keyframes for state 0, state 2 (skipping state 1!), state 3, state 4
    const states = [initialCube.clone()];
    let c = initialCube.clone();
    for (const m of gtMoves) {
      c = c.clone().applyMove(m);
      states.push(c);
    }

    const obsFromCube = (cube) => ({
      faces: { U: cube.getFace('U'), F: cube.getFace('F'), R: cube.getFace('R') },
      confidences: { U: Array(9).fill(0.95), F: Array(9).fill(0.95), R: Array(9).fill(0.95) },
      avgConfidence: 0.95,
    });

    const keptIndices = [0, 2, 3, 4]; // Keyframe 1 occluded!
    const keyframes = keptIndices.map((sIdx, idx) => ({
      index: idx,
      startMs: idx * 800,
      endMs: idx * 800 + 300,
      repTimeMs: idx * 800 + 150,
      obs: obsFromCube(states[sIdx]),
    }));
    const transitions = [0, 1, 2].map((i) => ({
      fromIdx: i,
      toIdx: i + 1,
      startMs: keyframes[i].endMs,
      endMs: keyframes[i + 1].startMs,
      peakMs: (keyframes[i].endMs + keyframes[i + 1].startMs) / 2,
      peakMotion: 0.2,
    }));

    const rec = reconstructSolution(
      { mode: 'isometric', faces: ['U', 'F', 'R'], keyframes, transitions, durationMs: 3200 },
      { assumeEndsSolved: true, beamWidth: 10 }
    );
    const got = rec.steps.map((s) => s.move);
    assert(got.join(' ') === gtMoves.join(' '), `Expected [${gtMoves.join(' ')}], got [${got.join(' ')}]`);
    return `Recovered hidden 2-move pair [R U] across occluded frame: [${got.join(' ')}]`;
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

  // 13. Sweep scan: frames of a moving cube, sides in any order and at any turn
  await runTest('Sweep Scan (random order & turns, 6 sides needed -> 54/54)', () => {
    const order = ['D', 'L', 'F', 'U', 'B', 'R'];
    for (let trial = 1; trial <= 3; trial++) {
      const gt = new CubeState().applyMoves(generateScramble(20, trial * 911));
      const photos = renderExampleSixFacePhotos(gt, { jitter: true });
      const collector = new SweepCollector();
      order.forEach((f, i) => {
        assert(collector.candidates().length === 0, `Trial ${trial}: offered a cube after only ${i} sides`);
        const c = transformFacePhoto(photos[f], {}, (i * trial) % 4).canvas;
        const frame = c.getContext('2d').getImageData(0, 0, c.width, c.height);
        for (let k = 0; k < 4; k++) collector.add(readFrame(frame), frame);
      });
      const candidates = collector.candidates();
      const pick = decodeSweep(candidates.map((c) => c.samples));
      assert(pick?.clean, `Trial ${trial}: scan not accepted`);
      assert(analyzeSixFacePhotos(candidates[pick.index].samples).cube.equals(gt), `Trial ${trial}: wrong cube`);
    }
    return 'Read 3/3 cubes from shuffled, turned sides';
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
