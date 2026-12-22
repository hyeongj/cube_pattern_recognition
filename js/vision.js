/**
 * vision.js — Video Frame Extraction, Sticker Grid Sampling, Motion Energy & Keyframe Segmentation
 *
 * Supports two camera framing modes:
 *  1. 'isometric' (Recommended): Shows 3 faces simultaneously (U, F, R = 27 visible stickers).
 *     Every one of the 18 basic Rubik's Cube face turns produces a unique visual signature.
 *  2. 'front': Shows the Front face (F = 9 visible stickers) centered in a 3x3 guide.
 */

import { ColorClassifier, samplePatchRgb } from './color.js';

// Exact 3D -> 2D projection helper matching Cube3DView isometric framing
function rotatePoint(p, axis, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const [x, y, z] = p;
  if (axis === 'x') return [x, y * c - z * s, y * s + z * c];
  if (axis === 'y') return [x * c + z * s, y, -x * s + z * c];
  return [x * c - y * s, x * s + y * c, z];
}

/**
 * Compute normalized (0..1) sticker sample points for the active guide mode.
 * Supports optional roiTransform = { offsetX, offsetY, scale } so users can fine-tune
 * alignment on recorded or uploaded videos.
 *
 * Returns { faces: ['U','F','R'] | ['F'], points: { U: [{nx, ny, r}], ... }, bounds: { x0, y0, x1, y1 } }
 */
export function getGuideSampleLayout(mode = 'isometric', width = 640, height = 480, roiTransform = {}) {
  const ox = roiTransform.offsetX ?? 0;
  const oy = roiTransform.offsetY ?? 0;
  const sc = roiTransform.scale ?? 1.0;

  if (mode === 'front') {
    const size = Math.min(width, height) * 0.54 * sc;
    const cx = width * 0.5 + ox * width;
    const cy = height * 0.5 + oy * height;
    const cell = size / 3;
    const pts = [];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        pts.push({
          x: cx + (c - 1) * cell,
          y: cy + (r - 1) * cell,
          radius: cell * 0.22,
        });
      }
    }
    return {
      mode: 'front',
      faces: ['F'],
      points: { F: pts },
      bounds: {
        x0: Math.max(0, Math.round(cx - size * 0.55)),
        y0: Math.max(0, Math.round(cy - size * 0.55)),
        x1: Math.min(width - 1, Math.round(cx + size * 0.55)),
        y1: Math.min(height - 1, Math.round(cy + size * 0.55)),
      },
    };
  }

  // Isometric 3-face layout (U, F, R) matching yaw=-0.62, pitch=0.46, scale=0.255
  const yaw = -0.62;
  const pitch = 0.46;
  const baseScale = Math.min(width, height) * 0.255 * sc;
  const cx = width * 0.5 + ox * width;
  const cy = height * 0.5 + oy * height;

  const project = (pt3) => {
    const p1 = rotatePoint(pt3, 'y', yaw);
    const p2 = rotatePoint(p1, 'x', pitch);
    const fov = 8.5;
    const dist = 8.2;
    const persp = fov / Math.max(1.5, dist - p2[2]);
    return {
      x: cx + p2[0] * persp * baseScale,
      y: cy - p2[1] * persp * baseScale,
    };
  };

  const radius = Math.max(3, baseScale * 0.16);
  const points = { U: [], F: [], R: [] };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  const track = (pt) => {
    minX = Math.min(minX, pt.x);
    minY = Math.min(minY, pt.y);
    maxX = Math.max(maxX, pt.x);
    maxY = Math.max(maxY, pt.y);
    return { x: pt.x, y: pt.y, radius };
  };

  // U (+Y): row r (back->front), col c (left->right)
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      points.U.push(track(project([c - 1, 1.505, r - 1])));
    }
  }
  // F (+Z): row r (top->bottom), col c (left->right)
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      points.F.push(track(project([c - 1, 1 - r, 1.505])));
    }
  }
  // R (+X): row r (top->bottom), col c (front->back)
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      points.R.push(track(project([1.505, 1 - r, 1 - c])));
    }
  }

  const pad = radius * 2.5;
  return {
    mode: 'isometric',
    faces: ['U', 'F', 'R'],
    points,
    bounds: {
      x0: Math.max(0, Math.round(minX - pad)),
      y0: Math.max(0, Math.round(minY - pad)),
      x1: Math.min(width - 1, Math.round(maxX + pad)),
      y1: Math.min(height - 1, Math.round(maxY + pad)),
    },
  };
}

/**
 * Draw the live camera/video alignment guide overlay on a 2D canvas.
 * Optionally renders live detected sticker color dots inside each sample point.
 */
export function drawGuideOverlay(ctx, width, height, mode = 'isometric', liveObservation = null, roiTransform = {}) {
  const layout = getGuideSampleLayout(mode, width, height, roiTransform);
  ctx.save();

  const FACE_ACCENTS = {
    U: 'rgba(248, 250, 252, 0.78)',
    F: 'rgba(74, 222, 128, 0.78)',
    R: 'rgba(248, 113, 113, 0.78)',
  };
  const COLOR_HEX = {
    W: '#f8fafc', Y: '#facc15', G: '#22c55e',
    B: '#2563eb', R: '#ef4444', O: '#f97316', X: '#64748b',
  };

  if (mode === 'front') {
    const pts = layout.points.F;
    const cell = pts[1].x - pts[0].x;
    const x0 = pts[0].x - cell * 0.5;
    const y0 = pts[0].y - cell * 0.5;
    const size = cell * 3;

    ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
    ctx.lineWidth = 2;
    ctx.strokeRect(x0, y0, size, size);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 3; i++) {
      ctx.beginPath();
      ctx.moveTo(x0 + i * cell, y0);
      ctx.lineTo(x0 + i * cell, y0 + size);
      ctx.moveTo(x0, y0 + i * cell);
      ctx.lineTo(x0 + size, y0 + i * cell);
      ctx.stroke();
    }
  } else {
    // Draw subtle isometric polygon outlines around U, F, R faces
    for (const face of layout.faces) {
      const pts = layout.points[face];
      // Approximate face outer corners by extrapolating from the 3x3 sticker centers
      const ext = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      const tl = ext(pts[4], pts[0], 1.5);
      const tr = ext(pts[4], pts[2], 1.5);
      const br = ext(pts[4], pts[8], 1.5);
      const bl = ext(pts[4], pts[6], 1.5);
      ctx.beginPath();
      ctx.moveTo(tl.x, tl.y);
      ctx.lineTo(tr.x, tr.y);
      ctx.lineTo(br.x, br.y);
      ctx.lineTo(bl.x, bl.y);
      ctx.closePath();
      ctx.strokeStyle = FACE_ACCENTS[face];
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Face label near center
      ctx.font = '700 12px ui-sans-serif, system-ui, sans-serif';
      ctx.fillStyle = 'rgba(15, 23, 42, 0.75)';
      ctx.beginPath();
      ctx.arc(pts[4].x, pts[4].y, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e2e8f0';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(face, pts[4].x, pts[4].y + 0.5);
    }
  }

  // Draw sticker sample rings + live classified colors
  for (const face of layout.faces) {
    const pts = layout.points[face];
    const obsFace = liveObservation?.faces?.[face];
    for (let i = 0; i < 9; i++) {
      const p = pts[i];
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(4, p.radius * 0.78), 0, Math.PI * 2);
      if (obsFace && obsFace[i] && obsFace[i] !== 'X') {
        ctx.fillStyle = COLOR_HEX[obsFace[i]];
        ctx.globalAlpha = 0.85;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.55)';
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }
    }
  }

  ctx.restore();
}

/**
 * Sample all visible stickers from an ImageData frame using the given layout and ColorClassifier.
 */
export function observeFrameStickers(imageData, layout, classifier) {
  const faces = {};
  const confidences = {};
  let totalConf = 0;
  let totalStickers = 0;
  let occludedCount = 0;

  for (const face of layout.faces) {
    const pts = layout.points[face];
    const colors = new Array(9);
    const confs = new Array(9);
    for (let i = 0; i < 9; i++) {
      const p = pts[i];
      const [r, g, b] = samplePatchRgb(imageData, p.x, p.y, p.radius);
      const res = classifier.classify(r, g, b);
      colors[i] = res.color;
      confs[i] = res.confidence;
      totalConf += res.confidence;
      totalStickers++;
      if (res.color === 'X' || (res.isSkinLike && res.confidence < 0.45)) {
        occludedCount++;
      }
    }
    faces[face] = colors;
    confidences[face] = confs;
  }

  return {
    faces,
    confidences,
    avgConfidence: totalStickers > 0 ? totalConf / totalStickers : 0,
    occludedRatio: totalStickers > 0 ? occludedCount / totalStickers : 1,
  };
}

/**
 * Compute normalized grayscale downsampled ROI & motion energy between two frames,
 * plus per-region motion breakdown (top/bottom/left/right/u/f/r) for move disambiguation.
 */
function computeRoiMotion(prevData, currData, width, bounds) {
  if (!prevData) return { energy: 0, zoneEnergy: { top: 0, bottom: 0, left: 0, right: 0 } };
  const { x0, y0, x1, y1 } = bounds;
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  const step = Math.max(2, Math.round(Math.min(w, h) / 48));

  let sumDiff = 0;
  let count = 0;
  let topSum = 0, topN = 0;
  let botSum = 0, botN = 0;
  let leftSum = 0, leftN = 0;
  let rightSum = 0, rightN = 0;

  for (let y = y0; y <= y1; y += step) {
    const ry = (y - y0) / h;
    for (let x = x0; x <= x1; x += step) {
      const rx = (x - x0) / w;
      const idx = (y * width + x) * 4;
      const dr = Math.abs(currData[idx] - prevData[idx]);
      const dg = Math.abs(currData[idx + 1] - prevData[idx + 1]);
      const db = Math.abs(currData[idx + 2] - prevData[idx + 2]);
      const diff = (dr + dg + db) / (3 * 255);
      sumDiff += diff;
      count++;
      if (ry < 0.38) { topSum += diff; topN++; }
      if (ry > 0.62) { botSum += diff; botN++; }
      if (rx < 0.38) { leftSum += diff; leftN++; }
      if (rx > 0.62) { rightSum += diff; rightN++; }
    }
  }

  return {
    energy: count > 0 ? sumDiff / count : 0,
    zoneEnergy: {
      top: topN > 0 ? topSum / topN : 0,
      bottom: botN > 0 ? botSum / botN : 0,
      left: leftN > 0 ? leftSum / leftN : 0,
      right: rightN > 0 ? rightSum / rightN : 0,
    },
  };
}

/**
 * Count differing non-X stickers between two frame observations.
 */
export function countObservationDiff(obsA, obsB, faces) {
  let diff = 0;
  let compared = 0;
  for (const f of faces) {
    const a = obsA.faces[f];
    const b = obsB.faces[f];
    if (!a || !b) continue;
    for (let i = 0; i < 9; i++) {
      if (a[i] === 'X' || b[i] === 'X') continue;
      compared++;
      if (a[i] !== b[i]) diff++;
    }
  }
  return { diff, compared };
}

/**
 * Build a consensus observation across an array of frames using confidence-weighted voting.
 */
function buildConsensusObservation(frames, faces) {
  const outFaces = {};
  const outConfs = {};
  let totalConf = 0;
  let total = 0;

  for (const f of faces) {
    outFaces[f] = new Array(9);
    outConfs[f] = new Array(9);
    for (let i = 0; i < 9; i++) {
      const votes = {};
      let weightSum = 0;
      for (const fr of frames) {
        const col = fr.obs.faces[f][i];
        const conf = fr.obs.confidences[f][i];
        if (col === 'X') continue;
        votes[col] = (votes[col] || 0) + conf;
        weightSum += conf;
      }
      let bestCol = 'X';
      let bestW = 0;
      for (const [col, w] of Object.entries(votes)) {
        if (w > bestW) {
          bestW = w;
          bestCol = col;
        }
      }
      outFaces[f][i] = bestCol;
      const c = weightSum > 0 ? Math.min(1, bestW / weightSum) * (frames.reduce((a, fr) => a + fr.obs.confidences[f][i], 0) / frames.length) : 0;
      outConfs[f][i] = c;
      totalConf += c;
      total++;
    }
  }

  return {
    faces: outFaces,
    confidences: outConfs,
    avgConfidence: total > 0 ? totalConf / total : 0,
  };
}

/**
 * Segment an array of analyzed frame records into Stable Keyframe States & Transition Windows.
 * Exported directly so unit tests can test segmentation on synthetic frame sequences without a <video> DOM!
 */
export function segmentFramesIntoKeyframes(frameRecords, faces) {
  if (!frameRecords || frameRecords.length === 0) {
    return { keyframes: [], transitions: [], motionThreshold: 0.03 };
  }

  // Compute adaptive motion threshold from frame energies
  const energies = frameRecords.map((f) => f.motion).sort((a, b) => a - b);
  const p25 = energies[Math.floor(energies.length * 0.25)] || 0;
  const p75 = energies[Math.floor(energies.length * 0.75)] || 0.05;
  const motionThreshold = Math.max(0.014, Math.min(0.085, p25 + (p75 - p25) * 0.42 + 0.010));

  // Mark each frame as stable or moving
  for (let i = 0; i < frameRecords.length; i++) {
    const f = frameRecords[i];
    const nextMotion = i + 1 < frameRecords.length ? frameRecords[i + 1].motion : 0;
    const prevStableDiff = i > 0 ? countObservationDiff(frameRecords[i - 1].obs, f.obs, faces).diff : 0;
    f.isStable =
      f.motion <= motionThreshold &&
      nextMotion <= motionThreshold * 1.35 &&
      prevStableDiff <= 1 &&
      f.obs.occludedRatio < 0.4;
  }

  // Always ensure first and last readable frames have a chance to anchor the solve
  if (frameRecords.length >= 2) {
    if (frameRecords[0].obs.occludedRatio < 0.4) frameRecords[0].isStable = true;
    const last = frameRecords[frameRecords.length - 1];
    if (last.obs.occludedRatio < 0.4) last.isStable = true;
  }

  // Group contiguous stable frames into raw segments
  const rawSegments = [];
  let cur = [];
  for (let i = 0; i < frameRecords.length; i++) {
    if (frameRecords[i].isStable) {
      cur.push(frameRecords[i]);
    } else if (cur.length > 0) {
      rawSegments.push(cur);
      cur = [];
    }
  }
  if (cur.length > 0) rawSegments.push(cur);

  // Filter out 1-frame flickers in the middle of motion (keep first/last even if 1 frame)
  const validSegments = rawSegments.filter((seg, idx) =>
    seg.length >= 2 || idx === 0 || idx === rawSegments.length - 1
  );

  if (validSegments.length === 0) {
    // Fallback: pick local motion minima every ~0.7s
    const fallback = [];
    const step = Math.max(1, Math.floor(frameRecords.length / 8));
    for (let i = 0; i < frameRecords.length; i += step) {
      fallback.push([frameRecords[i]]);
    }
    if (fallback[fallback.length - 1][0] !== frameRecords[frameRecords.length - 1]) {
      fallback.push([frameRecords[frameRecords.length - 1]]);
    }
    validSegments.push(...fallback);
  }

  // Build consensus keyframes & merge adjacent segments with identical sticker states
  const keyframes = [];
  for (const seg of validSegments) {
    const consensus = buildConsensusObservation(seg, faces);
    const startMs = seg[0].timeMs;
    const endMs = seg[seg.length - 1].timeMs;
    const midFrame = seg[Math.floor(seg.length / 2)];

    if (keyframes.length > 0) {
      const prevKf = keyframes[keyframes.length - 1];
      const { diff } = countObservationDiff(prevKf.obs, consensus, faces);
      // Check if stickers barely changed (<= 1 noise sticker) -> merge into previous keyframe
      if (diff <= 1) {
        prevKf.frames.push(...seg);
        prevKf.endMs = endMs;
        prevKf.obs = buildConsensusObservation(prevKf.frames, faces);
        continue;
      }
    }

    keyframes.push({
      index: keyframes.length,
      startMs,
      endMs,
      repTimeMs: midFrame.timeMs,
      frames: [...seg],
      obs: consensus,
      thumbnail: midFrame.thumbnail || null,
    });
  }

  // Re-index and compute transition windows between consecutive keyframes
  const transitions = [];
  for (let k = 0; k < keyframes.length; k++) {
    keyframes[k].index = k;
    if (k > 0) {
      const prev = keyframes[k - 1];
      const next = keyframes[k];
      const startMs = prev.endMs;
      const endMs = next.startMs;

      // Aggregate motion inside [startMs, endMs]
      let peakMotion = 0;
      let peakMs = (startMs + endMs) / 2;
      const zoneTotals = { top: 0, bottom: 0, left: 0, right: 0 };
      let zoneCount = 0;

      for (const fr of frameRecords) {
        if (fr.timeMs >= startMs && fr.timeMs <= endMs) {
          if (fr.motion > peakMotion) {
            peakMotion = fr.motion;
            peakMs = fr.timeMs;
          }
          if (fr.zoneEnergy) {
            zoneTotals.top += fr.zoneEnergy.top;
            zoneTotals.bottom += fr.zoneEnergy.bottom;
            zoneTotals.left += fr.zoneEnergy.left;
            zoneTotals.right += fr.zoneEnergy.right;
            zoneCount++;
          }
        }
      }

      const avgZones = zoneCount > 0
        ? {
            top: zoneTotals.top / zoneCount,
            bottom: zoneTotals.bottom / zoneCount,
            left: zoneTotals.left / zoneCount,
            right: zoneTotals.right / zoneCount,
          }
        : zoneTotals;

      const { diff } = countObservationDiff(prev.obs, next.obs, faces);

      transitions.push({
        fromIdx: k - 1,
        toIdx: k,
        startMs,
        endMs,
        peakMs,
        durationMs: Math.max(100, endMs - startMs),
        peakMotion,
        changedStickers: diff,
        zoneEnergy: avgZones,
      });
    }
  }

  return { keyframes, transitions, motionThreshold };
}

/**
 * Decode a video Blob/URL frame-by-frame onto an offscreen canvas and run the full CV pipeline.
 */
export async function analyzeVideoBlob(videoUrl, options = {}) {
  const {
    mode = 'isometric',
    classifier = new ColorClassifier(),
    targetFps = 10,
    maxFrames = 420,
    roiTransform = {},
    onProgress = null,
  } = options;

  const video = document.createElement('video');
  video.src = videoUrl;
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';

  await new Promise((resolve, reject) => {
    video.onloadedmetadata = () => resolve();
    video.onerror = () => reject(new Error('Failed to load video for analysis.'));
  });

  // WebM blobs recorded by MediaRecorder sometimes report Infinity duration initially;
  // seeking to a large timestamp forces the browser to resolve the true duration!
  if (!Number.isFinite(video.duration) || video.duration <= 0) {
    await new Promise((resolve) => {
      const onSeeked = () => {
        video.removeEventListener('seeked', onSeeked);
        video.currentTime = 0;
        resolve();
      };
      video.addEventListener('seeked', onSeeked);
      video.currentTime = 1e6;
    });
    await new Promise((resolve) => {
      const onReset = () => {
        video.removeEventListener('seeked', onReset);
        resolve();
      };
      video.addEventListener('seeked', onReset);
      video.currentTime = 0;
    });
  }

  const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 5.0;
  const vw = video.videoWidth || 640;
  const vh = video.videoHeight || 480;

  // Work at an efficient analysis resolution (max width 480px) for fast frame extraction
  const scale = Math.min(1, 480 / vw);
  const cw = Math.round(vw * scale);
  const ch = Math.round(vh * scale);

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const layout = getGuideSampleLayout(mode, cw, ch, roiTransform);

  // Determine sampling timestamps
  const totalDesired = Math.max(8, Math.min(maxFrames, Math.ceil(durationSec * targetFps)));
  const dt = durationSec / Math.max(1, totalDesired - 1);
  const frameRecords = [];
  let prevRgba = null;

  const seekTo = (tSec) =>
    new Promise((resolve) => {
      const clamped = Math.max(0, Math.min(Math.max(0, durationSec - 0.01), tSec));
      if (Math.abs(video.currentTime - clamped) < 0.005) {
        resolve();
        return;
      }
      const onSeeked = () => {
        video.removeEventListener('seeked', onSeeked);
        resolve();
      };
      video.addEventListener('seeked', onSeeked);
      video.currentTime = clamped;
    });

  for (let i = 0; i < totalDesired; i++) {
    const tSec = Math.min(durationSec - 0.01, i * dt);
    await seekTo(tSec);

    ctx.drawImage(video, 0, 0, cw, ch);
    const imgData = ctx.getImageData(0, 0, cw, ch);
    const obs = observeFrameStickers(imgData, layout, classifier);
    const motionRes = computeRoiMotion(prevRgba, imgData.data, cw, layout.bounds);

    // Copy current pixel buffer for next frame diff
    prevRgba = new Uint8ClampedArray(imgData.data);

    frameRecords.push({
      index: i,
      timeMs: Math.round(tSec * 1000),
      obs,
      motion: motionRes.energy,
      zoneEnergy: motionRes.zoneEnergy,
    });

    if (onProgress) {
      onProgress((i + 1) / totalDesired, `Analyzing video frame ${i + 1}/${totalDesired}...`);
    }
  }

  const seg = segmentFramesIntoKeyframes(frameRecords, layout.faces);

  // Capture crisp small thumbnails for each detected keyframe
  for (const kf of seg.keyframes) {
    await seekTo(kf.repTimeMs / 1000);
    ctx.drawImage(video, 0, 0, cw, ch);
    kf.thumbnail = canvas.toDataURL('image/jpeg', 0.72);
  }

  return {
    mode,
    faces: layout.faces,
    width: cw,
    height: ch,
    durationMs: Math.round(durationSec * 1000),
    frameCount: frameRecords.length,
    frames: frameRecords.map((f) => ({
      index: f.index,
      timeMs: f.timeMs,
      motion: f.motion,
      isStable: f.isStable,
      avgConfidence: f.obs.avgConfidence,
      occludedRatio: f.obs.occludedRatio,
    })),
    keyframes: seg.keyframes,
    transitions: seg.transitions,
    motionThreshold: seg.motionThreshold,
  };
}
