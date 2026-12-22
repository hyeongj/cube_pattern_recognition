/**
 * app.js — Main Application Controller for CubeLens
 *
 * Orchestrates:
 *  - Camera preview and recording; every frame is analysed while recording (solve-reader.js)
 *  - Video file upload and a synthetic demo solve
 *  - Move reconstruction -> explanation
 *  - Synchronized playback of the video + interactive 3D cube + 2D unfolded net + timeline
 *  - Move Inspector manual editing & Markdown/JSON export
 */

import { COLOR_HEX, COLOR_NAMES, CubeState, DEFAULT_FACE_COLOR, FACES, parseMoveString } from './cube.js';
import { Cube3DView, generateSyntheticSolveVideo } from './cube3d.js';
import { SolveReader } from './solve-reader.js';
import { requestScramble, showScramble } from './scramble.js';
import { UNSEEN, buildReconstruction, rebuildFromEditedMoves } from './reconstructor.js';
import { listVideos, loadVideo, saveReport, saveVideo } from './video-store.js';
import { generateSolutionExplanation, exportSolutionMarkdown, formatTimeSec } from './explainer.js';

// ============================================================================
// Application State
// ============================================================================
const state = {
  stage: 'capture', // 'capture' | 'analyzing' | 'results'
  reader: null, // SolveReader, created when first needed
  recording: false,

  // Camera & Recording
  stream: null,
  mediaRecorder: null,
  recordedChunks: [],
  recordingStartMs: 0,
  recordTimerId: null,
  liveLoopId: null,
  latest: null, // { reading, at } newest cube found in the camera picture

  // Active Video Asset
  videoBlob: null,
  videoUrl: null,
  videoLabel: '',
  demoGroundTruth: null,
  saved: null, // Promise of the active video's file name in test-videos/ (null when not saved)
  report: null, // what the analyzer made of the active video

  // Analysis & Reconstruction Results
  frames: [], // { t, reading } for every frame showing a cube
  frameCount: 0,
  durationMs: 0,
  thumbToken: 0,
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
  recHint: $('rec-hint'),
  liveScramble: $('live-scramble'),
  resScramble: $('res-scramble'),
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
  btnSaveVideo: $('btn-save-video'),
  chkAutoSave: $('chk-auto-save'),
  saveStatus: $('save-status'),
  savedFolder: $('saved-folder'),
  savedList: $('saved-list'),
  captureMessage: $('capture-message'),
  recordSteps: $('record-steps'),
  sideDots: $('side-dots'),

  // Analyzing
  analyzeTitle: $('analyze-title'),
  analyzeStatus: $('analyze-status'),
  analyzeProgressBar: $('analyze-progress-bar'),
  pipeSteps: [$('pipe-1'), $('pipe-2'), $('pipe-3')],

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
  checkCard: $('check-card'),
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
      frameRate: { ideal: 60 }, // fast turns last only a few frames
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
  state.latest = null;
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

/** The background reader; its workers start on first use. */
function getReader() {
  state.reader ??= new SolveReader({ onReading: onLiveReading, onStart: showStartProgress });
  return state.reader;
}

function onLiveReading({ reading }) {
  if (state.stage !== 'capture' || !state.stream) return;
  const now = performance.now();
  if (reading) state.latest = { reading, at: now };
  const visible = state.latest && now - state.latest.at < 600;
  if (state.recording && state.reader.finder.start) {
    const hidden = now - (state.latest?.at ?? 0) > HIDDEN_MS;
    if (hidden !== state.hiddenHint) {
      state.hiddenHint = hidden;
      setRecordStep('solve', hidden ? 'I can’t see the cube. Hold it closer and higher, and show two sides.' : 'Keep solving, and finish by holding the solved cube still.');
    }
  }
  dom.liveConfBadge.textContent = visible ? 'Cube found' : 'No cube in view';
  dom.liveConfBadge.className = `pill ${visible ? 'pill-success' : 'pill-warning'}`;
}

function startLiveOverlayLoop() {
  const overlay = dom.guideOverlay;
  const ctx = overlay.getContext('2d');
  getReader().reset(false);

  const tick = () => {
    if (!state.stream) return;
    const video = dom.cameraPreview;
    if (state.stage === 'capture' && video.readyState >= 2) { // leave the workers to the analysis otherwise
      const now = performance.now();
      state.reader.addFrame(video, Math.round(now - (state.recording ? state.recordingStartMs : 0)));
      if (overlay.width !== video.videoWidth || overlay.height !== video.videoHeight) {
        overlay.width = video.videoWidth;
        overlay.height = video.videoHeight;
      }
      ctx.clearRect(0, 0, overlay.width, overlay.height);
      if (state.latest && now - state.latest.at < 350) drawReading(ctx, state.latest.reading, dom.chkMirror.checked);
    }
    state.liveLoopId = requestAnimationFrame(tick);
  };
  state.liveLoopId = requestAnimationFrame(tick);
}

/** Outline the sides of the cube that were found and mark the stickers with the colours seen. */
function drawReading(ctx, reading, mirrored = false) {
  const { width, height } = ctx.canvas;
  const at = ({ x, y }) => [(mirrored ? 1 - x : x) * width, y * height];
  ctx.lineJoin = 'round';
  for (const face of Object.values(reading.faces)) {
    ctx.beginPath();
    face.corners.forEach((p) => ctx.lineTo(...at(p)));
    ctx.closePath();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = Math.max(2, width / 320);
    ctx.stroke();
    face.centers.forEach((p, k) => {
      const sticker = face.stickers[k];
      if (!sticker) return;
      ctx.beginPath();
      ctx.arc(...at(p), width / 160, 0, Math.PI * 2);
      ctx.fillStyle = `rgb(${sticker.rgb.map(Math.round).join()})`;
      ctx.fill();
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = Math.max(1, width / 640);
      ctx.stroke();
    });
  }
}

// ============================================================================
// Recording checklist
// ============================================================================
const HIDDEN_MS = 1500; // unseen for this long while solving: tell the user
const AUTO_SAVE_KEY = 'cubelens-auto-save';
const RECORD_STEPS = ['show', 'solve', 'finish'];

function setRecordStep(step, hint) {
  const active = RECORD_STEPS.indexOf(step);
  [...dom.recordSteps.children].forEach((li, i) => {
    li.classList.toggle('active', i === active);
    li.classList.toggle('done', active > i);
  });
  dom.recHint.classList.toggle('hidden', !hint);
  dom.recHint.textContent = hint || '';
}

function showSideDots(seenSides = []) {
  dom.sideDots.innerHTML = FACES.map((f) => {
    const color = DEFAULT_FACE_COLOR[f];
    return `<i class="side-dot${seenSides.includes(f) ? ' seen' : ''}" style="background:${COLOR_HEX[color]}" title="${COLOR_NAMES[color]} side"></i>`;
  }).join('');
}

/** Progress of recognising the scramble while recording. */
function showStartProgress({ start, last, active }) {
  if (!state.recording) return;
  if (start) {
    showSideDots(FACES);
    setRecordStep('solve', '✓ Cube recognised. Start solving!');
    showScramble(dom.liveScramble, start.stickers);
  } else if (active && last) {
    const seen = FACES.filter((_, f) => last.seen.slice(f * 9, f * 9 + 9).filter((v) => v > 0.3).length >= 6);
    showSideDots(seen);
    if (seen.length === 6) setRecordStep('show', 'Nearly there. Keep turning the cube slowly…');
  } else if (!active) {
    setRecordStep('solve', 'Keep solving, and finish by holding the solved cube still.');
  }
}

function showCaptureMessage(text) {
  dom.captureMessage.textContent = text || '';
  dom.captureMessage.classList.toggle('hidden', !text);
}

// ============================================================================
// Video Recording (MediaRecorder)
// ============================================================================
function startRecording() {
  if (!state.stream) return;
  showCaptureMessage('');
  state.recordedChunks = [];
  state.demoGroundTruth = null;

  const mimeType = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm', 'video/mp4'].find(
    (t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)
  ) || '';

  try {
    state.mediaRecorder = new MediaRecorder(
      state.stream,
      mimeType ? { mimeType, videoBitsPerSecond: 16000000 } : undefined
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

    state.recording = false;
    setRecordStep(null);
    const blob = new Blob(state.recordedChunks, { type: mimeType || 'video/webm' });
    state.durationMs = Math.round(performance.now() - state.recordingStartMs);
    loadVideoAsset(blob, `Camera Recording (${(state.durationMs / 1000).toFixed(1)}s)`, null);
    if (dom.chkAutoSave.checked) storeVideo();
    runFullAnalysisPipeline({ live: true }); // the frames were read while recording
  };

  getReader().reset(true);
  state.recordingStartMs = performance.now();
  state.recording = true;
  state.hiddenHint = false;
  state.mediaRecorder.start(150);
  showSideDots();
  setRecordStep('show', 'Turn the cube slowly to show all six sides.');
  showScramble(dom.liveScramble, null);
  requestScramble(new CubeState().s); // prepares the search tables, so the scramble appears at once later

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
  state.saved = null;
  state.report = null;
  dom.btnSaveVideo.disabled = false;
  dom.saveStatus.textContent = '';

  dom.loadedVideoBar.classList.remove('hidden');
  dom.loadedVideoLabel.textContent = label;
  dom.loadedVideoMeta.textContent = ` · ${(blob.size / (1024 * 1024)).toFixed(2)} MB`;
}

// ============================================================================
// Saved recordings (test-videos folder)
// ============================================================================

/** Save the active video, together with its report once there is one. */
async function storeVideo() {
  dom.btnSaveVideo.disabled = true;
  dom.saveStatus.textContent = 'Saving video…';
  const saving = saveVideo(state.videoBlob);
  state.saved = saving.catch(() => null);
  const mine = state.saved;
  try {
    const name = await saving;
    if (state.saved === mine) dom.saveStatus.textContent = `✓ Saved ${name}`;
    storeReport();
    showSavedVideos();
  } catch (err) {
    if (state.saved !== mine) return;
    state.saved = null;
    dom.btnSaveVideo.disabled = false;
    dom.saveStatus.textContent = `Video not saved. ${err.message}`;
  }
}

async function storeReport() {
  const { report, saved } = state;
  const name = report && (await saved);
  if (!name) return;
  try {
    await saveReport(name, report);
    showSavedVideos();
  } catch (err) {
    console.error('Report not saved:', err);
  }
}

/** Describe the analysis of the active video, so that mistakes can be traced afterwards. */
function makeReport(tracked, live) {
  const { reader, stream } = state;
  const camera = live && stream ? stream.getVideoTracks()[0].getSettings() : null;
  return {
    analyzedAt: new Date().toISOString(),
    live,
    camera: camera && { width: camera.width, height: camera.height, frameRate: camera.frameRate },
    cores: navigator.hardwareConcurrency,
    durationMs: state.durationMs,
    endsSolved: dom.chkEndsSolved.checked,
    framesRead: reader.count,
    framesSkipped: reader.skipped,
    framesWithCube: reader.frames.map((f) => f.t),
    scramble: reader.finder.start,
    error: tracked?.error ?? null,
    moves: null, // as shown to the user, see hold
    tracked,
  };
}

async function showSavedVideos() {
  let data;
  try {
    data = await listVideos();
  } catch (err) {
    dom.savedFolder.textContent = err.message;
    return;
  }
  dom.savedFolder.textContent = data.folder;
  dom.savedList.replaceChildren(
    ...data.videos.map(({ name, bytes, report }) => {
      const row = document.createElement('li');
      const text = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = name;
      const note = document.createElement('span');
      const outcome = !report
        ? 'not analyzed yet'
        : report.correctedMoves
          ? `${report.correctedMoves.length} turns, corrected by you`
          : report.moves
            ? `${report.moves.length} turns${report.warnings?.length ? ', with doubts' : ''}`
            : 'could not be worked out';
      note.textContent = `${(bytes / (1024 * 1024)).toFixed(1)} MB · ${outcome}`;
      text.append(title, note);
      const button = document.createElement('button');
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = 'Analyze';
      button.onclick = () => openSavedVideo(name);
      row.append(text, button);
      return row;
    })
  );
}

async function openSavedVideo(name) {
  if (state.recording) return;
  try {
    loadVideoAsset(await loadVideo(name), name, null);
  } catch (err) {
    showCaptureMessage(err.message);
    return;
  }
  state.saved = Promise.resolve(name);
  dom.btnSaveVideo.disabled = true;
  dom.saveStatus.textContent = '✓ In the folder';
  runFullAnalysisPipeline();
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

  try {
    const demo = await generateSyntheticSolveVideo({
      preset: 'cfop-demo',
      onProgress: (p) => {
        dom.analyzeProgressBar.style.width = `${Math.round(p * 38)}%`;
        dom.analyzeStatus.textContent = `Recording demo solve video (${Math.round(p * 100)}%)...`;
      },
    });
    loadVideoAsset(demo.blob, `Demo Solve Video (${(demo.durationMs / 1000).toFixed(1)}s)`, demo.groundTruth);
    await runFullAnalysisPipeline({ baseProgressPct: 38 });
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

const FAILURES = {
  'no-cube': 'No cube could be found in the video. Keep the whole cube in the picture, not too small, in good light.',
  'not-solved-at-end':
    'The solve could not be worked out: neither the starting cube nor the solved cube at the end was seen clearly. Show all six sides before you start, and hold the solved cube still for a second at the end.',
  'turns-not-seen':
    'The turns could not be worked out: while you were solving, the cube was hidden, blurred or too small in most of the video. Hold it closer to the camera and up in front of you, light it well, keep two sides in view, and turn more slowly.',
  'no-anchor': 'The starting cube was not seen clearly. Turn the cube slowly to show all six sides before you start solving.',
};

/** live: the frames of this video were already read while it was being recorded. */
async function runFullAnalysisPipeline({ baseProgressPct = 0, live = false } = {}) {
  if (!state.videoUrl) {
    showCaptureMessage('Record or upload a solve video first.');
    return;
  }

  showCaptureMessage('');
  setStage('analyzing');
  dom.analyzeTitle.textContent = 'Analyzing Solve Recording...';
  setPipelineStep(0);
  const showPct = (pct) => (dom.analyzeProgressBar.style.width = `${Math.round(pct)}%`);
  showPct(baseProgressPct);

  try {
    const reader = getReader();
    if (!live) {
      await reader.readFile(state.videoUrl, (frac, sec) => {
        dom.analyzeStatus.textContent = `Reading the cube in every frame (${sec.toFixed(1)} s)...`;
        if (frac !== null) showPct(baseProgressPct + frac * (85 - baseProgressPct));
        state.durationMs = Math.round(sec * 1000);
      });
    }

    setPipelineStep(1);
    showPct(88);
    dom.analyzeStatus.textContent = 'Working out the turns that explain the whole recording...';
    const tracked = await reader.finish({ endsSolved: dom.chkEndsSolved.checked });
    if (!tracked) throw new Error('The analysis stopped unexpectedly. Please try again.');
    state.frames = reader.frames;
    state.frameCount = reader.count;
    state.report = makeReport(tracked, live);
    if (tracked.error) {
      showScramble(dom.liveScramble, reader.finder.start?.stickers ?? null); // the scramble is still useful
      throw new Error(FAILURES[tracked.error]);
    }

    setPipelineStep(2);
    showPct(96);
    state.autoReconstruction = buildReconstruction(tracked);
    state.reconstruction = state.autoReconstruction;
    state.explanation = generateSolutionExplanation(state.reconstruction);
    const { steps, hold, warnings } = state.reconstruction;
    Object.assign(state.report, { moves: steps.map((s) => s.move), hold, warnings });
    const from = tracked.lostStart ? `Cube at ${formatTimeSec(tracked.startMs)}` : 'Scramble';
    showScramble(dom.resScramble, tracked.startStickers, from);
    renderResultsStudio();
    setStage('results');
  } catch (err) {
    console.error(err);
    setStage('capture');
    showCaptureMessage(err.message);
  } finally {
    storeReport();
    if (state.stream && !state.recording) state.reader.reset(false);
  }
}

// ============================================================================
// Results Studio Rendering
// ============================================================================
function renderResultsStudio() {
  const rec = state.reconstruction;
  const exp = state.explanation;
  if (!rec || !exp) return;

  // Status badges & metrics
  dom.resStatusBadge.textContent = rec.endsSolved ? '✓ Solve reconstructed' : 'Partly reconstructed';
  dom.resStatusBadge.className = `pill ${rec.endsSolved && rec.warnings.length === 0 ? 'pill-success' : 'pill-warning'}`;
  dom.resMethodBadge.textContent = {
    both: 'Scramble and solved cube both seen',
    forward: 'Followed from the scramble',
    backward: 'Worked back from the solved cube',
    edited: 'Edited by you',
  }[rec.method];

  // If this was the synthetic demo, show genuine ground-truth vs pixel-reconstructed accuracy!
  if (state.demoGroundTruth) {
    const gt = state.demoGroundTruth.moves; // made with white on top and green in front
    const names = Object.fromEntries(FACES.map((f) => [f, FACES.find((g) => DEFAULT_FACE_COLOR[g] === rec.initialCube.getCenter(f))]));
    const got = rec.steps.map((s) => (names[s.move[0]] ?? '?') + s.move.slice(1));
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
  dom.mKeyframes.textContent = `cube seen in ${Math.round((100 * state.frames.length) / Math.max(1, state.frameCount))}% of frames`;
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
  const video = dom.playbackVideo;
  if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
    canvas.width = video.videoWidth || 480;
    canvas.height = video.videoHeight || 360;
  }
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!dom.chkVideoOverlay.checked || state.frames.length === 0) return;
  const t = video.currentTime * 1000;
  const near = state.frames.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
  if (Math.abs(near.t - t) < 150) drawReading(ctx, near.reading);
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
        <p class="muted">No moves were reconstructed. Try recording again in better light, or use the Move Inspector on the right to enter moves.</p>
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

/** Pictures of the moment after each uncertain turn, so they are quick to check. */
async function renderKeyframeStrip() {
  const token = ++state.thumbToken;
  const steps = state.reconstruction.steps.filter((s) => s.ambiguous && s.move !== UNSEEN).slice(0, 12);
  dom.checkCard.classList.toggle('hidden', steps.length === 0);
  dom.keyframeStrip.innerHTML = '';
  if (steps.length === 0 || !state.videoUrl) return;

  const items = steps.map((s) => {
    const item = document.createElement('button');
    item.className = 'kf-thumb';
    item.innerHTML = `<canvas width="160" height="120"></canvas><span>${escapeHtml(s.move)} · ${formatTimeSec(s.endMs)}</span>`;
    item.onclick = () => goToStep(s.index + 1, { animate: true, seekVideo: true });
    dom.keyframeStrip.appendChild(item);
    return item;
  });
  const video = document.createElement('video');
  Object.assign(video, { muted: true, preload: 'auto', src: state.videoUrl });
  for (const [i, s] of steps.entries()) {
    await new Promise((resolve) => {
      video.onseeked = resolve;
      video.onerror = resolve;
      video.currentTime = s.endMs / 1000;
    });
    if (token !== state.thumbToken) return;
    const canvas = items[i].firstElementChild;
    const scale = Math.max(160 / (video.videoWidth || 160), 120 / (video.videoHeight || 120));
    const [w, h] = [video.videoWidth * scale, video.videoHeight * scale];
    canvas.getContext('2d').drawImage(video, (160 - w) / 2, (120 - h) / 2, w, h);
  }
}

function drawTimelineCanvas() {
  const canvas = dom.timelineCanvas;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const steps = state.reconstruction?.steps || [];
  const totalMs = Math.max(1000, state.durationMs);

  // Background grid line
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, h - 22);
  ctx.lineTo(w, h - 22);
  ctx.stroke();

  // How clearly the cube was seen over time
  ctx.fillStyle = 'rgba(56, 189, 248, 0.35)';
  for (const { t, reading } of state.frames) {
    const bar = reading.score * (h - 32);
    ctx.fillRect((t / totalMs) * w, h - 22 - bar, Math.max(1, (45 / totalMs) * w), bar);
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

  if (animate && st.move !== UNSEEN) {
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
  downloadBlob(filename, new Blob([content], { type: mime }));
}

function downloadBlob(filename, blob) {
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
  dom.btnSaveVideo.addEventListener('click', storeVideo);
  dom.chkAutoSave.checked = localStorage.getItem(AUTO_SAVE_KEY) !== 'off';
  dom.chkAutoSave.addEventListener('change', () => localStorage.setItem(AUTO_SAVE_KEY, dom.chkAutoSave.checked ? 'on' : 'off'));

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
    const totalMs = Math.max(1000, state.durationMs);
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
    state.reconstruction = rebuildFromEditedMoves(moves, state.autoReconstruction);
    if (state.report) {
      state.report.correctedMoves = moves;
      state.report.correctedHold = state.autoReconstruction.hold;
      storeReport();
    }
    state.explanation = generateSolutionExplanation(state.reconstruction);
    renderResultsStudio();
  });

  dom.btnRestoreAuto.addEventListener('click', () => {
    if (!state.autoReconstruction) return;
    stopPlayback();
    state.reconstruction = state.autoReconstruction;
    state.explanation = generateSolutionExplanation(state.reconstruction);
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
showSideDots();
showSavedVideos();
