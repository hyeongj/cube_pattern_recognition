/**
 * photo-processor.js — 6-Photo Cube Reading Pipeline
 *
 *  1. detectCubeGridInPhoto: finds the 9 stickers in a photo (grid-detector.js), falling back to a
 *     box-template search when they cannot be made out individually.
 *  2. sampleFaceGridFromCanvas: glare- and seam-resistant colour measurement per sticker.
 *  3. analyzeSixFacePhotos: joint colour + exposure estimation and an exact search for the most
 *     likely legal cube (color-solver.js), including turned or mixed-up photos.
 */

import { CubeState, DEFAULT_FACE_COLOR } from './cube.js';
import { detectStickerGrid } from './grid-detector.js';
import { SOLVER_FACES, solveStickerColors } from './color-solver.js';
import { DEFAULT_RGB_PALETTE, rgbToLab, rgbToHsv } from './color.js';

export const PHOTO_FACES = ['F', 'R', 'B', 'L', 'U', 'D'];

const GRID_WORK_WIDTH = 320;

/** Draw a canvas/video frame at the grid detector's working size and look for the 9 stickers. */
export function findStickerGrid(source, srcWidth, srcHeight, priorBox, workWidth = GRID_WORK_WIDTH, scratch = null) {
  const scale = Math.min(1, workWidth / Math.max(srcWidth, srcHeight));
  const c = scratch || document.createElement('canvas');
  const w = Math.round(srcWidth * scale);
  const h = Math.round(srcHeight * scale);
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, w, h);
  const imageData = ctx.getImageData(0, 0, w, h);
  return { grid: detectStickerGrid(imageData, priorBox), imageData };
}

/**
 * Locate the cube face in a photo. Returns { cx, cy, size, angle, found, centers? }.
 * `found` is false when only the approximate template fallback matched.
 */
export function detectCubeGridInPhoto(canvas, priorBox = { cx: 0.5, cy: 0.5, size: 0.54, angle: 0 }) {
  const { grid } = findStickerGrid(canvas, canvas.width, canvas.height, priorBox);
  if (grid) return { ...grid, found: true };
  return { ...detectGridByTemplate(canvas, priorBox), found: false };
}

/** Fallback: coarse-to-fine box search over integral images. */
function detectGridByTemplate(canvas, priorBox) {
  const sw = 180;
  const sh = Math.max(100, Math.round((canvas.height / Math.max(1, canvas.width)) * sw));
  const tmp = document.createElement('canvas');
  tmp.width = sw;
  tmp.height = sh;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  tctx.drawImage(canvas, 0, 0, sw, sh);
  const { data } = tctx.getImageData(0, 0, sw, sh);

  // Build Summed-Area Tables (Integral Images) of R, G, B, R^2+G^2+B^2, EdgeGrad, and Vividness
  const stride = sw + 1;
  const len = (sw + 1) * (sh + 1);
  const satR = new Float64Array(len);
  const satG = new Float64Array(len);
  const satB = new Float64Array(len);
  const satSq = new Float64Array(len);
  const satEdge = new Float64Array(len);
  const satSat = new Float64Array(len);

  for (let y = 0; y < sh; y++) {
    let rR = 0, rG = 0, rB = 0, rSq = 0, rE = 0, rS = 0;
    const rowOff = (y + 1) * stride;
    const prevOff = y * stride;
    for (let x = 0; x < sw; x++) {
      const idx = (y * sw + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];

      // Gradient magnitude (detects both black seams AND stickerless color boundaries!)
      let edge = 0;
      if (x + 1 < sw) {
        const ir = idx + 4;
        edge += Math.abs(r - data[ir]) + Math.abs(g - data[ir + 1]) + Math.abs(b - data[ir + 2]);
      }
      if (y + 1 < sh) {
        const ib = idx + sw * 4;
        edge += Math.abs(r - data[ib]) + Math.abs(g - data[ib + 1]) + Math.abs(b - data[ib + 2]);
      }

      // Cube-like color energy: vivid chroma OR bright clean white
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      const chroma = mx - mn;
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const cubeLike = chroma > 38 ? 1.0 : luma > 165 ? 0.85 : 0.12;

      rR += r;
      rG += g;
      rB += b;
      rSq += r * r + g * g + b * b;
      rE += edge * 0.333;
      rS += cubeLike;

      const cur = rowOff + (x + 1);
      const up = prevOff + (x + 1);
      satR[cur] = satR[up] + rR;
      satG[cur] = satG[up] + rG;
      satB[cur] = satB[up] + rB;
      satSq[cur] = satSq[up] + rSq;
      satEdge[cur] = satEdge[up] + rE;
      satSat[cur] = satSat[up] + rS;
    }
  }

  const rectSum = (sat, x0, y0, x1, y1) => {
    const ax = Math.max(0, Math.min(sw, x0));
    const ay = Math.max(0, Math.min(sh, y0));
    const bx = Math.max(ax, Math.min(sw, x1));
    const by = Math.max(ay, Math.min(sh, y1));
    return sat[by * stride + bx] - sat[ay * stride + bx] - sat[by * stride + ax] + sat[ay * stride + ax];
  };

  const minDim = Math.min(sw, sh);
  const priorCx = priorBox.cx ?? 0.5;
  const priorCy = priorBox.cy ?? 0.5;
  const priorSize = priorBox.size ?? 0.54;

  // O(1) objective for axis-aligned candidate (cx, cy, size)
  const scoreAxisAligned = (cx, cy, size) => {
    const side = minDim * size;
    const x0 = Math.round(sw * cx - side * 0.5);
    const y0 = Math.round(sh * cy - side * 0.5);
    const x1 = Math.round(x0 + side);
    const y1 = Math.round(y0 + side);
    if (x0 < 3 || y0 < 3 || x1 > sw - 3 || y1 > sh - 3 || side < 28) return -1e9;

    const cell = side / 3;
    const pad = Math.max(2, Math.round(cell * 0.24));
    let totalVar = 0;
    let totalCubeLike = 0;
    let cellCount = 0;

    // 1. Interior uniformity & cube-like color energy across all 9 sticker interiors
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const ix0 = Math.round(x0 + c * cell + pad);
        const iy0 = Math.round(y0 + r * cell + pad);
        const ix1 = Math.round(x0 + (c + 1) * cell - pad);
        const iy1 = Math.round(y0 + (r + 1) * cell - pad);
        const area = Math.max(1, (ix1 - ix0) * (iy1 - iy0));
        const sR = rectSum(satR, ix0, iy0, ix1, iy1) / area;
        const sG = rectSum(satG, ix0, iy0, ix1, iy1) / area;
        const sB = rectSum(satB, ix0, iy0, ix1, iy1) / area;
        const meanSq = rectSum(satSq, ix0, iy0, ix1, iy1) / area;
        const variance = Math.max(0, meanSq - (sR * sR + sG * sG + sB * sB));
        totalVar += Math.sqrt(variance);
        totalCubeLike += rectSum(satSat, ix0, iy0, ix1, iy1) / area;
        cellCount++;
      }
    }
    const avgStd = totalVar / cellCount;
    const avgCubeLike = totalCubeLike / cellCount;

    // 2. Foreground-vs-Halo contrast: prevents shrinking onto a 2x2 sub-block of the cube!
    // When the box wraps the FULL 3x3 cube, inside is rich in stickers while the halo just outside is background.
    const halo = Math.max(4, Math.round(cell * 0.45));
    const hx0 = Math.max(0, x0 - halo);
    const hy0 = Math.max(0, y0 - halo);
    const hx1 = Math.min(sw, x1 + halo);
    const hy1 = Math.min(sh, y1 + halo);
    const innerArea = Math.max(1, (x1 - x0) * (y1 - y0));
    const outerArea = Math.max(1, (hx1 - hx0) * (hy1 - hy0) - innerArea);
    const innerSat = rectSum(satSat, x0, y0, x1, y1);
    const outerSat = rectSum(satSat, hx0, hy0, hx1, hy1) - innerSat;
    const haloCubeLike = outerSat / outerArea;
    const fgContrast = avgCubeLike - haloCubeLike;

    // 3. Seam & border edge alignment along the 4 internal grid lines + 4 outer borders
    const band = Math.max(1, Math.round(cell * 0.08));
    let seamSum = 0;
    let seamArea = 0;
    for (const k of [0, 1, 2, 3]) {
      const gx = Math.round(x0 + k * cell);
      const gy = Math.round(y0 + k * cell);
      const wFactor = k === 1 || k === 2 ? 1.3 : 1.0;
      const vx0 = gx - band, vx1 = gx + band;
      seamSum += rectSum(satEdge, vx0, y0, vx1, y1) * wFactor;
      seamArea += Math.max(1, (vx1 - vx0) * (y1 - y0)) * wFactor;
      const hy0b = gy - band, hy1b = gy + band;
      seamSum += rectSum(satEdge, x0, hy0b, x1, hy1b) * wFactor;
      seamArea += Math.max(1, (x1 - x0) * (hy1b - hy0b)) * wFactor;
    }
    const avgSeamEdge = seamSum / Math.max(1, seamArea);

    // 4. Gentle center/scale prior
    const priorDist = Math.hypot(cx - priorCx, cy - priorCy) * 14 + Math.abs(size - priorSize) * 8;

    return fgContrast * 58.0 + avgSeamEdge * 1.15 - avgStd * 0.55 + avgCubeLike * 14.0 - priorDist;
  };

  // Coarse search
  let best = { cx: priorCx, cy: priorCy, size: priorSize, angle: 0, score: scoreAxisAligned(priorCx, priorCy, priorSize) };
  for (let size = 0.36; size <= 0.76; size += 0.04) {
    for (let cx = 0.34; cx <= 0.66; cx += 0.03) {
      for (let cy = 0.34; cy <= 0.66; cy += 0.03) {
        const sc = scoreAxisAligned(cx, cy, size);
        if (sc > best.score) {
          best = { cx, cy, size, angle: 0, score: sc };
        }
      }
    }
  }

  // Fine local refinement around best
  const baseBest = { ...best };
  for (let ds = -0.04; ds <= 0.04; ds += 0.01) {
    for (let dx = -0.03; dx <= 0.03; dx += 0.01) {
      for (let dy = -0.03; dy <= 0.03; dy += 0.01) {
        const cx = baseBest.cx + dx;
        const cy = baseBest.cy + dy;
        const size = baseBest.size + ds;
        const sc = scoreAxisAligned(cx, cy, size);
        if (sc > best.score) {
          best = { cx, cy, size, angle: 0, score: sc };
        }
      }
    }
  }

  // Tilt angle refinement (-15° to +15° in 3° steps): score rotated interior variance directly
  const scoreAngle = (angRad) => {
    const cos = Math.cos(angRad);
    const sin = Math.sin(angRad);
    const side = minDim * best.size;
    const cell = side / 3;
    const ox = sw * best.cx;
    const oy = sh * best.cy;
    let sumStd = 0;
    let seamContrast = 0;

    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const lx = (c - 1) * cell;
        const ly = (r - 1) * cell;
        const px = ox + lx * cos - ly * sin;
        const py = oy + lx * sin + ly * cos;
        // Sample 5 points inside cell interior
        let mr = 0, mg = 0, mb = 0, msq = 0, n = 0;
        const off = cell * 0.22;
        for (const [dx, dy] of [[0, 0], [-off, 0], [off, 0], [0, -off], [0, off]]) {
          const sx = Math.round(px + dx * cos - dy * sin);
          const sy = Math.round(py + dx * sin + dy * cos);
          if (sx < 0 || sx >= sw || sy < 0 || sy >= sh) continue;
          const idx = (sy * sw + sx) * 4;
          const cr = data[idx], cg = data[idx + 1], cb = data[idx + 2];
          mr += cr; mg += cg; mb += cb;
          msq += cr * cr + cg * cg + cb * cb;
          n++;
        }
        if (n > 0) {
          mr /= n; mg /= n; mb /= n;
          sumStd += Math.sqrt(Math.max(0, msq / n - (mr * mr + mg * mg + mb * mb)));
        }
      }
    }
    // Check darkness/edge at the 4 interior seam midpoints
    for (const [sxL, syL] of [[-0.5, 0], [0.5, 0], [0, -0.5], [0, 0.5], [-0.5, -1], [0.5, 1]]) {
      const lx = sxL * cell;
      const ly = syL * cell;
      const px = Math.round(ox + lx * cos - ly * sin);
      const py = Math.round(oy + lx * sin + ly * cos);
      if (px >= 1 && px < sw - 1 && py >= 1 && py < sh - 1) {
        const idx = (py * sw + px) * 4;
        const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
        seamContrast += (255 - lum) * 0.08;
      }
    }
    // Prefer 0° slightly unless tilted angle is clearly cleaner
    return seamContrast - (sumStd / 9) * 1.15 - Math.abs(angRad) * 6.5;
  };

  let bestAng = 0;
  let bestAngScore = scoreAngle(0);
  for (let deg = -15; deg <= 15; deg += 3) {
    if (deg === 0) continue;
    const rad = (deg * Math.PI) / 180;
    const sc = scoreAngle(rad);
    if (sc > bestAngScore + 1.2) {
      bestAngScore = sc;
      bestAng = rad;
    }
  }

  return {
    cx: Number(best.cx.toFixed(3)),
    cy: Number(best.cy.toFixed(3)),
    size: Number(best.size.toFixed(3)),
    angle: Number(bestAng.toFixed(4)),
    score: best.score,
  };
}

/**
 * Robustly sample a sticker patch from ImageData, rejecting both dark plastic borders
 * and bright specular glare highlights by trimming luminance extremes and taking the
 * trimmed median/mean in RGB space.
 */
export function sampleRobustStickerPatch(imageData, cx, cy, halfSize) {
  const { width, height, data } = imageData;
  const r = Math.max(2, Math.round(halfSize));
  const x0 = Math.max(0, Math.round(cx) - r);
  const x1 = Math.min(width - 1, Math.round(cx) + r);
  const y0 = Math.max(0, Math.round(cy) - r);
  const y1 = Math.min(height - 1, Math.round(cy) + r);

  // Rank pixels by luminance; packing the index into the sort key keeps this allocation-light
  const step = Math.max(1, Math.round(r / 7));
  const keys = [];
  for (let y = y0; y <= y1; y += step) {
    for (let x = x0; x <= x1; x += step) {
      const idx = (y * width + x) * 4;
      const luma = 77 * data[idx] + 150 * data[idx + 1] + 29 * data[idx + 2];
      keys.push(luma * 2 ** 32 + idx);
    }
  }
  if (keys.length === 0) {
    return { rgb: [128, 128, 128], lab: rgbToLab(128, 128, 128), hsv: [0, 0, 0.5], spread: 0 };
  }

  // Drop the darkest 25% (seams, shadows, logos) and brightest 20% (glare)
  const sorted = Float64Array.from(keys).sort();
  const lo = Math.floor(sorted.length * 0.25);
  const hi = Math.max(lo + 1, Math.ceil(sorted.length * 0.8));
  const n = hi - lo;
  const channels = [new Uint8Array(n), new Uint8Array(n), new Uint8Array(n)];
  for (let i = 0; i < n; i++) {
    const idx = sorted[lo + i] % 2 ** 32;
    for (let ch = 0; ch < 3; ch++) channels[ch][i] = data[idx + ch];
  }
  let spread = 0;
  const rgb = channels.map((c) => {
    c.sort();
    spread += c[Math.floor(n * 0.75)] - c[Math.floor(n * 0.25)];
    return c[n >> 1];
  });

  return {
    rgb,
    lab: rgbToLab(rgb[0], rgb[1], rgb[2]),
    hsv: rgbToHsv(rgb[0], rgb[1], rgb[2]),
    spread,
  };
}

/**
 * Sample all 9 stickers of a single face photo given a normalized 3x3 crop box:
 *   box = { cx: 0.5, cy: 0.5, size: 0.54, angle: 0 } (size is fraction of min(width, height), angle in radians)
 *   box.centers, when present, holds the 9 exact sticker centres and overrides the regular grid.
 */
export function sampleFaceGridFromCanvas(canvas, box = { cx: 0.5, cy: 0.5, size: 0.54, angle: 0 }) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return sampleFaceGrid(ctx.getImageData(0, 0, canvas.width, canvas.height), box);
}

export function sampleFaceGrid(imgData, box) {
  const { width: w, height: h } = imgData;

  const sidePx = Math.min(w, h) * (box.size ?? 0.54);
  const cell = sidePx / 3;
  const centerX = w * (box.cx ?? 0.5);
  const centerY = h * (box.cy ?? 0.5);
  const ang = box.angle ?? 0;
  const cos = Math.cos(ang);
  const sin = Math.sin(ang);
  const sampleRadius = cell * 0.23; // inner ~46% of each sticker square avoids black seams

  const patches = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const lx = (c - 1) * cell;
      const ly = (r - 1) * cell;
      const exact = box.centers?.[r * 3 + c];
      const px = exact ? exact.x * w : centerX + lx * cos - ly * sin;
      const py = exact ? exact.y * h : centerY + lx * sin + ly * cos;
      const sample = sampleRobustStickerPatch(imgData, px, py, sampleRadius);
      patches.push({
        ...sample,
        x: px / w,
        y: py / h,
      });
    }
  }
  return patches;
}

/**
 * Exact Minimum-Cost Balanced Assignment via Successive Shortest Augmenting Paths (Bellman-Ford / SPFA).
 *
 * Assigns N items (e.g. 48 non-center stickers) to K classes (e.g. 6 colors),
 * where each class c receives EXACTLY `capPerClass` items (e.g. 8), minimizing total cost!
 *
 * For N=48, K=6, graph has 56 nodes and runs in < 1ms with guaranteed global optimality.
 */
export function minCostBalancedAssignment(costMatrix, capPerClass) {
  const N = costMatrix.length;
  const K = costMatrix[0].length;
  const SRC = 0;
  const ITEM_OFF = 1;
  const CLASS_OFF = 1 + N;
  const SINK = 1 + N + K;
  const V = SINK + 1;

  const adj = Array.from({ length: V }, () => []);
  const addEdge = (u, v, cap, cost) => {
    const fwd = { to: v, rev: adj[v].length, cap, cost };
    const bwd = { to: u, rev: adj[u].length, cap: 0, cost: -cost };
    adj[u].push(fwd);
    adj[v].push(bwd);
  };

  for (let i = 0; i < N; i++) {
    addEdge(SRC, ITEM_OFF + i, 1, 0);
    for (let c = 0; c < K; c++) {
      addEdge(ITEM_OFF + i, CLASS_OFF + c, 1, costMatrix[i][c]);
    }
  }
  for (let c = 0; c < K; c++) {
    addEdge(CLASS_OFF + c, SINK, capPerClass, 0);
  }

  let flow = 0;
  let totalCost = 0;

  while (flow < N) {
    const dist = new Array(V).fill(Infinity);
    const parentV = new Array(V).fill(-1);
    const parentE = new Array(V).fill(-1);
    const inQueue = new Array(V).fill(false);

    dist[SRC] = 0;
    const queue = [SRC];
    inQueue[SRC] = true;

    while (queue.length > 0) {
      const u = queue.shift();
      inQueue[u] = false;
      for (let ei = 0; ei < adj[u].length; ei++) {
        const e = adj[u][ei];
        if (e.cap > 0 && dist[u] + e.cost < dist[e.to] - 1e-9) {
          dist[e.to] = dist[u] + e.cost;
          parentV[e.to] = u;
          parentE[e.to] = ei;
          if (!inQueue[e.to]) {
            queue.push(e.to);
            inQueue[e.to] = true;
          }
        }
      }
    }

    if (!Number.isFinite(dist[SINK])) break;

    // Augment 1 unit of flow along shortest path
    let cur = SINK;
    while (cur !== SRC) {
      const p = parentV[cur];
      const ei = parentE[cur];
      const e = adj[p][ei];
      e.cap -= 1;
      adj[cur][e.rev].cap += 1;
      cur = p;
    }
    flow += 1;
    totalCost += dist[SINK];
  }

  const assignment = new Array(N).fill(0);
  for (let i = 0; i < N; i++) {
    for (const e of adj[ITEM_OFF + i]) {
      if (e.to >= CLASS_OFF && e.to < SINK && e.cap === 0) {
        assignment[i] = e.to - CLASS_OFF;
        break;
      }
    }
  }

  return { assignment, totalCost, flow };
}

// Quarter turn clockwise and left-right flip of a row-major 3x3 face: new[p] = old[TABLE[p]]
const TURN_CW = [6, 3, 0, 7, 4, 1, 8, 5, 2];
const FLIP_H = [2, 1, 0, 5, 4, 3, 8, 7, 6];

/** True when two sampled faces are the same physical face (at any quarter turn). */
export function isSameFace(patchesA, patchesB) {
  let order = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  const diff = (p, q) => Math.hypot((p.lab[0] - q.lab[0]) * 0.4, p.lab[1] - q.lab[1], p.lab[2] - q.lab[2]);
  if (diff(patchesA[4], patchesB[4]) > 14) return false;
  for (let k = 0; k < 4; k++) {
    if (order.reduce((acc, src, p) => acc + diff(patchesA[p], patchesB[src]), 0) / 9 < 9) return true;
    order = TURN_CW.map((p) => order[p]);
  }
  return false;
}

/** Turn (clockwise quarter turns) and/or flip a photo together with its grid box. */
export function transformFacePhoto(canvas, box, turns = 0, flip = false) {
  let out = canvas;
  let b = box;
  const redraw = (w, h, setup) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    setup(ctx);
    ctx.drawImage(out, 0, 0);
    out = c;
  };
  if (flip) {
    const w = out.width;
    redraw(w, out.height, (ctx) => ctx.setTransform(-1, 0, 0, 1, w, 0));
    b = { ...b, cx: 1 - b.cx, angle: -(b.angle || 0) };
    if (b.centers) b.centers = FLIP_H.map((p) => ({ x: 1 - b.centers[p].x, y: b.centers[p].y }));
  }
  for (let k = 0; k < turns; k++) {
    const h = out.height;
    redraw(h, out.width, (ctx) => ctx.setTransform(0, 1, -1, 0, h, 0));
    b = { ...b, cx: 1 - b.cy, cy: b.cx };
    if (b.centers) b.centers = TURN_CW.map((p) => ({ x: 1 - b.centers[p].y, y: b.centers[p].x }));
  }
  return { canvas: out, box: b };
}

const COLOR_CODES = ['W', 'Y', 'G', 'B', 'R', 'O'];
const LOW_CONFIDENCE = 0.6;
// Average colour error per sticker (Lab units) above which the scan itself is suspect
const POOR_FIT = 17;

/** Name the 6 centre colours by comparing them with standard cube colours: { face -> code }. */
function identifyCenters(faceSamplesMap) {
  const refs = COLOR_CODES.map((c) => rgbToLab(...DEFAULT_RGB_PALETTE[c]));
  const cost = PHOTO_FACES.map((f) => {
    const [L, a, b] = faceSamplesMap[f][4].lab;
    return refs.map((r) => Math.hypot((L - r[0]) * 0.4, a - r[1], b - r[2]));
  });
  const { assignment } = minCostBalancedAssignment(cost, 1);
  return Object.fromEntries(PHOTO_FACES.map((f, i) => [f, COLOR_CODES[assignment[i]]]));
}

/**
 * Turn the 54 colour samples of all 6 photos into a cube.
 *
 * faceSamplesMap: { F: Patch[9], R: ..., B, L, U, D } from sampleFaceGridFromCanvas
 * options:
 *   lockStandardCenters (true)  centres are G/R/B/O/W/Y for F/R/B/L/U/D; photos taken in the wrong
 *                               order are detected and sorted. If false, centre names are inferred.
 *   exposureNormalize / autoWhiteBalance (true)  estimate each photo's exposure and colour cast
 *   physicsAutoRepair (true)    only return cubes that can physically exist
 *
 * Returns {
 *   cube, confidences[54], lowConfidenceIndices, centroids, centerMapping, whiteShift,
 *   autoRepairs: [{ idx, to }]   stickers where the legal cube overruled the nearest colour
 *   photoSource: { face -> face slot whose photo shows it }
 *   rotations:   { face -> clockwise quarter turns its photo needed }
 *   mirrored: true when every photo is a mirror image (some webcam drivers do this)
 *   quality: 'good' | 'poor', suspectFaces: face[]
 * }
 */
export function analyzeSixFacePhotos(faceSamplesMap, options = {}) {
  const {
    lockStandardCenters = true,
    autoWhiteBalance = true,
    exposureNormalize = true,
    physicsAutoRepair = true,
  } = options;

  const solve = (source, order = [0, 1, 2, 3, 4, 5, 6, 7, 8]) =>
    solveStickerColors(
      SOLVER_FACES.flatMap((f) => order.map((p) => faceSamplesMap[source[f]][p].rgb)),
      minCostBalancedAssignment,
      { fitGains: autoWhiteBalance || exposureNormalize, legal: physicsAutoRepair }
    );

  let photoSource = Object.fromEntries(PHOTO_FACES.map((f) => [f, f]));
  let centerMapping = { ...DEFAULT_FACE_COLOR };
  const seen = identifyCenters(faceSamplesMap);
  let res = solve(photoSource);

  const meanError = (r) => r.stats.reduce((acc, s) => acc + s.own, 0) / 54;
  const turned = (r) => r.rotations.some(Boolean);
  if (!lockStandardCenters) {
    centerMapping = seen;
  } else if (physicsAutoRepair && (turned(res) || meanError(res) > 10)) {
    // The scan does not fit as labelled: were the photos taken in a different order?
    const sorted = Object.fromEntries(
      PHOTO_FACES.map((f) => [f, PHOTO_FACES.find((g) => seen[g] === DEFAULT_FACE_COLOR[f])])
    );
    if (PHOTO_FACES.some((f) => sorted[f] !== f)) {
      const alt = solve(sorted);
      if (alt.total < res.total) {
        res = alt;
        photoSource = sorted;
      }
    }
  }
  let mirrored = false;
  if (physicsAutoRepair && (turned(res) || meanError(res) > 10)) {
    const alt = solve(photoSource, FLIP_H);
    if (alt.total < res.total) {
      res = alt;
      mirrored = true;
    }
  }

  const codeOf = (cls) => centerMapping[SOLVER_FACES[cls]];
  const stickers = res.classes.map(codeOf);
  const confidences = new Array(54).fill(1);
  const lowConfidenceIndices = [];
  const autoRepairs = [];
  for (let i = 0; i < 54; i++) {
    if (i % 9 === 4) continue;
    const { own, margin } = res.stats[i];
    confidences[i] = Math.max(0.05, Math.min(1, 0.5 + margin / 30 - Math.max(0, own - 20) / 60));
    if (confidences[i] < LOW_CONFIDENCE) lowConfidenceIndices.push(i);
    if (margin < 0) autoRepairs.push({ idx: i, to: stickers[i] });
  }

  const faceError = SOLVER_FACES.map((_, f) => res.stats.slice(f * 9, f * 9 + 9).reduce((acc, s) => acc + s.own, 0) / 9);
  const suspectFaces = SOLVER_FACES.filter((_, f) => faceError[f] > POOR_FIT);
  const poor = suspectFaces.length > 0 || autoRepairs.length > 6;

  const white = faceSamplesMap[photoSource[PHOTO_FACES.find((f) => centerMapping[f] === 'W')]][4].lab;
  return {
    cube: new CubeState(stickers),
    confidences,
    lowConfidenceIndices,
    centroids: Object.fromEntries(res.centroids.map((c, i) => [codeOf(i), c])),
    centerMapping,
    whiteShift: [white[1], white[2]],
    autoRepairs,
    photoSource,
    rotations: Object.fromEntries(SOLVER_FACES.map((f, i) => [f, res.rotations[i]])),
    mirrored,
    quality: poor ? 'poor' : 'good',
    suspectFaces,
  };
}

/**
 * Helper for demo & testing: Render 6 realistic slightly warm-tinted face photos of a scrambled
 * cube onto canvases (simulating real room lighting + exposure variation + subtle specular glare)
 * so the user can test the complete 6-photo post-processing pipeline with 1 click!
 */
export function renderExampleSixFacePhotos(
  cube,
  { width = 420, height = 315, warmCast = true, jitter = false } = {}
) {
  const photos = {};
  const baseRgb = {
    W: [244, 246, 248],
    Y: [246, 214, 34],
    G: [30, 172, 74],
    B: [30, 92, 216],
    R: [215, 42, 42],
    O: [242, 122, 26],
  };

  // Slight per-face auto-exposure multipliers (simulating webcam auto-exposure!)
  const faceExp = { F: 0.96, R: 1.03, B: 1.06, L: 0.98, U: 0.88, D: 0.92 };
  const jitterPresets = {
    F: { cx: 0.45, cy: 0.54, size: 0.48, deg: -6 },
    R: { cx: 0.56, cy: 0.47, size: 0.60, deg: 7 },
    B: { cx: 0.47, cy: 0.45, size: 0.52, deg: -4 },
    L: { cx: 0.55, cy: 0.55, size: 0.58, deg: 5 },
    U: { cx: 0.48, cy: 0.53, size: 0.50, deg: -8 },
    D: { cx: 0.53, cy: 0.46, size: 0.56, deg: 6 },
  };

  for (const face of PHOTO_FACES) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');

    // Warm indoor studio backdrop
    ctx.fillStyle = warmCast ? '#25211d' : '#1e293b';
    ctx.fillRect(0, 0, width, height);

    const jp = jitter ? jitterPresets[face] : { cx: 0.5, cy: 0.5, size: 0.54, deg: 0 };
    const side = Math.min(width, height) * jp.size;
    const cell = side / 3;

    ctx.save();
    ctx.translate(width * jp.cx, height * jp.cy);
    ctx.rotate((jp.deg * Math.PI) / 180);

    const x0 = -side * 0.5;
    const y0 = -side * 0.5;

    // Cube plastic body
    ctx.fillStyle = '#111827';
    ctx.beginPath();
    ctx.roundRect(x0 - 8, y0 - 8, side + 16, side + 16, 12);
    ctx.fill();

    const stickers = cube.getFace(face);
    const exp = faceExp[face] || 1.0;

    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const code = stickers[r * 3 + c];
        const rgb = baseRgb[code] || [128, 128, 128];
        // Apply warm tungsten lighting cast (boost red/green, dampen blue) + exposure variation
        const cr = Math.min(255, Math.round(rgb[0] * exp * (warmCast ? 1.05 : 1.0)));
        const cg = Math.min(255, Math.round(rgb[1] * exp * (warmCast ? 0.98 : 1.0)));
        const cb = Math.min(255, Math.round(rgb[2] * exp * (warmCast ? 0.80 : 1.0)));

        const sx = x0 + c * cell + 5;
        const sy = y0 + r * cell + 5;
        const sw = cell - 10;
        ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
        ctx.beginPath();
        ctx.roundRect(sx, sy, sw, sw, 8);
        ctx.fill();

        // Subtle overhead specular glare patch on corner of sticker (tests glare rejection!)
        if (warmCast) {
          const grad = ctx.createRadialGradient(sx + sw * 0.25, sy + sw * 0.25, 1, sx + sw * 0.25, sy + sw * 0.25, sw * 0.4);
          grad.addColorStop(0, 'rgba(255,255,255,0.34)');
          grad.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = grad;
          ctx.fillRect(sx, sy, sw, sw);
        }
      }
    }

    ctx.restore();
    photos[face] = canvas;
  }

  return photos;
}
