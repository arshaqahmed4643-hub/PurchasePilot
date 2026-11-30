import { scanReceipt } from './receipt-ocr.js';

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

export function setupReceiptLibrary({ openPurchase, linkedPurchase, useReceipt, enterManually }) {
  const get = id => document.getElementById(id);
  const dialog = get('receipt-library');
  const list = get('receipt-library-list');
  const status = get('receipt-library-status');
  const camera = get('receipt-camera');
  const capture = get('capture-receipt');
  const input = get('receipt-image-upload');
  const preview = get('receipt-image-preview');
  const scan = get('scan-saved-receipt');
  const manual = get('enter-scanned-receipt');
  const openLinked = get('open-linked-purchase');
  let selected;
  let stream;
  let busy = false;
  let opening = 0;

  function updateStatus(message) { status.textContent = message; }

  function setBusy(value) {
    busy = value;
    for (const element of dialog.querySelectorAll('button, input')) {
      if (element.id !== 'close-receipt-library') element.disabled = value;
    }
  }

  function select(entry) {
    selected = entry;
    get('receipt-image-actions').hidden = !entry;
    preview.hidden = !entry;
    if (entry) preview.src = receiptImageUrl(entry.id);
    else preview.removeAttribute('src');
    const purchase = entry && linkedPurchase(entry.id);
    scan.hidden = manual.hidden = !!purchase;
    openLinked.hidden = !purchase;
    for (const button of list.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.imageId === entry?.id));
  }

  async function refresh(session) {
    const entries = await readResponse(await fetch('/api/receipts'), 'Could not load the receipt library.');
    if (session !== opening || !dialog.open) return;
    list.replaceChildren();
    if (!entries.length) {
      const note = document.createElement('p');
      note.className = 'muted-text';
      note.textContent = 'No receipt photos saved yet.';
      list.append(note);
    }
    for (const entry of entries) {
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

  function stopCamera() {
    stream?.getTracks().forEach(track => track.stop());
    stream = undefined;
    camera.srcObject = null;
    camera.hidden = capture.hidden = true;
  }

  function finish(entry, fields) {
    dialog.close();
    useReceipt(entry, fields);
  }

  async function process(entry, session) {
    stopCamera();
    updateStatus('Preparing text recognition…');
    try {
      const response = await fetch(receiptImageUrl(entry.id));
      if (!response.ok) throw new Error('Could not open the saved image.');
      const fields = await scanReceipt(await response.blob(), message => {
        if (session === opening) updateStatus(message);
      });
      if (session !== opening || !dialog.open) return;
      if (!Object.values(fields).some(Boolean)) {
        updateStatus('No purchase details were found. Retry the scan or enter the details manually.');
        return;
      }
      finish(entry, fields);
    } catch {
      if (session === opening) updateStatus('The scan could not be completed. Retry or enter the details manually.');
    }
  }

  async function upload(image) {
    if (!image || busy) return;
    const session = opening;
    stopCamera();
    setBusy(true);
    updateStatus('Saving the receipt photo…');
    try {
      const response = await fetch('/api/receipts', {
        method: 'POST',
        headers: { 'Content-Type': image.type, 'X-Receipt-Name': encodeURIComponent(image.name) },
        body: image,
      });
      const entry = await readResponse(response, 'The receipt photo could not be saved.');
      if (session !== opening || !dialog.open) return;
      select(entry);
      await refresh(session).catch(() => {});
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

  async function openLibrary(adding = false) {
    opening += 1;
    const session = opening;
    select(null);
    list.replaceChildren();
    get('receipt-library-title').textContent = adding ? 'Add Receipt' : 'Receipt Library';
    dialog.showModal();
    setBusy(true);
    updateStatus('');
    try { await refresh(session); }
    catch (error) { if (session === opening) updateStatus(error.message); }
    finally { if (session === opening) setBusy(false); }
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
  input.addEventListener('change', () => {
    const [file] = input.files;
    input.value = '';
    void upload(file);
  });
  get('start-receipt-camera').addEventListener('click', async () => {
    const session = opening;
    stopCamera();
    setBusy(true);
    updateStatus('Opening the camera…');
    try {
      const next = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      if (session !== opening || !dialog.open) {
        next.getTracks().forEach(track => track.stop());
        return;
      }
      stream = next;
      camera.srcObject = stream;
      camera.hidden = capture.hidden = false;
      updateStatus('Position the receipt in the camera preview.');
    } catch {
      if (session === opening) updateStatus('Camera unavailable. Check camera permissions or upload a photo.');
    } finally {
      if (session === opening) setBusy(false);
    }
  });
  capture.addEventListener('click', () => {
    if (!camera.videoWidth) return;
    const session = opening;
    const canvas = document.createElement('canvas');
    canvas.width = camera.videoWidth;
    canvas.height = camera.videoHeight;
    canvas.getContext('2d').drawImage(camera, 0, 0);
    canvas.toBlob(blob => {
      if (!dialog.open || session !== opening) return;
      if (blob) void upload(new File([blob], `Receipt ${new Date().toISOString().slice(0, 10)}.jpg`, { type: blob.type }));
      else updateStatus('Could not capture a photo. Try again or upload an image.');
    }, 'image/jpeg', 0.95);
  });
  scan.addEventListener('click', retry);
  manual.addEventListener('click', () => finish(selected));
  openLinked.addEventListener('click', () => {
    const purchase = linkedPurchase(selected.id);
    dialog.close();
    if (purchase) openPurchase(purchase.id);
  });
}
