import { findReceiptCorners, straightenReceipt } from './receipt-autocrop.js';

const token = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
const get = id => document.getElementById(id);
const status = get('status');
const source = get('source');
const live = get('live');
const review = get('review');
const video = live.querySelector('video');
const canvas = review.querySelector('canvas');
const overlay = get('corners');
const handles = [...overlay.querySelectorAll('circle')];
const sample = document.createElement('canvas');
const sampleContext = sample.getContext('2d', { willReadFrequently: true });
let stream;
let timer;
let corners;
let stableCorners;
let stableSince;

function detect(image, width, height) {
  const scale = Math.min(1, 240 / Math.max(width, height));
  sample.width = Math.max(1, Math.round(width * scale));
  sample.height = Math.max(1, Math.round(height * scale));
  sampleContext.drawImage(image, 0, 0, sample.width, sample.height);
  return findReceiptCorners(sampleContext.getImageData(0, 0, sample.width, sample.height))
    ?.map(({ x, y }) => ({ x: (x + 0.5) / sample.width, y: (y + 0.5) / sample.height }));
}

function draw(svg, points) {
  svg.querySelector('polygon').setAttribute('points', points?.map(({ x, y }) => [x * 1000, y * 1000].join(',')).join(' ') || '');
}

function stopCamera() {
  clearInterval(timer);
  stream?.getTracks().forEach(track => track.stop());
  stream = undefined;
  video.srcObject = null;
  live.hidden = true;
}

function drawCrop() {
  draw(overlay, corners);
  handles.forEach((handle, index) => {
    handle.setAttribute('cx', corners[index].x * 1000);
    handle.setAttribute('cy', corners[index].y * 1000);
  });
}

function showReview(image, width, height) {
  const scale = Math.min(1, 2400 / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  stopCamera();
  const detected = detect(canvas, canvas.width, canvas.height);
  corners = detected || [{ x: 0.03, y: 0.03 }, { x: 0.97, y: 0.03 }, { x: 0.97, y: 0.97 }, { x: 0.03, y: 0.97 }];
  get('crop').checked = Boolean(detected);
  overlay.toggleAttribute('hidden', !detected);
  drawCrop();
  source.hidden = true;
  review.hidden = false;
  status.textContent = 'Review the receipt. Turn on cropping to adjust the four corners.';
}

function capture() {
  if (video.readyState >= 2 && video.videoWidth) showReview(video, video.videoWidth, video.videoHeight);
}

function preview() {
  if (video.readyState < 2 || !video.videoWidth) return;
  const points = detect(video, video.videoWidth, video.videoHeight);
  draw(live.querySelector('svg'), points);
  status.textContent = points ? 'Hold steady or tap Capture.' : 'Fit the entire receipt inside the frame.';
  if (!points || !get('auto').checked) {
    stableCorners = undefined;
  } else if (!stableCorners || points.some(({ x, y }, i) => Math.hypot(x - stableCorners[i].x, y - stableCorners[i].y) > 0.025)) {
    stableCorners = points;
    stableSince = performance.now();
  } else if (performance.now() - stableSince >= 900) {
    capture();
  }
}

get('camera').addEventListener('click', async () => {
  const button = get('camera');
  button.disabled = true;
  get('file').disabled = true;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
      facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1920 },
    } });
    video.srcObject = stream;
    live.hidden = false;
    source.hidden = true;
    stableCorners = undefined;
    await video.play();
    timer = setInterval(preview, 150);
  } catch {
    stopCamera();
    source.hidden = false;
    status.textContent = 'Could not open the camera. Check permissions or choose a photo.';
  } finally {
    button.disabled = false;
    get('file').disabled = false;
  }
});

get('file').addEventListener('change', async event => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  get('camera').disabled = true;
  event.target.disabled = true;
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    showReview(image, image.naturalWidth, image.naturalHeight);
  } catch {
    status.textContent = 'Could not open this photo. Try a JPEG or PNG.';
  } finally {
    URL.revokeObjectURL(url);
    get('camera').disabled = false;
    event.target.disabled = false;
  }
});

get('capture').addEventListener('click', capture);
get('cancel-camera').addEventListener('click', () => {
  stopCamera();
  source.hidden = false;
  status.textContent = 'Open the camera or choose a receipt photo.';
});
get('crop').addEventListener('change', event => { overlay.toggleAttribute('hidden', !event.target.checked); });
get('reset').addEventListener('click', () => {
  review.hidden = true;
  source.hidden = false;
  status.textContent = 'Open the camera or choose a receipt photo.';
});
window.addEventListener('pagehide', () => {
  if (live.hidden) return;
  stopCamera();
  source.hidden = false;
});

function move(index, x, y) {
  corners[index] = { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
  drawCrop();
}

handles.forEach((handle, index) => {
  handle.addEventListener('pointerdown', event => handle.setPointerCapture(event.pointerId));
  handle.addEventListener('pointermove', event => {
    if (!handle.hasPointerCapture(event.pointerId)) return;
    const rect = overlay.getBoundingClientRect();
    move(index, (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
  });
  handle.addEventListener('keydown', event => {
    const offset = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!offset) return;
    event.preventDefault();
    move(index, corners[index].x + offset[0] / 100, corners[index].y + offset[1] / 100);
  });
});

get('upload').addEventListener('click', async () => {
  review.querySelectorAll('button, input').forEach(control => { control.disabled = true; });
  try {
    const output = get('crop').checked
      ? straightenReceipt(canvas, corners.map(({ x, y }) => ({ x: x * canvas.width, y: y * canvas.height })))
      : canvas;
    if (!output) throw new Error('Adjust the corners so that they outline the receipt without crossing.');
    const photo = await new Promise(resolve => output.toBlob(resolve, 'image/jpeg', 0.9));
    if (!photo) throw new Error('Could not prepare the photo. Try taking it again.');
    status.textContent = 'Uploading receipt…';
    const result = await fetch('/upload', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'image/jpeg' },
      body: photo,
    });
    if (!result.ok) {
      const body = await result.json().catch(() => null);
      throw new Error(body?.error || 'Could not upload the receipt.');
    }
    review.hidden = true;
    status.textContent = 'Receipt uploaded. Look under Pending Receipts in PurchasePilot.';
  } catch (error) {
    status.textContent = error.message || 'Could not upload the receipt. Try again.';
  } finally {
    review.querySelectorAll('button, input').forEach(control => { control.disabled = false; });
  }
});

if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
  source.hidden = true;
  status.textContent = 'Open a new phone scanning link from PurchasePilot on your PC.';
}
