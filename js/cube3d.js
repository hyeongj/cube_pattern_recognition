/**
 * cube3d.js — Zero-Dependency Interactive 3D Rubik's Cube Renderer & Synthetic Solve Video Generator
 *
 * Uses exact 3D geometry & painter's algorithm on HTML5 Canvas:
 *  - World axes: +X = Right (R), +Y = Up (U), +Z = Front (F)
 *  - Smooth per-layer 3D rotation animations for every Singmaster move (face, slice, wide, whole-cube)
 *  - Orbit controls (pointer drag) + optional directional arrow overlay
 *  - Synthetic Solve Video recorder for instant end-to-end testing of the CV pipeline
 */

import { CubeState, COLOR_HEX, FACE_OFFSET, generateScramble, solveCubeHuman, simplifyMoves } from './cube.js';

// Map each of the 54 sticker indices to its 3D cubie coordinate (cx, cy, cz) in {-1, 0, 1}
// and outward face normal (nx, ny, nz) + tangent vectors (uDir, vDir) for quad construction.
function buildStickerGeometry() {
  const geom = new Array(54);

  // Helper: face grid row r in 0..2, col c in 0..2
  const addFace = (face, normal, rightVec, downVec, centerFn) => {
    const off = FACE_OFFSET[face];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const idx = off + r * 3 + c;
        const [cx, cy, cz] = centerFn(r, c);
        geom[idx] = {
          idx,
          face,
          cubie: [cx, cy, cz],
          normal,
          rightVec,
          downVec,
        };
      }
    }
  };

  // U (+Y): row 0 is back (z=-1), row 2 is front (z=+1); col 0 is left (x=-1), col 2 is right (x=+1)
  addFace('U', [0, 1, 0], [1, 0, 0], [0, 0, 1], (r, c) => [c - 1, 1, r - 1]);
  // D (-Y): row 0 is front (z=+1), row 2 is back (z=-1); col 0 is left (x=-1), col 2 is right (x=+1)
  addFace('D', [0, -1, 0], [1, 0, 0], [0, 0, -1], (r, c) => [c - 1, -1, 1 - r]);
  // F (+Z): row 0 is top (y=+1), row 2 is bottom (y=-1); col 0 is left (x=-1), col 2 is right (x=+1)
  addFace('F', [0, 0, 1], [1, 0, 0], [0, -1, 0], (r, c) => [c - 1, 1 - r, 1]);
  // B (-Z): viewed from back -> row 0 is top (y=+1); col 0 is right of cube (x=+1), col 2 is left (x=-1)
  addFace('B', [0, 0, -1], [-1, 0, 0], [0, -1, 0], (r, c) => [1 - c, 1 - r, -1]);
  // R (+X): viewed from right -> row 0 is top (y=+1); col 0 is front (z=+1), col 2 is back (z=-1)
  addFace('R', [1, 0, 0], [0, 0, -1], [0, -1, 0], (r, c) => [1, 1 - r, 1 - c]);
  // L (-X): viewed from left -> row 0 is top (y=+1); col 0 is back (z=-1), col 2 is front (z=+1)
  addFace('L', [-1, 0, 0], [0, 0, 1], [0, -1, 0], (r, c) => [-1, 1 - r, c - 1]);

  return geom;
}

const STICKER_GEOM = buildStickerGeometry();

// Move rotation axis & sign (right-hand rule around +X, +Y, +Z) and layer predicate
// Note: CW looking FROM positive axis towards origin is NEGATIVE right-hand rotation!
function getMoveAnimationSpec(move) {
  if (!move) return null;
  const base = move.replace(/['2]$/, '');
  const mult = move.endsWith('2') ? 2 : move.endsWith("'") ? -1 : 1;
  const q = Math.PI / 2;

  const specs = {
    U: { axis: 'y', sign: -1, pred: (c) => c[1] === 1 },
    D: { axis: 'y', sign: 1, pred: (c) => c[1] === -1 },
    E: { axis: 'y', sign: 1, pred: (c) => c[1] === 0 },
    y: { axis: 'y', sign: -1, pred: () => true },
    u: { axis: 'y', sign: -1, pred: (c) => c[1] >= 0 },
    d: { axis: 'y', sign: 1, pred: (c) => c[1] <= 0 },

    R: { axis: 'x', sign: -1, pred: (c) => c[0] === 1 },
    L: { axis: 'x', sign: 1, pred: (c) => c[0] === -1 },
    M: { axis: 'x', sign: 1, pred: (c) => c[0] === 0 },
    x: { axis: 'x', sign: -1, pred: () => true },
    r: { axis: 'x', sign: -1, pred: (c) => c[0] >= 0 },
    l: { axis: 'x', sign: 1, pred: (c) => c[0] <= 0 },

    F: { axis: 'z', sign: -1, pred: (c) => c[2] === 1 },
    B: { axis: 'z', sign: 1, pred: (c) => c[2] === -1 },
    S: { axis: 'z', sign: -1, pred: (c) => c[2] === 0 },
    z: { axis: 'z', sign: -1, pred: () => true },
    f: { axis: 'z', sign: -1, pred: (c) => c[2] >= 0 },
    b: { axis: 'z', sign: 1, pred: (c) => c[2] <= 0 },
  };

  const s = specs[base];
  if (!s) return null;
  return {
    axis: s.axis,
    angle: s.sign * mult * q,
    pred: s.pred,
    base,
    move,
  };
}

function rotatePoint(p, axis, angle) {
  if (angle === 0) return p;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const [x, y, z] = p;
  if (axis === 'x') return [x, y * c - z * s, y * s + z * c];
  if (axis === 'y') return [x * c + z * s, y, -x * s + z * c];
  return [x * c - y * s, x * s + y * c, z];
}

function shadeHex(hex, factor) {
  const num = parseInt(hex.slice(1), 16);
  const r = Math.min(255, Math.max(0, Math.round(((num >> 16) & 255) * factor)));
  const g = Math.min(255, Math.max(0, Math.round(((num >> 8) & 255) * factor)));
  const b = Math.min(255, Math.max(0, Math.round((num & 255) * factor)));
  return `rgb(${r},${g},${b})`;
}

/**
 * Softly dim/desaturate non-focus stickers toward dark slate so the active target piece pops out!
 */
function dimHexToSlate(hex, keepFactor = 0.28) {
  const num = parseInt(hex.slice(1), 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  // Blend toward muted slate (#334155 = 51, 65, 85)
  const rr = Math.round(r * keepFactor + 42 * (1 - keepFactor));
  const gg = Math.round(g * keepFactor + 52 * (1 - keepFactor));
  const bb = Math.round(b * keepFactor + 68 * (1 - keepFactor));
  return `rgb(${rr},${gg},${bb})`;
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export class Cube3DView {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.cube = new CubeState();

    // Default isometric view showing U (top), F (front-left), R (front-right) clearly
    this.defaultYaw = options.yaw ?? -0.58;
    this.defaultPitch = options.pitch ?? 0.48;
    this.yaw = this.defaultYaw;
    this.pitch = this.defaultPitch;
    this.scaleFactor = options.scale ?? 0.255;
    this.distance = options.distance ?? 8.2; // camera distance; one sticker is 1 wide
    this.background = options.background ?? null;
    this.interactive = options.interactive ?? true;
    this.flatShading = options.flatShading ?? false;

    this.activeAnim = null; // { spec, progress (0..1) }
    this.highlightMove = null; // optional move label overlay
    this.guideArrowMove = null; // optional 3D directional arrow on the turning layer
    this.spotlight = null; // optional { highlightSet: Set<number>, foundationSet: Set<number> }

    this._dragging = false;
    this._lastX = 0;
    this._lastY = 0;

    if (this.interactive) {
      this._bindControls();
    }
    this.render();
  }

  _bindControls() {
    const el = this.canvas;
    el.style.cursor = 'grab';

    const onDown = (e) => {
      this._dragging = true;
      el.style.cursor = 'grabbing';
      const pt = e.touches ? e.touches[0] : e;
      this._lastX = pt.clientX;
      this._lastY = pt.clientY;
    };
    const onMove = (e) => {
      if (!this._dragging) return;
      const pt = e.touches ? e.touches[0] : e;
      const dx = pt.clientX - this._lastX;
      const dy = pt.clientY - this._lastY;
      this._lastX = pt.clientX;
      this._lastY = pt.clientY;
      this.yaw += dx * 0.011;
      this.pitch = Math.max(-1.35, Math.min(1.35, this.pitch + dy * 0.011));
      this.render();
    };
    const onUp = () => {
      this._dragging = false;
      el.style.cursor = 'grab';
    };
    const onDblClick = () => {
      this.resetCamera();
    };

    el.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    el.addEventListener('touchstart', onDown, { passive: true });
    window.addEventListener('touchmove', onMove, { passive: true });
    window.addEventListener('touchend', onUp);
    el.addEventListener('dblclick', onDblClick);
  }

  resetCamera() {
    this.yaw = this.defaultYaw;
    this.pitch = this.defaultPitch;
    this.render();
  }

  setState(cubeState) {
    this.cube = cubeState.clone();
    this.activeAnim = null;
    this.render();
  }

  setGuideArrow(move) {
    this.guideArrowMove = move || null;
    this.render();
  }

  /**
   * Spotlight specific target piece stickers & solved foundation stickers while softly dimming
   * unrelated scrambled stickers. Pass null to restore full-color rendering.
   */
  setSpotlight(highlightIndices = null, foundationIndices = null) {
    if (!highlightIndices && !foundationIndices) {
      this.spotlight = null;
    } else {
      this.spotlight = {
        highlightSet: new Set(highlightIndices || []),
        foundationSet: new Set(foundationIndices || []),
      };
    }
    this.render();
  }

  _drawArrowPath(ctx, pts3d, badgeText = null) {
    const pts2d = pts3d.map((p) => this.project(p));
    if (pts2d.length < 2) return;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const trace = () => {
      ctx.beginPath();
      ctx.moveTo(pts2d[0].x, pts2d[0].y);
      for (let i = 1; i < pts2d.length; i++) {
        ctx.lineTo(pts2d[i].x, pts2d[i].y);
      }
    };

    // Dark outer stroke for crisp contrast over any sticker color (white/yellow/red/etc.)
    trace();
    ctx.strokeStyle = 'rgba(2, 6, 23, 0.88)';
    ctx.lineWidth = 11;
    ctx.stroke();

    // Bright electric cyan inner arrow body
    trace();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 6;
    ctx.stroke();

    // Arrowhead at the end segment
    const end = pts2d[pts2d.length - 1];
    const prev = pts2d[pts2d.length - 2];
    const ang = Math.atan2(end.y - prev.y, end.x - prev.x);
    const headLen = 17;
    const spread = 0.56;

    const tipX = end.x + Math.cos(ang) * 4;
    const tipY = end.y + Math.sin(ang) * 4;
    const leftX = tipX - Math.cos(ang - spread) * headLen;
    const leftY = tipY - Math.sin(ang - spread) * headLen;
    const rightX = tipX - Math.cos(ang + spread) * headLen;
    const rightY = tipY - Math.sin(ang + spread) * headLen;

    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(leftX, leftY);
    ctx.lineTo(rightX, rightY);
    ctx.closePath();
    ctx.fillStyle = '#38bdf8';
    ctx.fill();
    ctx.strokeStyle = 'rgba(2, 6, 23, 0.9)';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Optional "2×" pill badge for 180° turns
    if (badgeText) {
      const mid = pts2d[Math.floor(pts2d.length / 2)];
      ctx.font = '800 14px ui-sans-serif, system-ui, sans-serif';
      const tw = ctx.measureText(badgeText).width;
      const bw = tw + 14;
      const bh = 24;
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.roundRect(mid.x - bw / 2, mid.y - bh / 2 - 18, bw, bh, 999);
      ctx.fill();
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#facc15';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, mid.x, mid.y - 18);
    }

    ctx.restore();
  }

  _drawGuideArrow3D(ctx, move) {
    if (!move) return;
    const base = move[0];
    const isPrime = move.endsWith("'");
    const isDouble = move.endsWith('2');
    const badge = isDouble ? '2×' : null;
    const off = 1.57;

    const line = (a, b, steps = 8) => {
      const arr = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        arr.push([
          a[0] + (b[0] - a[0]) * t,
          a[1] + (b[1] - a[1]) * t,
          a[2] + (b[2] - a[2]) * t,
        ]);
      }
      return arr;
    };

    if (base === 'R') {
      const pts = isPrime ? line([1, 0.95, off], [1, -0.95, off]) : line([1, -0.95, off], [1, 0.95, off]);
      this._drawArrowPath(ctx, pts, badge);
    } else if (base === 'L') {
      const pts = isPrime ? line([-1, -0.95, off], [-1, 0.95, off]) : line([-1, 0.95, off], [-1, -0.95, off]);
      this._drawArrowPath(ctx, pts, badge);
    } else if (base === 'U') {
      const pts = isPrime ? line([-0.95, 1, off], [0.95, 1, off]) : line([0.95, 1, off], [-0.95, 1, off]);
      this._drawArrowPath(ctx, pts, badge);
    } else if (base === 'D') {
      const pts = isPrime ? line([0.95, -1, off], [-0.95, -1, off]) : line([-0.95, -1, off], [0.95, -1, off]);
      this._drawArrowPath(ctx, pts, badge);
    } else if (base === 'F') {
      // Curved circular arrow right on the front face
      const pts = [];
      const r = 0.95;
      const startDeg = isPrime ? 30 : 150;
      const endDeg = isPrime ? 155 : 25;
      for (let i = 0; i <= 14; i++) {
        const deg = startDeg + ((endDeg - startDeg) * i) / 14;
        const rad = (deg * Math.PI) / 180;
        pts.push([Math.cos(rad) * r, Math.sin(rad) * r, off]);
      }
      this._drawArrowPath(ctx, pts, badge);
    } else if (base === 'B') {
      // Back layer arrow drawn along the back row of the Top (U) face
      const pts = isPrime ? line([-0.95, off, -1], [0.95, off, -1]) : line([0.95, off, -1], [-0.95, off, -1]);
      this._drawArrowPath(ctx, pts, badge);
    }
  }

  setMoveAnimation(move, progress) {
    const spec = getMoveAnimationSpec(move);
    if (!spec) {
      this.activeAnim = null;
    } else {
      this.activeAnim = { spec, progress: Math.max(0, Math.min(1, progress)) };
    }
    this.render();
  }

  /**
   * Animate a single move smoothly over durationMs, then commit the move to this.cube.
   */
  animateMove(move, durationMs = 380) {
    return new Promise((resolve) => {
      const spec = getMoveAnimationSpec(move);
      if (!spec || durationMs <= 0) {
        this.cube.applyMove(move);
        this.activeAnim = null;
        this.render();
        resolve();
        return;
      }
      const start = performance.now();
      const tick = (now) => {
        const raw = Math.min(1, (now - start) / durationMs);
        const eased = easeInOutCubic(raw);
        this.activeAnim = { spec, progress: eased };
        this.render();
        if (raw < 1) {
          requestAnimationFrame(tick);
        } else {
          this.cube.applyMove(move);
          this.activeAnim = null;
          this.render();
          resolve();
        }
      };
      requestAnimationFrame(tick);
    });
  }

  /**
   * Project a 3D world point to 2D canvas coordinates + depth.
   */
  project(p) {
    // Rotate world by camera yaw (around Y) then pitch (around X)
    const p1 = rotatePoint(p, 'y', this.yaw);
    const p2 = rotatePoint(p1, 'x', this.pitch);

    const w = this.canvas.width;
    const h = this.canvas.height;
    const dist = this.distance;
    const fov = dist + 0.3;
    const zCam = dist - p2[2];
    const persp = fov / Math.max(1.5, zCam);
    const scale = Math.min(w, h) * this.scaleFactor;

    return {
      x: w * 0.5 + p2[0] * persp * scale,
      y: h * 0.5 - p2[1] * persp * scale,
      z: p2[2],
    };
  }

  /**
   * Compute projected 2D centers of stickers on requested faces (for guide alignment & CV verification).
   */
  getProjectedStickerCenters(faces = ['U', 'F', 'R']) {
    const out = {};
    for (const face of faces) {
      const off = FACE_OFFSET[face];
      const pts = [];
      for (let i = 0; i < 9; i++) {
        const g = STICKER_GEOM[off + i];
        const center = [
          g.cubie[0] + g.normal[0] * 0.505,
          g.cubie[1] + g.normal[1] * 0.505,
          g.cubie[2] + g.normal[2] * 0.505,
        ];
        pts.push(this.project(center));
      }
      out[face] = pts;
    }
    return out;
  }

  render() {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;

    ctx.clearRect(0, 0, w, h);
    if (this.background) {
      ctx.fillStyle = this.background;
      ctx.fillRect(0, 0, w, h);
    }

    const anim = this.activeAnim;
    const quads = [];

    // Build all 6 faces of all 27 cubies (plastic body) + 54 colored stickers
    // To stay blazing fast and visually crisp, we render plastic backing quads for all 54 outer sticker slots
    // plus internal cut-plane black squares when a layer is mid-rotation!
    const pushQuad = (pts3d, color, zBias = 0, isSticker = false, normal3d = null, isTarget = false) => {
      const proj = pts3d.map((p) => this.project(p));
      // Backface culling in 2D screen space (shoelace signed area)
      const cross =
        (proj[1].x - proj[0].x) * (proj[2].y - proj[0].y) -
        (proj[1].y - proj[0].y) * (proj[2].x - proj[0].x);
      if (cross <= 0) return; // facing away

      const avgZ = (proj[0].z + proj[1].z + proj[2].z + proj[3].z) * 0.25 + zBias;
      quads.push({ proj, color, avgZ, isSticker, normal3d, isTarget });
    };

    const transformVec = (v, cubie) => {
      if (anim && anim.spec.pred(cubie)) {
        return rotatePoint(v, anim.spec.axis, anim.spec.angle * anim.progress);
      }
      return v;
    };

    // Render outer plastic tiles & colored stickers
    for (let idx = 0; idx < 54; idx++) {
      const g = STICKER_GEOM[idx];
      const [cx, cy, cz] = g.cubie;
      const [nx, ny, nz] = g.normal;
      const [rx, ry, rz] = g.rightVec;
      const [dx, dy, dz] = g.downVec;

      const makeCorners = (halfSize, outOffset) => {
        // CCW in screen space when viewed from outside (+normal):
        // rightVec is +screenX, downVec is +screenY -> so screen CCW (wait: screen Y is DOWN!)
        // In screen coords (x right, y down), CW visually has positive cross product:
        // TL -> TR -> BR -> BL: (TR-TL)x(BR-TL) = (+1,0)x(+1,+1) = +1 > 0!
        const signs = [
          [-1, -1], // TL
          [1, -1],  // TR
          [1, 1],   // BR
          [-1, 1],  // BL
        ];
        return signs.map(([sr, sd]) => {
          const p = [
            cx + nx * outOffset + rx * (sr * halfSize) + dx * (sd * halfSize),
            cy + ny * outOffset + ry * (sr * halfSize) + dy * (sd * halfSize),
            cz + nz * outOffset + rz * (sr * halfSize) + dz * (sd * halfSize),
          ];
          return transformVec(p, g.cubie);
        });
      };

      const rotNormal = transformVec(g.normal, g.cubie);

      // Black plastic tile backing
      pushQuad(makeCorners(0.495, 0.498), '#111827', 0, false, rotNormal);

      // Colored sticker slightly inset and slightly proud of plastic surface
      const colorCode = this.cube.s[idx];
      const baseHex = COLOR_HEX[colorCode] || COLOR_HEX.X;
      let hex = baseHex;
      let isTarget = false;

      if (this.spotlight) {
        const inTarget = this.spotlight.highlightSet.has(idx);
        const inFoundation = this.spotlight.foundationSet.has(idx);
        isTarget = inTarget;
        if (!inTarget && !inFoundation) {
          hex = dimHexToSlate(baseHex, 0.26);
        } else if (!this.flatShading) {
          const light = [0.22, 0.78, 0.58];
          const dot = Math.max(0, rotNormal[0] * light[0] + rotNormal[1] * light[1] + rotNormal[2] * light[2]);
          const shade = inTarget ? 0.92 + 0.14 * dot : 0.78 + 0.22 * dot;
          hex = shadeHex(baseHex, shade);
        }
      } else if (!this.flatShading) {
        // Subtle directional studio lighting from upper-front-left
        const light = [0.22, 0.78, 0.58];
        const dot = Math.max(0, rotNormal[0] * light[0] + rotNormal[1] * light[1] + rotNormal[2] * light[2]);
        const shade = 0.80 + 0.24 * dot;
        hex = shadeHex(baseHex, shade);
      }

      pushQuad(makeCorners(0.415, 0.506), hex, isTarget ? 0.025 : 0.015, true, rotNormal, isTarget);
    }

    // If a layer is mid-rotation, draw dark interior divider discs so the split looks solid
    if (anim && anim.progress > 0.02 && anim.progress < 0.98) {
      const a = anim.spec.axis;
      const innerPlanes = [];
      for (const side of [-1, 0, 1]) {
        const testCubie = a === 'x' ? [side, 0, 0] : a === 'y' ? [0, side, 0] : [0, 0, side];
        if (!anim.spec.pred(testCubie)) continue;
        // Draw dark core face on boundary
        innerPlanes.push({ cubie: testCubie, offset: 0 });
      }
      // Subtle dark core sphere/center silhouette prevents transparent gaps
      const coreProj = this.project([0, 0, 0]);
      ctx.save();
      ctx.beginPath();
      ctx.arc(coreProj.x, coreProj.y, Math.min(w, h) * 0.21, 0, Math.PI * 2);
      ctx.fillStyle = '#0b1120';
      ctx.fill();
      ctx.restore();
    }

    // Painter's algorithm: draw farthest quads first
    quads.sort((a, b) => a.avgZ - b.avgZ);

    for (const q of quads) {
      ctx.beginPath();
      ctx.moveTo(q.proj[0].x, q.proj[0].y);
      ctx.lineTo(q.proj[1].x, q.proj[1].y);
      ctx.lineTo(q.proj[2].x, q.proj[2].y);
      ctx.lineTo(q.proj[3].x, q.proj[3].y);
      ctx.closePath();
      ctx.fillStyle = q.color;
      ctx.fill();
      if (!q.isSticker) {
        ctx.strokeStyle = '#030712';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      } else if (q.isTarget) {
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 3.0;
        ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgba(0,0,0,0.18)';
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
    }

    // Draw 3D directional turn arrow overlay when guided mode is active
    if (this.guideArrowMove && (!anim || anim.progress < 0.15)) {
      this._drawGuideArrow3D(ctx, this.guideArrowMove);
    }

    // Draw move badge if animating
    if (anim && anim.spec.move) {
      ctx.save();
      ctx.font = '700 18px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      const label = anim.spec.move;
      const tw = ctx.measureText(label).width;
      const bx = w - tw - 28;
      const by = 16;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
      ctx.beginPath();
      ctx.roundRect(bx, by, tw + 18, 30, 8);
      ctx.fill();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#38bdf8';
      ctx.fillText(label, bx + 9, by + 21);
      ctx.restore();
    }
  }
}

/**
 * Generates a realistic synthetic solve video (WebM Blob) by rendering a 3D Rubik's Cube
 * being solved move-by-move on an offscreen canvas and recording it via MediaRecorder.
 *
 * Importantly, this produces a real pixel video that gets analyzed like any other recording.
 */
export async function generateSyntheticSolveVideo({
  preset = 'cfop-demo',
  width = 640,
  height = 480,
  onProgress = null,
} = {}) {
  // Choose a crisp, educational solve sequence (10-18 moves) that completes to solved state
  // and showcases real CFOP/Layer-by-Layer stages cleanly within ~12-16 seconds!
  let solveMoves;
  let initialCube = new CubeState();

  if (preset === 'cfop-demo') {
    // A realistic multi-stage endgame solve:
    // Stage 1: Finish last F2L pair (R U' R' U' F' U F) -> Stage 2: OLL Sune (R U R' U R U2 R') -> Stage 3: Ua-Perm PLL!
    // Wait: let's build an exact scramble from a clean 14-move multi-phase solve so every stage is crystal clear:
    //   1. F2L slot insertion: U R U' R' U' F' U F (Wait - let's use simple moves visible cleanly in U/F/R isometric view!)
    //   Even better: generate a short 7-move scramble and solve it with our human solver, OR curate a clean 12-move solve!
    solveMoves = [
      // F2L corner+edge finish (4 moves)
      'U', 'R', "U'", "R'",
      // OLL (Sune: 7 moves)
      'R', 'U', "R'", 'U', 'R', 'U2', "R'",
      // Final alignment / U-face finish (1 move)
      'U',
    ];
    // Wait: simplifyMoves would merge R' R! Let's insert a clean F-layer or D-layer separator so no two moves cancel:
    solveMoves = [
      // Insert final F2L pair (4 moves)
      "F'", "U'", 'F', 'U',
      // OLL Sune (7 moves)
      'R', 'U', "R'", 'U', 'R', 'U2', "R'",
      // Final U alignment
      "U'",
    ];
    // Compute exact initial scrambled state by applying the inverse of solveMoves to solved cube!
    const inv = [...solveMoves].reverse().map((m) => (m.endsWith('2') ? m : m.endsWith("'") ? m.slice(0, -1) : `${m}'`));
    initialCube.applyMoves(inv);
  } else {
    // Random scramble solved by our built-in human solver (capped nicely for demo speed)
    const scr = generateScramble(6);
    initialCube.applyMoves(scr);
    const res = solveCubeHuman(initialCube);
    // Keep up to 18 moves for a snappy ~15s demo; if longer, use the exact inverse of the scramble!
    solveMoves = res.moves.length <= 20
      ? res.moves
      : [...scr].reverse().map((m) => (m.endsWith('2') ? m : m.endsWith("'") ? m.slice(0, -1) : `${m}'`));
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  // Sized and seen like a cube held up to a webcam
  const view = new Cube3DView(canvas, {
    yaw: -0.62,
    pitch: 0.46,
    scale: 0.17,
    distance: 16,
    background: '#1e293b',
    interactive: false,
    flatShading: true,
  });
  view.setState(initialCube);

  const fps = 24;
  const holdStartMs = 650;
  const moveDurMs = 460;
  const pauseBetweenMs = 420;
  const holdEndMs = 800;

  const events = [];
  let cursor = holdStartMs;
  for (const m of solveMoves) {
    events.push({ move: m, startMs: cursor, endMs: cursor + moveDurMs });
    cursor += moveDurMs + pauseBetweenMs;
  }
  const totalMs = cursor - pauseBetweenMs + holdEndMs;

  // Record using MediaRecorder on canvas.captureStream
  const stream = canvas.captureStream(fps);
  const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(
    (t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)
  ) || '';

  const chunks = [];
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: 3500000 } : undefined);
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const stopPromise = new Promise((resolve) => {
    recorder.onstop = () => {
      const blob = new Blob(chunks, { type: mimeType || 'video/webm' });
      resolve(blob);
    };
  });

  recorder.start(100);

  // Drive real-time frame loop for MediaRecorder
  const t0 = performance.now();
  const simCube = initialCube.clone();
  let committedIdx = 0;

  await new Promise((resolve) => {
    const step = () => {
      const elapsed = performance.now() - t0;
      if (onProgress) onProgress(Math.min(1, elapsed / totalMs));

      // Commit any finished moves
      while (committedIdx < events.length && elapsed >= events[committedIdx].endMs) {
        simCube.applyMove(events[committedIdx].move);
        committedIdx++;
      }

      view.cube = simCube.clone();
      // Subtle realistic camera breathing (±0.015 rad)
      view.yaw = -0.62 + Math.sin(elapsed * 0.0012) * 0.012;
      view.pitch = 0.46 + Math.cos(elapsed * 0.0009) * 0.01;

      if (committedIdx < events.length && elapsed >= events[committedIdx].startMs) {
        const ev = events[committedIdx];
        const p = Math.min(1, (elapsed - ev.startMs) / (ev.endMs - ev.startMs));
        view.setMoveAnimation(ev.move, easeInOutCubic(p));
      } else {
        view.activeAnim = null;
        view.render();
      }

      if (elapsed < totalMs) {
        requestAnimationFrame(step);
      } else {
        resolve();
      }
    };
    requestAnimationFrame(step);
  });

  recorder.stop();
  const blob = await stopPromise;

  return {
    blob,
    url: URL.createObjectURL(blob),
    durationMs: totalMs,
    groundTruth: {
      initialCube,
      moves: solveMoves,
      events,
    },
  };
}
