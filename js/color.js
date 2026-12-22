/**
 * color.js — Perceptual CIELAB Color Classification, Calibration & Hand Occlusion Detection
 */

export const DEFAULT_RGB_PALETTE = {
  W: [242, 245, 248], // White
  Y: [245, 210, 35],  // Yellow
  G: [28, 175, 78],   // Green
  B: [28, 92, 220],   // Blue
  R: [220, 42, 42],   // Red
  O: [242, 122, 24],  // Orange
};

/**
 * Convert sRGB (0..255) to CIE L*a*b* (D65 illuminant)
 */
export function rgbToLab(r, g, b) {
  let sr = r / 255;
  let sg = g / 255;
  let sb = b / 255;

  sr = sr > 0.04045 ? Math.pow((sr + 0.055) / 1.055, 2.4) : sr / 12.92;
  sg = sg > 0.04045 ? Math.pow((sg + 0.055) / 1.055, 2.4) : sg / 12.92;
  sb = sb > 0.04045 ? Math.pow((sb + 0.055) / 1.055, 2.4) : sb / 12.92;

  // Observer = 2 deg, Illuminant = D65
  let x = (sr * 0.4124564 + sg * 0.3575761 + sb * 0.1804375) / 0.95047;
  let y = (sr * 0.2126729 + sg * 0.7151522 + sb * 0.0721750) / 1.00000;
  let z = (sr * 0.0193339 + sg * 0.1191920 + sb * 0.9503041) / 1.08883;

  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);

  return [
    116 * fy - 16,
    500 * (fx - fy),
    200 * (fy - fz),
  ];
}

export function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 1e-5) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (max === gn) h = ((bn - rn) / d + 2) * 60;
    else h = ((rn - gn) / d + 4) * 60;
  }
  const s = max === 0 ? 0 : d / max;
  const v = max;
  return [h, s, v];
}

export function deltaE(lab1, lab2) {
  const dL = lab1[0] - lab2[0];
  const da = lab1[1] - lab2[1];
  const db = lab1[2] - lab2[2];
  return Math.sqrt(dL * dL + da * da + db * db);
}

/**
 * ColorClassifier supports default standard cube colors and per-room live calibration.
 */
export class ColorClassifier {
  constructor(customRgbPalette = null) {
    this.rgbPalette = {};
    this.labPalette = {};
    this.calibrated = false;
    this.setPalette(customRgbPalette || DEFAULT_RGB_PALETTE, Boolean(customRgbPalette));
  }

  setPalette(rgbMap, isCalibrated = true) {
    for (const key of ['W', 'Y', 'G', 'B', 'R', 'O']) {
      const rgb = rgbMap[key] || DEFAULT_RGB_PALETTE[key];
      this.rgbPalette[key] = [...rgb];
      this.labPalette[key] = rgbToLab(rgb[0], rgb[1], rgb[2]);
    }
    this.calibrated = isCalibrated;
  }

  setColorSample(code, rgb) {
    this.rgbPalette[code] = [...rgb];
    this.labPalette[code] = rgbToLab(rgb[0], rgb[1], rgb[2]);
    this.calibrated = true;
  }

  reset() {
    this.setPalette(DEFAULT_RGB_PALETTE, false);
  }

  /**
   * Classify an RGB triplet into one of ['W','Y','G','B','R','O','X'].
   * Returns { color, confidence (0..1), dist, isDark, isSkinLike }
   */
  classify(r, g, b) {
    const [h, s, v] = rgbToHsv(r, g, b);
    const lab = rgbToLab(r, g, b);

    // Very dark pixel -> likely black plastic cube border or shadow
    const isDark = v < 0.17;

    // Rough skin-tone heuristic (low-medium saturation warm beige/tan, distinct from vivid orange/red stickers)
    const isSkinLike =
      !isDark &&
      h >= 6 && h <= 36 &&
      s >= 0.16 && s <= 0.56 &&
      v >= 0.32 && v <= 0.88 &&
      r > g && g > b && (r - b) > 18 && (r - b) < 115;

    let bestColor = 'X';
    let bestDist = Infinity;
    let secondDist = Infinity;

    for (const [code, refLab] of Object.entries(this.labPalette)) {
      // Weight chromaticity (a*, b*) slightly more than L* so shadows/highlights affect hue less
      const dL = (lab[0] - refLab[0]) * 0.65;
      const da = lab[1] - refLab[1];
      const db = lab[2] - refLab[2];
      const d = Math.sqrt(dL * dL + da * da + db * db);
      if (d < bestDist) {
        secondDist = bestDist;
        bestDist = d;
        bestColor = code;
      } else if (d < secondDist) {
        secondDist = d;
      }
    }

    // Disambiguate white vs yellow in warm lighting when uncalibrated
    if (!this.calibrated && bestColor === 'Y' && s < 0.22 && v > 0.62) {
      bestColor = 'W';
    }

    if (isDark || bestDist > 68) {
      return {
        color: 'X',
        confidence: 0.05,
        dist: bestDist,
        isDark,
        isSkinLike,
      };
    }

    // Confidence combines absolute closeness and separation margin to 2nd closest color
    const closeness = Math.max(0, 1 - bestDist / 65);
    const margin = Math.min(1, (secondDist - bestDist) / 28);
    let confidence = Math.max(0.05, Math.min(1, 0.55 * closeness + 0.45 * margin));
    if (isSkinLike && (bestColor === 'O' || bestColor === 'R' || bestColor === 'W')) {
      confidence *= 0.55;
    }

    return {
      color: bestColor,
      confidence,
      dist: bestDist,
      isDark,
      isSkinLike,
    };
  }
}

/**
 * Sample median/trimmed-mean RGB from a circular/square patch in ImageData.
 * Trimming top/bottom brightness removes specular glare and black plastic edge bleed!
 */
export function samplePatchRgb(imageData, cx, cy, radius) {
  const { width, height, data } = imageData;
  const rInt = Math.max(1, Math.round(radius));
  const x0 = Math.max(0, Math.round(cx) - rInt);
  const x1 = Math.min(width - 1, Math.round(cx) + rInt);
  const y0 = Math.max(0, Math.round(cy) - rInt);
  const y1 = Math.min(height - 1, Math.round(cy) + rInt);

  const samples = [];
  const step = rInt > 6 ? 2 : 1;
  for (let y = y0; y <= y1; y += step) {
    for (let x = x0; x <= x1; x += step) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      samples.push([luma, r, g, b]);
    }
  }
  if (samples.length === 0) return [0, 0, 0];

  // Sort by luminance and average the middle 50% (rejecting glare & dark borders)
  samples.sort((a, b) => a[0] - b[0]);
  const lo = Math.floor(samples.length * 0.25);
  const hi = Math.max(lo + 1, Math.ceil(samples.length * 0.75));
  let sr = 0, sg = 0, sb = 0;
  for (let i = lo; i < hi; i++) {
    sr += samples[i][1];
    sg += samples[i][2];
    sb += samples[i][3];
  }
  const n = hi - lo;
  return [Math.round(sr / n), Math.round(sg / n), Math.round(sb / n)];
}
