/**
 * explainer.js — Pedagogical Rubik's Cube Solution Analyzer & Step-by-Step Guide Generator
 *
 * Transforms a raw reconstructed sequence of cube moves + states into:
 *  - Named solving phases (Cross, First Layer / F2L, OLL, PLL, AUF, or Adaptive Milestones)
 *  - Recognized algorithms & fingertrick triggers (Sune, T-Perm, Sexy Move, Sledgehammer, etc.)
 *  - Plain-English explanation for every phase and every individual turn
 *  - Metrics (HTM, QTM, TPS, duration, efficiency tips) & Markdown/JSON export
 */

import { COLOR_NAMES, simplifyMoves } from './cube.js';

const FACE_PLAIN = {
  U: 'Top (U)',
  D: 'Bottom (D)',
  R: 'Right (R)',
  L: 'Left (L)',
  F: 'Front (F)',
  B: 'Back (B)',
  M: 'Middle vertical slice (M)',
  E: 'Middle horizontal slice (E)',
  S: 'Standing middle slice (S)',
  x: 'whole cube (tilt up along R)',
  y: 'whole cube (rotate along U)',
  z: 'whole cube (roll along F)',
};

const MOVE_DIRECTION_HINT = {
  U: 'clockwise (top layer slides left across the front)',
  "U'": 'counter-clockwise (top layer slides right across the front)',
  U2: '180° (half turn of the top layer)',
  D: 'clockwise (bottom layer slides right across the front)',
  "D'": 'counter-clockwise (bottom layer slides left across the front)',
  D2: '180° (half turn of the bottom layer)',
  R: 'clockwise (right column pushes up & back)',
  "R'": 'counter-clockwise (right column pulls down & toward you)',
  R2: '180° (half turn of the right layer)',
  L: 'clockwise (left column pulls down & toward you)',
  "L'": 'counter-clockwise (left column pushes up & back)',
  L2: '180° (half turn of the left layer)',
  F: 'clockwise (front face turns right)',
  "F'": 'counter-clockwise (front face turns left)',
  F2: '180° (half turn of the front face)',
  B: 'clockwise (back face turns left when viewed from front)',
  "B'": 'counter-clockwise (back face turns right when viewed from front)',
  B2: '180° (half turn of the back face)',
};

const KNOWN_PATTERNS = [
  {
    name: 'T-Perm (PLL)',
    seq: ['R', 'U', "R'", "U'", "R'", 'F', 'R2', "U'", "R'", "U'", 'R', 'U', "R'", "F'"],
    summary: 'Swaps two adjacent right-side corners and two opposite edges on the top layer.',
  },
  {
    name: 'Ua-Perm (PLL Edge 3-Cycle)',
    seq: ['R', "U'", 'R', 'U', 'R', 'U', 'R', "U'", "R'", "U'", 'R2'],
    summary: 'Cycles three top-layer edges counter-clockwise while keeping the solved back bar fixed.',
  },
  {
    name: 'Ub-Perm (PLL Edge 3-Cycle)',
    seq: ['R2', 'U', 'R', 'U', "R'", "U'", "R'", "U'", "R'", 'U', "R'"],
    summary: 'Cycles three top-layer edges clockwise while keeping the solved back bar fixed.',
  },
  {
    name: 'Right Middle-Edge Insertion',
    seq: ['U', 'R', "U'", "R'", "U'", "F'", 'U', 'F'],
    summary: 'Inserts a top-layer edge cleanly into the front-right middle slot without disturbing the first layer.',
  },
  {
    name: 'Left Middle-Edge Insertion',
    seq: ["U'", "L'", 'U', 'L', 'U', 'F', "U'", "F'"],
    summary: 'Inserts a top-layer edge cleanly into the front-left middle slot without disturbing the first layer.',
  },
  {
    name: 'Sune (OLL Corner Orientation)',
    seq: ['R', 'U', "R'", 'U', 'R', 'U2', "R'"],
    summary: 'Twists three top-layer corners clockwise to orient the entire last-layer face.',
  },
  {
    name: 'Antisune (OLL Corner Orientation)',
    seq: ['R', 'U2', "R'", "U'", 'R', "U'", "R'"],
    summary: 'Twists three top-layer corners counter-clockwise to orient the last-layer face.',
  },
  {
    name: 'OLL Cross Algorithm (F R U R\' U\' F\')',
    seq: ['F', 'R', 'U', "R'", "U'", "F'"],
    summary: 'Flips top-layer edges to progress from Dot/L-shape/Line toward a complete top cross.',
  },
  {
    name: 'Sexy Move (Right Trigger)',
    seq: ['R', 'U', "R'", "U'"],
    summary: 'Fundamental 4-move commutator trigger used in F2L slot insertion and OLL/PLL.',
  },
  {
    name: 'Inverse Sexy Move',
    seq: ['U', 'R', "U'", "R'"],
    summary: 'Reverse right-hand trigger that pairs or inserts a corner-edge pair into the front-right slot.',
  },
  {
    name: 'Left Trigger',
    seq: ["L'", "U'", 'L', 'U'],
    summary: 'Mirror of the right trigger for left-hand corner/pair insertion.',
  },
  {
    name: 'Sledgehammer',
    seq: ["R'", 'F', 'R', "F'"],
    summary: '4-move edge-orienting insert that seats a front-right F2L pair while flipping top edges.',
  },
  {
    name: 'Front-Left F2L Insert',
    seq: ["F'", "U'", 'F'],
    summary: 'Seats a paired corner-edge block directly into the front-right slot via the front face.',
  },
  {
    name: 'Right-Slot Insert',
    seq: ['R', 'U', "R'"],
    summary: 'Lifts the front-right slot, drops the prepared corner/pair in, and restores the right layer.',
  },
  {
    name: 'Reverse Right-Slot Insert',
    seq: ['R', "U'", "R'"],
    summary: 'Drops a prepared piece into the front-right slot with a counter-clockwise top turn.',
  },
];

export function describeMovePlain(move) {
  if (move === '?') return 'Some turns were made here that the camera could not see.';
  if (MOVE_DIRECTION_HINT[move]) {
    const base = move[0];
    return `Turn the ${FACE_PLAIN[base]} face ${MOVE_DIRECTION_HINT[move]}.`;
  }
  const base = move.replace(/['2]$/, '');
  const dir = move.endsWith('2') ? '180°' : move.endsWith("'") ? '90° counter-clockwise' : '90° clockwise';
  return `Rotate ${FACE_PLAIN[base] || base} ${dir}.`;
}

/**
 * Find non-overlapping known algorithms/triggers inside a move array (longest-match greedy).
 */
export function detectAlgorithmsInMoves(moves) {
  const matches = [];
  let i = 0;
  while (i < moves.length) {
    let found = null;
    for (const pat of KNOWN_PATTERNS) {
      if (i + pat.seq.length > moves.length) continue;
      let ok = true;
      for (let j = 0; j < pat.seq.length; j++) {
        if (moves[i + j] !== pat.seq[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        found = pat;
        break;
      }
    }
    if (found) {
      matches.push({
        name: found.name,
        summary: found.summary,
        startIdx: i,
        endIdx: i + found.seq.length - 1,
        moves: [...found.seq],
      });
      i += found.seq.length;
    } else {
      i++;
    }
  }
  return matches;
}

/**
 * Format milliseconds as readable seconds string (e.g. "1.42s").
 */
export function formatTimeSec(ms) {
  const s = Math.max(0, ms) / 1000;
  return `${s.toFixed(2)}s`;
}

/**
 * Generate a complete, clear step-by-step explanation from a ReconstructionResult.
 */
export function generateSolutionExplanation(reconstruction, visionResult = null) {
  const { initialCube, finalCube, steps, endsSolved, overallConfidence, warnings } = reconstruction;

  const seenSteps = steps.filter((s) => s.move !== '?');
  const totalMoves = seenSteps.length;
  const qtmMoves = seenSteps.reduce((acc, s) => acc + (s.move.endsWith('2') ? 2 : 1), 0);
  const startMs = steps.length > 0 ? steps[0].startMs : 0;
  const endMs = steps.length > 0 ? steps[steps.length - 1].endMs : (visionResult?.durationMs || 0);
  const activeDurationMs = Math.max(100, endMs - startMs);
  const tps = totalMoves > 0 ? totalMoves / (activeDurationMs / 1000) : 0;

  // Check if moves contain cancellations/inefficiencies
  const rawMoves = seenSteps.map((s) => s.move);
  const simplified = simplifyMoves(rawMoves);
  const savedMoves = Math.max(0, rawMoves.length - simplified.length);

  // Evaluate milestone progress at every state index 0..totalMoves
  const evals = [initialCube.evaluateProgress()];
  for (const st of steps) {
    evals.push(st.stateAfter.evaluateProgress());
  }

  const initEval = evals[0];
  const finalEval = evals[evals.length - 1];
  const bottomColor = COLOR_NAMES[initialCube.getCenter('D')] || 'Bottom';
  const topColor = COLOR_NAMES[initialCube.getCenter('U')] || 'Top';

  // Annotate each individual step with milestone deltas & plain-English description
  const annotatedSteps = steps.map((st, idx) => {
    const before = evals[idx];
    const after = evals[idx + 1];
    const stickerDelta = after.solvedStickers - before.solvedStickers;

    let milestoneNote = null;
    if (!before.solved && after.solved) {
      milestoneNote = 'Completes the entire Rubik\'s Cube!';
    } else if (!before.ollSolved && after.ollSolved) {
      milestoneNote = `Completes OLL — entire ${topColor} top face is now uniform.`;
    } else if (!before.ollCrossSolved && after.ollCrossSolved) {
      milestoneNote = `Forms the ${topColor} top-layer cross.`;
    } else if (!before.f2lSolved && after.f2lSolved) {
      milestoneNote = 'Completes the First Two Layers (F2L)!';
    } else if (!before.firstLayerSolved && after.firstLayerSolved) {
      milestoneNote = `Completes the entire ${bottomColor} first layer.`;
    } else if (!before.crossSolved && after.crossSolved) {
      milestoneNote = `Completes the ${bottomColor} bottom cross!`;
    } else if (after.f2lPairCount > before.f2lPairCount && before.crossSolved) {
      milestoneNote = `Locks in F2L corner-edge slot ${after.f2lPairCount}/4.`;
    } else if (after.crossCount > before.crossCount && !before.crossSolved) {
      milestoneNote = `Aligns bottom cross edge ${after.crossCount}/4.`;
    }

    const baseDesc = describeMovePlain(st.move);
    let impactText = '';
    if (st.move === '?') {
      impactText = `The cube is known again from here (${after.solvedStickers}/54 stickers solved).`;
    } else if (milestoneNote) {
      impactText = milestoneNote;
    } else if (stickerDelta >= 4) {
      impactText = `Brings +${stickerDelta} stickers into alignment (${after.solvedStickers}/54 solved).`;
    } else if (stickerDelta > 0) {
      impactText = `Aligns +${stickerDelta} sticker${stickerDelta > 1 ? 's' : ''} toward the goal.`;
    } else {
      impactText = 'Prepares pieces for the next insertion or algorithm step.';
    }

    return {
      ...st,
      stepNumber: idx + 1,
      plainAction: baseDesc,
      impactText,
      milestoneNote,
      progressBefore: before,
      progressAfter: after,
    };
  });

  // Partition annotatedSteps into structured Solving Phases!
  const phases = buildPhases(annotatedSteps, evals, { bottomColor, topColor, endsSolved });

  // Build overall executive summary & coaching tips
  const overviewText = buildOverviewSummary(phases, {
    totalMoves,
    qtmMoves,
    activeDurationMs,
    tps,
    endsSolved,
    initEval,
    bottomColor,
    topColor,
    frontColor: COLOR_NAMES[initialCube.getCenter('F')],
  });

  const tips = [];
  if (savedMoves > 0) {
    tips.push(
      `Move efficiency: ${savedMoves} move${savedMoves > 1 ? 's' : ''} cancelled or combined consecutively (simplified sequence is ${simplified.length} moves vs ${rawMoves.length}).`
    );
  } else if (totalMoves > 0) {
    tips.push('Clean turning efficiency: no redundant back-to-back face cancellations were detected.');
  }

  const allPatterns = detectAlgorithmsInMoves(rawMoves);
  if (allPatterns.length > 0) {
    const names = [...new Set(allPatterns.map((p) => p.name))];
    tips.push(`Recognized standard techniques/algorithms used: ${names.join(', ')}.`);
  }

  if (tps > 0) {
    const paceLabel = tps >= 3.0 ? 'brisk speedcubing pace' : tps >= 1.5 ? 'steady controlled pace' : 'deliberate, methodical pace';
    tips.push(`Turning cadence averaged ${tps.toFixed(2)} turns/second (${paceLabel}).`);
  }

  if (!endsSolved) {
    tips.push('The recorded clip ends with the cube partially solved; the breakdown explains every transition captured up to the end of the recording.');
  }

  return {
    overviewText,
    metrics: {
      totalMoves,
      qtmMoves,
      simplifiedMoves: simplified.length,
      savedMoves,
      durationMs: activeDurationMs,
      tps,
      overallConfidence,
      endsSolved,
      initialSolvedStickers: initEval.solvedStickers,
      finalSolvedStickers: finalEval.solvedStickers,
    },
    phases,
    annotatedSteps,
    recognizedAlgorithms: allPatterns,
    tips,
    warnings: warnings || [],
  };
}

function buildPhases(annotatedSteps, evals, { bottomColor, topColor, endsSolved }) {
  if (annotatedSteps.length === 0) return [];

  // Find the LAST step index where each milestone becomes permanently achieved (or first reached)
  const findFirstIndex = (pred) => {
    for (let i = 0; i < evals.length; i++) {
      if (pred(evals[i])) return i; // state index (0 = before step 0, k = after step k-1)
    }
    return -1;
  };

  const idxCross = findFirstIndex((e) => e.crossSolved);
  const idxFirstLayer = findFirstIndex((e) => e.firstLayerSolved);
  const idxF2L = findFirstIndex((e) => e.f2lSolved);
  const idxOllCross = findFirstIndex((e) => e.ollCrossSolved);
  const idxOLL = findFirstIndex((e) => e.ollSolved);
  const idxSolved = findFirstIndex((e) => e.solved);

  // Build ordered phase cut-points (in step counts 0..N)
  const cuts = [];
  let cursor = 0;

  const pushPhase = (endStateIdx, meta) => {
    if (endStateIdx <= cursor) return;
    const slice = annotatedSteps.slice(cursor, endStateIdx);
    if (slice.length === 0) return;
    const moves = slice.map((s) => s.move);
    const patterns = detectAlgorithmsInMoves(moves);
    const startMs = slice[0].startMs;
    const endMs = slice[slice.length - 1].endMs;

    cuts.push({
      id: `phase-${cuts.length + 1}`,
      number: cuts.length + 1,
      title: meta.title,
      badge: meta.badge,
      goal: meta.goal,
      explanation: enrichPhaseExplanation(meta.explanation, moves, patterns),
      stepStartIdx: cursor,
      stepEndIdx: endStateIdx - 1,
      moves,
      steps: slice,
      patterns,
      startMs,
      endMs,
      durationMs: Math.max(100, endMs - startMs),
      startState: slice[0].stateBefore,
      endState: slice[slice.length - 1].stateAfter,
    });
    cursor = endStateIdx;
  };

  // Standard CFOP / Layer-by-Layer milestones (only included when they actually occur chronologically)
  const usedStandardMilestones =
    (idxCross > 0) ||
    (idxF2L > 0) ||
    (idxOLL > 0 && idxOLL < annotatedSteps.length);

  if (usedStandardMilestones) {
    if (idxCross > cursor) {
      pushPhase(idxCross, {
        title: `${bottomColor} Cross`,
        badge: 'CROSS',
        goal: `Align all 4 ${bottomColor} edge pieces on the bottom face with their matching side centers.`,
        explanation: `Built the foundation ${bottomColor} cross on the bottom layer so every subsequent layer can reference fixed side centers.`,
      });
    }

    // Decide whether to split First Layer Corners & Middle Edges vs unified F2L
    if (idxF2L > cursor) {
      if (idxFirstLayer > cursor && idxFirstLayer < idxF2L && (idxF2L - idxFirstLayer) >= 4) {
        pushPhase(idxFirstLayer, {
          title: `${bottomColor} First Layer Corners`,
          badge: 'LAYER 1',
          goal: `Place and orient all 4 ${bottomColor} corners around the cross.`,
          explanation: `Inserted each bottom-layer corner into its matching slot, completing the entire ${bottomColor} face and bottom ring.`,
        });
        pushPhase(idxF2L, {
          title: 'Middle Layer Edges',
          badge: 'LAYER 2',
          goal: 'Insert the 4 middle-belt edge pieces without disturbing the solved first layer.',
          explanation: 'Used edge-insertion sequences from the top layer to complete the middle belt, finishing the First Two Layers (F2L).',
        });
      } else {
        const startF2L = evals[cursor].f2lPairCount;
        const pairDesc = startF2L > 0
          ? `Finished the remaining ${4 - startF2L} F2L slot${4 - startF2L > 1 ? 's' : ''}`
          : 'Paired and inserted all 4 corner-edge F2L blocks';
        pushPhase(idxF2L, {
          title: 'First Two Layers (F2L)',
          badge: 'F2L',
          goal: `Solve the bottom corners and middle edges simultaneously to complete the lower two-thirds of the cube.`,
          explanation: `${pairDesc} to lock in the complete bottom two layers while preserving the ${bottomColor} cross.`,
        });
      }
    }

    if (idxOLL > cursor) {
      if (idxOllCross > cursor && idxOllCross < idxOLL && (idxOLL - idxOllCross) >= 4) {
        pushPhase(idxOllCross, {
          title: `Orient Last Layer — ${topColor} Cross`,
          badge: 'OLL 1',
          goal: `Flip the top-layer edges so all 4 ${topColor} edge stickers point upward.`,
          explanation: `Formed the ${topColor} cross on top as the first look of 2-Look OLL while keeping F2L intact.`,
        });
        pushPhase(idxOLL, {
          title: `Orient Last Layer — ${topColor} Corners`,
          badge: 'OLL 2',
          goal: `Twist the remaining top corners so the entire ${topColor} top face is solid.`,
          explanation: `Oriented the last-layer corners to make the entire ${topColor} face uniform.`,
        });
      } else {
        pushPhase(idxOLL, {
          title: `Orient Last Layer (OLL)`,
          badge: 'OLL',
          goal: `Make the entire ${topColor} top face a single uniform color without breaking F2L.`,
          explanation: `Executed the top-layer orientation sequence to turn every top sticker ${topColor}.`,
        });
      }
    }

    if (idxSolved > cursor) {
      const rem = idxSolved - cursor;
      if (rem === 1 && annotatedSteps[cursor].move.startsWith('U')) {
        pushPhase(idxSolved, {
          title: 'Final Top-Layer Alignment (AUF)',
          badge: 'FINISH',
          goal: 'Align the already-permuted top layer with the matching side faces.',
          explanation: 'Finished the solve with a final Adjust U Face (AUF) turn to snap all 6 faces into place!',
        });
      } else {
        pushPhase(idxSolved, {
          title: 'Permute Last Layer (PLL)',
          badge: 'PLL',
          goal: 'Move the top-layer corners and edges into their final solved positions.',
          explanation: 'Permuted the top-layer pieces around the solved top face and aligned the final layer to complete the cube!',
        });
      }
    }
  }

  // Fallback / remainder: if there are steps remaining (non-standard method or partial solve), group cleanly!
  if (cursor < annotatedSteps.length) {
    const remaining = annotatedSteps.length - cursor;
    if (cuts.length === 0 && remaining >= 6) {
      // Split into logical chunks around recognized algorithms or midpoint progress
      const mid = Math.ceil(remaining / 2);
      pushPhase(mid, {
        title: 'Phase 1: Opening Alignment & Block Building',
        badge: 'SETUP',
        goal: 'Position key edge and corner blocks to open the endgame.',
        explanation: 'Executed the opening turns to organize matching edge-corner blocks across the visible faces.',
      });
      pushPhase(annotatedSteps.length, {
        title: endsSolved ? 'Phase 2: Endgame & Final Resolution' : 'Phase 2: Closing Sequence',
        badge: endsSolved ? 'SOLVED' : 'PROGRESS',
        goal: endsSolved ? 'Complete all remaining faces into the solved state.' : 'Advance the cube toward a solved state.',
        explanation: endsSolved
          ? 'Completed the remaining block alignments and final layer turns to solve all 6 faces.'
          : 'Applied the closing turns captured in the recording.',
      });
    } else {
      pushPhase(annotatedSteps.length, {
        title: endsSolved ? 'Finishing Sequence' : 'Recorded Sequence',
        badge: endsSolved ? 'FINISH' : 'MOVES',
        goal: endsSolved ? 'Complete the final alignment to solve the cube.' : 'Apply the observed turns from the recording.',
        explanation: endsSolved
          ? 'Completed the final moves to bring every face into a solved state.'
          : 'These turns were read directly from the recording.',
      });
    }
  }

  return cuts;
}

function enrichPhaseExplanation(baseText, moves, patterns) {
  if (patterns.length === 0) {
    return `${baseText} (${moves.length} move${moves.length > 1 ? 's' : ''}: ${moves.join(' ')}).`;
  }
  const patNotes = patterns.map((p) => `${p.name} [${p.moves.join(' ')}]: ${p.summary}`);
  return `${baseText} Key technique${patterns.length > 1 ? 's' : ''} detected — ${patNotes.join(' ')}`;
}

function buildOverviewSummary(phases, info) {
  if (info.totalMoves === 0) {
    return 'No distinct cube turns were detected in this recording.';
  }
  const phaseList = phases.map((p) => `${p.title} (${p.moves.length})`).join(' → ');
  const statusStr = info.endsSolved ? 'solved the Rubik\'s Cube' : 'progressed the Rubik\'s Cube';
  return `Hold the cube with ${info.topColor.toLowerCase()} on top and ${info.frontColor.toLowerCase()} in front to follow along. You ${statusStr} in ${info.totalMoves} moves (${info.qtmMoves} quarter-turns) over ${formatTimeSec(info.activeDurationMs)} (${info.tps.toFixed(2)} TPS), structured into ${phases.length} phase${phases.length > 1 ? 's' : ''}: ${phaseList}.`;
}

/**
 * Export the entire reconstructed solution as a clean Markdown study guide.
 */
export function exportSolutionMarkdown(explanation, reconstruction) {
  const m = explanation.metrics;
  const lines = [
    '# Rubik\'s Cube Solve Reconstruction & Step-by-Step Guide',
    '',
    `> ${explanation.overviewText}`,
    '',
    '## Summary Metrics',
    `- **Total Moves (HTM):** ${m.totalMoves} (${m.qtmMoves} QTM)`,
    `- **Active Solve Time:** ${formatTimeSec(m.durationMs)}`,
    `- **Turning Speed:** ${m.tps.toFixed(2)} moves/sec`,
    `- **Visual Reconstruction Confidence:** ${Math.round(m.overallConfidence * 100)}%`,
    `- **Full Move Sequence:** \`${reconstruction.steps.map((s) => s.move).join(' ')}\``,
    '',
    '## Step-by-Step Phase Breakdown',
    '',
  ];

  for (const phase of explanation.phases) {
    lines.push(`### Phase ${phase.number}: ${phase.title} (\`${phase.moves.join(' ')}\`)`);
    lines.push(`- **Goal:** ${phase.goal}`);
    lines.push(`- **Time Window:** ${formatTimeSec(phase.startMs)} – ${formatTimeSec(phase.endMs)} (${phase.moves.length} moves)`);
    lines.push(`- **How it works:** ${phase.explanation}`);
    lines.push('');
    lines.push('| Step | Time | Move | What to Do | Effect |');
    lines.push('|---:|---:|:---:|---|---|');
    for (const st of phase.steps) {
      lines.push(
        `| ${st.stepNumber} | ${formatTimeSec(st.startMs)} | **${st.move}** | ${st.plainAction} | ${st.impactText} |`
      );
    }
    lines.push('');
  }

  if (explanation.tips.length > 0) {
    lines.push('## Coaching Notes & Insights');
    for (const tip of explanation.tips) {
      lines.push(`- ${tip}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
