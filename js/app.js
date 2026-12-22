/**
 * app.js — Main Application Controller for CubeLens
 *
 * Orchestrates:
 *  - Device webcam capture (getUserMedia), camera switching, live sticker detection overlay
 *  - Room-lighting CIELAB color calibration & alignment ROI controls
 *  - MediaRecorder video capture, video file upload, and synthetic demo solve recording
 *  - Video CV analysis -> Beam-Search reconstruction -> Pedagogical explanation pipeline
 *  - Synchronized playback of recorded video + interactive 3D cube + 2D unfolded net + motion timeline
 *  - Move Inspector manual editing & Markdown/JSON export
 */

import { COLOR_HEX, COLOR_NAMES, parseMoveString } from './cube.js';
import { ColorClassifier, samplePatchRgb } from './color.js';
import { Cube3DView, generateSyntheticSolveVideo } from './cube3d.js';
import { analyzeVideoBlob, drawGuideOverlay, getGuideSampleLayout, observeFrameStickers } from './vision.js';
import { reconstructSolution, rebuildFromEditedMoves } from './reconstructor.js';
import { generateSolutionExplanation, exportSolutionMarkdown, formatTimeSec } from './explainer.js';

// ============================================================================
// Application State
// ============================================================================
const state = {
  stage: 'capture', // 'capture' | 'analyzing' | 'results'
  viewMode: 'isometric', // 'isometric' | 'front'
  roiTransform: { offsetX: 0, offsetY: 0, scale: 1.0 },
  classifier: new ColorClassifier(),
  calibratingColor: null,

  // Camera & Recording
  stream: null,
  mediaRecorder: null,
  recordedChunks: [],
  recordingStartMs: 0,
  recordTimerId: null,
  liveLoopId: null,
  sampleCanvas: document.createElement('canvas'),

  // Active Video Asset
  videoBlob: null,
  videoUrl: null,
  videoLabel: '',
  demoGroundTruth: null,

  // Analysis & Reconstruction Results
  visionResult: null,
  autoReconstruction: null,
  reconstruction: null,
  explanation: null,

  // Playback Studio State
  cube3d: null,
  currentStepIdx: 0, // 0 = initial state; k = after step k-1 (range 0..steps.length)
  isPlaying: false,
  playToken: 0,
  playbackSpeed: 1.0,
};

// ============================================================================
// DOM References
// ============================================================================
const $ = (id) => document.getElementById(id);

const dom = {
  stepperBtns: document.querySelectorAll('.stepper-item'),
  stageCapture: $('stage-capture'),
  stageAnalyzing: $('stage-analyzing'),
  stageResults: $('stage-results'),

  // Capture
  cameraStage: $('camera-stage'),
  cameraPreview: $('camera-preview'),
  guideOverlay: $('guide-overlay'),
  cameraPlaceholder: $('camera-placeholder'),
  cameraStatusPill: $('camera-status-pill'),
  recordTimer: $('record-timer'),
  liveConfBadge: $('live-conf-badge'),
  calibrationBanner: $('calibration-banner'),
  calTargetName: $('cal-target-name'),
  cameraSelect: $('camera-select'),
  chkMirror: $('chk-mirror'),
  chkEndsSolved: $('chk-ends-solved'),
  btnToggleCamera: $('btn-toggle-camera'),
  btnStartCameraHero: $('btn-start-camera-hero'),
  btnRecord: $('btn-record'),
  btnStopRecord: $('btn-stop-record'),
  btnQuickDemo: $('btn-quick-demo'),
  btnDemoHero: $('btn-demo-hero'),
  videoUpload: $('video-upload'),
  videoUploadHero: $('video-upload-hero'),
  loadedVideoBar: $('loaded-video-bar'),
  loadedVideoLabel: $('loaded-video-label'),
  loadedVideoMeta: $('loaded-video-meta'),
  btnAnalyzeNow: $('btn-analyze-now'),

  // Calibration & ROI
  calSwatches: $('cal-swatches'),
  btnCancelCal: $('btn-cancel-cal'),
  btnResetCal: $('btn-reset-cal'),
  roiScale: $('roi-scale'),
  roiX: $('roi-x'),
  roiY: $('roi-y'),
  lblRoiScale: $('lbl-roi-scale'),
  lblRoiX: $('lbl-roi-x'),
  lblRoiY: $('lbl-roi-y'),
  btnResetRoi: $('btn-reset-roi'),

  // Analyzing
  analyzeTitle: $('analyze-title'),
  analyzeStatus: $('analyze-status'),
  analyzeProgressBar: $('analyze-progress-bar'),
  pipeSteps: [$('pipe-1'), $('pipe-2'), $('pipe-3'), $('pipe-4')],

  // Results
  resStatusBadge: $('res-status-badge'),
  resMethodBadge: $('res-method-badge'),
  resDemoAccuracy: $('res-demo-accuracy'),
  resOverview: $('res-overview'),
  resWarnings: $('res-warnings'),
  mMoves: $('m-moves'),
  mQtm: $('m-qtm'),
  mDuration: $('m-duration'),
  mKeyframes: $('m-keyframes'),
  mTps: $('m-tps'),
  mConfidence: $('m-confidence'),
  mPhasesCount: $('m-phases-count'),
  btnExportMd: $('btn-export-md'),
  btnExportJson: $('btn-export-json'),
  btnReanalyze: $('btn-reanalyze'),
  btnNewSolve: $('btn-new-solve'),

  // Studio Playback
  playbackVideo: $('playback-video'),
  playbackOverlay: $('playback-overlay'),
  chkVideoOverlay: $('chk-video-overlay'),
  videoTimeLabel: $('video-time-label'),
  videoKeyframeLabel: $('video-keyframe-label'),
  cube3dCanvas: $('cube3d-canvas'),
  cube2dNet: $('cube2d-net'),
  btnReset3d: $('btn-reset-3d'),
  calloutMove: $('callout-move'),
  calloutTitle: $('callout-title'),
  calloutDesc: $('callout-desc'),
  btnStepStart: $('btn-step-start'),
  btnStepPrev: $('btn-step-prev'),
  btnPlayPause: $('btn-play-pause'),
  btnStepNext: $('btn-step-next'),
  btnStepEnd: $('btn-step-end'),
  stepCounterLabel: $('step-counter-label'),
  playbackSpeed: $('playback-speed'),
  chkSyncVideo: $('chk-sync-video'),
  timelineCanvas: $('timeline-canvas'),
  moveRibbon: $('move-ribbon'),

  // Guide & Inspector
  phasesContainer: $('phases-container'),
  coachingTipsList: $('coaching-tips-list'),
  editMovesInput: $('edit-moves-input'),
  btnApplyEdits: $('btn-apply-edits'),
  btnRestoreAuto: $('btn-restore-auto'),
  keyframeStrip: $('keyframe-strip'),
};

// ============================================================================
// Stage Navigation
// ============================================================================
function setStage(stage) {
  state.stage = stage;
  dom.stageCapture.classList.toggle('active', stage === 'capture');
  dom.stageAnalyzing.classList.toggle('active', stage === 'analyzing');
  dom.stageResults.classList.toggle('active', stage === 'results');

  dom.stepperBtns.forEach((btn) => {
    const s = btn.dataset.stage;
    btn.classList.toggle('active', s === stage);
    if (s === 'capture') {
      btn.disabled = false;
      btn.classList.toggle('done', stage !== 'capture');
    } else if (s === 'analyzing') {
      btn.disabled = true;
      btn.classList.toggle('done', stage === 'results');
    } else if (s === 'results') {
      btn.disabled = !state.reconstruction;
    }
  });

  if (stage !== 'results') {
    stopPlayback();
  }
}

// ============================================================================
// Camera Capture & Live Overlay
// ============================================================================
async function populateCameraList() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoInputs = devices.filter((d) => d.kind === 'videoinput');
    const prev = dom.cameraSelect.value;
    dom.cameraSelect.innerHTML = '';
    if (videoInputs.length === 0) {
      dom.cameraSelect.innerHTML = '<option value="">No cameras found</option>';
      return;
    }
    videoInputs.forEach((d, idx) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || `Camera ${idx + 1}`;
      dom.cameraSelect.appendChild(opt);
    });
    if (prev) dom.cameraSelect.value = prev;
  } catch {
    // Ignore permission-restricted enumeration
  }
}

async function startCamera(deviceId = null) {
  stopCamera();
  if (!navigator.mediaDevices?.getUserMedia) {
    alert('Your browser does not support camera capture (getUserMedia). You can still upload a solve video or try the Demo Solve!');
    return;
  }

  try {
    const videoConstraints = {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 },
    };
    if (deviceId) {
      videoConstraints.deviceId = { exact: deviceId };
    } else {
      videoConstraints.facingMode = 'user';
    }

    state.stream = await navigator.mediaDevices.getUserMedia({
      video: videoConstraints,
      audio: false,
    });

    dom.cameraPreview.srcObject = state.stream;
    await dom.cameraPreview.play();

    dom.cameraPlaceholder.classList.add('hidden');
    dom.cameraStatusPill.textContent = 'Camera Active';
    dom.cameraStatusPill.className = 'pill pill-success';
    dom.btnToggleCamera.textContent = 'Stop Camera';
    dom.btnRecord.disabled = false;
    dom.liveConfBadge.classList.remove('hidden');

    await populateCameraList();
    startLiveOverlayLoop();
  } catch (err) {
    console.error(err);
    dom.cameraStatusPill.textContent = 'Camera Unavailable';
    dom.cameraStatusPill.className = 'pill pill-warning';
    alert(
      `Could not access the built-in camera: ${err.message}\n\nTip: Ensure camera permissions are allowed for localhost, or try "Upload Video" / "Try Demo Solve Video".`
    );
  }
}

function stopCamera() {
  if (state.liveLoopId) {
    cancelAnimationFrame(state.liveLoopId);
    state.liveLoopId = null;
  }
  if (state.mediaRecorder && state.mediaRecorder.state !== 'inactive') {
    state.mediaRecorder.stop();
  }
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }
  dom.cameraPreview.srcObject = null;
  dom.cameraPlaceholder.classList.remove('hidden');
  dom.cameraStatusPill.textContent = 'Camera Off';
  dom.cameraStatusPill.className = 'pill pill-muted';
  dom.btnToggleCamera.textContent = 'Start Camera';
  dom.btnRecord.disabled = true;
  dom.btnRecord.classList.remove('hidden');
  dom.btnStopRecord.classList.add('hidden');
  dom.liveConfBadge.classList.add('hidden');
  clearInterval(state.recordTimerId);
  dom.recordTimer.classList.add('hidden');
}

function startLiveOverlayLoop() {
  const overlay = dom.guideOverlay;
  const octx = overlay.getContext('2d');
  const sCanvas = state.sampleCanvas;
  const sCtx = sCanvas.getContext('2d', { willReadFrequently: true });
  let lastSampleTime = 0;
  let lastObs = null;

  const tick = (now) => {
    if (!state.stream) return;

    const vw = dom.cameraPreview.videoWidth || 640;
    const vh = dom.cameraPreview.videoHeight || 480;
    if (overlay.width !== vw || overlay.height !== vh) {
      overlay.width = vw;
      overlay.height = vh;
    }

    // Run live sticker classification at ~10 fps to keep UI silky smooth
    if (now - lastSampleTime > 100 && dom.cameraPreview.readyState >= 2) {
      lastSampleTime = now;
      const scale = Math.min(1, 360 / vw);
      const sw = Math.round(vw * scale);
      const sh = Math.round(vh * scale);
      if (sCanvas.width !== sw || sCanvas.height !== sh) {
        sCanvas.width = sw;
        sCanvas.height = sh;
      }

      sCtx.save();
      if (dom.chkMirror.checked) {
        sCtx.translate(sw, 0);
        sCtx.scale(-1, 1);
      }
      sCtx.drawImage(dom.cameraPreview, 0, 0, sw, sh);
      sCtx.restore();

      const imgData = sCtx.getImageData(0, 0, sw, sh);
      const layout = getGuideSampleLayout(state.viewMode, sw, sh, state.roiTransform);
      lastObs = observeFrameStickers(imgData, layout, state.classifier);

      const pct = Math.round(lastObs.avgConfidence * 100);
      dom.liveConfBadge.textContent = `Readability: ${pct}%`;
      dom.liveConfBadge.className = `pill ${pct >= 65 ? 'pill-success' : pct >= 40 ? 'pill-warning' : 'pill-muted'}`;
    }

    octx.clearRect(0, 0, overlay.width, overlay.height);
    drawGuideOverlay(octx, overlay.width, overlay.height, state.viewMode, lastObs, state.roiTransform);

    state.liveLoopId = requestAnimationFrame(tick);
  };
  state.liveLoopId = requestAnimationFrame(tick);
}

// ============================================================================
// Video Recording (MediaRecorder)
// ============================================================================
function startRecording() {
  if (!state.stream) return;
  state.recordedChunks = [];
  state.demoGroundTruth = null;

  const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find(
    (t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)
  ) || '';

  try {
    state.mediaRecorder = new MediaRecorder(
      state.stream,
      mimeType ? { mimeType, videoBitsPerSecond: 3500000 } : undefined
    );
  } catch (err) {
    alert(`MediaRecorder error: ${err.message}`);
    return;
  }

  state.mediaRecorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) {
      state.recordedChunks.push(e.data);
    }
  };

  state.mediaRecorder.onstop = () => {
    clearInterval(state.recordTimerId);
    dom.recordTimer.classList.add('hidden');
    dom.btnRecord.classList.remove('hidden');
    dom.btnStopRecord.classList.add('hidden');
    dom.cameraStatusPill.textContent = 'Camera Active';
    dom.cameraStatusPill.className = 'pill pill-success';

    const blob = new Blob(state.recordedChunks, { type: mimeType || 'video/webm' });
    const elapsedSec = (performance.now() - state.recordingStartMs) / 1000;
    loadVideoAsset(blob, `Camera Recording (${elapsedSec.toFixed(1)}s)`, null);
    runFullAnalysisPipeline();
  };

  state.recordingStartMs = performance.now();
  state.mediaRecorder.start(150);

  dom.btnRecord.classList.add('hidden');
  dom.btnStopRecord.classList.remove('hidden');
  dom.recordTimer.classList.remove('hidden');
  dom.cameraStatusPill.textContent = 'Recording Solve';
  dom.cameraStatusPill.className = 'pill pill-warning';

  state.recordTimerId = setInterval(() => {
    const dt = (performance.now() - state.recordingStartMs) / 1000;
    const mins = Math.floor(dt / 60).toString().padStart(2, '0');
    const secs = (dt % 60).toFixed(1).padStart(4, '0');
    dom.recordTimer.textContent = `● ${mins}:${secs}`;
  }, 100);
}

function stopRecording() {
  if (state.mediaRecorder && state.mediaRecorder.state !== 'inactive') {
    state.mediaRecorder.stop();
  }
}

function loadVideoAsset(blob, label, groundTruth = null) {
  if (state.videoUrl) {
    URL.revokeObjectURL(state.videoUrl);
  }
  state.videoBlob = blob;
  state.videoUrl = URL.createObjectURL(blob);
  state.videoLabel = label;
  state.demoGroundTruth = groundTruth;

  dom.loadedVideoBar.classList.remove('hidden');
  dom.loadedVideoLabel.textContent = label;
  dom.loadedVideoMeta.textContent = ` · ${(blob.size / (1024 * 1024)).toFixed(2)} MB`;
}

// ============================================================================
// Interactive Color Calibration
// ============================================================================
function startCalibration(colorCode) {
  if (!state.stream) {
    alert('Start your camera first so you can click a sticker in the live feed to calibrate its color.');
    return;
  }
  state.calibratingColor = colorCode;
  dom.calTargetName.textContent = COLOR_NAMES[colorCode];
  dom.calibrationBanner.classList.remove('hidden');
  dom.guideOverlay.style.cursor = 'crosshair';
  dom.calSwatches.querySelectorAll('.cal-swatch').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.color === colorCode);
  });
}

function cancelCalibration() {
  state.calibratingColor = null;
  dom.calibrationBanner.classList.add('hidden');
  dom.guideOverlay.style.cursor = 'default';
  dom.calSwatches.querySelectorAll('.cal-swatch').forEach((btn) => btn.classList.remove('active'));
}

function handleOverlayClickForCalibration(e) {
  if (!state.calibratingColor || !state.stream) return;
  const rect = dom.guideOverlay.getBoundingClientRect();
  const nx = (e.clientX - rect.left) / rect.width;
  const ny = (e.clientY - rect.top) / rect.height;

  const vw = dom.cameraPreview.videoWidth || 640;
  const vh = dom.cameraPreview.videoHeight || 480;
  const c = state.sampleCanvas;
  c.width = vw;
  c.height = vh;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.save();
  if (dom.chkMirror.checked) {
    ctx.translate(vw, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(dom.cameraPreview, 0, 0, vw, vh);
  ctx.restore();

  const imgData = ctx.getImageData(0, 0, vw, vh);
  const rgb = samplePatchRgb(imgData, nx * vw, ny * vh, 8);
  state.classifier.setColorSample(state.calibratingColor, rgb);

  const btn = dom.calSwatches.querySelector(`[data-color="${state.calibratingColor}"]`);
  if (btn) {
    btn.classList.add('calibrated');
    btn.querySelector('span').style.background = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
  }
  cancelCalibration();
}

// ============================================================================
// Demo Solve Video Generator (Real Pixel Video -> Real CV Analysis)
// ============================================================================
async function runDemoSolve() {
  setStage('analyzing');
  dom.analyzeTitle.textContent = 'Recording Synthetic 3D Rubik\'s Cube Solve Video...';
  dom.analyzeStatus.textContent = 'Rendering real 3D animated turns into a WebM video stream for CV analysis...';
  setPipelineStep(0);
  dom.analyzeProgressBar.style.width = '5%';

  // Ensure isometric framing & default clean palette for the synthetic demo
  state.viewMode = 'isometric';
  state.roiTransform = { offsetX: 0, offsetY: 0, scale: 1.0 };
  document.querySelector('input[name="view-mode"][value="isometric"]').checked = true;
  state.classifier.reset();

  try {
    const demo = await generateSyntheticSolveVideo({
      preset: 'cfop-demo',
      onProgress: (p) => {
        dom.analyzeProgressBar.style.width = `${Math.round(p * 38)}%`;
        dom.analyzeStatus.textContent = `Recording demo solve video (${Math.round(p * 100)}%)...`;
      },
    });
    loadVideoAsset(demo.blob, `Demo Solve Video (${(demo.durationMs / 1000).toFixed(1)}s)`, demo.groundTruth);
    await runFullAnalysisPipeline(38);
  } catch (err) {
    console.error(err);
    alert(`Demo generation error: ${err.message}`);
    setStage('capture');
  }
}

// ============================================================================
// Core Analysis -> Reconstruction -> Explanation Pipeline
// ============================================================================
function setPipelineStep(activeIdx) {
  dom.pipeSteps.forEach((el, idx) => {
    el.classList.remove('active', 'done');
    if (idx < activeIdx) el.classList.add('done');
    else if (idx === activeIdx) el.classList.add('active');
  });
}

async function runFullAnalysisPipeline(baseProgressPct = 0) {
  if (!state.videoUrl) {
    alert('Record or upload a solve video first.');
    return;
  }

  setStage('analyzing');
  dom.analyzeTitle.textContent = 'Analyzing Solve Recording...';
  setPipelineStep(0);

  const scalePct = (localFrac, startPct, endPct) => {
    const v = startPct + localFrac * (endPct - startPct);
    dom.analyzeProgressBar.style.width = `${Math.round(v)}%`;
  };

  try {
    // Step 1 & 2: Computer Vision Frame Extraction + Motion Keyframe Segmentation
    const visionResult = await analyzeVideoBlob(state.videoUrl, {
      mode: state.viewMode,
      classifier: state.classifier,
      targetFps: 10,
      roiTransform: state.roiTransform,
      onProgress: (frac, msg) => {
        dom.analyzeStatus.textContent = msg;
        scalePct(frac, baseProgressPct, 78);
        if (frac > 0.72) setPipelineStep(1);
      },
    });
    state.visionResult = visionResult;

    // Step 3: 3D State Beam-Search Move Reconstruction
    setPipelineStep(2);
    scalePct(0.84, 0, 100);
    dom.analyzeStatus.textContent = `Reconstructing 3D cube moves across ${visionResult.keyframes.length} detected keyframes...`;
    await new Promise((r) => setTimeout(r, 40)); // allow paint

    const reconstruction = reconstructSolution(visionResult, {
      assumeEndsSolved: dom.chkEndsSolved.checked,
      beamWidth: 10,
    });
    state.autoReconstruction = reconstruction;
    state.reconstruction = reconstruction;

    // Step 4: Pedagogical Phase Breakdown & Plain-English Explanation
    setPipelineStep(3);
    scalePct(0.95, 0, 100);
    dom.analyzeStatus.textContent = 'Detecting solving phases, algorithms, and generating step-by-step guide...';
    await new Promise((r) => setTimeout(r, 40));

    state.explanation = generateSolutionExplanation(reconstruction, visionResult);
    scalePct(1, 0, 100);
    dom.pipeSteps.forEach((el) => {
      el.classList.remove('active');
      el.classList.add('done');
    });

    await new Promise((r) => setTimeout(r, 140));
    renderResultsStudio();
    setStage('results');
  } catch (err) {
    console.error(err);
    alert(`Video analysis failed: ${err.message}`);
    setStage('capture');
  }
}

// ============================================================================
// Results Studio Rendering
// ============================================================================
function renderResultsStudio() {
  const rec = state.reconstruction;
  const exp = state.explanation;
  const vis = state.visionResult;
  if (!rec || !exp) return;

  // Status badges & metrics
  dom.resStatusBadge.textContent = rec.endsSolved ? '✓ Solved Cube Reconstructed' : 'Partial Solve Reconstructed';
  dom.resStatusBadge.className = `pill ${rec.endsSolved ? 'pill-success' : 'pill-warning'}`;
  dom.resMethodBadge.textContent =
    rec.method === 'backward-beam'
      ? 'Backward-from-Solved Beam Search'
      : rec.method === 'edited'
      ? 'User-Refined Reconstruction'
      : 'Forward Beam Search';

  // If this was the synthetic demo, show genuine ground-truth vs pixel-reconstructed accuracy!
  if (state.demoGroundTruth) {
    const gt = state.demoGroundTruth.moves;
    const got = rec.steps.map((s) => s.move);
    let exact = 0;
    const n = Math.max(gt.length, got.length);
    for (let i = 0; i < Math.min(gt.length, got.length); i++) {
      if (gt[i] === got[i]) exact++;
    }
    const pct = n > 0 ? Math.round((exact / n) * 100) : 100;
    dom.resDemoAccuracy.textContent = `CV vs Ground Truth: ${exact}/${gt.length} moves (${pct}%)`;
    dom.resDemoAccuracy.classList.remove('hidden');
  } else {
    dom.resDemoAccuracy.classList.add('hidden');
  }

  dom.resOverview.textContent = exp.overviewText;

  const m = exp.metrics;
  dom.mMoves.textContent = String(m.totalMoves);
  dom.mQtm.textContent = `${m.qtmMoves} QTM${m.savedMoves > 0 ? ` (${m.simplifiedMoves} optimal)` : ''}`;
  dom.mDuration.textContent = formatTimeSec(m.durationMs);
  dom.mKeyframes.textContent = `${vis?.keyframes?.length || 0} stable keyframes`;
  dom.mTps.textContent = m.tps.toFixed(2);
  dom.mConfidence.textContent = `${Math.round(m.overallConfidence * 100)}%`;
  dom.mPhasesCount.textContent = `${exp.phases.length} solving phase${exp.phases.length !== 1 ? 's' : ''}`;

  // Warnings
  if (exp.warnings && exp.warnings.length > 0) {
    dom.resWarnings.innerHTML = exp.warnings.map((w) => `<div>⚠ ${escapeHtml(w)}</div>`).join('');
    dom.resWarnings.classList.remove('hidden');
  } else {
    dom.resWarnings.classList.add('hidden');
  }

  // Video player setup
  if (state.videoUrl) {
    dom.playbackVideo.src = state.videoUrl;
    dom.playbackVideo.onloadedmetadata = () => drawPlaybackOverlay();
    dom.playbackVideo.ontimeupdate = () => {
      dom.videoTimeLabel.textContent = `${dom.playbackVideo.currentTime.toFixed(2)}s`;
      drawPlaybackOverlay();
    };
  }

  // Initialize 3D Cube View
  if (!state.cube3d) {
    state.cube3d = new Cube3DView(dom.cube3dCanvas, {
      yaw: -0.62,
      pitch: 0.46,
      scale: 0.255,
      interactive: true,
    });
  }

  // Populate Move Editor
  dom.editMovesInput.value = rec.steps.map((s) => s.move).join(' ');

  // Render Move Ribbon
  renderMoveRibbon();

  // Render Phase-by-Phase Step-by-Step Guide
  renderPhasesGuide();

  // Render Coaching Tips
  dom.coachingTipsList.innerHTML = exp.tips.map((t) => `<li>${escapeHtml(t)}</li>`).join('');

  // Render Keyframe Filmstrip
  renderKeyframeStrip();

  // Draw Motion Timeline
  drawTimelineCanvas();

  // Jump to Step 0 (Initial State)
  goToStep(0, { animate: false, seekVideo: true });
}

function drawPlaybackOverlay() {
  const canvas = dom.playbackOverlay;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!dom.chkVideoOverlay.checked || !state.visionResult) return;

  const vw = dom.playbackVideo.videoWidth || 480;
  const vh = dom.playbackVideo.videoHeight || 360;
  if (canvas.width !== vw || canvas.height !== vh) {
    canvas.width = vw;
    canvas.height = vh;
  }
  drawGuideOverlay(ctx, vw, vh, state.visionResult.mode, null, state.roiTransform);
}

function render2DNet(cubeState) {
  // 4x3 grid layout:
  // [empty, U, empty, empty]
  // [L,     F, R,     B    ]
  // [empty, D, empty, empty]
  const slots = [
    null, 'U', null, null,
    'L', 'F', 'R', 'B',
    null, 'D', null, null,
  ];
  dom.cube2dNet.innerHTML = '';
  for (const face of slots) {
    const cell = document.createElement('div');
    if (!face) {
      dom.cube2dNet.appendChild(cell);
      continue;
    }
    cell.className = 'net-face';
    cell.title = `${face} Face`;
    const stickers = cubeState.getFace(face);
    for (const c of stickers) {
      const sq = document.createElement('span');
      sq.className = 'net-sticker';
      sq.style.background = COLOR_HEX[c] || COLOR_HEX.X;
      cell.appendChild(sq);
    }
    dom.cube2dNet.appendChild(cell);
  }
}

function renderMoveRibbon() {
  const steps = state.reconstruction.steps;
  dom.moveRibbon.innerHTML = '';

  const startChip = document.createElement('button');
  startChip.className = 'move-chip';
  startChip.dataset.step = '0';
  startChip.textContent = 'START';
  startChip.onclick = () => goToStep(0, { animate: false, seekVideo: true });
  dom.moveRibbon.appendChild(startChip);

  steps.forEach((st, idx) => {
    const chip = document.createElement('button');
    chip.className = `move-chip${st.ambiguous ? ' ambiguous' : ''}`;
    chip.dataset.step = String(idx + 1);
    chip.textContent = st.move;
    chip.title = `Step ${idx + 1}: ${st.move} (${formatTimeSec(st.startMs)}) — Confidence ${Math.round(st.confidence * 100)}%`;
    chip.onclick = () => goToStep(idx + 1, { animate: true, seekVideo: true });
    dom.moveRibbon.appendChild(chip);
  });
}

function renderPhasesGuide() {
  const phases = state.explanation.phases;
  dom.phasesContainer.innerHTML = '';

  if (phases.length === 0) {
    dom.phasesContainer.innerHTML = `
      <div class="card">
        <p class="muted">No moves were reconstructed. Try re-recording with clearer lighting or use the Move Inspector on the right to enter moves.</p>
      </div>`;
    return;
  }

  for (const phase of phases) {
    const card = document.createElement('article');
    card.className = 'phase-card';
    card.dataset.phaseStart = String(phase.stepStartIdx + 1);
    card.dataset.phaseEnd = String(phase.stepEndIdx + 1);

    const patternsHtml = phase.patterns.length > 0
      ? `<div class="phase-patterns">${phase.patterns.map((p) => `<span class="pattern-tag">★ ${escapeHtml(p.name)}</span>`).join('')}</div>`
      : '';

    const rowsHtml = phase.steps.map((st) => {
      const confPct = Math.round(st.confidence * 100);
      const confCls = confPct >= 80 ? 'conf-high' : confPct >= 60 ? 'conf-med' : 'conf-low';
      const milestoneHtml = st.milestoneNote
        ? `<div class="milestone-flag">✓ ${escapeHtml(st.milestoneNote)}</div>`
        : '';
      return `
        <tr class="step-row" data-step="${st.stepNumber}">
          <td>#${st.stepNumber}</td>
          <td class="muted">${formatTimeSec(st.startMs)}</td>
          <td><span class="move-pill-inline">${escapeHtml(st.move)}</span></td>
          <td>
            <div>${escapeHtml(st.plainAction)}</div>
            ${milestoneHtml}
          </td>
          <td class="muted">${escapeHtml(st.impactText)}</td>
          <td><span class="conf-pill ${confCls}">${confPct}%</span></td>
        </tr>`;
    }).join('');

    card.innerHTML = `
      <div class="phase-header">
        <div class="phase-title-row">
          <span class="phase-badge">${escapeHtml(phase.badge)}</span>
          <h3>Phase ${phase.number}: ${escapeHtml(phase.title)}</h3>
        </div>
        <div class="phase-meta">
          <strong>${phase.moves.length}</strong> move${phase.moves.length !== 1 ? 's' : ''} · ${formatTimeSec(phase.startMs)} – ${formatTimeSec(phase.endMs)}
          <button class="btn btn-ghost btn-xs btn-play-phase" data-start="${phase.stepStartIdx + 1}">▶ Jump Here</button>
        </div>
      </div>
      <div class="phase-body">
        <p class="phase-goal"><strong>Goal:</strong> ${escapeHtml(phase.goal)}</p>
        <p class="phase-explanation">${escapeHtml(phase.explanation)}</p>
        ${patternsHtml}
        <table class="steps-table">
          <thead>
            <tr>
              <th>Step</th>
              <th>Time</th>
              <th>Move</th>
              <th>Instruction</th>
              <th>Effect</th>
              <th>Conf.</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    `;

    card.querySelectorAll('.step-row').forEach((row) => {
      row.addEventListener('click', () => {
        const sNum = parseInt(row.dataset.step, 10);
        goToStep(sNum, { animate: true, seekVideo: true });
      });
    });

    card.querySelector('.btn-play-phase').addEventListener('click', (e) => {
      const sNum = parseInt(e.currentTarget.dataset.start, 10);
      goToStep(sNum, { animate: true, seekVideo: true });
    });

    dom.phasesContainer.appendChild(card);
  }
}

function renderKeyframeStrip() {
  const kfs = state.visionResult?.keyframes || [];
  dom.keyframeStrip.innerHTML = '';
  kfs.forEach((kf, idx) => {
    const item = document.createElement('div');
    item.className = 'kf-thumb';
    item.title = `Keyframe #${idx + 1} at ${formatTimeSec(kf.repTimeMs)} (Confidence ${Math.round(kf.obs.avgConfidence * 100)}%)`;
    item.innerHTML = `
      ${kf.thumbnail ? `<img src="${kf.thumbnail}" alt="Keyframe ${idx + 1}" />` : ''}
      <span>KF ${idx + 1} · ${formatTimeSec(kf.repTimeMs)}</span>
    `;
    item.onclick = () => {
      if (dom.playbackVideo.readyState >= 1) {
        dom.playbackVideo.currentTime = kf.repTimeMs / 1000;
      }
      // Also jump to the corresponding step if available
      const matchingStep = state.reconstruction.steps.find((s) => s.keyframeTo === idx);
      if (idx === 0) goToStep(0, { animate: false, seekVideo: false });
      else if (matchingStep) goToStep(matchingStep.index + 1, { animate: false, seekVideo: false });
    };
    dom.keyframeStrip.appendChild(item);
  });
}

function drawTimelineCanvas() {
  const canvas = dom.timelineCanvas;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const vis = state.visionResult;
  const steps = state.reconstruction?.steps || [];
  const totalMs = Math.max(1000, vis?.durationMs || (steps.length > 0 ? steps[steps.length - 1].endMs : 1000));

  // Background grid line
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, h - 22);
  ctx.lineTo(w, h - 22);
  ctx.stroke();

  // Plot motion energy area curve
  if (vis?.frames?.length > 1) {
    const maxM = Math.max(0.08, ...vis.frames.map((f) => f.motion));
    ctx.beginPath();
    ctx.moveTo(0, h - 22);
    for (const fr of vis.frames) {
      const x = (fr.timeMs / totalMs) * w;
      const y = h - 22 - (fr.motion / maxM) * (h - 32);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h - 22);
    ctx.closePath();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.18)';
    ctx.fill();

    ctx.beginPath();
    vis.frames.forEach((fr, idx) => {
      const x = (fr.timeMs / totalMs) * w;
      const y = h - 22 - (fr.motion / maxM) * (h - 32);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  // Draw step markers
  steps.forEach((st, idx) => {
    const x = (st.peakMs / totalMs) * w;
    const isActive = state.currentStepIdx === idx + 1;
    ctx.strokeStyle = isActive ? '#facc15' : st.ambiguous ? '#f59e0b' : 'rgba(34, 197, 94, 0.78)';
    ctx.lineWidth = isActive ? 2.8 : 1.6;
    ctx.beginPath();
    ctx.moveTo(x, 6);
    ctx.lineTo(x, h - 22);
    ctx.stroke();

    ctx.fillStyle = isActive ? '#facc15' : '#cbd5e1';
    ctx.font = `${isActive ? '700' : '600'} 11px ui-monospace, SFMono-Regular, monospace`;
    ctx.textAlign = 'center';
    ctx.fillText(st.move, Math.max(14, Math.min(w - 14, x)), h - 7);
  });
}

// ============================================================================
// Synchronized Playback Controls
// ============================================================================
async function goToStep(stepIdx, { animate = false, seekVideo = true } = {}) {
  const rec = state.reconstruction;
  const exp = state.explanation;
  if (!rec || !exp) return;

  const total = rec.steps.length;
  const clamped = Math.max(0, Math.min(total, stepIdx));
  state.currentStepIdx = clamped;

  dom.stepCounterLabel.textContent = `Step ${clamped} / ${total}`;

  // Update active move ribbon & table highlight
  dom.moveRibbon.querySelectorAll('.move-chip').forEach((chip) => {
    const n = parseInt(chip.dataset.step, 10);
    chip.classList.toggle('active', n === clamped);
    chip.classList.toggle('done', n > 0 && n < clamped);
  });

  document.querySelectorAll('.step-row').forEach((row) => {
    row.classList.toggle('active', parseInt(row.dataset.step, 10) === clamped);
  });

  document.querySelectorAll('.phase-card').forEach((card) => {
    const s = parseInt(card.dataset.phaseStart, 10);
    const e = parseInt(card.dataset.phaseEnd, 10);
    card.classList.toggle('active-phase', clamped >= s && clamped <= e);
  });

  drawTimelineCanvas();

  if (clamped === 0) {
    state.cube3d.setState(rec.initialCube);
    render2DNet(rec.initialCube);
    dom.calloutMove.textContent = 'START';
    dom.calloutTitle.textContent = 'Initial Scrambled Cube State';
    dom.calloutDesc.textContent = `Starting with ${exp.metrics.initialSolvedStickers}/54 stickers aligned. Press Play or Next to walk through the solve.`;
    dom.videoKeyframeLabel.textContent = 'Start State';
    if (seekVideo && dom.chkSyncVideo.checked && dom.playbackVideo.readyState >= 1) {
      dom.playbackVideo.currentTime = 0;
    }
    return;
  }

  const st = exp.annotatedSteps[clamped - 1];
  dom.calloutMove.textContent = st.move;
  dom.calloutTitle.textContent = `Step ${st.stepNumber} of ${total} — ${st.move} (${formatTimeSec(st.startMs)})`;
  dom.calloutDesc.textContent = `${st.plainAction} ${st.impactText}`;
  dom.videoKeyframeLabel.textContent = `Move ${st.stepNumber}: ${st.move}`;

  if (seekVideo && dom.chkSyncVideo.checked && dom.playbackVideo.readyState >= 1) {
    dom.playbackVideo.currentTime = Math.max(0, st.startMs / 1000);
  }

  if (animate) {
    state.cube3d.setState(st.stateBefore);
    const dur = Math.round(380 / state.playbackSpeed);
    await state.cube3d.animateMove(st.move, dur);
    render2DNet(st.stateAfter);
  } else {
    state.cube3d.setState(st.stateAfter);
    render2DNet(st.stateAfter);
  }
}

async function startPlayback() {
  const rec = state.reconstruction;
  if (!rec || rec.steps.length === 0) return;

  if (state.currentStepIdx >= rec.steps.length) {
    await goToStep(0, { animate: false, seekVideo: true });
  }

  state.isPlaying = true;
  const myToken = ++state.playToken;
  dom.btnPlayPause.textContent = '⏸ Pause';

  while (state.isPlaying && myToken === state.playToken && state.currentStepIdx < rec.steps.length) {
    const nextIdx = state.currentStepIdx + 1;
    await goToStep(nextIdx, { animate: true, seekVideo: true });
    if (!state.isPlaying || myToken !== state.playToken) break;
    await new Promise((r) => setTimeout(r, Math.round(360 / state.playbackSpeed)));
  }

  if (myToken === state.playToken) {
    stopPlayback();
  }
}

function stopPlayback() {
  state.isPlaying = false;
  state.playToken++;
  dom.btnPlayPause.textContent = '▶ Play Solution';
}

// ============================================================================
// Utilities & File Export
// ============================================================================
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function downloadText(filename, content, mime = 'text/plain') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ============================================================================
// Event Binding
// ============================================================================
function initEvents() {
  // Stage stepper clicks
  dom.stepperBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!btn.disabled) setStage(btn.dataset.stage);
    });
  });

  // Camera controls
  dom.btnToggleCamera.addEventListener('click', () => {
    if (state.stream) stopCamera();
    else startCamera(dom.cameraSelect.value || null);
  });
  dom.btnStartCameraHero.addEventListener('click', () => startCamera(dom.cameraSelect.value || null));
  dom.cameraSelect.addEventListener('change', () => {
    if (state.stream) startCamera(dom.cameraSelect.value || null);
  });
  dom.chkMirror.addEventListener('change', () => {
    dom.cameraStage.classList.toggle('mirrored', dom.chkMirror.checked);
  });

  // Recording
  dom.btnRecord.addEventListener('click', startRecording);
  dom.btnStopRecord.addEventListener('click', stopRecording);

  // Demo buttons
  dom.btnQuickDemo.addEventListener('click', runDemoSolve);
  dom.btnDemoHero.addEventListener('click', runDemoSolve);

  // Video file uploads
  const onFileSelected = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    loadVideoAsset(file, `Uploaded: ${file.name}`, null);
    runFullAnalysisPipeline();
    e.target.value = '';
  };
  dom.videoUpload.addEventListener('change', onFileSelected);
  dom.videoUploadHero.addEventListener('change', onFileSelected);
  dom.btnAnalyzeNow.addEventListener('click', () => runFullAnalysisPipeline());

  // Framing mode radio buttons
  document.querySelectorAll('input[name="view-mode"]').forEach((radio) => {
    radio.addEventListener('change', (e) => {
      state.viewMode = e.target.value;
    });
  });

  // Color calibration
  dom.calSwatches.querySelectorAll('.cal-swatch').forEach((btn) => {
    btn.addEventListener('click', () => startCalibration(btn.dataset.color));
  });
  dom.btnCancelCal.addEventListener('click', cancelCalibration);
  dom.btnResetCal.addEventListener('click', () => {
    state.classifier.reset();
    cancelCalibration();
    const defaults = { W: '#f8fafc', Y: '#facc15', G: '#22c55e', B: '#2563eb', R: '#ef4444', O: '#f97316' };
    dom.calSwatches.querySelectorAll('.cal-swatch').forEach((btn) => {
      btn.classList.remove('calibrated');
      btn.querySelector('span').style.background = defaults[btn.dataset.color];
    });
  });
  dom.guideOverlay.addEventListener('click', handleOverlayClickForCalibration);

  // ROI sliders
  const updateRoi = () => {
    state.roiTransform.scale = parseFloat(dom.roiScale.value);
    state.roiTransform.offsetX = parseFloat(dom.roiX.value);
    state.roiTransform.offsetY = parseFloat(dom.roiY.value);
    dom.lblRoiScale.textContent = `${Math.round(state.roiTransform.scale * 100)}%`;
    dom.lblRoiX.textContent = `${Math.round(state.roiTransform.offsetX * 100)}%`;
    dom.lblRoiY.textContent = `${Math.round(state.roiTransform.offsetY * 100)}%`;
  };
  dom.roiScale.addEventListener('input', updateRoi);
  dom.roiX.addEventListener('input', updateRoi);
  dom.roiY.addEventListener('input', updateRoi);
  dom.btnResetRoi.addEventListener('click', () => {
    dom.roiScale.value = '1.0';
    dom.roiX.value = '0';
    dom.roiY.value = '0';
    updateRoi();
  });

  // Results controls
  dom.btnNewSolve.addEventListener('click', () => setStage('capture'));
  dom.btnReanalyze.addEventListener('click', () => runFullAnalysisPipeline());
  dom.btnReset3d.addEventListener('click', () => state.cube3d?.resetCamera());
  dom.chkVideoOverlay.addEventListener('change', drawPlaybackOverlay);

  // Playback buttons
  dom.btnStepStart.addEventListener('click', () => { stopPlayback(); goToStep(0, { animate: false, seekVideo: true }); });
  dom.btnStepPrev.addEventListener('click', () => { stopPlayback(); goToStep(state.currentStepIdx - 1, { animate: false, seekVideo: true }); });
  dom.btnStepNext.addEventListener('click', () => { stopPlayback(); goToStep(state.currentStepIdx + 1, { animate: true, seekVideo: true }); });
  dom.btnStepEnd.addEventListener('click', () => { stopPlayback(); goToStep(state.reconstruction?.steps.length || 0, { animate: false, seekVideo: true }); });
  dom.btnPlayPause.addEventListener('click', () => {
    if (state.isPlaying) stopPlayback();
    else startPlayback();
  });
  dom.playbackSpeed.addEventListener('change', () => {
    state.playbackSpeed = parseFloat(dom.playbackSpeed.value);
  });

  // Timeline click scrubbing
  dom.timelineCanvas.addEventListener('click', (e) => {
    const steps = state.reconstruction?.steps || [];
    if (steps.length === 0) return;
    const rect = dom.timelineCanvas.getBoundingClientRect();
    const frac = (e.clientX - rect.left) / rect.width;
    const totalMs = Math.max(1000, state.visionResult?.durationMs || steps[steps.length - 1].endMs);
    const targetMs = frac * totalMs;
    // Find nearest move
    let bestIdx = 0;
    let bestDist = Infinity;
    steps.forEach((st, idx) => {
      const d = Math.abs(st.peakMs - targetMs);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = idx + 1;
      }
    });
    stopPlayback();
    goToStep(bestIdx, { animate: false, seekVideo: true });
  });

  // Move Inspector manual edits
  dom.btnApplyEdits.addEventListener('click', () => {
    const moves = parseMoveString(dom.editMovesInput.value);
    if (moves.length === 0) {
      alert('Please enter at least one valid Singmaster move (e.g., R U R\' U\').');
      return;
    }
    stopPlayback();
    state.reconstruction = rebuildFromEditedMoves(moves, state.autoReconstruction?.steps || [], {
      initialCube: state.autoReconstruction?.initialCube,
      finalCube: state.autoReconstruction?.finalCube,
      anchorEnd: dom.chkEndsSolved.checked,
    });
    state.explanation = generateSolutionExplanation(state.reconstruction, state.visionResult);
    renderResultsStudio();
  });

  dom.btnRestoreAuto.addEventListener('click', () => {
    if (!state.autoReconstruction) return;
    stopPlayback();
    state.reconstruction = state.autoReconstruction;
    state.explanation = generateSolutionExplanation(state.reconstruction, state.visionResult);
    renderResultsStudio();
  });

  // Exports
  dom.btnExportMd.addEventListener('click', () => {
    if (!state.explanation || !state.reconstruction) return;
    const md = exportSolutionMarkdown(state.explanation, state.reconstruction);
    downloadText('rubiks-cube-solution-guide.md', md, 'text/markdown');
  });

  dom.btnExportJson.addEventListener('click', () => {
    if (!state.explanation || !state.reconstruction) return;
    const payload = {
      overview: state.explanation.overviewText,
      metrics: state.explanation.metrics,
      initialCube: state.reconstruction.initialCube.toString(),
      finalCube: state.reconstruction.finalCube.toString(),
      moves: state.reconstruction.steps.map((s) => ({
        step: s.index + 1,
        move: s.move,
        startMs: s.startMs,
        endMs: s.endMs,
        confidence: Number(s.confidence.toFixed(3)),
        source: s.source,
      })),
      phases: state.explanation.phases.map((p) => ({
        number: p.number,
        title: p.title,
        badge: p.badge,
        goal: p.goal,
        explanation: p.explanation,
        moves: p.moves,
        patterns: p.patterns.map((pt) => pt.name),
      })),
    };
    downloadText('rubiks-cube-reconstruction.json', JSON.stringify(payload, null, 2), 'application/json');
  });

  // Keyboard shortcuts when in results stage
  window.addEventListener('keydown', (e) => {
    if (state.stage !== 'results') return;
    if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT') return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (state.isPlaying) stopPlayback();
      else startPlayback();
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      stopPlayback();
      goToStep(state.currentStepIdx + 1, { animate: true, seekVideo: true });
    } else if (e.code === 'ArrowLeft') {
      e.preventDefault();
      stopPlayback();
      goToStep(state.currentStepIdx - 1, { animate: false, seekVideo: true });
    }
  });
}

// Initialize
initEvents();
populateCameraList();
