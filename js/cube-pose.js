/**
 * cube-pose.js — Finds a cube held at any angle and reads every side that is visible.
 *
 *  1. Flat regions of the image become sticker candidates (a region covering two equal stickers,
 *     common on cubes without black borders, is split).
 *  2. Triples of neighbouring candidates suggest a 3x3 lattice, however slanted.
 *  3. Each good lattice is turned into a 3D cube pose, which is then refined against the image using
 *     all visible sides at once: edges should fall between stickers, not inside them.
 *
 * Pure functions of ImageData.
 */

import { boxBlur3, fitAffine, gradientMap } from './grid-detector.js';

// Side axes in camera coordinates (x right, y down, z away from the camera) for a cube seen from
// the front: [outward normal, direction of increasing column, direction of increasing row]
export const FACE_AXES = {
  U: [[0, -1, 0], [1, 0, 0], [0, 0, -1]],
  R: [[1, 0, 0], [0, 0, 1], [0, 1, 0]],
  F: [[0, 0, -1], [1, 0, 0], [0, 1, 0]],
  D: [[0, 1, 0], [1, 0, 0], [0, 0, 1]],
  L: [[-1, 0, 0], [0, 0, -1], [0, 1, 0]],
  B: [[0, 0, 1], [-1, 0, 0], [0, 1, 0]],
};
const FACE_NAMES = Object.keys(FACE_AXES);

// Focal length / longest image side: a webcam, and a phone's video or a cropped picture
const LENSES = [0.85, 1.7];
const LONG_LENS_LATTICES = 12; // lattices also tried with the longer lens
const EDGE_THRESHOLDS = [10, 18, 32];
const MIN_FACING = 0.24; // cosine of the steepest angle at which a side is still read
const MIN_SCORE = 0.3;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => {
  const l = Math.hypot(...a);
  return a.map((v) => v / l);
};
const apply = (M, v) => [dot(M[0], v), dot(M[1], v), dot(M[2], v)];

/** Rotation matrix for a small rotation vector applied after M. */
function turnBy(M, w) {
  const a = Math.hypot(...w);
  if (a < 1e-9) return M;
  const k = w.map((v) => v / a);
  const c = Math.cos(a);
  const s = Math.sin(a);
  const rot = (v) => {
    const kv = cross(k, v);
    const d = dot(k, v) * (1 - c);
    return [0, 1, 2].map((i) => v[i] * c + kv[i] * s + k[i] * d);
  };
  const cols = [0, 1, 2].map((j) => rot([M[0][j], M[1][j], M[2][j]]));
  return [0, 1, 2].map((i) => cols.map((col) => col[i]));
}

const moved = (pose, d) => ({ R: turnBy(pose.R, d.slice(0, 3)), t: pose.t.map((v, i) => v + d[3 + i]), lens: pose.lens });

/** Pixel position of a point on a side; a and b run from -0.5 to 0.5 along columns and rows. */
function projector(pose, axes, w, h) {
  const [n, r, d] = axes.map((v) => apply(pose.R, v));
  const f = pose.lens * Math.max(w, h);
  return (a, b) => {
    const z = pose.t[2] + n[2] * 0.5 + r[2] * a + d[2] * b;
    return [
      w / 2 + (f * (pose.t[0] + n[0] * 0.5 + r[0] * a + d[0] * b)) / z,
      h / 2 + (f * (pose.t[1] + n[1] * 0.5 + r[1] * a + d[1] * b)) / z,
    ];
  };
}

/** Cosine between a side's normal and the direction to the camera; positive when visible. */
function facing(pose, axes) {
  const n = apply(pose.R, axes[0]);
  const p = [0, 1, 2].map((i) => -(pose.t[i] + n[i] * 0.5));
  return dot(n, p) / Math.hypot(...p);
}

/** Solid, roughly quadrilateral flat regions: { x, y, area }. */
function findPatches(planes, grad, w, h, threshold, out) {
  const n = w * h;
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  const minArea = (Math.min(w, h) * 0.022) ** 2;
  const maxArea = (Math.min(w, h) * 0.3) ** 2;
  const [R, G, B] = planes;
  const push = (b) => {
    const dup = out.find((o) => Math.hypot(o.x - b.x, o.y - b.y) < 0.25 * Math.sqrt(Math.min(o.area, b.area)) && Math.max(o.area, b.area) < 2.5 * Math.min(o.area, b.area));
    if (!dup) out.push(b);
    else if (b.area > dup.area) Object.assign(dup, b);
  };
  for (let s = 0; s < n; s++) {
    if (seen[s] || grad[s] >= threshold) continue;
    let sp = 0;
    stack[sp++] = s;
    seen[s] = 1;
    let area = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, top = 0;
    while (sp > 0) {
      const i = stack[--sp];
      const y = (i / w) | 0;
      const x = i - y * w;
      area++;
      sx += x; sy += y;
      sxx += x * x; syy += y * y; sxy += x * y;
      top += Math.max(R[i], G[i], B[i]);
      if (!seen[i - 1] && grad[i - 1] < threshold) { seen[i - 1] = 1; stack[sp++] = i - 1; }
      if (!seen[i + 1] && grad[i + 1] < threshold) { seen[i + 1] = 1; stack[sp++] = i + 1; }
      if (!seen[i - w] && grad[i - w] < threshold) { seen[i - w] = 1; stack[sp++] = i - w; }
      if (!seen[i + w] && grad[i + w] < threshold) { seen[i + w] = 1; stack[sp++] = i + w; }
    }
    if (area < minArea || area > maxArea || top / area < 45) continue; // stickers are never black
    const mx = sx / area;
    const my = sy / area;
    const vx = sxx / area - mx * mx;
    const vy = syy / area - my * my;
    const vxy = sxy / area - mx * my;
    const det = vx * vy - vxy * vxy;
    if ((area * area) / (144 * det) < 0.66) continue; // ragged or hollow
    const half = (vx + vy) / 2;
    const disc = Math.sqrt(Math.max(0, half * half - det));
    const ratio = (half + disc) / Math.max(1e-6, half - disc);
    if (ratio > 14) continue;
    push({ x: mx, y: my, area });
    if (ratio > 2.6) {
      // Possibly two equal stickers without a visible seam
      const ang = Math.atan2(half + disc - vx, vxy || 1e-9);
      const q = Math.sqrt(12 * (half + disc)) / 4;
      for (const k of [-q, q]) push({ x: mx + Math.cos(ang) * k, y: my + Math.sin(ang) * k, area: area / 2 });
    }
  }
}

/** Slanted 3x3 lattices supported by the patches, best first: { cells: [{u,v,x,y}], u, v }. */
function findLattices(patches) {
  const found = [];
  const match = (at, cellArea) => {
    const tol = 0.24 * Math.sqrt(cellArea);
    const cells = [];
    let err = 0;
    for (let k = 0; k < 9; k++) {
      const u = (k % 3) - 1;
      const v = ((k / 3) | 0) - 1;
      const [px, py] = at(u, v);
      let best = null;
      let bd = tol;
      for (const p of patches) {
        const dx = Math.abs(p.x - px);
        if (dx >= bd || p.area > cellArea * 1.15 || p.area < cellArea * 0.3) continue;
        const d = Math.hypot(dx, p.y - py);
        if (d < bd) { bd = d; best = p; }
      }
      if (best) { cells.push({ u, v, x: best.x, y: best.y }); err += bd / tol; }
    }
    return { cells, score: cells.length - err * 0.35 };
  };
  for (const a of patches) {
    const reach = 3 * Math.sqrt(a.area);
    const near = patches.filter((b) => b !== a && Math.hypot(b.x - a.x, b.y - a.y) < reach && b.area < 2.2 * a.area && a.area < 2.2 * b.area);
    // A neighbour may also be two cells away: touching stickers of one colour leave gaps in the grid
    const steps = near.flatMap((b) => [
      { b, dx: b.x - a.x, dy: b.y - a.y, gap: 0 },
      { b, dx: (b.x - a.x) / 2, dy: (b.y - a.y) / 2, gap: 1 },
    ]);
    for (const { b, dx: ux, dy: uy, gap } of steps) {
      if (ux <= 0 || Math.abs(uy) > ux * 1.8) continue;
      for (const { b: c, dx: vx, dy: vy, gap: gap2 } of steps) {
        if (gap && gap2) continue;
        const cell = ux * vy - uy * vx;
        const mean = (a.area + b.area + c.area) / 3;
        if (cell < mean * 0.95 || cell > mean * 2.4) continue;
        if (cell < 0.4 * Math.hypot(ux, uy) * Math.hypot(vx, vy)) continue;
        for (let k = 0; k < 9; k++) {
          const cu = (k % 3) - 1;
          const cv = ((k / 3) | 0) - 1;
          const ox = a.x - cu * ux - cv * vx;
          const oy = a.y - cu * uy - cv * vy;
          const first = match((u, v) => [ox + u * ux + v * vx, oy + u * uy + v * vy], cell);
          if (first.cells.length < 4) continue;
          const fit = fitAffine(first.cells);
          if (!fit) continue;
          const { X, Y } = fit;
          const area = X[1] * Y[2] - X[2] * Y[1];
          if (area < cell * 0.6) continue;
          const m = match((u, v) => [X[0] + X[1] * u + X[2] * v, Y[0] + Y[1] * u + Y[2] * v], area);
          if (m.cells.length < 4) continue;
          const lat = { ...m, x: X[0], y: Y[0], u: [X[1], Y[1]], v: [X[2], Y[2]], cell: area };
          const size = Math.sqrt(area);
          const twin = found.findIndex((o) => Math.hypot(o.x - lat.x, o.y - lat.y) < 0.3 * size && Math.hypot(o.u[0] - lat.u[0], o.u[1] - lat.u[1]) < 0.3 * size && Math.hypot(o.v[0] - lat.v[0], o.v[1] - lat.v[1]) < 0.3 * size);
          if (twin < 0) found.push(lat);
          else if (lat.score > found[twin].score) found[twin] = lat;
        }
      }
    }
  }
  return found.sort((p, q) => q.score - p.score);
}

/** The two cube poses whose front side looks like this lattice (the tilt direction is ambiguous). */
function posesFromLattice({ x, y, u, v }, lens, w, h) {
  const f = lens * Math.max(w, h);
  const U = u.map((c) => c * 3);
  const V = v.map((c) => c * 3);
  // Find depth components a, b that make (U, a) and (V, b) equally long and perpendicular
  const diff = dot([...V, 0], [...V, 0]) - dot([...U, 0], [...U, 0]);
  const prod = -(U[0] * V[0] + U[1] * V[1]);
  const a2 = (diff + Math.sqrt(diff * diff + 4 * prod * prod)) / 2;
  const a = Math.sqrt(Math.max(0, a2));
  const b = a > 1e-6 ? prod / a : Math.sqrt(Math.max(0, -diff));
  return [1, -1].map((sign) => {
    const r1 = [U[0], U[1], sign * a];
    const scale = Math.hypot(...r1);
    const c1 = norm(r1);
    const c2 = norm([V[0], V[1], sign * b]);
    const c3 = norm(cross(c1, c2));
    const R = [0, 1, 2].map((i) => [c1[i], c2[i], c3[i]]);
    const z = f / scale;
    const front = [((x - w / 2) * z) / f, ((y - h / 2) * z) / f, z];
    return { R, t: front.map((p, i) => p + c3[i] * 0.5), lens };
  });
}

function solve6(A, b) {
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < 6; c++) {
    let p = c;
    for (let r = c + 1; r < 6; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) return null;
    for (let r = 0; r < 6; r++) {
      if (r === c) continue;
      const k = M[r][c] / M[c][c];
      for (let j = c; j < 7; j++) M[r][j] -= k * M[c][j];
    }
  }
  return M.map((r, i) => r[6] / r[i]);
}

/** Least-squares pose for the matched sticker centres of the front side. */
function fitToCells(pose, cells, w, h) {
  const residuals = (p) => {
    const at = projector(p, FACE_AXES.F, w, h);
    return cells.flatMap((c) => {
      const [px, py] = at(c.u / 3, c.v / 3);
      return [px - c.x, py - c.y];
    });
  };
  for (let it = 0; it < 6; it++) {
    const r0 = residuals(pose);
    const J = [0, 1, 2, 3, 4, 5].map((k) => {
      const d = [0, 0, 0, 0, 0, 0];
      d[k] = 1e-4;
      return residuals(moved(pose, d)).map((v, i) => (v - r0[i]) / 1e-4);
    });
    const A = J.map((ji, i) => J.map((jj) => ji.reduce((s, v, k) => s + v * jj[k], 0)).map((v, j) => (i === j ? v * 1.02 + 1e-3 : v)));
    const step = solve6(A, J.map((ji) => -ji.reduce((s, v, k) => s + v * r0[k], 0)));
    if (!step) break;
    pose = moved(pose, step);
    if (Math.hypot(...step) < 1e-4) break;
  }
  return pose;
}

// Sample points of a side, in side coordinates: between stickers and well inside them
const BORDER = [];
const INSIDE = [];
for (let i = 0; i < 4; i++) {
  for (let j = 0; j < 3; j++) {
    for (const s of [0.25, 0.5, 0.75]) {
      const line = -0.5 + i / 3;
      const along = -0.5 + (j + s) / 3;
      BORDER.push([line, along], [along, line]);
    }
  }
}
for (let k = 0; k < 9; k++) {
  for (const dx of [-0.085, 0, 0.085]) for (const dy of [-0.085, 0, 0.085]) INSIDE.push([((k % 3) - 1) / 3 + dx, (((k / 3) | 0) - 1) / 3 + dy]);
}

/** How well the image agrees with a pose; about 0 for clutter, up to 1. */
function poseScore(pose, edge, w, h) {
  if (!(pose.t[2] > 1)) return -1;
  let total = 0;
  let weight = 0;
  for (const name of FACE_NAMES) {
    const cos = facing(pose, FACE_AXES[name]);
    if (cos < 0.12) continue;
    const at = projector(pose, FACE_AXES[name], w, h);
    const mean = (pts) => {
      let s = 0;
      for (const [a, b] of pts) {
        const [x, y] = at(a, b);
        const xi = Math.round(x);
        const yi = Math.round(y);
        s += xi < 0 || yi < 0 || xi >= w || yi >= h ? 0.3 : edge[yi * w + xi];
      }
      return s / pts.length;
    };
    total += cos * (mean(BORDER) - 1.4 * mean(INSIDE));
    weight += cos;
  }
  return weight ? total / weight : -1;
}

function refine(pose, edge, w, h) {
  let best = poseScore(pose, edge, w, h);
  let rot = 0.07;
  let shift = 0.05;
  for (let round = 0; round < 7; round++) {
    let improved = false;
    for (let k = 0; k < 6; k++) {
      for (const sign of [1, -1]) {
        const d = [0, 0, 0, 0, 0, 0];
        d[k] = sign * (k < 3 ? rot : k < 5 ? shift : shift * 4);
        const next = moved(pose, d);
        const s = poseScore(next, edge, w, h);
        if (s > best) {
          best = s;
          pose = next;
          improved = true;
          break;
        }
      }
    }
    if (!improved || round > 2) {
      rot *= 0.6;
      shift *= 0.6;
    }
  }
  return { pose, score: best };
}

/**
 * How much each pixel looks like the gap between stickers, 0..1: a colour edge (widened by a pixel,
 * so that nearly right poses are rewarded too) or black plastic.
 */
function edgeStrength([R, G, B], grad, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      out[i] = Math.min(48, Math.max(grad[i], 0.8 * grad[i - 1], 0.8 * grad[i + 1], 0.8 * grad[i - w], 0.8 * grad[i + w])) / 48;
      if (out[i] < 0.8 && R[i] < 50 && G[i] < 50 && B[i] < 50) out[i] = 0.8;
    }
  }
  return out;
}

/** Robust colour of each sticker of a side: { rgb, spread }, spread being high under glare or a finger. */
function sampleSide(image, at) {
  const { width: w, height: h, data } = image;
  return Array.from({ length: 9 }, (_, k) => {
    const px = [];
    for (let i = -3; i <= 3; i++) {
      for (let j = -3; j <= 3; j++) {
        const [x, y] = at(((k % 3) - 1) / 3 + i * 0.027, (((k / 3) | 0) - 1) / 3 + j * 0.027);
        const xi = Math.round(x);
        const yi = Math.round(y);
        if (xi < 0 || yi < 0 || xi >= w || yi >= h) continue;
        const o = (yi * w + xi) * 4;
        px.push([data[o], data[o + 1], data[o + 2]]);
      }
    }
    if (px.length < 12) return null; // outside the picture
    const luma = (c) => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
    px.sort((a, b) => luma(a) - luma(b));
    const mid = px.slice(Math.floor(px.length * 0.2), Math.ceil(px.length * 0.8));
    const chan = [0, 1, 2].map((c) => mid.map((p) => p[c]).sort((a, b) => a - b));
    const n = mid.length;
    return {
      rgb: chan.map((c) => c[n >> 1]),
      spread: chan.reduce((s, c) => s + c[Math.floor(n * 0.9)] - c[Math.floor(n * 0.1)], 0),
    };
  });
}

/** Shrink an image by averaging, for detection. */
function shrink(image, maxSide) {
  const k = Math.max(image.width, image.height) / maxSide;
  if (k <= 1.05) return image;
  const w = Math.round(image.width / k);
  const h = Math.round(image.height / k);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * k);
    const y1 = Math.min(image.height, Math.max(y0 + 1, Math.floor((y + 1) * k)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * k);
      const x1 = Math.min(image.width, Math.max(x0 + 1, Math.floor((x + 1) * k)));
      let r = 0, g = 0, b = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let i = (yy * image.width + x0) * 4, xx = x0; xx < x1; xx++, i += 4) {
          r += image.data[i]; g += image.data[i + 1]; b += image.data[i + 2];
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (y * w + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * Find the cube in a photo and read the colours of its visible sides.
 * @returns null when no cube can be made out, otherwise
 *   { score, faces: { F: { facing, corners: [{x,y}] x4, centers: [{x,y}] x9, stickers: [{rgb,spread}|null] x9 }, ... } }
 *   Sides are named as if the cube were seen from the front: F is the side the search started from,
 *   the others follow from it. Positions are fractions of the image width/height.
 */
export function readCube(image, lenses = LENSES) {
  const small = shrink(image, 640);
  const { width: w, height: h } = small;
  const planes = boxBlur3(small.data, w, h);
  const grad = gradientMap(planes, w, h);
  const patches = [];
  for (const t of EDGE_THRESHOLDS) findPatches(planes, grad, w, h, t, patches);
  const lattices = findLattices(patches);
  const edge = edgeStrength(planes, grad, w, h);

  const tries = [];
  lattices.slice(0, 40).forEach((lat, n) => {
    for (const lens of n < LONG_LENS_LATTICES ? lenses : lenses.slice(0, 1)) {
      for (const start of posesFromLattice(lat, lens, w, h)) {
        const pose = fitToCells(start, lat.cells, w, h);
        if (!pose.t.every(Number.isFinite)) continue;
        tries.push({ pose, score: poseScore(pose, edge, w, h) + lat.score * 0.02 });
      }
    }
  });
  tries.sort((a, b) => b.score - a.score);
  let best = null;
  for (const t of tries.slice(0, 10)) {
    const r = refine(t.pose, edge, w, h);
    if (!best || r.score > best.score) best = r;
  }
  if (!best || best.score < MIN_SCORE) return null;

  const faces = {};
  for (const name of FACE_NAMES) {
    const cos = facing(best.pose, FACE_AXES[name]);
    if (cos < MIN_FACING) continue;
    const at = projector(best.pose, FACE_AXES[name], image.width, image.height);
    const rel = (a, b) => {
      const [x, y] = at(a, b);
      return { x: x / image.width, y: y / image.height };
    };
    faces[name] = {
      facing: cos,
      centers: Array.from({ length: 9 }, (_, k) => rel(((k % 3) - 1) / 3, (((k / 3) | 0) - 1) / 3)),
      corners: [rel(-0.5, -0.5), rel(0.5, -0.5), rel(0.5, 0.5), rel(-0.5, 0.5)],
      stickers: sampleSide(image, at),
    };
  }
  return { score: best.score, faces };
}

const CLOSE_UP = 1 / 3; // size of the close-up, as a share of the picture's height
const GOOD_SCORE = 0.6; // clear enough not to need a second look

/** Middle of the area where vivid colours are packed most densely: where a small cube would be. */
function findVividArea({ width: w, height: h, data }, size) {
  const step = 8;
  const gw = (w / step) | 0;
  const gh = (h / step) | 0;
  const sums = new Float32Array((gw + 1) * (gh + 1)); // summed-area table of vivid pixels
  for (let y = 0; y < gh; y++) {
    let row = 0;
    for (let x = 0; x < gw; x++) {
      for (let j = 1; j < step; j += 3) {
        for (let i = 1; i < step; i += 3) {
          const o = ((y * step + j) * w + x * step + i) * 4;
          const hi = Math.max(data[o], data[o + 1], data[o + 2]);
          const lo = Math.min(data[o], data[o + 1], data[o + 2]);
          if (hi - lo > 70 && hi - lo > 0.55 * hi) row++;
        }
      }
      sums[(y + 1) * (gw + 1) + x + 1] = sums[y * (gw + 1) + x + 1] + row;
    }
  }
  const n = Math.max(1, Math.round(size / 2 / step)); // the cube fills about half of the close-up
  let best = 0;
  let at = null;
  for (let y = 0; y + n <= gh; y++) {
    for (let x = 0; x + n <= gw; x++) {
      const v = sums[(y + n) * (gw + 1) + x + n] - sums[y * (gw + 1) + x + n] - sums[(y + n) * (gw + 1) + x] + sums[y * (gw + 1) + x];
      if (v > best) {
        best = v;
        at = { x: (x + n / 2) * step, y: (y + n / 2) * step };
      }
    }
  }
  return at;
}

/** Like readCube(), with a second, full-resolution look at the most colourful area for small cubes. */
export function readCubeCloseUp(image) {
  const whole = readCube(image);
  if (whole?.score >= GOOD_SCORE) return whole;
  const { width, height, data } = image;
  const size = Math.round(height * CLOSE_UP);
  const at = findVividArea(image, size);
  if (!at) return whole;
  const x0 = Math.max(0, Math.min(width - size, Math.round(at.x - size / 2)));
  const y0 = Math.max(0, Math.min(height - size, Math.round(at.y - size / 2)));
  const crop = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    const from = ((y0 + y) * width + x0) * 4;
    crop.set(data.subarray(from, from + size * 4), y * size * 4);
  }
  const close = readCube({ width: size, height: size, data: crop }, [(LENSES[0] * Math.max(width, height)) / size]);
  if (!close || close.score <= (whole?.score ?? 0)) return whole;
  const place = (p) => ({ x: (x0 + p.x * size) / width, y: (y0 + p.y * size) / height });
  for (const face of Object.values(close.faces)) {
    face.centers = face.centers.map(place);
    face.corners = face.corners.map(place);
  }
  return close;
}
