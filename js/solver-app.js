/**
 * solver-app.js — CubeGuide: Moving-Cube Scan (or 6 Photos) -> Auto-Grid & Global Post-Processing
 *                            -> Pattern Identification -> Step-by-Step 3D Coach
 *
 * Key speed & accuracy pipeline:
 *  1. Sweep scan: every camera frame is recorded while the cube is turned, and read by background
 *     workers. No holding still, any order (see sweep-scan.js). Single photos still work too.
 *  2. Global 54-sticker decoding: joint colour + exposure estimation and an exact search for the most
 *     likely legal cube (see color-solver.js). Turned or mixed-up photos are put right automatically.
 *  3. Pattern Identification (Checkerboard, 6-Spot, Superflip, F2L/OLL/PLL stages, Scramble depth)
 *     + Ultra-simple one-turn-at-a-time 3D Arrow Solver!
 */

import {
  CubeState,
  COLOR_HEX,
  COLOR_NAMES,
  FACE_OFFSET,
  generateScramble,
  validateCubeState,
  identifyCubePattern,
  solveCubeGuided,
} from './cube.js';
import { Cube3DView } from './cube3d.js';
import {
  PHOTO_FACES,
  detectCubeGridInPhoto,
  sampleFaceGridFromCanvas,
  analyzeSixFacePhotos,
  transformFacePhoto,
  renderExampleSixFacePhotos,
} from './photo-processor.js';
import { SweepRecorder } from './sweep-scan.js';

const FACE_SPECS = [
  {
    face: 'F',
    num: 1,
    name: 'Front',
    colorHex: '#22c55e',
    title: 'Scan the FRONT face (Green center)',
    instruction: 'Hold your cube with the <strong>Green center</strong> facing the camera and <strong>White</strong> on top.',
  },
  {
    face: 'R',
    num: 2,
    name: 'Right',
    colorHex: '#ef4444',
    title: 'Scan the RIGHT face (Red center)',
    instruction: 'Turn the whole cube left once so the <strong>Red center</strong> faces the camera (keep <strong>White</strong> on top).',
  },
  {
    face: 'B',
    num: 3,
    name: 'Back',
    colorHex: '#2563eb',
    title: 'Scan the BACK face (Blue center)',
    instruction: 'Turn the whole cube left again so the <strong>Blue center</strong> faces the camera (keep <strong>White</strong> on top).',
  },
  {
    face: 'L',
    num: 4,
    name: 'Left',
    colorHex: '#f97316',
    title: 'Scan the LEFT face (Orange center)',
    instruction: 'Turn the whole cube left once more so the <strong>Orange center</strong> faces the camera (keep <strong>White</strong> on top).',
  },
  {
    face: 'U',
    num: 5,
    name: 'Top',
    colorHex: '#f8fafc',
    title: 'Scan the TOP face (White center)',
    instruction: 'Return to Green facing you, then tilt the <strong>TOP (White center)</strong> toward the camera (so Green points down).',
  },
  {
    face: 'D',
    num: 6,
    name: 'Bottom',
    colorHex: '#facc15',
    title: 'Scan the BOTTOM face (Yellow center)',
    instruction: 'Return to Green facing you, then tilt the <strong>BOTTOM (Yellow center)</strong> toward the camera (so Green points up).',
  },
];

// ============================================================================
// App State
// ============================================================================
const state = {
  view: 'capture', // 'capture' | 'review' | 'guide' | 'done'
  activeSlotIdx: 0,
  photos: {},       // face -> HTMLCanvasElement
  photoUrls: {},    // face -> dataURL
  gridBoxes: {},    // face -> { cx, cy, size, angle, centers? } in use
  autoGrids: {},    // face -> detected grid for the current photo
  manualGridSet: new Set(),

  // Post-processing results & editable cube state
  cube: new CubeState(),
  postProcResult: null,
  selectedPaintColor: 'W',
  reviewCube3d: null,

  // Modal grid editor state
  modalFace: null,
  modalTempBox: null,
  modalDragging: false,
  modalDragStart: null,

  // Camera & Fast Hands-Free Scanner
  stream: null,
  recorder: null,  // SweepRecorder, created with the first camera start
  liveGrid: null,
  scanStart: 0,

  // Guided Solver
  solution: null,
  stepIdx: 0,
  guideCube3d: null,
  doneCube3d: null,
  loopDemoEnabled: true,
  loopToken: 0,
  autoPlayActive: false,
  autoPlayTimer: null,
};

function resetGridBoxes() {
  state.manualGridSet.clear();
  state.autoGrids = {};
  for (const f of PHOTO_FACES) {
    state.gridBoxes[f] = { cx: 0.5, cy: 0.5, size: 0.54, angle: 0 };
  }
}

// Crisp pleasant WebAudio chime when a face is hands-free captured
function playShutterChime(isFinal = false) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isFinal ? 880 : 660, ctx.currentTime);
    if (isFinal) {
      osc.frequency.exponentialRampToValueAtTime(1174, ctx.currentTime + 0.14);
    }
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (isFinal ? 0.22 : 0.12));
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (isFinal ? 0.23 : 0.13));
  } catch {
    // Ignore audio context restrictions
  }
}

// ============================================================================
// DOM References
// ============================================================================
const $ = (id) => document.getElementById(id);

const dom = {
  wfSteps: document.querySelectorAll('.wf-step'),
  viewCapture: $('view-capture'),
  viewReview: $('view-review'),
  viewGuide: $('view-guide'),
  viewDone: $('view-done'),
  btnHeaderExample: $('btn-header-example'),

  // Step 1: Capture
  captureStepPill: $('capture-step-pill'),
  captureFaceTitle: $('capture-face-title'),
  captureFaceInstruction: $('capture-face-instruction'),
  camSelect: $('cam-select'),
  chkCamMirror: $('chk-cam-mirror'),
  camBox: $('cam-box'),
  camVideo: $('cam-video'),
  camGuide: $('cam-guide'),
  camPlaceholder: $('cam-placeholder'),
  fastScanHud: $('fast-scan-hud'),
  fastScanStatus: $('fast-scan-status'),
  fastScanDots: $('fast-scan-dots'),
  btnFinishScan: $('btn-finish-scan'),
  shutterFlash: $('shutter-flash'),
  btnStartCamHero: $('btn-start-cam-hero'),
  btnExampleHero: $('btn-example-hero'),
  btnTakePhoto: $('btn-take-photo'),
  chkFastScan: $('chk-fast-scan'),
  inputUploadActive: $('input-upload-active'),
  btnToggleCam: $('btn-toggle-cam'),
  photoCountBadge: $('photo-count-badge'),
  btnClearPhotos: $('btn-clear-photos'),
  photoTray: $('photo-tray'),
  btnProcessPhotos: $('btn-process-photos'),
  btnManualSkip: $('btn-manual-skip'),

  // Step 2: Post-Process & Pattern Review
  reviewCube3d: $('review-cube3d'),
  patternBadge: $('pattern-badge'),
  patternTitle: $('pattern-title'),
  patternDesc: $('pattern-desc'),
  ppSummaryBadge: $('pp-summary-badge'),
  ppWbBadge: $('pp-wb-badge'),
  ppRepairBadge: $('pp-repair-badge'),
  btnSolveCubeTop: $('btn-solve-cube-top'),
  btnBackToCapture: $('btn-back-to-capture'),
  btnRerunPp: $('btn-rerun-pp'),
  chkPpAutogrid: $('chk-pp-autogrid'),
  chkPpWb: $('chk-pp-wb'),
  chkPpExp: $('chk-pp-exp'),
  chkPpRepair: $('chk-pp-repair'),
  chkPpLockCenters: $('chk-pp-lock-centers'),
  reviewPhotosGrid: $('review-photos-grid'),
  btnFillSolved: $('btn-fill-solved'),
  paintPalette: $('paint-palette'),
  interactiveNet: $('interactive-net'),
  reviewValidationBox: $('review-validation-box'),
  btnSolveCube: $('btn-solve-cube'),

  // Grid Adjust Modal
  gridModal: $('grid-modal'),
  gridModalTitle: $('grid-modal-title'),
  btnCloseModal: $('btn-close-modal'),
  modalGridCanvas: $('modal-grid-canvas'),
  sliderGridSize: $('slider-grid-size'),
  lblGridSize: $('lbl-grid-size'),
  sliderGridAngle: $('slider-grid-angle'),
  lblGridAngle: $('lbl-grid-angle'),
  btnResetGridBox: $('btn-reset-grid-box'),
  btnCancelModal: $('btn-cancel-modal'),
  btnSaveGridBox: $('btn-save-grid-box'),

  // Step 3: Guide
  stageMilestones: $('stage-milestones'),
  btnBackToReview: $('btn-back-to-review'),
  guideProgressFill: $('guide-progress-fill'),
  orientFrontDot: $('orient-front-dot'),
  orientFrontName: $('orient-front-name'),
  orientTopDot: $('orient-top-dot'),
  orientTopName: $('orient-top-name'),
  guideStepBadge: $('guide-step-badge'),
  btnToggleLoop: $('btn-toggle-loop'),
  btnResetCubeAngle: $('btn-reset-cube-angle'),
  guideCube3d: $('guide-cube3d'),
  guideStagePill: $('guide-stage-pill'),
  guideStageSubcount: $('guide-stage-subcount'),
  bigArrowIcon: $('big-arrow-icon'),
  bigMoveHeadline: $('big-move-headline'),
  bigMoveSub: $('big-move-sub'),
  bigMoveNotation: $('big-move-notation'),
  guideStageGoal: $('guide-stage-goal'),
  btnGuidePrev: $('btn-guide-prev'),
  btnGuideReplay: $('btn-guide-replay'),
  btnGuideNext: $('btn-guide-next'),
  btnAutoplay: $('btn-autoplay'),
  autoplayPace: $('autoplay-pace'),
  chkVoiceGuide: $('chk-voice-guide'),
  stageMovesCount: $('stage-moves-count'),
  currentStageRibbon: $('current-stage-ribbon'),

  // Step 4: Done
  doneSummary: $('done-summary'),
  doneCube3d: $('done-cube3d'),
  btnDoneReview: $('btn-done-review'),
  btnDoneNew: $('btn-done-new'),
};

// ============================================================================
// View Navigation
// ============================================================================
function setView(viewName) {
  state.view = viewName;
  dom.viewCapture.classList.toggle('active', viewName === 'capture');
  dom.viewReview.classList.toggle('active', viewName === 'review');
  dom.viewGuide.classList.toggle('active', viewName === 'guide');
  dom.viewDone.classList.toggle('active', viewName === 'done');

  const hasPhotos = PHOTO_FACES.every((f) => Boolean(state.photos[f]));
  const hasReviewed = Boolean(state.postProcResult) || viewName === 'review' || viewName === 'guide' || viewName === 'done';

  dom.wfSteps.forEach((btn) => {
    const v = btn.dataset.view;
    btn.classList.toggle('active', v === viewName);
    if (v === 'capture') {
      btn.disabled = false;
      btn.classList.toggle('done', viewName !== 'capture');
    } else if (v === 'review') {
      btn.disabled = !hasPhotos && !hasReviewed;
      btn.classList.toggle('done', viewName === 'guide' || viewName === 'done');
    } else if (v === 'guide') {
      btn.disabled = !state.solution;
      btn.classList.toggle('done', viewName === 'done');
    }
  });

  if (viewName !== 'guide') {
    stopAutoplay();
    state.loopToken++;
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }
  if (viewName === 'done') {
    renderDoneScreen();
  }
}

// ============================================================================
// Step 1: Camera Viewfinder & Sweep Scan
// ============================================================================
async function populateCameras() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cams = devices.filter((d) => d.kind === 'videoinput');
    const prev = dom.camSelect.value;
    dom.camSelect.innerHTML = '';
    if (cams.length === 0) {
      dom.camSelect.innerHTML = '<option value="">No camera found</option>';
      return;
    }
    cams.forEach((d, i) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || `Camera ${i + 1}`;
      dom.camSelect.appendChild(opt);
    });
    if (prev) dom.camSelect.value = prev;
  } catch {
    // Ignore permission-restricted enumeration
  }
}

async function startCamera(deviceId = null) {
  stopCamera();
  if (!navigator.mediaDevices?.getUserMedia) {
    alert('Camera access is unavailable in this browser. You can upload 6 photos or click "Try Example 6 Photos".');
    return;
  }
  try {
    const vc = { width: { ideal: 1280 }, height: { ideal: 960 }, frameRate: { ideal: 30 } };
    if (deviceId) vc.deviceId = { exact: deviceId };
    else vc.facingMode = 'environment';

    try {
      state.stream = await navigator.mediaDevices.getUserMedia({ video: vc, audio: false });
    } catch {
      delete vc.facingMode;
      state.stream = await navigator.mediaDevices.getUserMedia({ video: vc, audio: false });
    }

    dom.camVideo.srcObject = state.stream;
    await dom.camVideo.play();
    dom.camPlaceholder.classList.add('hidden');
    dom.btnTakePhoto.disabled = false;
    dom.btnToggleCam.textContent = 'Stop Camera';
    dom.camBox.classList.toggle('mirrored', dom.chkCamMirror.checked);
    await populateCameras();
    drawStaticViewfinderGuide();
    startSweepScan();
  } catch (err) {
    console.error(err);
    alert(`Could not open camera: ${err.message}\n\nYou can also upload 6 photos from your phone or click "Try Example 6 Photos".`);
  }
}

function stopCamera() {
  state.liveGrid = null;
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }
  dom.camVideo.srcObject = null;
  dom.camPlaceholder.classList.remove('hidden');
  dom.fastScanHud.classList.add('hidden');
  dom.btnTakePhoto.disabled = true;
  dom.btnToggleCam.textContent = 'Start Camera';
}

// Always the true camera image: the Mirror option only affects the preview. A flipped photo would
// describe a mirror-image cube, which cannot be solved.
function grabCurrentVideoCanvas() {
  const vw = dom.camVideo.videoWidth || 640;
  const vh = dom.camVideo.videoHeight || 480;
  const scale = Math.min(1, 640 / Math.max(vw, vh));
  const c = document.createElement('canvas');
  c.width = Math.round(vw * scale);
  c.height = Math.round(vh * scale);
  c.getContext('2d', { willReadFrequently: true }).drawImage(dom.camVideo, 0, 0, c.width, c.height);
  return c;
}

const sweepActive = () =>
  Boolean(state.stream) &&
  dom.chkFastScan.checked &&
  state.view === 'capture' &&
  PHOTO_FACES.some((f) => !state.photos[f]);

/** Record every camera frame while the cube is being turned; reading them happens in workers. */
function startSweepScan() {
  state.recorder ??= new SweepRecorder({ onFrame: showSweepProgress, onDone: finishSweep });
  restartSweep();

  const { stream } = state;
  const video = dom.camVideo;
  const everyFrame = video.requestVideoFrameCallback
    ? (cb) => video.requestVideoFrameCallback(cb)
    : (cb) => requestAnimationFrame(cb);
  const tick = () => {
    if (state.stream !== stream) return;
    const active = sweepActive();
    if (dom.fastScanHud.classList.contains('hidden') === active) {
      dom.fastScanHud.classList.toggle('hidden', !active);
      if (active) restartSweep();
      else state.liveGrid = null;
      drawStaticViewfinderGuide();
    }
    if (active && video.readyState >= 2) state.recorder.record(video);
    everyFrame(tick);
  };
  everyFrame(tick);
}

function restartSweep() {
  state.recorder?.reset();
  state.liveGrid = null;
  state.scanStart = performance.now();
  renderSweepHud([]);
}

function renderSweepHud(faces) {
  const seen = Math.min(6, faces.length);
  dom.fastScanDots.innerHTML = [0, 1, 2, 3, 4, 5]
    .map((i) => (i < seen ? `<i style="background:rgb(${faces[i].merged[4].map(Math.round)})"></i>` : '<i></i>'))
    .join('');
  dom.btnFinishScan.disabled = seen < 6;
  dom.fastScanStatus.textContent =
    seen === 0
      ? 'Recording — turn the cube to show every side'
      : seen < 6
        ? `${seen} of 6 sides — keep turning`
        : 'All 6 sides seen — keep turning while colors are checked';
}

function showSweepProgress(seen, collector) {
  if (!sweepActive()) return;
  state.liveGrid = seen?.grid ?? null;
  drawStaticViewfinderGuide();
  renderSweepHud(collector.distinctFaces());
}

/** The recorded sides form a legal cube: store the best frame of each as its photo and decode. */
function finishSweep({ groups, samples }) {
  if (!sweepActive()) return;
  resetGridBoxes();
  for (const face of PHOTO_FACES) {
    const { frame, grid } = groups[face].best;
    const canvas = document.createElement('canvas');
    canvas.width = frame.width;
    canvas.height = frame.height;
    canvas
      .getContext('2d', { willReadFrequently: true })
      .putImageData(new ImageData(new Uint8ClampedArray(frame.buffer), frame.width, frame.height), 0, 0);
    state.photos[face] = canvas;
    state.photoUrls[face] = canvas.toDataURL('image/jpeg', 0.85);
    // The colours merged from many frames travel with the grid and beat re-sampling this one frame
    state.autoGrids[face] = { ...grid, found: true, patches: samples[face] };
    state.gridBoxes[face] = state.autoGrids[face];
  }
  state.liveGrid = null;
  playShutterChime(true);
  const seconds = ((performance.now() - state.scanStart) / 1000).toFixed(1);
  runPhotoPostProcessing();
  dom.ppSummaryBadge.title = `Scanned in ${seconds} s`;
}

/** Outline the stickers found in the live frame (the preview is cropped to fill, and may be mirrored). */
function drawLiveGrid(ctx, w, h) {
  const { videoWidth: vw, videoHeight: vh } = dom.camVideo;
  const scale = Math.max(w / vw, h / vh);
  const half = ((Math.min(vw, vh) * state.liveGrid.size) / 3) * scale * 0.36;
  const mirror = dom.chkCamMirror.checked;
  ctx.strokeStyle = '#22c55e';
  ctx.lineWidth = 3;
  for (const p of state.liveGrid.centers) {
    const x = w / 2 + (p.x - 0.5) * vw * scale * (mirror ? -1 : 1);
    const y = h / 2 + (p.y - 0.5) * vh * scale;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(state.liveGrid.angle * (mirror ? -1 : 1));
    ctx.strokeRect(-half, -half, half * 2, half * 2);
    ctx.restore();
  }
}

function drawStaticViewfinderGuide() {
  const canvas = dom.camGuide;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  if (state.liveGrid) {
    drawLiveGrid(ctx, w, h);
    return;
  }
  if (sweepActive()) return; // the cube may be anywhere in view, so there is no box to aim at

  const side = Math.min(w, h) * 0.54;
  const x0 = w * 0.5 - side * 0.5;
  const y0 = h * 0.5 - side * 0.5;
  const cell = side / 3;

  ctx.save();
  ctx.fillStyle = 'rgba(2, 6, 23, 0.44)';
  ctx.fillRect(0, 0, w, y0);
  ctx.fillRect(0, y0 + side, w, h - (y0 + side));
  ctx.fillRect(0, y0, x0, side);
  ctx.fillRect(x0 + side, y0, w - (x0 + side), side);

  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 3;
  ctx.strokeRect(x0, y0, side, side);

  ctx.strokeStyle = 'rgba(248, 250, 252, 0.5)';
  ctx.lineWidth = 1.5;
  for (let i = 1; i < 3; i++) {
    ctx.beginPath();
    ctx.moveTo(x0 + i * cell, y0);
    ctx.lineTo(x0 + i * cell, y0 + side);
    ctx.moveTo(x0, y0 + i * cell);
    ctx.lineTo(x0 + side, y0 + i * cell);
    ctx.stroke();
  }

  const spec = FACE_SPECS[state.activeSlotIdx];
  ctx.fillStyle = spec.colorHex;
  ctx.beginPath();
  ctx.arc(w * 0.5, h * 0.5, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#020617';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

function takePhotoFromCamera() {
  if (!state.stream || dom.camVideo.readyState < 2) return;
  const canvas = grabCurrentVideoCanvas();
  captureCanvasIntoActiveSlot(canvas);
}

function captureCanvasIntoActiveSlot(canvas) {
  dom.shutterFlash.classList.add('flash');
  setTimeout(() => dom.shutterFlash.classList.remove('flash'), 50);

  const face = FACE_SPECS[state.activeSlotIdx].face;
  storeFacePhoto(face, canvas);
}

function loadPhotoFileForFace(file, face) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 720 / Math.max(img.width, img.height));
    const cw = Math.round(img.width * scale);
    const ch = Math.round(img.height * scale);
    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    c.getContext('2d').drawImage(img, 0, 0, cw, ch);
    URL.revokeObjectURL(url);
    storeFacePhoto(face, c);
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    alert('Could not read that image file. Please choose a JPG, PNG, or WebP photo.');
  };
  img.src = url;
}

function storeFacePhoto(face, canvas) {
  state.photos[face] = canvas;
  state.photoUrls[face] = canvas.toDataURL('image/jpeg', 0.85);
  state.manualGridSet.delete(face);
  // Locate the stickers right away so processing after the 6th photo is instant
  state.autoGrids[face] = detectCubeGridInPhoto(canvas);
  state.gridBoxes[face] = state.autoGrids[face];

  const filledCount = PHOTO_FACES.filter((f) => Boolean(state.photos[f])).length;
  playShutterChime(filledCount === 6);

  // Advance to next empty slot
  const curIdx = FACE_SPECS.findIndex((s) => s.face === face);
  let nextIdx = -1;
  for (let offset = 1; offset <= 6; offset++) {
    const idx = (curIdx + offset) % 6;
    if (!state.photos[FACE_SPECS[idx].face]) {
      nextIdx = idx;
      break;
    }
  }
  if (nextIdx !== -1) {
    state.activeSlotIdx = nextIdx;
  }
  renderCaptureUI();
}

function renderCaptureUI() {
  const spec = FACE_SPECS[state.activeSlotIdx];
  const photosTaken = PHOTO_FACES.filter((f) => Boolean(state.photos[f])).length;
  if (dom.chkFastScan.checked && photosTaken === 0) {
    dom.captureStepPill.textContent = 'Scan';
    dom.captureFaceTitle.textContent = 'Turn the cube so the camera sees all 6 sides';
    dom.captureFaceInstruction.innerHTML =
      'No need to stop. Easiest way: keep <strong>White</strong> on top, turn the cube once around, then tip it to show the <strong>top</strong> and the <strong>bottom</strong>.';
  } else {
    dom.captureStepPill.textContent = `Photo ${spec.num} of 6`;
    dom.captureFaceTitle.textContent = spec.title;
    dom.captureFaceInstruction.innerHTML = spec.instruction;
  }
  drawStaticViewfinderGuide();

  const filledCount = PHOTO_FACES.filter((f) => Boolean(state.photos[f])).length;
  dom.photoCountBadge.textContent = `${filledCount} / 6`;
  dom.btnProcessPhotos.disabled = filledCount < 6;

  dom.photoTray.innerHTML = '';
  FACE_SPECS.forEach((s, idx) => {
    const hasPhoto = Boolean(state.photos[s.face]);
    const slot = document.createElement('div');
    slot.className = `photo-slot${idx === state.activeSlotIdx ? ' active' : ''}${hasPhoto ? ' filled' : ''}`;

    const thumbHtml = hasPhoto
      ? `<img src="${state.photoUrls[s.face]}" alt="${s.name} face photo" />${
          state.autoGrids[s.face]?.found
            ? '<span class="slot-check">✓</span>'
            : '<span class="slot-check" title="Could not find all 9 squares — retake or adjust the grid">⚠</span>'
        }`
      : `<span>${s.num}. ${s.name}</span><small class="muted">Not taken</small>`;

    slot.innerHTML = `
      <div class="slot-thumb">${thumbHtml}</div>
      <div class="slot-footer">
        <span class="slot-label"><i style="background:${s.colorHex}"></i>${s.name}</span>
        <label class="slot-upload-btn" title="Upload photo for ${s.name} face">
          📁
          <input type="file" accept="image/*" hidden />
        </label>
      </div>
    `;

    slot.addEventListener('click', (e) => {
      if (e.target.closest('.slot-upload-btn')) return;
      state.activeSlotIdx = idx;
      renderCaptureUI();
    });

    const fileInput = slot.querySelector('input[type="file"]');
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) loadPhotoFileForFace(file, s.face);
      e.target.value = '';
    });

    dom.photoTray.appendChild(slot);
  });
}

// ============================================================================
// Step 2: Auto-Grid Snap + Global Post-Processing + Pattern Identification
// ============================================================================
function runPhotoPostProcessing() {
  const hasAllPhotos = PHOTO_FACES.every((f) => Boolean(state.photos[f]));
  if (!hasAllPhotos) {
    alert('Please capture or upload all 6 face photos first.');
    return;
  }

  // 1. Use the grid detected at capture time unless the user adjusted that photo by hand
  const samplesMap = {};
  for (const face of PHOTO_FACES) {
    if (!state.manualGridSet.has(face)) {
      state.gridBoxes[face] = dom.chkPpAutogrid.checked
        ? (state.autoGrids[face] ??= detectCubeGridInPhoto(state.photos[face]))
        : { cx: 0.5, cy: 0.5, size: 0.54, angle: 0 };
    }
    const box = state.gridBoxes[face];
    samplesMap[face] = box.patches ?? sampleFaceGridFromCanvas(state.photos[face], box);
  }

  // 2. Run Global 54-Sticker Post-Processing + Physics Auto-Repair
  const res = analyzeSixFacePhotos(samplesMap, {
    lockStandardCenters: dom.chkPpLockCenters.checked,
    autoWhiteBalance: dom.chkPpWb.checked,
    exposureNormalize: dom.chkPpExp.checked,
    physicsAutoRepair: dom.chkPpRepair.checked,
  });

  state.postProcResult = res;
  state.cube = res.cube.clone();
  const fixes = applyPhotoCorrections(res);

  // Badges
  const lowCount = res.lowConfidenceIndices.length;
  const poor = res.quality === 'poor';
  const nameOf = (f) => FACE_SPECS.find((s) => s.face === f).name;
  dom.ppSummaryBadge.className = `pill ${poor ? 'pill-warning' : 'pill-success'}`;
  dom.ppSummaryBadge.textContent = poor
    ? `⚠ Unreliable scan — retake ${res.suspectFaces.map(nameOf).join(', ') || 'blurry or shiny photos'}`
    : lowCount === 0
      ? '✓ High-Confidence 54/54 Match'
      : `✓ Matched 9/9 (${lowCount} close call${lowCount > 1 ? 's' : ''})`;

  const wbMag = Math.round(Math.hypot(res.whiteShift[0], res.whiteShift[1]));
  dom.ppWbBadge.textContent = dom.chkPpWb.checked ? `WB Shift: ${wbMag} ΔE` : 'WB Off';

  if (res.autoRepairs.length > 0) {
    fixes.push(`${res.autoRepairs.length} unclear sticker${res.autoRepairs.length > 1 ? 's' : ''} resolved`);
  }
  dom.ppRepairBadge.textContent = `✓ Auto-fixed: ${fixes.join(', ')}`;
  dom.ppRepairBadge.classList.toggle('hidden', fixes.length === 0);

  setView('review');
  renderReviewUI();
}

/** Re-order, turn or un-mirror the stored photos to match the decoded cube. Returns what was fixed. */
function applyPhotoCorrections(res) {
  const moved = PHOTO_FACES.some((f) => res.photoSource[f] !== f);
  const turned = PHOTO_FACES.filter((f) => res.rotations[f]);
  if (!moved && turned.length === 0 && !res.mirrored) return [];

  const old = { photos: state.photos, urls: state.photoUrls, boxes: state.gridBoxes, manual: state.manualGridSet };
  state.photos = {};
  state.photoUrls = {};
  state.gridBoxes = {};
  state.autoGrids = {};
  state.manualGridSet = new Set();
  for (const f of PHOTO_FACES) {
    const src = res.photoSource[f];
    const { canvas, box } = transformFacePhoto(old.photos[src], old.boxes[src], res.rotations[f], res.mirrored);
    state.photos[f] = canvas;
    state.photoUrls[f] = canvas === old.photos[src] ? old.urls[src] : canvas.toDataURL('image/jpeg', 0.85);
    state.gridBoxes[f] = box;
    if (old.manual.has(src)) state.manualGridSet.add(f);
    else if (box.centers || box.found === false) state.autoGrids[f] = box;
  }
  renderCaptureUI();

  const fixes = [];
  if (moved) fixes.push('photo order');
  if (turned.length > 0) fixes.push(`turned photo${turned.length > 1 ? 's' : ''}`);
  if (res.mirrored) fixes.push('mirrored camera');
  return fixes;
}

function renderReviewUI() {
  renderPatternBanner();
  renderReviewPhotosGrid();
  renderInteractiveCubeMap();
}

function renderPatternBanner() {
  const val = validateCubeState(state.cube);
  const pattern = identifyCubePattern(state.cube);

  if (!state.reviewCube3d) {
    state.reviewCube3d = new Cube3DView(dom.reviewCube3d, {
      yaw: -0.58,
      pitch: 0.44,
      scale: 0.255,
      interactive: true,
    });
  }
  state.reviewCube3d.setState(state.cube);

  dom.patternBadge.textContent = pattern.badge;
  dom.patternTitle.textContent = `Detected: ${pattern.name}`;

  if (val.valid && !state.cube.isSolved()) {
    const previewSol = solveCubeGuided(state.cube);
    dom.patternDesc.textContent = `${pattern.description} Ready to solve in ${previewSol.steps.length} guided steps across ${previewSol.stages.length} stage${previewSol.stages.length > 1 ? 's' : ''}.`;
    dom.btnSolveCubeTop.disabled = false;
    dom.btnSolveCubeTop.textContent = `🧭 Solve in ${previewSol.steps.length} Steps →`;
  } else if (state.cube.isSolved()) {
    dom.patternDesc.textContent = pattern.description;
    dom.btnSolveCubeTop.disabled = true;
    dom.btnSolveCubeTop.textContent = '✓ Already Solved';
  } else {
    dom.patternDesc.textContent = 'Review any highlighted square below (or adjust a photo grid) so all pieces validate before solving.';
    dom.btnSolveCubeTop.disabled = true;
    dom.btnSolveCubeTop.textContent = 'Fix Highlighted Square First';
  }
}

function renderReviewPhotosGrid() {
  dom.reviewPhotosGrid.innerHTML = '';
  const lowSet = new Set(state.postProcResult?.lowConfidenceIndices || []);

  for (const spec of FACE_SPECS) {
    const face = spec.face;
    const photoCanvas = state.photos[face];
    const tile = document.createElement('div');
    tile.className = 'review-photo-tile';

    const previewCanvas = document.createElement('canvas');
    previewCanvas.width = 320;
    previewCanvas.height = 240;

    if (photoCanvas) {
      fitCanvasToPhoto(previewCanvas, photoCanvas, 320);
      drawPhotoWithGridOverlay(previewCanvas, photoCanvas, state.gridBoxes[face], face, lowSet);
    }

    const deg = Math.round(((state.gridBoxes[face]?.angle || 0) * 180) / Math.PI);
    const tiltTag = deg !== 0 ? ` · ${deg > 0 ? '+' : ''}${deg}°` : '';

    const bar = document.createElement('div');
    bar.className = 'review-tile-bar';
    bar.innerHTML = `
      <span class="slot-label"><i style="background:${spec.colorHex}"></i>${spec.name}${tiltTag}</span>
      <button class="btn btn-ghost btn-xs btn-adjust-grid" ${photoCanvas ? '' : 'disabled'}>Adjust Grid</button>
    `;

    bar.querySelector('.btn-adjust-grid').addEventListener('click', () => {
      openGridAdjustModal(face);
    });

    tile.appendChild(previewCanvas);
    tile.appendChild(bar);
    dom.reviewPhotosGrid.appendChild(tile);
  }
}

/** Give a canvas the photo's aspect ratio; otherwise the grid drawn on it would not line up. */
function fitCanvasToPhoto(canvas, photo, longSide) {
  const scale = longSide / Math.max(photo.width, photo.height);
  canvas.width = Math.round(photo.width * scale);
  canvas.height = Math.round(photo.height * scale);
}

function drawPhotoWithGridOverlay(targetCanvas, sourceCanvas, box, face, lowConfSet = new Set()) {
  const ctx = targetCanvas.getContext('2d');
  const w = targetCanvas.width;
  const h = targetCanvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(sourceCanvas, 0, 0, w, h);

  const side = Math.min(w, h) * (box.size ?? 0.54);
  const cell = side / 3;
  const centerX = w * (box.cx ?? 0.5);
  const centerY = h * (box.cy ?? 0.5);
  const ang = box.angle ?? 0;

  ctx.save();
  ctx.translate(centerX, centerY);
  ctx.rotate(ang);

  const x0 = -side * 0.5;
  const y0 = -side * 0.5;

  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2;
  ctx.strokeRect(x0, y0, side, side);

  ctx.strokeStyle = 'rgba(248, 250, 252, 0.55)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 3; i++) {
    ctx.beginPath();
    ctx.moveTo(x0 + i * cell, y0);
    ctx.lineTo(x0 + i * cell, y0 + side);
    ctx.moveTo(x0, y0 + i * cell);
    ctx.lineTo(x0 + side, y0 + i * cell);
    ctx.stroke();
  }

  const off = FACE_OFFSET[face];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const pos = r * 3 + c;
      const cubeIdx = off + pos;
      const code = state.cube.s[cubeIdx];
      let px = x0 + (c + 0.5) * cell;
      let py = y0 + (r + 0.5) * cell;
      if (box.centers) {
        // Exact sticker centre, expressed in the rotated grid frame
        const dx = box.centers[pos].x * w - centerX;
        const dy = box.centers[pos].y * h - centerY;
        px = dx * Math.cos(ang) + dy * Math.sin(ang);
        py = dy * Math.cos(ang) - dx * Math.sin(ang);
      }
      const rad = Math.max(5, cell * 0.22);

      ctx.beginPath();
      ctx.arc(px, py, rad, 0, Math.PI * 2);
      ctx.fillStyle = COLOR_HEX[code] || '#475569';
      ctx.fill();
      ctx.strokeStyle = lowConfSet.has(cubeIdx) ? '#f59e0b' : '#020617';
      ctx.lineWidth = lowConfSet.has(cubeIdx) ? 3 : 1.8;
      ctx.stroke();
    }
  }
  ctx.restore();
}

function renderInteractiveCubeMap() {
  const val = validateCubeState(state.cube);
  const badSet = new Set(val.badIndices);
  const lowSet = new Set(state.postProcResult?.lowConfidenceIndices || []);

  for (const code of ['W', 'Y', 'G', 'B', 'R', 'O']) {
    const el = $(`cnt-${code}`);
    const n = val.colorCounts[code] || 0;
    el.textContent = `${n}/9`;
    el.className = n === 9 ? 'ok' : 'bad';
  }

  const slots = [
    null, 'U', null, null,
    'L', 'F', 'R', 'B',
    null, 'D', null, null,
  ];
  dom.interactiveNet.innerHTML = '';

  for (const face of slots) {
    const cell = document.createElement('div');
    if (!face) {
      dom.interactiveNet.appendChild(cell);
      continue;
    }
    cell.className = 'inet-face';
    const off = FACE_OFFSET[face];
    for (let i = 0; i < 9; i++) {
      const idx = off + i;
      const col = state.cube.s[idx];
      const sq = document.createElement('button');
      sq.type = 'button';
      let cls = 'inet-sticker';
      if (badSet.has(idx)) cls += ' bad';
      else if (lowSet.has(idx)) cls += ' low-conf';
      sq.className = cls;
      sq.style.background = COLOR_HEX[col] || '#334155';
      if (i === 4) sq.textContent = face;
      sq.title = `${face} square ${i + 1} (${COLOR_NAMES[col]}) — Click to paint ${COLOR_NAMES[state.selectedPaintColor]}`;
      sq.onclick = () => {
        state.cube.s[idx] = state.selectedPaintColor;
        renderReviewUI();
      };
      cell.appendChild(sq);
    }
    dom.interactiveNet.appendChild(cell);
  }

  if (state.cube.isSolved()) {
    dom.reviewValidationBox.className = 'validation-box ok';
    dom.reviewValidationBox.innerHTML = '✓ This cube is already solved! Scan a scrambled cube or click <strong>Try Example 6 Photos</strong>.';
    dom.btnSolveCube.disabled = true;
  } else if (val.valid) {
    dom.reviewValidationBox.className = 'validation-box ok';
    dom.reviewValidationBox.innerHTML =
      state.postProcResult?.quality === 'poor'
        ? '⚠ This is a possible cube, but the photos were hard to read. Compare it with your cube before solving.'
        : '✓ <strong>Valid Rubik\'s Cube!</strong> Every piece and color count checks out.';
    dom.btnSolveCube.disabled = false;
  } else {
    dom.reviewValidationBox.className = 'validation-box err';
    dom.reviewValidationBox.innerHTML = val.errors.map((e) => `<div>⚠ ${e}</div>`).join('');
    dom.btnSolveCube.disabled = true;
  }
}

// ============================================================================
// Per-Photo Draggable 3x3 Grid & Tilt Modal
// ============================================================================
function openGridAdjustModal(face) {
  const spec = FACE_SPECS.find((s) => s.face === face);
  state.modalFace = face;
  const { cx, cy, size, angle } = state.gridBoxes[face];
  state.modalTempBox = { cx, cy, size, angle: angle || 0 };
  fitCanvasToPhoto(dom.modalGridCanvas, state.photos[face], 520);
  dom.gridModalTitle.textContent = `Adjust 3×3 Grid — ${spec.name} Face (${face})`;
  dom.sliderGridSize.value = String(state.modalTempBox.size);
  dom.lblGridSize.textContent = `${Math.round(state.modalTempBox.size * 100)}%`;
  const deg = Math.round(((state.modalTempBox.angle || 0) * 180) / Math.PI);
  dom.sliderGridAngle.value = String(deg);
  dom.lblGridAngle.textContent = `${deg}°`;
  dom.gridModal.classList.remove('hidden');
  renderModalGridCanvas();
}

function closeGridAdjustModal() {
  state.modalFace = null;
  state.modalDragging = false;
  dom.gridModal.classList.add('hidden');
}

function renderModalGridCanvas() {
  if (!state.modalFace || !state.photos[state.modalFace]) return;
  const src = state.photos[state.modalFace];
  const canvas = dom.modalGridCanvas;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(src, 0, 0, w, h);

  const box = state.modalTempBox;
  const side = Math.min(w, h) * box.size;
  const cell = side / 3;

  ctx.save();
  ctx.translate(w * box.cx, h * box.cy);
  ctx.rotate(box.angle || 0);

  const x0 = -side * 0.5;
  const y0 = -side * 0.5;

  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 3;
  ctx.strokeRect(x0, y0, side, side);

  ctx.strokeStyle = 'rgba(248, 250, 252, 0.75)';
  ctx.lineWidth = 1.5;
  for (let i = 1; i < 3; i++) {
    ctx.beginPath();
    ctx.moveTo(x0 + i * cell, y0);
    ctx.lineTo(x0 + i * cell, y0 + side);
    ctx.moveTo(x0, y0 + i * cell);
    ctx.lineTo(x0 + side, y0 + i * cell);
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(250, 204, 21, 0.9)';
  ctx.lineWidth = 1.3;
  const r = cell * 0.23;
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      const px = x0 + (col + 0.5) * cell;
      const py = y0 + (row + 0.5) * cell;
      ctx.strokeRect(px - r, py - r, r * 2, r * 2);
    }
  }
  ctx.restore();
}

// ============================================================================
// Demo: Realistic Off-Center, Tilted, Warm-Lit 6 Photos -> Auto-Grid + Post-Process!
// ============================================================================
function loadExampleSixPhotos() {
  const scramble = generateScramble(10);
  const cube = new CubeState().applyMoves(scramble);
  const photoMap = renderExampleSixFacePhotos(cube, { warmCast: true, jitter: true });

  resetGridBoxes();
  for (const face of PHOTO_FACES) {
    state.photos[face] = photoMap[face];
    state.photoUrls[face] = photoMap[face].toDataURL('image/jpeg', 0.88);
    state.autoGrids[face] = detectCubeGridInPhoto(photoMap[face]);
  }
  renderCaptureUI();
  runPhotoPostProcessing();
}

// ============================================================================
// Step 3: Guided Step-by-Step 3D Coach
// ============================================================================
function startGuidedSolver() {
  const val = validateCubeState(state.cube);
  if (!val.valid) {
    alert(val.errors[0] || 'Please fix the highlighted stickers first.');
    return;
  }

  const sol = solveCubeGuided(state.cube);
  if (!sol.solved || sol.steps.length === 0) {
    alert('This cube is already solved!');
    return;
  }

  state.solution = sol;
  state.stepIdx = 0;

  if (!state.guideCube3d) {
    state.guideCube3d = new Cube3DView(dom.guideCube3d, {
      yaw: -0.52,
      pitch: 0.42,
      scale: 0.27,
      interactive: true,
    });
  }

  dom.orientFrontDot.style.background = COLOR_HEX[sol.holdFrontCode];
  dom.orientFrontName.textContent = sol.holdFrontColor;
  dom.orientTopDot.style.background = COLOR_HEX[sol.holdTopCode];
  dom.orientTopName.textContent = sol.holdTopColor;

  setView('guide');
  showGuidedStep(0, { speak: true });
}

function showGuidedStep(idx, { speak = false } = {}) {
  const sol = state.solution;
  if (!sol) return;
  if (idx >= sol.steps.length) {
    setView('done');
    return;
  }

  const clamped = Math.max(0, idx);
  state.stepIdx = clamped;
  const st = sol.steps[clamped];
  const total = sol.steps.length;

  dom.guideStepBadge.textContent = `Step ${st.stepNumber} of ${total}`;
  dom.guideProgressFill.style.width = `${Math.round((st.stepNumber / total) * 100)}%`;

  dom.stageMilestones.innerHTML = sol.stages
    .map((stage) => {
      const cls = stage.index < st.stageIdx ? 'done' : stage.index === st.stageIdx ? 'active' : '';
      const check = stage.index < st.stageIdx ? '✓ ' : `${stage.index + 1}. `;
      return `<button class="milestone-pill ${cls}" data-start="${stage.startStepIdx}">${check}${stage.shortTitle}</button>`;
    })
    .join('');

  dom.stageMilestones.querySelectorAll('.milestone-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      stopAutoplay();
      showGuidedStep(parseInt(btn.dataset.start, 10), { speak: true });
    });
  });

  dom.guideStagePill.textContent = `Stage ${st.stageIdx + 1}: ${st.stageTitle}`;
  dom.guideStageSubcount.textContent = `Move ${st.stageMovePos} of ${st.stageMoveTotal} in this stage`;
  dom.bigArrowIcon.textContent = st.arrow;
  dom.bigMoveHeadline.textContent = st.headline;
  dom.bigMoveSub.textContent = st.sub;
  dom.bigMoveNotation.textContent = `Notation: ${st.move}`;
  dom.guideStageGoal.textContent = st.stageGoal;

  dom.btnGuidePrev.disabled = clamped === 0;
  dom.btnGuideNext.textContent = clamped === total - 1 ? 'Finish! 🎉' : 'Next Step ▶';

  const curStage = sol.stages[st.stageIdx];
  dom.stageMovesCount.textContent = `${curStage.moveCount} moves in ${curStage.shortTitle}`;
  dom.currentStageRibbon.innerHTML = '';
  for (let i = curStage.startStepIdx; i <= curStage.endStepIdx; i++) {
    const item = sol.steps[i];
    const chip = document.createElement('button');
    chip.className = `stage-chip${i === clamped ? ' active' : i < clamped ? ' done' : ''}`;
    chip.textContent = item.move;
    chip.title = `Step ${item.stepNumber}: ${item.headline}`;
    chip.onclick = () => {
      stopAutoplay();
      showGuidedStep(i, { speak: true });
    };
    dom.currentStageRibbon.appendChild(chip);
  }

  if (speak && dom.chkVoiceGuide.checked) {
    speakInstruction(st.voice);
  }

  runStepDemoAnimation(st);
}

async function runStepDemoAnimation(step) {
  const token = ++state.loopToken;
  const view = state.guideCube3d;
  if (!view) return;

  const playOnce = async () => {
    if (token !== state.loopToken || state.view !== 'guide') return false;
    view.setState(step.stateBefore);
    view.setGuideArrow(step.move);
    await wait(650);
    if (token !== state.loopToken || state.view !== 'guide') return false;

    await view.animateMove(step.move, 760);
    if (token !== state.loopToken || state.view !== 'guide') return false;
    view.setGuideArrow(null);
    await wait(780);
    return token === state.loopToken && state.view === 'guide';
  };

  while (await playOnce()) {
    if (!state.loopDemoEnabled || state.autoPlayActive) break;
  }

  if (token === state.loopToken && state.view === 'guide' && !state.loopDemoEnabled) {
    view.setState(step.stateBefore);
    view.setGuideArrow(step.move);
  }
}

function speakInstruction(text) {
  if (!('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = 0.98;
    window.speechSynthesis.speak(utter);
  } catch {
    // Ignore speech synthesis restrictions
  }
}

function startAutoplay() {
  if (!state.solution) return;
  state.autoPlayActive = true;
  dom.btnAutoplay.textContent = '⏸ Pause Auto';
  dom.btnAutoplay.classList.add('btn-primary');

  const next = () => {
    if (!state.autoPlayActive || state.view !== 'guide') return;
    const ms = parseInt(dom.autoplayPace.value, 10) || 2400;
    state.autoPlayTimer = setTimeout(() => {
      if (!state.autoPlayActive || state.view !== 'guide') return;
      if (state.stepIdx + 1 < state.solution.steps.length) {
        showGuidedStep(state.stepIdx + 1, { speak: true });
        next();
      } else {
        stopAutoplay();
        setView('done');
      }
    }, ms);
  };
  next();
}

function stopAutoplay() {
  state.autoPlayActive = false;
  clearTimeout(state.autoPlayTimer);
  dom.btnAutoplay.textContent = '▶ Auto-Advance';
  dom.btnAutoplay.classList.remove('btn-primary');
}

function renderDoneScreen() {
  const sol = state.solution;
  if (sol) {
    dom.doneSummary.textContent = `Awesome job! You solved the ${sol.pattern?.name || "Rubik's Cube"} in ${sol.steps.length} guided steps.`;
  }
  if (!state.doneCube3d) {
    state.doneCube3d = new Cube3DView(dom.doneCube3d, {
      yaw: -0.58,
      pitch: 0.44,
      scale: 0.26,
      interactive: true,
    });
  }
  state.doneCube3d.setState(sol ? sol.finalCube : new CubeState());
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ============================================================================
// Event Bindings
// ============================================================================
function initEvents() {
  dom.wfSteps.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!btn.disabled) setView(btn.dataset.view);
    });
  });

  dom.btnHeaderExample.addEventListener('click', loadExampleSixPhotos);
  dom.btnExampleHero.addEventListener('click', loadExampleSixPhotos);

  // Camera
  dom.btnStartCamHero.addEventListener('click', () => startCamera(dom.camSelect.value || null));
  dom.btnToggleCam.addEventListener('click', () => {
    if (state.stream) stopCamera();
    else startCamera(dom.camSelect.value || null);
  });
  dom.camSelect.addEventListener('change', () => {
    if (state.stream) startCamera(dom.camSelect.value || null);
  });
  dom.chkCamMirror.addEventListener('change', () => {
    dom.camBox.classList.toggle('mirrored', dom.chkCamMirror.checked);
  });

  // Photo Capture & Upload
  dom.btnTakePhoto.addEventListener('click', takePhotoFromCamera);
  dom.chkFastScan.addEventListener('change', renderCaptureUI);
  dom.btnFinishScan.addEventListener('click', () => state.recorder?.finish());
  dom.inputUploadActive.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) loadPhotoFileForFace(file, FACE_SPECS[state.activeSlotIdx].face);
    e.target.value = '';
  });
  dom.btnClearPhotos.addEventListener('click', () => {
    state.photos = {};
    state.photoUrls = {};
    state.postProcResult = null;
    state.activeSlotIdx = 0;
    resetGridBoxes();
    restartSweep();
    renderCaptureUI();
  });

  dom.btnProcessPhotos.addEventListener('click', runPhotoPostProcessing);
  dom.btnManualSkip.addEventListener('click', () => {
    state.cube = new CubeState();
    state.postProcResult = null;
    setView('review');
    renderReviewUI();
  });

  // Post-processing Review controls
  dom.btnBackToCapture.addEventListener('click', () => setView('capture'));
  dom.btnRerunPp.addEventListener('click', () => {
    state.manualGridSet.clear();
    // Look for the grids again, except where a scan already merged many frames
    for (const f of PHOTO_FACES) if (!state.autoGrids[f]?.patches) delete state.autoGrids[f];
    runPhotoPostProcessing();
  });
  for (const chk of [dom.chkPpAutogrid, dom.chkPpWb, dom.chkPpExp, dom.chkPpRepair, dom.chkPpLockCenters]) {
    chk.addEventListener('change', () => {
      if (PHOTO_FACES.every((f) => state.photos[f])) runPhotoPostProcessing();
    });
  }

  dom.paintPalette.querySelectorAll('.paint-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedPaintColor = btn.dataset.color;
      dom.paintPalette.querySelectorAll('.paint-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderInteractiveCubeMap();
    });
  });

  dom.btnFillSolved.addEventListener('click', () => {
    state.cube = new CubeState();
    renderReviewUI();
  });

  dom.btnSolveCube.addEventListener('click', startGuidedSolver);
  dom.btnSolveCubeTop.addEventListener('click', startGuidedSolver);

  // Modal Grid Aligner drag, zoom & tilt
  const mc = dom.modalGridCanvas;
  const getRelPt = (e) => {
    const rect = mc.getBoundingClientRect();
    const pt = e.touches ? e.touches[0] : e;
    return { x: (pt.clientX - rect.left) / rect.width, y: (pt.clientY - rect.top) / rect.height };
  };
  const onDown = (e) => {
    if (!state.modalTempBox) return;
    state.modalDragging = true;
    const pt = getRelPt(e);
    state.modalDragStart = { px: pt.x, py: pt.y, cx: state.modalTempBox.cx, cy: state.modalTempBox.cy };
  };
  const onMove = (e) => {
    if (!state.modalDragging || !state.modalTempBox) return;
    const pt = getRelPt(e);
    state.modalTempBox.cx = Math.max(0.15, Math.min(0.85, state.modalDragStart.cx + (pt.x - state.modalDragStart.px)));
    state.modalTempBox.cy = Math.max(0.15, Math.min(0.85, state.modalDragStart.cy + (pt.y - state.modalDragStart.py)));
    renderModalGridCanvas();
  };
  const onUp = () => { state.modalDragging = false; };

  mc.addEventListener('mousedown', onDown);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  mc.addEventListener('touchstart', onDown, { passive: true });
  window.addEventListener('touchmove', onMove, { passive: true });
  window.addEventListener('touchend', onUp);

  dom.sliderGridSize.addEventListener('input', () => {
    if (!state.modalTempBox) return;
    state.modalTempBox.size = parseFloat(dom.sliderGridSize.value);
    dom.lblGridSize.textContent = `${Math.round(state.modalTempBox.size * 100)}%`;
    renderModalGridCanvas();
  });
  dom.sliderGridAngle.addEventListener('input', () => {
    if (!state.modalTempBox) return;
    const deg = parseFloat(dom.sliderGridAngle.value);
    state.modalTempBox.angle = (deg * Math.PI) / 180;
    dom.lblGridAngle.textContent = `${deg}°`;
    renderModalGridCanvas();
  });
  dom.btnResetGridBox.addEventListener('click', () => {
    state.modalTempBox = { cx: 0.5, cy: 0.5, size: 0.54, angle: 0 };
    dom.sliderGridSize.value = '0.54';
    dom.lblGridSize.textContent = '54%';
    dom.sliderGridAngle.value = '0';
    dom.lblGridAngle.textContent = '0°';
    renderModalGridCanvas();
  });
  dom.btnCloseModal.addEventListener('click', closeGridAdjustModal);
  dom.btnCancelModal.addEventListener('click', closeGridAdjustModal);
  dom.btnSaveGridBox.addEventListener('click', () => {
    if (state.modalFace && state.modalTempBox) {
      state.gridBoxes[state.modalFace] = { ...state.modalTempBox };
      state.manualGridSet.add(state.modalFace);
      closeGridAdjustModal();
      runPhotoPostProcessing();
    }
  });

  // Guided Solver controls
  dom.btnBackToReview.addEventListener('click', () => setView('review'));
  dom.btnResetCubeAngle.addEventListener('click', () => state.guideCube3d?.resetCamera());
  dom.btnToggleLoop.addEventListener('click', () => {
    state.loopDemoEnabled = !state.loopDemoEnabled;
    dom.btnToggleLoop.textContent = state.loopDemoEnabled ? '⏸ Pause Demo Loop' : '▶ Loop Turn Demo';
    if (state.solution) runStepDemoAnimation(state.solution.steps[state.stepIdx]);
  });
  dom.btnGuidePrev.addEventListener('click', () => { stopAutoplay(); showGuidedStep(state.stepIdx - 1, { speak: true }); });
  dom.btnGuideReplay.addEventListener('click', () => {
    if (!state.solution) return;
    const st = state.solution.steps[state.stepIdx];
    if (dom.chkVoiceGuide.checked) speakInstruction(st.voice);
    runStepDemoAnimation(st);
  });
  dom.btnGuideNext.addEventListener('click', () => { stopAutoplay(); showGuidedStep(state.stepIdx + 1, { speak: true }); });
  dom.btnAutoplay.addEventListener('click', () => {
    if (state.autoPlayActive) stopAutoplay();
    else startAutoplay();
  });

  // Done screen
  dom.btnDoneReview.addEventListener('click', () => {
    setView('guide');
    showGuidedStep(Math.max(0, (state.solution?.steps.length || 1) - 1), { speak: false });
  });
  dom.btnDoneNew.addEventListener('click', () => {
    state.photos = {};
    state.photoUrls = {};
    state.postProcResult = null;
    state.activeSlotIdx = 0;
    resetGridBoxes();
    restartSweep();
    renderCaptureUI();
    setView('capture');
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (!dom.gridModal.classList.contains('hidden')) {
      if (e.key === 'Escape') closeGridAdjustModal();
      return;
    }
    if (state.view === 'capture') {
      if ((e.code === 'Space' || e.code === 'Enter') && !dom.btnTakePhoto.disabled && e.target.tagName !== 'BUTTON') {
        e.preventDefault();
        takePhotoFromCamera();
      }
      return;
    }
    if (state.view === 'guide') {
      if (e.code === 'Space' || e.code === 'ArrowRight') {
        e.preventDefault();
        stopAutoplay();
        showGuidedStep(state.stepIdx + 1, { speak: true });
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        stopAutoplay();
        showGuidedStep(state.stepIdx - 1, { speak: true });
      } else if (e.key === 'r' || e.key === 'R') {
        if (state.solution) runStepDemoAnimation(state.solution.steps[state.stepIdx]);
      }
    }
  });
}

// Initialize
resetGridBoxes();
renderCaptureUI();
initEvents();
populateCameras();
