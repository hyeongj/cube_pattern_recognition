/**
 * photos-app.js — Take photos with the computer's camera and save them, at full camera resolution,
 * in the project's test-photos folder (written by server.py).
 */

const $ = (id) => document.getElementById(id);
const video = $('cam-video');
const API = '/api/photos';
const CAMERA_KEY = 'cubeguide-photo-camera';
const BUILT_IN = /integrated|built-?in|internal|facetime|easycamera|truevision|surface camera front/i;

let stream = null;
let saving = false;

function setStatus(text, isError = false) {
  $('status').textContent = text;
  $('status').style.color = isError ? 'var(--warning)' : '';
}

const openStream = (deviceId) =>
  navigator.mediaDevices.getUserMedia({
    video: {
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    },
    audio: false,
  });

const currentCamera = () => stream?.getVideoTracks()[0]?.getSettings().deviceId;

function stopCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
  $('btn-save').disabled = true;
  $('btn-cam').textContent = 'Start Camera';
}

/** Open the chosen camera, or by default the last one used, else the built-in one. */
async function startCamera(chosenId = null) {
  stopCamera();
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus('This browser cannot use the camera here. Open the page through http://localhost.', true);
    return;
  }
  setStatus('Starting camera… allow access if the browser asks.');
  try {
    stream = await openStream(chosenId);
    // Camera names are only available once access has been granted
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    if (!chosenId) {
      const wanted =
        cams.find((c) => c.deviceId === localStorage.getItem(CAMERA_KEY)) || cams.find((c) => BUILT_IN.test(c.label));
      if (wanted && wanted.deviceId !== currentCamera()) {
        stopCamera();
        stream = await openStream(wanted.deviceId);
      }
    }
    $('cam-select').replaceChildren(...cams.map((c, i) => new Option(c.label || `Camera ${i + 1}`, c.deviceId)));
    $('cam-select').value = currentCamera();
    video.srcObject = stream;
    await video.play();
    $('btn-save').disabled = false;
    $('btn-cam').textContent = 'Stop Camera';
    setStatus(`Ready (${video.videoWidth} × ${video.videoHeight}).`);
  } catch (err) {
    stopCamera();
    const why =
      err.name === 'NotAllowedError'
        ? 'Camera access is blocked. Allow it in the browser’s address bar, then click Start Camera.'
        : err.name === 'NotReadableError'
          ? 'The camera is in use by another app. Close it, then click Start Camera.'
          : `Could not open the camera: ${err.message}`;
    setStatus(why, true);
  }
}

async function callServer(options) {
  let res;
  try {
    res = await fetch(API, options);
  } catch {
    throw new Error('The server is not running. Start it with: python server.py');
  }
  if (res.status === 404 || res.status === 501) {
    throw new Error('The running server is an older version. Stop it and run python server.py again.');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Server error ${res.status}`);
  return body;
}

function showPhotos({ folder, files }) {
  $('folder').textContent = folder;
  $('count').textContent = files.length;
  $('gallery').replaceChildren(
    ...files.map((name) => {
      const link = document.createElement('a');
      link.className = 'photo-slot filled';
      link.href = `test-photos/${encodeURIComponent(name)}`;
      link.target = '_blank';
      link.title = name;
      const thumb = document.createElement('div');
      thumb.className = 'slot-thumb';
      const img = document.createElement('img');
      img.src = link.href;
      img.alt = name;
      img.loading = 'lazy';
      thumb.append(img);
      link.append(thumb);
      return link;
    })
  );
}

async function takePhoto() {
  if (!stream || saving || video.readyState < 2) return;
  saving = true;
  $('btn-save').disabled = true;
  try {
    // The true camera image: Mirror only changes the preview
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    $('shutter-flash').classList.add('flash');
    setTimeout(() => $('shutter-flash').classList.remove('flash'), 50);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.95));
    const saved = await callServer({ method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
    showPhotos(saved);
    setStatus(`✓ Saved ${saved.saved}`);
  } catch (err) {
    setStatus(`Photo not saved. ${err.message}`, true);
  } finally {
    saving = false;
    $('btn-save').disabled = !stream;
  }
}

$('btn-save').addEventListener('click', takePhoto);
$('btn-cam').addEventListener('click', () => (stream ? (stopCamera(), setStatus('Camera stopped.')) : startCamera()));
$('cam-select').addEventListener('change', (e) => {
  localStorage.setItem(CAMERA_KEY, e.target.value);
  startCamera(e.target.value);
});
$('chk-mirror').addEventListener('change', (e) => $('cam-box').classList.toggle('mirrored', e.target.checked));
window.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || e.repeat || e.target.closest?.('button, select, input, a')) return;
  e.preventDefault();
  takePhoto();
});

callServer().then(showPhotos, (err) => {
  $('folder').textContent = 'unavailable';
  setStatus(err.message, true);
});
startCamera();
