import { scanReceipt } from './receipt-ocr.js';
import { cropReceipt } from './receipt-autocrop.js';
import { fetchAccountData } from './account-session.js';

export function receiptImageUrl(id) {
  return `/api/receipts/${encodeURIComponent(id)}/image`;
}

async function readResponse(response, errorMessage) {
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || errorMessage);
  }
  return response.json();
}

export function setupReceiptLibrary({ openPurchase, linkedPurchase, useReceipt, enterManually, onEntriesChange }) {
  const get = id => document.getElementById(id);
  const dialog = get('receipt-library');
  const list = get('receipt-library-list');
  const status = get('receipt-library-status');
  const camera = get('receipt-camera');
  const liveCamera = get('receipt-camera-live');
  const cameraReview = get('receipt-camera-review');
  const captured = get('receipt-capture-preview');
  const cropControls = get('receipt-crop-controls');
  const cropFrame = get('receipt-crop-frame');
  const enhance = get('enhance-receipt');
  const autoCrop = get('autocrop-receipt');
  const crop = Object.fromEntries(Array.from(cropControls.querySelectorAll('input'), input => [input.dataset.crop, input]));
  const scanFilter = 'grayscale(1) contrast(1.4)';
  const capture = get('capture-receipt');
  const input = get('receipt-image-upload');
  const emailInput = get('receipt-email-upload');
  const reupload = get('reupload-receipt');
  const preview = get('receipt-image-preview');
  const scan = get('scan-saved-receipt');
  const manual = get('enter-scanned-receipt');
  const openLinked = get('open-linked-purchase');
  let selected;
  let stream;
  let busy = false;
  let opening = 0;
  let entries;
  let listVersion = 0;
  let original;
  let straightened;
  let autoCropTried = false;
  let autoCropEnabled = true;
  let turns = 0;

  function updateStatus(message, offerReplacement = false) {
    status.textContent = message;
    status.classList.toggle('scan-warning', offerReplacement);
    reupload.hidden = !offerReplacement;
  }

  function setBusy(value) {
    busy = value;
    for (const element of dialog.querySelectorAll('button, input')) {
      if (element.id !== 'close-receipt-library') element.disabled = value;
    }
  }

  function select(entry) {
    selected = entry;
    get('receipt-image-actions').hidden = !entry;
    preview.hidden = !entry || entry.type === 'message/rfc822';
    if (!preview.hidden) preview.src = receiptImageUrl(entry.id);
    else preview.removeAttribute('src');
    const purchase = entry && linkedPurchase(entry.id);
    scan.hidden = manual.hidden = !!purchase;
    openLinked.hidden = !purchase;
    for (const button of list.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.imageId === entry?.id));
  }

  async function loadEntries() {
    const version = ++listVersion;
    const loaded = await readResponse(await fetchAccountData('/api/receipts'), 'Could not load the receipt library.');
    if (version !== listVersion) return;
    if (entries?.length === loaded.length && entries.every((entry, index) => entry.id === loaded[index].id)) return;
    entries = loaded;
    onEntriesChange();
  }

  function renderEntries() {
    list.replaceChildren();
    if (!entries?.length) {
      const note = document.createElement('p');
      note.className = 'muted-text';
      note.textContent = 'No receipts saved yet.';
      list.append(note);
    }
    for (const entry of entries || []) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button secondary';
      button.textContent = entry.name;
      button.dataset.imageId = entry.id;
      button.setAttribute('aria-pressed', String(selected?.id === entry.id));
      button.addEventListener('click', () => { select(entry); updateStatus(''); });
      button.disabled = busy;
      list.append(button);
    }
  }

  function stopStream() {
    stream?.getTracks().forEach(track => track.stop());
    stream = undefined;
    camera.srcObject = null;
    liveCamera.hidden = true;
  }

  function stopCamera() {
    stopStream();
    cameraReview.hidden = true;
    captured.width = captured.height = 1;
    original = straightened = undefined;
  }

  function updateCrop() {
    for (const [edge, input] of Object.entries(crop)) {
      cropFrame.style.setProperty('--crop-' + edge, input.value + '%');
    }
  }

  function resetCrop() {
    for (const input of Object.values(crop)) input.value = '0';
    updateCrop();
  }

  function renderCapture() {
    const source = (autoCropEnabled && straightened) || original;
    captured.width = turns % 2 ? source.height : source.width;
    captured.height = turns % 2 ? source.width : source.height;
    const context = captured.getContext('2d');
    context.translate(captured.width / 2, captured.height / 2);
    context.rotate(turns * Math.PI / 2);
    context.drawImage(source, -source.width / 2, -source.height / 2);
  }

  function reviewCapture() {
    if (autoCropEnabled && !autoCropTried) {
      autoCropTried = true;
      try { straightened = cropReceipt(original); }
      catch { straightened = undefined; }
    }
    renderCapture();
    if (!autoCropEnabled) updateStatus('Original framing. Check that the date and total are readable.');
    else if (straightened) updateStatus('Auto Crop applied. Check that the entire receipt is visible.');
    else updateStatus('Couldn’t detect the receipt edges. Adjust the crop or retake against a darker background.');
  }

  function finish(entry, fields) {
    dialog.close();
    useReceipt(entry, fields);
  }

  async function process(entry, session) {
    stopCamera();
    updateStatus('Preparing text recognition…');
    try {
      if (entry.type === 'message/rfc822') {
        const email = await readResponse(await fetchAccountData(`/api/receipts/${entry.id}/email`), 'Could not read this email.');
        if (email.embedded && (!email.date || !email.amount)) {
          updateStatus('Reading the attached image…');
          const bytes = Uint8Array.from(atob(email.embedded.data), c => c.charCodeAt(0));
          const scanned = await scanReceipt(new Blob([bytes], { type: email.embedded.type }), () => {}).catch(() => ({}));
          for (const key of ['store','date','amount','category']) email[key] ||= scanned[key];
        }
        if (session === opening && dialog.open) finish(entry, email);
        return;
      }
      const response = await fetchAccountData(receiptImageUrl(entry.id));
      if (!response.ok) throw new Error('Could not open the saved image.');
      const fields = await scanReceipt(await response.blob(), message => {
        if (session === opening) updateStatus(message);
      });
      if (session !== opening || !dialog.open) return;
      const missing = [
        !fields.store && 'store name',
        !fields.date && 'purchase date',
        !fields.amount && 'total',
      ].filter(Boolean);
      if (missing.length) {
        const details = new Intl.ListFormat('en-US').format(missing);
        updateStatus(`We couldn’t read the ${details}. Upload a clear photo of the entire receipt, or enter the details manually.`, true);
        return;
      }
      finish(entry, fields);
    } catch {
      if (session === opening && dialog.open) {
        updateStatus('We couldn’t scan this image. Upload another receipt photo, or enter the details manually.', true);
      }
    }
  }

  async function upload(image) {
    if (!image || busy) return;
    const session = opening;
    stopCamera();
    setBusy(true);
    updateStatus('Saving the receipt photo…');
    try {
      const response = await fetchAccountData('/api/receipts', {
        method: 'POST',
        headers: { 'Content-Type': /\.eml$/i.test(image.name) ? 'message/rfc822' : image.type, 'X-Receipt-Name': encodeURIComponent(image.name) },
        body: image,
      });
      const entry = await readResponse(response, 'The receipt photo could not be saved.');
      listVersion++;
      entries = [entry, ...(entries || []).filter(item => item.id !== entry.id)];
      onEntriesChange();
      if (session !== opening || !dialog.open) return;
      select(entry);
      renderEntries();
      if (session === opening && dialog.open) await process(entry, session);
    } catch (error) {
      if (session === opening) updateStatus(error.message);
    } finally {
      if (session === opening) setBusy(false);
    }
  }

  async function retry() {
    setBusy(true);
    const session = opening;
    try { await process(selected, session); }
    finally { if (session === opening) setBusy(false); }
  }

  async function openLibrary(adding = false, selectedId) {
    opening += 1;
    const session = opening;
    select(null);
    list.replaceChildren();
    const heading = get('receipt-library-title');
    heading.textContent = selectedId ? 'Review receipt' : adding ? 'Add Receipt' : 'Receipt Library';
    heading.nextElementSibling.textContent = selectedId ? 'Save the purchase details to clear this reminder.' :
      adding ? 'Choose a source to start a purchase.' : 'Choose a saved receipt to view its purchase or enter its details.';
    dialog.querySelector('.receipt-sources').hidden = !adding;
    get('enter-receipt-without-photo').hidden = !adding;
    list.hidden = adding || Boolean(selectedId);
    dialog.showModal();
    setBusy(true);
    updateStatus('');
    try {
      await loadEntries();
      if (session !== opening || !dialog.open) return;
      select(entries?.find(entry => entry.id === selectedId));
      renderEntries();
      if (selectedId && selected && !linkedPurchase(selectedId)) {
        heading.nextElementSibling.textContent = selected.name + ' · Save the purchase details to clear this reminder.';
        await process(selected, session);
      }
      if (selectedId && !selected) updateStatus('This receipt could not be found.');
    }
    catch (error) { if (session === opening) updateStatus(error.message); }
    finally {
      if (session === opening) {
        setBusy(false);
        if (dialog.open && selected && !scan.hidden) scan.focus();
      }
    }
  }
  get('open-receipt-library').addEventListener('click', () => openLibrary());
  get('add-receipt').addEventListener('click', () => openLibrary(true));
  get('empty-add').addEventListener('click', () => openLibrary(true));
  get('enter-receipt-without-photo').addEventListener('click', () => {
    dialog.close();
    enterManually();
  });
  get('close-receipt-library').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { if (!dialog.open) stopCamera(); });
  reupload.addEventListener('click', () => input.click());
  get('choose-photo').addEventListener('click', () => input.click());
  get('choose-email').addEventListener('click', () => emailInput.click());
  for (const picker of [input, emailInput]) picker.addEventListener('change', () => {
    const [file] = picker.files;
    picker.value = '';
    void upload(file);
  });
  async function startCamera() {
    const session = opening;
    stopCamera();
    setBusy(true);
    updateStatus('Opening the camera…');
    try {
      const next = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
      if (session !== opening || !dialog.open) {
        next.getTracks().forEach(track => track.stop());
        return;
      }
      stream = next;
      camera.srcObject = stream;
      liveCamera.hidden = false;
      capture.focus();
      updateStatus('Keep the entire receipt in view. Use the guide to line it up.');
    } catch {
      if (session === opening) updateStatus('Camera unavailable. Check camera permissions or upload a photo.');
    } finally {
      if (session === opening) setBusy(false);
    }
  }
  get('start-receipt-camera').addEventListener('click', startCamera);
  get('retake-receipt').addEventListener('click', startCamera);
  capture.addEventListener('click', () => {
    if (camera.readyState < 2 || !camera.videoWidth) {
      updateStatus('Wait for the live preview before capturing.');
      return;
    }
    const scale = Math.min(1, 2000 / Math.max(camera.videoWidth, camera.videoHeight));
    original = document.createElement('canvas');
    original.width = Math.round(camera.videoWidth * scale);
    original.height = Math.round(camera.videoHeight * scale);
    original.getContext('2d').drawImage(camera, 0, 0, original.width, original.height);
    stopStream();
    turns = 0;
    autoCropTried = false;
    resetCrop();
    cropControls.open = false;
    enhance.setAttribute('aria-pressed', 'false');
    captured.style.filter = '';
    reviewCapture();
    cameraReview.hidden = false;
    get('use-camera-receipt').focus();
  });
  for (const [edge, opposite] of [['left', 'right'], ['right', 'left'], ['top', 'bottom'], ['bottom', 'top']]) {
    crop[edge].addEventListener('input', () => {
      crop[edge].value = Math.min(Number(crop[edge].value), 85 - Number(crop[opposite].value));
      updateCrop();
    });
  }
  get('rotate-receipt').addEventListener('click', () => {
    turns = (turns + 1) % 4;
    renderCapture();
    const { left, right, top, bottom } = Object.fromEntries(Object.entries(crop).map(([edge, input]) => [edge, input.value]));
    crop.left.value = bottom;
    crop.right.value = top;
    crop.top.value = left;
    crop.bottom.value = right;
    updateCrop();
  });
  autoCrop.addEventListener('click', () => {
    autoCropEnabled = !autoCropEnabled;
    autoCrop.setAttribute('aria-pressed', String(autoCropEnabled));
    reviewCapture();
    if (straightened) resetCrop();
  });
  enhance.addEventListener('click', () => {
    const enabled = enhance.getAttribute('aria-pressed') !== 'true';
    enhance.setAttribute('aria-pressed', String(enabled));
    captured.style.filter = enabled ? scanFilter : '';
  });
  get('use-camera-receipt').addEventListener('click', () => {
    if (busy) return;
    const session = opening;
    const left = Math.round(captured.width * crop.left.value / 100);
    const right = Math.round(captured.width * (100 - crop.right.value) / 100);
    const top = Math.round(captured.height * crop.top.value / 100);
    const bottom = Math.round(captured.height * (100 - crop.bottom.value) / 100);
    const canvas = document.createElement('canvas');
    canvas.width = right - left;
    canvas.height = bottom - top;
    const context = canvas.getContext('2d');
    if (enhance.getAttribute('aria-pressed') === 'true') context.filter = scanFilter;
    context.drawImage(captured, left, top, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
    setBusy(true);
    canvas.toBlob(blob => {
      if (!dialog.open || session !== opening) return;
      setBusy(false);
      if (blob) void upload(new File([blob], `Receipt ${new Date().toISOString().slice(0, 10)}.jpg`, { type: blob.type }));
      else updateStatus('Could not save this scan. Try again or retake the photo.');
    }, 'image/jpeg', 0.95);
  });
  scan.addEventListener('click', retry);
  manual.addEventListener('click', () => finish(selected));
  openLinked.addEventListener('click', () => {
    const purchase = linkedPurchase(selected.id);
    dialog.close();
    if (purchase) openPurchase(purchase.id);
  });
  return { loadEntries, list: () => entries, openReceipt: id => openLibrary(false, id) };
}
