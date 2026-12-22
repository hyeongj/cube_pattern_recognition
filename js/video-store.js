/**
 * video-store.js — Keeps solve recordings in the project's test-videos folder (written by server.py),
 * each with a report of what the analyzer made of it.
 */

const API = '/api/videos';

async function call(path = '', options) {
  let res;
  try {
    res = await fetch(API + path, options);
  } catch {
    throw new Error('The server is not running. Start it with: python server.py');
  }
  const body = await res.json().catch(() => null);
  if (!body) throw new Error('The running server is an older version. Stop it and run python server.py again.');
  if (!res.ok) throw new Error(body.error || `Server error ${res.status}`);
  return body;
}

/** @returns { folder, videos: [{ name, bytes, report }] }, newest first */
export const listVideos = () => call();

/** Save a video; returns its file name. */
export async function saveVideo(blob) {
  const type = blob.type.split(';')[0] || 'video/webm';
  return (await call('', { method: 'POST', headers: { 'Content-Type': type }, body: blob })).saved;
}

export const saveReport = (name, report) =>
  call(`/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(report) });

export async function loadVideo(name) {
  const res = await fetch(`test-videos/${name}`);
  if (!res.ok) throw new Error('This video is no longer in the folder.');
  return res.blob();
}
