/**
 * grid-detector.js — Finds the 3x3 sticker grid by locating the stickers themselves.
 *
 *  1. Flat (low-gradient) regions are extracted at several edge thresholds.
 *  2. Regions that are solid and roughly square become sticker candidates.
 *  3. A 3x3 lattice is fitted through the candidates; cells whose sticker was missed (glare, logo,
 *     finger) are filled in from the lattice.
 *
 * Pure function of ImageData, fast enough to run on live camera frames.
 */

const EDGE_THRESHOLDS = [12, 22, 38];

export function boxBlur3(data, w, h) {
  const n = w * h;
  const out = [new Uint8Array(n), new Uint8Array(n), new Uint8Array(n)];
  const row = new Uint16Array(n);
  for (let ch = 0; ch < 3; ch++) {
    const dst = out[ch];
    for (let y = 0; y < h; y++) {
      const o = y * w;
      for (let x = 0; x < w; x++) {
        const l = x > 0 ? x - 1 : 0;
        const r = x < w - 1 ? x + 1 : x;
        row[o + x] = data[(o + l) * 4 + ch] + data[(o + x) * 4 + ch] + data[(o + r) * 4 + ch];
      }
    }
    for (let y = 0; y < h; y++) {
      const o = y * w;
      const u = y > 0 ? o - w : o;
      const d = y < h - 1 ? o + w : o;
      for (let x = 0; x < w; x++) dst[o + x] = (row[u + x] + row[o + x] + row[d + x]) / 9;
    }
  }
  return out;
}

export function gradientMap([R, G, B], w, h) {
  const grad = new Uint8Array(w * h).fill(255); // image border counts as an edge
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      let m = Math.abs(R[i + 1] - R[i - 1]);
      let g = Math.abs(R[i + w] - R[i - w]);
      if (g > m) m = g;
      g = Math.abs(G[i + 1] - G[i - 1]);
      if (g > m) m = g;
      g = Math.abs(G[i + w] - G[i - w]);
      if (g > m) m = g;
      g = Math.abs(B[i + 1] - B[i - 1]);
      if (g > m) m = g;
      g = Math.abs(B[i + w] - B[i - w]);
      if (g > m) m = g;
      grad[i] = m;
    }
  }
  return grad;
}

/** Connected flat regions that look like a solid square, as { x, y, side }. */
function findSquareBlobs(planes, grad, w, h, threshold, out) {
  const n = w * h;
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  const minDim = Math.min(w, h);
  const minArea = (minDim * 0.045) ** 2;
  const maxArea = (minDim * 0.34) ** 2;
  const [R, G, B] = planes;

  for (let s = 0; s < n; s++) {
    if (seen[s] || grad[s] >= threshold) continue;
    let sp = 0;
    stack[sp++] = s;
    seen[s] = 1;
    let area = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, luma = 0;
    while (sp > 0) {
      const i = stack[--sp];
      const y = (i / w) | 0;
      const x = i - y * w;
      area++;
      sx += x; sy += y;
      sxx += x * x; syy += y * y; sxy += x * y;
      luma += R[i] * 0.3 + G[i] * 0.59 + B[i] * 0.11;
      // The image border has gradient 255, so neighbours never leave the image
      if (!seen[i - 1] && grad[i - 1] < threshold) { seen[i - 1] = 1; stack[sp++] = i - 1; }
      if (!seen[i + 1] && grad[i + 1] < threshold) { seen[i + 1] = 1; stack[sp++] = i + 1; }
      if (!seen[i - w] && grad[i - w] < threshold) { seen[i - w] = 1; stack[sp++] = i - w; }
      if (!seen[i + w] && grad[i + w] < threshold) { seen[i + w] = 1; stack[sp++] = i + w; }
    }
    if (area < minArea || area > maxArea) continue;
    if (luma / area < 22) continue; // black plastic
    const mx = sx / area;
    const my = sy / area;
    const vx = sxx / area - mx * mx;
    const vy = syy / area - my * my;
    const vxy = sxy / area - mx * my;
    const det = vx * vy - vxy * vxy;
    const half = (vx + vy) / 2;
    const disc = Math.sqrt(Math.max(0, half * half - det));
    if (half + disc > 2.6 * (half - disc)) continue; // elongated
    // A filled rectangle has area^2 == 144 * det(covariance); ragged or hollow shapes score lower
    if ((area * area) / (144 * det) < 0.7) continue;

    const blob = { x: mx, y: my, side: Math.sqrt(area) };
    const dup = out.find((b) => Math.hypot(b.x - mx, b.y - my) < 0.25 * Math.min(b.side, blob.side) && Math.max(b.side, blob.side) < 1.5 * Math.min(b.side, blob.side));
    if (!dup) out.push(blob);
    else if (blob.side > dup.side) Object.assign(dup, blob);
  }
}

/** Least-squares affine map from (col-1, row-1) to pixels. */
export function fitAffine(cells) {
  let n = 0, su = 0, sv = 0, suu = 0, svv = 0, suv = 0;
  const tx = [0, 0, 0];
  const ty = [0, 0, 0];
  for (const { u, v, x, y } of cells) {
    n++; su += u; sv += v; suu += u * u; svv += v * v; suv += u * v;
    tx[0] += x; tx[1] += x * u; tx[2] += x * v;
    ty[0] += y; ty[1] += y * u; ty[2] += y * v;
  }
  const a = n, b = su, c = sv, d = suu, e = suv, f = svv;
  const det = a * (d * f - e * e) - b * (b * f - e * c) + c * (b * e - d * c);
  if (Math.abs(det) < 1e-6) return null;
  const inv = [
    [d * f - e * e, c * e - b * f, b * e - c * d],
    [c * e - b * f, a * f - c * c, b * c - a * e],
    [b * e - c * d, b * c - a * e, a * d - b * b],
  ];
  const mul = (t) => inv.map((r) => (r[0] * t[0] + r[1] * t[1] + r[2] * t[2]) / det);
  return { X: mul(tx), Y: mul(ty) };
}

function matchCells(blobs, predict, pitch, tol) {
  const cells = [];
  let err = 0;
  for (let k = 0; k < 9; k++) {
    const u = (k % 3) - 1;
    const v = ((k / 3) | 0) - 1;
    const [px, py] = predict(u, v);
    let best = null;
    let bestD = tol * pitch;
    for (const b of blobs) {
      if (b.side < pitch * 0.42 || b.side > pitch * 1.06) continue;
      const d = Math.hypot(b.x - px, b.y - py);
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    if (best) {
      cells.push({ k, u, v, x: best.x, y: best.y, side: best.side });
      err += bestD / pitch;
    }
  }
  return { cells, err };
}

/** Cost of claiming an unmatched cell is a sticker: textured, dark or off-image patches are unlikely. */
function missingCellCost(planes, w, h, x, y, pitch) {
  const r = Math.max(1, Math.round(pitch * 0.2));
  const cx = Math.round(x);
  const cy = Math.round(y);
  if (cx - r < 0 || cy - r < 0 || cx + r >= w || cy + r >= h) return 1.5;
  let n = 0, varSum = 0, mean = 0;
  for (const P of planes) {
    let s = 0, ss = 0;
    n = 0;
    for (let yy = cy - r; yy <= cy + r; yy++) {
      for (let xx = cx - r; xx <= cx + r; xx++) {
        const p = P[yy * w + xx];
        s += p; ss += p * p; n++;
      }
    }
    varSum += ss / n - (s / n) ** 2;
    mean += s / n / 3;
  }
  return Math.min(1, Math.sqrt(varSum) / 60) + (mean < 30 ? 0.6 : 0);
}

/** Best 3x3 lattice through the candidate stickers, or null. */
function fitLattice(blobs, planes, w, h, prior) {
  const minDim = Math.min(w, h);
  let best = null;
  for (let i = 0; i < blobs.length; i++) {
    for (let j = i + 1; j < blobs.length; j++) {
      const a = blobs[i];
      const b = blobs[j];
      const big = Math.max(a.side, b.side);
      if (big > 1.7 * Math.min(a.side, b.side)) continue;
      let ux = b.x - a.x;
      let uy = b.y - a.y;
      const pitch = Math.hypot(ux, uy);
      if (pitch < big * 0.95 || pitch > big * 1.9) continue;
      if (pitch * 3 < minDim * 0.2 || pitch * 3 > minDim * 1.05) continue;
      // Rotate by quarter turns so u points right (within 45 degrees)
      while (!(ux > 0 && Math.abs(uy) <= ux)) [ux, uy] = [-uy, ux];
      for (let k = 0; k < 9; k++) {
        const ox = a.x - ((k % 3) - 1) * ux + (((k / 3) | 0) - 1) * uy;
        const oy = a.y - ((k % 3) - 1) * uy - (((k / 3) | 0) - 1) * ux;
        if (ox < 0 || oy < 0 || ox >= w || oy >= h) continue;
        const first = matchCells(blobs, (u, v) => [ox + u * ux - v * uy, oy + u * uy + v * ux], pitch, 0.32);
        if (first.cells.length < 5 || (best && first.cells.length < best.matched - 1)) continue;
        const fit = fitAffine(first.cells);
        if (!fit) continue;
        const { X, Y } = fit;
        const at = (u, v) => [X[0] + X[1] * u + X[2] * v, Y[0] + Y[1] * u + Y[2] * v];
        const lenU = Math.hypot(X[1], Y[1]);
        const lenV = Math.hypot(X[2], Y[2]);
        const skew = Math.abs(X[1] * X[2] + Y[1] * Y[2]) / (lenU * lenV);
        if (Math.max(lenU, lenV) > 1.35 * Math.min(lenU, lenV) || skew > 0.3) continue;
        const p = (lenU + lenV) / 2;
        const { cells, err } = matchCells(blobs, at, p, 0.22);
        if (cells.length < 5) continue;

        // Stickers on one face all have about the same size
        const sides = cells.map((c) => c.side).sort((m, n) => m - n);
        const med = sides[sides.length >> 1];
        let score = cells.length - err * 0.8;
        for (const c of cells) score -= Math.min(0.5, Math.abs(c.side / med - 1));
        const have = new Set(cells.map((c) => c.k));
        for (let m = 0; m < 9; m++) {
          if (have.has(m)) continue;
          const [px, py] = at((m % 3) - 1, ((m / 3) | 0) - 1);
          score -= missingCellCost(planes, w, h, px, py, p);
        }
        score -= Math.hypot(X[0] / w - prior.cx, Y[0] / h - prior.cy) * 1.2;
        if (!best || score > best.score) best = { score, cells, at, X, Y, p, matched: cells.length };
      }
    }
  }
  return best;
}

/**
 * @returns null when no cube face is visible, otherwise
 *   { cx, cy, size, angle, centers: [{x,y}] x9, matched }
 *   cx/cy/centers are normalised by width/height; size is a fraction of min(width, height).
 */
export function detectStickerGrid(imageData, prior = { cx: 0.5, cy: 0.5 }) {
  const { width: w, height: h, data } = imageData;
  const minDim = Math.min(w, h);
  const planes = boxBlur3(data, w, h);
  const grad = gradientMap(planes, w, h);
  const blobs = [];
  let best = null;
  for (const t of EDGE_THRESHOLDS) {
    findSquareBlobs(planes, grad, w, h, t, blobs);
    best = fitLattice(blobs, planes, w, h, prior);
    if (best && best.matched === 9 && best.score > 8) break; // all 9 stickers fit cleanly
  }

  if (!best) return null;

  const centers = [];
  for (let k = 0; k < 9; k++) {
    const c = best.cells.find((e) => e.k === k);
    const [x, y] = c ? [c.x, c.y] : best.at((k % 3) - 1, ((k / 3) | 0) - 1);
    centers.push({ x: (x + 0.5) / w, y: (y + 0.5) / h });
  }
  const { X, Y } = best;
  return {
    cx: (X[0] + 0.5) / w,
    cy: (Y[0] + 0.5) / h,
    size: (best.p * 3) / minDim,
    angle: Math.atan2(Y[1] - X[2], X[1] + Y[2]),
    centers,
    matched: best.matched,
  };
}
