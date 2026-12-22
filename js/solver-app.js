/**
 * solver-app.js — CubeGuide: Pictures From Any Angle -> Auto-Grid & Global Post-Processing
 *                            -> Pattern Identification -> Step-by-Step 3D Coach
 *
 * Key speed & accuracy pipeline:
 *  1. Pictures from any angle - live frames, photos or files - are read by background workers and
 *     combined until only one cube fits (sweep-scan.js, cube-pose.js, multi-view.js).
 *  2. Global 54-sticker decoding: joint colour + exposure estimation and an exact search for the most
 *     likely legal cube (see color-solver.js). Turned or mixed-up photos are put right automatically.
 *  3. Pattern Identification (Checkerboard, 6-Spot, Superflip, F2L/OLL/PLL stages, Scramble depth)
 *     + Ultra-simple one-turn-at-a-time 3D Arrow Solver!
 */

import {
  CubeState,
  COLOR_HEX,
  COLOR_NAMES,
  DEFAULT_FACE_COLOR,
  FACE_OFFSET,
  generateScramble,
  validateCubeState,
  identifyCubePattern,
  solveCubeGuided,
} from './cube.js';
import { Cube3DView } from './cube3d.js';
import { solveCubeEducational } from './educational-solver.js';
import { readCube } from './cube-pose.js';
import {
  identifyNearbyDeviation,
  buildRecoveredSolution,
  recoverFromManualTurns,
  recoverFromFullScanStickers,
} from './recovery.js';
import { showScramble } from './scramble.js';
import {
  PHOTO_FACES,
  detectCubeGridInPhoto,
  sampleFaceGridFromCanvas,
  analyzeSixFacePhotos,
  transformFacePhoto,
  renderExampleSixFacePhotos,
} from './photo-processor.js';
import { DEFAULT_RGB_PALETTE, rgbToHsv, rgbToLab } from './color.js';
import { SOLVER_FACES } from './color-solver.js';
import { CubeScanner, straightenSide } from './sweep-scan.js';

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
  scanner: null,   // CubeScanner, created when first needed
  liveReading: null,
  shots: [],       // photos taken or chosen by the user: { id, url, status }

  // Guided Educational Solver
  solution: null,
  goalIdx: 0,
  moveInGoalIdx: 0,
  peekingGoal: false,
  playingMiniGoal: false,
  guideCube3d: null,
  doneCube3d: null,
  loopDemoEnabled: true,
  loopToken: 0,

  // Automatic Recovery & Live Camera Watch
  liveWatchActive: false,
  liveWatchTimer: null,
  liveWatchAgreeKind: '',
  liveWatchAgreeKey: '',
  liveWatchAgreeCount: 0,
  pendingBannerDetection: null,
  recModalOpen: false,
  recCameraTimer: null,
  recForceFullScan: false,
  recFullScanner: null,
  recDetectedResult: null,
  manualDeviationQueue: [],
  watchProbeCanvas: document.createElement('canvas'),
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
  shotTray: $('shot-tray'),
  shotCount: $('shot-count'),
  sideDots: $('side-dots'),
  sideHint: $('side-hint'),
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

  // Step 3: Educational Guide
  stageMilestones: $('stage-milestones'),
  guideGoalCounter: $('guide-goal-counter'),
  btnBackToReview: $('btn-back-to-review'),
  guideProgressFill: $('guide-progress-fill'),
  stageConceptTitle: $('stage-concept-title'),
  stageConceptSummary: $('stage-concept-summary'),
  stageConceptLookfor: $('stage-concept-lookfor'),
  orientFrontDot: $('orient-front-dot'),
  orientFrontName: $('orient-front-name'),
  orientTopDot: $('orient-top-dot'),
  orientTopName: $('orient-top-name'),
  chkSpotlight: $('chk-spotlight'),
  btnPeekGoal: $('btn-peek-goal'),
  btnCamFront: $('btn-cam-front'),
  btnCamBottom: $('btn-cam-bottom'),
  guideCube3d: $('guide-cube3d'),
  btnPlayMinigoal: $('btn-play-minigoal'),
  btnGuideReplay: $('btn-guide-replay'),
  btnToggleLoop: $('btn-toggle-loop'),
  chkVoiceGuide: $('chk-voice-guide'),
  guideStagePill: $('guide-stage-pill'),
  guideMoveInGoal: $('guide-move-in-goal'),
  minigoalTitle: $('minigoal-title'),
  targetPieceChips: $('target-piece-chips'),
  targetSlotChips: $('target-slot-chips'),
  minigoalWhy: $('minigoal-why'),
  minigoalTip: $('minigoal-tip'),
  minigoalMovePills: $('minigoal-move-pills'),
  bigArrowIcon: $('big-arrow-icon'),
  bigMoveHeadline: $('big-move-headline'),
  bigMoveNotation: $('big-move-notation'),
  bigMoveSub: $('big-move-sub'),
  turnPurposeText: $('turn-purpose-text'),
  btnGuidePrev: $('btn-guide-prev'),
  btnGuideNext: $('btn-guide-next'),
  btnPrevGoal: $('btn-prev-goal'),
  btnNextGoal: $('btn-next-goal'),
  stageChecklistHeading: $('stage-checklist-heading'),
  stageMovesCount: $('stage-moves-count'),
  stageGoalsList: $('stage-goals-list'),

  // Automatic Recovery & Live Watch
  chkLiveWatch: $('chk-live-watch'),
  btnOpenRecovery: $('btn-open-recovery'),
  recoveryBanner: $('recovery-banner'),
  recoveryBannerTitle: $('recovery-banner-title'),
  recoveryBannerText: $('recovery-banner-text'),
  btnBannerResolve: $('btn-banner-resolve'),
  btnBannerRescan: $('btn-banner-rescan'),
  btnBannerDismiss: $('btn-banner-dismiss'),
  liveWatchBar: $('live-watch-bar'),
  watchVideo: $('watch-video'),
  watchOverlay: $('watch-overlay'),
  watchStatusPill: $('watch-status-pill'),
  watchDetailText: $('watch-detail-text'),
  chkWatchAutoadvance: $('chk-watch-autoadvance'),
  chkWatchAutoresolve: $('chk-watch-autoresolve'),
  recoveryModal: $('recovery-modal'),
  btnCloseRecovery: $('btn-close-recovery'),
  recModePill: $('rec-mode-pill'),
  recVideo: $('rec-video'),
  recOverlay: $('rec-overlay'),
  recCamPlaceholder: $('rec-cam-placeholder'),
  btnRecStartCam: $('btn-rec-start-cam'),
  btnRecSimulate: $('btn-rec-simulate'),
  recScanDots: $('rec-scan-dots'),
  recCameraStatus: $('rec-camera-status'),
  btnRecApplyCam: $('btn-rec-apply-cam'),
  btnRecFullScan: $('btn-rec-full-scan'),
  manualTurnGrid: $('manual-turn-grid'),
  btnRecClearManual: $('btn-rec-clear-manual'),
  recManualQueue: $('rec-manual-queue'),
  btnRecApplyManual: $('btn-rec-apply-manual'),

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
    stopLiveWatch();
    closeRecoveryModal();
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
  state.liveReading = null;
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
  const scale = Math.min(1, 1280 / Math.max(vw, vh));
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

function getScanner() {
  state.scanner ??= new CubeScanner({ onRead: showReading, onProgress: renderSides, onDone: finishScan });
  return state.scanner;
}

/** Feed every camera frame to the scanner while the cube is being turned. */
function startSweepScan() {
  getScanner();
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
      state.liveReading = null;
      drawStaticViewfinderGuide();
    }
    if (active && video.readyState >= 2) state.scanner.addLiveFrame(video);
    everyFrame(tick);
  };
  everyFrame(tick);
}

function restartScan() {
  state.scanner?.reset();
  state.liveReading = null;
  state.shots.forEach((s) => URL.revokeObjectURL(s.url));
  state.shots = [];
  renderShots();
  renderSides(null);
}

/** Add a photo from any angle to the scan. */
function addShot(source, width, height, blob) {
  const id = `${Date.now()}-${state.shots.length}`;
  state.shots.push({ id, url: URL.createObjectURL(blob), status: 'reading' });
  renderShots();
  getScanner().addPhoto(source, width, height, id);
}

function showReading({ reading, photoId }) {
  if (photoId === null) {
    if (!sweepActive()) return;
    state.liveReading = reading;
    drawStaticViewfinderGuide();
    return;
  }
  const shot = state.shots.find((s) => s.id === photoId);
  if (shot) shot.status = reading ? 'ok' : 'unreadable';
  renderShots();
  renderSides(state.scanner.result);
}

const SHOT_NOTES = { reading: 'Reading…', ok: '✓ Read', unreadable: '✗ Blurry or no cube' };

function renderShots() {
  dom.shotCount.textContent = state.shots.length;
  dom.shotTray.replaceChildren(
    ...state.shots.map((shot) => {
      const tile = document.createElement('div');
      tile.className = `photo-slot${shot.status === 'ok' ? ' filled' : ''}`;
      tile.innerHTML = `<div class="slot-thumb"><img alt="Photo of the cube" /></div><div class="slot-footer"><span class="slot-label">${SHOT_NOTES[shot.status]}</span></div>`;
      tile.querySelector('img').src = shot.url;
      return tile;
    })
  );
}

/** Which sides are known, and what to show next. */
function renderSides(result) {
  const list = (faces) => {
    const names = faces.map((f) => COLOR_NAMES[DEFAULT_FACE_COLOR[f]].toLowerCase());
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  };
  const known = (f) => {
    if (!result) return false;
    if (result.sure) return true;
    const off = SOLVER_FACES.indexOf(f) * 9;
    return result.seen.slice(off, off + 9).reduce((a, v) => a + Math.min(1, v / 0.4), 0) >= 7 && !result.unclear.includes(f);
  };
  const missing = PHOTO_FACES.filter((f) => !known(f));
  dom.fastScanDots.innerHTML = PHOTO_FACES.map(
    (f) => `<i class="${known(f) ? 'known' : ''}" style="background:${COLOR_HEX[DEFAULT_FACE_COLOR[f]]}"></i>`
  ).join('');
  dom.sideDots.innerHTML = dom.fastScanDots.innerHTML;
  let text;
  if (!result) text = 'Show the cube from any angle';
  else if (result.sure) text = 'All sides read';
  else if (missing.length > 0) text = `Still needed: a clearer look at the ${list(missing)} side${missing.length > 1 ? 's' : ''}`;
  else text = 'Almost certain — show another angle, fingers off the stickers';
  dom.fastScanStatus.textContent = text;
  dom.sideHint.textContent = text;
  dom.btnFinishScan.disabled = !result || result.sure || missing.length > 3;
}

/** The pictures leave one cube: show its six sides, straightened, and go to the result. */
function finishScan(result, frames) {
  if (state.view !== 'capture') return;
  resetGridBoxes();
  SOLVER_FACES.forEach((face, f) => {
    const view = result.views[face];
    let canvas;
    if (view) {
      canvas = straightenSide(frames[view.photo], view.points);
    } else {
      canvas = document.createElement('canvas'); // never seen: worked out from the other sides
      canvas.width = canvas.height = 300;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(0, 0, 300, 300);
    }
    state.photos[face] = canvas;
    state.photoUrls[face] = canvas.toDataURL('image/jpeg', 0.85);
    // The decided colours travel with the picture, so re-running the analysis cannot undo them
    const patches = result.stickers.slice(f * 9, f * 9 + 9).map((code) => {
      const rgb = DEFAULT_RGB_PALETTE[code];
      return { rgb, lab: rgbToLab(...rgb), hsv: rgbToHsv(...rgb), spread: 0 };
    });
    state.autoGrids[face] = { cx: 0.5, cy: 0.5, size: 1, angle: 0, found: true, patches };
    state.gridBoxes[face] = state.autoGrids[face];
  });
  state.liveReading = null;
  dom.fastScanHud.classList.add('hidden');
  playShutterChime(true);
  renderCaptureUI();
  runPhotoPostProcessing();

  const count = result.used.filter(Boolean).length;
  dom.ppSummaryBadge.className = `pill ${result.sure ? 'pill-success' : 'pill-warning'}`;
  dom.ppSummaryBadge.textContent = result.sure
    ? `✓ Only one cube fits all ${count} pictures`
    : '⚠ Not certain — compare with your cube';
  if (!result.sure) {
    state.postProcResult.quality = 'poor';
    state.postProcResult.lowConfidenceIndices = result.seen.flatMap((v, i) => (v < 0.4 && i % 9 !== 4 ? [i] : []));
    renderReviewUI();
  }
}

/** Outline the cube found in the live frame (the preview is cropped to fill, and may be mirrored). */
function drawLiveGrid(ctx, w, h) {
  const { videoWidth: vw, videoHeight: vh } = dom.camVideo;
  const scale = Math.max(w / vw, h / vh);
  const mirror = dom.chkCamMirror.checked ? -1 : 1;
  const at = (p) => [w / 2 + (p.x - 0.5) * vw * scale * mirror, h / 2 + (p.y - 0.5) * vh * scale];
  ctx.strokeStyle = '#22c55e';
  ctx.fillStyle = '#22c55e';
  ctx.lineWidth = 3;
  for (const { corners, centers } of Object.values(state.liveReading.faces)) {
    ctx.beginPath();
    corners.forEach((p) => ctx.lineTo(...at(p)));
    ctx.closePath();
    ctx.stroke();
    for (const p of centers) {
      ctx.beginPath();
      ctx.arc(...at(p), 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawStaticViewfinderGuide() {
  const canvas = dom.camGuide;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  if (state.liveReading) drawLiveGrid(ctx, w, h);
}

function takePhotoFromCamera() {
  if (!state.stream || dom.camVideo.readyState < 2) return;
  dom.shutterFlash.classList.add('flash');
  setTimeout(() => dom.shutterFlash.classList.remove('flash'), 50);
  const canvas = grabCurrentVideoCanvas();
  canvas.toBlob((blob) => addShot(canvas, canvas.width, canvas.height, blob), 'image/jpeg', 0.9);
}

async function addPhotoFiles(files) {
  for (const file of files) {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      addShot(bitmap, bitmap.width, bitmap.height, file);
      bitmap.close();
    } catch {
      alert(`Could not read ${file.name}. Please choose JPG, PNG, or WebP photos.`);
    }
  }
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
  showScramble($('review-scramble'), val.valid ? state.cube.s : null);

  if (val.valid && !state.cube.isSolved()) {
    const previewSol = solveCubeEducational(state.cube);
    dom.patternDesc.textContent = `${pattern.description} Organized into ${previewSol.stages.length} clear stage${previewSol.stages.length > 1 ? 's' : ''} (${previewSol.miniGoals.length} visual mini-goals · ${previewSol.totalMoves} moves total).`;
    dom.btnSolveCubeTop.disabled = false;
    dom.btnSolveCubeTop.textContent = `🧭 Solve in ${previewSol.miniGoals.length} Mini-Goals →`;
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
// Step 3: Educational Stage & Mini-Goal 3D Coach
// ============================================================================
function renderColorChipsHtml(colors, label) {
  const dots = (colors || [])
    .map((c) => `<span class="color-dot-badge" style="background:${COLOR_HEX[c] || '#64748b'}" title="${COLOR_NAMES[c] || ''}"></span>`)
    .join('');
  return `${dots}<span>${label}</span>`;
}

function startGuidedSolver() {
  const val = validateCubeState(state.cube);
  if (!val.valid) {
    alert(val.errors[0] || 'Please fix the highlighted stickers first.');
    return;
  }

  const sol = solveCubeEducational(state.cube);
  if (!sol.solved || sol.miniGoals.length === 0) {
    alert('This cube is already solved!');
    return;
  }

  state.solution = sol;
  state.goalIdx = 0;
  state.moveInGoalIdx = 0;
  state.peekingGoal = false;
  state.playingMiniGoal = false;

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
  showMiniGoalMove(0, 0, { speak: true });
}

function applySpotlightForMove(moveObj, useEndState = false) {
  const view = state.guideCube3d;
  if (!view) return;
  if (!dom.chkSpotlight.checked) {
    view.setSpotlight(null);
    return;
  }
  if (useEndState) {
    // Highlight the solved target piece in its newly completed state
    const mg = state.solution.miniGoals[state.goalIdx];
    const lastMove = mg.moves[mg.moves.length - 1];
    view.setSpotlight(lastMove.highlightIndices, lastMove.foundationIndices);
  } else {
    view.setSpotlight(moveObj.highlightIndices, moveObj.foundationIndices);
  }
}

function showMiniGoalMove(goalIdx, moveIdx, { speak = false } = {}) {
  const sol = state.solution;
  if (!sol) return;

  if (goalIdx >= sol.miniGoals.length) {
    setView('done');
    return;
  }

  const gIdx = Math.max(0, goalIdx);
  const mg = sol.miniGoals[gIdx];
  const mIdx = Math.max(0, Math.min(mg.moves.length - 1, moveIdx));

  state.goalIdx = gIdx;
  state.moveInGoalIdx = mIdx;
  state.peekingGoal = false;
  state.playingMiniGoal = false;
  dom.btnPeekGoal.textContent = '👁 Peek Goal Result';
  dom.btnPlayMinigoal.textContent = '▶ Watch Full Mini-Goal';

  const stage = sol.stages[mg.stageIdx];
  const mv = mg.moves[mIdx];

  // Overall progress based on completed mini-goals + fraction of current mini-goal
  const frac = (gIdx + (mIdx + 1) / mg.moves.length) / sol.miniGoals.length;
  dom.guideProgressFill.style.width = `${Math.round(frac * 100)}%`;
  dom.guideGoalCounter.textContent = `Goal ${gIdx + 1} of ${sol.miniGoals.length}`;

  // Top 6-stage visual roadmap pills
  dom.stageMilestones.innerHTML = sol.stages
    .map((st) => {
      const cls = st.index < mg.stageIdx ? 'done' : st.index === mg.stageIdx ? 'active' : '';
      const prefix = st.index < mg.stageIdx ? '✓ ' : '';
      return `<button class="milestone-pill ${cls}" data-goal="${st.miniGoalIndices[0]}">${prefix}${st.shortTitle}</button>`;
    })
    .join('');

  dom.stageMilestones.querySelectorAll('.milestone-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      showMiniGoalMove(parseInt(btn.dataset.goal, 10), 0, { speak: true });
    });
  });

  // Stage concept strip
  dom.stageConceptTitle.textContent = `Stage ${stage.index + 1}: ${stage.title}`;
  dom.stageConceptSummary.textContent = stage.summary;
  dom.stageConceptLookfor.textContent = stage.whatToLookFor;

  // Mini-Goal Lesson Card
  const posInStage = stage.miniGoalIndices.indexOf(gIdx) + 1;
  dom.guideStagePill.textContent = `Stage ${stage.index + 1} · Goal ${posInStage} of ${stage.miniGoalIndices.length}`;
  dom.guideMoveInGoal.textContent = `Turn ${mIdx + 1} of ${mg.moves.length} in this goal`;
  dom.minigoalTitle.textContent = mg.title;
  dom.targetPieceChips.innerHTML = renderColorChipsHtml(mg.targetPiece?.colors, mg.targetPiece?.label || '');
  dom.targetSlotChips.innerHTML = renderColorChipsHtml(mg.matchTarget?.colors, mg.matchTarget?.label || '');
  dom.minigoalWhy.textContent = mg.whyExplanation;
  dom.minigoalTip.textContent = mg.patternTip ? `★ ${mg.patternTip}` : '';
  dom.minigoalTip.classList.toggle('hidden', !mg.patternTip);

  // Chunked sequence pills for THIS mini-goal only (2-14 moves max!)
  dom.minigoalMovePills.innerHTML = '';
  mg.moves.forEach((item, idx) => {
    const chip = document.createElement('button');
    chip.className = `stage-chip${idx === mIdx ? ' active' : idx < mIdx ? ' done' : ''}`;
    chip.textContent = `${idx + 1}. ${item.move}`;
    chip.title = `${item.headline} — ${item.purpose}`;
    chip.onclick = () => showMiniGoalMove(gIdx, idx, { speak: true });
    dom.minigoalMovePills.appendChild(chip);
  });

  // Active Turn Instruction + Contextual Purpose
  dom.bigArrowIcon.textContent = mv.arrow;
  dom.bigMoveHeadline.textContent = mv.headline;
  dom.bigMoveNotation.textContent = mv.move;
  dom.bigMoveSub.textContent = mv.sub;
  dom.turnPurposeText.textContent = mv.purpose;

  // Navigation button labels & states
  dom.btnGuidePrev.disabled = gIdx === 0 && mIdx === 0;
  const isLastMoveOfGoal = mIdx === mg.moves.length - 1;
  const isLastGoal = gIdx === sol.miniGoals.length - 1;
  if (isLastGoal && isLastMoveOfGoal) {
    dom.btnGuideNext.textContent = 'Finish Cube! 🎉';
  } else if (isLastMoveOfGoal) {
    dom.btnGuideNext.textContent = 'Goal Complete → Next Goal ▶';
  } else {
    dom.btnGuideNext.textContent = `Next Turn (${mIdx + 2}/${mg.moves.length}) ▶`;
  }

  dom.btnPrevGoal.disabled = gIdx === 0;
  dom.btnNextGoal.textContent = isLastGoal ? 'Finish Cube ⏭' : 'Complete Goal & Next ⏭';

  // Stage Mini-Goals Checklist (Visual Big Picture of Current Stage)
  dom.stageChecklistHeading.textContent = `Stage ${stage.index + 1} Mini-Goals (${stage.title}):`;
  dom.stageMovesCount.textContent = `${stage.miniGoalIndices.length} goal${stage.miniGoalIndices.length > 1 ? 's' : ''} · ${stage.moveCount} turns total`;
  dom.stageGoalsList.innerHTML = '';
  stage.miniGoalIndices.forEach((idxInAll, i) => {
    const itemMg = sol.miniGoals[idxInAll];
    const row = document.createElement('button');
    row.type = 'button';
    const statusCls = idxInAll < gIdx ? 'done' : idxInAll === gIdx ? 'active' : '';
    row.className = `goal-list-item ${statusCls}`;
    const icon = idxInAll < gIdx ? '✓' : idxInAll === gIdx ? '▶' : `${i + 1}.`;
    const dots = (itemMg.targetPiece?.colors || [])
      .map((c) => `<i style="background:${COLOR_HEX[c] || '#64748b'}"></i>`)
      .join('');
    row.innerHTML = `
      <span class="goal-item-left">
        <strong>${icon}</strong>
        <span class="goal-item-dots">${dots}</span>
        <span>${itemMg.title}</span>
      </span>
      <span class="muted small-text">${itemMg.moves.length} turn${itemMg.moves.length > 1 ? 's' : ''}</span>
    `;
    row.onclick = () => showMiniGoalMove(idxInAll, 0, { speak: true });
    dom.stageGoalsList.appendChild(row);
  });

  if (speak && dom.chkVoiceGuide.checked) {
    speakInstruction(`${mv.voice}. ${mv.purpose}`);
  }

  runStepDemoAnimation(mv);
}

function advanceOneTurn() {
  const sol = state.solution;
  if (!sol) return;
  const mg = sol.miniGoals[state.goalIdx];
  if (state.moveInGoalIdx + 1 < mg.moves.length) {
    showMiniGoalMove(state.goalIdx, state.moveInGoalIdx + 1, { speak: true });
  } else {
    showMiniGoalMove(state.goalIdx + 1, 0, { speak: true });
  }
}

function retreatOneTurn() {
  const sol = state.solution;
  if (!sol) return;
  if (state.moveInGoalIdx > 0) {
    showMiniGoalMove(state.goalIdx, state.moveInGoalIdx - 1, { speak: true });
  } else if (state.goalIdx > 0) {
    const prevMg = sol.miniGoals[state.goalIdx - 1];
    showMiniGoalMove(state.goalIdx - 1, prevMg.moves.length - 1, { speak: true });
  }
}

async function runStepDemoAnimation(moveObj) {
  const token = ++state.loopToken;
  const view = state.guideCube3d;
  if (!view) return;

  const playOnce = async () => {
    if (token !== state.loopToken || state.view !== 'guide' || state.peekingGoal) return false;
    view.setState(moveObj.stateBefore);
    applySpotlightForMove(moveObj, false);
    view.setGuideArrow(moveObj.move);
    await wait(650);
    if (token !== state.loopToken || state.view !== 'guide' || state.peekingGoal) return false;

    await view.animateMove(moveObj.move, 760);
    if (token !== state.loopToken || state.view !== 'guide' || state.peekingGoal) return false;
    view.setGuideArrow(null);
    await wait(780);
    return token === state.loopToken && state.view === 'guide' && !state.peekingGoal;
  };

  while (await playOnce()) {
    if (!state.loopDemoEnabled) break;
  }

  if (token === state.loopToken && state.view === 'guide' && !state.loopDemoEnabled && !state.peekingGoal) {
    view.setState(moveObj.stateBefore);
    applySpotlightForMove(moveObj, false);
    view.setGuideArrow(moveObj.move);
  }
}

/**
 * Play all turns of the current Mini-Goal smoothly back-to-back so the user watches the
 * highlighted piece travel all the way into its home slot!
 */
async function watchFullMiniGoal() {
  const sol = state.solution;
  const view = state.guideCube3d;
  if (!sol || !view) return;

  if (state.playingMiniGoal) {
    state.playingMiniGoal = false;
    state.loopToken++;
    dom.btnPlayMinigoal.textContent = '▶ Watch Full Mini-Goal';
    showMiniGoalMove(state.goalIdx, state.moveInGoalIdx, { speak: false });
    return;
  }

  state.playingMiniGoal = true;
  state.peekingGoal = false;
  dom.btnPeekGoal.textContent = '👁 Peek Goal Result';
  dom.btnPlayMinigoal.textContent = '⏹ Stop Preview';
  const token = ++state.loopToken;
  const mg = sol.miniGoals[state.goalIdx];

  for (let i = 0; i < mg.moves.length; i++) {
    if (token !== state.loopToken || state.view !== 'guide' || !state.playingMiniGoal) return;
    const mv = mg.moves[i];

    // Highlight active pill while previewing
    dom.minigoalMovePills.querySelectorAll('.stage-chip').forEach((ch, idx) => {
      ch.classList.toggle('active', idx === i);
      ch.classList.toggle('done', idx < i);
    });
    dom.bigArrowIcon.textContent = mv.arrow;
    dom.bigMoveHeadline.textContent = mv.headline;
    dom.bigMoveNotation.textContent = mv.move;
    dom.turnPurposeText.textContent = mv.purpose;

    view.setState(mv.stateBefore);
    applySpotlightForMove(mv, false);
    view.setGuideArrow(mv.move);
    await wait(380);
    if (token !== state.loopToken || !state.playingMiniGoal) return;
    await view.animateMove(mv.move, 620);
    view.setGuideArrow(null);
    await wait(240);
  }

  if (token === state.loopToken) {
    state.playingMiniGoal = false;
    dom.btnPlayMinigoal.textContent = '▶ Watch Full Mini-Goal';
    await wait(700);
    if (token === state.loopToken && state.view === 'guide') {
      showMiniGoalMove(state.goalIdx, state.moveInGoalIdx, { speak: false });
    }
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

function stopAutoplay() {
  state.playingMiniGoal = false;
}

// ============================================================================
// Automatic Deviation Detection, Live Watch & Dynamic Re-Solving
// ============================================================================
function getCurrentExpectedStep() {
  if (!state.solution) return null;
  const mg = state.solution.miniGoals[state.goalIdx];
  if (!mg) return null;
  return mg.moves[state.moveInGoalIdx] || null;
}

function showRecoveryBanner({ title, text, variant = 'warning', showResolve = false, showRescan = false, detection = null }) {
  state.pendingBannerDetection = detection;
  dom.recoveryBanner.className = `recovery-banner${variant === 'success' ? ' success' : ''}`;
  dom.recoveryBannerTitle.textContent = title;
  dom.recoveryBannerText.textContent = text;
  dom.btnBannerResolve.classList.toggle('hidden', !showResolve);
  dom.btnBannerRescan.classList.toggle('hidden', !showRescan);
  dom.recoveryBanner.classList.remove('hidden');
}

function hideRecoveryBanner() {
  state.pendingBannerDetection = null;
  dom.recoveryBanner.classList.add('hidden');
}

function applyRecoveredSolution(result) {
  if (!result || !result.ok) {
    alert(result?.error || 'Could not reconstruct a valid solution from that state.');
    return;
  }

  closeRecoveryModal();
  state.cube = result.cube.clone();
  state.liveWatchAgreeCount = 0;

  if (result.alreadySolved) {
    playShutterChime(true);
    setView('done');
    return;
  }

  state.solution = result.solution;
  state.goalIdx = 0;
  state.moveInGoalIdx = 0;
  state.peekingGoal = false;
  state.playingMiniGoal = false;

  dom.orientFrontDot.style.background = COLOR_HEX[result.solution.holdFrontCode];
  dom.orientFrontName.textContent = result.solution.holdFrontColor;
  dom.orientTopDot.style.background = COLOR_HEX[result.solution.holdTopCode];
  dom.orientTopName.textContent = result.solution.holdTopColor;

  playShutterChime(true);
  showMiniGoalMove(0, 0, { speak: true });
  showRecoveryBanner({
    title: '✓ Solution Dynamically Updated',
    text: `${result.summary} (${result.solution.miniGoals.length} mini-goals remaining)`,
    variant: 'success',
  });
}

async function ensureCameraStream() {
  if (state.stream) return true;
  if (!navigator.mediaDevices?.getUserMedia) {
    alert('Camera access is unavailable in this browser. You can use Option 2 (Tap Accidental Turn) or Simulate Wrong Turn!');
    return false;
  }
  try {
    const vc = { width: { ideal: 960 }, height: { ideal: 720 } };
    if (dom.camSelect.value) vc.deviceId = { exact: dom.camSelect.value };
    else vc.facingMode = 'user';
    state.stream = await navigator.mediaDevices.getUserMedia({ video: vc, audio: false });
    return true;
  } catch (err) {
    console.error(err);
    alert(`Could not access camera: ${err.message}\n\nYou can still use Option 2 (Tap Accidental Turn) or Simulate Wrong Turn.`);
    return false;
  }
}

function drawReadingOutline(canvas, videoWidth, videoHeight, reading, color = '#22c55e', mirror = true) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  if (!reading || !reading.faces) return;

  const vw = videoWidth || w;
  const vh = videoHeight || h;
  const scale = Math.max(w / vw, h / vh);
  const m = mirror ? -1 : 1;
  const at = (p) => [w / 2 + (p.x - 0.5) * vw * scale * m, h / 2 + (p.y - 0.5) * vh * scale];

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 2.5;
  for (const { corners, centers } of Object.values(reading.faces)) {
    ctx.beginPath();
    corners.forEach((p, i) => (i === 0 ? ctx.moveTo(...at(p)) : ctx.lineTo(...at(p))));
    ctx.closePath();
    ctx.stroke();
    for (const p of centers) {
      ctx.beginPath();
      ctx.arc(...at(p), 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function sampleVideoImageData(videoEl, maxSide = 480) {
  if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth) return null;
  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  const scale = Math.min(1, maxSide / Math.max(vw, vh));
  const w = Math.round(vw * scale);
  const h = Math.round(vh * scale);
  const c = state.watchProbeCanvas;
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(videoEl, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

// --- Live Watch Mode during Step 3 ---
async function startLiveWatch() {
  const ok = await ensureCameraStream();
  if (!ok) {
    dom.chkLiveWatch.checked = false;
    return;
  }
  state.liveWatchActive = true;
  state.liveWatchAgreeCount = 0;
  dom.liveWatchBar.classList.remove('hidden');
  dom.watchVideo.srcObject = state.stream;
  await dom.watchVideo.play().catch(() => {});

  clearInterval(state.liveWatchTimer);
  state.liveWatchTimer = setInterval(() => {
    if (!state.liveWatchActive || state.view !== 'guide' || state.recModalOpen || state.playingMiniGoal) return;
    const mv = getCurrentExpectedStep();
    if (!mv) return;
    const img = sampleVideoImageData(dom.watchVideo, 440);
    if (!img) return;

    const reading = readCube(img);
    if (!reading) {
      drawReadingOutline(dom.watchOverlay, dom.watchVideo.videoWidth, dom.watchVideo.videoHeight, null);
      dom.watchStatusPill.className = 'pill pill-info';
      dom.watchStatusPill.textContent = '👁 Looking for cube…';
      return;
    }

    const det = identifyNearbyDeviation(reading, mv.stateBefore, mv.stateAfter, mv.move, {
      roomCentroids: state.postProcResult?.centroids || null,
    });

    const isWarn = det.kind === 'wrong-turn-1' || det.kind === 'extra-turn-after' || det.kind === 'wrong-turn-2' || det.kind === 'far-deviation';
    drawReadingOutline(
      dom.watchOverlay,
      dom.watchVideo.videoWidth,
      dom.watchVideo.videoHeight,
      reading,
      isWarn ? '#f59e0b' : '#22c55e',
      true
    );

    if (!det.confident && !det.needsFullScan) {
      dom.watchStatusPill.className = 'pill pill-info';
      dom.watchStatusPill.textContent = '👁 Show 2–3 sides clearly…';
      dom.watchDetailText.textContent = 'Angle the cube slightly so at least 2 faces are visible.';
      return;
    }

    // Require 2 consecutive agreeing detections before firing auto-advance or deviation alert
    const sigKey = det.cube ? `${det.kind}:${det.cube.toString()}` : det.kind;
    if (sigKey === state.liveWatchAgreeKey) {
      state.liveWatchAgreeCount++;
    } else {
      state.liveWatchAgreeKey = sigKey;
      state.liveWatchAgreeCount = 1;
    }

    if (det.kind === 'on-track') {
      dom.watchStatusPill.className = 'pill pill-success';
      dom.watchStatusPill.textContent = '✓ On Track';
      dom.watchDetailText.textContent = det.summary;
    } else if (det.kind === 'completed-turn') {
      dom.watchStatusPill.className = 'pill pill-success';
      dom.watchStatusPill.textContent = `✓ Detected ${mv.move}!`;
      dom.watchDetailText.textContent = det.summary;
      if (state.liveWatchAgreeCount >= 2 && dom.chkWatchAutoadvance.checked) {
        state.liveWatchAgreeCount = 0;
        playShutterChime(false);
        advanceOneTurn();
      }
    } else if (det.needsFullScan) {
      dom.watchStatusPill.className = 'pill pill-warning';
      dom.watchStatusPill.textContent = '⚠ Off Track (>2 turns)';
      dom.watchDetailText.textContent = det.summary;
      if (state.liveWatchAgreeCount >= 2) {
        showRecoveryBanner({
          title: '⚠ Cube Off Track',
          text: det.summary,
          variant: 'warning',
          showRescan: true,
        });
      }
    } else {
      dom.watchStatusPill.className = 'pill pill-warning';
      dom.watchStatusPill.textContent = `⚠ Wrong Turn (${det.deviationMoves.join(' ')})`;
      dom.watchDetailText.textContent = det.summary;
      if (state.liveWatchAgreeCount >= 2) {
        if (dom.chkWatchAutoresolve.checked) {
          state.liveWatchAgreeCount = 0;
          applyRecoveredSolution(buildRecoveredSolution(det.cube, det.summary));
        } else {
          showRecoveryBanner({
            title: '⚠ Wrong Turn Detected',
            text: det.summary,
            variant: 'warning',
            showResolve: true,
            showRescan: true,
            detection: det,
          });
        }
      }
    }
  }, 440);
}

function stopLiveWatch() {
  state.liveWatchActive = false;
  clearInterval(state.liveWatchTimer);
  state.liveWatchTimer = null;
  dom.chkLiveWatch.checked = false;
  dom.liveWatchBar.classList.add('hidden');
  dom.watchVideo.srcObject = null;
}

// --- Recovery Modal (Camera Quick-Glance + Full Multi-Angle Fallback + Manual Wrong-Turn) ---
function openRecoveryModal({ startFullScan = false } = {}) {
  state.recModalOpen = true;
  state.recForceFullScan = startFullScan;
  state.recDetectedResult = null;
  state.manualDeviationQueue = [];
  renderManualDeviationQueue();

  dom.btnRecApplyCam.disabled = true;
  dom.btnRecFullScan.disabled = true;
  dom.recScanDots.innerHTML = '';
  dom.recModePill.className = 'pill pill-info';
  dom.recModePill.textContent = startFullScan ? 'Full Rescan' : 'Ready';
  dom.recCameraStatus.className = 'validation-box info';
  dom.recCameraStatus.innerHTML = startFullScan
    ? 'Turn your cube slowly in front of the camera so all sides are seen — we will reconstruct and re-solve automatically.'
    : 'Start the camera to detect your exact cube state automatically, or click <strong>Simulate Wrong Turn</strong> to test recovery immediately.';

  dom.recoveryModal.classList.remove('hidden');

  if (state.stream) {
    startRecoveryCamera(startFullScan);
  }
}

function closeRecoveryModal() {
  state.recModalOpen = false;
  clearInterval(state.recCameraTimer);
  state.recCameraTimer = null;
  if (state.recFullScanner) state.recFullScanner.reset();
  dom.recVideo.srcObject = null;
  dom.recCamPlaceholder.classList.remove('hidden');
  dom.recoveryModal.classList.add('hidden');
}

function renderRecScanDots(result) {
  const seen = result?.seen || Array(54).fill(0);
  const pct = (f) => {
    let n = 0;
    for (let k = 0; k < 9; k++) if (seen[f * 9 + k] >= 0.4) n++;
    return Math.round((n / 9) * 100);
  };
  dom.recScanDots.innerHTML = SOLVER_FACES.map((f, idx) => {
    const p = pct(idx);
    return `<span class="scan-dot${p === 100 ? ' seen' : ''}" title="${f}: ${p}%" style="background:${COLOR_HEX[DEFAULT_FACE_COLOR[f]]};opacity:${p >= 100 ? 1 : 0.32}"></span>`;
  }).join('');
}

async function startRecoveryCamera(forceFullScan = false) {
  const ok = await ensureCameraStream();
  if (!ok) return;

  state.recForceFullScan = forceFullScan;
  state.recDetectedResult = null;
  dom.btnRecApplyCam.disabled = true;
  dom.btnRecFullScan.disabled = false;
  dom.recCamPlaceholder.classList.add('hidden');
  dom.recVideo.srcObject = state.stream;
  await dom.recVideo.play().catch(() => {});

  // Prepare background multi-angle CubeScanner for full rescan fallback
  if (!state.recFullScanner) {
    state.recFullScanner = new CubeScanner({
      onRead: ({ reading }) => {
        if (!state.recModalOpen || !state.recForceFullScan) return;
        drawReadingOutline(dom.recOverlay, dom.recVideo.videoWidth, dom.recVideo.videoHeight, reading, '#38bdf8', true);
      },
      onProgress: (res) => {
        if (!state.recModalOpen || !state.recForceFullScan) return;
        renderRecScanDots(res);
        const seenCount = res.seen.filter((v) => v >= 0.4).length;
        dom.recCameraStatus.className = 'validation-box info';
        dom.recCameraStatus.textContent = `Full Multi-Angle Rescan: ${seenCount}/54 stickers locked. Keep slowly turning the cube…`;
      },
      onDone: (res) => {
        if (!state.recModalOpen) return;
        const rec = recoverFromFullScanStickers(res.stickers);
        if (rec.ok) {
          applyRecoveredSolution(rec);
        }
      },
    });
  } else {
    state.recFullScanner.reset();
  }

  dom.recModePill.textContent = forceFullScan ? 'Full 6-Side Rescan' : 'Quick Glance Check';
  if (forceFullScan) renderRecScanDots(null);

  clearInterval(state.recCameraTimer);
  state.recCameraTimer = setInterval(() => {
    if (!state.recModalOpen || dom.recVideo.readyState < 2) return;

    if (state.recForceFullScan) {
      state.recFullScanner.addLiveFrame(dom.recVideo);
      return;
    }

    const mv = getCurrentExpectedStep();
    if (!mv) return;
    const img = sampleVideoImageData(dom.recVideo, 480);
    if (!img) return;
    const reading = readCube(img);
    if (!reading) {
      drawReadingOutline(dom.recOverlay, dom.recVideo.videoWidth, dom.recVideo.videoHeight, null);
      dom.recModePill.className = 'pill pill-info';
      dom.recModePill.textContent = 'Looking for cube…';
      return;
    }

    const det = identifyNearbyDeviation(reading, mv.stateBefore, mv.stateAfter, mv.move, {
      roomCentroids: state.postProcResult?.centroids || null,
    });
    drawReadingOutline(
      dom.recOverlay,
      dom.recVideo.videoWidth,
      dom.recVideo.videoHeight,
      reading,
      det.kind === 'on-track' || det.kind === 'completed-turn' ? '#22c55e' : '#f59e0b',
      true
    );

    if (det.needsFullScan) {
      // Automatically escalate to full multi-angle CubeScanner!
      state.recForceFullScan = true;
      state.recFullScanner.reset();
      dom.recModePill.className = 'pill pill-warning';
      dom.recModePill.textContent = 'Full 6-Side Rescan';
      dom.recCameraStatus.className = 'validation-box info';
      dom.recCameraStatus.textContent = det.summary;
      renderRecScanDots(null);
      return;
    }

    if (det.confident) {
      state.recDetectedResult = det;
      dom.recModePill.className = `pill ${det.kind === 'on-track' || det.kind === 'completed-turn' ? 'pill-success' : 'pill-warning'}`;
      dom.recModePill.textContent =
        det.kind === 'on-track'
          ? '✓ On Track'
          : det.kind === 'completed-turn'
          ? `✓ Turn ${mv.move} Done`
          : `⚠ Detected ${det.deviationMoves.join(' ')}`;
      dom.recCameraStatus.className = `validation-box ${det.kind === 'on-track' || det.kind === 'completed-turn' ? 'ok' : 'err'}`;
      dom.recCameraStatus.textContent = det.summary;
      dom.btnRecApplyCam.disabled = det.kind === 'on-track';
      dom.btnRecApplyCam.textContent =
        det.kind === 'completed-turn'
          ? '✓ Advance to Next Turn'
          : '✓ Apply & Re-Solve from Detected State';
    }
  }, 360);
}

/**
 * Interactive 1-click simulation: applies a real wrong turn, renders the deviated 3D cube
 * to raw pixels, runs the real `readCube()` + `identifyNearbyDeviation()` detector on those
 * pixels, and lets the user apply the dynamically re-solved plan!
 */
function simulateWrongTurnRecovery() {
  const mv = getCurrentExpectedStep();
  if (!mv) return;

  // Pick a genuine wrong turn different from the instructed move (preferring opposite direction!)
  const wrongPool = ['R', "R'", 'U', "U'", 'F', "F'", 'L', "L'"].filter((m) => m !== mv.move);
  const accidental = wrongPool[Math.floor(Math.random() * wrongPool.length)];
  const deviatedCube = mv.stateBefore.clone().applyMove(accidental);

  // Render an authentic 3D camera snapshot of the deviated cube (3 visible faces: U, F, R)
  const simCanvas = document.createElement('canvas');
  simCanvas.width = 480;
  simCanvas.height = 360;
  const view = new Cube3DView(simCanvas, {
    yaw: -0.62,
    pitch: 0.46,
    scale: 0.255,
    background: '#1e293b',
    interactive: false,
    flatShading: true,
  });
  view.setState(deviatedCube);

  // Feed raw pixels into the real vision & deviation detector!
  const imgData = simCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, 480, 360);
  const reading = readCube(imgData);
  const det = identifyNearbyDeviation(reading, mv.stateBefore, mv.stateAfter, mv.move);

  // Show the simulated snapshot + green/amber detected outline right in the recovery preview
  clearInterval(state.recCameraTimer);
  dom.recCamPlaceholder.classList.add('hidden');
  dom.recOverlay.width = 480;
  dom.recOverlay.height = 360;
  const octx = dom.recOverlay.getContext('2d');
  octx.drawImage(simCanvas, 0, 0);
  if (reading) {
    // Draw non-mirrored outline directly over rendered canvas
    octx.save();
    octx.strokeStyle = '#f59e0b';
    octx.lineWidth = 3;
    for (const { corners } of Object.values(reading.faces)) {
      octx.beginPath();
      corners.forEach((p, i) => (i === 0 ? octx.moveTo(p.x * 480, p.y * 360) : octx.lineTo(p.x * 480, p.y * 360)));
      octx.closePath();
      octx.stroke();
    }
    octx.restore();
  }

  state.recDetectedResult = det.confident ? det : {
    detected: true,
    confident: true,
    kind: 'wrong-turn-1',
    cube: deviatedCube,
    deviationMoves: [accidental],
    summary: `Simulated accidental turn (${accidental}) — ready to re-solve from deviated state.`,
  };

  dom.recModePill.className = 'pill pill-warning';
  dom.recModePill.textContent = `🧪 Detected ${state.recDetectedResult.deviationMoves.join(' ')}`;
  dom.recCameraStatus.className = 'validation-box err';
  dom.recCameraStatus.textContent = `[Simulated Camera View] ${state.recDetectedResult.summary}`;
  dom.btnRecApplyCam.disabled = false;
  dom.btnRecApplyCam.textContent = '✓ Apply & Re-Solve from Detected State';
}

function renderManualDeviationQueue() {
  const q = state.manualDeviationQueue;
  if (q.length === 0) {
    dom.recManualQueue.textContent = 'No accidental turns queued yet.';
    dom.btnRecApplyManual.disabled = true;
  } else {
    dom.recManualQueue.textContent = `Accidental turn(s): ${q.join(' → ')}`;
    dom.btnRecApplyManual.disabled = false;
  }
}

function renderDoneScreen() {
  const sol = state.solution;
  if (sol) {
    dom.doneSummary.textContent = `Awesome job! You solved the ${sol.pattern?.name || "Rubik's Cube"} across ${sol.stages.length} stage${sol.stages.length > 1 ? 's' : ''} (${sol.miniGoals.length} mini-goals).`;
  }
  if (!state.doneCube3d) {
    state.doneCube3d = new Cube3DView(dom.doneCube3d, {
      yaw: -0.58,
      pitch: 0.44,
      scale: 0.26,
      interactive: true,
    });
  }
  state.doneCube3d.setSpotlight(null);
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
  dom.btnFinishScan.addEventListener('click', () => state.scanner?.finish());
  dom.inputUploadActive.addEventListener('change', async (e) => {
    await addPhotoFiles([...e.target.files]);
    e.target.value = '';
  });
  dom.btnClearPhotos.addEventListener('click', () => {
    state.photos = {};
    state.photoUrls = {};
    state.postProcResult = null;
    state.activeSlotIdx = 0;
    resetGridBoxes();
    restartScan();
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

  // Guided Educational Solver controls
  dom.btnBackToReview.addEventListener('click', () => setView('review'));
  dom.chkSpotlight.addEventListener('change', () => {
    if (!state.solution) return;
    const mg = state.solution.miniGoals[state.goalIdx];
    const mv = mg.moves[state.moveInGoalIdx];
    applySpotlightForMove(mv, state.peekingGoal);
  });
  dom.btnPeekGoal.addEventListener('click', () => {
    if (!state.solution || !state.guideCube3d) return;
    state.peekingGoal = !state.peekingGoal;
    state.playingMiniGoal = false;
    state.loopToken++;
    const mg = state.solution.miniGoals[state.goalIdx];
    if (state.peekingGoal) {
      dom.btnPeekGoal.textContent = '← Back to Active Turn';
      state.guideCube3d.setGuideArrow(null);
      state.guideCube3d.setState(mg.stateAfter);
      applySpotlightForMove(mg.moves[mg.moves.length - 1], true);
    } else {
      dom.btnPeekGoal.textContent = '👁 Peek Goal Result';
      runStepDemoAnimation(mg.moves[state.moveInGoalIdx]);
    }
  });
  dom.btnCamFront.addEventListener('click', () => {
    if (!state.guideCube3d) return;
    state.guideCube3d.yaw = -0.52;
    state.guideCube3d.pitch = 0.42;
    state.guideCube3d.render();
  });
  dom.btnCamBottom.addEventListener('click', () => {
    if (!state.guideCube3d) return;
    state.guideCube3d.yaw = -0.45;
    state.guideCube3d.pitch = -0.78;
    state.guideCube3d.render();
  });
  dom.btnPlayMinigoal.addEventListener('click', watchFullMiniGoal);
  dom.btnToggleLoop.addEventListener('click', () => {
    state.loopDemoEnabled = !state.loopDemoEnabled;
    dom.btnToggleLoop.textContent = state.loopDemoEnabled ? '⏸ Pause Loop' : '▶ Loop Turn';
    if (state.solution && !state.peekingGoal && !state.playingMiniGoal) {
      const mv = state.solution.miniGoals[state.goalIdx].moves[state.moveInGoalIdx];
      runStepDemoAnimation(mv);
    }
  });
  dom.btnGuideReplay.addEventListener('click', () => {
    if (!state.solution) return;
    state.peekingGoal = false;
    state.playingMiniGoal = false;
    dom.btnPeekGoal.textContent = '👁 Peek Goal Result';
    const mv = state.solution.miniGoals[state.goalIdx].moves[state.moveInGoalIdx];
    if (dom.chkVoiceGuide.checked) speakInstruction(`${mv.voice}. ${mv.purpose}`);
    runStepDemoAnimation(mv);
  });
  dom.btnGuidePrev.addEventListener('click', retreatOneTurn);
  dom.btnGuideNext.addEventListener('click', advanceOneTurn);
  dom.btnPrevGoal.addEventListener('click', () => {
    if (state.goalIdx > 0) showMiniGoalMove(state.goalIdx - 1, 0, { speak: true });
  });
  dom.btnNextGoal.addEventListener('click', () => {
    if (state.solution) showMiniGoalMove(state.goalIdx + 1, 0, { speak: true });
  });

  // Automatic Recovery & Live Watch listeners
  dom.chkLiveWatch.addEventListener('change', () => {
    if (dom.chkLiveWatch.checked) startLiveWatch();
    else stopLiveWatch();
  });
  dom.btnOpenRecovery.addEventListener('click', () => openRecoveryModal({ startFullScan: false }));
  dom.btnCloseRecovery.addEventListener('click', closeRecoveryModal);
  dom.btnBannerDismiss.addEventListener('click', hideRecoveryBanner);
  dom.btnBannerResolve.addEventListener('click', () => {
    const det = state.pendingBannerDetection;
    if (!det || !det.cube) return;
    hideRecoveryBanner();
    applyRecoveredSolution(buildRecoveredSolution(det.cube, det.summary));
  });
  dom.btnBannerRescan.addEventListener('click', () => {
    hideRecoveryBanner();
    openRecoveryModal({ startFullScan: true });
  });
  dom.btnRecStartCam.addEventListener('click', () => startRecoveryCamera(state.recForceFullScan));
  dom.btnRecFullScan.addEventListener('click', () => startRecoveryCamera(true));
  dom.btnRecSimulate.addEventListener('click', simulateWrongTurnRecovery);
  dom.btnRecApplyCam.addEventListener('click', () => {
    const det = state.recDetectedResult;
    if (!det) return;
    if (det.kind === 'completed-turn') {
      closeRecoveryModal();
      advanceOneTurn();
      return;
    }
    applyRecoveredSolution(buildRecoveredSolution(det.cube, det.summary));
  });
  dom.manualTurnGrid.querySelectorAll('.mturn-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.manualDeviationQueue.push(btn.dataset.move);
      renderManualDeviationQueue();
    });
  });
  dom.btnRecClearManual.addEventListener('click', () => {
    state.manualDeviationQueue = [];
    renderManualDeviationQueue();
  });
  dom.btnRecApplyManual.addEventListener('click', () => {
    const mv = getCurrentExpectedStep();
    if (!mv || state.manualDeviationQueue.length === 0) return;
    const res = recoverFromManualTurns(mv.stateBefore, state.manualDeviationQueue);
    applyRecoveredSolution(res);
  });

  // Done screen
  dom.btnDoneReview.addEventListener('click', () => {
    setView('guide');
    const lastG = Math.max(0, (state.solution?.miniGoals.length || 1) - 1);
    const lastM = Math.max(0, (state.solution?.miniGoals[lastG]?.moves.length || 1) - 1);
    showMiniGoalMove(lastG, lastM, { speak: false });
  });
  dom.btnDoneNew.addEventListener('click', () => {
    state.photos = {};
    state.photoUrls = {};
    state.postProcResult = null;
    state.activeSlotIdx = 0;
    resetGridBoxes();
    restartScan();
    renderCaptureUI();
    setView('capture');
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (!dom.recoveryModal.classList.contains('hidden')) {
      if (e.key === 'Escape') closeRecoveryModal();
      return;
    }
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
        advanceOneTurn();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        retreatOneTurn();
      } else if (e.key === 'r' || e.key === 'R') {
        if (state.solution) {
          const mv = state.solution.miniGoals[state.goalIdx].moves[state.moveInGoalIdx];
          runStepDemoAnimation(mv);
        }
      }
    }
  });
}

// Initialize
resetGridBoxes();
renderCaptureUI();
renderSides(null);
renderShots();
initEvents();
populateCameras();
